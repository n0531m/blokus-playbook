// Shared WASM call sequence used by both the Web Worker and the main-thread fallback,
// so transition detection + analysis behave identically on every platform.

export function initCoachModule(wasm) {
  wasm._init_engine();
  const ptrs = {
    grid: wasm._get_grid_ptr(),
    probs: wasm._get_probs_ptr(),
    prev: wasm._get_prev_ptr(),
  };
  wasm._get_piece_catalog();
  const catalog = JSON.parse(wasm.UTF8ToString(wasm._get_result_ptr()));
  return { ptrs, catalog };
}

export function readDemoGrid(wasm, ptrs) {
  wasm._load_demo_board();
  return new Uint8Array(wasm.HEAPU8.subarray(ptrs.grid, ptrs.grid + 400));
}

/**
 * Optionally detect the move between prevGrid and grid, auto-advance the active player when the
 * move is legal, then run the coach for the (possibly advanced) player.
 * Returns the analysis JSON augmented with {transition, activePlayer, elapsedMs}.
 */
export function runAnalyze(wasm, ptrs, {
  grid,
  probs = null,
  prevGrid = null,
  activePlayer,
  autoAdvance = true,
  mctsSims,
  overrideMasks = [-1, -1, -1, -1],
  startCorner = -1,
  twoPlayerMode = false,
}) {
  const t0 = performance.now();
  wasm.HEAPU8.set(grid, ptrs.grid);

  let transition = null;
  let player = activePlayer;
  if (prevGrid && prevGrid.length === 400) {
    wasm.HEAPU8.set(prevGrid, ptrs.prev);
    wasm._analyze_transition(twoPlayerMode ? 1 : 0);
    transition = JSON.parse(wasm.UTF8ToString(wasm._get_result_ptr()));
    if (autoAdvance && transition.status === 'move' && transition.legal && transition.nextPlayer >= 0) {
      player = transition.nextPlayer;
    }
  }

  if (probs && probs.length === 2000) {
    wasm.HEAPU8.set(probs, ptrs.probs);
  } else {
    wasm.HEAPU8.fill(0, ptrs.probs, ptrs.probs + 2000);
  }
  wasm._analyze_board(player, mctsSims, overrideMasks[player] ?? -1, startCorner, twoPlayerMode ? 1 : 0);
  const data = JSON.parse(wasm.UTF8ToString(wasm._get_result_ptr()));
  data.transition = transition;
  data.activePlayer = player;
  data.elapsedMs = Math.round(performance.now() - t0);
  return data;
}
