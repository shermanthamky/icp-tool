import { Router } from 'express';
import { publicUser } from './auth.js';
import { updateProfileSchema, validateBody } from '../middleware/validate.js';

export function createUserRouter({ users, projects, requireAuth, tokenBlocklist }) {
  const router = Router();
  router.use(requireAuth);

  /** Email is immutable after signup (handoff section 2.1). */
  router.put('/profile', validateBody(updateProfileSchema), async (req, res, next) => {
    try {
      const updated = await users.updateName(req.user.id, req.validated.name);
      res.json(publicUser(updated));
    } catch (error) {
      next(error);
    }
  });

  /** Irreversible: projects and analysis rows cascade with the user row. */
  router.delete('/data', async (req, res, next) => {
    try {
      await projects.deleteAllByUser(req.user.id);
      await users.deleteById(req.user.id);
      tokenBlocklist.add(req.token);
      res.json({ message: 'All data deleted' });
    } catch (error) {
      next(error);
    }
  });

  return router;
}

export default createUserRouter;
