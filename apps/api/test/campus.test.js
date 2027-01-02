import test from 'node:test';
import assert from 'node:assert/strict';

import graphJson from './fixtures/graph.json' with { type: 'json' };
import realGraph from '../data/stops.json' with { type: 'json' };
import venuesJson from '../data/venues.json' with { type: 'json' };
import roomsJson from '../data/rooms.json' with { type: 'json' };
import com3 from './fixtures/connectx-ShuttleService-COM3.json' with { type: 'json' };

import { buildCampusMap, buildDestinations, friendlyLabel, ROUTE_COLORS, shapeFor } from '../src/map/campus.ts';
import { boardAsOf, boardAt, indexGraph, markNext, towardsFrom } from '../src/answer/resolve.ts';
import { serviceResumesAt, stoppedReason } from '../src/answer/hours.ts';
import { beforeOpening, FIRST_BUS_LEAD_S } from '../src/answer/departures.ts';
import { normalize } from '../src/feeds/fms.ts';
import { GRAPH as REAL, GRAPH_PUBLIC } from '../src/answer/graph.ts';
import { haversineM } from '../src/geo.ts';
import { withLang } from '../src/i18n.ts';
import { landmark } from '../src/answer/landmarks.ts';
import { venueAt, venueStops, venueToStop } from '../src/timetable/nusmods.ts';

const GRAPH = graphJson;

test('buildCampusMap lists every stop where it is', () => {
  const at = ({ code, lat, lon }) => [code, lat, lon];
  assert.deepEqual(buildCampusMap(realGraph).stops.map(at), realGraph.stops.map(at));
});

test('buildCampusMap flags the real off-campus outliers, not the dense cluster', () => {
  const map = buildCampusMap(realGraph);
  const byCode = new Map(map.stops.map((s) => [s.code, s]));
  for (const code of ['BG-MRT', 'OTH', 'CG']) {
    assert.equal(
      byCode.get(code)?.core,
      false,
      `${code}, ~5 km out on P's excursion to Botanic Gardens MRT, is an off-campus outlier the map does not shrink to fit`,
    );
  }
  const mid = (xs) => xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)];
  const centre = { lat: mid(realGraph.stops.map((s) => s.lat)), lon: mid(realGraph.stops.map((s) => s.lon)) };
  const near = map.stops.filter((s) => haversineM(centre.lat, centre.lon, s.lat, s.lon) < 2_000);
  assert.ok(near.length >= 20, `only ${near.length} stops within 2 km of ${centre.lat}, ${centre.lon}`);
  for (const s of near) assert.equal(s.core, true, `${s.code} is on campus and stays on the map`);
});

test('buildCampusMap drops the closing repeat of a loop route so the polyline has no zero-length segment', () => {
  const map = buildCampusMap(realGraph);
  assert.ok(
    Object.values(map.routes).some((r) => r.loop),
    'no loop to check',
  );
  for (const [svc, seq] of Object.entries(realGraph.routes)) {
    if (map.routes[svc].loop) {
      assert.notEqual(seq[0], map.routes[svc].seq.at(-1), `${svc}: loop-closing repeat was not dropped`);
    }
  }
});

test("each line is worded once, by its stops' plate names, each name kept on one line, in both languages", () => {
  const nb = (t) => t.replaceAll('\u00a0', ' ');
  const { routes } = buildCampusMap(REAL);
  assert.equal(nb(routes.A1.name), 'Loop from KR Bus Ter');
  assert.equal(nb(routes.A1.via), 'via AS 5, PGP, KR MRT');
  assert.equal(nb(routes.R1.name), 'Kent Vale to PGP');
  assert.equal(nb(routes.P.via), 'via BG MRT, KR MRT, UTown');
  assert.ok(!routes.P.via.includes('BG MRT'), 'no ordinary space inside a stop name');
  withLang('zh', () => {
    const zh = buildCampusMap(REAL).routes;
    assert.equal(nb(zh.A1.name), 'KR Bus Ter 环线');
    assert.equal(nb(zh.A1.via), '经 AS 5、PGP、KR MRT');
  });
});

test('every route gets a distinct, defined color', () => {
  const map = buildCampusMap(realGraph);
  const colors = new Set();
  for (const svc of Object.keys(realGraph.routes)) {
    const c = map.routes[svc].color;
    assert.ok(c, `${svc} has no color`);
    colors.add(c);
  }
  assert.equal(colors.size, Object.keys(realGraph.routes).length, 'two routes share a color');
  assert.deepEqual(new Set(Object.keys(ROUTE_COLORS)), new Set(Object.keys(realGraph.routes)));
});

test('friendlyLabel: curated landmarks resolve, mechanical faculty/LT patterns resolve, unknown codes stay null', () => {
  assert.equal(friendlyLabel('utown'), 'University Town', 'case-insensitive');
  assert.equal(friendlyLabel('COM1'), 'School of Computing (COM1)');
  assert.equal(friendlyLabel('LT27'), 'Lecture Theatre 27');
  assert.equal(friendlyLabel('AS5'), 'Faculty of Arts & Social Sciences (AS5)');
  assert.equal(friendlyLabel('E2A'), 'Faculty of Engineering (E2A)');
  assert.equal(friendlyLabel('PGPR14'), null, 'a residence-hall room block is not guessed');
  assert.equal(friendlyLabel('S10CTN'), null, 'a suffixed room code is not mistaken for a faculty block');
  assert.equal(friendlyLabel('S1A'), 'Faculty of Science (S1A)');
  assert.equal(friendlyLabel('S2S'), null, 'the building beside Yusof Ishak House is not one of the science blocks');
  assert.ok(!buildDestinations(realGraph).some((d) => d.code === 'S2S'));
});

test('the search list has no junk: no internal ids, bare room numbers or unnamed codes', () => {
  const dest = buildDestinations(realGraph);
  assert.ok(dest.filter((d) => d.kind === 'building').length > 20, 'buildings are listed');
  for (const d of dest) {
    assert.ok(!/^\d+$/.test(d.code), `bare number ${d.code}`);
    if (d.kind === 'building') assert.notEqual(d.label, d.code, `${d.code} has no name`);
  }
  assert.ok(venuesJson.venues['1770998002592394'], 'junk stays in the import lookup table');
  assert.ok(!dest.some((d) => d.code === '1770998002592394'), 'but is never listed');
  const lt27 = dest.find((d) => d.code === 'LT27');
  assert.ok(lt27, 'lecture theatres are searchable');
  const room = dest.find((d) => d.kind === 'room' && d.label !== d.code);
  assert.ok(room, 'rooms carry their NUSMods names');
  assert.ok(dest.filter((d) => d.kind !== 'stop').every((d) => Number.isFinite(d.walkM)));
  const buildings = dest.filter((d) => d.kind === 'building').map((d) => `${d.label}|${d.stopCode}`);
  assert.equal(new Set(buildings).size, buildings.length, 'one entry per building');
});

test('nicknames: faculty short names and the obvious ones', () => {
  const dest = buildDestinations(realGraph);
  const has = (code, alias) => assert.ok(dest.find((d) => d.code === code)?.aliases?.includes(alias), `${code} ~ ${alias}`);
  has('COM1', 'soc');
  has('AS5', 'fass');
  has('KR-MRT', 'mrt');
  has('CLB', 'library');
});

test('boardAt: live etas sort first, an ended service is dropped, an unreachable feed is unknown not silent', () => {
  const idx = indexGraph(GRAPH);
  const stopCode = 'COM3';
  const nowMs = Date.parse('2026-03-02T05:00:00Z');

  const sa = {
    code: stopCode,
    arrivals: [
      { svc: 'D2', etaS: 240, crowd: null, plate: 'PA1', berth: `${stopCode}-D2-S` },
      { svc: 'D1', etaS: null, crowd: null, plate: null, berth: null },
    ],
    fetchedAt: nowMs,
    stale: false,
    available: true,
  };

  const rows = boardAt(GRAPH, idx, stopCode, sa, nowMs);
  const bySvc = new Map(rows.map((r) => [r.svc, r]));

  assert.equal(bySvc.get('D2').quality, 'live');
  assert.equal(bySvc.get('D2').etaS, 240);
  assert.equal(bySvc.get('D1').quality, 'scheduled', 'D1 answered with nothing boardable: a headway guess, not a live time');
  assert.equal(bySvc.get('D1').etaS, null);
  assert.equal(rows[0].svc, 'D2', 'live sorts ahead of scheduled, whatever the name');
});

test('boardAt: the buses after the next one come in later, soonest first, each keeping its own quality', () => {
  const idx = indexGraph(GRAPH);
  const nowMs = Date.parse('2026-03-02T05:00:00Z');
  const sa = {
    code: 'COM3',
    arrivals: [
      { svc: 'D2', etaS: 900, crowd: null, plate: 'PA2', berth: 'COM3-D2-S', scheduled: true },
      { svc: 'D2', etaS: 240, crowd: null, plate: 'PA1', berth: 'COM3-D2-S' },
      { svc: 'D2', etaS: 60, crowd: null, plate: 'PA0', berth: 'COM3-D2-E', ends: true },
      { svc: 'D1', etaS: 120, crowd: null, plate: 'PB1', berth: null },
    ],
    fetchedAt: nowMs,
    stale: true,
    available: true,
  };
  const bySvc = new Map(boardAt(GRAPH, idx, 'COM3', sa, nowMs).map((r) => [r.svc, r]));
  assert.equal(bySvc.get('D2').etaS, 240, 'a run ending here is not a bus you can board, now or later');
  assert.deepEqual(bySvc.get('D2').later, [{ etaS: 900, quality: 'scheduled', eta: '~15 min' }]);
  assert.deepEqual(bySvc.get('D1').later, []);
});

test('boardAt: an old answer counts from now, its gone buses dropped, and boardAsOf says how old', () => {
  const idx = indexGraph(GRAPH);
  const nowMs = Date.parse('2026-03-02T05:00:00Z');
  const fetchedAt = nowMs - 240_000;
  const sa = {
    code: 'COM3',
    arrivals: [
      { svc: 'D2', etaS: 120, crowd: null, plate: 'PA0', berth: null },
      { svc: 'D2', etaS: 420, crowd: null, plate: 'PA1', berth: null },
      { svc: 'D2', etaS: 900, crowd: null, plate: 'PA2', berth: null, scheduled: true },
      { svc: 'D1', etaS: 600, crowd: null, plate: 'PB1', berth: null, scheduled: true },
    ],
    fetchedAt,
    stale: true,
    available: true,
  };
  const bySvc = new Map(boardAt(GRAPH, idx, 'COM3', sa, nowMs).map((r) => [r.svc, r]));
  const d2 = bySvc.get('D2');
  assert.equal(d2.etaS, 180, 'due in 3 minutes now, not 7');
  assert.equal(d2.quality, 'stale');
  assert.equal(d2.eta, '~3 min');
  assert.deepEqual(d2.later, [{ etaS: 660, quality: 'scheduled', eta: '~11 min' }]);
  assert.equal(bySvc.get('D1').etaS, 360, 'a timetable time keeps its quality, counted from now too');
  assert.equal(bySvc.get('D1').eta, '~6 min');
  const down = { code: 'X', arrivals: [], fetchedAt: nowMs, stale: false, available: false };
  assert.equal(
    boardAsOf([sa, down, undefined], nowMs),
    fetchedAt,
    "the board is as old as its oldest feed; one that never answered doesn't count",
  );
  assert.equal(boardAsOf([down], nowMs), nowMs);
});

test('boardAt: a feed that never answered is unknown, never a fabricated time', () => {
  const idx = indexGraph(GRAPH);
  const nowMs = Date.parse('2026-03-02T05:00:00Z');
  const sa = { code: 'COM3', arrivals: [], fetchedAt: nowMs, stale: false, available: false };
  const rows = boardAt(GRAPH, idx, 'COM3', sa, nowMs);
  assert.ok(rows.every((r) => r.quality === 'unknown' && r.etaS === null));
});

test('boardAt: each row has its colour, where it goes, how full the first bus is and when the service ends', () => {
  const idx = indexGraph(REAL);
  const nowMs = Date.parse('2026-10-07T05:00:00Z');
  const sa = {
    code: 'YIH',
    arrivals: [
      { svc: 'K', etaS: 600, crowd: 'low', plate: 'PK2', berth: null },
      { svc: 'K', etaS: 180, crowd: 'high', plate: 'PK1', berth: null },
      { svc: 'A1', etaS: null, crowd: null, plate: null, berth: null },
    ],
    fetchedAt: nowMs,
    stale: false,
    available: true,
  };
  const bySvc = new Map(boardAt(REAL, idx, 'YIH', sa, nowMs).map((r) => [r.svc, r]));
  const k = bySvc.get('K');
  assert.equal(k.color, '#2b9ad6');
  assert.deepEqual(k.towards, ['Central Library', "Prince George's Park Foyer"]);
  assert.equal(k.crowd, 'high', 'the first bus’s, not the later one’s');
  assert.equal(k.endsAt, '2026-10-07T15:04:00.000Z', 'K runs until 23:04 on a weekday');
  const a1 = bySvc.get('A1');
  assert.equal(a1.crowd, null, 'no bus, no crowding');
  assert.deepEqual(a1.towards, ['Central Library', 'Kent Ridge Bus Terminal'], 'A1 is a loop: it ends where it started');
});

test('towards: a loop runs on from its last stop to its first; the end of a line goes nowhere', () => {
  const idx = indexGraph(REAL);
  assert.deepEqual(towardsFrom(idx, 'D1', 'BIZ2'), ['COM 3'], "from D1's last stop the next stop is the end: one name");
  assert.deepEqual(towardsFrom(idx, 'D1', 'COM3'), ['Opp HSSML', 'COM 3']);
  assert.deepEqual(towardsFrom(idx, 'K', 'PGPR'), [], 'K ends at PGP Foyer and does not loop');
  assert.deepEqual(towardsFrom(idx, 'K', 'NOPE'), []);
  assert.deepEqual(towardsFrom(idx, 'Z9', 'YIH'), []);
  const twice = indexGraph({
    stops: ['A', 'B', 'C'].map((code) => ({ code, name: code })),
    routes: { X: ['A', 'B', 'A', 'C'] },
    loops: { X: false },
  });
  assert.deepEqual(towardsFrom(twice, 'X', 'A'), ['B', 'C'], 'a route calling at a stop twice goes on from its first call there');
});

test('boardAt: a public bus has no colour of its own and still says where it goes', () => {
  const idx = indexGraph(GRAPH_PUBLIC);
  const code = REAL.stops.map((s) => s.code).find((c) => (idx.servingStop.get(c) ?? []).some((svc) => svc.includes('/')));
  const nowMs = Date.parse('2026-10-07T05:00:00Z');
  const sa = { code, arrivals: [], fetchedAt: nowMs, stale: false, available: true };
  const pub = boardAt(GRAPH_PUBLIC, idx, code, sa, nowMs).filter((r) => r.paid);
  assert.ok(pub.length, `public buses at ${code}`);
  for (const r of pub) {
    assert.equal(r.color, null);
    assert.ok(
      r.towards.every((t) => typeof t === 'string' && t.length),
      JSON.stringify(r.towards),
    );
    assert.ok(!r.svc.includes('/'), 'shown by its number, not its route key');
  }
});

const row = (svc, etaS, more = {}) => ({
  svc,
  etaS,
  quality: etaS === null ? 'unknown' : 'live',
  running: true,
  towards: ['UTown'],
  ...more,
});
const nextOf = (...rows) => {
  const marked = markNext(rows);
  assert.deepEqual(
    marked.map((r) => r.svc),
    rows.map((r) => r.svc),
    'the order is as it was',
  );
  assert.deepEqual(
    marked,
    rows.map((r, i) => (marked[i].next ? { ...r, next: true } : r)),
    'and nothing else changes',
  );
  return marked.filter((r) => r.next).map((r) => r.svc);
};

test('markNext: the soonest bus a rider can board, not one that ends here or has stopped', () => {
  assert.deepEqual(nextOf(row('K', 240, { towards: [] }), row('D2', 600), row('D1', 420)), ['D1']);
  assert.deepEqual(nextOf(row('A1', null, { running: false, quality: 'ended' }), row('D2', 600)), ['D2']);
  assert.deepEqual(nextOf(row('K', 240, { towards: [] }), row('A1', null, { running: false, quality: 'ended' })), []);
  assert.deepEqual(nextOf(), []);
});

test('markNext: a bus with no time only when no other has one', () => {
  assert.deepEqual(nextOf(row('A1', null), row('95', 180, { paid: true })), ['95']);
  assert.deepEqual(nextOf(row('A1', null), row('D2', null), row('95', null, { paid: true })), ['A1']);
  assert.deepEqual(nextOf(row('95', null, { paid: true }), row('A1', null)), ['A1']);
});

test('markNext: a public bus leads when it is sooner, and a shuttle in the same minute', () => {
  assert.deepEqual(nextOf(row('A1', 840), row('95', 120, { paid: true })), ['95']);
  assert.deepEqual(nextOf(row('A1', 149), row('95', 100, { paid: true })), ['A1'], 'both read 2 min');
  assert.deepEqual(nextOf(row('A1', 151), row('95', 149, { paid: true })), ['95'], '3 min and 2 min');
  assert.deepEqual(nextOf(row('A1', 30, { quality: 'scheduled' }), row('95', 60, { paid: true })), ['A1'], 'both read 1 min');
  assert.deepEqual(nextOf(row('A1', 149), row('D2', 100)), ['D2'], 'two shuttles go by the second');
});

const NOON = Date.parse('2026-10-07T04:00:00Z');
const captured = com3.ShuttleServiceResult.shuttles;
const ENDS = Object.entries(REAL.berths).flatMap(([svc, berths]) =>
  berths.flatMap((berth, i) => (berth.endsWith('-E') ? [{ svc, berth, stop: REAL.routes[svc][i], starts: berths[0] }] : [])),
);
const soon = (shuttle, mins, more = {}) => ({
  ...shuttle,
  _etas: shuttle._etas.map((e, i) => ({ ...e, eta_s: (mins + 10 * i) * 60 })),
  ...more,
});
const boardFrom = (stop, shuttles) =>
  markNext(
    boardAt(
      REAL,
      indexGraph(REAL),
      stop,
      { code: stop, arrivals: normalize({ ShuttleServiceResult: { shuttles } }), fetchedAt: NOON, stale: false, available: true },
      NOON,
    ),
  );

test('a bus that ends at COM 3, as NUS sent it, is on the board but never the next one to board', () => {
  const of = (berth) => captured.find((s) => s.busstopcode === berth);
  const ending = boardFrom('COM3', [soon(of('COM3-D2-E'), 3), soon(of('COM3-D1-S'), 9)]);
  assert.deepEqual(
    ending.map((r) => [r.svc, r.eta, r.towards, r.ends ?? false, r.next ?? false]),
    [
      ['D2', '3 min', ['Opp TCOMS', 'COM 3'], true, false],
      ['D1', '9 min', ['Opp HSSML', 'COM 3'], false, true],
    ],
  );
  const alone = boardFrom('COM3', [soon(of('COM3-D2-E'), 3), soon(of('COM3-D1-E'), 9)]);
  assert.deepEqual(
    alone.map((r) => [r.svc, r.eta, r.ends, r.next]),
    [
      ['D2', '3 min', true, undefined],
      ['D1', '9 min', true, undefined],
    ],
    'nothing to board, so nothing is next',
  );
  const whole = boardFrom('COM3', captured);
  assert.ok(whole.length && whole.every((r) => !r.ends), 'with both berths in the answer, the one that leaves is the one shown');
});

test('everywhere a service ends, a bus that ends there is never next, and a later one that leaves is', () => {
  assert.deepEqual(
    ENDS.map((e) => `${e.svc} ${e.stop}`),
    ['A1 KRB', 'A2 KRB', 'D1 COM3', 'D2 COM3', 'P KV'],
  );
  for (const { svc, berth, stop, starts } of ENDS) {
    const ending = soon(captured[0], 2, { name: svc, busstopcode: berth });
    const [only] = boardFrom(stop, [ending]).filter((r) => r.svc === svc);
    assert.ok(only.towards.length, `${svc} goes on from ${stop}, so only the feed says this bus does not`);
    assert.deepEqual([only.eta, only.ends, only.next], ['2 min', true, undefined], `${svc} at ${stop}`);
    const both = boardFrom(stop, [ending, soon(captured[0], 7, { name: svc, busstopcode: starts })]).find((r) => r.svc === svc);
    assert.deepEqual([both.eta, both.ends, both.next], ['7 min', undefined, true], `${svc} at ${stop}: the one that leaves`);
  }
});

const sgtAt = (day, h, m = 0) => Date.UTC(2026, 9, day, h - 8, m);
const iso = (ms) => new Date(ms).toISOString();

test('stopped services: ended for today, not yet started, or no service today, and when each is back', () => {
  assert.equal(stoppedReason(REAL, 'R1', sgtAt(7, 21, 30)), 'ended', 'Wednesday 21:30: R1 finished at 19:30, back Thursday 07:40');
  assert.equal(iso(serviceResumesAt(REAL, 'R1', sgtAt(7, 21, 30))), '2026-10-07T23:40:00.000Z');
  assert.equal(stoppedReason(REAL, 'R1', sgtAt(10, 9)), 'noService', "R1 doesn't run at weekends");
  assert.equal(iso(serviceResumesAt(REAL, 'R1', sgtAt(10, 9))), iso(sgtAt(12, 7, 40)));
  assert.equal(stoppedReason(REAL, 'K', sgtAt(7, 6)), 'notYet', 'K starts at 07:04');
  assert.equal(iso(serviceResumesAt(REAL, 'K', sgtAt(7, 6))), iso(sgtAt(7, 7, 4)));
  assert.equal(stoppedReason(REAL, 'R1', sgtAt(7, 12)), null);
  assert.equal(stoppedReason(REAL, 'Z9', sgtAt(7, 3)), null);
  assert.equal(serviceResumesAt(REAL, 'Z9', sgtAt(7, 3)), null, 'unknown hours count as running, with no next start');
  assert.equal(stoppedReason(REAL, 'R1', Date.UTC(2026, 11, 25, 2)), 'noService', 'Christmas Day is a public holiday: Sunday hours');
  assert.equal(iso(serviceResumesAt(REAL, 'R1', Date.UTC(2026, 11, 24, 13))), iso(Date.UTC(2026, 11, 27, 23, 40)));
  const never = { ...REAL, serviceHours: { X: { weekday: null, saturday: null, sunday: null } } };
  assert.equal(stoppedReason(never, 'X', sgtAt(7, 12)), 'noService', 'never runs');
  assert.equal(serviceResumesAt(never, 'X', sgtAt(7, 12)), null);
});

test('boardAt with stopped: services outside their hours come last, greyed, unless the feed still has a bus', () => {
  const idx = indexGraph(REAL);
  const nowMs = sgtAt(7, 21, 30);
  const sa = {
    code: 'PGP',
    arrivals: [{ svc: 'K', etaS: 120, crowd: 'low', plate: 'PK1', berth: null }],
    fetchedAt: nowMs,
    stale: false,
    available: true,
  };
  const plain = boardAt(REAL, idx, 'PGP', sa, nowMs);
  assert.ok(
    plain.every((r) => r.running === true && !('stopped' in r) && !('resumesAt' in r) && !('offHours' in r)),
    'unchanged without it, apart from running',
  );
  assert.ok(!plain.some((r) => r.svc === 'R1'));
  const rows = boardAt(REAL, idx, 'PGP', sa, nowMs, { stopped: true });
  const running = rows.slice(0, plain.length);
  assert.deepEqual(
    running.map(({ offHours: _hours, ...r }) => r),
    plain,
    'the running rows as before, first',
  );
  assert.ok(running.every((r) => r.offHours.length === 2 && r.offHours[0].from === r.endsAt));
  const off = rows.slice(plain.length);
  assert.deepEqual(
    off.map((r) => r.svc),
    ['R1', 'R2'],
    'then the stopped ones, by when they start',
  );
  const r1 = off[0];
  assert.deepEqual(r1, {
    svc: 'R1',
    etaS: null,
    quality: 'ended',
    ambiguousBerth: false,
    later: [],
    color: '#f57c1f',
    towards: r1.towards,
    via: r1.via,
    crowd: null,
    endsAt: null,
    running: false,
    stopped: 'ended',
    resumesAt: '2026-10-07T23:40:00.000Z',
    offHours: [
      { from: '2026-10-07T11:30:00.000Z', until: '2026-10-07T23:40:00.000Z' },
      { from: '2026-10-08T11:30:00.000Z', until: '2026-10-11T23:40:00.000Z' },
    ],
    eta: null,
    laterText: null,
    toText: r1.toText,
  });
  const late = { ...sa, arrivals: [...sa.arrivals, { svc: 'R1', etaS: 300, crowd: null, plate: 'PR1', berth: null }] };
  const r1Live = boardAt(REAL, idx, 'PGP', late, nowMs, { stopped: true }).find((r) => r.svc === 'R1');
  assert.equal(r1Live.running, true, 'the feed still reporting an R1 wins: a running row');
  assert.equal(r1Live.etaS, 300);
  assert.equal('stopped' in r1Live, false);
});

test("before a service opens, the feed's times hours ahead are not shown as live buses", () => {
  const idx = indexGraph(REAL);
  const night = sgtAt(8, 1, 13);
  const sa = (nowMs, arrivals) => ({ code: 'PGPR', arrivals, fetchedAt: nowMs, stale: false, available: true });
  const far = sa(night, [
    { svc: 'A2', etaS: 29_004, crowd: null, plate: 'PA1', berth: null },
    { svc: 'D2', etaS: 29_514, crowd: null, plate: 'PD1', berth: null },
  ]);
  const rows = boardAt(REAL, idx, 'PGPR', far, night, { stopped: true });
  for (const svc of ['A2', 'D2']) {
    const r = rows.find((x) => x.svc === svc);
    assert.equal(r.running, false, svc);
    assert.equal(r.stopped, 'notYet');
    assert.equal(r.resumesAt, iso(sgtAt(8, 7, 15)), 'from its hours, as K is');
  }
  assert.ok(!boardAt(REAL, idx, 'PGPR', far, night).some((r) => r.svc === 'A2'), 'left out of a board without stopped ones');

  const late = boardAt(REAL, idx, 'PGPR', sa(night, [{ svc: 'A2', etaS: 120, crowd: null, plate: 'PA1', berth: null }]), night);
  assert.equal(late.find((r) => r.svc === 'A2').quality, 'live', 'a bus still out from the night before is live');

  const early = sgtAt(8, 7, 5);
  const first = boardAt(REAL, idx, 'PGPR', sa(early, [{ svc: 'A2', etaS: 900, crowd: null, plate: 'PA1', berth: null }]), early).find(
    (r) => r.svc === 'A2',
  );
  assert.equal(first.running, true);
  assert.equal(first.quality, 'scheduled', "the first A2, before the opening, as the timetable's time");
  assert.equal(first.eta, '~15 min');

  const at = (etaS) => [{ svc: 'A2', etaS, crowd: null, plate: null, berth: null }];
  const open = sgtAt(8, 7, 15);
  assert.equal(beforeOpening(REAL, 'A2', at(open / 1000 - early / 1000 + FIRST_BUS_LEAD_S), early, early).length, 0, 'past the lead');
  assert.equal(beforeOpening(REAL, 'A2', at(FIRST_BUS_LEAD_S), early, early)[0].scheduled, true, 'at the lead');
  const noon = sgtAt(8, 12);
  assert.deepEqual(beforeOpening(REAL, 'A2', at(29_004), noon, noon), at(29_004), 'running: the feed as it is');
});

test('food courts are in the search, each with both of its stops', () => {
  const dest = buildDestinations(realGraph);
  const deck = dest.find((d) => d.code === 'THE-DECK');
  assert.equal(deck.kind, 'landmark');
  assert.deepEqual(deck.stops, ['AS5', 'NUSS-OPP']);
  assert.ok(deck.aliases.includes('deck'));
  assert.deepEqual(dest.find((d) => d.code === 'TECHNO-EDGE').stops, ['IT', 'CLB']);
  assert.deepEqual(dest.find((d) => d.code === 'FRONTIER-FOOD').stops, ['S17', 'LT27']);
});

test('every service colour has an ink, white or near-black #1c1917 as inkOn picks, that reaches WCAG 4.5:1 on it', () => {
  const lum = (hex) => {
    const n = parseInt(hex.slice(1), 16);
    const lin = (c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    return 0.2126 * lin(((n >> 16) & 255) / 255) + 0.7152 * lin(((n >> 8) & 255) / 255) + 0.0722 * lin((n & 255) / 255);
  };
  const ratio = (a, b) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);
  for (const [svc, color] of Object.entries(ROUTE_COLORS)) {
    const best = Math.max(ratio(color, '#ffffff'), ratio(color, '#1c1917'));
    assert.ok(best >= 4.5, `${svc} ${color}: ${best.toFixed(2)}`);
  }
});

test('services wear the colours NUS paints them', () => {
  assert.equal(ROUTE_COLORS.A1, '#d32f2f', 'red');
  assert.equal(ROUTE_COLORS.A2, '#d9a000', 'yellow');
  assert.equal(ROUTE_COLORS.D2, '#8e44c9', 'purple');
  assert.equal(ROUTE_COLORS.K, '#2b9ad6', 'light blue');
  assert.equal(ROUTE_COLORS.R1, '#f57c1f', 'orange');
  assert.equal(ROUTE_COLORS.R2, '#34a853', 'green');
});

test('every route is drawn along the roads, through its own stops', () => {
  const map = buildCampusMap(realGraph);
  const byCode = new Map(realGraph.stops.map((s) => [s.code, s]));
  for (const [svc, seq] of Object.entries(realGraph.routes)) {
    const r = map.routes[svc];
    assert.equal(r.shaped, true, `${svc} has no road shape for its current stops: run scripts/data/route_shapes.py`);
    assert.ok(r.line.length > seq.length, `${svc} line is too coarse`);
    for (const code of seq) {
      const st = byCode.get(code);
      const near = Math.min(...r.line.map(([lon, lat]) => Math.hypot((lon - st.lon) * 111_320, (lat - st.lat) * 110_540)));
      assert.ok(near < 70, `${svc}: ${code} is ${Math.round(near)} m from the line it joined the road at`);
    }
  }
});

test('a route whose stops changed since the shapes were made is drawn straight, not wrong', () => {
  const seq = [...realGraph.routes.D2];
  seq.splice(2, 1);
  assert.equal(shapeFor('D2', seq), null);
  const graph = { ...realGraph, routes: { ...realGraph.routes, D2: seq } };
  const r = buildCampusMap(graph).routes.D2;
  assert.equal(r.shaped, false);
  assert.equal(r.line.length, seq.length);
});

test('each stop lists the services that call there', () => {
  const map = buildCampusMap(realGraph);
  const com3 = map.stops.find((s) => s.code === 'COM3');
  assert.deepEqual(com3.services.sort(), ['D1', 'D2']);
  for (const s of map.stops) assert.ok(s.services.length > 0, `${s.code} has no services`);
});

const placeRows = (dest, ...codes) => {
  const wanted = new Set(codes);
  return dest.filter((d) => d.kind !== 'stop' && (wanted.has(d.code) || d.codes?.some((c) => wanted.has(c))));
};

test('search lists each place once, and every name and code of a merged one still finds it', () => {
  const dest = buildDestinations(realGraph);
  const seen = new Set();
  for (const d of dest.filter((x) => x.kind === 'building' || x.kind === 'room'))
    for (const code of [d.code, ...(d.codes ?? [])].map((c) => c.toUpperCase())) {
      assert.ok(!seen.has(code), `${code} is listed twice`);
      seen.add(code);
    }
  for (const code of Object.keys(roomsJson.rooms)) assert.ok(seen.has(code.toUpperCase()), `${code} is not listed`);
  for (const [codes, code, label, aliases] of [
    [['LT19'], 'LT19', 'Lecture Theatre 19', ['lecture theater 19']],
    [['LT6'], 'LT6', 'Lecture Theatre 6', undefined],
    [['LT13'], 'LT13', 'Lecture Theatre 13', ['nus theatrette (lecture theatre 13)']],
    [['LT35', 'LT35-01-01'], 'LT35', 'Lecture Theatre 35', ['lt35-01-01']],
    [['LT36', 'LT36-01-01'], 'LT36', 'Lecture Theatre 36', ['lt36-01-01']],
    [['LT50', 'UTSRC-LT50'], 'LT50', 'Lecture Theatre 50', ['utsrc-lt50', 'lecture theater 50']],
    [['LT51', 'UTSRC-LT51'], 'LT51', 'Lecture Theatre 51', ['utsrc-lt51']],
    [['LT52', 'UTSRC-LT52'], 'LT52', 'Lecture Theatre 52', ['utsrc-lt52']],
    [['LT53', 'UTSRC-LT53'], 'LT53', 'Lecture Theatre 53', ['utsrc-lt53', 'lecture theater 53']],
    [['E3A-05-04', 'E3A-0504'], 'E3A-05-04', 'Heat Treatment', ['e3a-0504']],
    [['EW2-04-02', 'EW2-0402'], 'EW2-04-02', 'Chemical & Biomolecular Engineering UG Lab', ['ew2-0402']],
  ]) {
    const rows = placeRows(dest, ...codes);
    assert.equal(rows.length, 1, codes.join(' and '));
    const [d] = rows;
    assert.deepEqual([d.code, d.label, d.aliases, d.codes ?? []], [code, label, aliases, codes.filter((c) => c !== code)]);
  }
  const merged = dest.filter((d) => d.codes).map((d) => d.code);
  assert.deepEqual(merged.sort(), ['E3A-05-04', 'EW2-04-02', 'LT35', 'LT36', 'LT50', 'LT51', 'LT52', 'LT53']);
});

test('no code of a merged place is a stop or food court, so no favourite is ever saved to one of its codes', () => {
  const stops = new Set(realGraph.stops.map((s) => s.code));
  for (const d of buildDestinations(realGraph).filter((x) => x.codes))
    for (const code of [d.code, ...d.codes]) assert.ok(!stops.has(code) && landmark(code) === null, code);
});

test('a merged place is reached by the shorter of its walks, from the same stops', () => {
  for (const d of buildDestinations(realGraph).filter((x) => x.codes))
    for (const code of d.codes) {
      const [kept, other] = [venueStops(d.code), venueStops(code)];
      assert.deepEqual(Object.keys(kept.walkM).sort(), Object.keys(other.walkM).sort(), `${d.code} and ${code}`);
      assert.ok(kept.walkM[kept.to] <= other.walkM[other.to], `${d.code} and ${code}`);
      assert.equal(d.walkM, kept.walkM[kept.to], d.code);
      assert.equal(d.stopCode, kept.to, d.code);
      assert.deepEqual(venueAt(d.code), venueAt(code), `${d.code} and ${code}`);
    }
  for (const theatre of ['LT50', 'LT51', 'LT52', 'LT53']) {
    const [d] = placeRows(buildDestinations(realGraph), theatre);
    assert.equal(d.walkM, roomsJson.rooms[`UTSRC-${theatre}`].m, `${theatre}: the routed walk`);
    assert.equal(venueToStop(`UTSRC-${theatre}`).m, d.walkM, `${theatre}: the same walk under either code`);
  }
});

test('places that only share a stop, a name, a building or a position stay apart', () => {
  const dest = buildDestinations(realGraph);
  for (const [a, b, why] of [
    ['LT19', 'SR_LT19', 'the seminar room at LT19'],
    ['LT1', 'Y-LT1', 'Lecture Theatre 1 at Saga'],
    ['LT37', 'LT37-03-07A', 'nothing says this room is the theatre'],
    ['COM1-0204', 'S17-0405', 'both are Seminar Room 2'],
    ['BIZ1-0202', 'BIZ1-0302', 'one above the other'],
    ['MD1-08-01B', 'MD1-0801AB', 'the second is two rooms'],
    ['FRONTIER-FOOD', 'Frontier', 'a food court and a room at Business'],
  ])
    assert.deepEqual(new Set(placeRows(dest, a, b).map((d) => d.code)), new Set([a, b]), why);
  for (const code of ['LT27', 'LT13', 'AS5', 'COM3'])
    assert.deepEqual(
      dest.filter((d) => d.code === code).map((d) => d.kind),
      ['stop', 'building'],
      code,
    );
});

test('code-unit order lists residences as localeCompare did, for the real data', async () => {
  const { residenceList } = await import('../src/answer/residences.ts');
  const list = residenceList();
  const locale = [...list].sort((a, b) => Number(b.common) - Number(a.common) || a.name.localeCompare(b.name));
  assert.deepEqual(
    list.map((r) => r.code),
    locale.map((r) => r.code),
  );
});

test('boardAt: a service whose rows the feed garbled has no data; the rest of the stop is live', () => {
  const idx = indexGraph(GRAPH);
  const nowMs = Date.parse('2026-03-02T05:00:00Z');
  const sa = {
    code: 'COM3',
    arrivals: [{ svc: 'D1', etaS: 120, crowd: null, plate: 'PB1', berth: null }],
    fetchedAt: nowMs,
    stale: false,
    available: true,
    unread: ['D2'],
  };
  const bySvc = new Map(boardAt(GRAPH, idx, 'COM3', sa, nowMs).map((r) => [r.svc, r]));
  assert.equal(bySvc.get('D1').quality, 'live');
  assert.equal(bySvc.get('D1').etaS, 120);
  assert.equal(bySvc.get('D2').quality, 'unknown', 'no data, not a headway guess');
  assert.equal(bySvc.get('D2').etaS, null);
  const { unread: _u, ...read } = sa;
  assert.equal(
    new Map(boardAt(GRAPH, idx, 'COM3', read, nowMs).map((r) => [r.svc, r])).get('D2').quality,
    'scheduled',
    'without the mark, no rows is the feed\'s "no bus": a guess',
  );
});
