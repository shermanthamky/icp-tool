import { Router } from 'express';
import bcrypt from 'bcryptjs';
import config from '../config.js';
import { ApiError } from '../lib/errors.js';
import { signToken } from '../middleware/auth.js';
import { loginSchema, signupSchema, validateBody } from '../middleware/validate.js';

/** Public shape of a user; the password hash never leaves the service. */
export function publicUser(user) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    plan: user.plan,
    createdAt: user.createdAt,
  };
}

export function createAuthRouter({ users, requireAuth, tokenBlocklist, authLimiter }) {
  const router = Router();

  router.post('/signup', authLimiter, validateBody(signupSchema, { status: 422 }), async (req, res, next) => {
    try {
      const { name, email, password } = req.validated;
      const existing = await users.findByEmail(email);
      if (existing) throw ApiError.conflict('That email is already in use', 'email_in_use');

      const passwordHash = await bcrypt.hash(password, config.auth.bcryptRounds);
      const user = await users.create({
        name,
        email,
        passwordHash,
        plan: config.plans.defaultPlan,
      });
      res.status(200).json({ user: publicUser(user), token: signToken(user) });
    } catch (error) {
      next(error);
    }
  });

  router.post('/login', authLimiter, validateBody(loginSchema), async (req, res, next) => {
    try {
      const { email, password } = req.validated;
      const user = await users.findByEmail(email);
      // Compare against a dummy hash when the account is unknown so that response
      // timing does not disclose whether an email is registered.
      const hash = user?.passwordHash ?? '$2b$10$invalidinvalidinvalidinvalidinvalidinvalidinvalidinvalidinva';
      const matches = await bcrypt.compare(password, hash);
      if (!user || !matches) throw ApiError.unauthorized('Incorrect email or password');

      res.json({ user: publicUser(user), token: signToken(user) });
    } catch (error) {
      next(error);
    }
  });

  router.post('/logout', requireAuth, (req, res) => {
    tokenBlocklist.add(req.token);
    res.json({ message: 'Logged out' });
  });

  router.get('/me', requireAuth, (req, res) => {
    res.json(publicUser(req.user));
  });

  return router;
}

export default createAuthRouter;
