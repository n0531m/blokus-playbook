// Integration tests for the Cloud Run Express server + native C++20 coach_server_worker pool.
// Tests /api/health, /api/analyze (JSON & SSE), WASM parity, disconnect cancellation, 400s, and 429s.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { createApp } from '../server/app.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

// Load demo board + reference WASM results to verify native server parity
const { default: createBlokusCoach } = await import(
  pathToFileURL(path.join(repoRoot, 'docs/wasm/blokus_coach.mjs')).href
);
const wasm = await createBlokusCoach({
  wasmBinary: fs.readFileSync(path.join(repoRoot, 'docs/wasm/blokus_coach.wasm')),
  locateFile: (f) => path.join(repoRoot, 'docs/wasm', f),
});
wasm._init_engine();
wasm._load_demo_board();
const demoGrid = Array.from(wasm.HEAPU8.subarray(wasm._get_grid_ptr(), wasm._get_grid_ptr() + 400));

function wasmAnalyze(player, sims) {
  wasm._analyze_board(player, sims, -1, -1, 0);
  return JSON.parse(wasm.UTF8ToString(wasm._get_result_ptr()));
}
const stripMoves = (res) => res.moves.map((m) => `${m.pieceName}|${JSON.stringify(m.cells)}`);

const { app, pool, close } = createApp({
  workerPoolSize: 2,
  analyzeRateLimit: { windowMs: 60_000, max: 12 },
});
await pool.waitReady();

const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const { port } = server.address();
const baseUrl = `http://127.0.0.1:${port}`;

try {
  // 1. Health endpoint
  {
    const res = await fetch(`${baseUrl}/api/health`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    const json = await res.json();
    assert.equal(json.ok, true);
    assert.equal(json.engine, 'native-cpp20');
    assert.equal(json.maxSims, 1024);
    assert.equal(json.features.deepCoach, true);
  }

  // 2. JSON analyze: 0 sims, 96 sims (parity with shipped WASM), and 512 sims
  for (const [player, sims] of [[0, 0], [0, 96], [2, 96]]) {
    const res = await fetch(`${baseUrl}/api/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ grid: demoGrid, activePlayer: player, mctsSims: sims }),
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.engine, 'cloud');
    assert.equal(data.searching, false);
    assert.equal(data.mctsSims, sims);
    const ref = wasmAnalyze(player, sims);
    assert.deepEqual(stripMoves(data), stripMoves(ref), `Native server != WASM for player=${player} sims=${sims}`);
  }
  {
    const res = await fetch(`${baseUrl}/api/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ grid: demoGrid, activePlayer: 1, mctsSims: 512 }),
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.mctsSims, 512);
    assert.ok(data.moves.length >= 1 && data.moves.length <= 3);
    for (const mv of data.moves) {
      for (const [r, c] of mv.cells) assert.equal(demoGrid[r * 20 + c], 0);
    }
  }

  // 3. SSE streaming analyze
  {
    const res = await fetch(`${baseUrl}/api/analyze?stream=1`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify({ grid: demoGrid, activePlayer: 0, mctsSims: 96 }),
    });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /text\/event-stream/);
    const text = await res.text();
    const events = text.trim().split('\n\n').map((block) => {
      const lines = block.split('\n');
      const event = lines.find((l) => l.startsWith('event:'))?.slice(6).trim();
      const data = JSON.parse(lines.find((l) => l.startsWith('data:'))?.slice(5).trim());
      return { event, data };
    });
    assert.ok(events.length >= 3, `Expected multiple SSE events, got ${events.length}`);
    assert.equal(events[0].event, 'update');
    assert.equal(events[0].data.mctsSims, 0);
    assert.equal(events[0].data.searching, true);
    for (let i = 1; i < events.length; i++) {
      assert.ok(events[i].data.mctsSims > events[i - 1].data.mctsSims);
    }
    const doneEvents = events.filter((e) => e.event === 'done');
    assert.equal(doneEvents.length, 1);
    assert.equal(doneEvents[0].data.mctsSims, 96);
    assert.equal(doneEvents[0].data.searching, false);
    assert.deepEqual(stripMoves(doneEvents[0].data), stripMoves(wasmAnalyze(0, 96)));
  }

  // 4. Client disconnect abort does not break the worker pool
  {
    const ac = new AbortController();
    const fetchPromise = fetch(`${baseUrl}/api/analyze?stream=1`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify({ grid: demoGrid, activePlayer: 3, mctsSims: 512 }),
      signal: ac.signal,
    });
    setTimeout(() => ac.abort(), 30);
    await fetchPromise.catch(() => {});
    // Follow-up request must still succeed promptly
    const res = await fetch(`${baseUrl}/api/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ grid: demoGrid, activePlayer: 3, mctsSims: 0 }),
    });
    assert.equal(res.status, 200);
  }

  // 5. Validation errors (400)
  {
    const bad1 = await fetch(`${baseUrl}/api/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ grid: [1, 2, 3], activePlayer: 0 }),
    });
    assert.equal(bad1.status, 400);
    const bad2 = await fetch(`${baseUrl}/api/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ grid: demoGrid, activePlayer: 9 }),
    });
    assert.equal(bad2.status, 400);
  }

  // 6. Native REPAIR helper works
  {
    const repaired = await pool.repair({ grid: Uint8Array.from(demoGrid), activePlayer: 0 });
    assert.ok(repaired && Array.isArray(repaired.repairs) && repaired.legalCount > 0);
  }

  // 7. Rate limit (429) — we already sent 8 valid/invalid requests against limit 12
  {
    let hit429 = false;
    for (let i = 0; i < 10; i++) {
      const r = await fetch(`${baseUrl}/api/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ grid: demoGrid, activePlayer: 0, mctsSims: 0 }),
      });
      if (r.status === 429) { hit429 = true; break; }
    }
    assert.equal(hit429, true, 'Expected rate limiter to return HTTP 429');
  }

  // 8. Static files served, unknown /api/* returns 404
  {
    const html = await fetch(`${baseUrl}/`);
    assert.equal(html.status, 200);
    assert.match(await html.text(), /Blokus AR/);
    const nf = await fetch(`${baseUrl}/api/does-not-exist`);
    assert.equal(nf.status, 404);
  }

  console.log('[PASS] Cloud Run server & native C++20 worker tests passed (health, parity, SSE, cancel, 400, repair, 429, static).');
} finally {
  server.closeAllConnections?.();
  server.close();
  close();
}
