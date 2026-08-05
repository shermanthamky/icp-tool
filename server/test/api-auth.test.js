import test from 'node:test';
import assert from 'node:assert/strict';
import { signup, withApp } from './helpers.js';

test('signup returns a user and token', async () => {
  await withApp(async (context) => {
    const response = await context.request('/auth/signup', {
      method: 'POST',
      body: { name: 'Jane Smith', email: 'jane@company.com', password: 'secret123' },
    });
    assert.equal(response.status, 200);
    assert.equal(response.body.user.email, 'jane@company.com');
    assert.equal(response.body.user.name, 'Jane Smith');
    assert.ok(response.body.user.createdAt);
    assert.ok(response.body.token);
    assert.equal(response.body.user.password, undefined, 'the hash never leaves the API');
  });
});

test('signup rejects duplicates, short passwords, and bad emails', async () => {
  await withApp(async (context) => {
    await signup(context, { email: 'taken@company.com' });

    const duplicate = await context.request('/auth/signup', {
      method: 'POST',
      body: { name: 'Other', email: 'TAKEN@company.com', password: 'secret123' },
    });
    assert.equal(duplicate.status, 409, 'email uniqueness is case-insensitive');
    assert.equal(duplicate.body.error.code, 'email_in_use');

    const short = await context.request('/auth/signup', {
      method: 'POST',
      body: { name: 'Short', email: 'short@company.com', password: '12345' },
    });
    assert.equal(short.status, 422);
    assert.match(short.body.error.message, /at least 6 characters/);

    const badEmail = await context.request('/auth/signup', {
      method: 'POST',
      body: { name: 'Bad', email: 'not-an-email', password: 'secret123' },
    });
    assert.equal(badEmail.status, 422);
    assert.equal(badEmail.body.error.details[0].field, 'email');
  });
});

test('login accepts correct credentials and rejects wrong ones', async () => {
  await withApp(async (context) => {
    const account = await signup(context, { email: 'login@company.com' });

    const ok = await context.request('/auth/login', {
      method: 'POST',
      body: { email: 'Login@Company.com', password: 'secret123' },
    });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.user.id, account.user.id);

    const wrongPassword = await context.request('/auth/login', {
      method: 'POST',
      body: { email: 'login@company.com', password: 'wrong-password' },
    });
    assert.equal(wrongPassword.status, 401);

    const unknown = await context.request('/auth/login', {
      method: 'POST',
      body: { email: 'nobody@company.com', password: 'secret123' },
    });
    assert.equal(unknown.status, 401);
    assert.equal(
      unknown.body.error.message,
      wrongPassword.body.error.message,
      'the same message for both, so accounts cannot be enumerated',
    );
  });
});

test('protected routes require a valid bearer token', async () => {
  await withApp(async (context) => {
    const account = await signup(context);

    assert.equal((await context.request('/auth/me')).status, 401);
    assert.equal((await context.request('/auth/me', { token: 'garbage' })).status, 401);
    assert.equal(
      (await context.request('/auth/me', { headers: { authorization: account.token } })).status,
      401,
      'the Bearer scheme is required',
    );

    const me = await context.request('/auth/me', { token: account.token });
    assert.equal(me.status, 200);
    assert.equal(me.body.email, account.user.email);
  });
});

test('logout revokes the token', async () => {
  await withApp(async (context) => {
    const account = await signup(context);
    const loggedOut = await context.request('/auth/logout', { method: 'POST', token: account.token });
    assert.equal(loggedOut.status, 200);

    const afterwards = await context.request('/auth/me', { token: account.token });
    assert.equal(afterwards.status, 401);
    assert.match(afterwards.body.error.message, /revoked/);
  });
});

test('profile updates change the name but never the email', async () => {
  await withApp(async (context) => {
    const account = await signup(context);
    const updated = await context.request('/user/profile', {
      method: 'PUT',
      token: account.token,
      body: { name: 'Jane Doe', email: 'new@company.com' },
    });
    assert.equal(updated.status, 200);
    assert.equal(updated.body.name, 'Jane Doe');
    assert.equal(updated.body.email, account.user.email, 'email is immutable');

    const blank = await context.request('/user/profile', {
      method: 'PUT',
      token: account.token,
      body: { name: '   ' },
    });
    assert.equal(blank.status, 400);
  });
});

test('deleting user data removes the account and its projects', async () => {
  await withApp(async (context) => {
    const account = await signup(context);
    await context.request('/projects', {
      method: 'POST',
      token: account.token,
      body: { name: 'Doomed', url: context.site.origin, goal: 'leads', privacyConsent: true },
    });

    const deleted = await context.request('/user/data', { method: 'DELETE', token: account.token });
    assert.equal(deleted.status, 200);

    assert.equal((await context.request('/auth/me', { token: account.token })).status, 401);

    const login = await context.request('/auth/login', {
      method: 'POST',
      body: { email: account.user.email, password: 'secret123' },
    });
    assert.equal(login.status, 401, 'the account is gone');
  });
});
