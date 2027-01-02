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

const LINE = '/api/line?svc=D1';
const BUSES = 'active-bus';
const MORNING = '2026-10-07T23:15:00.000Z';
const ofLine = ({ running, stopped, resumesAt, quality }) => [running, stopped, resumesAt, quality];
const LINE_ENDED = [false, 'ended', MORNING, 'ended'];
const LINE_IN_DOUBT = [false, 'ended', MORNING, 'unknown'];

for (const [what, feedAt, first] of [
  ['the live buses hang', hanging],
  ['the live buses answer 404', refusing(BUSES, 404)],
  ['the live buses answer 503', refusing(BUSES, 503)],
  ['the live buses answer 429', refusing(BUSES, 429)],
  ['NUS is out of reach', down],
  ['another service has paused the live buses', unaskedUntil(62), ({ here }) => here(1, '/api/buses?svc=K', refusing(BUSES, 503)())],
  ['a stop has paused the whole feed', unaskedUntil(62), ({ here }) => here(1, PGP, down())],
  ['the call failed in another data centre', unaskedUntil(9), ({ there }) => there(4, LINE, down())],
  ['a retry hangs after a failure', (s) => (s < 20 ? refusing(BUSES, 404)() : hanging())],
]) {
  test(`${what} across closing time: the service page says stopped only on buses read after closing`, async (t) => {
    quickly(t);
    const world = makeWorld();
    await world.here(-2, LINE);
    await first?.(world);
    for (const s of [2.5, 6, 12, 16, 24, 40, 58, 90, 200]) {
      const { body } = await world.here(s, LINE, feedAt(s));
      assert.deepEqual(ofLine(body), LINE_IN_DOUBT, `${s} s after closing`);
      assert.equal(body.out, null, 'none out is not said from before closing');
      assert.equal(body.available, true, 'there is an old copy');
      assert.equal((await world.here(s, '/api/lines', feedAt(s))).body.lines.D1, null);
    }
    assert.deepEqual(ofLine((await world.here(280, LINE)).body), LINE_ENDED, 'the feed is back');
    for (const s of [282, 290, 320, 400]) {
      const { body } = await world.here(s, LINE, feedAt(s - 280));
      assert.deepEqual([...ofLine(body), body.out.outText], [...LINE_ENDED, 'None out'], `${s} s after closing, read since`);
    }
  });
}

test('a service page with no live buses at all is in doubt at every hour its service is closed', async () => {
  const { here } = makeWorld();
  const HOUR = 3_600;
  for (const [s, why] of [
    [HOUR / 2, 'ended'],
    [5 * HOUR, 'notYet'],
  ]) {
    const { body } = await here(s, LINE, down());
    assert.deepEqual(ofLine(body), [false, why, MORNING, 'unknown']);
    assert.deepEqual([body.available, body.out], [false, null]);
  }
  assert.deepEqual(ofLine((await here(5 * HOUR + 90, LINE)).body), [false, 'notYet', MORNING, 'ended']);
  const sunday = await here(86_400 * 4 - 11 * HOUR, '/api/line?svc=P', down());
  assert.deepEqual([sunday.body.stopped, sunday.body.quality], ['noService', 'unknown']);
});

test('a healthy service page: in doubt until its buses are read after closing, with no more calls than before', async () => {
  const { here } = makeWorld();
  await here(-2, LINE);
  const { body, calls } = await here(2, LINE);
  assert.deepEqual([ofLine(body), calls.shuttle], [LINE_IN_DOUBT, 0]);
  const since = await here(3, LINE);
  assert.deepEqual([ofLine(since.body), since.calls.shuttle], [LINE_ENDED, 1]);
  assert.equal((await here(-36_000, LINE)).body.quality, null, 'nothing to say while it runs');
});

test('a service page with a stop says stopped only once both its buses and its times there are read after closing', async () => {
  const AT_YIH = `${LINE}&stop=YIH`;
  const { here } = makeWorld();
  await here(-2, AT_YIH);
  const half = (await here(20, AT_YIH, refusing(BUSES, 503)())).body;
  assert.deepEqual([half.quality, half.stop.row.quality], ['unknown', 'ended'], 'its times were read since, the buses were not');
  const other = makeWorld();
  await other.here(-2, AT_YIH);
  const turned = (await other.here(20, AT_YIH, refusing('shuttle-service', 503)())).body;
  assert.deepEqual([turned.quality, turned.stop.row.quality], ['unknown', 'unknown'], 'the buses were read since, its times were not');
  assert.deepEqual([turned.out.outText, turned.resumesAt], ['None out', MORNING]);
  assert.equal((await other.here(22, LINE)).body.quality, 'ended', 'the page without a stop goes by the buses alone');
  const back = (await other.here(140, AT_YIH)).body;
  assert.deepEqual([back.quality, back.stop.row.quality], ['ended', 'ended']);

  const late = makeFetch({ byStop: { YIH: [{ name: 'D1', arrivalTime: '4', nextArrivalTime: '-', arrivalTime_veh_plate: 'PD1' }] } });
  const last = (await makeWorld().here(60, AT_YIH, late)).body;
  assert.deepEqual([last.running, last.stopped, last.quality], [false, 'ended', 'live']);
  assert.deepEqual([last.stop.row.running, last.stop.row.etaS], [true, 240]);
});

test('a service page says when its service closes and next starts, whatever its buses do, with no more calls', async () => {
  const offAt = async (s, path, feed) => (await makeWorld().here(s, path, feed)).body.offHours;
  const HOUR = 3_600;
  const before = await makeWorld().here(-600, LINE);
  assert.deepEqual([before.body.running, before.body.endsAt, before.body.resumesAt], [true, '2026-10-07T15:00:00.000Z', null]);
  assert.deepEqual(before.body.offHours.slice(0, 2), [
    { from: '2026-10-07T15:00:00.000Z', until: MORNING },
    { from: '2026-10-08T15:00:00.000Z', until: '2026-10-09T01:10:00.000Z' },
  ]);
  assert.equal(before.body.offHours.length, 8, 'a page kept for a week still knows');
  assert.equal(before.calls.shuttle, 1);
  const [now, next] = await offAt(60, LINE, down());
  assert.deepEqual([now, next.from], [{ from: '2026-10-07T15:00:00.000Z', until: MORNING }, '2026-10-08T15:00:00.000Z']);
  assert.deepEqual(await offAt(8 * HOUR, LINE), await offAt(60, LINE), 'the same closing until it starts');

  const out = makeFetch({ buses: { D1: [{ vehplate: 'PD9', lat: 1.29886, lng: 103.77437, speed: 20, direction: 0, loadInfo: {} }] } });
  const late = (await makeWorld().here(120, LINE, out)).body;
  assert.deepEqual([late.running, late.stopped, late.endsAt, late.resumesAt], [true, null, null, null], 'as before');
  assert.deepEqual(late.offHours[0], { from: '2026-10-07T15:00:00.000Z', until: MORNING });

  const saturday = 86_400 * 3;
  assert.deepEqual((await offAt(saturday - 5 * HOUR, '/api/line?svc=K'))[0], {
    from: '2026-10-10T11:04:00.000Z',
    until: '2026-10-11T23:04:00.000Z',
  });
  assert.equal((await offAt(saturday - 600, LINE))[0].until, '2026-10-11T01:10:00.000Z', 'Sunday hours');
  assert.equal((await offAt(86_400 * 32 - 600, LINE))[0].until, '2026-11-09T01:10:00.000Z', 'a holiday Monday has them too');
});

test('before opening, a first bus from the timetable does not make a closed service live', async () => {
  const early = makeFetch({ byStop: { YIH: [{ name: 'D1', arrivalTime: '25', nextArrivalTime: '-', arrivalTime_veh_plate: 'PD1' }] } });
  const { body } = await makeWorld().here(8 * 3_600, `${LINE}&stop=YIH`, early);
  assert.deepEqual([body.stopped, body.stop.row.quality, body.quality], ['notYet', 'scheduled', 'ended']);
});
