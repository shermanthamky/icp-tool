import { ApiError } from '../lib/errors.js';

/**
 * Fixed-window in-memory rate limiter (handoff section 2.8). Sufficient for a
 * single-instance V1; a multi-instance deployment should back this with Redis.
 */
export function createRateLimiter({ limit, windowMs = 60 * 60 * 1000, keyFor, message }) {
  const hits = new Map();

  function sweep(now) {
    for (const [key, entry] of hits) {
      if (entry.resetAt <= now) hits.delete(key);
    }
  }

  function consume(key, now = Date.now()) {
    sweep(now);
    const entry = hits.get(key);
    if (!entry || entry.resetAt <= now) {
      hits.set(key, { count: 1, resetAt: now + windowMs });
      return { allowed: true, remaining: limit - 1, resetAt: now + windowMs };
    }
    if (entry.count >= limit) {
      return { allowed: false, remaining: 0, resetAt: entry.resetAt };
    }
    entry.count += 1;
    return { allowed: true, remaining: limit - entry.count, resetAt: entry.resetAt };
  }

  const middleware = (req, res, next) => {
    if (limit <= 0) {
      next();
      return;
    }
    const key = keyFor(req);
    const result = consume(key);
    res.set('X-RateLimit-Limit', String(limit));
    res.set('X-RateLimit-Remaining', String(Math.max(result.remaining, 0)));
    res.set('X-RateLimit-Reset', String(Math.ceil(result.resetAt / 1000)));
    if (result.allowed) {
      next();
      return;
    }
    const retryAfter = Math.max(1, Math.ceil((result.resetAt - Date.now()) / 1000));
    res.set('Retry-After', String(retryAfter));
    next(ApiError.tooManyRequests(message ?? 'Too many requests, please try again later.', { retryAfter }));
  };

  middleware.reset = () => hits.clear();
  middleware.consume = consume;
  return middleware;
}

export function clientIp(req) {
  const forwarded = req.get('x-forwarded-for');
  if (forwarded) return forwarded.split(',')[0].trim();
  return req.ip ?? req.socket?.remoteAddress ?? 'unknown';
}

export default createRateLimiter;
