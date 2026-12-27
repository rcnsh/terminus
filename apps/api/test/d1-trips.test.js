import test from 'node:test';
import assert from 'node:assert/strict';

import { FROZEN_NOW, installGlobals, makeCtx, makeDurableObjects, makeEnv, makeFetch } from './_stubs.mjs';
import { makeD1 } from './_d1.mjs';
import { until } from './_waits.mjs';
import { naming } from './_caller.mjs';
import worker from '../src/index.ts';
import { SESSION_COOKIE, openSession } from '../src/accounts/accounts.ts';
import { Trip } from '../src/push/tripdo.ts';
import { timingOf } from '../src/timing.ts';

const D2 = [{ name: 'D2', arrivalTime: '9', nextArrivalTime: '19', passengers: 'low', arrivalTime_veh_plate: 'PA1234A' }];
const PROFILE = {
  home: { stops: ['PGP'] },
  manual: [{ day: 4, arriveByMin: 600, endMin: 660, to: 'UTOWN', label: 'GEA1000 @ UTown', venue: '' }],
};
const TRIP = '4:600:UTOWN';

async function world() {
  installGlobals(makeFetch({ byStop: { PGP: D2, PGPR: D2, UTOWN: D2 } }));
  const env = { ...makeEnv(), DB: makeD1() };
  env.TRIPS = makeDurableObjects(Trip, () => env);
  env.DB._db.prepare("INSERT INTO users (id, email, created, last_seen) VALUES ('u', 'you@u.nus.edu', ?, ?)").run(FROZEN_NOW, FROZEN_NOW);
  env.DB._db.prepare("INSERT INTO profiles VALUES ('u', ?, 1)").run(JSON.stringify(PROFILE));
  const device = { authorization: `Bearer ${await openSession(env.DB, 'u', 'device', 'Phone', FROZEN_NOW)}` };
  const web = { cookie: `${SESSION_COOKIE}=${await openSession(env.DB, 'u', 'web', null, FROZEN_NOW)}` };
  const call = async (method, path, headers, body) => {
    const ctx = makeCtx();
    const init =
      body === undefined
        ? { method, headers: await naming(env, headers) }
        : { method, headers: await naming(env, { ...headers, 'content-type': 'application/json' }), body: JSON.stringify(body) };
    const res = await worker.fetch(new Request(`https://bus.example.test${path}`, init), env, ctx);
    const { d1Trips, statements } = timingOf(res);
    await ctx.settle();
    return { res, d1Trips, statements, json: await res.json() };
  };
  return { env, device, web, call };
}

const ROWS_ON = process.env.TRIP_ROWS === 'on';

const ROUTES = [
  { method: 'POST', path: '/api/auth/anon', as: 'nobody', body: { name: 'Phone' }, trips: 1, statements: 2 },
  { method: 'POST', path: '/api/auth/anon/web', as: 'nobody', body: {}, trips: 1, statements: 2 },
  { method: 'GET', path: '/api/me', trips: 1, statements: 1 },
  { method: 'GET', path: '/api/me', as: 'web', trips: 1, statements: 1 },
  { method: 'GET', path: '/api/me/profile', trips: 1, statements: 1 },
  { method: 'PUT', path: '/api/me/profile', body: PROFILE, trips: 2, statements: 3 },
  { method: 'GET', path: '/api/me/notice', trips: 1, statements: 1 },
  { method: 'GET', path: '/api/me/choices', trips: 2, statements: 3 },
  { method: 'GET', path: '/api/me/nearby', trips: 1, statements: 1 },
  { method: 'GET', path: '/api/me/stops?codes=PGP', trips: 1, statements: 1 },
  { method: 'GET', path: '/api/me/day', trips: 3, statements: 4, copies: 1 },
  { method: 'GET', path: '/api/me/next', trips: 3, statements: 4, copies: 1 },
  { method: 'POST', path: '/api/me/signal', body: { kind: 'left' }, trips: 3, statements: 5 },
  { method: 'POST', path: '/api/me/signal', body: { kind: 'location', lat: 1.2915, lon: 103.7805 }, trips: 3, statements: 4, copies: 1 },
  { method: 'POST', path: '/api/me/step', body: { trip: TRIP, to: null }, trips: 3, statements: 4 },
  { method: 'GET', path: '/api/campus', trips: 1, statements: 1 },
  { method: 'GET', path: '/api/stops/pairs', trips: 1, statements: 1 },
  { method: 'DELETE', path: '/api/me', as: 'web', trips: 2, statements: 6 },
];

for (const { method, path, as = 'device', body, trips, statements, copies = 0 } of ROUTES) {
  test(`${method} ${path}${body?.kind ? ` ${body.kind}` : ''} as ${as}: D1 trips waited for, and statements`, async () => {
    const { call, device, web } = await world();
    const { res, json, ...took } = await call(method, path, { nobody: {}, device, web }[as], body);
    assert.ok(res.ok, `${res.status} ${JSON.stringify(json).slice(0, 200)}`);
    assert.deepEqual(took, { d1Trips: trips, statements: statements + (ROWS_ON ? copies : 0) });
  });
}

test('GET /api/me/next again on the same isolate: the crowds are already known', async () => {
  const { call, device } = await world();
  await call('GET', '/api/me/next', device);
  const { d1Trips, statements } = await call('GET', '/api/me/next', device);
  assert.deepEqual({ d1Trips, statements }, { d1Trips: 2, statements: 3 });
});

for (const [path, body, asks] of [
  ['/api/me/signal', { kind: 'location', lat: 1.2915, lon: 103.7805 }, 1],
  ['/api/me/signal', { kind: 'away' }, 2],
  ['/api/me/step', { trip: TRIP, to: null }, 1],
]) {
  test(`POST ${path} ${body.kind ?? ''}: the trip choices are read while the Trip object answers`, async (t) => {
    const { env, device, call } = await world();
    const events = [];
    const batch = env.DB.batch;
    env.DB.batch = (list) => (events.push('choices'), batch(list));
    const get = env.TRIPS.get;
    let asked = 0;
    env.TRIPS.get = (id) => ({
      fetch: async (...args) => {
        const res = await get(id).fetch(...args);
        if (++asked === asks) await until(() => events.includes('choices'));
        events.push('trip');
        return res;
      },
    });
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { res } = await call('POST', path, device, body);
    assert.equal(res.status, 200);
    assert.deepEqual(events.slice(0, asks + 1), [...Array(asks - 1).fill('trip'), 'choices', 'trip']);
  });
}
