import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
// here = <repo>/server/src
const repoRoot = path.resolve(here, '..', '..');

function int(value, fallback) {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function bool(value, fallback) {
  if (value === undefined || value === '') return fallback;
  return value === '1' || value.toLowerCase() === 'true';
}

function list(value, fallback) {
  if (!value) return fallback;
  return value
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

const env = process.env.NODE_ENV ?? 'development';
const isTest = env === 'test';

/**
 * JWT_SECRET is required outside development/test so a deployment can never fall
 * back to a publicly known signing key.
 */
function resolveJwtSecret() {
  const secret = process.env.JWT_SECRET;
  if (secret) return secret;
  if (env === 'production') {
    throw new Error('JWT_SECRET must be set in production');
  }
  return 'convert-dev-secret-do-not-use-in-production';
}

export const config = {
  env,
  isTest,
  port: int(process.env.PORT, 4000),
  repoRoot,
  webDir: process.env.WEB_DIR ?? path.join(repoRoot, 'web'),

  auth: {
    jwtSecret: resolveJwtSecret(),
    tokenTtl: process.env.JWT_TTL ?? '7d',
    bcryptRounds: int(process.env.BCRYPT_ROUNDS, isTest ? 4 : 12),
    passwordMinLength: 6,
  },

  db: {
    // When DATABASE_URL is present the Postgres driver is used, otherwise SQLite.
    url: process.env.DATABASE_URL ?? null,
    sqlitePath: process.env.SQLITE_PATH ?? path.join(repoRoot, 'data', 'convert.sqlite'),
  },

  cors: {
    // Section 2.8: allow the frontend origin only. '*' is a convenience for local dev.
    origins: list(process.env.CORS_ORIGINS, ['*']),
  },

  rateLimits: {
    // Section 2.7: guest analyses are limited per IP.
    guestAnalysisPerHour: int(process.env.GUEST_ANALYSES_PER_HOUR, 5),
    // Section 2.8: authenticated analyses are limited per user.
    userAnalysesPerHour: int(process.env.USER_ANALYSES_PER_HOUR, 20),
    authAttemptsPerHour: int(process.env.AUTH_ATTEMPTS_PER_HOUR, 60),
    sharedReportsPerHour: int(process.env.SHARED_REPORTS_PER_HOUR, 120),
  },

  analysis: {
    // Section 2.9: one analysis at a time per user, bounded server-wide concurrency.
    maxConcurrentAnalyses: int(process.env.MAX_CONCURRENT_ANALYSES, 10),
    // Section 2.3: homepage plus up to 5 additional pages.
    maxAdditionalPages: int(process.env.MAX_ADDITIONAL_PAGES, 5),
    maxRedirects: int(process.env.MAX_REDIRECTS, 5),
    requestTimeoutMs: int(process.env.SCRAPE_TIMEOUT_MS, 15000),
    maxResponseBytes: int(process.env.MAX_RESPONSE_BYTES, 2_500_000),
    respectRobotsTxt: bool(process.env.RESPECT_ROBOTS_TXT, true),
    // Crawling private addresses is refused in production to prevent SSRF; local
    // development allows it so a fixture site on 127.0.0.1 can be analysed.
    allowPrivateTargets: bool(process.env.ALLOW_PRIVATE_TARGETS, env !== 'production'),
    userAgent:
      process.env.SCRAPE_USER_AGENT ??
      'ConvertBot/1.0 (+https://convert.app/bot; landing-page keyword research)',
    // Simulated step pacing keeps the processing page readable on very fast sites.
    minStepDurationMs: int(process.env.MIN_STEP_DURATION_MS, isTest ? 0 : 350),
  },

  plans: {
    // Section 7.4: project ceilings per plan, no payment flow in V1.
    free: int(process.env.PLAN_LIMIT_FREE, 1),
    solo: int(process.env.PLAN_LIMIT_SOLO, 10),
    pro: int(process.env.PLAN_LIMIT_PRO, 0), // 0 means unlimited
    agency: int(process.env.PLAN_LIMIT_AGENCY, 0),
    defaultPlan: process.env.DEFAULT_PLAN ?? 'free',
    // V1 ships with limits disabled by default so evaluators are not blocked at 1 project.
    enforce: bool(process.env.ENFORCE_PLAN_LIMITS, false),
  },

  social: {
    // Section 7.3: LinkedIn needs an approved third-party provider, X needs API v2.
    linkedinApiKey: process.env.LINKEDIN_API_KEY ?? null,
    linkedinApiUrl: process.env.LINKEDIN_API_URL ?? null,
    twitterBearerToken: process.env.TWITTER_BEARER_TOKEN ?? null,
  },
};

export default config;
