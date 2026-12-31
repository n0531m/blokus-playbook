// Smoke test for the SHIPPED docs/wasm/blokus_coach.{mjs,wasm} artifact.
// Guarantees the committed binary actually loads, exposes the expected API,
// and returns sane, legal recommendations on the demo board.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { DICT } from '../docs/js/i18n.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const modPath = path.join(repoRoot, 'docs/wasm/blokus_coach.mjs');
const wasmPath = path.join(repoRoot, 'docs/wasm/blokus_coach.wasm');

assert.ok(fs.existsSync(modPath) && fs.existsSync(wasmPath), 'docs/wasm artifacts must exist');

const { default: createBlokusCoach } = await import(pathToFileURL(modPath).href);
const wasm = await createBlokusCoach({
  wasmBinary: fs.readFileSync(wasmPath),
  locateFile: (f) => path.join(repoRoot, 'docs/wasm', f),
});

const REQUIRED_EXPORTS = [
  '_init_engine', '_get_grid_ptr', '_get_probs_ptr', '_get_result_ptr',
  '_load_demo_board', '_get_piece_catalog', '_analyze_board',
  '_get_prev_ptr', '_analyze_transition',
  '_search_start', '_search_step', '_search_stop',
];
for (const fn of REQUIRED_EXPORTS) {
  assert.equal(typeof wasm[fn], 'function', `Missing WASM export ${fn}`);
}

wasm._init_engine();
wasm._get_piece_catalog();
const catalog = JSON.parse(wasm.UTF8ToString(wasm._get_result_ptr()));
assert.equal(catalog.length, 21, 'Catalog must list 21 polyominoes');
assert.equal(catalog.reduce((s, p) => s + p.size, 0), 89, 'Piece catalog must total 89 squares');

wasm._load_demo_board();
const gridPtr = wasm._get_grid_ptr();
const grid = new Uint8Array(wasm.HEAPU8.subarray(gridPtr, gridPtr + 400));
assert.ok(grid.some((v) => v > 0), 'Demo board must contain pieces');

function analyze(activePlayer, sims) {
  wasm._analyze_board(activePlayer, sims, -1, -1, 0);
  return JSON.parse(wasm.UTF8ToString(wasm._get_result_ptr()));
}

for (const sims of [0, 24]) {
  for (let p = 0; p < 4; p++) {
    const res = analyze(p, sims);
    assert.ok(res.legalCount > 0, `Player ${p} must have legal moves on demo board`);
    assert.ok(res.moves.length >= 1 && res.moves.length <= 3, 'Expected 1..3 suggestions');
    assert.equal(res.anomalies.length, 0, 'Demo board must parse without anomalies');
    for (const mv of res.moves) {
      assert.equal(mv.cells.length, mv.size, 'Move cell count must equal piece size');
      for (const [r, c] of mv.cells) {
        assert.equal(grid[r * 20 + c], 0, `Suggested cell (${r},${c}) must be empty`);
      }
      assert.ok(Array.isArray(mv.reasons) && mv.reasons.length > 0, 'Move must carry reasons');
      for (const rsn of mv.reasons) {
        assert.equal(typeof rsn.code, 'string', 'Reasons must be structured {code, ...params} objects');
        assert.equal(typeof DICT.en[`rsn_${rsn.code}`], 'function', `No EN renderer for rsn_${rsn.code}`);
        assert.equal(typeof DICT.ja[`rsn_${rsn.code}`], 'function', `No JA renderer for rsn_${rsn.code}`);
      }
    }
  }
}

// ---- Anytime / cancellable search (#26) ----
const { initCoachModule, runProgressiveSearch } = await import(
  pathToFileURL(path.join(repoRoot, 'docs/js/coach_core.js')).href);
const { ptrs } = initCoachModule(wasm);
wasm._load_demo_board();
const demo = new Uint8Array(wasm.HEAPU8.subarray(ptrs.grid, ptrs.grid + 400));
const yieldFn = () => new Promise((r) => setImmediate(r));
const strip = (res) => res.moves.map((m) => `${m.piece}|${JSON.stringify(m.cells)}`);

for (const player of [0, 2]) {
  const oneShot = analyze(player, 96);
  wasm.HEAPU8.set(demo, ptrs.grid);
  const updates = [];
  await runProgressiveSearch(wasm, ptrs, { grid: demo, activePlayer: player, mctsSims: 96 }, {
    onUpdate: (d, final) => updates.push({ d, final }),
    isStale: () => false,
    yieldFn,
    sliceMs: 1, // force many small slices
  });
  assert.ok(updates.length >= 3, `Expected several progressive updates, got ${updates.length}`);
  assert.equal(updates[0].d.mctsSims, 0, 'First update must be the instant (0-sim) result');
  assert.equal(updates[0].final, false);
  for (let i = 1; i < updates.length; i++) {
    assert.ok(updates[i].d.mctsSims > updates[i - 1].d.mctsSims, 'Sim count must increase');
  }
  const last = updates[updates.length - 1];
  assert.equal(last.final, true, 'Last update must be final');
  assert.equal(updates.filter((u) => u.final).length, 1, 'Exactly one final update');
  assert.equal(last.d.mctsSims, 96);
  assert.equal(last.d.searching, false);
  assert.deepEqual(strip(last.d), strip(oneShot), 'Sliced search must equal one-shot 96-sim analysis');
  assert.equal(wasm._search_step(4), -1, 'Session must be closed after the final update');
}

// A stale request must abort without emitting a final update.
{
  let calls = 0;
  const updates = [];
  await runProgressiveSearch(wasm, ptrs, { grid: demo, activePlayer: 1, mctsSims: 96 }, {
    onUpdate: (d, final) => updates.push({ d, final }),
    isStale: () => ++calls > 2,
    yieldFn,
    sliceMs: 1,
  });
  assert.ok(updates.length >= 1 && updates.every((u) => !u.final), 'Stale search must not emit a final update');
  wasm._search_stop();
}

console.log('[PASS] Shipped WASM coach smoke test passed (exports, catalog, demo analysis, anytime search).');
