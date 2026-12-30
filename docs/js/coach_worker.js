import createBlokusCoach from '../wasm/blokus_coach.mjs';
import { initCoachModule, readDemoGrid, runAnalyze } from './coach_core.js';

let wasm = null;
let ptrs = null;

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

    if (msg.type === 'analyze') {
      const data = runAnalyze(wasm, ptrs, msg);
      self.postMessage({ type: 'result', requestId: msg.requestId, data, elapsedMs: data.elapsedMs });
    }
  } catch (err) {
    self.postMessage({
      type: 'error',
      requestId: msg.requestId,
      message: err?.message || String(err),
    });
  }
};
