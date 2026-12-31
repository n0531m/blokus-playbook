// Simple per-IP in-memory sliding-window rate limiter for Cloud Run API routes.

export function createRateLimiter({ windowMs = 60_000, max = 60, maxKeys = 5_000 } = {}) {
  const buckets = new Map();

  function prune(now) {
    if (buckets.size <= maxKeys) return;
    for (const [k, stamps] of buckets) {
      const fresh = stamps.filter((t) => now - t < windowMs);
      if (fresh.length === 0) buckets.delete(k);
      else buckets.set(k, fresh);
    }
    if (buckets.size > maxKeys) {
      const oldestKey = buckets.keys().next().value;
      buckets.delete(oldestKey);
    }
  }

  return function rateLimit(req, res, next) {
    const now = Date.now();
    const key = req.ip || req.socket?.remoteAddress || 'unknown';
    const stamps = (buckets.get(key) || []).filter((t) => now - t < windowMs);
    if (stamps.length >= max) {
      const retryAfterSec = Math.max(1, Math.ceil((windowMs - (now - stamps[0])) / 1000));
      res.set('Retry-After', String(retryAfterSec));
      res.status(429).json({ error: 'rate_limit_exceeded', retryAfterSec });
      return;
    }
    stamps.push(now);
    buckets.set(key, stamps);
    prune(now);
    next();
  };
}
