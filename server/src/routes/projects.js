import { Router } from 'express';
import jwt from 'jsonwebtoken';
import config from '../config.js';
import { ApiError } from '../lib/errors.js';
import {
  createProjectSchema,
  copyEditSchema,
  goalQuerySchema,
  listProjectsQuerySchema,
  reanalyzeSchema,
  themeEditSchema,
  updateProjectSchema,
  validateBody,
  validateQuery,
} from '../middleware/validate.js';
import { startAnalysis } from '../services/analysis/runner.js';
import { ProgressTracker, progressTracker } from '../services/analysis/progress.js';
import { generateCopyRecommendations } from '../services/copy.js';
import { copyRecommendationsToReport, keywordsToCsv, safeFilename } from '../services/export.js';

const PLAN_LIMITS = {
  free: config.plans.free,
  solo: config.plans.solo,
  pro: config.plans.pro,
  agency: config.plans.agency,
};

function summaryOf(project) {
  const { themes, insights, sources, ...summary } = project;
  return summary;
}

async function loadOwnedProject(projects, id, userId) {
  const project = await projects.findById(id, userId);
  if (!project) throw ApiError.notFound('Project not found');
  return project;
}

function requireCompleteAnalysis(project) {
  if (project.status !== 'complete' || !project.themes) {
    // Section 3 specifies 404 for "project not found or analysis not complete".
    throw ApiError.notFound(
      project.status === 'failed'
        ? `Analysis failed: ${project.errorMessage ?? 'unknown error'}`
        : 'Analysis is not complete yet',
    );
  }
}

function generatedCopy(project, goal) {
  return generateCopyRecommendations({
    themes: project.themes,
    insights: project.insights,
    goal,
    companyName: project.sources?.companyName ?? project.name,
  });
}

async function copyForGoal(projects, project, userId, goal) {
  const generated = generatedCopy(project, goal);
  const edit = await projects.findCopyEdit(project.id, userId, goal);
  if (!edit) return { projectId: project.id, ...generated, edited: false, stale: false };
  return {
    projectId: project.id,
    goal: generated.goal,
    goalLabel: generated.goalLabel,
    ...edit.payload,
    edited: true,
    stale: edit.stale,
    editedAt: edit.updatedAt,
  };
}

export function createProjectsRouter({
  projects,
  requireAuth,
  analysisLimiter,
  tracker = progressTracker,
  analysisOptions = {},
}) {
  const router = Router();

  async function enforcePlanLimit(user) {
    if (!config.plans.enforce) return;
    const limit = PLAN_LIMITS[user.plan] ?? PLAN_LIMITS.free;
    if (limit === 0) return;
    const count = await projects.countByUser(user.id);
    if (count >= limit) {
      throw ApiError.forbidden(
        `Your ${user.plan} plan allows ${limit} project${limit === 1 ? '' : 's'}. Upgrade or delete a project to continue.`,
        'plan_limit_reached',
      );
    }
  }

  // ---------------------------------------------------------------- collection

  router.get('/', requireAuth, validateQuery(listProjectsQuerySchema), async (req, res, next) => {
    try {
      const list = await projects.listByUser(req.user.id, req.validatedQuery);
      res.json({ projects: list });
    } catch (error) {
      next(error);
    }
  });

  router.post(
    '/',
    requireAuth,
    analysisLimiter,
    validateBody(createProjectSchema),
    async (req, res, next) => {
      try {
        const input = req.validated;
        if (input.privacyConsent !== true) {
          throw ApiError.forbidden('Privacy consent is required.', 'privacy_consent_required');
        }
        await enforcePlanLimit(req.user);

        const project = await projects.create({ userId: req.user.id, ...input });
        startAnalysis({
          project,
          projects,
          tracker,
          userId: req.user.id,
          ...analysisOptions,
        });
        res.status(201).json(summaryOf(project));
      } catch (error) {
        next(error);
      }
    },
  );

  router.delete('/', requireAuth, async (req, res, next) => {
    try {
      const count = await projects.deleteAllByUser(req.user.id);
      res.json({ message: 'All projects deleted', count });
    } catch (error) {
      next(error);
    }
  });

  // ------------------------------------------------------------------ resource

  router.get('/:id', requireAuth, async (req, res, next) => {
    try {
      const project = await loadOwnedProject(projects, req.params.id, req.user.id);
      res.json(project);
    } catch (error) {
      next(error);
    }
  });

  router.put('/:id', requireAuth, validateBody(updateProjectSchema), async (req, res, next) => {
    try {
      await loadOwnedProject(projects, req.params.id, req.user.id);
      const patch = {};
      if (req.validated.name !== undefined) patch.name = req.validated.name;
      if (req.validated.goal !== undefined) patch.goal = req.validated.goal;
      if ('linkedin' in req.validated) patch.linkedin = req.validated.linkedin ?? null;
      if ('twitter' in req.validated) patch.twitter = req.validated.twitter ?? null;

      const updated = await projects.updateMetadata(req.params.id, req.user.id, patch);
      res.json(updated);
    } catch (error) {
      next(error);
    }
  });

  router.delete('/:id', requireAuth, async (req, res, next) => {
    try {
      const deleted = await projects.deleteById(req.params.id, req.user.id);
      if (deleted === 0) throw ApiError.notFound('Project not found');
      res.json({ message: 'Project deleted' });
    } catch (error) {
      next(error);
    }
  });

  // ------------------------------------------------------------------ analysis

  router.get('/:id/status', requireAuth, async (req, res, next) => {
    try {
      const project = await loadOwnedProject(projects, req.params.id, req.user.id);
      const live = tracker.snapshot(project.id);
      res.json(live ?? ProgressTracker.staticSnapshot(project));
    } catch (error) {
      next(error);
    }
  });

  router.post(
    '/:id/analyze',
    requireAuth,
    analysisLimiter,
    validateBody(reanalyzeSchema),
    async (req, res, next) => {
      try {
        const project = await loadOwnedProject(projects, req.params.id, req.user.id);
        if (project.status === 'processing' && tracker.snapshot(project.id)) {
          throw ApiError.conflict('An analysis is already running for this project', 'analysis_running');
        }

        const patch = {};
        if (req.validated.url !== undefined) patch.url = req.validated.url;
        if ('linkedin' in req.validated) patch.linkedin = req.validated.linkedin ?? null;
        if ('twitter' in req.validated) patch.twitter = req.validated.twitter ?? null;

        const updated =
          Object.keys(patch).length > 0
            ? await projects.updateMetadata(project.id, req.user.id, patch)
            : project;

        await projects.markCopyEditsStale(project.id, req.user.id);
        await projects.clearAnalysisResult(project.id);
        await projects.setStatus(project.id, 'processing', null);

        startAnalysis({
          project: { ...updated, status: 'processing' },
          projects,
          tracker,
          userId: req.user.id,
          ...analysisOptions,
        });

        res.json({ id: project.id, status: 'processing', message: 'Analysis re-started' });
      } catch (error) {
        next(error);
      }
    },
  );

  /**
   * SSE progress stream. EventSource cannot send an Authorization header, so this
   * endpoint additionally accepts `?access_token=`; the token is verified the same
   * way as the header path.
   */
  router.get('/:id/progress/stream', async (req, res, next) => {
    try {
      const token = bearerOrQueryToken(req);
      if (!token) throw ApiError.unauthorized('Missing bearer token');
      let userId;
      try {
        userId = jwt.verify(token, config.auth.jwtSecret).sub;
      } catch {
        throw ApiError.unauthorized('Invalid token');
      }

      const project = await loadOwnedProject(projects, req.params.id, userId);

      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.flushHeaders?.();

      const send = (type, payload) => {
        res.write(`event: ${type}\n`);
        res.write(`data: ${JSON.stringify(payload)}\n\n`);
      };

      const initial = tracker.snapshot(project.id) ?? ProgressTracker.staticSnapshot(project);
      send(eventNameFor(initial.status), initial);

      if (initial.status !== 'processing') {
        res.end();
        return;
      }

      const listener = ({ type, snapshot }) => {
        send(type === 'progress' ? 'progress' : type, snapshot);
        if (type !== 'progress') {
          cleanup();
          res.end();
        }
      };

      const heartbeat = setInterval(() => res.write(': ping\n\n'), 15000);
      heartbeat.unref?.();

      const channel = `project:${project.id}`;
      const cleanup = () => {
        clearInterval(heartbeat);
        tracker.off(channel, listener);
      };

      tracker.on(channel, listener);
      req.on('close', cleanup);
    } catch (error) {
      next(error);
    }
  });

  // ---------------------------------------------------------- copy and exports

  router.get('/:id/copy', requireAuth, validateQuery(goalQuerySchema), async (req, res, next) => {
    try {
      const project = await loadOwnedProject(projects, req.params.id, req.user.id);
      requireCompleteAnalysis(project);
      res.json(await copyForGoal(projects, project, req.user.id, req.validatedQuery.goal));
    } catch (error) {
      next(error);
    }
  });

  router.put(
    '/:id/copy',
    requireAuth,
    validateQuery(goalQuerySchema),
    validateBody(copyEditSchema),
    async (req, res, next) => {
      try {
        const project = await loadOwnedProject(projects, req.params.id, req.user.id);
        requireCompleteAnalysis(project);
        await projects.saveCopyEdit(
          project.id,
          req.user.id,
          req.validatedQuery.goal,
          req.validated,
        );
        res.json(await copyForGoal(projects, project, req.user.id, req.validatedQuery.goal));
      } catch (error) {
        next(error);
      }
    },
  );

  router.delete(
    '/:id/copy',
    requireAuth,
    validateQuery(goalQuerySchema),
    async (req, res, next) => {
      try {
        const project = await loadOwnedProject(projects, req.params.id, req.user.id);
        requireCompleteAnalysis(project);
        await projects.resetCopyEdit(project.id, req.user.id, req.validatedQuery.goal);
        res.json(await copyForGoal(projects, project, req.user.id, req.validatedQuery.goal));
      } catch (error) {
        next(error);
      }
    },
  );

  router.patch(
    '/:id/themes',
    requireAuth,
    validateBody(themeEditSchema),
    async (req, res, next) => {
      try {
        const project = await loadOwnedProject(projects, req.params.id, req.user.id);
        requireCompleteAnalysis(project);
        await projects.saveThemeEdit(project.id, req.user.id, req.validated.themes);
        res.json(await projects.findById(project.id, req.user.id));
      } catch (error) {
        next(error);
      }
    },
  );

  router.delete('/:id/themes', requireAuth, async (req, res, next) => {
    try {
      const project = await loadOwnedProject(projects, req.params.id, req.user.id);
      requireCompleteAnalysis(project);
      await projects.resetThemeEdit(project.id, req.user.id);
      res.json(await projects.findById(project.id, req.user.id));
    } catch (error) {
      next(error);
    }
  });

  router.post('/:id/share', requireAuth, async (req, res, next) => {
    try {
      const project = await loadOwnedProject(projects, req.params.id, req.user.id);
      requireCompleteAnalysis(project);
      const share = await projects.getOrCreateShare(project.id, req.user.id);
      res.status(201).json({ ...share, path: `/share/${share.token}` });
    } catch (error) {
      next(error);
    }
  });

  router.delete('/:id/share', requireAuth, async (req, res, next) => {
    try {
      await loadOwnedProject(projects, req.params.id, req.user.id);
      await projects.revokeShare(req.params.id, req.user.id);
      res.json({ message: 'Share link revoked' });
    } catch (error) {
      next(error);
    }
  });

  router.get('/:id/export/csv', requireAuth, async (req, res, next) => {
    try {
      const project = await loadOwnedProject(projects, req.params.id, req.user.id);
      requireCompleteAnalysis(project);
      const csv = keywordsToCsv(project.themes);
      res.set('Content-Type', 'text/csv; charset=utf-8');
      res.set(
        'Content-Disposition',
        `attachment; filename="${safeFilename(project.name, 'keywords.csv')}"`,
      );
      res.send(csv);
    } catch (error) {
      next(error);
    }
  });

  router.get(
    '/:id/export/report',
    requireAuth,
    validateQuery(goalQuerySchema),
    async (req, res, next) => {
      try {
        const project = await loadOwnedProject(projects, req.params.id, req.user.id);
        requireCompleteAnalysis(project);
        const copy = await copyForGoal(
          projects,
          project,
          req.user.id,
          req.validatedQuery.goal,
        );
        const report = copyRecommendationsToReport({
          project,
          copy,
          insights: project.insights,
          themes: project.themes,
        });
        res.set('Content-Type', 'text/plain; charset=utf-8');
        res.set(
          'Content-Disposition',
          `attachment; filename="${safeFilename(project.name, 'copy_report.txt')}"`,
        );
        res.send(report);
      } catch (error) {
        next(error);
      }
    },
  );

  return router;
}

function eventNameFor(status) {
  if (status === 'complete') return 'complete';
  if (status === 'failed') return 'error';
  return 'progress';
}

function bearerOrQueryToken(req) {
  const header = req.get('authorization') ?? '';
  const [scheme, value] = header.split(' ');
  if (value && scheme.toLowerCase() === 'bearer') return value.trim();
  const query = req.query.access_token ?? req.query.token;
  return typeof query === 'string' && query.trim() ? query.trim() : null;
}

export default createProjectsRouter;
