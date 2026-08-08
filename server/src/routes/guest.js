import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { ApiError } from '../lib/errors.js';
import { guestAnalyzeSchema, validateBody } from '../middleware/validate.js';
import { runAnalysis } from '../services/analysis/runner.js';
import { ProgressTracker } from '../services/analysis/progress.js';
import { ScrapeError } from '../services/analysis/scraper.js';

/**
 * Guest analysis (handoff section 2.7): no account, rate-limited per IP, and no
 * copy recommendations — those stay behind the signup wall. Results are not
 * persisted; the frontend keeps them in memory and re-submits them as a project
 * after signup.
 */
export function createGuestRouter({ guestLimiter, analysisOptions = {} }) {
  const router = Router();

  router.post('/analyze', guestLimiter, validateBody(guestAnalyzeSchema), async (req, res, next) => {
    // A throwaway tracker keeps progress out of the shared store for guests.
    const tracker = new ProgressTracker();
    const projectId = `guest_${randomUUID()}`;
    tracker.start(projectId);

    try {
      const { url, linkedin, twitter, goal } = req.validated;
      const result = await runAnalysis({
        projectId,
        url,
        linkedin,
        twitter,
        tracker,
        ...analysisOptions,
      });
      tracker.complete(projectId);

      res.json({
        name: result.companyName,
        url,
        linkedin: linkedin ?? null,
        twitter: twitter ?? null,
        goal,
        themes: result.themes,
        insights: result.insights,
        sources: result.sources,
        totalKeywords: result.totalKeywords,
      });
    } catch (error) {
      tracker.fail(projectId, error.message);
      if (error instanceof ScrapeError) {
        next(ApiError.badRequest(error.message));
        return;
      }
      next(error);
    }
  });

  return router;
}

export default createGuestRouter;
