import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  MotionGate,
  QuadTracker,
  TemporalGridStabilizer,
  classifyCellProbs,
  computeHomography,
  deltaE,
  detectBoardQuad,
  invert3x3,
  projectPoint,
  rgbToLab,
  scanBoardDetailed,
  scanSpreadPiecesFromImageData,
} from '../docs/js/vision.js';
import { DICT } from '../docs/js/i18n.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

function makeImage(w, h, fillRgba) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    data[i * 4] = fillRgba[0];
    data[i * 4 + 1] = fillRgba[1];
    data[i * 4 + 2] = fillRgba[2];
    data[i * 4 + 3] = fillRgba[3] ?? 255;
  }
  return { width: w, height: h, data };
}

function setPx(img, x, y, r, g, b) {
  if (x < 0 || x >= img.width || y < 0 || y >= img.height) return;
  const idx = (y * img.width + x) * 4;
  img.data[idx] = Math.max(0, Math.min(255, Math.round(r)));
  img.data[idx + 1] = Math.max(0, Math.min(255, Math.round(g)));
  img.data[idx + 2] = Math.max(0, Math.min(255, Math.round(b)));
  img.data[idx + 3] = 255;
}

function fillRect(img, x0, y0, x1, y1, rgb) {
  for (let y = Math.max(0, Math.floor(y0)); y < Math.min(img.height, Math.ceil(y1)); y++) {
    for (let x = Math.max(0, Math.floor(x0)); x < Math.min(img.width, Math.ceil(x1)); x++) {
      setPx(img, x, y, rgb[0], rgb[1], rgb[2]);
    }
  }
}

// 1. Homography & inverse round-trip on a tilted perspective quad
{
  const quad = [
    { x: 110, y: 70 },
    { x: 495, y: 95 },
    { x: 540, y: 470 },
    { x: 65, y: 445 },
  ];
  const H = computeHomography(quad);
  const Hinv = invert3x3(H);
  assert.ok(H && Hinv, 'Homography and inverse must succeed');
  for (const [u, v] of [[0, 0], [1, 0], [1, 1], [0, 1], [0.35, 0.72]]) {
    const pt = projectPoint(H, u, v);
    const back = projectPoint(Hinv, pt.x, pt.y);
    assert.ok(Math.hypot(back.x - u, back.y - v) < 1e-6, `Round-trip failed for (${u},${v})`);
  }
  console.log('[TEST] Homography & inverse round-trip passed.');
}

// 2. Color classification including Mattel teal/emerald Green vs cobalt/navy Blue + Lab calibration
{
  const bg = { r: 224, g: 224, b: 224 };
  const samples = [
    { name: 'Empty', rgb: [228, 226, 224], exp: 0 },
    { name: 'Navy Blue', rgb: [28, 66, 152], exp: 1 },
    { name: 'Yellow', rgb: [228, 198, 52], exp: 2 },
    { name: 'Red', rgb: [195, 42, 46], exp: 3 },
    { name: 'Mattel Teal-Green', rgb: [24, 128, 124], exp: 4 }, // HSV ~178°–182°
    { name: 'Standard Green', rgb: [30, 148, 68], exp: 4 },
  ];
  for (const s of samples) {
    const res = classifyCellProbs(s.rgb[0], s.rgb[1], s.rgb[2], 0.28, bg, null);
    assert.equal(res.cls, s.exp, `Expected ${s.name} -> ${s.exp}, got ${res.cls}`);
  }
  const calib = [
    rgbToLab(228, 226, 224),
    rgbToLab(28, 66, 152),
    rgbToLab(228, 198, 52),
    rgbToLab(195, 42, 46),
    rgbToLab(24, 128, 124),
  ];
  assert.ok(deltaE(calib[1], calib[4]) > 20, 'Blue and Teal-Green Lab prototypes should be well separated');
  for (const s of samples.slice(0, 5)) {
    const res = classifyCellProbs(s.rgb[0], s.rgb[1], s.rgb[2], 0.28, bg, calib);
    assert.equal(res.cls, s.exp, `Calibrated ${s.name} -> ${s.exp}, got ${res.cls}`);
  }
  console.log('[TEST] Color & Mattel teal-green Lab/HSV classification passed.');
}

// 3. Glare-resistant 5x5 trimmed-median + quadrant illumination scan (400/400 accuracy)
{
  const W = 400, Hh = 400;
  const img = makeImage(W, Hh, [225, 225, 225, 255]);
  const expected = new Uint8Array(400);
  const palette = [
    [226, 225, 223],
    [34, 82, 185],
    [235, 195, 40],
    [205, 45, 50],
    [26, 136, 120],
  ];
  const cellsToPlace = [
    [0, 0, 1], [0, 1, 1], [1, 1, 1],
    [0, 19, 2], [1, 19, 2], [1, 18, 2],
    [19, 19, 3], [18, 19, 3], [18, 18, 3],
    [19, 0, 4], [18, 0, 4], [18, 1, 4],
    [9, 9, 1], [9, 10, 2], [10, 9, 3], [10, 10, 4],
  ];
  for (const [r, c, v] of cellsToPlace) expected[r * 20 + c] = v;

  for (let r = 0; r < 20; r++) {
    for (let c = 0; c < 20; c++) {
      const base = palette[expected[r * 20 + c]];
      // Apply heavy shadow across bottom-right quadrant to verify local illumination compensation
      const shade = (r >= 10 && c >= 10) ? 0.65 : 1.0;
      fillRect(img, c * 20, r * 20, (c + 1) * 20, (r + 1) * 20, [
        base[0] * shade, base[1] * shade, base[2] * shade,
      ]);
      // Inject a bright specular white glare dot in the center of colored tiles (~12% area)
      if (expected[r * 20 + c] !== 0) {
        fillRect(img, c * 20 + 8, r * 20 + 8, c * 20 + 12, r * 20 + 12, [255, 255, 255]);
      }
    }
  }

  const quad = [{ x: 0, y: 0 }, { x: W, y: 0 }, { x: W, y: Hh }, { x: 0, y: Hh }];
  const H = computeHomography(quad);
  const { grid, probs, confidence } = scanBoardDetailed(img, H, 0.28, null);
  assert.equal(probs.length, 2000);
  assert.equal(confidence.length, 400);
  let mismatches = 0;
  for (let i = 0; i < 400; i++) if (grid[i] !== expected[i]) mismatches++;
  assert.equal(mismatches, 0, `Expected 0 cell mismatches under glare+shadow, got ${mismatches}`);

  const stab = new TemporalGridStabilizer(3);
  stab.push(grid);
  const noisy = new Uint8Array(grid);
  noisy[55] = 3;
  stab.push(noisy);
  const smoothed = stab.push(grid);
  assert.equal(smoothed[55], 0, 'Temporal stabilizer should reject single-frame flicker');
  console.log('[TEST] Glare-resistant 5x5 trimmed-median & illumination scan passed (400/400).');
}

// 4. RANSAC board-quad detection on upright, rotated 28°, and corner-notched white trays on wood
{
  function renderTrayOnWood(angleDeg, notchTL = false) {
    const W = 360, Hh = 360;
    const img = makeImage(W, Hh, [152, 114, 78, 255]); // warm oak wood table
    const cx = 180, cy = 180, half = 105;
    const rad = (angleDeg * Math.PI) / 180;
    const ca = Math.cos(rad), sa = Math.sin(rad);
    const trueOuter = [
      { x: cx + (-half) * ca - (-half) * sa, y: cy + (-half) * sa + (-half) * ca },
      { x: cx + (half) * ca - (-half) * sa, y: cy + (half) * sa + (-half) * ca },
      { x: cx + (half) * ca - (half) * sa, y: cy + (half) * sa + (half) * ca },
      { x: cx + (-half) * ca - (half) * sa, y: cy + (-half) * sa + (half) * ca },
    ];
    for (let y = 0; y < Hh; y++) {
      for (let x = 0; x < W; x++) {
        const dx = x - cx, dy = y - cy;
        const rx = dx * ca + dy * sa;
        const ry = -dx * sa + dy * ca;
        if (Math.abs(rx) <= half && Math.abs(ry) <= half) {
          // Optional dark blue tile covering the top-left corner notch
          if (notchTL && rx < -half + 26 && ry < -half + 26) {
            setPx(img, x, y, 25, 65, 165);
          } else {
            setPx(img, x, y, 232, 232, 230);
          }
        }
      }
    }
    return { img, trueOuter };
  }

  for (const cfg of [
    { angle: 0, notch: false, label: 'upright' },
    { angle: 28, notch: false, label: 'rotated 28°' },
    { angle: 0, notch: true, label: 'notched TL corner' },
  ]) {
    const { img, trueOuter } = renderTrayOnWood(cfg.angle, cfg.notch);
    const detected = detectBoardQuad(img);
    assert.ok(detected && detected.length === 4, `detectBoardQuad failed for ${cfg.label}`);
    // True inner grid is inset ~2.4–3.0% from outer tray edge
    const expInner = trueOuter.map((p) => ({
      x: 180 + (p.x - 180) * 0.948,
      y: 180 + (p.y - 180) * 0.948,
    }));
    const errs = detected.map((p) => Math.min(...expInner.map((e) => Math.hypot(p.x - e.x, p.y - e.y))));
    const maxErr = Math.max(...errs);
    assert.ok(maxErr < 7.5, `Corner error too high for ${cfg.label}: ${maxErr.toFixed(2)}px`);
  }
  console.log('[TEST] RANSAC board quad detection (upright, rotated, corner-notched) passed.');
}

// 5. QuadTracker jitter deadzone, single-frame deformation rejection, and 18-frame hold window
{
  const tracker = new QuadTracker();
  const base = [{ x: 50, y: 60 }, { x: 250, y: 60 }, { x: 250, y: 260 }, { x: 50, y: 260 }];
  let r = tracker.update(base, null, 360);
  assert.equal(r.status, 'locked');
  r = tracker.update(base, r.quad, 360);
  r = tracker.update(base, r.quad, 360);
  // Tiny 1.0px jitter must be absorbed by the <1.8px deadzone
  const jittered = base.map((p) => ({ x: p.x + 0.9, y: p.y - 0.8 }));
  const rJit = tracker.update(jittered, r.quad, 360);
  assert.equal(rJit.movedPx, 0, 'Sub-1.8px tremor should be held at zero displacement');
  // Single-frame edge deformation (>16% side change) should be rejected as 'holding'
  const deformed = [{ x: 50, y: 60 }, { x: 180, y: 60 }, { x: 250, y: 260 }, { x: 50, y: 260 }];
  const rDef = tracker.update(deformed, r.quad, 360);
  assert.equal(rDef.status, 'holding', 'Sudden edge deformation should hold previous quad');
  // Missed frames hold for 17 frames, unlock on 18th
  for (let f = 1; f <= 17; f++) {
    assert.equal(tracker.update(null, r.quad, 360).status, 'holding');
  }
  assert.equal(tracker.update(null, r.quad, 360).status, 'searching');
  console.log('[TEST] QuadTracker stability, anomaly rejection, and hold window passed.');
}

// 6. MotionGate occlusion detection & recovery
{
  const mg = new MotionGate();
  const q = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }];
  const H = computeHomography(q);
  const calm = makeImage(100, 100, [220, 220, 220, 255]);
  const hand = makeImage(100, 100, [220, 220, 220, 255]);
  fillRect(hand, 10, 10, 75, 75, [155, 110, 85]);
  assert.equal(mg.check(calm, H).stable, true);
  assert.equal(mg.check(hand, H).stable, false, 'Hand crossing board must trigger motion hold');
  assert.equal(mg.check(calm, H).stable, false, 'Return frame still has large delta');
  assert.equal(mg.check(calm, H).stable, false, 'First calm frame waits for 2 calm frames');
  assert.equal(mg.check(calm, H).stable, true, 'Second calm frame resumes live updates');
  console.log('[TEST] MotionGate hand-occlusion hold & recovery passed.');
}

// 7. Spread-pieces silhouette scanner (rotation/scale-invariant)
{
  const miniCatalog = [
    { id: 0, name: 'I1', size: 1, cells: [[0, 0]] },
    { id: 3, name: 'I3', size: 3, cells: [[0, 0], [0, 1], [0, 2]] },
    { id: 4, name: 'O4', size: 4, cells: [[0, 0], [0, 1], [1, 0], [1, 1]] },
    { id: 9, name: 'F5', size: 5, cells: [[0, 1], [0, 2], [1, 0], [1, 1], [2, 1]] },
    { id: 16, name: 'W5', size: 5, cells: [[0, 0], [1, 0], [1, 1], [2, 1], [2, 2]] },
  ];
  const img = makeImage(340, 260, [235, 234, 232, 255]);
  const u = 18;
  const drawCells = (ox, oy, cells, rgb) => {
    for (const [r, c] of cells) {
      fillRect(img, ox + c * u, oy + r * u, ox + (c + 1) * u, oy + (r + 1) * u, rgb);
    }
  };
  // Draw Red (player 2) pieces: I1, O4, and W5
  const red = [205, 40, 46];
  drawCells(28, 34, [[0, 0]], red);
  drawCells(95, 34, [[0, 0], [0, 1], [1, 0], [1, 1]], red);
  drawCells(185, 95, [[0, 0], [1, 0], [1, 1], [2, 1], [2, 2]], red);
  const res = scanSpreadPiecesFromImageData(img, 2, miniCatalog, 0.26, null);
  const names = res.pieces.map((p) => p.name).sort();
  assert.deepEqual(names, ['I1', 'O4', 'W5'], `Expected ['I1','O4','W5'], got ${JSON.stringify(names)}`);
  console.log('[TEST] Spread-pieces silhouette scanner passed.');
}

// 8. Bilingual EN/JA key parity & PWA Service Worker precache completeness
{
  const enKeys = Object.keys(DICT.en).sort();
  const jaKeys = Object.keys(DICT.ja).sort();
  assert.deepEqual(enKeys, jaKeys, 'DICT.en and DICT.ja must have 100% identical keys');
  for (const k of enKeys) {
    assert.equal(typeof DICT.en[k], typeof DICT.ja[k], `Type mismatch for i18n key '${k}'`);
  }

  // Every structured code emitted by the WASM coach must have EN + JA renderers
  const coachSrc = fs.readFileSync(path.join(repoRoot, 'src/wasm_coach.cpp'), 'utf8');
  const coded = [
    ...[...coachSrc.matchAll(/reason_code\("(\w+)"\)/g)].map((m) => `rsn_${m[1]}`),
    ...[...coachSrc.matchAll(/anomaly_code\("(\w+)"\)/g)].map((m) => `anom_${m[1]}`),
  ];
  assert.ok(coded.length >= 10, 'Expected structured reason/anomaly codes in wasm_coach.cpp');
  for (const key of coded) {
    assert.equal(typeof DICT.en[key], 'function', `DICT.en missing renderer '${key}'`);
    assert.equal(typeof DICT.ja[key], 'function', `DICT.ja missing renderer '${key}'`);
    const sample = { n: 2, size: 5, piece: 'W5' };
    assert.ok(DICT.en[key](sample).length > 0 && DICT.ja[key](sample).length > 0, `Empty render for '${key}'`);
  }

  const swSrc = fs.readFileSync(path.join(repoRoot, 'docs/sw.js'), 'utf8');
  const jsFiles = fs.readdirSync(path.join(repoRoot, 'docs/js')).filter((f) => f.endsWith('.js'));
  for (const f of jsFiles) {
    assert.ok(swSrc.includes(`./js/${f}`), `docs/sw.js PRECACHE_ASSETS is missing ./js/${f}`);
  }
  console.log(`[TEST] i18n EN/JA parity (${enKeys.length} keys) & sw.js precache (${jsFiles.length} JS modules) passed.`);
}

console.log('[PASS] All vision, i18n, and PWA tests passed!');
