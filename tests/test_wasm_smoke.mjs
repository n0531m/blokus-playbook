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

console.log('[PASS] Shipped WASM coach smoke test passed (exports, catalog, demo analysis).');
