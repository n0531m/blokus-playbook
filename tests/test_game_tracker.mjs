// Temporal game tracker tests: pure GameTracker logic + end-to-end with the shipped WASM via coach_core.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { GameTracker } from '../docs/js/game_tracker.js';
import { initCoachModule, readDemoGrid, runAnalyze } from '../docs/js/coach_core.js';
import { DICT, renderCoded } from '../docs/js/i18n.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

// 1. Pure tracker logic: baseline, live stability gating, commit, undo
{
  const tk = new GameTracker({ liveStableScans: 2 });
  const g0 = new Uint8Array(400);
  assert.equal(tk.prevFor(g0), null, 'No baseline yet -> no transition');
  assert.equal(tk.commit(g0, null, 0).type, 'baseline');

  const g1 = new Uint8Array(g0); g1[0] = 1;
  assert.equal(tk.prevFor(g1, { live: true }), null, 'First live sighting is held');
  const prev = tk.prevFor(g1, { live: true });
  assert.ok(prev && prev[0] === 0, 'Second identical live scan releases the baseline');

  const g1b = new Uint8Array(g0); g1b[1] = 1;
  assert.equal(tk.prevFor(g1b, { live: true }), null, 'Changed live grid restarts stability count');
  assert.ok(tk.prevFor(g1, { live: false }), 'Non-live requests diff immediately');

  const ev = tk.commit(g1, { status: 'move', player: 0, pieceId: 0, legal: true, nextPlayer: 1 }, 0);
  assert.equal(ev.type, 'move');
  assert.equal(tk.moveCount, 1);
  assert.equal(tk.prevFor(g1), null, 'Committed grid becomes the new baseline');

  assert.equal(tk.commit(g1, { status: 'changed' }, 1).type, 'resync');
  assert.equal(tk.history.length, 2);
  const u1 = tk.undo();
  const u2 = tk.undo();
  assert.equal(u2.activePlayer, 0, 'Undo restores the active player before the move');
  assert.equal(u2.grid[0], 0, 'Undo restores the pre-move grid');
  assert.ok(u1 && tk.undo() === null && !tk.canUndo);
  console.log('[TEST] GameTracker baseline / live gating / commit / undo passed.');
}

// 2. End-to-end with the shipped WASM: detect moves, auto-advance seats, flag illegal placements
{
  const modPath = path.join(repoRoot, 'docs/wasm/blokus_coach.mjs');
  const wasmPath = path.join(repoRoot, 'docs/wasm/blokus_coach.wasm');
  const { default: createBlokusCoach } = await import(pathToFileURL(modPath).href);
  const wasm = await createBlokusCoach({ wasmBinary: fs.readFileSync(wasmPath) });
  const { ptrs } = initCoachModule(wasm);

  const tk = new GameTracker();
  let grid = readDemoGrid(wasm, ptrs);
  let active = 0;
  tk.reset(grid);

  const step = (newGrid) => {
    const prevGrid = tk.prevFor(newGrid);
    const data = runAnalyze(wasm, ptrs, { grid: newGrid, prevGrid, activePlayer: active, mctsSims: 0 });
    const ev = tk.commit(newGrid, data.transition, active);
    active = data.activePlayer;
    grid = newGrid;
    return { data, ev };
  };

  // Play the coach's own top suggestion for 8 consecutive turns; seats must rotate clockwise
  const expectedOrder = [1, 2, 3, 0, 1, 2, 3, 0];
  for (let turn = 0; turn < 8; turn++) {
    const sugg = runAnalyze(wasm, ptrs, { grid, activePlayer: active, mctsSims: 0 });
    assert.equal(sugg.activePlayer, active);
    const next = new Uint8Array(grid);
    for (const [r, c] of sugg.moves[0].cells) next[r * 20 + c] = active + 1;
    const mover = active;
    const { data, ev } = step(next);
    assert.equal(ev.type, 'move', `Turn ${turn}: move expected`);
    assert.equal(data.transition.player, mover);
    assert.equal(data.transition.legal, true, `Turn ${turn}: coach suggestion must be legal`);
    assert.equal(data.transition.pieceId, sugg.moves[0].pieceId);
    assert.equal(active, expectedOrder[turn], `Turn ${turn}: expected seat ${expectedOrder[turn]}`);
    assert.equal(data.anomalies.length, 0);
  }
  assert.equal(tk.moveCount, 8);

  // Illegal: active player drops a lone cell with no corner contact -> flagged, no auto-advance
  const before = active;
  const bad = new Uint8Array(grid);
  let placed = false;
  for (let sq = 0; sq < 400 && !placed; sq++) {
    const r = Math.floor(sq / 20), c = sq % 20;
    if (bad[sq] !== 0) continue;
    let touchesOwn = false;
    for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
      const rr = r + dr, cc = c + dc;
      if (rr >= 0 && rr < 20 && cc >= 0 && cc < 20 && bad[rr * 20 + cc] === before + 1) touchesOwn = true;
    }
    if (!touchesOwn) { bad[sq] = before + 1; placed = true; }
  }
  const { data: illegal } = step(bad);
  assert.equal(illegal.transition.legal, false);
  assert.ok(illegal.transition.violations.some((v) => v.code === 'no_corner_contact'));
  assert.equal(active, before, 'Illegal move must not auto-advance');
  for (const v of illegal.transition.violations) {
    assert.ok(renderCoded(v, 'en', 'viol').length > 0 && renderCoded(v, 'ja', 'viol') !== v.code);
  }

  // Undo rolls back board + active player
  const undone = tk.undo();
  assert.equal(undone.activePlayer, before);
  assert.notEqual(undone.grid.join(), bad.join());
  console.log('[TEST] End-to-end WASM move detection, clockwise auto-advance, illegal flagging & undo passed.');
}

// 3. Every violation code emitted by the WASM coach has EN + JA renderers
{
  const src = fs.readFileSync(path.join(repoRoot, 'src/wasm_coach.cpp'), 'utf8');
  const codes = [...src.matchAll(/violation_code\("(\w+)"\)/g)].map((m) => `viol_${m[1]}`);
  assert.ok(codes.length >= 6);
  for (const k of codes) {
    assert.equal(typeof DICT.en[k], 'function', `DICT.en missing ${k}`);
    assert.equal(typeof DICT.ja[k], 'function', `DICT.ja missing ${k}`);
  }
  console.log(`[TEST] Violation i18n coverage (${codes.length} codes) passed.`);
}

console.log('[PASS] All game tracker tests passed!');
