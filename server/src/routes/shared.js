import { Router } from 'express';
import { ApiError } from '../lib/errors.js';
import { generateCopyRecommendations } from '../services/copy.js';

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{40,128}$/;

export function createSharedRouter({ projects, sharedLimiter }) {
  const router = Router();

  router.get('/:token', sharedLimiter, async (req, res, next) => {
    try {
      if (!TOKEN_PATTERN.test(req.params.token)) {
        throw ApiError.notFound('Shared report not found');
      }

      const shared = await projects.findSharedByToken(req.params.token);
      if (!shared || shared.project.status !== 'complete' || !shared.project.themes) {
        throw ApiError.notFound('Shared report not found');
      }

      const { project, copyEdit } = shared;
      const generated = generateCopyRecommendations({
        themes: project.themes,
        insights: project.insights,
        goal: project.goal,
        companyName: project.sources?.companyName ?? project.name,
      });
      const copy = copyEdit
        ? {
            goal: generated.goal,
            goalLabel: generated.goalLabel,
            ...copyEdit.payload,
            edited: true,
            stale: copyEdit.stale,
            editedAt: copyEdit.updatedAt,
          }
        : { ...generated, edited: false, stale: false };

      res.json({
        project: {
          name: project.name,
          url: project.url,
          goal: project.goal,
          totalKeywords: project.totalKeywords,
          themesEdited: project.themesEdited,
        },
        themes: project.themes,
        insights: project.insights,
        sources: project.sources,
        copy,
      });
    } catch (error) {
      next(error);
    }
  });

  return router;
}

export default createSharedRouter;
