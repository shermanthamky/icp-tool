import { EventEmitter } from 'node:events';

/**
 * Progress tracking for the processing page (handoff sections 2.6 and 3).
 *
 * Held in memory: progress is transient and a restart resets a project to its
 * persisted status. Consumers get both a snapshot (polling) and an event stream
 * (SSE) view of the same state.
 */

export const ANALYSIS_STEPS = [
  { key: 'homepage', label: 'Scanning website homepage', percent: 15 },
  { key: 'crawl', label: 'Crawling linked pages', percent: 30 },
  { key: 'social', label: 'Analyzing social profiles', percent: 45 },
  { key: 'patterns', label: 'Extracting messaging patterns', percent: 60 },
  { key: 'themes', label: 'Identifying keyword themes', percent: 75 },
  { key: 'ranking', label: 'Ranking keywords by relevance', percent: 88 },
  { key: 'copy', label: 'Generating copy recommendations', percent: 100 },
];

const RETENTION_MS = 10 * 60 * 1000;

function freshSteps() {
  return ANALYSIS_STEPS.map((step) => ({ ...step, status: 'pending' }));
}

export class ProgressTracker extends EventEmitter {
  constructor() {
    super();
    this.setMaxListeners(0);
    /** @type {Map<string, object>} */
    this.states = new Map();
  }

  start(projectId) {
    const state = {
      projectId,
      status: 'processing',
      progress: 0,
      currentStep: ANALYSIS_STEPS[0].label,
      steps: freshSteps(),
      error: null,
      notes: [],
      updatedAt: Date.now(),
    };
    this.states.set(projectId, state);
    this.#emit(projectId, 'progress');
    return state;
  }

  beginStep(projectId, key) {
    const state = this.states.get(projectId);
    if (!state) return;
    let seenTarget = false;
    for (const step of state.steps) {
      if (step.key === key) {
        step.status = 'in_progress';
        seenTarget = true;
        state.currentStep = step.label;
        state.progress = Math.max(state.progress, previousPercent(step.key));
      } else if (!seenTarget && step.status !== 'complete') {
        step.status = 'complete';
      }
    }
    state.updatedAt = Date.now();
    this.#emit(projectId, 'progress');
  }

  completeStep(projectId, key) {
    const state = this.states.get(projectId);
    if (!state) return;
    for (const step of state.steps) {
      if (step.key !== key) continue;
      step.status = 'complete';
      state.progress = Math.max(state.progress, step.percent);
      state.currentStep = step.label;
    }
    state.updatedAt = Date.now();
    this.#emit(projectId, 'progress');
  }

  note(projectId, message) {
    const state = this.states.get(projectId);
    if (!state || !message) return;
    state.notes.push(message);
    state.updatedAt = Date.now();
    this.#emit(projectId, 'progress');
  }

  complete(projectId) {
    const state = this.states.get(projectId);
    if (!state) return;
    for (const step of state.steps) step.status = 'complete';
    state.status = 'complete';
    state.progress = 100;
    state.currentStep = 'Complete';
    state.updatedAt = Date.now();
    this.#emit(projectId, 'complete');
    this.#scheduleCleanup(projectId);
  }

  fail(projectId, error) {
    const state = this.states.get(projectId);
    if (!state) return;
    for (const step of state.steps) {
      if (step.status === 'in_progress') step.status = 'failed';
    }
    state.status = 'failed';
    state.error = error;
    state.currentStep = 'Analysis failed';
    state.updatedAt = Date.now();
    this.#emit(projectId, 'error');
    this.#scheduleCleanup(projectId);
  }

  snapshot(projectId) {
    const state = this.states.get(projectId);
    if (!state) return null;
    return {
      projectId,
      status: state.status,
      progress: state.progress,
      currentStep: state.currentStep,
      steps: state.steps.map((step) => ({
        label: step.label,
        status: step.status,
        percent: step.percent,
      })),
      notes: [...state.notes],
      ...(state.error ? { error: state.error } : {}),
    };
  }

  /** Snapshot for a project whose analysis predates this process. */
  static staticSnapshot(project) {
    const steps = freshSteps().map((step) => ({
      label: step.label,
      percent: step.percent,
      status: project.status === 'complete' ? 'complete' : 'pending',
    }));
    if (project.status === 'failed') {
      steps[0].status = 'failed';
    }
    return {
      projectId: project.id,
      status: project.status,
      progress: project.status === 'complete' ? 100 : 0,
      currentStep:
        project.status === 'complete'
          ? 'Complete'
          : project.status === 'failed'
            ? 'Analysis failed'
            : ANALYSIS_STEPS[0].label,
      steps,
      notes: [],
      ...(project.status === 'failed' ? { error: project.errorMessage ?? 'Analysis failed' } : {}),
    };
  }

  #emit(projectId, type) {
    const snapshot = this.snapshot(projectId);
    if (!snapshot) return;
    this.emit(`project:${projectId}`, { type, snapshot });
  }

  #scheduleCleanup(projectId) {
    const timer = setTimeout(() => this.states.delete(projectId), RETENTION_MS);
    timer.unref?.();
  }
}

function previousPercent(key) {
  const index = ANALYSIS_STEPS.findIndex((step) => step.key === key);
  if (index <= 0) return 0;
  return ANALYSIS_STEPS[index - 1].percent;
}

export const progressTracker = new ProgressTracker();
export default progressTracker;
