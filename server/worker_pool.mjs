// Pool of persistent native C++20 coach_server_worker processes.
// Provides validation, bounded queueing, per-request timeouts, cancellation,
// streaming slices, and automatic respawn on worker crash.
import { spawn } from 'node:child_process';
import readline from 'node:readline';

export const MAX_SIMS = 1024;
const MAX_QUEUE = 32;
const DEFAULT_TIMEOUT_MS = 15_000;

function toHex(arr) {
  return Buffer.from(arr).toString('hex');
}

function validateIntArray(arr, expectedLen, min, max, name) {
  if (!Array.isArray(arr) || arr.length !== expectedLen) {
    return { error: `${name} must be an array of length ${expectedLen}` };
  }
  const out = new Uint8Array(expectedLen);
  for (let i = 0; i < expectedLen; i++) {
    const v = arr[i];
    if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) {
      return { error: `${name}[${i}] must be an integer in ${min}..${max}` };
    }
    out[i] = v;
  }
  return { value: out };
}

export function validateAnalyzeBody(body) {
  if (!body || typeof body !== 'object') return { error: 'JSON body required' };
  const gridRes = validateIntArray(body.grid, 400, 0, 4, 'grid');
  if (gridRes.error) return gridRes;

  let probs = null;
  if (body.probs != null) {
    const pRes = validateIntArray(body.probs, 2000, 0, 255, 'probs');
    if (pRes.error) return pRes;
    probs = pRes.value;
  }

  let prevGrid = null;
  if (body.prevGrid != null) {
    const prevRes = validateIntArray(body.prevGrid, 400, 0, 4, 'prevGrid');
    if (prevRes.error) return prevRes;
    prevGrid = prevRes.value;
  }

  const activePlayer = body.activePlayer ?? 0;
  if (!Number.isInteger(activePlayer) || activePlayer < 0 || activePlayer > 3) {
    return { error: 'activePlayer must be an integer in 0..3' };
  }

  let mctsSims = body.mctsSims ?? 96;
  if (typeof mctsSims !== 'number' || !Number.isFinite(mctsSims)) {
    return { error: 'mctsSims must be a number' };
  }
  mctsSims = Math.max(0, Math.min(MAX_SIMS, Math.round(mctsSims)));

  const overrideMasks = [-1, -1, -1, -1];
  if (body.overrideMasks != null) {
    if (!Array.isArray(body.overrideMasks) || body.overrideMasks.length !== 4) {
      return { error: 'overrideMasks must be an array of 4 integers' };
    }
    for (let i = 0; i < 4; i++) {
      const m = body.overrideMasks[i];
      if (!Number.isInteger(m) || m < -1 || m >= (1 << 21)) {
        return { error: `overrideMasks[${i}] must be -1 or a 21-bit mask` };
      }
      overrideMasks[i] = m;
    }
  }

  const startCorner = body.startCorner ?? -1;
  if (!Number.isInteger(startCorner) || startCorner < -1 || startCorner > 3) {
    return { error: 'startCorner must be an integer in -1..3' };
  }

  const twoPlayerMode = Boolean(body.twoPlayerMode);
  const autoAdvance = body.autoAdvance !== false;

  return {
    value: {
      grid: gridRes.value,
      probs,
      prevGrid,
      activePlayer,
      mctsSims,
      overrideMasks,
      startCorner,
      twoPlayerMode,
      autoAdvance,
    },
  };
}

class WorkerSlot {
  constructor(binaryPath, onIdle) {
    this.binaryPath = binaryPath;
    this.onIdle = onIdle;
    this.proc = null;
    this.rl = null;
    this.ready = false;
    this.busy = false;
    this.closed = false;
    this.activeJob = null;
    this.readyPromise = null;
    this._spawn();
  }

  _spawn() {
    if (this.closed) return;
    this.ready = false;
    this.busy = true;
    const proc = spawn(this.binaryPath, [], { stdio: ['pipe', 'pipe', 'pipe'] });
    this.proc = proc;
    const rl = readline.createInterface({ input: proc.stdout });
    this.rl = rl;

    let resolveReady;
    let rejectReady;
    this.readyPromise = new Promise((res, rej) => {
      resolveReady = res;
      rejectReady = rej;
    });

    rl.on('line', (line) => {
      if (!this.ready) {
        if (line === 'READY') {
          this.ready = true;
          this.busy = false;
          resolveReady();
          this.onIdle(this);
        }
        return;
      }
      this._handleLine(line);
    });

    proc.stderr.on('data', (chunk) => {
      process.stderr.write(`[coach-worker] ${chunk}`);
    });

    proc.on('error', (err) => {
      if (!this.ready) rejectReady(err);
      this._failActive(err);
    });

    proc.on('exit', (code, signal) => {
      if (this.proc !== proc) return;
      rl.close();
      const err = new Error(`coach_server_worker exited (code=${code}, signal=${signal})`);
      if (!this.ready) rejectReady(err);
      this._failActive(err);
      this.proc = null;
      this.rl = null;
      this.ready = false;
      this.busy = false;
      if (!this.closed) {
        setTimeout(() => this._spawn(), 100);
      }
    });
  }

  _failActive(err) {
    const job = this.activeJob;
    if (!job) return;
    this.activeJob = null;
    job.cleanup();
    job.reject(err);
  }

  _finishActive() {
    const job = this.activeJob;
    this.activeJob = null;
    this.busy = false;
    if (job) {
      job.cleanup();
      job.resolve();
    }
    if (!this.closed && this.ready) this.onIdle(this);
  }

  _handleLine(line) {
    const job = this.activeJob;
    if (!job) return;
    if (line.startsWith('CHUNK ')) {
      // CHUNK <reqId> <simsDone> <final> <player> <transitionJson|null> <resultJson>
      const parts = [];
      let pos = 0;
      for (let i = 0; i < 5; i++) {
        const sp = line.indexOf(' ', pos);
        if (sp < 0) { this._failActive(new Error('Malformed CHUNK line')); return; }
        parts.push(line.slice(pos, sp));
        pos = sp + 1;
      }
      const rest = line.slice(pos);
      const resultSp = rest.indexOf(' ');
      if (resultSp < 0) { this._failActive(new Error('Malformed CHUNK payload')); return; }
      const transitionRaw = rest.slice(0, resultSp);
      const resultRaw = rest.slice(resultSp + 1);
      // Note: transitionJson has no spaces because wasm_coach outputs compact JSON.
      try {
        const data = JSON.parse(resultRaw);
        const transition = transitionRaw === 'null' ? null : JSON.parse(transitionRaw);
        const effectivePlayer = Number(parts[4]);
        const isFinal = parts[3] === '1';
        data.transition = transition;
        data.activePlayer = effectivePlayer;
        job.onChunk?.(data, isFinal);
        if (isFinal) this._finishActive();
      } catch (err) {
        this._failActive(err);
      }
    } else if (line.startsWith('REPAIRED ')) {
      const sp1 = line.indexOf(' ');
      const sp2 = line.indexOf(' ', sp1 + 1);
      if (sp2 < 0) { this._failActive(new Error('Malformed REPAIRED line')); return; }
      try {
        const data = JSON.parse(line.slice(sp2 + 1));
        job.onChunk?.(data, true);
        this._finishActive();
      } catch (err) {
        this._failActive(err);
      }
    } else if (line.startsWith('CANCELLED ')) {
      this._finishActive();
    } else if (line.startsWith('ERROR ')) {
      this._failActive(new Error(`Worker error: ${line}`));
    }
  }

  sendCancel() {
    if (this.proc && this.proc.stdin.writable && this.activeJob && !this.activeJob.cancelSent) {
      this.activeJob.cancelSent = true;
      try {
        this.proc.stdin.write('CANCEL\n');
      } catch {
        // Ignore broken pipe
      }
    }
  }

  run(lines, { onChunk, signal, timeoutMs }) {
    if (!this.proc || !this.ready || this.busy) {
      return Promise.reject(new Error('Worker slot unavailable'));
    }
    this.busy = true;
    return new Promise((resolve, reject) => {
      let timer = null;
      const onAbort = () => {
        this.sendCancel();
      };
      const cleanup = () => {
        if (timer) clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onAbort);
      };
      timer = setTimeout(() => {
        const err = new Error('Worker request timed out');
        this._failActive(err);
        try { this.proc?.kill('SIGKILL'); } catch { /* ignore */ }
      }, timeoutMs);
      if (signal) {
        if (signal.aborted) {
          cleanup();
          this.busy = false;
          resolve();
          this.onIdle(this);
          return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
      }
      this.activeJob = { onChunk, resolve, reject, cleanup, cancelSent: false };
      try {
        this.proc.stdin.write(`${lines.join('\n')}\n`);
      } catch (err) {
        this._failActive(err);
      }
    });
  }

  close() {
    this.closed = true;
    const job = this.activeJob;
    if (job) {
      this.activeJob = null;
      job.cleanup();
      job.reject(new Error('Worker pool closing'));
    }
    if (this.proc) {
      try { this.proc.stdin.write('QUIT\n'); } catch { /* ignore */ }
      const p = this.proc;
      setTimeout(() => {
        if (!p.killed) p.kill('SIGTERM');
      }, 200).unref();
    }
  }
}

export class CoachWorkerPool {
  constructor({
    binaryPath,
    size = Number(process.env.WORKER_POOL_SIZE || 4),
    maxQueue = MAX_QUEUE,
    timeoutMs = DEFAULT_TIMEOUT_MS,
  }) {
    this.binaryPath = binaryPath;
    this.size = Math.max(1, Math.min(16, size));
    this.maxQueue = maxQueue;
    this.timeoutMs = timeoutMs;
    this.nextReqId = 1;
    this.queue = [];
    this.slots = [];
    for (let i = 0; i < this.size; i++) {
      this.slots.push(new WorkerSlot(binaryPath, () => this._drain()));
    }
  }

  async waitReady() {
    await Promise.all(this.slots.map((s) => s.readyPromise));
  }

  _drain() {
    while (this.queue.length > 0) {
      const slot = this.slots.find((s) => s.ready && !s.busy);
      if (!slot) return;
      const item = this.queue.shift();
      if (item.signal?.aborted) {
        item.resolve();
        continue;
      }
      slot.run(item.lines, {
        onChunk: item.onChunk,
        signal: item.signal,
        timeoutMs: this.timeoutMs,
      }).then(item.resolve, item.reject);
    }
  }

  _enqueue(lines, { onChunk, signal }) {
    if (signal?.aborted) return Promise.resolve();
    const idle = this.slots.find((s) => s.ready && !s.busy);
    if (idle) {
      return idle.run(lines, { onChunk, signal, timeoutMs: this.timeoutMs });
    }
    if (this.queue.length >= this.maxQueue) {
      const err = new Error('Worker pool overloaded');
      err.statusCode = 503;
      return Promise.reject(err);
    }
    return new Promise((resolve, reject) => {
      const item = { lines, onChunk, signal, resolve, reject };
      if (signal) {
        signal.addEventListener('abort', () => {
          const idx = this.queue.indexOf(item);
          if (idx >= 0) {
            this.queue.splice(idx, 1);
            resolve();
          }
        }, { once: true });
      }
      this.queue.push(item);
    });
  }

  async analyze(opts, { onChunk, signal } = {}) {
    const reqId = `r${this.nextReqId++}`;
    const hasPrev = opts.prevGrid ? 1 : 0;
    const hasProbs = opts.probs ? 1 : 0;
    const sliceSims = opts.mctsSims <= 48 ? 16 : opts.mctsSims <= 192 ? 32 : 64;
    const ov = opts.overrideMasks?.[opts.activePlayer] ?? -1;
    const header = [
      'ANALYZE',
      reqId,
      opts.activePlayer,
      opts.mctsSims,
      ov,
      opts.startCorner ?? -1,
      opts.twoPlayerMode ? 1 : 0,
      opts.autoAdvance ? 1 : 0,
      hasPrev,
      hasProbs,
      sliceSims,
    ].join(' ');
    const lines = [header, toHex(opts.grid)];
    if (hasPrev) lines.push(toHex(opts.prevGrid));
    if (hasProbs) lines.push(toHex(opts.probs));
    await this._enqueue(lines, { onChunk, signal });
  }

  async repair({ grid, probs = null, activePlayer = 0, overrideMask = -1, twoPlayerMode = false }, { signal } = {}) {
    const reqId = `p${this.nextReqId++}`;
    const hasProbs = probs ? 1 : 0;
    const header = ['REPAIR', reqId, activePlayer, overrideMask, twoPlayerMode ? 1 : 0, hasProbs].join(' ');
    const lines = [header, toHex(grid)];
    if (hasProbs) lines.push(toHex(probs));
    let result = null;
    await this._enqueue(lines, {
      onChunk: (data) => { result = data; },
      signal,
    });
    return result;
  }

  close() {
    for (const item of this.queue) item.reject(new Error('Worker pool closing'));
    this.queue.length = 0;
    for (const slot of this.slots) slot.close();
  }
}
