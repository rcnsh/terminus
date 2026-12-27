import test from 'node:test';
import assert from 'node:assert/strict';

import { installGlobals, makeCtx, makeEnv, makeFetch } from './_stubs.mjs';
import { makeD1, makeEmail } from './_d1.mjs';
import { naming } from './_caller.mjs';
import worker from '../src/index.ts';

const ME = 'friend@u.nus.edu';
const SETUP = { home: { stops: ['PGP'] }, clock: '24', seen: ['onboarding'] };

function world() {
  installGlobals(makeFetch());
  const email = makeEmail();
  const env = { ...makeEnv(), DB: makeD1(), EMAIL: email, EMAIL_FROM: 'terminus@example.test' };
  const call = async (method, path, { body, cookie, language = 'en' } = {}) => {
    const ctx = makeCtx();
    const headers = await naming(env, { 'content-type': 'application/json', 'accept-language': language, ...(cookie ? { cookie } : {}) });
    const init = { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) };
    const res = await worker.fetch(new Request(`https://bus.example.test${path}`, init), env, ctx);
    await ctx.settle();
    return res;
  };
  const signIn = async (address = ME, language = 'en') => {
    installGlobals(makeFetch(), Date.now() + 61_000);
    await call('POST', '/api/auth/login', { body: { email: address } });
    const res = await call('POST', '/api/auth/code', { body: { email: address, code: email.lastCode() }, language });
    return { res, reply: await res.json(), cookie: res.headers.get('set-cookie')?.split(';')[0] };
  };
  return { env, call, signIn };
}

for (const language of ['en', 'zh-SG'])
  for (const saved of [false, true])
    test(`the code’s reply says what GET /api/me and GET /api/me/profile then say (${language}, ${saved ? 'set up' : 'new'})`, async () => {
      const { call, signIn } = world();
      if (saved) assert.equal((await call('PUT', '/api/me/profile', { body: SETUP, cookie: (await signIn()).cookie })).status, 200);
      const { res, reply, cookie } = await signIn(ME, language);
      assert.equal(res.headers.get('cache-control'), 'no-store');
      const me = await call('GET', '/api/me', { cookie, language });
      const profile = await call('GET', '/api/me/profile', { cookie, language });
      assert.deepEqual(reply.me, await me.json());
      assert.deepEqual(reply.profile, await profile.json());
      assert.equal(reply.profileVersion, profile.headers.get('etag'));
      assert.equal(reply.me.onboarding, saved ? null : 'full');
      assert.equal(reply.me.email, ME);
    });

test('each person’s code answers with their own setup, and a wrong one with nobody’s', async () => {
  const { call, signIn } = world();
  await call('PUT', '/api/me/profile', { body: SETUP, cookie: (await signIn()).cookie });
  const other = await signIn('other@u.nus.edu');
  assert.deepEqual([other.reply.me.email, other.reply.profile.home], ['other@u.nus.edu', null]);
  const wrong = await call('POST', '/api/auth/code', { body: { email: ME, code: '222222' } });
  assert.deepEqual(Object.keys(await wrong.json()), ['error']);
});

for (const broken of ['{"places":5}', '{'])
  test(`a setup that cannot be read (${broken}) does not lose the sign-in: the code is spent, so the cookie still comes`, async () => {
    const { env, call, signIn } = world();
    await call('PUT', '/api/me/profile', { body: SETUP, cookie: (await signIn()).cookie });
    env.DB._db.prepare('UPDATE profiles SET json = ?').run(broken);
    const err = console.error;
    console.error = () => {};
    try {
      const { res, reply, cookie } = await signIn();
      assert.equal(res.status, 200);
      assert.deepEqual(reply, { ok: true });
      assert.match(cookie, /^__Host-tm_s=/);
    } finally {
      console.error = err;
    }
  });
