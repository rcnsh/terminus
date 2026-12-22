import test from 'node:test';
import assert from 'node:assert/strict';

import { installGlobals, makeCtx, makeDurableObjects, makeEnv, makeFetch } from './_stubs.mjs';
import { makeD1 } from './_d1.mjs';
import worker from '../src/index.ts';
import { FeedGate } from '../src/feeds/feedgate.ts';
import { Trip } from '../src/push/tripdo.ts';

function world({ trace = async () => new Response('fl=1\nip=203.0.113.9\ncolo=SIN\nloc=SG\n'), limited = false } = {}) {
  const feed = makeFetch();
  const asked = [];
  installGlobals(async (input, init) => {
    const url = String(input);
    asked.push(url);
    return url.endsWith('/cdn-cgi/trace') ? trace() : feed(input, init);
  });
  const hints = [];
  const objects = (Class, env) => {
    const ns = makeDurableObjects(Class, env);
    const get = ns.get;
    ns.get = (id, options) => (hints.push([id, options?.locationHint]), get(id));
    return ns;
  };
  const env = {
    ...makeEnv(),
    DB: makeD1(),
    HEALTH_TOKEN: 'op',
    RL_PUBLIC: { limit: async () => ({ success: !limited }) },
  };
  env.FEED_GATE = objects(FeedGate);
  env.TRIPS = objects(Trip, () => env);
  const call = async (query, { token = 'op', method = 'GET', colo = 'SIN' } = {}) => {
    const req = new Request(`https://bus.example.test/api/admin/where${query}`, {
      method,
      headers: token ? { 'x-health-token': token } : {},
    });
    Object.defineProperty(req, 'cf', { value: { colo } });
    const ctx = makeCtx();
    const res = await worker.fetch(req, env, ctx);
    await ctx.settle();
    return res;
  };
  return { env, call, asked, hints };
}

test('the placement probe is not there for anyone but the operator, and wakes nothing for them', async () => {
  const { env, call, asked } = world();
  for (const token of [null, 'nope']) assert.equal((await call('?hint=apac', { token })).status, 404);
  assert.deepEqual([asked.length, env.FEED_GATE.instances.size, env.TRIPS.instances.size], [0, 0, 0]);
});

test('the placement probe takes the two hints and no other, and is rate limited', async () => {
  const { env, call, asked } = world();
  for (const query of ['', '?hint=', '?hint=weur', '?hint=apac-ne', '?hint=APAC', '?hint=apac%20'])
    assert.equal((await call(query)).status, 400, query);
  assert.equal((await call('?hint=apac', { method: 'POST' })).status, 405);
  assert.deepEqual([asked.length, env.FEED_GATE.instances.size, env.TRIPS.instances.size], [0, 0, 0]);
  assert.equal((await world({ limited: true }).call('?hint=apac')).status, 429);
});

test('the placement probe says where each object is and how far, on objects of its own that keep nothing', async () => {
  const { env, call, asked, hints } = world();
  for (const hint of ['apac', 'apac-se']) {
    const res = await call(`?hint=${hint}`, { colo: 'KUL' });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('server-timing'), null);
    const body = await res.json();
    assert.deepEqual([body.hint, body.worker], [hint, { colo: 'SIN', ingress: 'KUL', placement: 'remote' }]);
    for (const o of [body.objects.feedGate, body.objects.trip]) {
      assert.equal(o.colo, 'SIN');
      assert.equal(o.pingsMs.length, 10);
      assert.ok(o.firstMs >= 0 && o.meanMs >= 0);
    }
  }
  assert.deepEqual(hints, [
    ['placement probe apac', 'apac'],
    ['placement probe apac', 'apac'],
    ['placement probe apac-se', 'apac-se'],
    ['placement probe apac-se', 'apac-se'],
  ]);
  for (const ns of [env.FEED_GATE, env.TRIPS]) {
    assert.deepEqual([...ns.instances.keys()], ['placement probe apac', 'placement probe apac-se']);
    for (const o of ns.instances.values()) assert.equal(o.storage._map.size, 0);
    assert.equal(ns.alarms.size, 0);
  }
  assert.deepEqual([...new Set(asked)], ['https://www.cloudflare.com/cdn-cgi/trace']);
  assert.equal(asked.length, 6, 'the Worker and its two objects, once a run');
});

test('an object that holds real state answers the probe without reading it', async () => {
  for (const Class of [FeedGate, Trip]) {
    const untouchable = new Proxy({}, { get: (_, name) => assert.fail(`storage.${String(name)} used`) });
    const state = { storage: untouchable, blockConcurrencyWhile: () => assert.fail('held up the object') };
    const o = new Class(state, {});
    world();
    assert.equal((await o.fetch(new Request('https://probe.internal/probe/ping'))).status, 204);
    assert.deepEqual(await (await o.fetch(new Request('https://probe.internal/probe/where'))).json(), { colo: 'SIN' });
  }
});

test('with no trace to read or no object to ask, the probe says null rather than fail', async () => {
  const down = world({ trace: async () => Promise.reject(new TypeError('fetch failed')) });
  const body = await (await down.call('?hint=apac')).json();
  assert.deepEqual([body.worker.colo, body.worker.placement, body.objects.trip.colo], [null, null, null]);
  const bare = world();
  delete bare.env.FEED_GATE;
  bare.env.TRIPS.get = () => ({ fetch: async () => Promise.reject(new Error('object down')) });
  const error = console.error;
  console.error = () => {};
  try {
    assert.deepEqual((await (await bare.call('?hint=apac')).json()).objects, { feedGate: null, trip: null });
  } finally {
    console.error = error;
  }
});
