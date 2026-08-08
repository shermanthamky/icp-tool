import config from '../config.js';

/**
 * CORS restricted to the configured frontend origins (handoff section 2.8).
 * '*' is only the local-development default; set CORS_ORIGINS in deployment.
 */
export function corsMiddleware(req, res, next) {
  const allowed = config.cors.origins;
  const origin = req.get('origin');

  if (allowed.includes('*')) {
    res.set('Access-Control-Allow-Origin', origin ?? '*');
  } else if (origin && allowed.includes(origin)) {
    res.set('Access-Control-Allow-Origin', origin);
    res.set('Vary', 'Origin');
  } else if (origin) {
    // Unlisted origin: no CORS headers, so the browser blocks the response.
    if (req.method === 'OPTIONS') {
      res.status(403).end();
      return;
    }
    next();
    return;
  }

  res.set('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
  res.set('Access-Control-Allow-Headers', 'Content-Type, Authorization, Accept');
  res.set('Access-Control-Expose-Headers', 'Content-Disposition, Retry-After, X-RateLimit-Remaining');
  res.set('Access-Control-Max-Age', '600');

  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }
  next();
}

export default corsMiddleware;
