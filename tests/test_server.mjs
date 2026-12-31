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

// ---- Phase 2: Auth, saved games, shareable boards (ownerId stripped), and fixture upload ----
{
  const { mountDataRoutes } = await import('../server/routes_data.mjs');
  const games = new Map();
  const shares = new Map();
  const fixtures = new Map();
  let seq = 1;
  const mockStore = {
    async listGames(uid) {
      return [...games.values()].filter((g) => g.ownerId === uid);
    },
    async countGames(uid) {
      return [...games.values()].filter((g) => g.ownerId === uid).length;
    },
    async createGame(uid, payload) {
      const id = `g${seq++}`;
      const rec = { id, ownerId: uid, ...payload, createdAt: '2026-12-31T00:00:00Z', updatedAt: '2026-12-31T00:00:00Z' };
      games.set(id, rec);
      return rec;
    },
    async getGame(id) {
      return games.get(id) || null;
    },
    async deleteGame(id) {
      games.delete(id);
    },
    async createShare(uid, payload) {
      const shareId = `share_${seq++}abc`;
      const rec = { shareId, ownerId: uid, ...payload, createdAt: '2026-12-31T00:00:00Z' };
      shares.set(shareId, rec);
      return { shareId, ...payload, createdAt: rec.createdAt };
    },
    async getShare(shareId) {
      const r = shares.get(shareId);
      return r ? { ...r } : null;
    },
    async saveFixture(uid, payload) {
      const id = `fix_${seq++}`;
      fixtures.set(id, { id, ownerId: uid, byteLen: payload.imgBuf.length, mime: payload.fmt.mime });
      return { id, gcsUri: `gs://mock-bucket/${uid}/${id}.${payload.fmt.ext}` };
    },
  };
  const mockWebConfig = { apiKey: 'test', projectId: 'test-proj', appId: '1:1:web:1', firestoreDatabaseId: 'test-db' };
  const p2 = createApp({
    workerPoolSize: 1,
    features: { auth: true, storage: true },
    extraRoutes: (a) => mountDataRoutes(a, {
      webConfig: mockWebConfig,
      store: mockStore,
      hasStorage: true,
      verifyTokenFn: async (tok) => {
        if (tok === 'tok-alice') return { uid: 'alice', email: 'alice@example.com' };
        if (tok === 'tok-bob') return { uid: 'bob', email: 'bob@example.com' };
        throw new Error('bad token');
      },
    }),
  });
  await p2.pool.waitReady();
  const s2 = p2.app.listen(0, '127.0.0.1');
  await new Promise((r) => s2.once('listening', r));
  const u2 = `http://127.0.0.1:${s2.address().port}`;
  try {
    const cfgRes = await fetch(`${u2}/api/config`);
    assert.equal(cfgRes.status, 200);
    assert.equal((await cfgRes.json()).projectId, 'test-proj');

    // Unauthenticated games access -> 401
    assert.equal((await fetch(`${u2}/api/games`)).status, 401);

    const gridStr = '.'.repeat(400);
    // Bad grid -> 400
    const badGame = await fetch(`${u2}/api/games`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok-alice' },
      body: JSON.stringify({ title: 'Bad', grid: 'short', activePlayer: 0 }),
    });
    assert.equal(badGame.status, 400);

    // Create + list game
    const createRes = await fetch(`${u2}/api/games`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok-alice' },
      body: JSON.stringify({ title: 'Alice Game', grid: gridStr, activePlayer: 1, twoPlayerMode: false, moveHistory: [{ player: 0, pieceName: 'F5', legal: true }] }),
    });
    assert.equal(createRes.status, 201);
    const created = await createRes.json();
    const listRes = await fetch(`${u2}/api/games`, { headers: { Authorization: 'Bearer tok-alice' } });
    assert.equal(listRes.status, 200);
    assert.equal((await listRes.json()).games.length, 1);

    // Wrong owner delete -> 403; owner delete -> 200
    assert.equal((await fetch(`${u2}/api/games/${created.id}`, {
      method: 'DELETE',
      headers: { Authorization: 'Bearer tok-bob' },
    })).status, 403);
    assert.equal((await fetch(`${u2}/api/games/${created.id}`, {
      method: 'DELETE',
      headers: { Authorization: 'Bearer tok-alice' },
    })).status, 200);

    // Share board -> public GET strips ownerId
    const shRes = await fetch(`${u2}/api/shares`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok-alice' },
      body: JSON.stringify({ title: 'Shared', grid: gridStr, activePlayer: 2, twoPlayerMode: true }),
    });
    assert.equal(shRes.status, 201);
    const { shareId } = await shRes.json();
    const pubRes = await fetch(`${u2}/api/shares/${shareId}`);
    assert.equal(pubRes.status, 200);
    const pubJson = await pubRes.json();
    assert.equal(pubJson.title, 'Shared');
    assert.equal('ownerId' in pubJson, false, 'Public share response must strip ownerId');

    // Fixtures: 401 unauth, 400 non-image magic bytes, 413 oversized, 201 valid PNG
    const validPngB64 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]).toString('base64');
    const fixPayload = {
      imageBase64: validPngB64,
      corners: [{ x: 10, y: 10 }, { x: 100, y: 10 }, { x: 100, y: 100 }, { x: 10, y: 100 }],
      grid: Array(20).fill('.'.repeat(20)),
      satThreshold: 0.28,
      source: 'photo',
      note: 'test fixture',
    };
    assert.equal((await fetch(`${u2}/api/fixtures`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(fixPayload),
    })).status, 401);
    assert.equal((await fetch(`${u2}/api/fixtures`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok-alice' },
      body: JSON.stringify({ ...fixPayload, imageBase64: Buffer.from('not-an-image').toString('base64') }),
    })).status, 400);
    assert.equal((await fetch(`${u2}/api/fixtures`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok-alice' },
      body: JSON.stringify({ ...fixPayload, imageBase64: Buffer.alloc(4 * 1024 * 1024 + 16, 0x89).toString('base64') }),
    })).status, 413);
    const fixOk = await fetch(`${u2}/api/fixtures`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok-alice' },
      body: JSON.stringify(fixPayload),
    });
    assert.equal(fixOk.status, 201);
    console.log('[PASS] Phase 2 data routes tests passed (config, auth 401/403, games CRUD, share strip, fixtures magic-bytes/413).');
  } finally {
    s2.closeAllConnections?.();
    s2.close();
    p2.close();
  }
}

// ---- Phase 3: /api/vision/scan (mock Gemini + real native C++ legality repair) ----
{
  const { mountVisionRoute } = await import('../server/vision_scan.mjs');
  // Deliberately include a bogus stray B cell at (0,10) so the C++ legality repair must flag/repair or accept cleanly
  const rows = Array.from({ length: 20 }, (_, r) => {
    let line = '';
    for (let c = 0; c < 20; c++) line += '.BYRG'[demoGrid[r * 20 + c]];
    return line;
  });
  const badRow = rows[0].split('');
  badRow[10] = 'B';
  rows[0] = badRow.join('');
  const mockGemini = {
    models: {
      generateContent: async () => ({
        text: JSON.stringify({
          corners: [{ x: 200, y: 100 }, { x: 800, y: 120 }, { x: 820, y: 900 }, { x: 180, y: 880 }],
          rows,
          notes: 'Glare streak near top edge.',
        }),
      }),
    },
  };
  const p3 = createApp({
    workerPoolSize: 1,
    features: { vision: true },
    extraRoutes: (a, { pool: wp }) => mountVisionRoute(a, { pool: wp, genaiClient: mockGemini, model: 'mock-gemini' }),
  });
  await p3.pool.waitReady();
  const s3 = p3.app.listen(0, '127.0.0.1');
  await new Promise((r) => s3.once('listening', r));
  const u3 = `http://127.0.0.1:${s3.address().port}`;
  try {
    const h = await (await fetch(`${u3}/api/health`)).json();
    assert.equal(h.features.vision, true);

    // Non-image -> 400
    const badMime = await fetch(`${u3}/api/vision/scan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ imageBase64: Buffer.from('hello').toString('base64') }),
    });
    assert.equal(badMime.status, 400);

    // Oversized -> 413
    const tooBig = await fetch(`${u3}/api/vision/scan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ imageBase64: Buffer.alloc(Math.floor(2.6 * 1024 * 1024), 0xff).toString('base64') }),
    });
    assert.equal(tooBig.status, 413);

    // Valid JPEG header + hintGrid agreeing that (0,10) is empty -> C++ repair flips it back
    const jpegB64 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0]).toString('base64');
    const hintProbs = new Array(2000).fill(0);
    for (let i = 0; i < 400; i++) {
      hintProbs[i * 5 + demoGrid[i]] = 230;
    }
    const okRes = await fetch(`${u3}/api/vision/scan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ imageBase64: jpegB64, hintGrid: demoGrid, hintProbs, activePlayer: 0, twoPlayerMode: false }),
    });
    assert.equal(okRes.status, 200);
    const out = await okRes.json();
    assert.equal(out.grid.length, 400);
    assert.equal(out.corners.length, 4);
    assert.equal(out.model, 'mock-gemini');
    assert.equal(out.rawGeminiGrid[10], 1, 'rawGeminiGrid keeps the raw model cell');
    assert.ok(Array.isArray(out.repairs));
    assert.ok(out.legalCount > 0);
    console.log(`[PASS] Phase 3 vision scan tests passed (400/413 guards, mock Gemini + native C++ repair, repairs=${out.repairs.length}).`);
  } finally {
    s3.closeAllConnections?.();
    s3.close();
    p3.close();
  }
}
