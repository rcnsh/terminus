import test from 'node:test';
import assert from 'node:assert/strict';

import { API_KEY, installGlobals, makeAnalytics, makeCtx, makeEnv, makeFetch, makeKV, withApiKey } from './_stubs.mjs';
import { makeD1, makeEmail } from './_d1.mjs';
import worker from '../src/index.ts';
import { ME_ROUTES } from '../src/accounts/me.ts';
import { openSession } from '../src/accounts/accounts.ts';
import { openApiSpec } from '../src/openapi.ts';
import { API_ROUTES, exposureOf, routeLabel, serverTiming } from '../src/routes.ts';
import { CALLS, RequestTiming, inBackground, timed, timingOf, withTimedBindings, withTiming } from '../src/timing.ts';

const BASE = 'https://bus.example.test';
const PHASES = new RegExp(
  `^auth;dur=\\d+, d1;dur=\\d+;desc="(\\d+)", gate;dur=\\d+(?:, (?:${CALLS.join('|')});dur=\\d+;desc="[1-9]\\d*")*, compute;dur=\\d+, total;dur=\\d+(?:, cold)?$`,
);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function slowed(db, ms) {
  const slow = (s) => ({
    bind: (...p) => slow(s.bind(...p)),
    first: async (c) => (await sleep(ms), s.first(c)),
    all: async () => (await sleep(ms), s.all()),
    run: async () => (await sleep(ms), s.run()),
  });
  return { ...db, prepare: (sql) => slow(db.prepare(sql)) };
}

async function setup() {
  installGlobals(makeFetch({ byStop: { PGP: [{ name: 'D2', arrivalTime: '4', nextArrivalTime: '14', passengers: 'low' }] } }));
  const env = await withApiKey({
    ...makeEnv(makeKV(), makeAnalytics()),
    EMAIL: makeEmail(),
    EMAIL_FROM: 'x@example.test',
    HEALTH_TOKEN: 'op',
  });
  const now = Date.now();
  env.DB._db.prepare("INSERT INTO users (id, email, created, last_seen) VALUES ('u', 'you@u.nus.edu', ?, ?)").run(now, now);
  const bearer = { authorization: `Bearer ${await openSession(env.DB, 'u', 'device', 'Phone', now)}` };
  const call = async (path, { body, ...init } = {}) => {
    const ctx = makeCtx();
    const headers = { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...init.headers };
    const res = await worker.fetch(
      new Request(BASE + path, { ...init, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }),
      env,
      ctx,
    );
    await ctx.settle();
    return res;
  };
  return { env, bearer, call };
}

test('an answer says where its time went, phase by phase', async () => {
  const { bearer, call } = await setup();
  for (const [path, init] of [
    ['/api/me/next', { headers: bearer }],
    ['/api/me/profile', { headers: bearer }],
    ['/api/arrivals?stop=PGP', { headers: { 'x-api-key': API_KEY } }],
  ]) {
    const res = await call(path, init);
    assert.equal(res.status, 200, path);
    assert.match(res.headers.get('server-timing') ?? '', PHASES, path);
  }
});

test('the number of D1 statements is pinned for an account route and the card', async () => {
  const { bearer, call } = await setup();
  const profile = await call('/api/me/profile', { headers: bearer });
  assert.equal(timingOf(profile).statements, 1, 'the session with its profile');
  assert.equal(PHASES.exec(profile.headers.get('server-timing'))[1], '1');
  const next = await call('/api/me/next', { headers: bearer });
  assert.equal(timingOf(next).statements, 1, 'the session with its profile, on an account with nothing set up');
});

test('a batch counts each of its statements, and still runs as one', async () => {
  const env = withTimedBindings({ ...makeEnv(), DB: makeD1() });
  const timing = new RequestTiming();
  const insert = (id) => env.DB.prepare('INSERT INTO users (id, email, created, last_seen) VALUES (?, NULL, 1, 1)').bind(id);
  await withTiming(timing, () => env.DB.batch([insert('a'), insert('b'), insert('c')]));
  assert.equal(timing.statements, 3);
  assert.equal((await env.DB.prepare('SELECT count(*) AS n FROM users').first()).n, 3);
  assert.equal(await env.DB.prepare('SELECT count(*) AS n FROM users').first('n'), 3);
  assert.equal(timing.statements, 3, 'outside the request, counted against no one');
});

test('requests at the same time keep their own numbers', async () => {
  const env = withTimedBindings({ ...makeEnv(), DB: slowed(makeD1(), 5) });
  const ask = (n) => {
    const timing = new RequestTiming();
    return withTiming(timing, async () => {
      for (let i = 0; i < n; i++) await env.DB.prepare('SELECT 1').first();
      return timing.took();
    });
  };
  const [one, four] = await Promise.all([ask(1), ask(4)]);
  assert.equal(one.statements, 1);
  assert.equal(four.statements, 4);
  assert.ok(four.d1Ms > one.d1Ms, `${four.d1Ms} > ${one.d1Ms}`);
});

test('calls side by side count their time once, and work nobody waits for counts none', async () => {
  const timing = new RequestTiming();
  await withTiming(timing, () => Promise.all([1, 2, 3, 4].map(() => timed('gate', () => sleep(40)))));
  const { gateMs, totalMs } = timing.took();
  assert.ok(gateMs >= 35 && gateMs <= totalMs, `${gateMs} of ${totalMs}`);

  const env = withTimedBindings({ ...makeEnv(), DB: slowed(makeD1(), 30) });
  const background = new RequestTiming();
  await withTiming(background, () => inBackground(() => env.DB.prepare('SELECT 1').first()));
  assert.deepEqual([background.statements, background.took().d1Ms], [1, 0]);
});

const SECRET_ROUTES = [
  '/api/auth/login',
  '/api/auth/code',
  '/api/auth/anon',
  '/api/auth/anon/web',
  '/api/auth/app/start',
  '/api/auth/app/poll',
  '/api/auth/app/code',
  '/api/auth/app/merge',
  '/api/auth/logout',
  '/api/pair',
  '/api/pair/check',
  '/api/admin/passkey/signin',
];

test('a route that takes an email, a code or a token says nothing of its time, whatever it answers', async () => {
  const { bearer, call } = await setup();
  for (const path of SECRET_ROUTES) {
    for (const body of [{}, { email: 'you@u.nus.edu', code: '222222' }, { email: 'nobody@u.nus.edu', code: '222222' }]) {
      const res = await call(path, { method: 'POST', body, headers: bearer });
      assert.notEqual(res.status, 404, path);
      assert.equal(res.headers.get('server-timing'), null, `${path} ${res.status}`);
    }
    for (const status of [200, 201, 400, 401, 403, 429, 500, 503]) assert.equal(exposureOf(path, status), 'none', `${path} ${status}`);
  }
});

test('signing in with a known address and an unknown one answers alike, header for header', async () => {
  const { call } = await setup();
  const names = async (email) => {
    const res = await call('/api/auth/login', { method: 'POST', body: { email } });
    return [res.status, [...res.headers.keys()], await res.text()];
  };
  assert.deepEqual(await names('you@u.nus.edu'), await names('nobody@u.nus.edu'));
});

test('a refused token or key learns nothing from the header, and a failed request only the total', async () => {
  const { bearer, call } = await setup();
  for (const path of ['/api/me', '/api/me/next', '/api/buses?svc=D2']) {
    const res = await call(path, { headers: { authorization: 'Bearer nope' } });
    assert.equal(res.status, 401);
    assert.equal(res.headers.get('server-timing'), null, path);
  }
  const bad = await call('/api/arrivals?stop=NARNIA', { headers: { 'x-api-key': API_KEY } });
  assert.equal(bad.status, 400);
  assert.match(bad.headers.get('server-timing'), /^total;dur=\d+$/);
  assert.match((await call('/api/me/devices', { headers: bearer })).headers.get('server-timing'), /^total;dur=\d+$/);
  assert.equal((await call('/api/admin/stats', { headers: { 'x-health-token': 'op' } })).headers.get('server-timing'), null);
});

test('each API request writes one row: its route, method, status class, times and statements, and nothing of who or what', async () => {
  const { env, bearer, call } = await setup();
  await call('/api/me/profile?lat=1.2966', { headers: bearer });
  await call('/api/me/devices/0b9f3c2e', { method: 'DELETE', headers: bearer });
  await call('/api/auth/login', { method: 'POST', body: { email: 'you@u.nus.edu' } });
  await call('/api/you@u.nus.edu', { method: 'BREW' });
  await call('/robots.txt');
  await call('/api/me', { method: 'OPTIONS' });
  const rows = env.AE.named('request');
  assert.deepEqual(
    rows.map((r) => [r.route, r.method, r.status]),
    [
      ['/api/me/profile', 'GET', '2xx'],
      ['/api/me/devices/{id}', 'DELETE', '4xx'],
      ['/api/auth/login', 'POST', '2xx'],
      ['other', 'other', '4xx'],
    ],
  );
  assert.equal(rows[0].statements, 1);
  for (const r of rows)
    for (const f of ['totalMs', 'authMs', 'd1Ms', 'gateMs', 'computeMs']) assert.ok(Number.isInteger(r[f]) && r[f] >= 0, f);
  assert.ok(!/0b9f3c2e|you@|1\.2966/.test(JSON.stringify(env.AE.rows('request'))));
});

test('the routes that say only a total, or nothing, are the ones they were', () => {
  const saying = (e) => [...API_ROUTES].filter(([, x]) => x === e).map(([r]) => r);
  assert.deepEqual(saying('total'), [
    '/api/errors',
    '/api/timings',
    '/api/me/push',
    '/api/me/pair-code',
    '/api/me/keys',
    '/api/me/keys/{id}',
    '/api/me/devices',
    '/api/me/devices/{id}',
    '/api/me/sessions',
  ]);
  assert.deepEqual(
    saying('none').filter((r) => !r.startsWith('/api/admin/') && !r.startsWith('/api/timelapse/')),
    SECRET_ROUTES.filter((r) => !r.startsWith('/api/admin/')).concat('/api/health'),
  );
  assert.ok(
    [...API_ROUTES].every(([r, e]) => e === 'none' || !(r.startsWith('/api/admin/') || r.startsWith('/api/timelapse/'))),
    'the operator’s say nothing',
  );
  const took = new RequestTiming();
  took.calls.kv = took.waitedCalls.kv = 3;
  assert.equal(serverTiming('total', took.took()), 'total;dur=0');
  assert.equal(serverTiming('none', took.took()), null);
});

test('every API route in the spec has decided what its header says', () => {
  const documented = Object.keys(openApiSpec(BASE).paths).filter((p) => p.startsWith('/api/'));
  assert.deepEqual([...API_ROUTES.keys()].sort(), documented.sort());
  for (const r of ME_ROUTES) assert.notEqual(routeLabel(r.path.endsWith('/') ? `${r.path}abc` : r.path), 'other', r.path);
});

test('a route label never holds an id or a query', () => {
  assert.equal(routeLabel('/api/me/devices/0b9f3c2e'), '/api/me/devices/{id}');
  assert.equal(routeLabel('/api/timelapse/days/2026-08-26'), '/api/timelapse/days/{date}');
  assert.equal(routeLabel('/api/you@u.nus.edu'), 'other');
  assert.equal(exposureOf('other', 200), 'none');
});
