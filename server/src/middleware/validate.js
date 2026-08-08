import { z } from 'zod';
import config from '../config.js';
import { ApiError } from '../lib/errors.js';
import { GOALS } from '../services/copy.js';

const LINKEDIN_PATTERN = /^https?:\/\/(www\.)?linkedin\.com\/company\/.+/i;
const TWITTER_PATTERN = /^https?:\/\/(www\.)?(x\.com|twitter\.com)\/.+/i;

/** Turns zod issues into the field-level details the frontend renders inline. */
function toDetails(error) {
  return error.issues.map((issue) => ({
    field: issue.path.join('.') || '(root)',
    message: issue.message,
  }));
}

export function parseOrThrow(schema, payload, { status = 400 } = {}) {
  const result = schema.safeParse(payload);
  if (result.success) return result.data;
  const details = toDetails(result.error);
  const message = details[0]?.message ?? 'Invalid request';
  if (status === 422) throw ApiError.unprocessable(message, details);
  throw ApiError.badRequest(message, details);
}

export function validateBody(schema, options) {
  return (req, _res, next) => {
    try {
      req.validated = parseOrThrow(schema, req.body ?? {}, options);
      next();
    } catch (error) {
      next(error);
    }
  };
}

export function validateQuery(schema) {
  return (req, _res, next) => {
    try {
      req.validatedQuery = parseOrThrow(schema, req.query ?? {});
      next();
    } catch (error) {
      next(error);
    }
  };
}

const trimmed = (schema) => z.preprocess((value) => (typeof value === 'string' ? value.trim() : value), schema);

/** Blank optional URLs arrive as '' from HTML forms; treat them as absent. */
const optionalUrl = (pattern, message) =>
  z.preprocess(
    (value) => {
      if (value === null || value === undefined) return undefined;
      if (typeof value === 'string' && value.trim() === '') return undefined;
      return typeof value === 'string' ? value.trim() : value;
    },
    z
      .string()
      .max(500, 'URL must be 500 characters or fewer')
      .regex(pattern, message)
      .optional(),
  );

export const httpUrl = trimmed(
  z
    .string()
    .min(1, 'A website URL is required')
    .max(500, 'URL must be 500 characters or fewer')
    .refine((value) => {
      try {
        const parsed = new URL(value);
        // Section 2.8: HTTP/HTTPS only, and the host must look like a domain.
        if (!/^https?:$/.test(parsed.protocol)) return false;
        if (/\./.test(parsed.hostname)) return true;
        // Dotless hosts such as "localhost" are only useful for local fixtures.
        return config.analysis.allowPrivateTargets;
      } catch {
        return false;
      }
    }, 'Enter a valid http(s) URL, for example https://example.com'),
);

export const goalSchema = z.enum(GOALS, {
  message: `Goal must be one of: ${GOALS.join(', ')}`,
});

export const signupSchema = z.object({
  name: trimmed(z.string().min(1, 'Name is required').max(100, 'Name must be 100 characters or fewer')),
  email: trimmed(z.string().max(255).pipe(z.string().email('Enter a valid email address'))),
  password: z.string().min(6, 'Password must be at least 6 characters').max(200),
});

export const loginSchema = z.object({
  email: trimmed(z.string().min(1, 'Email is required').max(255)),
  password: z.string().min(1, 'Password is required').max(200),
});

export const updateProfileSchema = z.object({
  name: trimmed(z.string().min(1, 'Name is required').max(100, 'Name must be 100 characters or fewer')),
});

export const createProjectSchema = z.object({
  name: trimmed(
    z.string().min(1, 'Project name is required').max(200, 'Name must be 200 characters or fewer'),
  ),
  url: httpUrl,
  linkedin: optionalUrl(
    LINKEDIN_PATTERN,
    'LinkedIn URL must look like https://linkedin.com/company/your-company',
  ),
  twitter: optionalUrl(TWITTER_PATTERN, 'X/Twitter URL must look like https://x.com/your-handle'),
  goal: goalSchema,
  privacyConsent: z.boolean({ message: 'Privacy consent is required' }),
});

export const updateProjectSchema = z
  .object({
    name: trimmed(z.string().min(1).max(200)).optional(),
    linkedin: optionalUrl(LINKEDIN_PATTERN, 'LinkedIn URL must look like https://linkedin.com/company/your-company').nullable(),
    twitter: optionalUrl(TWITTER_PATTERN, 'X/Twitter URL must look like https://x.com/your-handle').nullable(),
    goal: goalSchema.optional(),
  })
  .partial()
  .refine((value) => Object.keys(value).length > 0, 'Provide at least one field to update');

export const reanalyzeSchema = z
  .object({
    url: httpUrl.optional(),
    linkedin: optionalUrl(LINKEDIN_PATTERN, 'LinkedIn URL must look like https://linkedin.com/company/your-company').nullable(),
    twitter: optionalUrl(TWITTER_PATTERN, 'X/Twitter URL must look like https://x.com/your-handle').nullable(),
  })
  .partial();

export const guestAnalyzeSchema = z.object({
  url: httpUrl,
  linkedin: optionalUrl(
    LINKEDIN_PATTERN,
    'LinkedIn URL must look like https://linkedin.com/company/your-company',
  ),
  twitter: optionalUrl(TWITTER_PATTERN, 'X/Twitter URL must look like https://x.com/your-handle'),
  goal: goalSchema,
});

export const listProjectsQuerySchema = z.object({
  status: z.enum(['processing', 'complete', 'failed']).optional(),
});

export const goalQuerySchema = z.object({
  goal: goalSchema,
});

const copyLine = (label, max) =>
  trimmed(
    z
      .string()
      .min(1, `${label} cannot be empty`)
      .max(max, `${label} must be ${max} characters or fewer`),
  );

const copyLines = (label, { min = 1, max, itemMax }) =>
  z
    .array(copyLine(label, itemMax))
    .min(min, `Provide at least ${min} ${label.toLowerCase()}`)
    .max(max, `Provide no more than ${max} ${label.toLowerCase()}`);

/**
 * Server-owned fields that GET /projects/:id/copy returns. A client that edits
 * that response and sends it straight back should not be rejected for echoing
 * them, but anything else unrecognised is still an error worth reporting.
 */
const COPY_RESPONSE_METADATA = ['projectId', 'goal', 'goalLabel', 'edited', 'stale', 'editedAt'];

export const copyEditSchema = z
  .preprocess((value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    const body = { ...value };
    for (const field of COPY_RESPONSE_METADATA) delete body[field];
    return body;
  }, z
  .object({
    headlines: copyLines('Headline', { max: 10, itemMax: 120 }),
    subheads: copyLines('Subhead', { max: 10, itemMax: 300 }),
    benefits: copyLines('Benefit', { max: 12, itemMax: 300 }),
    ctas: copyLines('Call to action', { max: 10, itemMax: 80 }),
    adKeywords: z
      .object({
        angles: copyLines('Ad angle', { max: 10, itemMax: 300 }),
        negatives: copyLines('Negative keyword', { min: 0, max: 100, itemMax: 100 }),
        clusters: z
          .array(
            z
              .object({
                name: copyLine('Cluster name', 80),
                keywords: copyLines('Cluster keyword', { min: 0, max: 30, itemMax: 100 }),
              })
              .strict(),
          )
          .min(1, 'Provide at least one keyword cluster')
          .max(10, 'Provide no more than 10 keyword clusters'),
      })
      .strict(),
  })
  .strict());

const themeKeywordSchema = z
  .object({
    text: copyLine('Keyword', 120),
    relevance: z.number().min(0).max(100).default(50),
    frequency: z.number().int().min(0).max(1_000_000).default(1),
    source: copyLine('Keyword source', 500).default('User edit'),
  })
  .strict();

const themesShape = Object.fromEntries(
  ['painPoints', 'outcomes', 'features', 'industries', 'audienceRoles', 'differentiators'].map(
    (key) => [key, z.array(themeKeywordSchema).max(50, 'Each theme is limited to 50 keywords')],
  ),
);

export const themeEditSchema = z
  .object({
    themes: z.object(themesShape).strict(),
  })
  .strict();
