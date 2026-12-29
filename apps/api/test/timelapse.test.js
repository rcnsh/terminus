import test from 'node:test';
import assert from 'node:assert/strict';

import { FROZEN_NOW, installGlobals, makeAnalytics, makeBucket, makeDurableObjects, makeEnv, makeFetch, makeKV } from './_stubs.mjs';
import { TimelapseRecorder, backoffOf } from '../src/map/timelapsedo.ts';
import { MIN_POLL_MS, TIMELAPSE } from '../src/config.ts';
import {
  buildDayFile,
  encodeBus,
  ensureRecorder,
  inWindow,
  mapSnapshot,
  nextOpen,
  pollInterval,
  recordingOn,
  serviceDate,
  windowLength,
  windowOf,
} from '../src/map/timelapse.ts';
import { getBuses } from '../src/feeds/fms.ts';
import { alongNear, pointAlong } from '../src/map/buses.ts';
import { shapeFor } from '../src/map/campus.ts';
import { inService } from '../src/answer/hours.ts';
import { GRAPH } from '../src/answer/graph.ts';
import { BUNDLED, useCalendar } from '../src/timetable/calendar.ts';
import { CALENDAR_DATA_KEY } from '../src/timetable/calendarsync.ts';
import { passingsOf } from '../src/map/passings.ts';
import { haversineM } from '../src/geo.ts';
import { DATE, RUNNING, busOn, dayFile, readingsOf, recorded, runUntil, sgt, start } from './_timelapse.mjs';

const BREAKER = 'https://terminus.internal/breaker';

function harness({ enabled = 'on', days = DATE, buses = {}, kv = makeKV() } = {}) {
  kv._map.set('config:timelapse', days);
  const fetchImpl = makeFetch({ buses });
  const cache = installGlobals(fetchImpl, FROZEN_NOW);
  const ae = makeAnalytics();
  const bucket = makeBucket(async () => null);
  let env;
  const ns = makeDurableObjects(TimelapseRecorder, () => env);
  env = { ...makeEnv(kv, ae), TIMELAPSE: ns, TIMELAPSE_ENABLED: enabled, FILES: bucket };
  const busCalls = () => fetchImpl.requests.filter((r) => r.url.endsWith('/active-bus'));
  return { env, ns, fetchImpl, cache, ae, bucket, busCalls, buses };
}

const gunzip = async (body) => new Response(new Blob([body]).stream().pipeThrough(new DecompressionStream('gzip'))).json();

test('the poll interval never goes below its floor', () => {
  assert.equal(MIN_POLL_MS, 15_000);
  assert.equal(pollInterval(30_000, 8), 30_000, 'the default, with eight routes');
  assert.equal(pollInterval(30_000, 2), 30_000, 'two services are far from the ceiling: only the floor applies');
  assert.equal(pollInterval(15_000, 2), 15_000);
  assert.equal(pollInterval(5_000, 2), 15_000, 'a lower setting is raised to the floor');
  assert.equal(pollInterval(0, 2), 15_000);
  assert.equal(pollInterval(-1, 2), 15_000);
  assert.equal(pollInterval(Number.NaN, 2), 30_000, 'nonsense is the default, not zero');
});

const mostPolls = (services, intervalMs) => services * Math.ceil(windowLength() / intervalMs);

test('a day never polls more than its ceiling, with the real routes or more of them', () => {
  assert.equal(TIMELAPSE.maxPollsPerDay, 17_280);
  assert.equal(windowLength(), 18 * 3_600_000);
  const routes = Object.keys(GRAPH.routes).length;
  assert.ok(pollInterval() >= TIMELAPSE.pollMs);
  assert.ok(mostPolls(routes, pollInterval()) <= TIMELAPSE.maxPollsPerDay, `${routes} routes`);
  assert.equal(mostPolls(8, pollInterval(30_000, 8)), 17_280);
  assert.equal(pollInterval(30_000, 12), 45_000, 'more routes: each polled less often, the day no more');
  for (let n = 1; n <= 200; n++) {
    const ms = pollInterval(TIMELAPSE.pollMs, n);
    assert.ok(ms >= MIN_POLL_MS && ms >= TIMELAPSE.pollMs, `${n} services: ${ms} ms`);
    assert.ok(mostPolls(n, ms) <= TIMELAPSE.maxPollsPerDay, `${n} services: ${mostPolls(n, ms)} polls`);
    assert.ok(mostPolls(n, pollInterval(MIN_POLL_MS, n)) <= TIMELAPSE.maxPollsPerDay, `${n} services at the floor setting`);
  }
});

test('with routes added mid-day, the recorder slows down to stay under the ceiling', async () => {
  const extra = ['X1', 'X2', 'X3', 'X4'];
  for (const svc of extra) GRAPH.routes[svc] = GRAPH.routes.D2;
  try {
    const services = Object.keys(GRAPH.routes).length;
    const h = harness({ buses: { D2: [busOn('D2', 400)] } });
    await start(h);
    const inst = h.ns.instances.get(DATE);
    inst.write('meta', { ...inst.read('meta'), pollMs: 30_000 });
    const hour = 3_600_000;
    await runUntil(h, FROZEN_NOW + hour - 1);
    const pollMs = inst.read('meta').pollMs;
    assert.equal(pollMs, pollInterval(TIMELAPSE.pollMs, services));
    assert.ok(pollMs > 30_000);
    const bySvc = {};
    for (const r of h.busCalls()) (bySvc[r.body.route_code] ??= []).push(r.at);
    assert.ok(bySvc.X1, 'the new routes are polled');
    for (const [svc, ts] of Object.entries(bySvc)) {
      assert.ok(ts.length <= Math.ceil(hour / pollMs), `${svc}: ${ts.length} polls in an hour`);
      for (let j = 1; j < ts.length; j++) assert.ok(ts[j] - ts[j - 1] >= pollMs, `${svc} asked again after ${ts[j] - ts[j - 1]} ms`);
    }
    assert.ok(mostPolls(services, pollMs) <= TIMELAPSE.maxPollsPerDay, 'a whole window at this rate stays under the ceiling');
  } finally {
    for (const svc of extra) delete GRAPH.routes[svc];
  }
});

test('the window is 06:30 to 00:30 Singapore time, across midnight, and the day is the date it opened', () => {
  assert.deepEqual(TIMELAPSE.hours, { start: '06:30', end: '00:30' });
  const w = windowOf('2026-10-07');
  assert.equal(w.open, sgt('2026-10-07', '06:30'));
  assert.equal(w.close, sgt('2026-10-08', '00:30'), 'closes the next morning');

  assert.equal(inWindow(sgt('2026-10-07', '06:29')), false);
  assert.equal(inWindow(sgt('2026-10-07', '06:30')), true);
  assert.equal(inWindow(sgt('2026-10-07', '23:59')), true);
  assert.equal(inWindow(sgt('2026-10-08', '00:10')), true, 'past midnight, still open until 00:30');
  assert.equal(serviceDate(sgt('2026-10-08', '00:10')), '2026-10-07', "and still the 7th's day");
  assert.equal(inWindow(sgt('2026-10-08', '00:30')), false, 'the close is not in the window');
  assert.equal(serviceDate(sgt('2026-10-08', '03:00')), '2026-10-07', 'the closed hours belong to the day before');
  assert.equal(serviceDate(sgt('2026-10-08', '06:30')), '2026-10-08');

  assert.equal(nextOpen(sgt('2026-10-08', '03:00')), sgt('2026-10-08', '06:30'), 'from the closed hours, the same morning');
  assert.equal(nextOpen(sgt('2026-10-08', '00:30')), sgt('2026-10-08', '06:30'));
  assert.equal(nextOpen(sgt('2026-10-07', '12:00')), sgt('2026-10-07', '12:00'), 'open now is now');

  const day = { start: '07:00', end: '23:00' };
  assert.equal(windowOf('2026-10-07', day).close, sgt('2026-10-07', '23:00'), "a window that doesn't cross midnight closes the same day");
  assert.equal(inWindow(sgt('2026-10-07', '23:30'), day), false);
  assert.equal(nextOpen(sgt('2026-10-07', '23:30'), day), sgt('2026-10-08', '07:00'));
});

test('nothing is recorded but the days named in KV, and only on the site allowed to', async () => {
  const on = (value, vars = { TIMELAPSE_ENABLED: 'on' }, date = DATE) => {
    const kv = makeKV();
    if (value !== null) kv._map.set('config:timelapse', value);
    return recordingOn({ ...makeEnv(kv), ...vars }, date);
  };
  assert.equal(await on(null), false, 'no day named: off');
  for (const value of ['', 'off', 'on', 'true', '1', '2026-08-26', DATE.slice(0, 7)]) assert.equal(await on(value), false, value);
  assert.equal(await on(DATE), true);
  assert.equal(await on(`2026-08-22, ${DATE}\n2026-08-30`), true, 'several days, however they are separated');
  assert.equal(await on(DATE, undefined, '2026-08-28'), false, 'a day named ends by itself');
  assert.equal(await on(DATE, { TIMELAPSE_ENABLED: 'off' }), false, 'the beta records nothing, whatever its KV says');
  assert.equal(await on(DATE, {}), false, 'nor a site with nothing set');
  const down = { ...makeKV(), get: async () => Promise.reject(new Error('KV unavailable')) };
  assert.equal(await recordingOn({ ...makeEnv(down), TIMELAPSE_ENABLED: 'on' }, DATE), false, 'KV not answering may be hiding an off');
});

test('the cron starts only a day named in KV, inside the window', async () => {
  for (const off of [harness({ enabled: 'off' }), harness({ days: '' }), harness({ days: 'on' }), harness({ days: '2026-08-28' })]) {
    await ensureRecorder(off.env, FROZEN_NOW);
    assert.equal(off.ns.instances.size, 0, 'no recorder at all');
  }

  const on = harness();
  await ensureRecorder(on.env, sgt('2026-08-28', '03:00'));
  assert.equal(on.ns.instances.size, 0, 'closed hours: nothing');
  await ensureRecorder(on.env, FROZEN_NOW);
  assert.deepEqual([...on.ns.alarms.keys()], [DATE], 'the day is named by its date');
  assert.equal(on.ns.alarms.get(DATE), FROZEN_NOW, 'and asks straight away');
  await ensureRecorder(on.env, FROZEN_NOW + 900_000);
  assert.equal(on.ns.instances.size, 1, 'the next cron run starts nothing new');
  assert.equal(on.busCalls().length, 0, 'starting it asks NUS nothing by itself');
  await ensureRecorder(on.env, sgt('2026-08-28', '12:00'));
  assert.equal(on.ns.instances.size, 1, 'and the next day is not recorded');
});

test('each round asks each running service at most once, spread across the interval', async () => {
  assert.ok(RUNNING.length >= 4, `services running at 09:00: ${RUNNING}`);
  const h = harness({ buses: { D2: [busOn('D2', 400)] } });
  await start(h);
  const times = [];
  await runUntil(h, FROZEN_NOW + 30_000 - 1, async (t) => times.push(t));

  const asked = h.busCalls().map((r) => r.body.route_code);
  assert.deepEqual([...asked].sort(), RUNNING, 'every running service, each once in one round');
  const slot = 30_000 / RUNNING.length;
  assert.deepEqual(
    times,
    RUNNING.map((_, i) => FROZEN_NOW + i * slot),
    'one service per slot, never a burst',
  );
  await runUntil(h, FROZEN_NOW + 60_000 - 1);
  const twice = h.busCalls().map((r) => r.body.route_code);
  for (const svc of RUNNING) assert.equal(twice.filter((s) => s === svc).length, 2, `${svc}: once per 30 s`);
  assert.equal(
    h.ae.named('timelapse').filter((r) => r.outcome === 'upstream').length,
    RUNNING.length * 2,
    'each one counted as a real request to NUS',
  );
});

test('a public holiday known only from KV runs holiday hours: services not running are not asked', async () => {
  const holiday = {
    ...BUNDLED,
    generated: '2099-01-01',
    holidays: [...BUNDLED.holidays, { date: DATE, name: 'A holiday announced late' }],
  };
  useCalendar(null);
  try {
    const h = harness({ buses: { D2: [busOn('D2', 400)] }, kv: makeKV({ [CALENDAR_DATA_KEY]: holiday }) });
    await start(h);
    await runUntil(h, FROZEN_NOW + 30_000 - 1);
    const asked = [...new Set(h.busCalls().map((r) => r.body.route_code))].sort();
    const onHoliday = Object.keys(GRAPH.routes)
      .filter((svc) => inService(GRAPH, svc, FROZEN_NOW))
      .sort();
    assert.ok(onHoliday.length < RUNNING.length, `holiday services: ${onHoliday}`);
    assert.deepEqual(asked, onHoliday);
  } finally {
    useCalendar(null);
  }
});

test('an alarm that runs late moves the rest later: no burst, no service asked again too soon', async () => {
  const h = harness({ buses: { D2: [busOn('D2', 400)] } });
  await start(h);
  const slot = 30_000 / RUNNING.length;
  const at = [];
  const record = async (t) => at.push(t);
  await runUntil(h, FROZEN_NOW + slot, record);
  const late = FROZEN_NOW + 2 * slot + 20_000;
  h.ns.alarms.set(DATE, late);
  await runUntil(h, FROZEN_NOW + 120_000, record);
  const gaps = at.slice(1).map((t, i) => t - at[i]);
  assert.ok(
    gaps.every((g) => g >= slot - 1),
    `never closer than a slot: ${gaps}`,
  );
  const calls = h.busCalls().map((r) => r.body.route_code);
  for (const svc of RUNNING) {
    const times = calls.map((s, i) => (s === svc ? at[i] : null)).filter((t) => t !== null);
    for (let i = 1; i < times.length; i++)
      assert.ok(times[i] - times[i - 1] >= MIN_POLL_MS, `${svc} asked again after ${times[i] - times[i - 1]} ms`);
  }
});

test('with the cache warm (the map just asked), a round costs NUS nothing', async () => {
  const h = harness({ buses: { D2: [busOn('D2', 400)] } });
  await start(h);
  const ctx = { waitUntil() {}, passThroughOnException() {} };
  let byRecorder = 0;
  await runUntil(h, FROZEN_NOW + 30_000 - 1, async (t) => {
    for (const svc of RUNNING) await getBuses(h.env, ctx, svc, t);
    const before = h.busCalls().length;
    await h.ns.fireDue(t);
    byRecorder += h.busCalls().length - before;
  });
  assert.equal(byRecorder, 0, 'every poll was a cache hit');
  const rows = h.ae.named('timelapse');
  assert.equal(rows.length, RUNNING.length);
  assert.ok(
    rows.every((r) => r.outcome === 'hit'),
    rows.map((r) => r.outcome).join(),
  );
  assert.equal(recorded(h).samples, RUNNING.length, 'and still recorded');
});

test('with the breaker open, a poll is skipped, not retried harder', async () => {
  const h = harness({ buses: { D2: [busOn('D2', 400)] } });
  await start(h);
  h.cache.seed(BREAKER, 'shuttle-service rejected: code=10009', 60);
  await h.ns.fireDue(FROZEN_NOW);
  assert.equal(h.busCalls().length, 0, 'nothing asked');
  const [row] = h.ae.named('timelapse');
  assert.deepEqual([row.outcome, row.svc], ['skipped', RUNNING[0]]);
  assert.equal(h.ns.alarms.get(DATE), FROZEN_NOW + 30_000 / RUNNING.length, 'the next poll is the next slot, no sooner');
  assert.equal(recorded(h).samples, 0);
});

test('a failed poll records nothing, but a request that reached NUS still counts as one', async () => {
  const h = harness();
  globalThis.fetch = makeFetch({ raw: { code: '00000', msg: '', data: { somethingNew: 1 } } });
  await start(h);
  await h.ns.fireDue(FROZEN_NOW);
  assert.deepEqual(
    h.ae.named('timelapse').map((r) => r.outcome),
    ['retry', 'error'],
    'the cold token mint and the failed request both count as requests',
  );
  assert.equal(recorded(h).samples, 0);
  const inst = h.ns.instances.get(DATE);
  const meta = inst.read('meta');
  inst.write('meta', { ...meta, round: { ...meta.round, i: 0 }, asked: {} });
  Date.now = () => FROZEN_NOW + 1_000;
  h.ns.alarms.set(DATE, FROZEN_NOW + 1_000);
  await h.ns.fireDue(FROZEN_NOW + 1_000);
  assert.deepEqual(
    h.ae.named('timelapse').map((r) => r.outcome),
    ['retry', 'error', 'failed'],
    'the same service within failMemoS is not asked',
  );
});

test('a poll that throws after asking is a failed poll: the round goes on, and that service is not asked again sooner', async () => {
  const h = harness({ buses: { D2: [busOn('D2', 400)] } });
  await start(h);
  const inst = h.ns.instances.get(DATE);
  const real = inst.poll;
  const broken = RUNNING[0];
  inst.poll = async function (meta, svc, now) {
    const n = await real.call(this, meta, svc, now);
    if (svc === broken) throw new Error('boom');
    return n;
  };
  await h.ns.fireDue(FROZEN_NOW);
  assert.equal(h.busCalls().length, 1);
  const slot = 30_000 / RUNNING.length;
  assert.equal(h.ns.alarms.get(DATE), FROZEN_NOW + slot, 'on to the next service, a slot later');
  await runUntil(h, FROZEN_NOW + 3 * 30_000 - 1);
  const asked = h.busCalls().map((r) => r.body.route_code);
  for (const svc of RUNNING) assert.equal(asked.filter((s) => s === svc).length, 3, `${svc}: once a round`);
  assert.equal(recorded(h).state, 'polling');
  assert.ok(recorded(h).samples >= 3 * (RUNNING.length - 1));
  assert.equal(inst.read('meta').failing, 0, 'the others answered: not a failing feed');
});

test('an alarm that throws after asking, run again by the platform, does not ask again', async () => {
  const h = harness({ buses: { D2: [busOn('D2', 400)] } });
  await start(h);
  const inst = h.ns.instances.get(DATE);
  const { setAlarm } = inst.storage;
  inst.storage.setAlarm = async () => {
    inst.storage.setAlarm = setAlarm;
    throw new Error('boom');
  };
  await assert.rejects(h.ns.fireDue(FROZEN_NOW));
  assert.equal(h.busCalls().length, 1);
  Date.now = () => FROZEN_NOW + 6_000;
  await inst.alarm();
  const asked = h.busCalls().map((r) => r.body.route_code);
  assert.deepEqual(asked, RUNNING.slice(0, 2), 'the platform retry asks the next service, not this one again');
});

test('a feed failing round after round is asked less and less often, and as usual once it answers', async () => {
  const h = harness();
  const down = makeFetch({ fail: true });
  globalThis.fetch = down;
  await start(h);
  await runUntil(h, FROZEN_NOW + 10 * 60_000 - 1);
  assert.equal(down.counts.shuttle, 4, `rounds at 0, 60, 180 and 420 s, one request each: asked ${down.counts.shuttle} times`);
  const roundAt = (n) => FROZEN_NOW + 30_000 * Array.from({ length: n }, (_, i) => backoffOf(i + 1)).reduce((a, b) => a + b, 0);
  await runUntil(h, roundAt(TIMELAPSE.idleRounds + 1) - 1);
  assert.equal(down.counts.shuttle, TIMELAPSE.idleRounds + 1, 'then a round every 240 s, past idleRounds rounds with no answer');
  assert.equal(recorded(h).state, 'polling', 'an outage still is not an idle day');
  const up = makeFetch({ buses: { D2: [busOn('D2', 400)] } });
  globalThis.fetch = up;
  const next = h.ns.alarms.get(DATE);
  await runUntil(h, next + 240_000 + 30_000 - 1);
  const asked = up.requests.filter((r) => r.url.endsWith('/active-bus') && r.body.route_code === RUNNING[0]).map((r) => r.at);
  assert.ok(asked.length >= 2);
  assert.equal(asked[1] - asked[0], 30_000, 'back to every pollMs');
});

test('a retry inside a poll is counted as the request to NUS it is', async () => {
  const h = harness({ buses: { D2: [busOn('D2', 400)] } });
  await start(h);
  const feed = makeFetch({ buses: { [RUNNING[0]]: [busOn('D2', 400)] }, reject: 1, rejectCode: '10008' });
  globalThis.fetch = feed;
  await h.ns.fireDue(FROZEN_NOW);
  assert.deepEqual(
    h.ae.named('timelapse').map((r) => r.outcome),
    ['retry', 'retry', 'retry', 'upstream'],
    'a token, a refused call, a fresh token and the call again',
  );
});

test('no service is asked twice within pollMs, even when the next round has fewer services', async () => {
  const from = sgt(DATE, '22:59') + 30_000;
  const before = Object.keys(GRAPH.routes).filter((svc) => inService(GRAPH, svc, from)).length;
  const after = Object.keys(GRAPH.routes).filter((svc) => inService(GRAPH, svc, from + 60_000)).length;
  assert.ok(after > 0 && after < before, `services running: ${before} then ${after}`);
  const h = harness({ buses: { K: [busOn('K', 400)] } });
  Date.now = () => from;
  await start(h);
  await runUntil(h, from + 3 * 60_000);
  const stamps = h.fetchImpl.requests.filter((r) => r.url.endsWith('/active-bus')).map((r) => [r.body.route_code, r.at]);
  for (const [svc, t] of stamps) assert.ok(inService(GRAPH, svc, t), `${svc} asked at ${new Date(t).toISOString()} after it closed`);
  const bySvc = {};
  for (const [svc, t] of stamps) (bySvc[svc] ??= []).push(t);
  for (const [svc, ts] of Object.entries(bySvc)) {
    for (let j = 1; j < ts.length; j++) assert.ok(ts[j] - ts[j - 1] >= 30_000, `${svc} asked again after ${ts[j] - ts[j - 1]} ms`);
  }
});

test('a deploy that changes a line mid-day keeps positions but not metres along', async () => {
  const h = harness({ buses: { D2: [busOn('D2', 400)] } });
  await start(h);
  const inst = h.ns.instances.get(DATE);
  const meta = inst.read('meta');
  inst.write('meta', { ...meta, lines: { ...meta.lines, D2: 'an older line' } });
  await runUntil(h, FROZEN_NOW + 30_000 - 1);
  const file = dayFile(h);
  const d2 = file.samples.find((s) => file.services[s[1]] === 'D2');
  assert.equal(d2.length, 2 + 4, 'the bus is kept');
  assert.equal(d2[5], -1, 'without metres along');
  assert.deepEqual(passingsOf(file), [], 'and no headway is measured from it');
});

test('the day taken out of KV stops polling within a round; named again, the cron resumes it', async () => {
  const kv = makeKV();
  const h = harness({ kv, buses: { D2: [busOn('D2', 400)] } });
  await start(h);
  await runUntil(h, FROZEN_NOW + 30_000 - 1);
  const asked = h.busCalls().length;
  await kv.put('config:timelapse', 'off');
  await runUntil(h, FROZEN_NOW + 30_000);
  assert.equal(recorded(h).state, 'off');
  assert.equal(h.ns.alarms.get(DATE), windowOf(DATE).close, 'asleep until the close, to write what it has');
  await runUntil(h, FROZEN_NOW + 600_000);
  assert.equal(h.busCalls().length, asked, 'nothing asked while off');

  await kv.put('config:timelapse', DATE);
  Date.now = () => FROZEN_NOW + 900_000;
  await ensureRecorder(h.env, FROZEN_NOW + 900_000);
  assert.equal(recorded(h).state, 'polling');
  assert.equal(h.ns.alarms.get(DATE), FROZEN_NOW + 900_000);
});

test('no buses for idleRounds rounds: before any bus it rests, after service it stops for the day', async () => {
  const quiet = harness();
  await start(quiet);
  await runUntil(quiet, FROZEN_NOW + TIMELAPSE.idleRounds * 30_000);
  assert.equal(recorded(quiet).state, 'resting');
  assert.equal(quiet.ns.alarms.get(DATE), FROZEN_NOW + TIMELAPSE.idleRounds * 30_000 + TIMELAPSE.idleSleepMs);

  const late = sgt(DATE, '22:58');
  const buses = { K: [busOn('K', 400)] };
  const h = harness({ buses });
  Date.now = () => late;
  await start(h);
  await runUntil(h, late + 60_000);
  assert.ok(h.busCalls().length > 0, 'K was asked while it ran');
  delete buses.K;
  await runUntil(h, sgt(DATE, '23:00') + TIMELAPSE.idleRounds * 30_000);
  assert.equal(recorded(h).state, 'resting');
  await runUntil(h, sgt(DATE, '23:00') + TIMELAPSE.idleSleepMs + (2 * TIMELAPSE.idleRounds + 1) * 30_000);
  assert.equal(recorded(h).state, 'done');
  assert.equal(h.ns.alarms.get(DATE), windowOf(DATE).close);
});

test('no buses for a few minutes while services are in their hours is a gap: it rests and asks again', async () => {
  const buses = { D2: [busOn('D2', 400)] };
  const h = harness({ buses });
  await start(h);
  await runUntil(h, FROZEN_NOW + 30_000 - 1);
  delete buses.D2;
  await runUntil(h, FROZEN_NOW + (TIMELAPSE.idleRounds + 1) * 30_000);
  assert.equal(recorded(h).state, 'resting', 'not done: D2 is still inside its hours');
  const wake = h.ns.alarms.get(DATE);
  assert.ok(
    wake > FROZEN_NOW + TIMELAPSE.idleRounds * 30_000 && wake <= FROZEN_NOW + (TIMELAPSE.idleRounds + 1) * 30_000 + TIMELAPSE.idleSleepMs,
    'asleep for idleSleepMs',
  );
  const asked = h.busCalls().length;
  await runUntil(h, wake - 1);
  assert.equal(h.busCalls().length, asked, 'nothing asked while it rests');

  buses.D2 = [busOn('D2', 900)];
  await runUntil(h, wake + 30_000);
  assert.equal(recorded(h).state, 'polling', 'the buses are back: it records again');
  assert.ok(h.busCalls().length > asked);
});

test('only empty rounds in a row stop it: one that could not confirm starts the count again', async () => {
  const buses = { D2: [busOn('D2', 400)] };
  const h = harness({ buses });
  await start(h);
  await runUntil(h, FROZEN_NOW + 30_000 - 1);
  delete buses.D2;
  await runUntil(h, FROZEN_NOW + TIMELAPSE.idleRounds * 30_000 - 1);
  const real = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    if (String(input).endsWith('/active-bus') && JSON.parse(init.body ?? '{}').route_code === 'D2')
      return Response.json({ code: '00000', msg: '', data: { somethingNew: 1 } });
    return real(input, init);
  };
  try {
    await runUntil(h, FROZEN_NOW + (TIMELAPSE.idleRounds + 1) * 30_000 - 1);
  } finally {
    globalThis.fetch = real;
  }
  await runUntil(h, FROZEN_NOW + (TIMELAPSE.idleRounds + 3) * 30_000 - 1);
  assert.equal(recorded(h).state, 'polling', 'two empty rounds since the outage, not six');
  await runUntil(h, FROZEN_NOW + (2 * TIMELAPSE.idleRounds + 1) * 30_000);
  assert.equal(recorded(h).state, 'resting', 'stopped: resting, since services are still in their hours');
});

test("a reading keeps each bus's plate, position and metres along its line, as buses.ts placed it", async () => {
  const h = harness({ buses: { D2: [busOn('D2', 400, 'PD111A'), busOn('D2', 1500, 'PD222B')] } });
  await start(h);
  await runUntil(h, FROZEN_NOW + 30_000 - 1);
  const file = dayFile(h);
  assert.equal(file.date, DATE);
  assert.deepEqual(file.services, RUNNING);
  const tracks = Object.fromEntries(readingsOf(file).map((b) => [b.plate, b]));
  assert.ok(Math.abs(tracks.PD111A.along - 400) < 25, `along ${tracks.PD111A.along}`);
  assert.ok(Math.abs(tracks.PD222B.along - 1500) < 25, `along ${tracks.PD222B.along}`);
  assert.ok(
    haversineM(tracks.PD111A.lat, tracks.PD111A.lon, busOn('D2', 400).lat, busOn('D2', 400).lng) < 1.6,
    'quantised to about a metre',
  );
});

test('the recorder keeps its own tracks: a bus stays on its side of a road its line takes both ways', async () => {
  const shape = shapeFor('D2', GRAPH.routes.D2);
  const total = shape.at.at(-1);
  let mine = null;
  let far = null;
  for (let m = 300; m < total - 300 && far === null; m += 10) {
    const p = pointAlong(shape, m);
    const other = alongNear(shape, p.lat, p.lon, 20).find((a) => Math.abs(a - m) > 600);
    if (other !== undefined) [mine, far] = [m, other];
  }
  assert.ok(far !== null, 'D2 has a road it takes both ways');
  const [a, b] = [pointAlong(shape, mine), pointAlong(shape, far)];
  const standing = { ...busOn('D2', mine), lat: a.lat + (b.lat - a.lat) * 0.6, lng: a.lon + (b.lon - a.lon) * 0.6, speed: 0 };
  const h = harness({ buses: { D2: [busOn('D2', mine - 150)] } });
  await start(h);
  await runUntil(h, FROZEN_NOW + 30_000 - 1);
  h.buses.D2 = [standing];
  const forget = async () => {
    for (const k of h.cache._store.keys()) if (k.includes('/bus-tracks/')) h.cache._store.delete(k);
  };
  await runUntil(h, FROZEN_NOW + 60_000 - 1, forget);
  const pts = readingsOf(dayFile(h)).filter((b) => b.plate === 'PXD21');
  assert.equal(pts.length, 2);
  assert.ok(
    Math.abs(pts[1].along - mine) < 30,
    `at ${Math.round(pts[1].along)}, not across the road at ${Math.round(far)} (its side: ${mine})`,
  );
});

test('a reading and the times that date it are saved together, or neither is', async () => {
  const h = harness({ buses: { D2: [busOn('D2', 400)] } });
  await start(h);
  const inst = h.ns.instances.get(DATE);
  const before = inst.read('meta');
  const write = inst.write;
  inst.write = function (k, v) {
    if (k === 'meta' && Object.keys(v.last).length > 0) throw new Error('storage reset');
    return write.call(this, k, v);
  };
  await h.ns.fireDue(FROZEN_NOW);
  inst.write = write;
  assert.equal(recorded(h).samples, 0, 'the row went with it');
  const meta = inst.read('meta');
  assert.equal(meta.lastT, before.lastT);
  assert.deepEqual(meta.last, {});
  await runUntil(h, FROZEN_NOW + 30_000 - 1);
  assert.equal(recorded(h).samples, RUNNING.length - 1, 'the next reading counts from the last one kept');
});

test('encoding round trip: quantised positions, delta times (even out of order), plates and services', () => {
  const t0 = FROZEN_NOW;
  const plates = ['PA1', 'PB2'];
  const raw = [
    { at: t0 + 1_000, svc: 'D2', buses: [{ plate: 'PA1', lat: 1.296_123_4, lon: 103.776_543_2, along: 812.4 }] },
    { at: t0 + 800, svc: 'A1', buses: [{ plate: 'PB2', lat: 1.2999, lon: 103.7701, along: null }] },
    { at: t0 + 31_000, svc: 'D2', buses: [] },
  ];
  let last = t0;
  const rows = raw.map((r) => {
    const row = { dt: r.at - last, svc: r.svc, buses: r.buses.flatMap((b) => encodeBus(b, plates.indexOf(b.plate))) };
    last = r.at;
    return row;
  });
  assert.equal(rows[1].dt, -200, 'deltas may be negative');
  const file = JSON.parse(JSON.stringify(buildDayFile({ date: DATE, t0, pollMs: 30_000, plates, rows, map: mapSnapshot() })));
  assert.equal(file.samples.length, 3);
  assert.ok(file.samples.flat().every(Number.isInteger), 'whole numbers only');
  const [p, off, ...none] = readingsOf(file);
  assert.deepEqual(none, [], 'a reading with no buses holds none');
  assert.deepEqual([p.svc, p.plate, p.t, p.along], ['D2', 'PA1', t0 + 1_000, 812]);
  assert.deepEqual([off.svc, off.plate, off.t, off.along], ['A1', 'PB2', t0 + 800, -1], 'off its line: kept, with no metres along');
  assert.ok(Math.abs(p.lat - 1.296_12) < 1e-9 && Math.abs(p.lon - 103.776_54) < 1e-9, `${p.lat}, ${p.lon}`);
  assert.deepEqual(file.routes.D2.line, mapSnapshot().routes.D2.line, 'the file keeps the lines the alongs were measured on');
});

test('at the close the day goes to R2 and the recorder is emptied', async () => {
  const h = harness({ buses: { D2: [busOn('D2', 400)] } });
  await start(h);
  await runUntil(h, FROZEN_NOW + 60_000 - 1);
  const samples = recorded(h).samples;
  assert.equal(samples, RUNNING.length * 2);
  const { close } = windowOf(DATE);
  h.ns.alarms.set(DATE, close);
  Date.now = () => close;
  await h.ns.fireDue(close);

  const stored = h.bucket._written.get(`timelapse/${DATE}.json.gz`);
  assert.ok(stored, 'written as timelapse/YYYY-MM-DD.json.gz');
  const file = await gunzip(stored);
  assert.equal(file.samples.length, samples);
  assert.equal(file.date, DATE);
  assert.equal(h.ns.alarms.has(DATE), false, 'no alarm left');
  assert.deepEqual(recorded(h), { samples: 0, state: 'idle' }, 'storage cleared');
  await h.env.KV.put('config:timelapse', `${DATE} 2026-08-28`);
  await ensureRecorder(h.env, sgt('2026-08-28', '06:30'));
  assert.deepEqual([...h.ns.alarms.keys()], ['2026-08-28'], "the next morning's cron starts the next day named, not this one");
});

test('starting a past day nobody recorded leaves no storage behind', async () => {
  const h = harness();
  const date = '2026-08-20';
  assert.equal((await (await start(h, date)).json()).state, 'closed', "a past day's start has nothing to begin");
  const tables = h.ns.instances.get(date).storage.sql.exec("SELECT name FROM sqlite_master WHERE type = 'table'").toArray();
  assert.deepEqual(tables, [], 'no tables created');
});

test('a close that fails anywhere keeps the day and tries again, for a week; then the storage goes', async () => {
  const h = harness({ buses: { D2: [busOn('D2', 400)] } });
  await start(h);
  await runUntil(h, FROZEN_NOW + 30_000 - 1);
  const inst = h.ns.instances.get(DATE);
  const { close } = windowOf(DATE);
  const count = inst.count;
  inst.count = () => {
    throw new Error('storage unavailable');
  };
  h.ns.alarms.set(DATE, close);
  Date.now = () => close;
  await h.ns.fireDue(close);
  assert.equal(h.ns.alarms.get(DATE), close + 10 * 60_000, 'tried again ten minutes later');
  inst.count = count;
  await runUntil(h, close + 10 * 60_000);
  assert.ok(h.bucket._written.has(`timelapse/${DATE}.json.gz`), 'written once storage is back');
  assert.equal(h.ns.alarms.has(DATE), false);

  const g = harness({ buses: { D2: [busOn('D2', 400)] } });
  await start(g);
  await runUntil(g, FROZEN_NOW + 30_000 - 1);
  g.bucket.put = async () => {
    throw new Error('R2 down');
  };
  g.ns.alarms.set(DATE, close);
  await runUntil(g, close + 6 * 86_400_000);
  assert.equal(recorded(g).samples, RUNNING.length, 'still held after six days');
  await runUntil(g, close + 8 * 86_400_000);
  assert.equal(g.ns.alarms.has(DATE), false);
  assert.deepEqual(recorded(g), { samples: 0, state: 'idle' }, 'storage deleted');
});

test("a past day whose alarm is gone is woken by the next morning's cron and written", async () => {
  const h = harness({ buses: { D2: [busOn('D2', 400)] } });
  await start(h);
  await runUntil(h, FROZEN_NOW + 30_000 - 1);
  h.ns.alarms.delete(DATE);
  const morning = sgt('2026-08-29', '06:30');
  Date.now = () => morning;
  await h.env.KV.put('config:timelapse', 'off');
  const asked = h.busCalls().length;
  await ensureRecorder(h.env, morning);
  assert.equal(h.ns.alarms.get(DATE), morning);
  await h.ns.fireDue(morning);
  assert.ok(h.bucket._written.has(`timelapse/${DATE}.json.gz`));
  assert.equal(h.ns.alarms.has(DATE), false);
  assert.equal(h.busCalls().length, asked, 'switched off, the cleanup still happens and asks NUS nothing');
  const before = h.ns.instances.size;
  await ensureRecorder(h.env, morning + 15 * 60_000);
  assert.equal(h.ns.instances.size, before, "later runs that day don't ask the past week's recorders again");
});

test("a day still retrying a week after its close is cleaned up by the next morning's cron", async () => {
  const h = harness({ buses: { D2: [busOn('D2', 400)] } });
  await start(h);
  await runUntil(h, FROZEN_NOW + 30_000 - 1);
  h.bucket.put = async () => {
    throw new Error('R2 down');
  };
  const { close } = windowOf(DATE);
  const late = close + 6 * 86_400_000 + 9 * 3_600_000;
  Date.now = () => late;
  h.ns.alarms.set(DATE, late);
  await h.ns.fireDue(late);
  assert.equal(h.ns.alarms.get(DATE), late + 10 * 60_000, 'still retrying');
  h.ns.alarms.delete(DATE);
  const morning = sgt(serviceDate(close + 7 * 86_400_000 + 6 * 3_600_000), '06:30');
  assert.ok(morning > close + 7 * 86_400_000);
  Date.now = () => morning;
  await ensureRecorder(h.env, morning);
  assert.equal(h.ns.alarms.get(DATE), morning, 'the morning after the give-up deadline still asks this day');
  await h.ns.fireDue(morning);
  assert.equal(h.ns.alarms.has(DATE), false);
  assert.deepEqual(recorded(h), { samples: 0, state: 'idle' }, 'storage deleted');
});

test('the tables are made once, and the close drops them for good', async () => {
  const h = harness({ buses: { D2: [busOn('D2', 400)] } });
  await start(h);
  const sql = h.ns.instances.get(DATE).storage.sql;
  const queries = [];
  const exec = sql.exec.bind(sql);
  sql.exec = (q, ...args) => (queries.push(q), exec(q, ...args));
  await runUntil(h, FROZEN_NOW + 60_000 - 1);
  const samples = recorded(h).samples;
  assert.equal(samples, RUNNING.length * 2);
  assert.equal(queries.filter((q) => /CREATE TABLE/.test(q)).length, 0, 'made once, when the day started');

  const { close } = windowOf(DATE);
  h.ns.alarms.set(DATE, close);
  Date.now = () => close;
  await h.ns.fireDue(close);
  assert.ok(h.bucket._written.has(`timelapse/${DATE}.json.gz`));
  assert.deepEqual(recorded(h), { samples: 0, state: 'idle' });
  assert.deepEqual(
    exec("SELECT name FROM sqlite_master WHERE type = 'table'").toArray(),
    [],
    'the close drops the tables and a read does not bring them back',
  );
});

test('a recorder that never answers does not hold up the cron for long', async (t) => {
  const h = harness();
  const stuck = { idFromName: (name) => name, get: () => ({ fetch: () => new Promise(() => {}) }) };
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let failed = null;
  ensureRecorder({ ...h.env, TIMELAPSE: stuck }, FROZEN_NOW).catch((err) => (failed = err));
  for (let i = 0; i < 50 && !failed; i++) {
    await new Promise(setImmediate);
    t.mock.timers.tick(1_000);
  }
  assert.match(String(failed), /did not answer/);
});

test('a chosen day holds what the headways are measured from: each bus passing its stops', async () => {
  const buses = {};
  const h = harness({ buses });
  await start(h);
  await runUntil(h, FROZEN_NOW + 10 * 60_000, async (t) => {
    buses.D2 = [busOn('D2', 400 + (8 * (t - FROZEN_NOW)) / 1000)];
  });
  const { stops, at } = shapeFor('D2', GRAPH.routes.D2);
  const passed = stops.filter((_, i) => at[i] > 500 && at[i] < 4_500);
  assert.ok(passed.length > 3);
  assert.deepEqual(
    passingsOf(dayFile(h))
      .map((p) => p.stop)
      .slice(0, passed.length),
    passed,
  );
});
