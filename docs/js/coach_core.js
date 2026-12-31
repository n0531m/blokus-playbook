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

/**
 * Anytime search, phase 1: detect the move (as runAnalyze does), then parse the board and return
 * the instant RL-MLP result while keeping a PUCT tree alive inside WASM for searchStep().
 * data.searching is true when further refinement is possible.
 */
export function startSearch(wasm, ptrs, {
  grid,
  probs = null,
  prevGrid = null,
  activePlayer,
  autoAdvance = true,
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
  wasm._search_start(player, overrideMasks[player] ?? -1, startCorner, twoPlayerMode ? 1 : 0);
  const data = JSON.parse(wasm.UTF8ToString(wasm._get_result_ptr()));
  data.transition = transition;
  data.activePlayer = player;
  data.elapsedMs = Math.round(performance.now() - t0);
  return data;
}

/** Anytime search, phase 2: run `sims` more simulations; returns refined analysis or null if none is active. */
export function stepSearch(wasm, sims) {
  const total = wasm._search_step(sims);
  if (total < 0) return null;
  return JSON.parse(wasm.UTF8ToString(wasm._get_result_ptr()));
}

export function stopSearch(wasm) {
  wasm._search_stop();
}

/**
 * Drive an anytime search in time slices, yielding to the event loop between slices so newer
 * requests can pre-empt it. `onUpdate(data, final)` receives the instant result first, then each
 * refinement; `isStale()` aborts (without a final update) when a newer request has arrived.
 */
export async function runProgressiveSearch(wasm, ptrs, opts, { onUpdate, isStale, yieldFn, sliceMs = 40 }) {
  const t0 = performance.now();
  const target = Math.max(0, opts.mctsSims | 0);
  const first = startSearch(wasm, ptrs, opts);
  const base = { transition: first.transition, activePlayer: first.activePlayer };
  first.targetSims = target;
  if (!first.searching || target === 0) {
    first.searching = false;
    stopSearch(wasm);
    onUpdate(first, true);
    return;
  }
  onUpdate(first, false);

  let done = 0;
  let slice = 4;
  while (done < target) {
    await yieldFn();
    if (isStale()) return; // a newer request owns the WASM session now
    const n = Math.min(slice, target - done);
    const ts = performance.now();
    const data = stepSearch(wasm, n);
    if (!data) return;
    const msPerSim = Math.max(0.05, (performance.now() - ts) / n);
    slice = Math.max(4, Math.min(64, Math.round(sliceMs / msPerSim)));
    done = data.mctsSims;
    const final = done >= target;
    Object.assign(data, base, {
      transition: null,
      searching: !final,
      targetSims: target,
      elapsedMs: Math.round(performance.now() - t0),
    });
    if (final) stopSearch(wasm);
    onUpdate(data, final);
  }
}
