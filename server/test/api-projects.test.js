import test from 'node:test';
import assert from 'node:assert/strict';
import { createAnalysedProject, signup, waitForAnalysis, withApp } from './helpers.js';

test('creating a project starts an analysis that completes with full data', async () => {
  await withApp(async (context) => {
    const account = await signup(context);
    const created = await context.request('/projects', {
      method: 'POST',
      token: account.token,
      body: {
        name: 'Northwind',
        url: context.site.origin,
        linkedin: 'https://linkedin.com/company/northwind',
        twitter: 'https://x.com/northwind',
        goal: 'leads',
        privacyConsent: true,
      },
    });

    assert.equal(created.status, 201);
    assert.equal(created.body.status, 'processing');
    assert.equal(created.body.privacyConsent, true);
    assert.equal(created.body.twitter, 'https://x.com/northwind');

    const status = await waitForAnalysis(context, account.token, created.body.id);
    assert.equal(status.status, 'complete');
    assert.equal(status.progress, 100);
    assert.equal(status.steps.length, 7);
    assert.ok(status.steps.every((step) => step.status === 'complete'));

    const project = await context.request(`/projects/${created.body.id}`, { token: account.token });
    assert.equal(project.status, 200);
    assert.equal(project.body.status, 'complete');
    assert.ok(project.body.totalKeywords > 20, 'the fixture site yields a useful keyword set');
    assert.deepEqual(Object.keys(project.body.themes), [
      'painPoints',
      'outcomes',
      'features',
      'industries',
      'audienceRoles',
      'differentiators',
    ]);
    for (const keyword of project.body.themes.painPoints) {
      assert.equal(typeof keyword.text, 'string');
      assert.ok(keyword.relevance >= 0 && keyword.relevance <= 100);
      assert.ok(Number.isInteger(keyword.frequency));
      assert.match(keyword.source, /^(Website|Social|Derived): /);
    }
    assert.ok(project.body.insights.painPoints.length > 0);
    assert.ok(project.body.insights.socialProof.length > 0);
    assert.ok(
      project.body.sources.pages.some((page) => page.label === 'Website: /pricing'),
      'linked pages are crawled and attributed',
    );
    assert.ok(
      project.body.sources.pages.some((page) => page.label === 'Social: LinkedIn About'),
      'a reachable social source is included',
    );
    assert.ok(
      project.body.sources.skipped.some((entry) => /x\/twitter/i.test(entry.label)),
      'an unreachable social source is reported, not fatal',
    );
  });
});

test('an unreadable social source is skipped with a reason and the analysis still completes', async () => {
  await withApp(async (context) => {
    const account = await signup(context);
    const created = await context.request('/projects', {
      method: 'POST',
      token: account.token,
      body: {
        name: 'Walled off',
        url: context.site.origin,
        linkedin: 'https://linkedin.com/company/blocked',
        goal: 'leads',
        privacyConsent: true,
      },
    });

    const status = await waitForAnalysis(context, account.token, created.body.id);
    assert.equal(status.status, 'complete');
    assert.ok(
      status.notes.some((note) => /authentication wall/i.test(note)),
      'the processing page explains why the source was skipped',
    );

    const project = await context.request(`/projects/${created.body.id}`, { token: account.token });
    assert.ok(project.body.totalKeywords > 20, 'website data alone still produces keywords');
    assert.ok(
      project.body.sources.skipped.some((entry) => /LinkedIn/.test(entry.label)),
      'the skip is recorded with the stored result',
    );
  });
});

test('project creation validates every documented rule', async () => {
  await withApp(async (context) => {
    const account = await signup(context);
    const create = (body) => context.request('/projects', { method: 'POST', token: account.token, body });

    const noConsent = await create({
      name: 'No consent',
      url: context.site.origin,
      goal: 'leads',
      privacyConsent: false,
    });
    assert.equal(noConsent.status, 403);
    assert.equal(noConsent.body.error.code, 'privacy_consent_required');

    const badUrl = await create({ name: 'Bad', url: 'not-a-url', goal: 'leads', privacyConsent: true });
    assert.equal(badUrl.status, 400);
    assert.equal(badUrl.body.error.details[0].field, 'url');

    const badGoal = await create({
      name: 'Bad goal',
      url: context.site.origin,
      goal: 'virality',
      privacyConsent: true,
    });
    assert.equal(badGoal.status, 400);
    assert.equal(badGoal.body.error.details[0].field, 'goal');

    const badLinkedin = await create({
      name: 'Bad linkedin',
      url: context.site.origin,
      linkedin: 'https://linkedin.com/in/someone',
      goal: 'leads',
      privacyConsent: true,
    });
    assert.equal(badLinkedin.status, 400);
    assert.match(badLinkedin.body.error.message, /linkedin\.com\/company/);

    const badTwitter = await create({
      name: 'Bad twitter',
      url: context.site.origin,
      twitter: 'https://facebook.com/someone',
      goal: 'leads',
      privacyConsent: true,
    });
    assert.equal(badTwitter.status, 400);
    assert.equal(badTwitter.body.error.details[0].field, 'twitter');

    const emptySocials = await create({
      name: 'Blank socials',
      url: context.site.origin,
      linkedin: '',
      twitter: '',
      goal: 'leads',
      privacyConsent: true,
    });
    assert.equal(emptySocials.status, 201, 'blank optional fields are treated as absent');
    assert.equal(emptySocials.body.linkedin, null);
  });
});

test('a failed analysis records an actionable error and can be retried', async () => {
  await withApp(async (context) => {
    const account = await signup(context);
    const created = await context.request('/projects', {
      method: 'POST',
      token: account.token,
      body: {
        name: 'Missing page',
        url: `${context.site.origin}/does-not-exist`,
        goal: 'demo',
        privacyConsent: true,
      },
    });
    assert.equal(created.status, 201);

    const status = await waitForAnalysis(context, account.token, created.body.id);
    assert.equal(status.status, 'failed');
    assert.match(status.error, /404/);

    const project = await context.request(`/projects/${created.body.id}`, { token: account.token });
    assert.equal(project.body.status, 'failed');
    assert.match(project.body.errorMessage, /404/);
    assert.equal(project.body.themes, null, 'no partial results are exposed');

    const copy = await context.request(`/projects/${created.body.id}/copy?goal=demo`, {
      token: account.token,
    });
    assert.equal(copy.status, 404);

    // Retrying with a working URL recovers the project.
    const retried = await context.request(`/projects/${created.body.id}/analyze`, {
      method: 'POST',
      token: account.token,
      body: { url: context.site.origin },
    });
    assert.equal(retried.status, 200);
    assert.equal(retried.body.status, 'processing');

    const afterRetry = await waitForAnalysis(context, account.token, created.body.id);
    assert.equal(afterRetry.status, 'complete');
  });
});

test('projects are listed newest first and scoped to their owner', async () => {
  await withApp(async (context) => {
    const owner = await signup(context, { email: 'owner@company.com' });
    const stranger = await signup(context, { email: 'stranger@company.com' });

    const { project } = await createAnalysedProject(context, owner.token, { name: 'First' });
    const second = await createAnalysedProject(context, owner.token, { name: 'Second' });

    const list = await context.request('/projects', { token: owner.token });
    assert.equal(list.status, 200);
    assert.equal(list.body.projects.length, 2);
    assert.equal(list.body.projects[0].name, 'Second', 'newest first');
    assert.equal(list.body.projects[0].themes, undefined, 'the list stays summary-only');
    assert.ok(list.body.projects[0].totalKeywords > 0);

    const filtered = await context.request('/projects?status=complete', { token: owner.token });
    assert.equal(filtered.body.projects.length, 2);
    const none = await context.request('/projects?status=failed', { token: owner.token });
    assert.equal(none.body.projects.length, 0);
    const invalid = await context.request('/projects?status=bogus', { token: owner.token });
    assert.equal(invalid.status, 400);

    // Row-level isolation: another account cannot see or touch these projects.
    assert.equal((await context.request('/projects', { token: stranger.token })).body.projects.length, 0);
    assert.equal((await context.request(`/projects/${project.id}`, { token: stranger.token })).status, 404);
    assert.equal(
      (await context.request(`/projects/${project.id}`, { method: 'DELETE', token: stranger.token })).status,
      404,
    );
    assert.equal(
      (await context.request(`/projects/${second.project.id}/copy?goal=leads`, { token: stranger.token }))
        .status,
      404,
    );
  });
});

test('project metadata can be updated without re-running the analysis', async () => {
  await withApp(async (context) => {
    const account = await signup(context);
    const { project } = await createAnalysedProject(context, account.token);

    const updated = await context.request(`/projects/${project.id}`, {
      method: 'PUT',
      token: account.token,
      body: { name: 'Northwind Analytics', goal: 'demo', linkedin: 'https://linkedin.com/company/northwind' },
    });
    assert.equal(updated.status, 200);
    assert.equal(updated.body.name, 'Northwind Analytics');
    assert.equal(updated.body.goal, 'demo');
    assert.equal(updated.body.linkedin, 'https://linkedin.com/company/northwind');
    assert.equal(updated.body.status, 'complete', 'the analysis is untouched');
    assert.ok(updated.body.totalKeywords > 0);

    const cleared = await context.request(`/projects/${project.id}`, {
      method: 'PUT',
      token: account.token,
      body: { linkedin: null },
    });
    assert.equal(cleared.body.linkedin, null);

    const empty = await context.request(`/projects/${project.id}`, {
      method: 'PUT',
      token: account.token,
      body: {},
    });
    assert.equal(empty.status, 400);
  });
});

test('copy recommendations are generated per goal from stored analysis data', async () => {
  await withApp(async (context) => {
    const account = await signup(context);
    const { project } = await createAnalysedProject(context, account.token);

    const leads = await context.request(`/projects/${project.id}/copy?goal=leads`, { token: account.token });
    assert.equal(leads.status, 200);
    assert.equal(leads.body.projectId, project.id);
    assert.equal(leads.body.goal, 'leads');
    assert.equal(leads.body.headlines.length, 5);
    assert.equal(leads.body.subheads.length, 3);
    assert.equal(leads.body.benefits.length, 4);
    assert.equal(leads.body.ctas.length, 4);
    assert.equal(leads.body.adKeywords.clusters.length, 3);
    assert.ok(leads.body.adKeywords.negatives.length >= 10);
    assert.ok(
      leads.body.adKeywords.clusters[1].keywords.length > 0,
      'problem-aware cluster is populated from the analysis',
    );

    const demo = await context.request(`/projects/${project.id}/copy?goal=demo`, { token: account.token });
    assert.notDeepEqual(demo.body.ctas, leads.body.ctas, 'the goal changes the calls to action');

    assert.equal((await context.request(`/projects/${project.id}/copy`, { token: account.token })).status, 400);
    assert.equal(
      (await context.request(`/projects/${project.id}/copy?goal=nope`, { token: account.token })).status,
      400,
    );
  });
});

test('exports download as files with the documented headers', async () => {
  await withApp(async (context) => {
    const account = await signup(context);
    const { project } = await createAnalysedProject(context, account.token, { name: 'Northwind Analytics' });

    const csv = await context.request(`/projects/${project.id}/export/csv`, {
      token: account.token,
      raw: true,
    });
    assert.equal(csv.status, 200);
    assert.match(csv.headers.get('content-type'), /text\/csv/);
    assert.equal(
      csv.headers.get('content-disposition'),
      'attachment; filename="northwind_analytics_keywords.csv"',
    );
    const csvText = await csv.text();
    assert.match(csvText.split('\r\n')[0], /^\uFEFF?Keyword,Theme,Relevance,Frequency,Source$/);
    assert.ok(csvText.split('\r\n').length > 10);

    const report = await context.request(`/projects/${project.id}/export/report?goal=demo`, {
      token: account.token,
      raw: true,
    });
    assert.equal(report.status, 200);
    assert.match(report.headers.get('content-type'), /text\/plain/);
    assert.equal(
      report.headers.get('content-disposition'),
      'attachment; filename="northwind_analytics_copy_report.txt"',
    );
    const reportText = await report.text();
    assert.ok(reportText.includes('HERO HEADLINES'));
    assert.ok(reportText.includes('Book a Demo'));

    const missingGoal = await context.request(`/projects/${project.id}/export/report`, {
      token: account.token,
    });
    assert.equal(missingGoal.status, 400);
  });
});

test('deleting projects removes them individually and in bulk', async () => {
  await withApp(async (context) => {
    const account = await signup(context);
    const first = await createAnalysedProject(context, account.token, { name: 'One' });
    await createAnalysedProject(context, account.token, { name: 'Two' });

    const deleted = await context.request(`/projects/${first.project.id}`, {
      method: 'DELETE',
      token: account.token,
    });
    assert.equal(deleted.status, 200);
    assert.equal((await context.request(`/projects/${first.project.id}`, { token: account.token })).status, 404);
    assert.equal(
      (await context.request(`/projects/${first.project.id}`, { method: 'DELETE', token: account.token }))
        .status,
      404,
    );

    const all = await context.request('/projects', { method: 'DELETE', token: account.token });
    assert.equal(all.status, 200);
    assert.equal(all.body.count, 1);
    assert.equal((await context.request('/projects', { token: account.token })).body.projects.length, 0);
  });
});

test('the SSE progress stream reports progress and completion', async () => {
  await withApp(async (context) => {
    const account = await signup(context);
    const created = await context.request('/projects', {
      method: 'POST',
      token: account.token,
      body: { name: 'Streamed', url: context.site.origin, goal: 'leads', privacyConsent: true },
    });

    const response = await fetch(
      `${context.base}/v1/projects/${created.body.id}/progress/stream?access_token=${account.token}`,
      { headers: { accept: 'text/event-stream' } },
    );
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /text\/event-stream/);

    let payload = '';
    const decoder = new TextDecoder();
    for await (const chunk of response.body) {
      payload += decoder.decode(chunk, { stream: true });
      if (payload.includes('event: complete') || payload.includes('event: error')) break;
    }

    assert.ok(payload.includes('event: progress'), 'progress events are streamed');
    assert.ok(payload.includes('event: complete'), 'a completion event closes the stream');
    const lastData = payload.trim().split('\n').filter((line) => line.startsWith('data: ')).pop();
    const snapshot = JSON.parse(lastData.slice(6));
    assert.equal(snapshot.status, 'complete');
    assert.equal(snapshot.progress, 100);

    const unauthorized = await fetch(`${context.base}/v1/projects/${created.body.id}/progress/stream`);
    assert.equal(unauthorized.status, 401);
    await unauthorized.body?.cancel();
  });
});

test('status falls back to the persisted state for an unknown run', async () => {
  await withApp(async (context) => {
    const account = await signup(context);
    const { project } = await createAnalysedProject(context, account.token);

    // Drop the in-memory progress entry to simulate a restarted server.
    context.app.locals.tracker.states.delete(project.id);

    const status = await context.request(`/projects/${project.id}/status`, { token: account.token });
    assert.equal(status.status, 200);
    assert.equal(status.body.status, 'complete');
    assert.equal(status.body.progress, 100);
    assert.equal(status.body.steps.length, 7);
  });
});

test('a second analysis for the same project is rejected while one is running', async () => {
  await withApp(async (context) => {
    const account = await signup(context);
    const created = await context.request('/projects', {
      method: 'POST',
      token: account.token,
      body: { name: 'Busy', url: context.site.origin, goal: 'leads', privacyConsent: true },
    });

    const conflict = await context.request(`/projects/${created.body.id}/analyze`, {
      method: 'POST',
      token: account.token,
      body: {},
    });
    assert.equal(conflict.status, 409);
    assert.equal(conflict.body.error.code, 'analysis_running');

    await waitForAnalysis(context, account.token, created.body.id);
  });
});

test('unknown ids and routes return 404 JSON', async () => {
  await withApp(async (context) => {
    const account = await signup(context);
    const missing = await context.request('/projects/2f1c1a3e-0000-4000-8000-000000000000', {
      token: account.token,
    });
    assert.equal(missing.status, 404);
    assert.equal(missing.body.error.code, 'not_found');

    const noRoute = await context.request('/nope', { token: account.token });
    assert.equal(noRoute.status, 404);
  });
});
