// Non-blocking Web Worker + main-thread fallback client for the compiled Blokus WASM coach
import createBlokusCoach from '../wasm/blokus_coach.mjs';

export class CoachClient {
  constructor({ onReady, onDemo, onResult, onError }) {
    this.onReady = onReady;
    this.onDemo = onDemo;
    this.onResult = onResult;
    this.onError = onError;

    this.worker = null;
    this.mainWasm = null;
    this.mainGridPtr = 0;
    this.mainProbsPtr = 0;
    this.pieceCatalog = [];
    this.ready = false;
    this.busy = false;
    this.latestRequestId = 0;
  }

  async init() {
    try {
      this.worker = new Worker(new URL('./coach_worker.js', import.meta.url), { type: 'module' });
      this.worker.onmessage = (event) => this._handleWorkerMessage(event.data);
      this.worker.onerror = async () => {
        // Fallback cleanly to main thread if module workers are unsupported
        this.worker?.terminate();
        this.worker = null;
        if (!this.ready) {
          await this._initMainThreadFallback();
        }
      };
      this.worker.postMessage({ type: 'init' });
    } catch {
      this.worker = null;
      await this._initMainThreadFallback();
    }
  }

  _handleWorkerMessage(msg) {
    if (msg.type === 'ready') {
      this.pieceCatalog = msg.catalog;
      this.ready = true;
      this.onReady?.(this.pieceCatalog);
    } else if (msg.type === 'demo') {
      this.onDemo?.(new Uint8Array(msg.grid));
    } else if (msg.type === 'result') {
      if (msg.requestId !== this.latestRequestId) return;
      this.busy = false;
      this.onResult?.(msg.requestId, msg.data);
    } else if (msg.type === 'error') {
      if (msg.requestId === this.latestRequestId) this.busy = false;
      this.onError?.(msg.message);
    }
  }

  async _initMainThreadFallback() {
    try {
      this.mainWasm = await createBlokusCoach();
      this.mainWasm._init_engine();
      this.mainGridPtr = this.mainWasm._get_grid_ptr();
      this.mainProbsPtr = this.mainWasm._get_probs_ptr();
      this.mainWasm._get_piece_catalog();
      this.pieceCatalog = JSON.parse(this.mainWasm.UTF8ToString(this.mainWasm._get_result_ptr()));
      this.ready = true;
      this.onReady?.(this.pieceCatalog);
    } catch (err) {
      this.onError?.(err?.message || String(err));
    }
  }

  loadDemo() {
    if (this.worker) {
      this.worker.postMessage({ type: 'load_demo', requestId: this.latestRequestId });
    } else if (this.mainWasm) {
      this.mainWasm._load_demo_board();
      const grid = new Uint8Array(this.mainWasm.HEAPU8.subarray(this.mainGridPtr, this.mainGridPtr + 400));
      this.onDemo?.(grid);
    }
  }

  analyze({ grid, probs, activePlayer, mctsSims, overrideMask, startCorner = -1, twoPlayerMode = false }) {
    if (!this.ready) return null;
    const reqId = ++this.latestRequestId;

    if (this.worker) {
      this.busy = true;
      const gridCopy = new Uint8Array(grid);
      const probsCopy = probs ? new Uint8Array(probs) : null;
      const transfers = probsCopy ? [gridCopy.buffer, probsCopy.buffer] : [gridCopy.buffer];
      this.worker.postMessage(
        {
          type: 'analyze',
          requestId: reqId,
          grid: gridCopy,
          probs: probsCopy,
          activePlayer,
          mctsSims,
          overrideMask,
          startCorner,
          twoPlayerMode,
        },
        transfers,
      );
      return reqId;
    }

    if (!this.mainWasm) return null;
    this.mainWasm.HEAPU8.set(grid, this.mainGridPtr);
    if (probs && probs.length === 2000) {
      this.mainWasm.HEAPU8.set(probs, this.mainProbsPtr);
    } else {
      this.mainWasm.HEAPU8.fill(0, this.mainProbsPtr, this.mainProbsPtr + 2000);
    }
    const t0 = performance.now();
    this.mainWasm._analyze_board(activePlayer, mctsSims, overrideMask, startCorner, twoPlayerMode ? 1 : 0);
    const elapsed = Math.round(performance.now() - t0);
    const data = JSON.parse(this.mainWasm.UTF8ToString(this.mainWasm._get_result_ptr()));
    data.elapsedMs = elapsed;
    this.onResult?.(reqId, data);
    return reqId;
  }
}
