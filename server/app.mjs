// Express application factory for the Blokus Playbook Cloud Run backend.
// Exported separately from index.mjs so tests/test_server.mjs can spin up ephemeral instances.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { createRateLimiter } from './rate_limit.mjs';
import { CoachWorkerPool, MAX_SIMS, validateAnalyzeBody } from './worker_pool.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

export function createApp({
  workerPool = null,
  workerBinary = path.join(repoRoot, 'build/coach_server_worker'),
  workerPoolSize,
  docsDir = path.join(repoRoot, 'docs'),
  analyzeRateLimit = { windowMs: 60_000, max: 60 },
  extraRoutes = null,
  features = {},
} = {}) {
  const pool = workerPool || new CoachWorkerPool({
    binaryPath: workerBinary,
    ...(workerPoolSize ? { size: workerPoolSize } : {}),
  });
  const ownsPool = !workerPool;

  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  app.use((_req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  app.use('/api/analyze', express.json({ limit: '64kb' }));

  const analyzeLimiter = createRateLimiter(analyzeRateLimit);

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      engine: 'native-cpp20',
      maxSims: MAX_SIMS,
      features: {
        deepCoach: true,
        auth: Boolean(features.auth),
        storage: Boolean(features.storage),
        vision: Boolean(features.vision),
      },
    });
  });

  app.post('/api/analyze', analyzeLimiter, async (req, res) => {
    const parsed = validateAnalyzeBody(req.body);
    if (parsed.error) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    const opts = parsed.value;
    const stream = Boolean(
      req.query.stream === '1' ||
      (req.headers.accept && req.headers.accept.includes('text/event-stream')),
    );
    const t0 = Date.now();
    const ac = new AbortController();
    let clientClosed = false;
    res.on('close', () => {
      if (!res.writableEnded) {
        clientClosed = true;
        ac.abort();
      }
    });

    if (stream) {
      res.status(200);
      res.set('Content-Type', 'text/event-stream; charset=utf-8');
      res.set('Cache-Control', 'no-cache, no-transform');
      res.set('Connection', 'keep-alive');
      res.set('X-Accel-Buffering', 'no');
      res.flushHeaders?.();

      const sendEvent = (event, payload) => {
        if (clientClosed || res.writableEnded) return;
        res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
      };

      try {
        await pool.analyze(opts, {
          signal: ac.signal,
          onChunk: (data, isFinal) => {
            const payload = {
              ...data,
              engine: 'cloud',
              targetSims: opts.mctsSims,
              searching: !isFinal,
              elapsedMs: Date.now() - t0,
            };
            sendEvent(isFinal ? 'done' : 'update', payload);
          },
        });
        if (!clientClosed && !res.writableEnded) res.end();
      } catch (err) {
        if (clientClosed) return;
        const code = err.statusCode || 500;
        sendEvent('error', { error: code === 503 ? 'overloaded' : 'analysis_failed' });
        if (!res.writableEnded) res.end();
      }
      return;
    }

    let finalData = null;
    try {
      await pool.analyze(opts, {
        signal: ac.signal,
        onChunk: (data, isFinal) => {
          if (isFinal || !finalData) finalData = data;
        },
      });
      if (clientClosed || res.writableEnded) return;
      if (!finalData) {
        res.status(500).json({ error: 'no_result' });
        return;
      }
      res.json({
        ...finalData,
        engine: 'cloud',
        targetSims: opts.mctsSims,
        searching: false,
        elapsedMs: Date.now() - t0,
      });
    } catch (err) {
      if (clientClosed || res.writableEnded) return;
      const code = err.statusCode || 500;
      res.status(code).json({ error: code === 503 ? 'overloaded' : 'analysis_failed' });
    }
  });

  if (typeof extraRoutes === 'function') {
    extraRoutes(app, { pool });
  }

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'not_found' });
  });

  app.use(express.static(docsDir, {
    setHeaders: (res, filePath) => {
      if (filePath.endsWith(`${path.sep}sw.js`) || filePath.endsWith('.html')) {
        res.setHeader('Cache-Control', 'no-cache');
      }
    },
  }));

  return {
    app,
    pool,
    close: () => {
      if (ownsPool) pool.close();
    },
  };
}
