import test from 'node:test';
import assert from 'node:assert/strict';

import { installGlobals, makeAnalytics, makeCtx, makeDurableObjects, makeEnv, makeFetch, makeKV } from './_stubs.mjs';
import { Trip } from '../src/push/tripdo.ts';
import { makeD1, makeEmail } from './_d1.mjs';
import { cookieFor, send } from './_caller.mjs';
import { answerFor } from '../src/answer/answer.ts';
import { answerWake, loadWake } from '../src/answer/rider.ts';
import { GRAPH } from '../src/answer/graph.ts';

const THU = 4;
const FEED = {};
for (const code of ['PGP', 'PGPR', 'COM3', 'UTOWN', 'KR-MRT', 'CLB']) {
  FEED[code] = [{ name: 'D2', arrivalTime: '4', nextArrivalTime: '14', passengers: 'low', arrivalTime_veh_plate: 'PA1234A' }];
}
const cls = (arriveByMin, to, label) => ({ day: THU, arriveByMin, endMin: arriveByMin + 60, to, label, venue: '' });
const PROFILE = { home: { stops: ['PGP'] }, manual: [cls(600, 'UTOWN', 'GEA1000 @ UTown'), cls(720, 'COM3', 'CS2030 @ COM1')] };

async function setup() {
  const fetchImpl = makeFetch({ byStop: FEED });
  installGlobals(fetchImpl);
  const ae = makeAnalytics();
  const env = { ...makeEnv(makeKV(), ae), DB: makeD1(), EMAIL: makeEmail(), EMAIL_FROM: 'x@example.test', TRIPS: makeDurableObjects(Trip) };
  const call = (path, options) => send(env, path, options);
  const cookie = await cookieFor(env);
  assert.equal((await call('/api/me/profile', { method: 'PUT', cookie, body: PROFILE })).status, 200);
  ae.events.length = 0;
  return { env, ae, call, cookie };
}

const kinds = (ae) => [...new Set(ae.events.map((e) => e.blobs[0]))].sort();

test('/api/me/day plans every class without logging each as an answer', async () => {
  const { ae, call, cookie } = await setup();
  const day = await (await call('/api/me/day', { cookie })).json();
  assert.ok(
    day.items.some((i) => i.leave?.at),
    'the leave-bys were worked out',
  );
  assert.equal(ae.rows('answer').length, 0);
});

test('/api/me/next, which someone asked for, is still logged', async () => {
  const { ae, call, cookie } = await setup();
  assert.equal((await call('/api/me/next', { cookie })).status, 200);
  assert.ok(ae.rows('answer').length >= 1);
});

test('an answer is counted by its quality alone, wherever it was asked from', async () => {
  const { ae, call, cookie } = await setup();
  const { quality } = await (await call('/api/me/next?to=UTOWN&lat=1.2918&lon=103.7804', { cookie })).json();
  assert.deepEqual(ae.rows('answer'), [{ blobs: ['answer', '', '', '', quality], doubles: [], indexes: ['answer'] }]);
  assert.deepEqual(kinds(ae), ['answer', 'next', 'request']);
});

test('a signal and a step leave no row of what was pressed', async () => {
  const { ae, call, cookie } = await setup();
  const { card } = await (await call('/api/me/next', { cookie })).json();
  for (const [path, body] of [
    ['/api/me/step', { trip: card.step.trip, to: card.step.later, dir: 'later' }],
    ['/api/me/signal', { kind: 'skipped' }],
    ['/api/me/signal', { kind: 'away' }],
  ]) {
    ae.events.length = 0;
    assert.equal((await call(path, { method: 'POST', cookie, body })).status, 200, path);
    const seen = kinds(ae);
    assert.ok(
      seen.every((k) => k === 'answer' || k === 'request'),
      `${path}: ${seen}`,
    );
  }
});

test('a signal logs one answer, the one it answers with, not the one it plans from first', async () => {
  const { ae, call, cookie } = await setup();
  assert.equal((await call('/api/me/signal', { method: 'POST', cookie, body: { kind: 'skipped' } })).status, 200);
  const bySignal = ae.rows('answer').length;
  assert.ok(bySignal >= 1);
  ae.events.length = 0;
  assert.equal((await call('/api/me/next', { cookie })).status, 200);
  assert.equal(bySignal, ae.rows('answer').length);
});

test("the Trip object's card is worked out without logging", async () => {
  const { env, ae } = await setup();
  const { id: userId } = await env.DB.prepare('SELECT id FROM users').first();
  const seen = [];
  const deps = {
    graph: GRAPH,
    answerFor: (e, ctx, input, label, nowMs) => {
      seen.push(input.log);
      return answerFor(e, ctx, input, label, nowMs);
    },
    collectArrivals: async () => new Map(),
  };
  const ctx = makeCtx();
  const card = await answerWake(env, ctx, deps, await loadWake(env, userId), null, Date.now(), { savePlan: async () => {} });
  await ctx.settle();
  assert.ok(card, 'a card for a day with classes');
  assert.ok(seen.length > 0);
  assert.ok(
    seen.every((l) => l === false),
    'every answer it asked for was unlogged',
  );
  assert.equal(ae.rows('answer').length, 0);
});
