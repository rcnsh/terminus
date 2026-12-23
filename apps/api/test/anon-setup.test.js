import test from 'node:test';
import assert from 'node:assert/strict';

import { installGlobals, makeCtx, makeEnv, makeFetch } from './_stubs.mjs';
import { makeD1 } from './_d1.mjs';
import worker from '../src/index.ts';

const PROFILE = { home: { stops: ['PGP'] }, seen: ['onboarding'] };

function world() {
  installGlobals(makeFetch());
  const env = { ...makeEnv(), DB: makeD1() };
  return async (method, path, headers = {}, body = undefined) => {
    const ctx = makeCtx();
    const init = { method, headers: { ...headers, ...(body ? { 'content-type': 'application/json' } : {}) } };
    if (body) init.body = JSON.stringify(body);
    const res = await worker.fetch(new Request(`https://bus.example.test${path}`, init), env, ctx);
    await ctx.settle();
    return res;
  };
}

const ROUTES = [
  {
    path: '/api/auth/anon',
    kind: 'device',
    before: ({ token }) => ({ token }),
    sessionOf: (res, { token }) => ({ authorization: `Bearer ${token}` }),
  },
  {
    path: '/api/auth/anon/web',
    kind: 'web',
    before: () => ({ ok: true }),
    sessionOf: (res) => ({ cookie: res.headers.get('set-cookie').split(';')[0] }),
  },
];

for (const { path, kind, before, sessionOf } of ROUTES) {
  for (const language of ['en', 'zh-SG']) {
    test(`POST ${path} in ${language} carries what GET /api/me and GET /api/me/profile then say`, async () => {
      const call = world();
      const spoken = { 'accept-language': language };
      const res = await call('POST', path, spoken, { name: 'Phone' });
      assert.equal(res.status, 201);
      const reply = await res.json();
      const session = { ...spoken, ...sessionOf(res, reply) };
      const me = await call('GET', '/api/me', session);
      const profile = await call('GET', '/api/me/profile', session);
      assert.deepEqual(reply.me, await me.json());
      assert.deepEqual(reply.profile, await profile.json());
      assert.equal(reply.profileVersion, profile.headers.get('etag'));
      assert.deepEqual([reply.me.kind, reply.me.anonymous, reply.me.onboarding], [kind, true, 'full']);
    });
  }

  test(`POST ${path}: profileVersion saves once as If-Match, and a second use is refused`, async () => {
    const call = world();
    const res = await call('POST', path, {}, { name: 'Phone' });
    const reply = await res.json();
    const save = () => call('PUT', '/api/me/profile', { ...sessionOf(res, reply), 'if-match': reply.profileVersion }, PROFILE);
    const first = await save();
    assert.equal(first.status, 200);
    assert.deepEqual((await first.json()).home, PROFILE.home);
    assert.notEqual(first.headers.get('etag'), reply.profileVersion);
    assert.equal((await save()).status, 412);
  });

  test(`POST ${path} is never kept, and without the setup fields it is the reply older apps know`, async () => {
    const res = await world()('POST', path, {}, { name: 'Phone' });
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const text = await res.text();
    const { me, profile, profileVersion } = JSON.parse(text);
    const known = JSON.stringify(before(JSON.parse(text)));
    assert.equal(text, `${known.slice(0, -1)},${JSON.stringify({ me, profile, profileVersion }).slice(1)}`);
  });
}

test('two new accounts never share a profile in memory', async () => {
  const call = world();
  const one = await (await call('POST', '/api/auth/anon', {}, { name: 'One' })).json();
  await call('PUT', '/api/me/profile', { authorization: `Bearer ${one.token}` }, PROFILE);
  const two = await (await call('POST', '/api/auth/anon', {}, { name: 'Two' })).json();
  assert.deepEqual([two.profile.home, two.profile.seen, two.profileVersion], [null, [], '"0"']);
});
