import test from 'node:test';
import assert from 'node:assert/strict';
import { config, signup, waitForAnalysis, withApp } from './helpers.js';

test('a guest analysis returns full keyword data without a copy section', async () => {
  await withApp(async (context) => {
    const response = await context.request('/guest/analyze', {
      method: 'POST',
      body: { url: context.site.origin, goal: 'leads' },
    });

    assert.equal(response.status, 200);
    assert.equal(response.body.name, 'Northwind Analytics', 'the company name is inferred from the site');
    assert.equal(response.body.goal, 'leads');
    assert.ok(response.body.totalKeywords > 20);
    assert.ok(response.body.themes.painPoints.length > 0);
    assert.ok(response.body.insights.valueProps.length > 0);
    assert.ok(response.body.sources.pages.length > 1);
    assert.equal(response.body.copyRecs, undefined, 'copy stays behind the signup wall');
    assert.equal(response.body.id, undefined, 'guest analyses are not persisted');
  });
});

test('guest input is validated the same way as a project', async () => {
  await withApp(async (context) => {
    const badUrl = await context.request('/guest/analyze', {
      method: 'POST',
      body: { url: 'javascript:alert(1)', goal: 'leads' },
    });
    assert.equal(badUrl.status, 400);
    assert.equal(badUrl.body.error.details[0].field, 'url');

    const badGoal = await context.request('/guest/analyze', {
      method: 'POST',
      body: { url: context.site.origin, goal: 'nope' },
    });
    assert.equal(badGoal.status, 400);

    const unreachable = await context.request('/guest/analyze', {
      method: 'POST',
      body: { url: `${context.site.origin}/missing-page`, goal: 'leads' },
    });
    assert.equal(unreachable.status, 400);
    assert.match(unreachable.body.error.message, /404/);
  });
});

test('guest analyses are rate limited per IP', async () => {
  const original = config.rateLimits.guestAnalysisPerHour;
  config.rateLimits.guestAnalysisPerHour = 2;
  try {
    await withApp(async (context) => {
      const limiter = context.app.locals.limiters.guestLimiter;

      // The limiter is driven directly so the test does not depend on how long
      // real analyses take, then the endpoint is checked once the window is full.
      assert.equal(limiter.consume('1.2.3.4').allowed, true);
      assert.equal(limiter.consume('1.2.3.4').allowed, true);
      assert.equal(limiter.consume('1.2.3.4').allowed, false);
      assert.equal(limiter.consume('5.6.7.8').allowed, true, 'limits are per IP');

      const response = await context.request('/guest/analyze', {
        method: 'POST',
        headers: { 'x-forwarded-for': '1.2.3.4' },
        body: { url: context.site.origin, goal: 'leads' },
      });
      assert.equal(response.status, 429);
      assert.equal(response.body.error.code, 'rate_limited');
      assert.ok(Number(response.headers.get('retry-after')) > 0);

      const other = await context.request('/guest/analyze', {
        method: 'POST',
        headers: { 'x-forwarded-for': '9.9.9.9' },
        body: { url: context.site.origin, goal: 'leads' },
      });
      assert.equal(other.status, 200, 'a different IP is unaffected');
    });
  } finally {
    config.rateLimits.guestAnalysisPerHour = original;
  }
});

test('a guest analysis can be migrated into a project after signup', async () => {
  await withApp(async (context) => {
    const guest = await context.request('/guest/analyze', {
      method: 'POST',
      body: { url: context.site.origin, goal: 'awareness' },
    });
    assert.equal(guest.status, 200);

    const account = await signup(context);
    const project = await context.request('/projects', {
      method: 'POST',
      token: account.token,
      body: {
        name: guest.body.name,
        url: guest.body.url,
        goal: guest.body.goal,
        privacyConsent: true,
      },
    });
    assert.equal(project.status, 201);
    assert.equal(project.body.name, 'Northwind Analytics');

    const status = await waitForAnalysis(context, account.token, project.body.id);
    assert.equal(status.status, 'complete');
  });
});

test('CORS headers restrict the browser origin when configured', async () => {
  const original = config.cors.origins;
  config.cors.origins = ['https://app.convert.test'];
  try {
    await withApp(async (context) => {
      const allowed = await fetch(`${context.base}/v1/health`, {
        headers: { origin: 'https://app.convert.test' },
      });
      assert.equal(allowed.headers.get('access-control-allow-origin'), 'https://app.convert.test');
      await allowed.text();

      const rejected = await fetch(`${context.base}/v1/health`, {
        headers: { origin: 'https://evil.test' },
      });
      assert.equal(rejected.headers.get('access-control-allow-origin'), null);
      await rejected.text();

      const preflight = await fetch(`${context.base}/v1/projects`, {
        method: 'OPTIONS',
        headers: { origin: 'https://evil.test', 'access-control-request-method': 'POST' },
      });
      assert.equal(preflight.status, 403);
      await preflight.text();
    });
  } finally {
    config.cors.origins = original;
  }
});

test('health and meta describe the running service', async () => {
  await withApp(async (context) => {
    const health = await context.request('/health');
    assert.equal(health.status, 200);
    assert.equal(health.body.status, 'ok');

    const meta = await context.request('/meta');
    assert.equal(meta.status, 200);
    assert.equal(meta.body.themes.painPoints.color, '#E84855');
    assert.equal(meta.body.goals.demo.label, 'Demo Bookings');
    assert.equal(meta.body.limits.maxAdditionalPages, 5);
  });
});

test('the SPA is served for unknown non-API paths', async () => {
  await withApp(async (context) => {
    const root = await fetch(`${context.base}/`);
    assert.equal(root.status, 200);
    const html = await root.text();
    assert.match(html, /<title>Convert/);

    const deepLink = await fetch(`${context.base}/dashboard`);
    assert.equal(deepLink.status, 200);
    await deepLink.text();
  });
});
