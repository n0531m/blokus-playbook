#!/usr/bin/env node
// Real-photo vision benchmark: measures board-corner detection and per-cell colour accuracy
// (raw scan, and after the WASM rule-constrained repair) against hand-labelled fixtures.
//
//   node tests/bench_vision.mjs                     # all fixtures in tests/fixtures/photos/
//   node tests/bench_vision.mjs --self-test         # synthetic perspective photo (runs in CI)
//   node tests/bench_vision.mjs --dir <path> --json report.json
//
// A fixture is <name>.png (or .ppm) + <name>.json:
//   { "image": "<name>.png", "corners": [{x,y} TL, TR, BR, BL of the 20x20 grid, image px],
//     "grid": ["....BBB.............", ... 20 rows using . B Y R G],
//     "satThreshold": 0.28, "expect": { "maxCornerErrPct": 2, "minCellAcc": 0.98, ... } }
// Export fixtures from the app via Settings -> "Save Test Fixture". See tests/fixtures/photos/README.md.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { computeHomography, detectBoardQuad, invert3x3, projectPoint, scanBoardDetailed } from '../docs/js/vision.js';
import { initCoachModule, readDemoGrid, runAnalyze } from '../docs/js/coach_core.js';
import { decodeImageFile, decodePNG, downscale, encodePNG } from './bench/image_io.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const CHARS = '.BYRG';
const CLASS_NAMES = ['Empty', 'Blue', 'Yellow', 'Red', 'Green'];
const SCAN_MAX_SIDE = 640;   // app: scanActiveMediaFrame samples at 640px
const DETECT_MAX_SIDE = 480; // app: autoSnapBoardQuad samples at 480px

function parseArgs(argv) {
  const args = { dir: path.join(repoRoot, 'tests/fixtures/photos'), selfTest: false, json: null, verbose: false };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--self-test') args.selfTest = true;
    else if (a === '--dir') args.dir = path.resolve(argv[++i]);
    else if (a === '--json') args.json = path.resolve(argv[++i]);
    else if (a === '-v' || a === '--verbose') args.verbose = true;
    else if (a === '-h' || a === '--help') {
      console.log('Usage: node tests/bench_vision.mjs [--self-test] [--dir DIR] [--json OUT] [-v]');
      process.exit(0);
    } else throw new Error(`Unknown argument ${a}`);
  }
  return args;
}

async function loadCoach() {
  const modPath = path.join(repoRoot, 'docs/wasm/blokus_coach.mjs');
  const { default: createBlokusCoach } = await import(pathToFileURL(modPath).href);
  const wasm = await createBlokusCoach({
    wasmBinary: fs.readFileSync(path.join(repoRoot, 'docs/wasm/blokus_coach.wasm')),
    locateFile: (f) => path.join(repoRoot, 'docs/wasm', f),
  });
  const { ptrs } = initCoachModule(wasm);
  return { wasm, ptrs };
}

function parseGrid(rows, label) {
  if (!Array.isArray(rows) || rows.length !== 20) throw new Error(`${label}: grid must have 20 rows`);
  const g = new Uint8Array(400);
  rows.forEach((row, r) => {
    if (typeof row !== 'string' || row.length !== 20) throw new Error(`${label}: grid row ${r} must be 20 chars`);
    for (let c = 0; c < 20; c++) {
      const v = CHARS.indexOf(row[c].toUpperCase());
      if (v < 0) throw new Error(`${label}: bad grid char '${row[c]}' at (${r},${c})`);
      g[r * 20 + c] = v;
    }
  });
  return g;
}

function cornerErrors(detected, truth) {
  // Order-free: for each true corner, distance to the nearest detected corner
  return truth.map((t) => Math.min(...detected.map((d) => Math.hypot(d.x - t.x, d.y - t.y))));
}

// Rotate the detected quad's corner order to best match the labelled TL,TR,BR,BL order
function alignToTruth(detected, truth) {
  let best = detected, bestCost = Infinity;
  for (const order of [detected, [...detected].reverse()]) {
    for (let k = 0; k < 4; k++) {
      const q = [0, 1, 2, 3].map((i) => order[(i + k) % 4]);
      const cost = q.reduce((s, p, i) => s + Math.hypot(p.x - truth[i].x, p.y - truth[i].y), 0);
      if (cost < bestCost) { bestCost = cost; best = q; }
    }
  }
  return best;
}

function newConfusion() { return Array.from({ length: 5 }, () => new Array(5).fill(0)); }

function compareGrids(pred, truth, confusion = null) {
  let ok = 0;
  for (let i = 0; i < 400; i++) {
    if (pred[i] === truth[i]) ok++;
    if (confusion) confusion[truth[i]][pred[i]]++;
  }
  return ok / 400;
}

function applyRepairs(grid, repairs) {
  const out = new Uint8Array(grid);
  for (const rp of repairs || []) out[rp.r * 20 + rp.c] = rp.to;
  return out;
}

function evaluateFixture(fx, coach, totals) {
  const { img: full } = fx;
  const { img: scanImg, scale: scanScale } = downscale(full, SCAN_MAX_SIDE);
  const { img: detImg, scale: detScale } = downscale(full, DETECT_MAX_SIDE);
  const truthScan = fx.corners.map((p) => ({ x: p.x * scanScale, y: p.y * scanScale }));
  const diag = Math.hypot(fx.corners[2].x - fx.corners[0].x, fx.corners[2].y - fx.corners[0].y);
  const sat = fx.satThreshold ?? 0.28;

  const res = { name: fx.name, width: full.width, height: full.height };

  // 1. Corner detection (in full-resolution pixel units, reported as % of the grid diagonal)
  const det = detectBoardQuad(detImg);
  let detScan = null;
  if (det && det.length === 4) {
    const detFull = det.map((p) => ({ x: p.x / detScale, y: p.y / detScale }));
    const errs = cornerErrors(detFull, fx.corners);
    res.detected = true;
    res.maxCornerErrPct = (100 * Math.max(...errs)) / diag;
    res.meanCornerErrPct = (100 * errs.reduce((a, b) => a + b, 0) / 4) / diag;
    detScan = alignToTruth(detFull, fx.corners).map((p) => ({ x: p.x * scanScale, y: p.y * scanScale }));
  } else {
    res.detected = false;
  }

  // 2. Cell classification with labelled corners (isolates colour classification from geometry)
  const H = computeHomography(truthScan);
  const scan = scanBoardDetailed(scanImg, H, sat, null);
  res.cellAcc = compareGrids(scan.grid, fx.grid, totals.confRaw);
  const analysis = runAnalyze(coach.wasm, coach.ptrs, {
    grid: scan.grid, probs: scan.probs, activePlayer: 0, mctsSims: 0,
  });
  const repaired = applyRepairs(scan.grid, analysis.repairs);
  res.repairs = (analysis.repairs || []).length;
  res.cellAccRepaired = compareGrids(repaired, fx.grid, totals.confRepaired);
  res.anomalies = (analysis.anomalies || []).length;
  res.mismatches = [];
  for (let i = 0; i < 400; i++) {
    if (repaired[i] !== fx.grid[i]) {
      res.mismatches.push({ r: Math.floor(i / 20), c: i % 20, want: CHARS[fx.grid[i]], got: CHARS[repaired[i]] });
    }
  }

  // 3. End-to-end: detected corners -> scan -> repair
  if (detScan) {
    const Hd = computeHomography(detScan);
    const s2 = scanBoardDetailed(scanImg, Hd, sat, null);
    const a2 = runAnalyze(coach.wasm, coach.ptrs, { grid: s2.grid, probs: s2.probs, activePlayer: 0, mctsSims: 0 });
    res.cellAccDetected = compareGrids(applyRepairs(s2.grid, a2.repairs), fx.grid);
  } else {
    res.cellAccDetected = null;
  }

  // 4. Per-fixture expectations
  const exp = fx.expect || {};
  const failures = [];
  if (exp.maxCornerErrPct != null && !(res.detected && res.maxCornerErrPct <= exp.maxCornerErrPct)) {
    failures.push(`corner error ${res.detected ? res.maxCornerErrPct.toFixed(2) + '%' : 'not detected'} > ${exp.maxCornerErrPct}%`);
  }
  if (exp.minCellAcc != null && res.cellAcc < exp.minCellAcc) failures.push(`raw cell acc ${res.cellAcc.toFixed(4)} < ${exp.minCellAcc}`);
  if (exp.minCellAccRepaired != null && res.cellAccRepaired < exp.minCellAccRepaired) {
    failures.push(`repaired cell acc ${res.cellAccRepaired.toFixed(4)} < ${exp.minCellAccRepaired}`);
  }
  if (exp.minCellAccDetected != null && !(res.cellAccDetected != null && res.cellAccDetected >= exp.minCellAccDetected)) {
    failures.push(`end-to-end cell acc ${res.cellAccDetected == null ? 'n/a' : res.cellAccDetected.toFixed(4)} < ${exp.minCellAccDetected}`);
  }
  res.failures = failures;
  return res;
}

function loadFixtures(dir) {
  if (!fs.existsSync(dir)) return [];
  const fixtures = [];
  for (const f of fs.readdirSync(dir).sort()) {
    if (!f.endsWith('.json')) continue;
    const meta = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    const name = path.basename(f, '.json');
    const imgFile = meta.image || [`${name}.png`, `${name}.ppm`].find((c) => fs.existsSync(path.join(dir, c)));
    if (!imgFile || !fs.existsSync(path.join(dir, imgFile))) {
      console.warn(`[WARN] ${f}: image not found, skipping`);
      continue;
    }
    if (!Array.isArray(meta.corners) || meta.corners.length !== 4) throw new Error(`${f}: corners must list 4 points`);
    fixtures.push({
      name,
      img: decodeImageFile(fs.readFileSync(path.join(dir, imgFile)), imgFile),
      corners: meta.corners.map((p) => ({ x: Number(p.x), y: Number(p.y) })),
      grid: parseGrid(meta.grid, f),
      satThreshold: meta.satThreshold,
      expect: meta.expect,
    });
  }
  return fixtures;
}

// Deterministic synthetic "photo": demo board in perspective on a wood table with uneven
// lighting, a specular glare streak and sensor noise; round-tripped through the PNG codec.
// tableGlare=false keeps the specular streak on the board surface (plastic); true lets it cross
// the table too, a known hard case for detectBoardQuad (reported without expectations).
function makeSyntheticFixture(coach, { tableGlare = false } = {}) {
  const truth = readDemoGrid(coach.wasm, coach.ptrs);
  const W = 800, Hh = 600;
  const corners = [{ x: 205, y: 92 }, { x: 610, y: 118 }, { x: 668, y: 530 }, { x: 140, y: 505 }];
  const Hm = computeHomography(corners);
  const Hinv = invert3x3(Hm);
  const palette = [[228, 228, 224], [30, 80, 186], [238, 196, 36], [206, 42, 48], [24, 138, 118]];
  let seed = 12345;
  const rand = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const data = new Uint8ClampedArray(W * Hh * 4);
  const border = 0.028; // tray rim beyond the grid, in board units
  for (let y = 0; y < Hh; y++) {
    for (let x = 0; x < W; x++) {
      const uv = projectPoint(Hinv, x, y);
      let rgb;
      let onBoard = true;
      if (uv.x >= 0 && uv.x < 1 && uv.y >= 0 && uv.y < 1) {
        const c = Math.floor(uv.x * 20), r = Math.floor(uv.y * 20);
        const fx = uv.x * 20 - c, fy = uv.y * 20 - r;
        const groove = fx < 0.06 || fy < 0.06 || fx > 0.94 || fy > 0.94;
        rgb = groove ? [150, 150, 148] : palette[truth[r * 20 + c]];
      } else if (uv.x >= -border && uv.x < 1 + border && uv.y >= -border && uv.y < 1 + border) {
        rgb = [236, 236, 232];
      } else {
        rgb = [150 + 12 * Math.sin(y / 9 + x / 70), 112, 76];
        onBoard = false;
      }
      // Lighting falloff from the top-left, glare streak, noise
      const light = 1.08 - 0.32 * ((x / W) * 0.6 + (y / Hh) * 0.4);
      const glare = (!onBoard && !tableGlare) ? 0 : Math.max(0, 1 - Math.abs((x - 0.9 * y) - 160) / 22) * 0.55;
      for (let k = 0; k < 3; k++) {
        const v = rgb[k] * light + glare * (255 - rgb[k] * light) + (rand() - 0.5) * 18;
        data[(y * W + x) * 4 + k] = v;
      }
      data[(y * W + x) * 4 + 3] = 255;
    }
  }
  const img = decodePNG(encodePNG({ width: W, height: Hh, data }));
  return {
    name: tableGlare ? 'synthetic-table-glare (info)' : 'synthetic-perspective',
    img,
    corners,
    grid: truth,
    satThreshold: 0.28,
    expect: tableGlare ? {} : { maxCornerErrPct: 2.5, minCellAccRepaired: 0.99, minCellAccDetected: 0.97 },
  };
}

function pct(v) { return v == null ? '   n/a' : `${(100 * v).toFixed(1).padStart(5)}%`; }

function printConfusion(title, m) {
  console.log(`\n${title} (rows = truth, cols = predicted)`);
  console.log(`${''.padEnd(8)}${CLASS_NAMES.map((n) => n.padStart(8)).join('')}`);
  m.forEach((row, i) => console.log(`${CLASS_NAMES[i].padEnd(8)}${row.map((v) => String(v).padStart(8)).join('')}`));
}

async function main() {
  const args = parseArgs(process.argv);
  const coach = await loadCoach();
  const fixtures = args.selfTest
    ? [makeSyntheticFixture(coach), makeSyntheticFixture(coach, { tableGlare: true })] : loadFixtures(args.dir);
  if (fixtures.length === 0) {
    console.log(`[SKIP] No photo fixtures in ${path.relative(repoRoot, args.dir) || args.dir}.`);
    console.log('       Export some from the app (Settings -> Save Test Fixture); see tests/fixtures/photos/README.md.');
    return;
  }

  const totals = { confRaw: newConfusion(), confRepaired: newConfusion() };
  const results = fixtures.map((fx) => evaluateFixture(fx, coach, totals));

  console.log(`\n=== VISION BENCHMARK (${results.length} fixture${results.length > 1 ? 's' : ''}) ===`);
  console.log('Fixture                           Detect  MaxCorner  RawAcc  Repaired  EndToEnd  Repairs');
  console.log('-'.repeat(92));
  for (const r of results) {
    console.log(
      `${r.name.slice(0, 32).padEnd(32)}  ${(r.detected ? 'yes' : 'NO').padStart(6)}  ` +
      `${(r.detected ? r.maxCornerErrPct.toFixed(2) + '%' : 'n/a').padStart(9)}  ` +
      `${pct(r.cellAcc)}    ${pct(r.cellAccRepaired)}    ${pct(r.cellAccDetected)}  ${String(r.repairs).padStart(7)}`,
    );
    if (args.verbose && r.mismatches.length) {
      console.log(`    mismatches: ${r.mismatches.map((m) => `(${m.r},${m.c}) ${m.want}->${m.got}`).join(' ')}`);
    }
  }
  const mean = (k) => results.reduce((s, r) => s + (r[k] ?? 0), 0) / results.length;
  const detRate = results.filter((r) => r.detected).length / results.length;
  console.log('-'.repeat(92));
  console.log(`Mean: detect ${pct(detRate)}, raw ${pct(mean('cellAcc'))}, repaired ${pct(mean('cellAccRepaired'))}`);
  printConfusion('Confusion after repair', totals.confRepaired);

  if (args.json) {
    fs.writeFileSync(args.json, `${JSON.stringify({ results, confusion: totals }, null, 2)}\n`);
    console.log(`\nWrote ${args.json}`);
  }

  const failed = results.filter((r) => r.failures.length);
  if (failed.length) {
    for (const r of failed) console.error(`[FAIL] ${r.name}: ${r.failures.join('; ')}`);
    process.exit(1);
  }
  console.log(`\n[PASS] Vision benchmark: all ${results.length} fixture expectation(s) met.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
