import config from '../../config.js';
import { crawlLinkedPages, fetchHomePage, inferCompanyName, ScrapeError } from './scraper.js';
import { fetchSocialSources } from './social.js';
import { brandTokens, extractKeywords } from './keywords.js';
import { countKeywords, groupIntoThemes } from './themes.js';
import { buildInsights } from './insights.js';
import { progressTracker } from './progress.js';

/**
 * Orchestrates the eight-step analysis workflow from handoff section 5.1 and
 * writes the result. Website failures on the homepage fail the project; social
 * failures are recorded as notes and the run continues.
 */

/** Bounded queue: section 2.9 asks for at least 10 concurrent analyses. */
class AnalysisQueue {
  constructor(limit) {
    this.limit = limit;
    this.active = 0;
    this.pending = [];
  }

  run(task) {
    return new Promise((resolve, reject) => {
      this.pending.push({ task, resolve, reject });
      this.#drain();
    });
  }

  #drain() {
    while (this.active < this.limit && this.pending.length > 0) {
      const { task, resolve, reject } = this.pending.shift();
      this.active += 1;
      Promise.resolve()
        .then(task)
        .then(resolve, reject)
        .finally(() => {
          this.active -= 1;
          this.#drain();
        });
    }
  }
}

const queue = new AnalysisQueue(config.analysis.maxConcurrentAnalyses);

/**
 * Section 7.8: one analysis at a time per user. Each user gets a promise chain so
 * their queued runs execute in order without blocking other users.
 */
const userChains = new Map();

function chainForUser(userId, task) {
  if (!userId) return queue.run(task);
  const previous = userChains.get(userId) ?? Promise.resolve();
  const next = previous.then(() => queue.run(task));
  const settled = next.catch(() => {}).finally(() => {
    if (userChains.get(userId) === settled) userChains.delete(userId);
  });
  userChains.set(userId, settled);
  return next;
}

async function pace(startedAt, settings) {
  const minimum = settings.minStepDurationMs;
  if (!minimum) return;
  const elapsed = Date.now() - startedAt;
  if (elapsed < minimum) {
    await new Promise((resolve) => setTimeout(resolve, minimum - elapsed));
  }
}

/**
 * Runs the analysis pipeline and returns the analysis payload.
 * Pure with respect to storage: callers persist the result.
 */
export async function runAnalysis({
  projectId,
  name,
  url,
  linkedin,
  twitter,
  fetchImpl = fetch,
  settings = config.analysis,
  social = config.social,
  tracker = progressTracker,
}) {
  const step = async (key, work) => {
    tracker.beginStep(projectId, key);
    const startedAt = Date.now();
    const result = await work();
    await pace(startedAt, settings);
    tracker.completeStep(projectId, key);
    return result;
  };

  const home = await step('homepage', () => fetchHomePage(url, { fetchImpl, settings }));

  const linked = await step('crawl', () =>
    crawlLinkedPages(home.html, home.homeUrl, { fetchImpl, settings, robots: home.robots }),
  );

  for (const failure of linked.errors ?? []) {
    tracker.note(projectId, `Skipped ${failure.url}: ${failure.error}`);
  }

  const websiteDocuments = [home.page, ...linked.pages];

  const socialResult = await step('social', async () => {
    if (!linkedin && !twitter) return { documents: [], skipped: [] };
    return fetchSocialSources({ linkedin, twitter }, { fetchImpl, settings, social });
  });

  for (const source of socialResult.skipped) {
    tracker.note(projectId, source.reason);
  }

  const documents = [...websiteDocuments, ...socialResult.documents];
  const inferredName = inferCompanyName(websiteDocuments, url);
  const companyName = name?.trim() || inferredName;
  // Both names feed the brand filter: the project may be named after the client
  // while the site title carries the actual brand.
  const brand = brandTokens({ companyName: `${companyName} ${inferredName}`, url });

  const extraction = await step('patterns', () => extractKeywords(documents, { brand }));
  if (extraction.keywords.length === 0) {
    throw new ScrapeError(
      'No readable copy found on the supplied sources. Check the URL renders text without JavaScript.',
      { code: 'empty_corpus' },
    );
  }

  const themes = await step('themes', () => groupIntoThemes(extraction.keywords));
  const { insights, attribution } = await step('ranking', () =>
    buildInsights({ themes, documents, companyName }),
  );

  // Step 7 exists so the frontend progress bar reaches 100%; copy itself is
  // generated on demand per goal (see services/copy.js).
  await step('copy', async () => true);

  const sources = {
    pages: documents.map((doc) => ({
      label: doc.label,
      url: doc.url ?? null,
      title: doc.title ?? null,
      kind: doc.kind,
      words:
        (doc.sections?.headings?.length ?? 0) +
        (doc.sections?.body?.length ?? 0) +
        (doc.sections?.meta?.length ?? 0),
    })),
    skipped: [
      ...socialResult.skipped.map((source) => ({ label: source.label, reason: source.reason })),
      ...(linked.errors ?? []).map((failure) => ({ label: failure.url, reason: failure.error })),
    ],
    insights: attribution,
    companyName,
  };

  return {
    themes,
    insights,
    sources,
    totalKeywords: countKeywords(themes),
    companyName,
  };
}

/**
 * Queues an analysis, keeps the progress tracker in sync, and persists the
 * outcome. Returns a promise that resolves when the run settles; callers that
 * only need the project row can ignore it.
 */
export function startAnalysis({ project, projects, tracker = progressTracker, userId, ...options }) {
  tracker.start(project.id);

  return chainForUser(userId ?? project.userId, async () => {
    try {
      const result = await runAnalysis({
        projectId: project.id,
        name: project.name,
        url: project.url,
        linkedin: project.linkedin,
        twitter: project.twitter,
        tracker,
        ...options,
      });
      await projects.saveAnalysisResult(project.id, result);
      await projects.setStatus(project.id, 'complete', null);
      tracker.complete(project.id);
      return result;
    } catch (error) {
      const message = friendlyError(error);
      await projects.setStatus(project.id, 'failed', message);
      tracker.fail(project.id, message);
      return null;
    }
  });
}

function friendlyError(error) {
  if (error instanceof ScrapeError) return error.message;
  if (error?.name === 'TimeoutError') return 'The website took too long to respond.';
  return error?.message ? `Analysis failed: ${error.message}` : 'Analysis failed for an unknown reason.';
}

export default startAnalysis;
