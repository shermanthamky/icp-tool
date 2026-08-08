import express from 'express';
import config from './config.js';
import { createDb } from './db/index.js';
import { createUsersRepository } from './repositories/users.js';
import { createProjectsRepository } from './repositories/projects.js';
import { createAuthMiddleware, createTokenBlocklist } from './middleware/auth.js';
import { corsMiddleware } from './middleware/cors.js';
import { clientIp, createRateLimiter } from './middleware/rate-limit.js';
import { errorHandler, notFoundHandler } from './middleware/error-handler.js';
import { createAuthRouter } from './routes/auth.js';
import { createUserRouter } from './routes/user.js';
import { createProjectsRouter } from './routes/projects.js';
import { createGuestRouter } from './routes/guest.js';
import { createSharedRouter } from './routes/shared.js';
import { progressTracker } from './services/analysis/progress.js';
import { THEME_META } from './services/analysis/themes.js';
import { GOAL_META } from './services/copy.js';

/**
 * Builds the Express app. Everything injectable (db, tracker, fetch) so tests can
 * run the real routes against fixtures.
 */
export async function createApp({ db = createDb(), tracker = progressTracker, analysisOptions = {} } = {}) {
  await db.migrate();

  const users = createUsersRepository(db);
  const projects = createProjectsRepository(db);
  const tokenBlocklist = createTokenBlocklist();
  const requireAuth = createAuthMiddleware({ users, tokenBlocklist });

  const guestLimiter = createRateLimiter({
    limit: config.rateLimits.guestAnalysisPerHour,
    keyFor: clientIp,
    message: 'Guest analysis limit reached. Create a free account to keep going.',
  });
  const analysisLimiter = createRateLimiter({
    limit: config.rateLimits.userAnalysesPerHour,
    keyFor: (req) => `user:${req.user?.id ?? clientIp(req)}`,
    message: 'Too many analyses in progress. Please wait.',
  });
  const authLimiter = createRateLimiter({
    limit: config.rateLimits.authAttemptsPerHour,
    keyFor: (req) => `auth:${clientIp(req)}`,
    message: 'Too many attempts. Please try again later.',
  });
  const sharedLimiter = createRateLimiter({
    limit: config.rateLimits.sharedReportsPerHour,
    keyFor: (req) => `shared:${clientIp(req)}`,
    message: 'Too many shared reports requested. Please try again later.',
  });

  const app = express();
  app.set('trust proxy', true);
  app.disable('x-powered-by');
  app.use(corsMiddleware);
  app.use(express.json({ limit: '256kb' }));

  const api = express.Router();

  api.get('/health', (_req, res) => {
    res.json({ status: 'ok', dialect: db.dialect, version: 1 });
  });

  /** Design-system metadata so the frontend never hard-codes theme colours. */
  api.get('/meta', (_req, res) => {
    res.json({
      themes: THEME_META,
      goals: GOAL_META,
      limits: {
        guestAnalysesPerHour: config.rateLimits.guestAnalysisPerHour,
        maxAdditionalPages: config.analysis.maxAdditionalPages,
      },
    });
  });

  api.use('/auth', createAuthRouter({ users, requireAuth, tokenBlocklist, authLimiter }));
  api.use('/user', createUserRouter({ users, projects, requireAuth, tokenBlocklist }));
  api.use(
    '/projects',
    createProjectsRouter({ projects, requireAuth, analysisLimiter, tracker, analysisOptions }),
  );
  api.use('/guest', createGuestRouter({ guestLimiter, analysisOptions }));
  api.use('/shared', createSharedRouter({ projects, sharedLimiter }));

  // The frontend calls /v1; /api/v1 is accepted for reverse-proxy setups.
  app.use('/v1', api);
  app.use('/api/v1', api);

  app.use(express.static(config.webDir, { extensions: ['html'], maxAge: config.isTest ? 0 : '5m' }));

  // The page carries an inline SVG icon; answer icon probes rather than letting
  // them fall through to the SPA shell.
  app.get(['/favicon.ico', '/apple-touch-icon.png', '/apple-touch-icon-precomposed.png'], (_req, res) => {
    res.status(204).end();
  });

  app.use(notFoundHandler);
  app.use((req, res) => {
    // Unknown non-API path: hand back the SPA shell.
    res.sendFile('index.html', { root: config.webDir }, (error) => {
      if (error) res.status(404).json({ error: { code: 'not_found', message: 'Not found' } });
    });
  });
  app.use(errorHandler);

  app.locals.db = db;
  app.locals.users = users;
  app.locals.projects = projects;
  app.locals.limiters = { guestLimiter, analysisLimiter, authLimiter, sharedLimiter };
  app.locals.tracker = tracker;

  return app;
}

export default createApp;
