import test from 'node:test';
import assert from 'node:assert/strict';

import { asRider, installGlobals, keyed, makeCtx, makeDurableObjects, makeEnv, makeFetch, withApiKey, withRider } from './_stubs.mjs';
import { FeedGate } from '../src/feeds/feedgate.ts';
import worker from '../src/index.ts';

const BASE = 'https://bus.example.test';
const CLOSES = Date.parse('2026-10-07T23:00:00+08:00');
const after = (s) => CLOSES + s * 1_000;
const FASTER = 100;

function quickly(t) {
  const [wait, limit] = [globalThis.setTimeout, AbortSignal.timeout];
  t.mock.method(globalThis, 'setTimeout', (fn, ms, ...args) => wait(fn, ms >= 1_000 ? ms / FASTER : ms, ...args));
  t.mock.method(AbortSignal, 'timeout', (ms) => limit.call(AbortSignal, ms / FASTER));
}

function dataCentre(env) {
  installGlobals(makeFetch(), after(-60));
  const mine = globalThis.caches;
  return async (s, path, feed = makeFetch(), init = keyed(), signed = withApiKey) => {
    Date.now = () => after(s);
    globalThis.caches = mine;
    globalThis.fetch = feed;
    const ctx = makeCtx();
    const res = await worker.fetch(new Request(BASE + path, init), await signed(env), ctx);
    const body = await res.json();
    feed.answer?.();
    await ctx.settle();
    return { body, calls: feed.counts };
  };
}

const makeWorld = () => {
  const env = { ...makeEnv(), LTA_ACCOUNT_KEY: 'test', FEED_GATE: makeDurableObjects(FeedGate) };
  return { here: dataCentre(env), there: dataCentre(env) };
};

const said = ({ board, starts }, svc) => [
  board.find((r) => r.svc === svc && !r.running)?.quality,
  starts?.words[0].title.replace(/^\d+ /, ''),
];
const FINISHED = ['ended', 'services finished for today'];
const IN_DOUBT = ['unknown', 'services start later'];
const NOTE = 'No live data for some services';

const refusing = (endpoint, status) => () => {
  const up = makeFetch();
  const feed = (input, init) =>
    String(input.url ?? input).endsWith(`/${endpoint}`) ? Promise.resolve(Response.json({ code: '?' }, { status })) : up(input, init);
  feed.counts = up.counts;
  return feed;
};
const slow = () => {
  const up = makeFetch();
  const answer = Promise.withResolvers();
  const feed = (input, init) => answer.promise.then(() => up(input, init));
  return Object.assign(feed, { counts: up.counts, answer: answer.resolve });
};
const hanging = () => makeFetch({ hang: true });
const down = () => makeFetch({ fail: true });
const ltaDown = () => makeFetch({ publicStatus: 503 });

const UTOWN = ['/api/arrivals?stop=UTOWN&stopped=1', 'D1'];
const KV = ['/api/arrivals?stop=16009&public=1&stopped=1', '151'];
const PGP = '/api/arrivals?stop=PGP';

const unaskedUntil = (end) => (s) => (s < end ? makeFetch() : down());

const FAILURES = [
  ['NUS hangs', UTOWN, hanging],
  ['NUS answers 404', UTOWN, refusing('shuttle-service', 404)],
  ['NUS answers 503', UTOWN, refusing('shuttle-service', 503)],
  ['NUS answers 429', UTOWN, refusing('shuttle-service', 429)],
  ['NUS is out of reach', UTOWN, down],
  ['LTA answers 503', KV, ltaDown],
  ['another stop has paused the feed', UTOWN, unaskedUntil(62), ({ here }) => here(2, PGP, down())],
  ['live buses have paused the feed', UTOWN, unaskedUntil(62), ({ here }) => here(2, '/api/buses?svc=D1', refusing('active-bus', 429)())],
  ['the call failed in another data centre', UTOWN, unaskedUntil(29), ({ there }) => there(14, UTOWN[0], down())],
  ['a retry hangs after a failure', UTOWN, (s) => (s < 30 ? refusing('shuttle-service', 404)() : hanging())],
];

for (const [what, [path, svc], feedAt, first] of FAILURES) {
  test(`${what} across closing time: finished only on what was read after closing`, async (t) => {
    quickly(t);
    const world = makeWorld();
    await world.here(-5, path);
    await first?.(world);
    for (const s of [0, 3, 9, 15, 18, 37, 41, 58, 90, 200]) {
      const { body } = await world.here(s, path, feedAt(s));
      assert.deepEqual(said(body, svc), IN_DOUBT, `${s} s after closing`);
      if (s < 10) assert.equal(body.starts.note, undefined, 'the reply is still fresh');
    }
    assert.deepEqual(said((await world.here(280, path)).body, svc), FINISHED, 'the feed is back');
    for (const s of [284, 296, 299, 318, 400]) {
      const { body } = await world.here(s, path, feedAt(s - 280));
      assert.deepEqual([...said(body, svc), body.starts.note], [...FINISHED, undefined], `${s} s after closing, read since`);
    }
  });
}

test('a slow feed across closing time: start later without a note, and finished once it answers', async (t) => {
  quickly(t);
  const { here } = makeWorld();
  await here(-5, UTOWN[0]);
  const { body } = await here(16, UTOWN[0], slow());
  assert.deepEqual([...said(body, 'D1'), body.starts.note], [...IN_DOUBT, undefined]);
  assert.deepEqual(said((await here(18, UTOWN[0])).body, 'D1'), FINISHED);
});

test('a healthy feed: start later without a note until the first read after closing, and never again', async () => {
  const { here } = makeWorld();
  await here(-5, UTOWN[0]);
  for (const s of [0, 9]) {
    const { body, calls } = await here(s, UTOWN[0]);
    assert.deepEqual([...said(body, 'D1'), body.starts.note, calls.shuttle], [...IN_DOUBT, undefined, 0]);
  }
  for (const s of [10, 24, 25, 60]) assert.deepEqual(said((await here(s, UTOWN[0])).body, 'D1'), FINISHED);
});

test('read in the second the service closed, it has finished', async () => {
  const { here } = makeWorld();
  assert.deepEqual(said((await here(0, UTOWN[0])).body, 'D1'), FINISHED);
});

test('when the feed fails for one stop of a list, no stop calls a service finished on an older read', async () => {
  const { here } = makeWorld();
  const pinned = (s, codes, feed) => here(s, `/api/me/stops?codes=${codes}&stopped=1`, feed, asRider(), (env) => withRider(env));
  await pinned(-20, 'PGP');
  await pinned(-5, 'UTOWN');
  const { body, calls } = await pinned(2, 'PGP,UTOWN', down());
  assert.equal(calls.shuttle, 1, 'only PGP was due');
  const of = (code) => body.stops.find((s) => s.stop.code === code);
  assert.deepEqual([...said(of('PGP'), 'D2'), of('PGP').starts.note], [...IN_DOUBT, NOTE]);
  assert.deepEqual([...said(of('UTOWN'), 'D1'), of('UTOWN').starts.note], [...IN_DOUBT, undefined]);
});
