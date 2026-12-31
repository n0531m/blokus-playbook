// Non-blocking Web Worker + main-thread fallback client for the compiled Blokus WASM coach
import createBlokusCoach from '../wasm/blokus_coach.mjs';
import { initCoachModule, readDemoGrid, runAnalyze, runProgressiveSearch } from './coach_core.js';

export class CoachClient {
  constructor({ onReady, onDemo, onResult, onError }) {
    this.onReady = onReady;
    this.onDemo = onDemo;
    this.onResult = onResult;
    this.onError = onError;

    this.worker = null;
    this.mainWasm = null;
    this.mainPtrs = null;
    this.pieceCatalog = [];
    this.ready = false;
    this.busy = false;
    this.latestRequestId = 0;
    this.latestContext = null;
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
      if (msg.final !== false) this.busy = false;
      this.onResult?.(msg.requestId, msg.data, this.latestContext, { update: !!msg.update, final: msg.final !== false });
    } else if (msg.type === 'error') {
      if (msg.requestId === this.latestRequestId) this.busy = false;
      this.onError?.(msg.message);
    }
  }

  async _initMainThreadFallback() {
    try {
      this.mainWasm = await createBlokusCoach();
      const res = initCoachModule(this.mainWasm);
      this.mainPtrs = res.ptrs;
      this.pieceCatalog = res.catalog;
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
      this.onDemo?.(readDemoGrid(this.mainWasm, this.mainPtrs));
    }
  }

  /**
   * Request analysis. When prevGrid is given, the coach first detects the move between prevGrid and
   * grid and (if autoAdvance and the move is legal) analyzes for the next seat instead of activePlayer.
   * `context` is echoed back to onResult so callers can reconcile state with the exact grid analyzed.
   */
  analyze({
    grid, probs, prevGrid = null, activePlayer, autoAdvance = true, mctsSims,
    overrideMasks, startCorner = -1, twoPlayerMode = false, context = null,
  }) {
    if (!this.ready) return null;
    const reqId = ++this.latestRequestId;
    this.latestContext = context;
    const payload = {
      type: 'analyze',
      requestId: reqId,
      grid: new Uint8Array(grid),
      probs: probs ? new Uint8Array(probs) : null,
      prevGrid: prevGrid ? new Uint8Array(prevGrid) : null,
      activePlayer,
      autoAdvance,
      mctsSims,
      overrideMasks: [...overrideMasks],
      startCorner,
      twoPlayerMode,
    };

    if (this.worker) {
      this.busy = true;
      const transfers = [payload.grid.buffer];
      if (payload.probs) transfers.push(payload.probs.buffer);
      if (payload.prevGrid) transfers.push(payload.prevGrid.buffer);
      this.worker.postMessage(payload, transfers);
      return reqId;
    }

    if (!this.mainWasm) return null;
    if (mctsSims > 0) {
      // Main-thread fallback: same progressive search, yielding to the UI between slices
      let first = true;
      runProgressiveSearch(this.mainWasm, this.mainPtrs, payload, {
        yieldFn: () => new Promise((r) => setTimeout(r, 0)),
        isStale: () => this.latestRequestId !== reqId,
        sliceMs: 24,
        onUpdate: (data, final) => {
          this.onResult?.(reqId, data, context, { update: !first, final });
          first = false;
        },
      }).catch((err) => this.onError?.(err?.message || String(err)));
      return reqId;
    }
    const data = runAnalyze(this.mainWasm, this.mainPtrs, payload);
    this.onResult?.(reqId, data, context, { update: false, final: true });
    return reqId;
  }

  /** Stop any in-flight deep search (e.g. the board changed) without starting a new one. */
  cancel() {
    const reqId = ++this.latestRequestId;
    this.busy = false;
    if (this.worker) this.worker.postMessage({ type: 'cancel', requestId: reqId });
  }
}
