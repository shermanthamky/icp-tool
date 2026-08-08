import test from 'node:test';
import assert from 'node:assert/strict';
import { createAnalysedProject, signup, waitForAnalysis, withApp } from './helpers.js';

function editableCopy(copy) {
  return {
    headlines: copy.headlines,
    subheads: copy.subheads,
    benefits: copy.benefits,
    ctas: copy.ctas,
    adKeywords: copy.adKeywords,
  };
}

test('copy edits are saved per goal, exported, and reset to generated copy', async () => {
  await withApp(async (context) => {
    const account = await signup(context);
    const { project } = await createAnalysedProject(context, account.token);
    const path = `/projects/${project.id}/copy?goal=leads`;
    const generated = await context.request(path, { token: account.token });
    const payload = editableCopy(generated.body);
    payload.headlines = ['A headline written by the user', ...payload.headlines.slice(1)];

    const saved = await context.request(path, {
      method: 'PUT',
      token: account.token,
      body: payload,
    });
    assert.equal(saved.status, 200);
    assert.equal(saved.body.edited, true);
    assert.equal(saved.body.stale, false);
    assert.equal(saved.body.headlines[0], 'A headline written by the user');

    const reread = await context.request(path, { token: account.token });
    assert.equal(reread.body.headlines[0], 'A headline written by the user');
    assert.equal(reread.body.edited, true);

    const demo = await context.request(`/projects/${project.id}/copy?goal=demo`, {
      token: account.token,
    });
    assert.equal(demo.body.edited, false, 'edits are isolated by campaign goal');

    const report = await context.request(`/projects/${project.id}/export/report?goal=leads`, {
      token: account.token,
      raw: true,
    });
    assert.match(await report.text(), /A headline written by the user/);

    const reset = await context.request(path, { method: 'DELETE', token: account.token });
    assert.equal(reset.status, 200);
    assert.equal(reset.body.edited, false);
    assert.equal(reset.body.headlines[0], generated.body.headlines[0]);

    const invalid = await context.request(`/projects/${project.id}/copy?goal=unknown`, {
      method: 'PUT',
      token: account.token,
      body: payload,
    });
    assert.equal(invalid.status, 400);
  });
});

test('a copy response can be edited and sent straight back', async () => {
  await withApp(async (context) => {
    const account = await signup(context);
    const { project } = await createAnalysedProject(context, account.token);
    const path = `/projects/${project.id}/copy?goal=leads`;

    // The obvious client flow is GET, tweak, PUT. The response carries fields the
    // server owns (projectId, goal, edited, ...) and echoing them must be accepted.
    const generated = await context.request(path, { token: account.token });
    const payload = { ...generated.body, ctas: ['Talk to sales', ...generated.body.ctas.slice(1)] };

    const saved = await context.request(path, { method: 'PUT', token: account.token, body: payload });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal(saved.body.ctas[0], 'Talk to sales');
    assert.equal(saved.body.edited, true);

    const unknownField = await context.request(path, {
      method: 'PUT',
      token: account.token,
      body: { ...payload, headlinez: ['typo'] },
    });
    assert.equal(unknownField.status, 400, 'a genuinely unknown key is still rejected');
  });
});

test('keyword themes support add, edit, remove, CSV export, and reset', async () => {
  await withApp(async (context) => {
    const account = await signup(context);
    const { project } = await createAnalysedProject(context, account.token);
    const originalResponse = await context.request(`/projects/${project.id}`, { token: account.token });
    const original = originalResponse.body;
    const themes = structuredClone(original.themes);
    const removed = themes.painPoints.shift();
    themes.painPoints[0].text = 'edited customer friction';
    themes.outcomes.push({
      text: 'user-added conversion lift',
      relevance: 77,
      frequency: 1,
      source: 'User edit',
    });

    const saved = await context.request(`/projects/${project.id}/themes`, {
      method: 'PATCH',
      token: account.token,
      body: { themes },
    });
    assert.equal(saved.status, 200);
    assert.equal(saved.body.themesEdited, true);
    assert.equal(saved.body.themes.painPoints[0].text, 'edited customer friction');
    assert.ok(saved.body.themes.outcomes.some((keyword) => keyword.text === 'user-added conversion lift'));
    assert.equal(saved.body.totalKeywords, original.totalKeywords);

    const csv = await context.request(`/projects/${project.id}/export/csv`, {
      token: account.token,
      raw: true,
    });
    const csvText = await csv.text();
    assert.match(csvText, /edited customer friction/);
    assert.match(csvText, /user-added conversion lift/);
    assert.ok(!csvText.includes(removed.text), 'removed keyword is absent from the export');

    const reset = await context.request(`/projects/${project.id}/themes`, {
      method: 'DELETE',
      token: account.token,
    });
    assert.equal(reset.status, 200);
    assert.equal(reset.body.themesEdited, false);
    assert.deepEqual(reset.body.themes, original.themes);
    assert.equal(reset.body.totalKeywords, original.totalKeywords);
  });
});

test('copy and theme edit routes enforce project ownership', async () => {
  await withApp(async (context) => {
    const owner = await signup(context, { email: 'edit-owner@example.com' });
    const stranger = await signup(context, { email: 'edit-stranger@example.com' });
    const { project } = await createAnalysedProject(context, owner.token);
    const copy = await context.request(`/projects/${project.id}/copy?goal=leads`, {
      token: owner.token,
    });
    const full = await context.request(`/projects/${project.id}`, { token: owner.token });

    for (const request of [
      context.request(`/projects/${project.id}/copy?goal=leads`, {
        method: 'PUT',
        token: stranger.token,
        body: editableCopy(copy.body),
      }),
      context.request(`/projects/${project.id}/themes`, {
        method: 'PATCH',
        token: stranger.token,
        body: { themes: full.body.themes },
      }),
      context.request(`/projects/${project.id}/copy?goal=leads`, {
        token: stranger.token,
      }),
    ]) {
      assert.equal((await request).status, 404);
    }
  });
});

test('re-analysis clears theme overrides and marks retained copy edits stale', async () => {
  await withApp(async (context) => {
    const account = await signup(context);
    const { project } = await createAnalysedProject(context, account.token);
    const copyPath = `/projects/${project.id}/copy?goal=leads`;
    const copy = await context.request(copyPath, { token: account.token });
    const payload = editableCopy(copy.body);
    payload.headlines[0] = 'Keep this headline after re-analysis';
    await context.request(copyPath, { method: 'PUT', token: account.token, body: payload });

    const full = await context.request(`/projects/${project.id}`, { token: account.token });
    const themes = structuredClone(full.body.themes);
    themes.features.push({ text: 'temporary edit' });
    await context.request(`/projects/${project.id}/themes`, {
      method: 'PATCH',
      token: account.token,
      body: { themes },
    });

    const restarted = await context.request(`/projects/${project.id}/analyze`, {
      method: 'POST',
      token: account.token,
      body: {},
    });
    assert.equal(restarted.status, 200);
    await waitForAnalysis(context, account.token, project.id);

    const after = await context.request(`/projects/${project.id}`, { token: account.token });
    assert.equal(after.body.themesEdited, false);
    assert.ok(!after.body.themes.features.some((keyword) => keyword.text === 'temporary edit'));

    const retained = await context.request(copyPath, { token: account.token });
    assert.equal(retained.body.edited, true);
    assert.equal(retained.body.stale, true);
    assert.equal(retained.body.headlines[0], 'Keep this headline after re-analysis');
  });
});

test('share links expose edited report data without owner fields and can be revoked', async () => {
  await withApp(async (context) => {
    const owner = await signup(context, {
      name: 'Private Owner Name',
      email: 'private-owner@example.com',
    });
    const { project } = await createAnalysedProject(context, owner.token, {
      name: 'Public Project Name',
    });
    const copyPath = `/projects/${project.id}/copy?goal=leads`;
    const copy = await context.request(copyPath, { token: owner.token });
    const payload = editableCopy(copy.body);
    payload.headlines[0] = 'Shared edited headline';
    await context.request(copyPath, { method: 'PUT', token: owner.token, body: payload });

    const full = await context.request(`/projects/${project.id}`, { token: owner.token });
    const themes = structuredClone(full.body.themes);
    themes.outcomes.push({ text: 'shared added keyword' });
    await context.request(`/projects/${project.id}/themes`, {
      method: 'PATCH',
      token: owner.token,
      body: { themes },
    });

    const created = await context.request(`/projects/${project.id}/share`, {
      method: 'POST',
      token: owner.token,
    });
    assert.equal(created.status, 201);
    assert.match(created.body.token, /^[A-Za-z0-9_-]{40,}$/);
    assert.equal(created.body.path, `/share/${created.body.token}`);

    const again = await context.request(`/projects/${project.id}/share`, {
      method: 'POST',
      token: owner.token,
    });
    assert.equal(again.body.token, created.body.token);

    const shared = await context.request(`/shared/${created.body.token}`);
    assert.equal(shared.status, 200);
    assert.deepEqual(shared.body.project, {
      name: 'Public Project Name',
      url: context.site.origin,
      goal: 'leads',
      totalKeywords: full.body.totalKeywords + 1,
      themesEdited: true,
    });
    assert.equal(shared.body.copy.headlines[0], 'Shared edited headline');
    assert.ok(shared.body.themes.outcomes.some((keyword) => keyword.text === 'shared added keyword'));

    const serialized = JSON.stringify(shared.body);
    assert.ok(!serialized.includes(owner.user.id));
    assert.ok(!serialized.includes(owner.user.email));
    assert.ok(!serialized.includes(owner.user.name));
    assert.equal(shared.body.user, undefined);
    assert.equal(shared.body.owner, undefined);

    const stranger = await signup(context, { email: 'share-stranger@example.com' });
    const forbidden = await context.request(`/projects/${project.id}/share`, {
      method: 'DELETE',
      token: stranger.token,
    });
    assert.equal(forbidden.status, 404);

    const revoked = await context.request(`/projects/${project.id}/share`, {
      method: 'DELETE',
      token: owner.token,
    });
    assert.equal(revoked.status, 200);
    assert.equal((await context.request(`/shared/${created.body.token}`)).status, 404);
    assert.equal(
      (await context.request('/shared/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')).status,
      404,
    );
  });
});
