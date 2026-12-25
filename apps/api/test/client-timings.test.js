import test from 'node:test';
import assert from 'node:assert/strict';

import { installGlobals, makeAnalytics, makeCtx, makeEnv, makeFetch, makeKV } from './_stubs.mjs';
import { makeD1 } from './_d1.mjs';
import worker from '../src/index.ts';
import { API_VERSION } from '../src/openapi.ts';

const BASE = 'https://bus.example.test';
const SAMPLE = { metric: 'launch_first_card', ms: 690.4, start: 'cold', connection: 'cellular' };
const BATCH = { client: 'android', version: '3.13.0-beta.1', samples: [SAMPLE] };

function setup() {
  installGlobals(makeFetch());
  const env = { ...makeEnv(makeKV(), makeAnalytics()), DB: makeD1(), HEALTH_TOKEN: 'op' };
  const call = async (path, { method = 'GET', body, headers = {} } = {}) => {
    const ctx = makeCtx();
    const type = body === undefined ? {} : { 'content-type': 'application/json' };
    const res = await worker.fetch(
      new Request(BASE + path, {
        method,
        headers: { ...type, ...headers },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
      env,
      ctx,
    );
    await ctx.settle();
    return res;
  };
  const flip = (on) => call('/api/admin/collect', { method: 'POST', body: { name: 'timing', on }, headers: { 'x-health-token': 'op' } });
  const post = (body, headers) => call('/api/timings', { method: 'POST', body, headers });
  return { env, call, flip, post };
}

test('timings are kept only while the operator has them on, with nobody on them', async () => {
  const { env, flip, post } = setup();
  const off = await post(BATCH);
  assert.deepEqual([off.status, off.headers.get('x-terminus-timings')], [204, 'off']);
  assert.equal(env.AE.rows('clienttiming').length, 0);

  await flip(true);
  const extra = { ...SAMPLE, protocol: 'http3', stop: 'COM3', note: 'secret-note' };
  const on = await post(
    { ...BATCH, device: 'secret-device', samples: [extra, { metric: 'tab_switch', ms: 0, start: 'warm' }] },
    {
      authorization: 'Bearer secret-token',
      'cf-connecting-ip': '203.0.113.9',
    },
  );
  assert.deepEqual([on.status, on.headers.get('x-terminus-timings')], [204, 'on']);
  assert.deepEqual(env.AE.named('clienttiming'), [
    {
      kind: 'clienttiming',
      metric: 'launch_first_card',
      client: 'android',
      version: '3.13.0-beta.1',
      start: 'cold',
      connection: 'cellular',
      protocol: 'http3',
      ms: 690,
    },
    {
      kind: 'clienttiming',
      metric: 'tab_switch',
      client: 'android',
      version: '3.13.0-beta.1',
      start: 'warm',
      connection: 'unknown',
      protocol: 'unknown',
      ms: 0,
    },
  ]);
  assert.ok(!/secret|COM3|203\.0/.test(JSON.stringify(env.AE.events)));

  await post({ ...BATCH, client: 'web', version: 'anything' });
  assert.equal(env.AE.named('clienttiming')[2].version, API_VERSION, 'the website’s version is the Worker’s');

  await flip(false);
  assert.equal((await post(BATCH)).headers.get('x-terminus-timings'), 'off');
  assert.equal(env.AE.rows('clienttiming').length, 3);
});

test('one sample outside the limits refuses the batch, and none of it is written', async () => {
  const { env, flip, post } = setup();
  await flip(true);
  const withSample = (s) => ({ ...BATCH, samples: [SAMPLE, { ...SAMPLE, ...s }] });
  for (const bad of [
    withSample({ metric: 'time_at_COM3' }),
    withSample({ ms: -1 }),
    withSample({ ms: 120_001 }),
    withSample({ ms: null }),
    withSample({ ms: '690' }),
    withSample({ start: 'tepid' }),
    withSample({ start: undefined }),
    withSample({ connection: 'NUS_STU' }),
    withSample({ protocol: 'HTTP/3' }),
    { ...BATCH, samples: Array(21).fill(SAMPLE) },
    { ...BATCH, samples: [] },
    { ...BATCH, samples: [null] },
    { ...BATCH, samples: undefined },
    { ...BATCH, client: 'pager' },
    { ...BATCH, version: 'jacobs-phone' },
    { ...BATCH, version: undefined },
  ])
    assert.equal((await post(bad)).status, 400, JSON.stringify(bad).slice(0, 120));
  assert.equal(env.AE.rows('clienttiming').length, 0);
  assert.equal((await post({ ...BATCH, samples: Array(20).fill({ ...SAMPLE, ms: 120_000 }) })).status, 204);
  assert.equal(env.AE.rows('clienttiming').length, 20);
});

test('the timings have a rate limit of their own, so they use up no other route’s', async () => {
  const { env, flip, post } = setup();
  await flip(true);
  const keys = [];
  env.RL_PUBLIC = { limit: async ({ key }) => (keys.push(key), { success: false }) };
  const res = await post(BATCH);
  assert.deepEqual([res.status, res.headers.get('retry-after')], [429, '60']);
  assert.deepEqual(keys, ['timings:unknown']);
});

test('the account routes tell an app whether to send, once the Worker knows, and never wait to find out', async () => {
  const { env, call, flip } = setup();
  const said = async (path = '/api/me') => (await call(path)).headers.get('x-terminus-timings');
  let answer;
  const get = env.KV.get;
  env.KV.get = (k, type) => (k === 'config:collect:timing' ? new Promise((r) => (answer = r)) : get(k, type));
  const ctx = makeCtx();
  const first = await worker.fetch(new Request(`${BASE}/api/me`), env, ctx);
  assert.equal(first.headers.get('x-terminus-timings'), null, 'answered with the switch still being read');
  answer(null);
  await ctx.settle();
  env.KV.get = get;
  assert.equal(await said(), 'off');
  await flip(true);
  await said();
  assert.equal(await said('/api/me/next'), 'on');
  assert.equal(await said('/api/status.json'), null);
});

test('while timings are on, an account answer says which HTTP carried the request', async () => {
  const { env, flip } = setup();
  const said = async (httpProtocol, path = '/api/me') => {
    const ctx = makeCtx();
    const req = Object.assign(new Request(BASE + path), { cf: httpProtocol && { httpProtocol } });
    const res = await worker.fetch(req, env, ctx);
    await ctx.settle();
    return res.headers.get('x-terminus-protocol');
  };
  await said('HTTP/3');
  assert.equal(await said('HTTP/3'), null, 'timings are off');
  await flip(true);
  await said('HTTP/3');
  assert.equal(await said('HTTP/3'), 'http3');
  assert.equal(await said('HTTP/2', '/api/me/next'), 'http2');
  assert.equal(await said('HTTP/1.1'), 'http1');
  assert.equal(await said('HTTP/9'), null);
  assert.equal(await said(undefined), null);
  assert.equal(await said('HTTP/3', '/api/status.json'), null);
});
