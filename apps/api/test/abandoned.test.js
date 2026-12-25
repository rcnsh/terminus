import test from 'node:test';
import assert from 'node:assert/strict';

import { makeCtx } from './_stubs.mjs';
import { BASE, KNOWN, LIMITS, cookieOf, world } from './_form.mjs';
import worker from '../src/index.ts';

const NEW = 'newcomer@u.nus.edu';
const MIN = 60_000;
const count = (w, table) => w.row(`SELECT COUNT(*) AS n FROM ${table}`).n;

function tripWorld() {
  const w = world();
  const cleared = [];
  w.env.TRIPS = {
    idFromName: (id) => id,
    get: (id) => ({
      fetch: async (url) => {
        if (new URL(url).pathname === '/clear') cleared.push(id);
        return Response.json({});
      },
    }),
  };
  return { ...w, cleared };
}

function holding(binding, method, holds) {
  const real = binding[method];
  const reached = Promise.withResolvers();
  const go = Promise.withResolvers();
  binding[method] = async (...args) => {
    if (holds(...args)) {
      reached.resolve();
      await go.promise;
    }
    return real.apply(binding, args);
  };
  return { reached: reached.promise, go: go.resolve };
}
const writing = (sql) => (list) => list.some((s) => s.sql.includes(sql));

async function abandon(w, { reached, go }, { method = 'POST', path, body, form, bearer, cookie }) {
  const ctx = makeCtx();
  const headers = {
    'cf-connecting-ip': '10.0.0.1',
    ...(body ? { 'content-type': 'application/json' } : {}),
    ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
    ...(cookie ? { cookie } : {}),
  };
  const sent = form ? new URLSearchParams(form) : body && JSON.stringify(body);
  const reply = worker.fetch(new Request(BASE + path, { method, headers, body: sent }), w.env, ctx);
  await reached;
  let over = false;
  const rest = ctx.settle().then(() => (over = true));
  assert.equal((await w.get('/api/auth/config')).status, 200);
  assert.equal(over, false, 'the runtime is told that there is more to do');
  go();
  await rest;
  return reply;
}

const LOGIN = { path: '/api/auth/login', body: { email: NEW } };
const START = { path: '/api/auth/app/start', body: { email: NEW, name: 'x' } };

for (const [route, ask, waiting] of [
  ['the form', LOGIN, 'magic_links'],
  ['an app', START, 'login_requests'],
]) {
  test(`${route}: once its inbox is claimed the email goes, whether or not anyone waits for the reply`, async () => {
    const w = world();
    await abandon(w, holding(w.env.DB, 'batch', writing('INSERT INTO inbox_mail')), ask);
    assert.deepEqual([w.to(), count(w, waiting)], [[NEW], 1]);
  });

  test(`${route}: a refusal is undone whether or not anyone waits for the reply`, async () => {
    const w = world();
    const { limit } = w.env.RL_MAIL;
    w.env.RL_MAIL.limit = async (a) => (a.key === 'mail:refused' ? limit(a) : { success: false });
    await abandon(
      w,
      holding(w.env.RL_MAIL, 'limit', ({ key }) => key !== 'mail:refused'),
      ask,
    );
    assert.deepEqual([w.to(), count(w, waiting), count(w, 'inbox_mail')], [[], 0, 0]);
  });

  test(`${route}: an email that could not go is taken back whether or not anyone waits for the reply`, async () => {
    const w = world();
    w.env.EMAIL = {
      send: async () => {
        throw new Error('no post today');
      },
    };
    await abandon(
      w,
      holding(w.env.EMAIL, 'send', () => true),
      ask,
    );
    assert.equal(count(w, waiting), 0);
    assert.deepEqual({ ...w.row('SELECT sent, failed FROM signin_mail') }, { sent: 0, failed: 1 });
  });
}

const anonId = (w) => w.row('SELECT id FROM users WHERE email IS NULL').id;
const ANSWERS = {
  code: async (w, cookie) => {
    await w.login(KNOWN);
    return { path: '/api/auth/code', body: { email: KNOWN, code: w.email.lastCode() }, cookie };
  },
  link: async (w, cookie) => {
    await w.login(KNOWN);
    return { path: '/auth/verify', form: { t: w.email.lastToken() }, cookie };
  },
};
for (const [way, answer] of Object.entries(ANSWERS))
  test(`the emailed ${way}: the trip of the account it replaces is cleared, whether or not anyone waits for the reply`, async () => {
    const w = tripWorld();
    const cookie = cookieOf(await w.post('/api/auth/anon/web', {}));
    const gone = anonId(w);
    await abandon(w, holding(w.env.DB, 'batch', writing('INSERT INTO sessions')), await answer(w, cookie));
    assert.deepEqual([w.cleared, count(w, 'users')], [[gone], 1]);
  });

const appSignIn = async (w) => {
  const { token } = await (await w.post('/api/auth/anon', {})).json();
  const headers = { authorization: `Bearer ${token}` };
  const asked = await (await w.post('/api/auth/app/start', { email: KNOWN, name: 'x' }, { headers })).json();
  return { token, asked, code: w.email.lastCode(), gone: anonId(w) };
};

test('an app’s code: the trip of the account it replaces is cleared, whether or not anyone waits for the reply', async () => {
  const w = tripWorld();
  const { asked, code, gone } = await appSignIn(w);
  await abandon(w, holding(w.env.DB, 'batch', writing('INSERT INTO sessions')), { path: '/api/auth/app/code', body: { ...asked, code } });
  assert.deepEqual([w.cleared, count(w, 'users')], [[gone], 1]);
});

test('an app that leaves before its session is made has spent nothing: its next poll signs in', async () => {
  const w = tripWorld();
  const { asked, code } = await appSignIn(w);
  const { prepare } = w.env.DB;
  const reading = Promise.withResolvers();
  w.env.DB.prepare = (sql) => {
    if (!sql.startsWith('SELECT id, email FROM users')) return prepare(sql);
    return { bind: () => ({ all: () => (reading.resolve(), new Promise(() => {})) }) };
  };
  const ctx = makeCtx();
  const headers = { 'content-type': 'application/json', 'cf-connecting-ip': '10.0.0.1' };
  const body = JSON.stringify({ ...asked, code });
  void worker.fetch(new Request(`${BASE}/api/auth/app/code`, { method: 'POST', headers, body }), w.env, ctx);
  await reading.promise;
  await ctx.settle();
  w.env.DB.prepare = prepare;
  assert.equal((await (await w.post('/api/auth/app/poll', asked)).json()).status, 'approved');
});

test('joining an app’s own account to the one signed in to: its trip is cleared, whether or not anyone waits for the reply', async () => {
  const w = tripWorld();
  const { token: anon } = await (await w.post('/api/auth/anon', {})).json();
  const asked = await (await w.post('/api/auth/app/start', { email: KNOWN, name: 'x' })).json();
  const signedIn = await (await w.post('/api/auth/app/code', { ...asked, code: w.email.lastCode() })).json();
  const gone = anonId(w);
  const merge = { path: '/api/auth/app/merge', body: { anon, keep: 'account' }, bearer: signedIn.token };
  await abandon(w, holding(w.env.DB, 'batch', writing('DELETE FROM users')), merge);
  assert.deepEqual([w.cleared, count(w, 'users')], [[gone], 1]);
});

test('deleting an account: its trip is cleared, whether or not anyone waits for the reply', async () => {
  const w = tripWorld();
  await w.login(KNOWN);
  const cookie = cookieOf(await w.post('/api/auth/code', { email: KNOWN, code: w.email.lastCode() }));
  await abandon(w, holding(w.env.DB, 'batch', writing('DELETE FROM users')), { method: 'DELETE', path: '/api/me', cookie });
  assert.deepEqual([w.cleared, count(w, 'users')], [['known'], 0]);
});

test('pairing: the email about the new device goes, whether or not anyone waits for the reply', async () => {
  const w = tripWorld();
  await w.login(KNOWN);
  const cookie = cookieOf(await w.post('/api/auth/code', { email: KNOWN, code: w.email.lastCode() }));
  const { code } = await (await w.post('/api/me/pair-code', {}, { cookie })).json();
  const emails = w.to().length;
  await abandon(w, holding(w.env.DB, 'batch', writing('DELETE FROM pair_codes WHERE code')), {
    path: '/api/pair',
    body: { code, name: 'x' },
  });
  assert.deepEqual(w.to().slice(emails), [KNOWN]);
});

test('“This wasn’t me”: the apps are held off, whether or not anyone waits for the page', async () => {
  const w = world();
  await w.post(START.path, { email: KNOWN, name: 'x' });
  const r = /approve\?r=([\w-]+)/.exec(w.email.sent.at(-1).text)[1];
  await abandon(
    w,
    holding(w.env.KV, 'put', (key) => key.startsWith('held:')),
    { path: '/auth/approve', form: { r, n: 'none' } },
  );
  w.later(2 * MIN);
  assert.equal((await w.post(START.path, { email: KNOWN, name: 'x' })).status, 403);
});

test('requests abandoned ten times over leave a person their ten emails and no fewer', async () => {
  const w = world();
  for (let i = 0; i < LIMITS.RL_AUTH; i++) {
    w.later(i * MIN);
    await abandon(w, holding(w.env.DB, 'batch', writing('INSERT INTO inbox_mail')), i % 2 ? LOGIN : START);
  }
  assert.equal(w.to().length, 10);
});
