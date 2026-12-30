import createBlokusCoach from '../wasm/blokus_coach.mjs';

let wasm = null;
let gridPtr = 0;

self.onmessage = async (event) => {
  const msg = event.data;
  if (!msg || !msg.type) return;

  try {
    if (msg.type === 'init') {
      wasm = await createBlokusCoach();
      wasm._init_engine();
      gridPtr = wasm._get_grid_ptr();
      wasm._get_piece_catalog();
      const catalog = JSON.parse(wasm.UTF8ToString(wasm._get_result_ptr()));
      self.postMessage({ type: 'ready', catalog });
      return;
    }

    if (!wasm) {
      self.postMessage({ type: 'error', requestId: msg.requestId, message: 'WASM not initialized' });
      return;
    }

    if (msg.type === 'load_demo') {
      wasm._load_demo_board();
      const grid = new Uint8Array(wasm.HEAPU8.subarray(gridPtr, gridPtr + 400));
      self.postMessage({ type: 'demo', requestId: msg.requestId, grid }, [grid.buffer]);
      return;
    }

    if (msg.type === 'analyze') {
      const {
        requestId,
        grid,
        activePlayer,
        mctsSims,
        overrideMask,
        startCorner = -1,
        twoPlayerMode = false,
      } = msg;

      wasm.HEAPU8.set(grid, gridPtr);
      const t0 = performance.now();
      wasm._analyze_board(
        activePlayer,
        mctsSims,
        overrideMask,
        startCorner,
        twoPlayerMode ? 1 : 0,
      );
      const elapsedMs = Math.round(performance.now() - t0);
      const jsonStr = wasm.UTF8ToString(wasm._get_result_ptr());
      const data = JSON.parse(jsonStr);
      data.elapsedMs = elapsedMs;

      self.postMessage({ type: 'result', requestId, data, elapsedMs });
    }
  } catch (err) {
    self.postMessage({
      type: 'error',
      requestId: msg.requestId,
      message: err?.message || String(err),
    });
  }
};
