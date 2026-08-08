import jwt from 'jsonwebtoken';
import config from '../config.js';
import { ApiError } from '../lib/errors.js';

export function signToken(user) {
  return jwt.sign({ sub: user.id, email: user.email }, config.auth.jwtSecret, {
    expiresIn: config.auth.tokenTtl,
  });
}

function bearerToken(req) {
  const header = req.get('authorization') ?? '';
  const [scheme, value] = header.split(' ');
  if (!value || scheme.toLowerCase() !== 'bearer') return null;
  return value.trim() || null;
}

/**
 * Verifies the bearer token and loads the user. Section 7.1 keeps V1 stateless
 * (no refresh token); `tokenBlocklist` lets logout invalidate a token within the
 * lifetime of the process.
 */
export function createAuthMiddleware({ users, tokenBlocklist }) {
  return async function requireAuth(req, _res, next) {
    try {
      const token = bearerToken(req);
      if (!token) throw ApiError.unauthorized('Missing bearer token');
      if (tokenBlocklist?.has(token)) throw ApiError.unauthorized('Token has been revoked');

      let payload;
      try {
        payload = jwt.verify(token, config.auth.jwtSecret);
      } catch (error) {
        const message =
          error?.name === 'TokenExpiredError' ? 'Session expired, please log in again' : 'Invalid token';
        throw ApiError.unauthorized(message);
      }

      const user = await users.findById(payload.sub);
      if (!user) throw ApiError.unauthorized('Account no longer exists');

      req.user = user;
      req.token = token;
      next();
    } catch (error) {
      next(error);
    }
  };
}

/**
 * In-process token blocklist for logout. A multi-instance deployment should swap
 * this for Redis or short-lived tokens (documented in the README).
 */
export function createTokenBlocklist() {
  const revoked = new Map();

  function sweep() {
    const now = Date.now();
    for (const [token, expiresAt] of revoked) {
      if (expiresAt <= now) revoked.delete(token);
    }
  }

  return {
    add(token) {
      const decoded = jwt.decode(token);
      const expiresAt = decoded?.exp ? decoded.exp * 1000 : Date.now() + 7 * 24 * 3600 * 1000;
      revoked.set(token, expiresAt);
      sweep();
    },
    has(token) {
      sweep();
      return revoked.has(token);
    },
    get size() {
      return revoked.size;
    },
  };
}

export default createAuthMiddleware;
