// REST routes for Firebase config, saved games, shareable boards, and vision benchmark fixtures.
// Accepts dependency-injected store/auth/storage adapters so tests/test_server.mjs can run offline.
import crypto from 'node:crypto';
import express from 'express';
import { makeAuthMiddleware } from './firebase.mjs';
import { createRateLimiter } from './rate_limit.mjs';

const GRID_RE = /^[.BYRG]{400}$/;
const ROW_RE = /^[.BYRG]{20}$/;
const MAX_FIXTURE_BYTES = 4 * 1024 * 1024;
const MAX_GAMES_LIST = 30;
const MAX_MOVES = 120;
const VALID_COLORS = new Set([0, 1, 2, 3]);

function detectImageType(buf) {
  if (buf.length >= 8 &&
      buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
      buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a) {
    return { mime: 'image/png', ext: 'png' };
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { mime: 'image/jpeg', ext: 'jpg' };
  }
  return null;
}

function validateGameInput(body) {
  if (!body || typeof body !== 'object') return { error: 'JSON body required' };
  const title = typeof body.title === 'string' ? body.title.trim() : '';
  if (!title || title.length > 120) return { error: 'title must be 1..120 characters' };
  if (typeof body.grid !== 'string' || !GRID_RE.test(body.grid)) {
    return { error: 'grid must be a 400-character string of .BYRG' };
  }
  const activePlayer = body.activePlayer;
  if (!VALID_COLORS.has(activePlayer)) return { error: 'activePlayer must be 0..3' };
  const twoPlayerMode = Boolean(body.twoPlayerMode);
  const rawHistory = Array.isArray(body.moveHistory) ? body.moveHistory : [];
  if (rawHistory.length > MAX_MOVES) return { error: `moveHistory max ${MAX_MOVES} items` };
  const moveHistory = rawHistory.map((m) => ({
    player: VALID_COLORS.has(m?.player) ? m.player : 0,
    pieceName: typeof m?.pieceName === 'string' ? m.pieceName.slice(0, 8) : '?',
    legal: Boolean(m?.legal),
  }));
  return { value: { title, grid: body.grid, activePlayer, twoPlayerMode, moveHistory } };
}

function validateShareInput(body) {
  if (!body || typeof body !== 'object') return { error: 'JSON body required' };
  const title = typeof body.title === 'string' ? body.title.trim().slice(0, 120) : 'Shared Blokus Board';
  if (typeof body.grid !== 'string' || !GRID_RE.test(body.grid)) {
    return { error: 'grid must be a 400-character string of .BYRG' };
  }
  const activePlayer = body.activePlayer;
  if (!VALID_COLORS.has(activePlayer)) return { error: 'activePlayer must be 0..3' };
  return { value: { title: title || 'Shared Blokus Board', grid: body.grid, activePlayer, twoPlayerMode: Boolean(body.twoPlayerMode) } };
}

function validateFixtureInput(body) {
  if (!body || typeof body !== 'object') return { error: 'JSON body required' };
  if (typeof body.imageBase64 !== 'string' || !body.imageBase64.length) {
    return { error: 'imageBase64 required' };
  }
  const rawB64 = body.imageBase64.replace(/^data:image\/[a-z+]+;base64,/i, '');
  // Reject wildly oversized strings before decoding
  if (rawB64.length > Math.ceil((MAX_FIXTURE_BYTES * 4) / 3) + 64) {
    return { error: 'Image exceeds 4 MB limit', status: 413 };
  }
  const imgBuf = Buffer.from(rawB64, 'base64');
  if (imgBuf.length === 0 || imgBuf.length > MAX_FIXTURE_BYTES) {
    return { error: 'Image exceeds 4 MB limit', status: 413 };
  }
  const fmt = detectImageType(imgBuf);
  if (!fmt) return { error: 'Only PNG and JPEG images are supported' };

  if (!Array.isArray(body.corners) || body.corners.length !== 4) {
    return { error: 'corners must list 4 {x, y} objects' };
  }
  const corners = body.corners.map((p) => ({ x: Number(p?.x), y: Number(p?.y) }));
  if (corners.some((p) => !Number.isFinite(p.x) || !Number.isFinite(p.y) || p.x < -2000 || p.x > 10000 || p.y < -2000 || p.y > 10000)) {
    return { error: 'Invalid corner coordinates' };
  }
  if (!Array.isArray(body.grid) || body.grid.length !== 20 || body.grid.some((r) => typeof r !== 'string' || !ROW_RE.test(r))) {
    return { error: 'grid must be 20 rows of 20 characters (.BYRG)' };
  }
  const satThreshold = Number(body.satThreshold ?? 0.28);
  if (!Number.isFinite(satThreshold) || satThreshold < 0.05 || satThreshold > 0.9) {
    return { error: 'satThreshold out of range' };
  }
  const source = (body.source === 'camera' || body.source === 'photo') ? body.source : 'photo';
  const note = typeof body.note === 'string' ? body.note.trim().slice(0, 300) : '';
  return { value: { imgBuf, fmt, corners, grid: body.grid, satThreshold, source, note } };
}

function createFirestoreStore(db, bucket, bucketName) {
  return {
    async listGames(uid) {
      const snap = await db.collection('games')
        .where('ownerId', '==', uid)
        .limit(100)
        .get();
      const rows = snap.docs.map((d) => {
        const data = d.data();
        const createdIso = data.createdAt?.toDate?.()?.toISOString?.() || data.createdAt || '';
        const updatedIso = data.updatedAt?.toDate?.()?.toISOString?.() || data.updatedAt || '';
        return {
          id: d.id,
          title: data.title,
          grid: data.grid,
          activePlayer: data.activePlayer,
          twoPlayerMode: data.twoPlayerMode,
          moveHistory: data.moveHistory || [],
          createdAt: createdIso,
          updatedAt: updatedIso,
        };
      });
      rows.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
      return rows.slice(0, MAX_GAMES_LIST);
    },
    async countGames(uid) {
      const snap = await db.collection('games').where('ownerId', '==', uid).limit(101).get();
      return snap.size;
    },
    async createGame(uid, payload) {
      const now = new Date();
      const docRef = db.collection('games').doc();
      await docRef.set({
        ownerId: uid,
        ...payload,
        createdAt: now,
        updatedAt: now,
      });
      return { id: docRef.id, ...payload, createdAt: now.toISOString(), updatedAt: now.toISOString() };
    },
    async getGame(id) {
      const snap = await db.collection('games').doc(id).get();
      return snap.exists ? { id: snap.id, ...snap.data() } : null;
    },
    async deleteGame(id) {
      await db.collection('games').doc(id).delete();
    },
    async createShare(uid, payload) {
      const shareId = crypto.randomBytes(12).toString('base64url');
      const now = new Date();
      await db.collection('sharedBoards').doc(shareId).set({
        ownerId: uid,
        ...payload,
        createdAt: now,
      });
      return { shareId, ...payload, createdAt: now.toISOString() };
    },
    async getShare(shareId) {
      const snap = await db.collection('sharedBoards').doc(shareId).get();
      if (!snap.exists) return null;
      const d = snap.data();
      return {
        shareId: snap.id,
        title: d.title,
        grid: d.grid,
        activePlayer: d.activePlayer,
        twoPlayerMode: d.twoPlayerMode,
        createdAt: d.createdAt?.toDate?.()?.toISOString?.() || d.createdAt,
      };
    },
    async saveFixture(uid, payload) {
      const fixtureId = `${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}-${crypto.randomBytes(4).toString('hex')}`;
      const objectPath = `fixtures/${uid}/${fixtureId}.${payload.fmt.ext}`;
      const file = bucket.file(objectPath);
      await file.save(payload.imgBuf, {
        contentType: payload.fmt.mime,
        resumable: false,
        metadata: { cacheControl: 'private, max-age=31536000' },
      });
      const gcsUri = `gs://${bucketName}/${objectPath}`;
      const now = new Date();
      await db.collection('fixtures').doc(fixtureId).set({
        ownerId: uid,
        gcsUri,
        corners: payload.corners,
        grid: payload.grid,
        satThreshold: payload.satThreshold,
        source: payload.source,
        note: payload.note,
        createdAt: now,
      });
      return { id: fixtureId, gcsUri, createdAt: now.toISOString() };
    },
  };
}

export function mountDataRoutes(app, {
  webConfig = null,
  verifyTokenFn = null,
  store = null,
  db = null,
  bucket = null,
  bucketName = '',
  hasStorage = false,
  shareRateLimit = { windowMs: 60_000, max: 30 },
  fixtureRateLimit = { windowMs: 60_000, max: 10 },
} = {}) {
  const dataStore = store || (db ? createFirestoreStore(db, bucket, bucketName) : null);
  const storageReady = store ? hasStorage : Boolean(bucket && db);
  const requireAuth = makeAuthMiddleware(verifyTokenFn);
  const shareLimiter = createRateLimiter(shareRateLimit);
  const fixtureLimiter = createRateLimiter(fixtureRateLimit);

  app.get('/api/config', (_req, res) => {
    if (!webConfig) {
      res.status(404).json({ error: 'firebase_unconfigured' });
      return;
    }
    res.set('Cache-Control', 'public, max-age=300');
    res.json(webConfig);
  });

  app.get('/api/games', requireAuth, async (req, res) => {
    if (!dataStore) { res.status(503).json({ error: 'storage_unavailable' }); return; }
    try {
      const games = await dataStore.listGames(req.user.uid);
      res.json({ games });
    } catch (err) {
      console.error('[games:list]', err?.message || err);
      res.status(500).json({ error: 'games_list_failed' });
    }
  });

  app.post('/api/games', express.json({ limit: '64kb' }), requireAuth, async (req, res) => {
    if (!dataStore) { res.status(503).json({ error: 'storage_unavailable' }); return; }
    const parsed = validateGameInput(req.body);
    if (parsed.error) { res.status(400).json({ error: parsed.error }); return; }
    try {
      if (typeof dataStore.countGames === 'function') {
        const count = await dataStore.countGames(req.user.uid);
        if (count >= 100) {
          res.status(409).json({ error: 'max_games_reached' });
          return;
        }
      }
      const created = await dataStore.createGame(req.user.uid, parsed.value);
      res.status(201).json(created);
    } catch (err) {
      console.error('[games:create]', err?.message || err);
      res.status(500).json({ error: 'game_save_failed' });
    }
  });

  app.delete('/api/games/:id', requireAuth, async (req, res) => {
    if (!dataStore) { res.status(503).json({ error: 'storage_unavailable' }); return; }
    const id = String(req.params.id || '');
    if (!id || id.length > 128 || !/^[a-zA-Z0-9_-]+$/.test(id)) {
      res.status(400).json({ error: 'invalid_game_id' });
      return;
    }
    try {
      const existing = await dataStore.getGame(id);
      if (!existing) { res.status(404).json({ error: 'not_found' }); return; }
      if (existing.ownerId !== req.user.uid) { res.status(403).json({ error: 'forbidden' }); return; }
      await dataStore.deleteGame(id);
      res.json({ ok: true, id });
    } catch (err) {
      console.error('[games:delete]', err?.message || err);
      res.status(500).json({ error: 'game_delete_failed' });
    }
  });

  app.post('/api/shares', express.json({ limit: '32kb' }), requireAuth, async (req, res) => {
    if (!dataStore) { res.status(503).json({ error: 'storage_unavailable' }); return; }
    const parsed = validateShareInput(req.body);
    if (parsed.error) { res.status(400).json({ error: parsed.error }); return; }
    try {
      const created = await dataStore.createShare(req.user.uid, parsed.value);
      res.status(201).json(created);
    } catch (err) {
      console.error('[shares:create]', err?.message || err);
      res.status(500).json({ error: 'share_create_failed' });
    }
  });

  app.get('/api/shares/:shareId', shareLimiter, async (req, res) => {
    if (!dataStore) { res.status(503).json({ error: 'storage_unavailable' }); return; }
    const shareId = String(req.params.shareId || '');
    if (!/^[a-zA-Z0-9_-]{8,32}$/.test(shareId)) {
      res.status(400).json({ error: 'invalid_share_id' });
      return;
    }
    try {
      const board = await dataStore.getShare(shareId);
      if (!board) { res.status(404).json({ error: 'not_found' }); return; }
      // Defensive strip: never expose ownerId on public share reads
      delete board.ownerId;
      res.json(board);
    } catch (err) {
      console.error('[shares:get]', err?.message || err);
      res.status(500).json({ error: 'share_fetch_failed' });
    }
  });

  app.post('/api/fixtures', fixtureLimiter, express.json({ limit: '6mb' }), requireAuth, async (req, res) => {
    if (!dataStore || !storageReady) { res.status(503).json({ error: 'storage_unavailable' }); return; }
    const parsed = validateFixtureInput(req.body);
    if (parsed.error) { res.status(parsed.status || 400).json({ error: parsed.error }); return; }
    try {
      const saved = await dataStore.saveFixture(req.user.uid, parsed.value);
      res.status(201).json(saved);
    } catch (err) {
      console.error('[fixtures:create]', err?.message || err);
      res.status(500).json({ error: 'fixture_save_failed' });
    }
  });
}
