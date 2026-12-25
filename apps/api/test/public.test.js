import test from 'node:test';
import assert from 'node:assert/strict';

import { installGlobals, makeCtx, makeDurableObjects, makeEnv, makeFetch, FROZEN_NOW, keyed, withApiKey } from './_stubs.mjs';
import { Trip } from '../src/push/tripdo.ts';
import { makeD1, makeEmail } from './_d1.mjs';
import worker from '../src/index.ts';
import { GRAPH, GRAPH_PUBLIC } from '../src/answer/graph.ts';
import { isPublic, publicCodeOf, rideMetres, shuttleCalls, svcName } from '../src/answer/public.ts';
import { boardAt, candidateStops, indexGraph, legRideS, reach, scoreOptions } from '../src/answer/resolve.ts';
import { headwayFor, inService } from '../src/answer/hours.ts';
import { feedFor } from '../src/answer/departures.ts';
import { collectArrivals, mergeFeeds } from '../src/answer/answer.ts';
import { planOfLeave } from '../src/answer/plan.ts';
import { leaveOf } from '../src/answer/trip.ts';
import { leaveBy } from '../src/answer/leave.ts';
import { PUBLIC, RIDE, WALK } from '../src/config.ts';
import pub from '../data/public.json' with { type: 'json' };

const idx = indexGraph(GRAPH_PUBLIC);
const stop = (code) => idx.byCode.get(code);
const key = (e) => ({ ...makeEnv(), LTA_ACCOUNT_KEY: 'test-account-key', ...e });

test('the public graph keeps every shuttle stop and route, and adds the public ones', () => {
  for (const s of GRAPH.stops) assert.ok(idx.byCode.has(s.code), s.code);
  for (const svc of Object.keys(GRAPH.routes)) assert.deepEqual(GRAPH_PUBLIC.routes[svc], GRAPH.routes[svc]);
  const clb = Object.keys(pub.merged).find((k) => pub.merged[k] === 'CLB');
  assert.match(clb ?? '', /^\d{5}$/, 'public.json: no LTA code for Central Library');
  assert.equal(stop('CLB').publicCode, clb);
  assert.equal(publicCodeOf(stop('CLB')), clb);
  assert.equal(shuttleCalls(stop('CLB')), true);
  const krt = pub.stops.find((s) => s.near === 'KRB')?.code;
  assert.ok(krt, 'public.json: no public stop by Kent Ridge Terminal');
  assert.equal(stop(krt).public, true);
  assert.equal(publicCodeOf(stop(krt)), krt);
  assert.equal(shuttleCalls(stop(krt)), false);
  assert.equal(publicCodeOf(stop('PGP')), null);
  assert.equal(GRAPH.public, undefined, 'the plain graph knows nothing of public buses');
  assert.equal(indexGraph(GRAPH).byCode.get('CLB').publicCode, undefined);
});

test('a two-way service is two routes that show as one name; a loop is itself', () => {
  assert.equal(svcName('151/1'), '151');
  assert.equal(svcName('95'), '95');
  assert.equal(svcName('D2'), 'D2');
  assert.ok(isPublic(GRAPH_PUBLIC, '151/1'));
  assert.ok(isPublic(GRAPH_PUBLIC, '95'));
  assert.ok(!isPublic(GRAPH_PUBLIC, 'D2'));
  assert.ok(!isPublic(GRAPH, '95'));
  assert.equal(GRAPH_PUBLIC.public['151/1'].svc, '151');
  assert.ok(GRAPH_PUBLIC.public['95'].operator);
  assert.equal(GRAPH_PUBLIC.public['95'].operator, pub.public['95'].operator);
});

test('ride time on a public bus is the metres along its route, the long way round included', () => {
  const m = rideMetres(idx, '95', 'IT', 'KR-MRT-OPP');
  assert.ok(m > 1_500 && m < 2_000, `${m} m`);
  const round = rideMetres(idx, '95', 'KR-MRT-OPP', 'KR-MRT');
  assert.ok(round > 5_000, `${round} m`);
  const wrap = rideMetres(idx, '95', 'CLB', 'IT');
  const toEnd = rideMetres(idx, '95', 'CLB', '16009');
  const fromStart = rideMetres(idx, '95', '16009', 'IT');
  assert.equal(wrap, toEnd + fromStart);
  assert.equal(rideMetres(idx, '151/1', '16009', 'MUSEUM'), null);
  assert.equal(rideMetres(idx, 'D2', 'PGP', 'UTOWN'), null);
  assert.equal(rideMetres(idx, '95', 'CLB', 'CLB'), 0);
});

const AT_CLB = { lat: 1.296544, lon: 103.772569, to: 'KR-MRT', originCode: null };
const AT_IT = { lat: 1.297204, lon: 103.772688, to: 'KR-MRT', originCode: null };

test('candidates at a shared shelter carry the public leg with its ride time from metres', () => {
  const cands = candidateStops(GRAPH_PUBLIC, AT_IT);
  const it = cands.find((c) => c.stop.code === 'IT');
  const leg = it.legs.find((l) => l.svc === '95');
  assert.ok(leg, '95 goes from IT to KR MRT');
  assert.equal(leg.to.code, 'KR-MRT-OPP');
  assert.ok(leg.crossS > 0);
  const expect = Math.round(rideMetres(idx, '95', 'IT', 'KR-MRT-OPP') / PUBLIC.speedMs);
  assert.equal(leg.rideS, expect);
  const a2 = it.legs.find((l) => l.svc === 'A2');
  assert.ok(a2 && a2.rideS === undefined, 'shuttle legs keep a count of stops, no rideS of their own');
  assert.ok(!candidateStops(GRAPH, AT_IT).some((c) => c.legs.some((l) => l.svc === '95')), 'the plain graph has no 95 anywhere');
});

test("a ride on past a loop's terminal waits there for the next run, a headway", () => {
  const clb = candidateStops(GRAPH_PUBLIC, AT_CLB).find((c) => c.stop.code === 'CLB');
  const bus95 = clb.legs.find((l) => l.svc === '95');
  assert.equal(bus95.rideS, Math.round(rideMetres(idx, '95', 'CLB', 'KR-MRT-OPP') / PUBLIC.speedMs) + GRAPH_PUBLIC.headwayS['95']);
  const a1 = clb.legs.find((l) => l.svc === 'A1');
  assert.equal(a1.rideS, a1.hops * RIDE.secondsPerHop + headwayFor(GRAPH_PUBLIC, 'A1'));
  assert.ok(reach(idx, '96', 'RAFFLES', 'IT').through, '96 round through Clementi');
  assert.ok(!reach(idx, '96', 'IT', 'RAFFLES').through, 'IT to Raffles Hall: the same run');
});

const arrivals = (code, rows, extra = {}) => ({ code, arrivals: rows, fetchedAt: FROZEN_NOW, stale: false, available: true, ...extra });

test('a public bus is the headline only when it clearly beats the free bus; otherwise the alternative', () => {
  const cands = candidateStops(GRAPH_PUBLIC, AT_IT).filter((c) => c.stop.code === 'IT');
  const a2 = cands[0].legs.find((l) => l.svc === 'A2');
  const bus95 = cands[0].legs.find((l) => l.svc === '95');
  const a2Ride = legRideS(a2);
  const close = new Map([
    [
      'IT',
      arrivals('IT', [
        { svc: 'A2', etaS: 300 + legRideS(bus95) - a2Ride + PUBLIC.fareWorthS - 30, crowd: null, plate: 'PA2', berth: null },
        { svc: '95', etaS: 300, crowd: 'low', plate: null, berth: null },
      ]),
    ],
  ]);
  let opts = scoreOptions(GRAPH_PUBLIC, cands, close, FROZEN_NOW);
  assert.equal(opts[0].svc, 'A2');
  assert.equal(opts[1].svc, '95');
  assert.equal(opts[1].paid, true);
  assert.equal(opts[0].paid, undefined);
  const clear = new Map([
    [
      'IT',
      arrivals('IT', [
        { svc: 'A2', etaS: 300 + legRideS(bus95) - a2Ride + PUBLIC.fareWorthS + 30, crowd: null, plate: 'PA2', berth: null },
        { svc: '95', etaS: 300, crowd: 'low', plate: null, berth: null },
      ]),
    ],
  ]);
  opts = scoreOptions(GRAPH_PUBLIC, cands, clear, FROZEN_NOW);
  assert.equal(opts[0].svc, '95');
  assert.equal(opts[0].quality, 'live');
});

test('the same public service from the other stop, the other way, is named by its stop, as a shuttle is', async () => {
  const { buildAnswer } = await import('../src/answer/format.ts');
  const opt = (code, svc, boardS) => ({
    stop: { code, name: code === 'KR-MRT' ? 'Kent Ridge MRT' : 'Opp Kent Ridge MRT', lat: 0, lon: 0 },
    svc,
    paid: true,
    distM: 100,
    walkS: 80,
    hops: 3,
    boardS,
    rideS: 600,
    totalS: boardS + 600,
    quality: 'live',
    arrival: null,
    fetchedAt: FROZEN_NOW,
    fromMs: FROZEN_NOW,
    ambiguousBerth: false,
  });
  const best = opt('KR-MRT', '151/1', 300);
  const alt = opt('KR-MRT-OPP', '151/2', 240);
  const a = buildAnswer({
    options: [best, alt],
    alt,
    fallbackStop: best.stop,
    nearestStop: best.stop,
    destLabel: 'UTown',
    walkAllS: null,
    confidence: 0.9,
    arrivals: [],
    nowMs: FROZEN_NOW,
  });
  assert.match(a.detail, /or Opp KR MRT/);
  assert.ok(!/or 151/.test(a.detail), a.detail);
});

test('a weekday-only public service is not running at weekends, so no time is guessed for it', () => {
  const sunday = Date.parse('2026-10-11T18:00:00+08:00');
  const wednesday = Date.parse('2026-10-07T18:00:00+08:00');
  for (const svc of ['95B', '96A', '96B', '33A', '188e']) {
    assert.equal(GRAPH_PUBLIC.serviceHours[svc].sunday, null, svc);
    assert.equal(inService(GRAPH_PUBLIC, svc, sunday), false, `${svc} on a Sunday`);
  }
  assert.equal(inService(GRAPH_PUBLIC, '95B', wednesday), true, 'and it runs on a weekday evening');
  const board = boardAt(GRAPH_PUBLIC, idx, 'IT', arrivals('IT', []), sunday);
  for (const svc of ['95B', '96A', '96B']) assert.ok(!board.some((r) => r.svc === svc && r.quality === 'scheduled'), svc);
});

test('a timetabled public bus ranks as an estimate, below any live bus', () => {
  const cands = candidateStops(GRAPH_PUBLIC, AT_CLB).filter((c) => c.stop.code === 'CLB');
  const byStop = new Map([
    [
      'CLB',
      arrivals('CLB', [
        { svc: 'A1', etaS: 900, crowd: null, plate: 'PA1', berth: null },
        { svc: '95', etaS: 60, crowd: 'low', plate: null, berth: null, scheduled: true },
      ]),
    ],
  ]);
  const opts = scoreOptions(GRAPH_PUBLIC, cands, byStop, FROZEN_NOW);
  assert.equal(opts[0].svc, 'A1');
  const pub = opts.find((o) => o.svc === '95');
  assert.equal(pub.quality, 'scheduled');
  const board = boardAt(GRAPH_PUBLIC, idx, 'CLB', byStop.get('CLB'), FROZEN_NOW);
  const row = board.find((r) => r.svc === '95');
  assert.deepEqual([row.quality, row.paid, row.etaS], ['scheduled', true, 60]);
  assert.equal(board.find((r) => r.svc === 'A1').paid, undefined);
});

test('a stop board lists the campus buses before the public ones, sooner or not', () => {
  const sa = arrivals('CLB', [
    { svc: 'A1', etaS: 900, crowd: null, plate: 'PA1', berth: null },
    { svc: '95', etaS: 60, crowd: null, plate: 'P95', berth: null },
  ]);
  const board = boardAt(GRAPH_PUBLIC, idx, 'CLB', sa, FROZEN_NOW, { stopped: true });
  const running = board.filter((r) => r.running);
  const firstPaid = running.findIndex((r) => r.paid);
  assert.ok(firstPaid > 0, 'a public bus is on the board, below a campus one');
  assert.ok(
    running.slice(firstPaid).every((r) => r.paid),
    running.map((r) => r.svc).join(' '),
  );
  const stopped = board.filter((r) => !r.running);
  const firstStoppedPaid = stopped.findIndex((r) => r.paid);
  if (firstStoppedPaid >= 0)
    assert.ok(
      stopped.slice(firstStoppedPaid).every((r) => r.paid),
      stopped.map((r) => r.svc).join(' '),
    );
  assert.ok(board.slice(0, running.length).every((r) => r.running));
});

test('two feeds at one shelter keep their own state: one down does not read as the other saying "no bus"', () => {
  const shuttle = arrivals('CLB', [{ svc: 'A1', etaS: 300, crowd: null, plate: 'PA1', berth: null }], { fetchedAt: FROZEN_NOW - 10_000 });
  const merged = mergeFeeds('CLB', FROZEN_NOW, shuttle, null);
  assert.equal(merged.available, true);
  assert.equal(merged.fetchedAt, FROZEN_NOW - 10_000);
  assert.equal(feedFor(merged, false).available, true);
  assert.equal(feedFor(merged, true).available, false);
  assert.equal(feedFor(merged, false).fetchedAt, FROZEN_NOW - 10_000);
  assert.equal(feedFor(shuttle, true), shuttle);
  assert.equal(feedFor(undefined, true), undefined);

  const cands = candidateStops(GRAPH_PUBLIC, AT_CLB).filter((c) => c.stop.code === 'CLB');
  const opts = scoreOptions(GRAPH_PUBLIC, cands, new Map([['CLB', merged]]), FROZEN_NOW);
  assert.equal(opts.find((o) => o.svc === 'A1').quality, 'live');
  assert.equal(opts.find((o) => o.svc === '95').quality, 'unknown', 'the public feed never reached: unknown, not a headway guess');
  const both = mergeFeeds(
    'CLB',
    FROZEN_NOW,
    { ...shuttle, stale: true },
    arrivals('CLB', [{ svc: '95', etaS: 240, crowd: null, plate: null, berth: null }]),
  );
  assert.equal(both.stale, true);
  const o2 = scoreOptions(GRAPH_PUBLIC, cands, new Map([['CLB', both]]), FROZEN_NOW);
  assert.equal(o2.find((o) => o.svc === 'A1').quality, 'stale');
  assert.equal(o2.find((o) => o.svc === '95').quality, 'live');
});

test('collectArrivals asks each stop of the feeds that call there', async () => {
  const fetch = makeFetch({
    byStop: { CLB: [{ name: 'A1', arrivalTime: '5', nextArrivalTime: '15' }] },
    publicStops: {
      16181: [{ ServiceNo: '95', buses: [{ etaS: 240, dest: '16009' }] }],
      16009: [{ ServiceNo: '151', buses: [{ etaS: 120, dest: '64009' }] }],
    },
  });
  installGlobals(fetch, FROZEN_NOW);
  const ctx = makeCtx();
  const byStop = await collectArrivals(key(), ctx, ['CLB', '16009', 'PGP'], FROZEN_NOW, GRAPH_PUBLIC);
  await ctx.settle();
  assert.deepEqual(
    byStop
      .get('CLB')
      .arrivals.map((a) => a.svc)
      .sort(),
    ['95', 'A1', 'A1'],
  );
  assert.ok(byStop.get('CLB').feeds.shuttle.available && byStop.get('CLB').feeds.public.available);
  assert.deepEqual(
    byStop.get('16009').arrivals.map((a) => a.svc),
    ['151/2'],
  );
  assert.equal(byStop.get('16009').feeds, undefined);
  assert.equal(byStop.get('PGP').feeds, undefined);
  assert.equal(fetch.counts.shuttle, 2, 'CLB and PGP');
  assert.equal(fetch.counts.public, 2, 'CLB (as 16181) and 16009');
  const plain = makeFetch({ byStop: {} });
  installGlobals(plain, FROZEN_NOW);
  await collectArrivals(key(), makeCtx(), ['CLB'], FROZEN_NOW);
  assert.equal(plain.counts.public, 0);
});

const BASE = 'https://bus.example.test';

test('/api/next?public=1 names the public bus, says it is one, and marks its leg paid; without it nothing changes', async () => {
  const fetch = makeFetch({
    byStop: { IT: [{ name: 'A2', arrivalTime: '9', nextArrivalTime: '19' }] },
    publicStops: { 16189: [{ ServiceNo: '95', buses: [{ etaS: 90, dest: '16009', load: 'SDA' }] }] },
  });
  installGlobals(fetch, FROZEN_NOW);
  const env = key();
  const ask = async (path) => {
    const ctx = makeCtx();
    const res = await worker.fetch(new Request(BASE + path, keyed()), await withApiKey(env), ctx);
    await ctx.settle();
    return res.json();
  };
  const pub = await ask(`/api/next?lat=${AT_IT.lat}&lon=${AT_IT.lon}&to=KR-MRT&public=1`);
  assert.match(pub.label, /^95 · /);
  assert.match(pub.detail, /public bus/);
  assert.match(pub.detail, /crowding: medium/);
  assert.equal(pub.bus.svc, '95');
  assert.equal(pub.bus.paid, true);
  assert.equal(pub.altBus.svc, 'A2');
  assert.equal(pub.altBus.paid, undefined);
  assert.equal(pub.leave?.svc ?? '95', '95');
  assert.ok(pub.arrivals.every((a) => !a.svc.includes('/')));
  const plain = await ask(`/api/next?lat=${AT_IT.lat}&lon=${AT_IT.lon}&to=KR-MRT`);
  assert.match(plain.label, /^A2 · /);
  assert.ok(!plain.detail.includes('public bus'));
  assert.equal(plain.bus.paid, undefined);
});

test('/api/arrivals lists public buses at a public stop, and at a shared shelter only when asked', async () => {
  const fetch = makeFetch({
    byStop: { CLB: [{ name: 'A1', arrivalTime: '5', nextArrivalTime: '15' }] },
    publicStops: {
      16181: [{ ServiceNo: '95', buses: [{ etaS: 240, dest: '16009' }] }],
      16009: [
        {
          ServiceNo: '151',
          buses: [
            { etaS: 120, dest: '64009' },
            { etaS: 900, dest: '64009', monitored: false },
          ],
        },
      ],
    },
  });
  installGlobals(fetch, FROZEN_NOW);
  const env = key();
  const ask = async (path) => {
    const ctx = makeCtx();
    const res = await worker.fetch(new Request(BASE + path, keyed()), await withApiKey(env), ctx);
    await ctx.settle();
    return [res.status, await res.json()];
  };
  const [s1, own] = await ask('/api/arrivals?stop=16009');
  assert.equal(s1, 200);
  assert.equal(own.stop.name, 'Kent Ridge Ter');
  assert.deepEqual(
    own.board.filter((r) => r.svc === '151').map((r) => [r.etaS, r.quality, r.paid]),
    [
      [120, 'live', true],
      [null, 'scheduled', true],
    ],
  );
  const [, shared] = await ask('/api/arrivals?stop=CLB&public=1');
  assert.deepEqual(
    shared.board
      .map((r) => r.svc)
      .filter((s) => s === '95' || s === 'A1')
      .sort(),
    ['95', 'A1'],
  );
  const [, plain] = await ask('/api/arrivals?stop=CLB');
  assert.ok(!plain.board.some((r) => r.svc === '95'));
  const [s4] = await ask('/api/arrivals?stop=99999');
  assert.equal(s4, 400);
});

test('an account with publicBuses on gets public buses on /me/next and /me/nearby; the default does not', async () => {
  const fetch = makeFetch({
    byStop: { IT: [{ name: 'A2', arrivalTime: '9', nextArrivalTime: '19' }], CLB: [], 'YIH-OPP': [] },
    publicStops: {
      16189: [
        { ServiceNo: '95', buses: [{ etaS: 90, dest: '16009' }] },
        { ServiceNo: '151', buses: [{ etaS: 200, dest: '64009' }] },
      ],
    },
  });
  installGlobals(fetch, FROZEN_NOW);
  const env = { ...key(), DB: makeD1(), EMAIL: makeEmail(), EMAIL_FROM: 'x@example.test' };
  const call = async (path, init = {}) => {
    const ctx = makeCtx();
    const res = await worker.fetch(new Request(BASE + path, init), env, ctx);
    await ctx.settle();
    return res;
  };
  await call('/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'you@u.nus.edu' }),
  });
  const verify = await call('/auth/verify', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: `t=${env.EMAIL.lastToken()}`,
  });
  const cookie = verify.headers.get('set-cookie').split(';')[0];
  const put = async (profile) =>
    call('/api/me/profile', { method: 'PUT', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(profile) });
  const get = (path) => call(path, { headers: { cookie } }).then((r) => r.json());
  const places = [{ key: 'mrt', label: 'KR MRT', to: 'KR-MRT' }];

  assert.equal((await put({ home: { stops: ['PGP'] }, places, publicBuses: 'yes' })).status, 400);
  assert.equal((await put({ home: { stops: ['PGP'] }, places })).status, 200);
  const off = await get(`/api/me/next?place=mrt&lat=${AT_IT.lat}&lon=${AT_IT.lon}`);
  assert.match(off.label, /^A2 · /);
  assert.equal((await get('/api/me/profile')).publicBuses, false);

  assert.equal((await put({ home: { stops: ['PGP'] }, places, publicBuses: true })).status, 200);
  assert.equal((await get('/api/me/profile')).publicBuses, true);
  const on = await get(`/api/me/next?place=mrt&lat=${AT_IT.lat}&lon=${AT_IT.lon}`);
  assert.match(on.label, /^95 · /);
  assert.equal(on.bus.paid, true);
  assert.equal(on.card.journey.bus.svc, '95');
  assert.equal(on.card.journey.bus.paid, true);
  assert.equal(on.card.journey.backup.svc, 'A2');
  assert.equal(on.card.journey.backup.paid, undefined);
  assert.match(on.card.leaveVia, /\b95 \(\$\) at /);
  const nearby = await get(`/api/me/nearby?lat=${AT_IT.lat}&lon=${AT_IT.lon}`);
  const it = nearby.stops.find((s) => s.stop.code === 'IT');
  const row = it.board.find((r) => r.svc === '95');
  assert.deepEqual([row.etaS, row.paid, row.color], [90, true, null]);
  assert.ok(nearby.stops.length <= WALK.maxCandidates + 1);
});

test('a live public bus does not outrank a free bus with only a headway guess unless the fare is worth it', () => {
  const cands = candidateStops(GRAPH_PUBLIC, AT_IT).filter((c) => c.stop.code === 'IT');
  const byStop = new Map([['IT', arrivals('IT', [{ svc: '95', etaS: 180, crowd: null, plate: null, berth: null }])]]);
  const opts = scoreOptions(GRAPH_PUBLIC, cands, byStop, FROZEN_NOW);
  const a2 = opts.find((o) => o.svc === 'A2');
  const bus95 = opts.find((o) => o.svc === '95');
  assert.equal(a2.quality, 'scheduled');
  assert.equal(bus95.quality, 'live');
  const costA2 = a2.totalS;
  const cost95 = bus95.totalS + PUBLIC.fareWorthS;
  assert.equal(opts[0].svc, costA2 <= cost95 ? 'A2' : '95');
  const soon = new Map([['IT', arrivals('IT', [{ svc: '95', etaS: 30, crowd: null, plate: null, berth: null }])]]);
  const o2 = scoreOptions(GRAPH_PUBLIC, cands, soon, FROZEN_NOW);
  assert.equal(o2[0].svc, o2.find((o) => o.svc === '95').totalS + PUBLIC.fareWorthS < costA2 ? '95' : 'A2');
});

test('turning public buses on never crowds a shuttle stop out of the candidates', () => {
  const here = { lat: 1.2947, lon: 103.7707, to: 'UTOWN', originCode: null };
  const plain = candidateStops(GRAPH, here).map((c) => c.stop.code);
  const withPub = candidateStops(GRAPH_PUBLIC, here).map((c) => c.stop.code);
  for (const code of plain) assert.ok(withPub.includes(code), `${code} lost`);
  assert.ok(withPub.filter((c) => idx.byCode.get(c).public).length <= 1, 'at most one public-only stop joins them');
  assert.ok(withPub.length <= plain.length + 1);
});

test('a kept plan for a public bus keeps its fare mark and its route', () => {
  const cands = candidateStops(GRAPH_PUBLIC, { lat: 1.293619, lon: 103.771475, to: 'IT', originCode: null }).filter(
    (c) => c.stop.code === '16009',
  );
  assert.ok(cands.length, 'Kent Ridge Terminal public stop is a candidate');
  const byStop = new Map([['16009', arrivals('16009', [{ svc: '151/2', etaS: 240, crowd: null, plate: null, berth: null }])]]);
  const opts = scoreOptions(GRAPH_PUBLIC, cands, byStop, FROZEN_NOW);
  const leave = leaveBy({
    options: opts,
    candidates: cands,
    byStop,
    graph: GRAPH_PUBLIC,
    arriveBy: null,
    walkAllS: null,
    nowMs: FROZEN_NOW - 600_000,
  });
  assert.equal(leave.svc, '151');
  assert.equal(leave.paid, true);
  assert.equal(leave.route, '151/2');
  const plan = planOfLeave(leave, true, 'IT');
  assert.equal(plan.paid, true);
  assert.equal(plan.route, '151/2');
  const again = leaveOf(plan);
  assert.equal(again.paid, true);
  assert.equal(again.route, '151/2');
});

test('"On it" for a public bus keeps its fare mark and route, so the ride is followed on its own route and feed', async () => {
  const publicStops = { 16189: [{ ServiceNo: '95', buses: [{ etaS: 90, dest: '16009' }] }] };
  const fetch = makeFetch({ byStop: { IT: [{ name: 'A2', arrivalTime: '9', nextArrivalTime: '19' }] }, publicStops });
  installGlobals(fetch, FROZEN_NOW);
  const env = { ...key(), DB: makeD1(), EMAIL: makeEmail(), EMAIL_FROM: 'x@example.test', TRIPS: makeDurableObjects(Trip) };
  const call = async (path, init = {}) => {
    const ctx = makeCtx();
    const res = await worker.fetch(new Request(BASE + path, init), env, ctx);
    await ctx.settle();
    return res;
  };
  const json = { 'content-type': 'application/json' };
  await call('/api/auth/login', { method: 'POST', headers: json, body: JSON.stringify({ email: 'you@u.nus.edu' }) });
  const verify = await call('/auth/verify', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: `t=${env.EMAIL.lastToken()}`,
  });
  const cookie = verify.headers.get('set-cookie').split(';')[0];
  const manual = [{ day: 4, arriveByMin: 560, endMin: 620, to: 'KR-MRT', label: 'Lunch @ KR MRT', venue: '' }];
  const profile = { home: { stops: ['PGP'] }, manual, publicBuses: true };
  assert.equal((await call('/api/me/profile', { method: 'PUT', headers: { cookie, ...json }, body: JSON.stringify(profile) })).status, 200);
  const q = `?lat=${AT_IT.lat}&lon=${AT_IT.lon}`;
  const before = await call(`/api/me/next${q}`, { headers: { cookie } }).then((r) => r.json());
  assert.equal(before.leave.svc, '95');
  assert.equal(before.leave.paid, true);
  const on = await call(`/api/me/signal${q}`, {
    method: 'POST',
    headers: { cookie, ...json },
    body: JSON.stringify({ kind: 'boarded', lat: AT_IT.lat, lon: AT_IT.lon }),
  }).then((r) => r.json());
  assert.equal(on.card.phase, 'riding');
  assert.equal(on.card.ride?.svc, '95');
  assert.deepEqual([on.card.ride.stops[0].code, on.card.ride.stops.at(-1).code], ['IT', 'KR-MRT-OPP']);

  publicStops[18339] = [{ ServiceNo: '95', buses: [{ etaS: 600, dest: '16009' }] }];
  installGlobals(fetch, FROZEN_NOW + 8 * 60_000);
  const after = await call('/api/me/next', { headers: { cookie } }).then((r) => r.json());
  assert.equal(after.card.phase, 'riding');
  assert.equal(after.arriveAt, '2026-08-27T01:10:00Z');
});

test('the way home on a public bus is warned of its last bus, as a shuttle is', async () => {
  const late = FROZEN_NOW + (14 * 60 + 10) * 60_000;
  const fetch = makeFetch({ byStop: {}, publicStops: { 16189: [{ ServiceNo: '95', buses: [{ etaS: 180, dest: '16009' }] }] } });
  installGlobals(fetch, late);
  const env = { ...key(), DB: makeD1(), EMAIL: makeEmail(), EMAIL_FROM: 'x@example.test' };
  const call = async (path, init = {}) => {
    const ctx = makeCtx();
    const res = await worker.fetch(new Request(BASE + path, init), env, ctx);
    await ctx.settle();
    return res;
  };
  const json = { 'content-type': 'application/json' };
  await call('/api/auth/login', { method: 'POST', headers: json, body: JSON.stringify({ email: 'you@u.nus.edu' }) });
  const verify = await call('/auth/verify', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: `t=${env.EMAIL.lastToken()}`,
  });
  const cookie = verify.headers.get('set-cookie').split(';')[0];
  const profile = { home: { stops: ['KR-MRT'] }, publicBuses: true };
  assert.equal((await call('/api/me/profile', { method: 'PUT', headers: { cookie, ...json }, body: JSON.stringify(profile) })).status, 200);
  const next = await call(`/api/me/next?lat=${AT_IT.lat}&lon=${AT_IT.lon}`, { headers: { cookie } }).then((r) => r.json());
  assert.equal(next.dest.why, 'home');
  assert.equal(next.leave.svc, '95');
  assert.equal(next.leave.paid, true);
  assert.equal(inService(GRAPH_PUBLIC, '95', late + 19 * 60_000), true);
  assert.equal(inService(GRAPH_PUBLIC, '95', late + 20 * 60_000), false);
  assert.equal(next.warning, 'Last 95 from IT in 20 min');
  assert.equal(next.card.warning, next.warning);
  const zh = await call(`/api/me/next?lang=zh&lat=${AT_IT.lat}&lon=${AT_IT.lon}`, { headers: { cookie } }).then((r) => r.json());
  assert.equal(zh.warning, 'IT 的末班 95 还有 20 分钟');

  const earlier = FROZEN_NOW + (13 * 60 + 35) * 60_000;
  installGlobals(makeFetch({ byStop: {}, publicStops: { 16189: [{ ServiceNo: '151', buses: [{ etaS: 180, dest: '64009' }] }] } }), earlier);
  const twoWay = { home: { stops: ['CG'] }, publicBuses: true };
  assert.equal((await call('/api/me/profile', { method: 'PUT', headers: { cookie, ...json }, body: JSON.stringify(twoWay) })).status, 200);
  const cg = await call(`/api/me/next?lat=${AT_IT.lat}&lon=${AT_IT.lon}`, { headers: { cookie } }).then((r) => r.json());
  assert.deepEqual([cg.leave.svc, cg.leave.route], ['151', '151/2']);
  assert.equal(pub.serviceHours['151/2'].weekday[1], '23:00');
  assert.equal(cg.warning, 'Last 151 from IT in 25 min');
});
