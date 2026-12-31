// Non-blocking hybrid client: local WebAssembly coach (instant + offline)
// optionally upgraded with streaming Cloud Run native C++20 deep MCTS (/api/analyze).
import createBlokusCoach from '../wasm/blokus_coach.mjs';
import { initCoachModule, readDemoGrid, runAnalyze, runProgressiveSearch } from './coach_core.js';

const LOCAL_MAX_SIMS = 96;

function parseSseFrames(buffer) {
  const events = [];
  let rest = buffer;
  while (true) {
    const sep = rest.indexOf('\n\n');
    if (sep < 0) break;
    const raw = rest.slice(0, sep);
    rest = rest.slice(sep + 2);
    let event = 'message';
    const dataLines = [];
    for (const line of raw.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
    }
    if (dataLines.length > 0) {
      events.push({ event, data: dataLines.join('\n') });
    }
  }
  return { events, rest };
}

export class CoachClient {
  constructor({ onReady, onDemo, onResult, onError, onCloudStatus } = {}) {
    this.onReady = onReady;
    this.onDemo = onDemo;
    this.onResult = onResult;
    this.onError = onError;
    this.onCloudStatus = onCloudStatus;

    this.worker = null;
    this.mainWasm = null;
    this.mainPtrs = null;
    this.pieceCatalog = [];
    this.ready = false;
    this.busy = false;
    this.latestRequestId = 0;
    this.latestContext = null;

    this.cloudEnabled = true;
    this.cloudAvailable = false;
    this.cloudFeatures = { deepCoach: false, auth: false, storage: false, vision: false };
    this.cloudAbort = null;
    this.hasDeliveredInitial = false;
  }

  async init() {
    this.probeCloud();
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

  /** Quietly detect if the same-origin Cloud Run backend is available (fails silently on GitHub Pages/offline). */
  async probeCloud() {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 2000);
    try {
      const res = await fetch('/api/health', { signal: ac.signal, cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      if (!json || !json.ok) throw new Error('Invalid health response');
      this.cloudAvailable = true;
      this.cloudFeatures = {
        deepCoach: Boolean(json.features?.deepCoach),
        auth: Boolean(json.features?.auth),
        storage: Boolean(json.features?.storage),
        vision: Boolean(json.features?.vision),
      };
    } catch {
      this.cloudAvailable = false;
      this.cloudFeatures = { deepCoach: false, auth: false, storage: false, vision: false };
    } finally {
      clearTimeout(timer);
      this.onCloudStatus?.({ available: this.cloudAvailable, features: this.cloudFeatures });
    }
  }

  setCloudEnabled(enabled) {
    this.cloudEnabled = Boolean(enabled);
    if (!this.cloudEnabled && this.cloudAbort) {
      this.cloudAbort.abort();
      this.cloudAbort = null;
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
      if (!msg.update) this.hasDeliveredInitial = true;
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

  _dispatchLocal(payload, { skipFirstUpdate = false } = {}) {
    if (this.worker) {
      const msg = {
        type: 'analyze',
        requestId: payload.requestId,
        grid: new Uint8Array(payload.grid),
        probs: payload.probs ? new Uint8Array(payload.probs) : null,
        prevGrid: payload.prevGrid ? new Uint8Array(payload.prevGrid) : null,
        activePlayer: payload.activePlayer,
        autoAdvance: payload.autoAdvance,
        mctsSims: payload.mctsSims,
        overrideMasks: [...payload.overrideMasks],
        startCorner: payload.startCorner,
        twoPlayerMode: payload.twoPlayerMode,
        pendingCloudTarget: payload.pendingCloudTarget || 0,
        skipFirstUpdate,
      };
      const transfers = [msg.grid.buffer];
      if (msg.probs) transfers.push(msg.probs.buffer);
      if (msg.prevGrid) transfers.push(msg.prevGrid.buffer);
      this.worker.postMessage(msg, transfers);
      return;
    }
    if (!this.mainWasm) return;
    if (payload.mctsSims > 0) {
      let first = !skipFirstUpdate;
      runProgressiveSearch(this.mainWasm, this.mainPtrs, payload, {
        yieldFn: () => new Promise((r) => setTimeout(r, 0)),
        isStale: () => this.latestRequestId !== payload.requestId,
        sliceMs: 24,
        onUpdate: (data, final) => {
          if (skipFirstUpdate && data.mctsSims === 0 && !final) return;
          if (first) this.hasDeliveredInitial = true;
          if (final) this.busy = false;
          this.onResult?.(payload.requestId, data, this.latestContext, { update: !first, final });
          first = false;
        },
      }).catch((err) => this.onError?.(err?.message || String(err)));
      return;
    }
    const data = runAnalyze(this.mainWasm, this.mainPtrs, payload);
    const pendingTarget = Number(payload.pendingCloudTarget || 0);
    if (pendingTarget > 0) {
      data.targetSims = pendingTarget;
      data.searching = true;
      data.engine = 'cloud';
    }
    this.hasDeliveredInitial = true;
    if (pendingTarget <= 0) this.busy = false;
    this.onResult?.(payload.requestId, data, this.latestContext, { update: false, final: pendingTarget <= 0 });
  }

  async _streamCloud(reqId, bodyObj, localFallbackPayload) {
    const ac = new AbortController();
    this.cloudAbort = ac;
    let receivedDone = false;
    try {
      const res = await fetch('/api/analyze?stream=1', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
        },
        body: JSON.stringify(bodyObj),
        signal: ac.signal,
      });
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (this.latestRequestId !== reqId) {
          ac.abort();
          return;
        }
        buf += decoder.decode(value, { stream: true });
        const parsed = parseSseFrames(buf);
        buf = parsed.rest;
        for (const frame of parsed.events) {
          if (frame.event === 'error') throw new Error('Cloud analysis failed');
          const data = JSON.parse(frame.data);
          if (this.latestRequestId !== reqId) return;
          const isFinal = frame.event === 'done';
          if (isFinal) receivedDone = true;
          // Refinement updates keep transition=null so tracker/toasts never duplicate.
          data.transition = null;
          data.engine = 'cloud';
          if (isFinal) this.busy = false;
          this.onResult?.(reqId, data, this.latestContext, {
            update: this.hasDeliveredInitial,
            final: isFinal,
          });
          this.hasDeliveredInitial = true;
        }
      }
      if (!receivedDone && this.latestRequestId === reqId) {
        throw new Error('Cloud SSE stream ended early');
      }
    } catch {
      if (this.latestRequestId !== reqId || ac.signal.aborted) return;
      // Seamless fallback to local WASM if Cloud Run is unreachable or fails mid-flight
      this._dispatchLocal(localFallbackPayload, { skipFirstUpdate: this.hasDeliveredInitial });
    } finally {
      if (this.cloudAbort === ac) this.cloudAbort = null;
    }
  }

  /**
   * Request analysis. When prevGrid is given, the coach first detects the move between prevGrid and
   * grid and (if autoAdvance and the move is legal) analyzes for the next seat instead of activePlayer.
   * `context` is echoed back to onResult so callers can reconcile state with the exact grid analyzed.
   */
  analyze({
    grid, probs, prevGrid = null, activePlayer, autoAdvance = true, mctsSims,
    overrideMasks, startCorner = -1, twoPlayerMode = false, localOnly = false, context = null,
  }) {
    if (!this.ready) return null;
    if (this.cloudAbort) {
      this.cloudAbort.abort();
      this.cloudAbort = null;
    }
    const reqId = ++this.latestRequestId;
    this.latestContext = context;
    this.hasDeliveredInitial = false;

    const useCloud = (
      !localOnly &&
      mctsSims > 0 &&
      this.cloudEnabled &&
      this.cloudAvailable &&
      this.cloudFeatures.deepCoach
    );

    const gridCopy = new Uint8Array(grid);
    const probsCopy = probs ? new Uint8Array(probs) : null;
    const prevCopy = prevGrid ? new Uint8Array(prevGrid) : null;

    if (useCloud) {
      this.busy = true;
      // Phase 1: instant local WASM result (0 ms network wait, runs transition detection)
      this._dispatchLocal({
        requestId: reqId,
        grid: gridCopy,
        probs: probsCopy,
        prevGrid: prevCopy,
        activePlayer,
        autoAdvance,
        mctsSims: 0,
        overrideMasks: [...overrideMasks],
        startCorner,
        twoPlayerMode,
        pendingCloudTarget: mctsSims,
      });
      // Phase 2: stream deep native C++20 MCTS refinement from Cloud Run
      const bodyObj = {
        grid: Array.from(gridCopy),
        probs: probsCopy ? Array.from(probsCopy) : null,
        prevGrid: prevCopy ? Array.from(prevCopy) : null,
        activePlayer,
        autoAdvance,
        mctsSims,
        overrideMasks: [...overrideMasks],
        startCorner,
        twoPlayerMode,
      };
      const localFallbackPayload = {
        requestId: reqId,
        grid: gridCopy,
        probs: probsCopy,
        prevGrid: prevCopy,
        activePlayer,
        autoAdvance,
        mctsSims: Math.min(mctsSims, LOCAL_MAX_SIMS),
        overrideMasks: [...overrideMasks],
        startCorner,
        twoPlayerMode,
      };
      this._streamCloud(reqId, bodyObj, localFallbackPayload);
      return reqId;
    }

    const clampedLocalSims = mctsSims > 0 ? Math.min(mctsSims, LOCAL_MAX_SIMS) : 0;
    this.busy = Boolean(this.worker);
    this._dispatchLocal({
      requestId: reqId,
      grid: gridCopy,
      probs: probsCopy,
      prevGrid: prevCopy,
      activePlayer,
      autoAdvance,
      mctsSims: clampedLocalSims,
      overrideMasks: [...overrideMasks],
      startCorner,
      twoPlayerMode,
    });
    return reqId;
  }

  /** Stop any in-flight local or cloud search (e.g. the board changed) without starting a new one. */
  cancel() {
    const reqId = ++this.latestRequestId;
    this.busy = false;
    if (this.cloudAbort) {
      this.cloudAbort.abort();
      this.cloudAbort = null;
    }
    if (this.worker) this.worker.postMessage({ type: 'cancel', requestId: reqId });
  }
}
