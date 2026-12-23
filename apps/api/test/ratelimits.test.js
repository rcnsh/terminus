import test from 'node:test';
import assert from 'node:assert/strict';

import { installGlobals, makeCtx, makeEnv, makeFetch } from './_stubs.mjs';
import { makeD1, makeEmail } from './_d1.mjs';
import worker from '../src/index.ts';

const BASE = 'https://bus.example.test';

function refusing() {
  const keys = [];
  return { keys, limit: async ({ key }) => (keys.push(key), { success: false }) };
}

function setup(bindings) {
  installGlobals(makeFetch());
  const env = { ...makeEnv(), DB: makeD1(), EMAIL: makeEmail(), EMAIL_FROM: 'x@example.test', ...bindings };
  const call = async (path, { method = 'GET', body } = {}) => {
    const headers = body === undefined ? {} : { 'content-type': 'application/json' };
    const ctx = makeCtx();
    const res = await worker.fetch(
      new Request(BASE + path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }),
      env,
      ctx,
    );
    await ctx.settle();
    return res;
  };
  return { env, call };
}

async function assert429(res, retryAfter) {
  assert.equal(res.status, 429);
  assert.equal(res.headers.get('retry-after'), retryAfter);
  assert.ok((await res.json()).error);
}

test('RL_PUBLIC caps /health, /status.json, /admin/*, downloads and timelapse days per IP', async () => {
  for (const path of [
    '/api/health',
    '/api/status.json',
    '/api/admin/stats',
    '/api/admin/passkey/challenge',
    '/download/terminus.apk',
    '/api/timelapse/days',
  ]) {
    const rl = refusing();
    const { call } = setup({ RL_PUBLIC: rl });
    await assert429(await call(path), '60');
    assert.deepEqual(rl.keys, ['pub:unknown'], path);
  }
});

test('RL_AUTH caps guessed tokens on /auth/logout too: each costs a D1 read, as on /me', async () => {
  const rl = refusing();
  const { env } = setup({ RL_AUTH: rl });
  const res = await worker.fetch(
    new Request(`${BASE}/api/auth/logout`, { method: 'POST', headers: { authorization: 'Bearer nope' } }),
    env,
    makeCtx(),
  );
  await assert429(res, '60');
  assert.deepEqual(rl.keys, ['badtoken:unknown']);
  const bare = await worker.fetch(new Request(`${BASE}/api/auth/logout`, { method: 'POST' }), env, makeCtx());
  assert.equal(bare.status, 200);
});

test('RL_PUBLIC caps the sign-in link page and /auth/config', async () => {
  for (const [path, method] of [
    ['/auth/verify?t=abc', 'GET'],
    ['/api/auth/config', 'GET'],
  ]) {
    const { call } = setup({ RL_PUBLIC: refusing() });
    await assert429(await call(path, { method }), '60');
  }
});

test('the global RL_ANON ceiling refuses a new anonymous web account', async () => {
  const { env, call } = setup({ RL_ANON: refusing() });
  const res = await call('/api/auth/anon/web', { method: 'POST', body: {} });
  assert.equal(res.headers.get('set-cookie'), null, 'no session');
  await assert429(res, '60');
  assert.equal(env.DB._db.prepare('SELECT COUNT(*) AS n FROM users').get().n, 0, 'no account made');
});

test('a new account is capped per IP on a limiter of its own, apart from the one that holds guessing', async () => {
  for (const path of ['/api/auth/anon', '/api/auth/anon/web']) {
    const own = refusing();
    const held = setup({ RL_ANON_IP: own });
    await assert429(await held.call(path, { method: 'POST', body: {} }), '60');
    assert.deepEqual(own.keys, ['anon:unknown'], path);
    assert.equal(held.env.DB._db.prepare('SELECT COUNT(*) AS n FROM users').get().n, 0, path);
    const guessing = refusing();
    const free = setup({ RL_AUTH: guessing });
    assert.equal((await free.call(path, { method: 'POST', body: {} })).status, 201, path);
    assert.deepEqual(guessing.keys, [], path);
  }
});

test('a sign-in email Cloudflare refuses is logged with its reason and without the address', async () => {
  const refused = Object.assign(new Error('could not send to new@u.nus.edu'), { code: 'E_DAILY_LIMIT_EXCEEDED' });
  const EMAIL = {
    send: async () => {
      throw refused;
    },
  };
  for (const [path, body] of [
    ['/api/auth/login', { email: 'new@u.nus.edu' }],
    ['/api/auth/app/start', { email: 'new@u.nus.edu', name: 'Pixel 9' }],
  ]) {
    const { call } = setup({ EMAIL });
    const lines = [];
    const err = console.error;
    console.error = (...a) => lines.push(a.map(String).join(' '));
    try {
      assert.equal((await call(path, { method: 'POST', body })).status, 502, path);
    } finally {
      console.error = err;
    }
    assert.deepEqual(lines, ['sign-in email failed Error E_DAILY_LIMIT_EXCEEDED'], path);
  }
});

test('the app polling for its sign-in is capped per IP', async () => {
  const rl = refusing();
  const { call } = setup({ RL_PUBLIC: rl });
  await assert429(await call('/api/auth/app/poll', { method: 'POST', body: { request: 'r', poll: 'p' } }), '10');
  assert.deepEqual(rl.keys, ['poll:unknown']);
});
