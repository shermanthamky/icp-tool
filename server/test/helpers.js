/**
 * Test harness. Environment variables are set before the app module graph is
 * imported (hence the dynamic import) so the singleton config picks them up.
 */
process.env.NODE_ENV = 'test';
process.env.SQLITE_PATH = ':memory:';
process.env.JWT_SECRET = 'test-secret';
process.env.MIN_STEP_DURATION_MS = '0';
process.env.ALLOW_PRIVATE_TARGETS = '1';
process.env.BCRYPT_ROUNDS = '4';
process.env.GUEST_ANALYSES_PER_HOUR = process.env.GUEST_ANALYSES_PER_HOUR ?? '50';
process.env.USER_ANALYSES_PER_HOUR = process.env.USER_ANALYSES_PER_HOUR ?? '200';
process.env.AUTH_ATTEMPTS_PER_HOUR = process.env.AUTH_ATTEMPTS_PER_HOUR ?? '500';

// The suite runs against SQLite by default; set TEST_DATABASE_URL to exercise the
// Postgres driver with the same tests (see `npm run test:postgres`).
if (process.env.TEST_DATABASE_URL) {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
} else {
  delete process.env.DATABASE_URL;
}

const { createApp } = await import('../src/app.js');
const { startFixtureSite } = await import('./fixtures/serve-fixture-site.js');
export const { default: config } = await import('../src/config.js');

const LINKEDIN_COMPANY_HTML = `<!doctype html><html><head>
  <meta property="og:title" content="Northwind Analytics | LinkedIn">
  <meta property="og:description" content="Conversion analytics for ecommerce marketing teams.">
</head><body>
  <h2>About</h2>
  <p>We help ecommerce marketing teams replace manual reporting with real-time conversion analytics.</p>
  <p>Specialties: conversion analytics, attribution reporting, landing page optimisation.</p>
</body></html>`;

const LINKEDIN_AUTHWALL_HTML =
  '<!doctype html><html><body><h1>Sign in to see more</h1><a href="/authwall">Join LinkedIn</a></body></html>';

/**
 * Tests must never reach the public internet: only the local fixture site is
 * fetched for real, while social providers are simulated so both the success and
 * the graceful-degradation paths are covered deterministically.
 */
export async function offlineFetch(input, options) {
  const url = typeof input === 'string' ? input : input.toString();
  const { hostname, pathname } = new URL(url);

  if (hostname === '127.0.0.1' || hostname === 'localhost') {
    return fetch(url, options);
  }
  if (hostname.endsWith('linkedin.com')) {
    const html = pathname.includes('/blocked') ? LINKEDIN_AUTHWALL_HTML : LINKEDIN_COMPANY_HTML;
    return new Response(html, { status: 200, headers: { 'content-type': 'text/html' } });
  }
  // Everything else behaves like an unreachable host.
  throw new TypeError('fetch failed');
}

/**
 * Boots the API and the fixture customer site, runs `body`, then tears both down.
 * @param {(context: {request: Function, base: string, site: object, app: object}) => Promise<void>} body
 */
export async function withApp(body, { analysisOptions } = {}) {
  const site = await startFixtureSite();
  const app = await createApp({
    analysisOptions: { fetchImpl: offlineFetch, ...analysisOptions },
  });
  // A shared Postgres database persists between tests, so start each one clean.
  for (const table of [
    'project_shares',
    'project_copy_edits',
    'project_theme_edits',
    'analysis_results',
    'projects',
    'users',
  ]) {
    await app.locals.db.query(`DELETE FROM ${table}`);
  }
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;

  const context = {
    app,
    site,
    base,
    request: (path, options) => request(`${base}${path.startsWith('/v1') ? '' : '/v1'}${path}`, options),
  };

  try {
    await body(context);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await site.close();
    await app.locals.db.close();
  }
}

export async function request(url, { method = 'GET', body, token, headers = {}, raw = false } = {}) {
  const requestHeaders = { ...headers };
  if (body !== undefined) requestHeaders['content-type'] = 'application/json';
  if (token) requestHeaders.authorization = `Bearer ${token}`;

  const response = await fetch(url, {
    method,
    headers: requestHeaders,
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  if (raw) return response;

  const text = await response.text();
  let parsed = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  }
  return { status: response.status, body: parsed, headers: response.headers };
}

export async function signup(context, overrides = {}) {
  const suffix = Math.random().toString(36).slice(2, 8);
  const payload = {
    name: 'Jane Smith',
    email: `jane-${suffix}@example.com`,
    password: 'secret123',
    ...overrides,
  };
  const response = await context.request('/auth/signup', { method: 'POST', body: payload });
  if (response.status !== 200) {
    throw new Error(`signup failed: ${response.status} ${JSON.stringify(response.body)}`);
  }
  return { ...response.body, password: payload.password };
}

/** Creates a project and waits for its analysis to settle. */
export async function createAnalysedProject(context, token, overrides = {}) {
  const created = await context.request('/projects', {
    method: 'POST',
    token,
    body: {
      name: 'Northwind',
      url: context.site.origin,
      goal: 'leads',
      privacyConsent: true,
      ...overrides,
    },
  });
  if (created.status !== 201) {
    throw new Error(`create failed: ${created.status} ${JSON.stringify(created.body)}`);
  }
  const status = await waitForAnalysis(context, token, created.body.id);
  return { project: created.body, status };
}

export async function waitForAnalysis(context, token, projectId, { timeoutMs = 30000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const response = await context.request(`/projects/${projectId}/status`, { token });
    if (response.status !== 200) {
      throw new Error(`status failed: ${response.status} ${JSON.stringify(response.body)}`);
    }
    if (response.body.status !== 'processing') return response.body;
    await delay(40);
  }
  throw new Error('analysis did not finish in time');
}

export function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
