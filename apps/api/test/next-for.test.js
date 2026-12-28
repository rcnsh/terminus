import test from 'node:test';
import assert from 'node:assert/strict';
import { lastBusWarning, nextFor, rideToday } from '../src/answer/next.ts';
import { DEFAULT_PROFILE } from '../src/timetable/profile.ts';
import { NO_PREFS } from '../src/accounts/outcomes.ts';
import { answerFor } from '../src/answer/answer.ts';
import { GRAPH } from '../src/answer/graph.ts';
import { indexGraph } from '../src/answer/resolve.ts';
import { LABEL_MAX } from '../src/config.ts';
import { withLang } from '../src/i18n.ts';

const NOW = Date.parse('2026-08-27T02:00:00Z');
const asked = [];
const collect = async (_env, _ctx, codes, at) => {
  asked.push(...codes);
  const arrivals = [{ svc: 'D2', etaS: 240, crowd: null, plate: null, berth: null }];
  return new Map(codes.map((code) => [code, { code, arrivals, fetchedAt: at, stale: false, available: true }]));
};
const deps = { collectArrivals: collect, answerFor: (e, c, i, l, n) => answerFor(e, c, { ...i, log: false }, l, n, collect) };
const ctx = { waitUntil() {}, passThroughOnException() {} };
const rider = (profile) => ({ userId: 'u1', profile: { ...DEFAULT_PROFILE, ...profile }, day: null, prefs: NO_PREFS });

test('a favourite asked for is answered from where you are, in the ask clock, and changes nothing', async () => {
  const r = rider({ places: [{ key: 'utown', label: 'UTown', to: 'UTOWN' }] });
  const ask = { at: { lat: 1.2966, lon: 103.7764 }, place: 'utown', to: null, h12: true };
  const { body, trip, update } = await nextFor({}, ctx, deps, r, ask, NOW);
  assert.equal(body.dest?.to, 'UTOWN');
  assert.equal(trip.key, null, 'an asked-for trip is not tracked');
  assert.deepEqual(update, {});
  assert.equal(body.refreshAt, undefined, 'a place never changes by itself');
  assert.ok(asked.length > 0, 'its stops were read through the deps');
  assert.match(JSON.stringify(body.card), /[ap]m/i, '12-hour, as the ask said');
});

const NOWHERE = { lat: null, lon: null };
const at = (hhmm) => Date.parse(`2026-08-27T${hhmm}:00+08:00`);
const classAt = (arriveByMin, over = {}) => ({
  day: 4,
  arriveByMin,
  endMin: arriveByMin + 60,
  to: 'UTOWN',
  label: 'GEA1000 @ UTown',
  venue: '',
  ...over,
});
const next = async (r, ask, nowMs, d = deps) => (await nextFor({}, ctx, d, r, { place: null, to: null, h12: false, ...ask }, nowMs)).body;
const { lat, lon } = indexGraph(GRAPH).byCode.get('RAFFLES');
const RAFFLES = { lat, lon };

test('at midday, somewhere no bus goes is not called the end of service', async () => {
  const ask = { at: RAFFLES, to: 'SDE3-OPP' };
  const a = await next(rider({}), ask, at('12:00'));
  assert.equal(a.quality, 'ended');
  assert.match(a.label, /^No bus · walk \d+ min$/);
  assert.match(a.detail, /^No bus goes there · \d+ min walk to /);
  assert.equal(a.foot.why, 'No bus goes there from here');
  assert.equal(a.card.journey.why, 'No bus goes there from here');
  const z = await withLang('zh', () => next(rider({}), ask, at('12:00')));
  assert.equal(z.foot.why, '这里没有巴士前往目的地');
  assert.match(z.detail, /^没有巴士前往 · 步行/);
});

test('late at night a place buses do go to still says services have ended', async () => {
  const a = await next(rider({}), { at: RAFFLES, to: 'KR-MRT' }, at('03:00'));
  assert.equal(a.foot.why, 'Services ended for the night');
  assert.match(a.detail, /^Services ended · /);
});

test('walking straight to a class, the timing is the walk itself', async () => {
  const near = { lat: 1.2966, lon: 103.7724 };
  const r = rider({ manual: [classAt(660, { to: 'COM3', label: 'CS2030 @ COM1', venue: 'COM1' })] });
  const a = await next(r, { at: near }, at('10:00'));
  assert.ok(a.foot, 'a walk');
  assert.ok(a.foot.s > 45);
  assert.equal(Date.parse(a.timing.reachAt), at('10:00') + a.foot.s * 1000);
  assert.equal(a.timing.status, 'on-time');
});

test('in a class with a long name, the label keeps to its limit and the detail follows', async () => {
  const label = 'A seminar on the history of buses in Singapore, week by week';
  assert.equal(label.length, 60);
  const manual = [classAt(570, { endMin: 660, label })];
  for (const place of [undefined, true]) {
    const r = rider({ manual: [{ ...manual[0], ...(place ? { place } : {}) }] });
    const boarded = {
      svc: 'D2',
      stop: 'PGP',
      stopCode: 'PGP',
      board: '2026-08-27T01:15:00Z',
      arrive: '2026-08-27T01:25:00Z',
      alightCode: 'UTOWN',
    };
    const day = { date: '2026-08-27', trips: { '4:570:UTOWN': { kind: 'boarded', at: at('09:15'), boarded } } };
    const { body } = await nextFor({}, ctx, deps, { ...r, day }, { at: NOWHERE, place: null, to: null, h12: false }, at('09:40'));
    assert.equal(body.arrived, true);
    assert.equal(body.label.length, LABEL_MAX, body.label);
    assert.equal(body.dest.label, label);
  }
});

test('waiting for a second bus with no live time, a bus due any second is "~1 min", never "~now"', async () => {
  const change = {
    svc: 'P',
    stop: 'Kent Vale',
    stopCode: 'KV',
    board: '2026-08-27T01:30:20Z',
    arrive: '2026-08-27T01:45:00Z',
    alightCode: 'UTOWN',
    rideS: 880,
    estimated: true,
  };
  const boarded = {
    svc: 'K',
    stop: 'PGP',
    stopCode: 'PGP',
    board: '2026-08-27T01:10:00Z',
    arrive: '2026-08-27T01:25:00Z',
    alightCode: 'KV',
    change,
  };
  const day = { date: '2026-08-27', trips: { '4:600:UTOWN': { kind: 'boarded', at: at('09:10'), boarded } } };
  const r = { ...rider({ manual: [classAt(600)] }), day };
  const a = await next(r, { at: NOWHERE }, at('09:30'));
  assert.equal(a.card.phase, 'waiting');
  assert.equal(a.label, 'P · ~1 min');
});

test('early for a class the heading still calls it the next class, and once it starts it does not', async () => {
  const boarded = {
    svc: 'D2',
    stop: 'PGP',
    stopCode: 'PGP',
    board: '2026-08-27T01:15:00Z',
    arrive: '2026-08-27T01:25:00Z',
    alightCode: 'UTOWN',
  };
  const day = { date: '2026-08-27', trips: { '4:600:UTOWN': { kind: 'boarded', at: at('09:15'), boarded } } };
  const r = { ...rider({ manual: [classAt(600)] }), day };
  const early = await next(r, { at: NOWHERE }, at('09:40'));
  assert.equal(early.label, "You're there");
  assert.equal(early.card.heading, 'Next class · GEA1000 @ UTown');
  assert.equal('beforeClass' in early, false);
  const started = await next(r, { at: NOWHERE }, at('10:05'));
  assert.equal(started.label, 'In GEA1000 @ UTown');
  assert.equal(started.card.heading, 'GEA1000 @ UTown');
});

test('the last-bus warning on two buses names the one that stops first', () => {
  const leg = (svc, stop) => ({ svc, stop, stopCode: 'x', rideS: 300, estimated: false });
  const warned = (first, second, hhmm) => {
    const bus = { ...leg(first, 'Kent Vale'), change: { ...leg(second, 'UHC'), from: 'UHC', fromCode: 'x' } };
    return lastBusWarning({ leave: null, bus }, at(hhmm));
  };
  assert.equal(warned('K', 'D2', '22:40'), 'Last D2 from UHC in 20 min', 'the K runs until 23:04');
  assert.equal(warned('D2', 'K', '22:40'), 'Last D2 from Kent Vale in 20 min');
  assert.equal(warned('K', 'P', '17:00'), 'Last P from UHC in 25 min', 'the K is hours from its last');
  assert.equal(warned('K', 'D2', '21:00'), null);
});

test('the arrival in the timing is marked by its own bus, not by the one to leave for', async () => {
  const collectLive = async (_env, _ctx, codes, ms) =>
    new Map(
      codes.map((code) => [
        code,
        {
          code,
          arrivals: [{ svc: 'D2', etaS: 600, crowd: null, plate: null, berth: null }],
          fetchedAt: ms,
          stale: false,
          available: true,
        },
      ]),
    );
  const live = {
    collectArrivals: collectLive,
    answerFor: (e, c, i, l, n) => answerFor(e, c, { ...i, log: false }, l, n, collectLive),
  };
  const r = rider({ home: { stops: ['PGP'] }, manual: [classAt(660)] });
  const a = await next(r, { at: NOWHERE }, at('09:00'), live);
  assert.equal(a.leave.estimated, true);
  assert.equal(a.bus.estimated, false);
  assert.match(a.timing.text, /^Arrive \d\d:\d\d · /);
});

test('Today’s ride keeps the saved bus, as an estimate, when its board cannot be read', async (t) => {
  const said = t.mock.method(console, 'error', () => {});
  const down = {
    ...deps,
    collectArrivals: async () => {
      throw new Error('down');
    },
  };
  const ride = {
    svc: 'D2',
    stop: 'PGP',
    stopCode: 'PGP',
    board: null,
    arrive: '2026-08-27T02:10:00Z',
    alightCode: 'UTOWN',
    plate: 'SBS1A',
  };
  assert.deepEqual(await rideToday({}, ctx, down, ride, NOWHERE, NOW), { phase: 'riding', b: ride, live: false });
  assert.equal(said.mock.callCount(), 1);
});

test('at the stop for a bus known only by its headway, the card is about that bus though walking is now quicker', async () => {
  const now = at('12:05');
  const stop = indexGraph(GRAPH).byCode.get('UTOWN');
  const walking = {
    ...deps,
    answerFor: async () => ({
      label: 'Walk 5 min',
      detail: 'on foot to Home',
      alt: 'D2 · 9 min',
      stop: { code: 'UTOWN', name: 'UTown', confidence: 0.9 },
      quality: 'scheduled',
      asOf: new Date(now).toISOString(),
      arrivals: [],
      departsAt: null,
      arriveAt: new Date(now + 300_000).toISOString(),
      foot: { s: 300, why: 'D2 would be 20 min' },
      leave: null,
    }),
  };
  const plan = {
    svc: 'D2',
    stop: 'UTown',
    stopCode: 'UTOWN',
    board: '2026-08-27T04:04:00Z',
    latest: '2026-08-27T04:09:00Z',
    arrive: '2026-08-27T04:20:00Z',
    located: true,
    estimated: true,
    alightCode: 'PGP',
    walkS: 0,
    rideS: 960,
  };
  const day = { date: '2026-08-27', trips: { '4:660:UTOWN': { kind: 'arrived', at: at('11:00') } }, plans: { 'home:720': plan } };
  const r = { ...rider({ home: { stops: ['PGP'] }, manual: [classAt(660)] }), day };
  const a = await next(r, { at: { lat: stop.lat, lon: stop.lon } }, now, walking);
  assert.equal(a.card.phase, 'waiting');
  assert.equal(a.label, 'D2 · ~1 min');
  assert.equal(a.detail, 'UTown · arrive ~12:20 · estimated');
  assert.deepEqual([a.departsAt, a.arriveAt, a.foot, a.alt], [plan.board, plan.arrive, undefined, null]);
  assert.equal(a.card.title, 'D2 · ~12:04');
  assert.equal(a.card.line, 'D2 ~12:04 at UTown');
  assert.equal(a.card.journey.bus.svc, 'D2');
  assert.equal(a.card.journey.arrive, '~12:20');
});
