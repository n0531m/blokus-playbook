import createBlokusCoach from '../wasm/blokus_coach.mjs';
import { initCoachModule, readDemoGrid, runAnalyze, runProgressiveSearch, stopSearch } from './coach_core.js';

let wasm = null;
let ptrs = null;
// Id of the newest analyze request; a running progressive search abandons itself once this changes
let currentRequestId = 0;

// Un-clamped macrotask yield (setTimeout(0) is clamped to >=4ms after a few nested calls), so
// queued main-thread messages get dispatched between search slices.
const yieldChannel = new MessageChannel();
const yieldQueue = [];
yieldChannel.port1.onmessage = () => yieldQueue.shift()?.();
function yieldToEventLoop() {
  return new Promise((resolve) => {
    yieldQueue.push(resolve);
    yieldChannel.port2.postMessage(0);
  });
}

self.onmessage = async (event) => {
  const msg = event.data;
  if (!msg || !msg.type) return;

  try {
    if (msg.type === 'init') {
      wasm = await createBlokusCoach();
      const res = initCoachModule(wasm);
      ptrs = res.ptrs;
      self.postMessage({ type: 'ready', catalog: res.catalog });
      return;
    }

    if (!wasm) {
      self.postMessage({ type: 'error', requestId: msg.requestId, message: 'WASM not initialized' });
      return;
    }

    if (msg.type === 'load_demo') {
      const grid = readDemoGrid(wasm, ptrs);
      self.postMessage({ type: 'demo', requestId: msg.requestId, grid }, [grid.buffer]);
      return;
    }

    if (msg.type === 'cancel') {
      currentRequestId = msg.requestId ?? currentRequestId + 1;
      stopSearch(wasm);
      return;
    }

    if (msg.type === 'analyze') {
      const reqId = msg.requestId;
      currentRequestId = reqId;
      if (msg.mctsSims > 0) {
        let first = !msg.skipFirstUpdate;
        await runProgressiveSearch(wasm, ptrs, msg, {
          yieldFn: yieldToEventLoop,
          isStale: () => currentRequestId !== reqId,
          onUpdate: (data, final) => {
            if (msg.skipFirstUpdate && data.mctsSims === 0 && !final) return;
            self.postMessage({ type: 'result', requestId: reqId, data, elapsedMs: data.elapsedMs, final, update: !first });
            first = false;
          },
        });
      } else {
        const data = runAnalyze(wasm, ptrs, msg);
        const pendingTarget = Number(msg.pendingCloudTarget || 0);
        if (pendingTarget > 0) {
          data.targetSims = pendingTarget;
          data.searching = true;
          data.engine = 'cloud';
        }
        self.postMessage({
          type: 'result',
          requestId: reqId,
          data,
          elapsedMs: data.elapsedMs,
          final: pendingTarget <= 0,
          update: false,
        });
      }
    }
  } catch (err) {
    self.postMessage({
      type: 'error',
      requestId: msg.requestId,
      message: err?.message || String(err),
    });
  }
};
