import test from 'node:test';
import assert from 'node:assert/strict';

import { makeD1 } from './_d1.mjs';
import { MIN_SAMPLES, RISK_KEPT_MS, dayType, loadCrowdRisk, recordCrowds } from '../src/answer/crowd.ts';
import { leaveBy } from '../src/answer/leave.ts';
import { RIDE, WALK } from '../src/config.ts';
import { answerFor } from '../src/answer/answer.ts';
import { GRAPH } from '../src/answer/graph.ts';
import { candidateStops, indexGraph } from '../src/answer/resolve.ts';
import { planTransfers } from '../src/answer/transfer.ts';
import { makeCtx, makeEnv } from './_stubs.mjs';
import { until } from './_waits.mjs';

const THU = Date.UTC(2026, 7, 27, 1, 0);
const MIN = 60_000;

const sighting = (plate, crowd, etaS = 60) => ({ svc: 'D2', etaS, crowd, plate, berth: null });
const at = (stop, arrivals, fetchedAt = THU) => new Map([[stop, { code: stop, arrivals, fetchedAt, stale: false, available: true }]]);

test('a sighting already sent from this isolate is not sent to D1 again', async () => {
  const db = makeD1();
  let batches = 0;
  const batch = db.batch.bind(db);
  db.batch = async (s) => {
    batches++;
    return batch(s);
  };
  await recordCrowds(db, at('COM3', [sighting('PD1A', 'high')]), THU);
  await recordCrowds(db, at('COM3', [sighting('PD1A', 'high')]), THU + 30_000);
  assert.equal(batches, 1, 'the second look costs nothing');
  await recordCrowds(db, at('COM3', [sighting('PD1A', 'high')], THU + 31 * MIN), THU + 31 * MIN);
  assert.equal(batches, 2, 'the next half hour is a new sighting');
  assert.equal(db._db.prepare('SELECT SUM(n) AS n FROM crowd_stats').get().n, 2);
});

test('a full isolate memo keeps the sightings still being looked at', async () => {
  const db = makeD1();
  const sent = [];
  const batch = db.batch.bind(db);
  db.batch = async (s) => {
    sent.push(s.length / 2);
    return batch(s);
  };
  const hot = sighting('PHOT', 'high');
  const many = Array.from({ length: 4999 }, (_, i) => sighting(`P${i}`, 'low'));
  await recordCrowds(db, at('COM3', [hot]), THU);
  await recordCrowds(db, at('COM3', [hot, ...many]), THU);
  await recordCrowds(db, at('COM3', [hot, sighting('PNEW', 'low')]), THU);
  await recordCrowds(db, at('COM3', [hot]), THU);
  assert.deepEqual(sent, [1, 4999, 1], 'the bus seen every time is not sent again');
});

test('a bus is counted once per stop and half hour, however often it is looked at', async () => {
  const db = makeD1();
  await recordCrowds(db, at('COM3', [sighting('PD1A', 'high')]), THU);
  await recordCrowds(db, at('COM3', [sighting('PD1A', 'high')]), THU + 20_000);
  await recordCrowds(db, at('COM3', [sighting('PD2B', 'low'), sighting('PD3C', 'high', 600)]), THU);
  const row = db._db.prepare('SELECT n, packed, daytype FROM crowd_stats').get();
  assert.deepEqual({ ...row }, { n: 2, packed: 1, daytype: 'term' }, "a bus ten minutes out is not the crowd you'd board into");
});

test('risk says nothing until a slot has enough sightings', async () => {
  const db = makeD1();
  for (let i = 0; i < MIN_SAMPLES - 1; i++) await recordCrowds(db, at('COM3', [sighting(`P${i}`, 'high')]), THU);
  assert.equal((await loadCrowdRisk(db, ['COM3'], THU))('D2', 'COM3', THU + MIN), null);
  await recordCrowds(db, at('COM3', [sighting('PLAST', 'low')]), THU);
  const risk = (await loadCrowdRisk(db, ['COM3'], THU + RISK_KEPT_MS))('D2', 'COM3', THU + MIN);
  assert.equal(risk, (MIN_SAMPLES - 1) / MIN_SAMPLES);
});

test('an isolate reads the same stops’ crowds once in five minutes, and again after a read that failed', async () => {
  const db = makeD1();
  let reads = 0;
  let down = true;
  const prepare = db.prepare;
  db.prepare = (sql) => {
    if (!/^SELECT .* FROM crowd_stats/.test(sql)) return prepare(sql);
    reads++;
    if (down) throw new Error('D1_ERROR');
    return prepare(sql);
  };
  for (let i = 0; i < MIN_SAMPLES; i++) await recordCrowds(db, at('COM3', [sighting(`P${i}`, 'high')]), THU);
  const share = async (stops, nowMs) => (await loadCrowdRisk(db, stops, nowMs))('D2', 'COM3', THU + MIN);
  assert.equal(await share(['COM3', 'PGP'], THU), null, 'D1 is down');
  down = false;
  assert.equal(await share(['COM3', 'PGP'], THU), 1, 'the failure was not kept');
  assert.equal(await share(['PGP', 'COM3', 'COM3'], THU + RISK_KEPT_MS - 1), 1);
  assert.equal(reads, 2, 'the same stops in any order');
  await share(['PGP', 'COM3'], THU + RISK_KEPT_MS);
  assert.equal(reads, 3, 'five minutes on');
  await share(['COM3'], THU);
  assert.equal(reads, 4, 'other stops');
  assert.equal(await share(['PGP', 'COM3'], THU + 2 * 86_400_000), null, 'Saturday’s crowds are not Thursday’s');
  assert.equal((await loadCrowdRisk(makeD1(), ['COM3', 'PGP'], THU))('D2', 'COM3', THU + MIN), null, 'nor another database’s');
});

test('day types: teaching weekday, Saturday, Sunday', () => {
  assert.equal(dayType(THU), 'term');
  assert.equal(dayType(THU + 2 * 86_400_000), 'sat');
  assert.equal(dayType(THU + 3 * 86_400_000), 'sun');
});

test('often packed: leave-by aims one bus earlier and says why; off, it only warns', () => {
  const option = {
    stop: { code: 'COM3', name: 'COM 3', lat: 0, lon: 0 },
    svc: 'D2',
    distM: 130,
    walkS: 100,
    hops: 4,
    boardS: 300,
    rideS: 4 * RIDE.secondsPerHop,
    totalS: 300 + 4 * RIDE.secondsPerHop,
    quality: 'live',
    arrival: null,
    fetchedAt: THU,
    fromMs: THU,
    ambiguousBerth: false,
  };
  const base = {
    options: [option],
    candidates: [],
    graph: { stops: [], routes: {}, headwayS: { D2: 600 } },
    byStop: at(
      'COM3',
      [5, 12, 25].map((m) => sighting(`P${m}`, null, m * 60)),
    ),
    walkAllS: null,
    nowMs: THU,
  };
  const risk = (svc, stop, ms) => (ms === THU + 25 * MIN ? 0.8 : 0.1);
  const arriveBy = { atMs: THU + 40 * MIN, venueWalkS: 0 };
  const walk = 100_000 + WALK.boardBufferS * 1000;

  const plain = leaveBy({ ...base, arriveBy });
  assert.equal(Date.parse(plain.at), THU + 25 * MIN - walk);

  const careful = leaveBy({ ...base, arriveBy, crowdRisk: risk });
  assert.equal(Date.parse(careful.at), THU + 12 * MIN - walk);
  assert.equal(careful.note, 'One bus earlier because D2 is often packed at COM 3.');

  const warned = leaveBy({ ...base, arriveBy: { ...arriveBy, fullBusMargin: false }, crowdRisk: risk });
  assert.equal(Date.parse(warned.at), THU + 25 * MIN - walk);
  assert.equal(warned.note, 'D2 may be full at COM 3.');
});

test("a class's full-bus risk is read from D1 while the arrivals are, not after", async () => {
  const db = makeD1();
  const asked = [];
  const prepare = db.prepare;
  db.prepare = (sql) => (asked.push(sql), prepare(sql));
  const env = { ...makeEnv(), DB: db };
  let crowdFirst = null;
  const collect = async (_env, _ctx, codes) => {
    crowdFirst = await until(() => asked.some((q) => /FROM crowd_stats/.test(q)));
    return new Map(codes.map((c) => [c, { code: c, arrivals: [], fetchedAt: THU, stale: false, available: true }]));
  };
  const ctx = makeCtx();
  const input = { lat: null, lon: null, to: 'COM3', originCode: 'PGP', arriveBy: { atMs: THU + 40 * MIN, venueWalkS: 0 }, log: false };
  await answerFor(env, ctx, input, 'CS2030 @ COM1', THU, collect);
  await ctx.settle();
  assert.equal(crowdFirst, true);
});

test('a class with no single bus reads the crowds at every stop its first bus may leave from', async () => {
  const db = makeD1();
  const read = [];
  const prepare = db.prepare;
  db.prepare = (sql) => {
    const s = prepare(sql);
    if (!/FROM crowd_stats/.test(sql)) return s;
    const bind = s.bind.bind(s);
    s.bind = (...args) => (read.push(...args), bind(...args));
    return s;
  };
  const collect = async (_env, _ctx, codes) =>
    new Map(codes.map((c) => [c, { code: c, arrivals: [], fetchedAt: THU, stale: false, available: true }]));
  const ctx = makeCtx();
  const { lat, lon } = indexGraph(GRAPH).byCode.get('AS5');
  const input = { lat, lon, to: 'CG', originCode: null, arriveBy: { atMs: THU + 90 * MIN, venueWalkS: 0 }, log: false };
  const cands = candidateStops(GRAPH, input);
  const origins = planTransfers(GRAPH, input, cands).routes.map((r) => r.origin.code);
  assert.ok(
    origins.some((o) => !cands.some((c) => c.stop.code === o)),
    'a first bus from a stop outside the shortlist',
  );
  await answerFor({ ...makeEnv(), DB: db }, ctx, input, 'GEH1001 @ CG', THU, collect);
  await ctx.settle();
  for (const o of origins) assert.ok(read.includes(o), o);
});
