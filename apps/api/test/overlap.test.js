import test from 'node:test';
import assert from 'node:assert/strict';

import { installGlobals, makeCtx, makeDurableObjects, makeEnv, makeFetch } from './_stubs.mjs';
import { makeD1 } from './_d1.mjs';
import worker from '../src/index.ts';
import { openSession } from '../src/accounts/accounts.ts';
import { Trip } from '../src/push/tripdo.ts';
import { overlapOf } from '../src/answer/overlap.ts';
import { nextFor } from '../src/answer/next.ts';
import { answerFor } from '../src/answer/answer.ts';
import { DEFAULT_PROFILE } from '../src/timetable/profile.ts';
import { venueAt, venueToStop } from '../src/timetable/nusmods.ts';
import { withLang } from '../src/i18n.ts';

const THU = '2026-08-27';
const at = (time, date = THU) => Date.parse(`${date}T${time}:00+08:00`);
const TERM = { acadYear: '2026/2027', semester: 1 };
const WEEKS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13];
const cls = (arriveByMin, endMin, to, label, more) => ({ day: 4, arriveByMin, endMin, to, label, venue: '', ...more });
const LAB = cls(600, 720, 'COM3', 'CS1010S @ COM3');
const LUNCH = cls(720, 780, 'UTOWN', 'Lunch and project meeting');
const IMPORTED = { ...LAB, venue: 'COM3-0120', weeks: WEEKS };
const ONLINE = { kind: 'online', module: 'CS2040', day: 4, arriveByMin: 600, endMin: 720, weeks: [3, 4, 5] };
const UNPLACED = { module: 'GEA1000', venue: 'E-Hybrid_B', day: 4, arriveByMin: 600, endMin: 720, weeks: [3, 4, 5] };
const room = (venue) => ({ to: venueToStop(venue).stop, venue, label: `CS1010S @ ${venue}` });
const ON_FOOT = [
  { ...LAB, ...room('SDE2-MEZZ') },
  { ...LUNCH, ...room('SDE1-CL3') },
];
const LAB_KEY = '4:600:COM3';
const LUNCH_KEY = '4:720:UTOWN';

const busesIn = (...mins) => [{ name: 'D2', arrivalTime: String(mins[0]), nextArrivalTime: String(mins[1]), passengers: 'low' }];

async function rider(profile, now, buses = busesIn(4, 14)) {
  const byStop = { PGP: buses, COM3: buses, UTOWN: buses, CLB: buses };
  const feed = makeFetch({ byStop });
  installGlobals(feed, now);
  const env = { ...makeEnv(), DB: makeD1() };
  env.TRIPS = makeDurableObjects(Trip, () => env);
  env.DB._db.prepare('INSERT INTO users (id, email, created, last_seen) VALUES (?, NULL, ?, ?)').run('u', now, now);
  env.DB._db
    .prepare('INSERT INTO profiles VALUES (?, ?, 1)')
    .run('u', JSON.stringify({ home: { stops: ['PGP'] }, term: TERM, ...profile }));
  const authorization = `Bearer ${await openSession(env.DB, 'u', 'device', 'Phone', now)}`;
  const send = async (path, body, lang = 'en') => {
    const ctx = makeCtx();
    const res = await worker.fetch(
      new Request(`https://bus.example.test${path}`, {
        method: body ? 'POST' : 'GET',
        headers: { authorization, 'accept-language': lang, 'content-type': 'application/json' },
        body: body && JSON.stringify(body),
      }),
      env,
      ctx,
    );
    const reply = await res.json();
    await ctx.settle();
    await env.TRIPS.settle();
    assert.equal(res.status, 200, JSON.stringify(reply));
    return reply;
  };
  return {
    next: (query = '', lang) => send(`/api/me/next${query}`, undefined, lang),
    signal: (body) => send('/api/me/signal', body),
    step: (trip, to) => send('/api/me/step', { trip, to }),
    to: (ms) => installGlobals(feed, ms),
    buses: (...mins) => Object.assign(buses, busesIn(...mins)),
    calls: () => feed.requests.length,
  };
}

const minuteOf = (clock) => {
  const [h, min] = clock.replace(/^~/, '').split(':').map(Number);
  return h * 60 + min;
};
const oddMs = (n) => (n * 387) % 1000;
const isAhead = (leave, now) => Date.parse(leave?.at) - now > 500;
const text = (n) => `You'd need to leave ${n} min before the end.`;
const note = (name, endMin, { card }) => ({
  title: `${name} ends at ${String(Math.floor(endMin / 60)).padStart(2, '0')}:${String(endMin % 60).padStart(2, '0')}`,
  text: text(endMin - minuteOf(card.journey.leave)),
});

for (const [how, profile] of [
  ['typed in', { manual: [LAB, LUNCH] }],
  ['imported, before and after it is taken to let out', { trips: [IMPORTED], manual: [LUNCH] }],
])
  test(`a lab until 12:00 and a meeting at 12:00 across campus, the lab ${how}: the card says how much of it is lost`, async () => {
    const s = await rider(profile, at('10:25'));
    for (const time of ['10:25', '11:00', '11:29', '11:31']) {
      s.to(at(time));
      const a = await s.next();
      assert.equal(a.dest.to, 'UTOWN');
      assert.ok(minuteOf(a.card.journey.leave) < 720, a.card.journey.leave);
      assert.deepEqual(a.card.overlap, note('CS1010S', 720, a), time);
    }
  });

test('the note is in Chinese, and keeps the card’s clock', async () => {
  const s = await rider({ manual: [LAB, LUNCH] }, at('11:00'));
  const lost = 720 - minuteOf((await s.next()).card.journey.leave);
  assert.deepEqual((await s.next('', 'zh-CN')).card.overlap, { title: 'CS1010S 12:00 结束', text: `需要在结束前 ${lost} 分钟出发。` });
  assert.deepEqual((await s.next('?h12=1')).card.overlap, { title: 'CS1010S ends at 12:00\u00a0PM', text: text(lost) });
  assert.equal((await s.next('?h12=1', 'zh-CN')).card.overlap.title, 'CS1010S 下午\u00a012:00 结束');
});

test('choosing another bus changes the minutes, a bus from 12:00 takes the note away, and the recommendation brings it back', async () => {
  const s = await rider({ manual: [LAB, LUNCH] }, at('11:00'));
  const first = await s.next();
  const { rows } = first.card.compare;
  const earlier = rows.find((r) => r.leaveAt < first.leave.at);
  const after = rows.find((r) => Date.parse(r.leaveAt) >= at('12:00'));
  const sooner = await s.step(LUNCH_KEY, earlier.to);
  assert.deepEqual(sooner.card.overlap, note('CS1010S', 720, sooner));
  assert.notDeepEqual(sooner.card.overlap, first.card.overlap);
  const later = await s.step(LUNCH_KEY, after.to);
  assert.ok(minuteOf(later.card.journey.leave) >= 720);
  assert.equal('overlap' in later.card, false);
  assert.ok(later.card.compare.rows.length > 1, 'every bus stays in Compare buses');
  const back = await s.step(LUNCH_KEY, null);
  assert.deepEqual(back.card.overlap, first.card.overlap);
});

test('a bus that runs later moves the minutes by itself', async () => {
  const s = await rider({ manual: [LAB, LUNCH] }, at('11:30'), busesIn(9, 40));
  const was = await s.next();
  s.buses(12, 40);
  s.to(at('11:31'));
  const now = await s.next();
  assert.ok(now.leave.at > was.leave.at);
  assert.deepEqual([was.card.overlap, now.card.overlap], [note('CS1010S', 720, was), note('CS1010S', 720, now)]);
  assert.notEqual(now.card.overlap.text, was.card.overlap.text);
});

test('going on foot counts the same way', async () => {
  const s = await rider({ manual: ON_FOOT }, at('11:00'));
  const a = await s.next();
  assert.deepEqual([a.card.journey.bus, a.leave.svc], [null, null]);
  assert.deepEqual(a.card.overlap, note('CS1010S', 720, a));
});

test('an online class, one without a venue and one without a stop count, and change nothing else on the card', async () => {
  const plain = await rider({ manual: [LUNCH] }, at('11:00'));
  const without = await plain.next();
  assert.equal('overlap' in without.card, false);
  for (const [name, more] of [
    ['CS2040', { listOnly: [ONLINE] }],
    ['CS2040', { listOnly: [{ ...ONLINE, kind: 'venueTba' }] }],
    ['GEA1000', { unresolved: [UNPLACED] }],
  ]) {
    const s = await rider({ manual: [LUNCH], ...more }, at('11:00'));
    const { card, ...rest } = await s.next();
    const { overlap, ...same } = card;
    assert.deepEqual(overlap, note(name, 720, { card }));
    assert.deepEqual({ ...rest, card: same }, without);
    assert.equal(s.calls(), plain.calls());
  }
});

test('an online class after the trip, outside its weeks, on a holiday or in recess says nothing', async () => {
  const cases = [
    [{ ...ONLINE, arriveByMin: 780, endMin: 900 }, '11:00', THU],
    [{ ...ONLINE, weeks: [4, 5] }, '11:00', THU],
    [{ ...ONLINE, weeks: WEEKS }, '11:00', '2026-09-24'],
    [{ ...ONLINE, day: 1, weeks: WEEKS }, '11:00', '2026-11-09'],
  ];
  for (const [lesson, time, date] of cases) {
    const s = await rider({ manual: [{ ...LUNCH, day: lesson.day }], listOnly: [lesson] }, at(time, date));
    const a = await s.next();
    assert.ok(a.card.journey.leave);
    assert.equal('overlap' in a.card, false, `${date} ${JSON.stringify(lesson)}`);
  }
});

const online = (module, arriveByMin, endMin) => ({ ...ONLINE, module, arriveByMin, endMin });
for (const [when, listOnly, start, holds] of [
  ['one before it and one after it', [online('CS2040', 600, 720), online('CS3230', 840, 960)], 720, 720],
  ['only one after it', [online('CS3230', 840, 960)], 720, null],
  ['one still on when the trip is late', [online('CS2040', 660, 730)], 720, 730],
  ['one before it, to the end of the day', [online('CS2040', 960, 1020)], 1020, 1020],
])
  test(`online classes around a trip, ${when}: only the note differs, and the card asks again at the same moments`, async () => {
    const trip = { ...LUNCH, arriveByMin: start, endMin: start + 60 };
    const dayEnd = Math.max(1080, trip.endMin + 45);
    const turns = [start, start + 15, dayEnd, ...listOnly.flatMap((u) => [u.arriveByMin, u.endMin])];
    const isNear = (minute) =>
      minute % 15 === 0 || turns.some((t) => Math.abs(t - minute) <= 2) || (minute > start - 35 && minute < start + 16);
    const minutes = Array.from({ length: dayEnd - 480 }, (_, i) => 480 + i).filter(isNear);
    async function answers(profile) {
      const s = await rider({ manual: [trip], ...profile }, at('08:00'));
      const list = [];
      for (const minute of minutes) {
        s.to(at('00:00') + minute * 60_000 + oddMs(minute));
        s.buses(4 - (minute % 4), 8 - (minute % 4));
        list.push(await s.next());
      }
      return list;
    }
    const [withOnline, without] = [await answers({ listOnly }), await answers({})];
    let noted = 0;
    for (const [i, a] of withOnline.entries()) {
      const { overlap, ...card } = a.card;
      assert.deepEqual({ ...a, card }, without[i], `${minutes[i]}`);
      const now = at('00:00') + minutes[i] * 60_000 + oddMs(minutes[i]);
      const leave = isAhead(a.leave, now) ? minuteOf(a.card.journey.leave) : null;
      const isIn = leave !== null && listOnly.some((u) => u.arriveByMin <= leave && leave < u.endMin);
      assert.deepEqual(overlap, isIn ? note('CS2040', holds, a) : undefined, `${minutes[i]}`);
      if (overlap) noted++;
    }
    assert.equal(noted > 0, holds !== null);
    const refreshes = [...new Set(withOnline.map((a) => (Date.parse(a.refreshAt) - at('00:00')) / 60_000))];
    assert.deepEqual(refreshes, [start, start + 15, dayEnd]);
  });

test('with the trip taken off there is no note, and the online class that overlapped it asks for no refresh at its end', async () => {
  const s = await rider({ manual: [LUNCH], listOnly: [online('CS2040', 600, 750)] }, at('11:00'));
  assert.equal((await s.next()).card.overlap.title, 'CS2040 ends at 12:30');
  await s.signal({ kind: 'skipped', trip: LUNCH_KEY });
  for (const time of ['12:20', '12:29', '12:30']) {
    s.to(at(time));
    const { label, refreshAt, card } = await s.next();
    assert.deepEqual([label, Date.parse(refreshAt), card.overlap], ['No more campus trips today', at('18:00'), undefined], time);
  }
});

test('a skipped class is never named, and undoing the skip names it again', async () => {
  const s = await rider({ manual: [LAB, LUNCH] }, at('10:05'));
  const skipped = await s.signal({ kind: 'skipped', trip: LAB_KEY });
  assert.equal(skipped.dest.to, 'UTOWN');
  s.to(at('10:20'));
  const a = await s.next();
  assert.ok(minuteOf(a.card.journey.leave) < 720);
  assert.equal('overlap' in a.card, false);
  await s.signal({ kind: 'reset', trip: LAB_KEY });
  const back = await s.next();
  assert.deepEqual(back.card.overlap, note('CS1010S', 720, back));

  const unplaced = await rider({ manual: [LUNCH], unresolved: [{ ...UNPLACED, skipped: true }] }, at('11:00'));
  assert.equal('overlap' in (await unplaced.next()).card, false);
});

test('a class with no end time, a usual time and a one-off trip have no end to miss, but a one-off trip can cut a class short', async () => {
  const { endMin: _end, ...endless } = LAB;
  const places = [{ key: 'gym', label: 'Gym', to: 'COM3' }];
  const quiet = [
    { manual: [endless, LUNCH] },
    { trips: [{ ...endless, weeks: WEEKS }], manual: [LUNCH] },
    { manual: [LUNCH], listOnly: [{ ...ONLINE, endMin: undefined }] },
    { manual: [LUNCH], places, usual: [{ place: 'gym', day: 4, atMin: 675 }] },
    { manual: [LUNCH], once: [{ date: THU, arriveByMin: 675, to: 'COM3', label: 'Library' }] },
  ];
  for (const profile of quiet) {
    const s = await rider(profile, at('11:32'), busesIn(9, 30));
    const a = await s.next();
    assert.equal(a.dest.to, 'UTOWN');
    assert.equal('overlap' in a.card, false, JSON.stringify(profile));
  }
  const s = await rider({ manual: [LAB], once: [{ date: THU, arriveByMin: 720, to: 'UTOWN', label: 'Dentist' }] }, at('11:00'));
  const a = await s.next();
  assert.deepEqual(a.card.overlap, note('CS1010S', 720, a));
});

test('once it is time to leave the note goes, and there it stays away', async () => {
  const s = await rider({ manual: [LAB, LUNCH] }, at('11:30'), busesIn(14, 40));
  const a = await s.next();
  assert.ok(a.card.overlap);
  const leave = Date.parse(a.leave.at);
  s.to(leave - 60_000);
  s.buses(1, 30);
  assert.equal((await s.next()).card.phase, 'due');
  assert.ok((await s.next()).card.overlap);
  s.to(leave + 30_000);
  const heading = await s.next();
  assert.equal(heading.card.phase, 'heading');
  assert.equal('overlap' in heading.card, false);
  const there = await s.next('?lat=1.303876&lon=103.774621&acc=10');
  assert.equal(there.card.phase, 'arrived');
  assert.equal('overlap' in there.card, false);
});

const query = ({ lat, lon }) => `?lat=${lat}&lon=${lon}&acc=10`;

for (const [where, here, isWaiting] of [
  ['in COM3-0120, which is beside its stop', query(venueAt('COM3-0120')), true],
  ['at the COM 3 stop', '?lat=1.294431&lon=103.775217&acc=10', true],
  ['at the PGP stop, near home', '?lat=1.291765&lon=103.780419&acc=10', true],
  ['in a hall at PGP', '?lat=1.2915&lon=103.7828&acc=10', false],
  ['with no location', '', false],
])
  test(`every minute from 11:15, ${where}: the note is there until the time to leave, counted from the time the card shows`, async () => {
    const s = await rider({ trips: [IMPORTED], manual: [LUNCH] }, at('11:15'));
    const phases = new Set();
    let gone = 0;
    for (let minute = 675; minute < 720 && gone < 2; minute++) {
      const now = at('00:00') + minute * 60_000 + oddMs(minute);
      const due = [23, 33, 43, 53, 63].map((past) => 660 + past - minute).filter((left) => left > 0);
      s.to(now);
      s.buses(due[0], due[1]);
      const a = await s.next(here);
      const { phase, leaveBy, overlap } = a.card;
      phases.add(phase);
      if (!isAhead(a.leave, now)) {
        gone++;
        assert.equal(overlap, undefined, `${minute} ${phase}`);
        continue;
      }
      assert.equal(gone, 0, `${minute}: a new time to leave after it had come`);
      const shown = minuteOf(/~?\d\d:\d\d/.exec(leaveBy)[0]);
      assert.equal(leaveBy.startsWith('D2 at '), phase === 'waiting', leaveBy);
      assert.deepEqual(overlap, { title: 'CS1010S ends at 12:00', text: text(720 - shown) }, `${minute} ${phase}`);
    }
    assert.equal(gone, 2);
    assert.equal(phases.has('waiting'), isWaiting, [...phases].join());
  });

test('a search to arrive by a time counts, and going home or somewhere now does not', async () => {
  const places = [{ key: 'study', label: 'Study', to: 'UTOWN' }];
  const s = await rider({ manual: [LAB, LUNCH], places }, at('11:00'), busesIn(12, 30));
  for (const query of ['?place=_home', '?place=study', '?to=UTOWN']) {
    const a = await s.next(query);
    assert.ok(a.card.journey.leave, query);
    assert.equal('overlap' in a.card, false, query);
  }
  for (const query of ['?to=UTOWN', '?to=UTOWN&from=PGP']) {
    const a = await s.next(`${query}&arriveBy=${at('11:50')}`);
    assert.deepEqual(a.card.overlap, note('CS1010S', 720, a), query);
  }
});

const engine = (arrivalsAt) => {
  const collectArrivals = async (_env, _ctx, codes, nowMs) =>
    new Map(codes.map((code) => [code, { code, arrivals: arrivalsAt(nowMs), fetchedAt: nowMs, stale: false, available: true }]));
  const deps = {
    collectArrivals,
    answerFor: (env, ctx, input, label, nowMs) => answerFor(env, ctx, input, label, nowMs, collectArrivals),
  };
  const ctx = { waitUntil() {}, passThroughOnException() {} };
  const ask = { at: { lat: null, lon: null }, place: null, to: null, h12: false };
  return (profile, day, nowMs) => nextFor({}, ctx, deps, { userId: 'u', profile: { ...DEFAULT_PROFILE, ...profile }, day }, ask, nowMs);
};

test('with the bus standing still, the note is there a second before the time to leave and gone on it', async () => {
  const board = at('11:43');
  const answer = engine((nowMs) => [{ svc: 'D2', etaS: (board - nowMs) / 1000, crowd: null, plate: 'P1', berth: null }]);
  const profile = { home: { stops: ['PGP'] }, manual: [LAB, LUNCH] };
  const leave = Date.parse((await answer(profile, null, at('11:35'))).body.leave.at);
  for (const early of [1000, 501]) {
    const before = (await answer(profile, null, leave - early)).body;
    assert.deepEqual([Date.parse(before.leave.at), before.card.phase], [leave, 'due']);
    assert.deepEqual(before.card.overlap, note('CS1010S', 720, before));
  }
  const on = (await answer(profile, null, leave)).body;
  assert.deepEqual([on.card.phase, on.card.overlap], ['heading', undefined]);
});

test('a walk that is in time keeps the note until its last second', async () => {
  const s = await rider({ manual: ON_FOOT }, at('11:00'));
  const leave = Date.parse((await s.next()).leave.at);
  for (const early of [60_000, 1000, 501]) {
    s.to(leave - early);
    const a = await s.next();
    assert.deepEqual(a.card.overlap, note('CS1010S', 720, a), `${early} ms before`);
  }
  s.to(leave);
  assert.equal('overlap' in (await s.next()).card, false);
});

const LATE_BY_BUS = { manual: [LAB, LUNCH] };
for (const [how, profile, time, query, svc] of [
  ['a walk', { manual: ON_FOOT }, '11:57', '', null],
  ['a walk that can still be in time', { manual: ON_FOOT }, '11:53', '', null],
  ['a bus', LATE_BY_BUS, '11:52', '', 'D2'],
  ['a search with an arrival time', LATE_BY_BUS, '11:50', `?to=UTOWN&from=COM3&arriveBy=${at('11:55')}`, 'D2'],
])
  test(`when it is already time to leave there is no note at any millisecond: ${how}`, async () => {
    for (const ms of [0, 499, 500, 999]) {
      const s = await rider(profile, at(time) + ms);
      const a = await s.next(query);
      assert.equal(a.leave.svc, svc);
      assert.ok(Math.abs(Date.parse(a.leave.at) - at(time) - ms) <= 500, a.leave.at);
      assert.equal(a.card.overlap, undefined, `+${ms} ms`);
    }
    const s = await rider(profile, at(time));
    for (let ms = 0; ms <= 60_000; ms += 1137) {
      s.to(at(time) + ms);
      assert.equal((await s.next(query)).card.overlap, undefined, `+${ms} ms`);
    }
  });

test('a later bus picked on a late trip still has a time to leave, and the note with it', async () => {
  const s = await rider(LATE_BY_BUS, at('11:52') + 500, busesIn(3, 7));
  const { card } = await s.next();
  assert.equal('overlap' in card, false);
  const row = card.compare.rows.find((r) => r.to && r.journey.leave && minuteOf(r.journey.leave) > 712 && minuteOf(r.journey.leave) < 720);
  const picked = await s.step(LUNCH_KEY, row.to);
  assert.equal(picked.card.late, true);
  assert.deepEqual(picked.card.overlap, note('CS1010S', 720, picked));
});

const GOAL = cls(720, 780, 'UTOWN', 'Lunch');
const said = (
  leaveAt,
  {
    manual = [LAB],
    listOnly = [],
    unresolved = [],
    goal = GOAL,
    phase = 'idle',
    plan = null,
    board = null,
    skipped = [],
    away = false,
  } = {},
) =>
  overlapOf(
    { leave: { at: new Date(leaveAt).toISOString(), board: board && new Date(board).toISOString() } },
    { journey: { leave: 'shown' }, phase, h12: false },
    { goal, plan },
    { ...DEFAULT_PROFILE, term: TERM, manual: [...manual, goal], listOnly, unresolved },
    { skipped: new Set(skipped), away },
    at('00:10'),
  );

test('the minutes count from the minute shown, down to one, and leaving at the end is not early', () => {
  assert.equal(said(at('11:42') + 59_999).text, text(18));
  assert.equal(said(at('11:42')).text, text(18));
  assert.equal(said(at('11:59') + 59_999).text, text(1));
  assert.equal(said(at('12:00')), null);
  assert.equal(said(at('12:10')), null);
  assert.equal(said(at('10:00')).text, text(120));
  assert.equal(said(at('10:00') - 1), null, 'a class not begun yet is not left early');
  assert.equal(
    withLang('zh', () => said(at('11:59')).text),
    '需要在结束前 1 分钟出发。',
  );
});

test('of two classes on at once the one that ends last is named', () => {
  const other = { ...ONLINE, arriveByMin: 660, endMin: 750 };
  assert.deepEqual(said(at('11:42'), { listOnly: [other] }), { title: 'CS2040 ends at 12:30', text: text(48) });
  assert.equal(said(at('10:42'), { listOnly: [other] }).title, 'CS1010S ends at 12:00');
});

test('the class the trip goes to, and another in the same room, are not left early', () => {
  assert.equal(said(at('12:05'), { manual: [] }), null);
  assert.equal(said(at('11:42'), { manual: [{ ...GOAL, arriveByMin: 600, endMin: 720, label: 'CS2030' }] }), null);
  assert.equal(
    said(at('11:42'), { manual: [{ ...GOAL, arriveByMin: 600, endMin: 720, label: 'CS2030', venue: 'UTSRC-SR1' }] }).text,
    text(18),
  );
});

test('not on campus today leaves online classes in the day and the ones without a stop out', () => {
  assert.equal(said(at('11:42'), { manual: [], unresolved: [UNPLACED] }).title, 'GEA1000 ends at 12:00');
  assert.equal(said(at('11:42'), { manual: [], unresolved: [UNPLACED], away: true }), null);
  assert.equal(said(at('11:42'), { manual: [], listOnly: [ONLINE], away: true }).title, 'CS2040 ends at 12:00');
});

test('midnight: a class to 24:00 is named, one from 00:00 too, and a bus after midnight belongs to no class of the day before', () => {
  const late = cls(1320, 1440, 'COM3', 'CS1010S @ COM3');
  const goal = { ...GOAL, arriveByMin: 1439, endMin: undefined };
  assert.deepEqual(said(at('23:50'), { manual: [late], goal }), { title: 'CS1010S ends at 00:00', text: text(10) });
  const early = cls(0, 60, 'COM3', 'CS1010S @ COM3');
  assert.deepEqual(said(at('00:41'), { manual: [early] }), { title: 'CS1010S ends at 01:00', text: text(19) });
  assert.equal(said(at('00:05', '2026-08-28'), { manual: [early, late], goal }), null);
});

test('at the stop the minutes count from the bus, which is the time the card shows there', () => {
  const board = at('11:44');
  for (const phase of ['idle', 'due', 'heading']) assert.equal(said(at('11:42'), { phase, board }).text, text(18), phase);
  assert.equal(said(at('11:42'), { phase: 'waiting', board }).text, text(16));
  assert.equal(said(at('11:58'), { phase: 'waiting', board: at('12:00') }), null);
});

test('no note once the rider has missed a bus, also while waiting for the next one', () => {
  assert.equal(said(at('11:42'), { phase: 'missed' }), null);
  const plan = { svc: 'D2', stop: 'COM 3', board: null, arrive: null, missed: { svc: 'P', stop: 'COM 3', board: null, arrive: null } };
  assert.equal(said(at('11:42'), { phase: 'waiting', board: at('11:42'), plan }), null);
});

function random(seed) {
  let a = seed;
  return () => {
    a = (a * 1_664_525 + 1_013_904_223) % 4_294_967_296;
    return a / 4_294_967_296;
  };
}

test('on random days the note is there exactly when the time on the card falls inside another class', async () => {
  const next = random(7);
  const pick = (list) => list[Math.floor(next() * list.length)];
  const answer = engine(() => []);
  const seen = { note: 0, none: 0 };
  for (let n = 0; n < 250; n++) {
    const profile = { ...DEFAULT_PROFILE, home: { stops: ['PGP'] }, term: TERM, trips: [], manual: [], listOnly: [], unresolved: [] };
    const sessions = [];
    const records = {};
    for (let i = 0; i < 5; i++) {
      const arriveByMin = 480 + 30 * Math.floor(next() * 20);
      const endMin = next() < 0.1 ? undefined : arriveByMin + pick([60, 120, 180]);
      const to = pick(['COM3', 'UTOWN', 'CLB', 'BIZ2', 'KR-MRT']);
      const name = `CS${1000 + i}`;
      const isOn = next() < 0.85;
      const weeks = isOn ? [3] : [4];
      const kind = pick(['trips', 'trips', 'manual', 'listOnly', 'unresolved']);
      if (kind === 'trips') profile.trips.push(cls(arriveByMin, endMin, to, `${name} @ ${to}`, { weeks }));
      if (kind === 'manual') profile.manual.push(cls(arriveByMin, endMin, to, name));
      if (kind === 'listOnly') profile.listOnly.push({ ...ONLINE, module: name, arriveByMin, endMin, weeks });
      if (kind === 'unresolved') profile.unresolved.push({ ...UNPLACED, module: name, arriveByMin, endMin, weeks });
      const key = kind === 'trips' || kind === 'manual' ? `4:${arriveByMin}:${to}` : null;
      const isSkipped = key !== null && next() < 0.15;
      if (isSkipped) records[key] = { kind: 'skipped', at: at('00:00') };
      sessions.push({ name, arriveByMin, endMin, to: key && to, key, isOn: isOn || kind === 'manual' });
    }
    const day = { trips: records };
    for (let minute = 420; minute < 1260; minute += 35) {
      const now = at('00:00') + minute * 60_000 + 17_000 + Math.floor(next() * 1000);
      const { body, trip } = await answer(profile, day, now);
      const { journey, overlap } = body.card;
      const leave = isAhead(body.leave, now) ? minuteOf(journey.leave) : null;
      const held = sessions
        .filter((c) => leave !== null && c.isOn && c.endMin && !(c.key && records[c.key]) && c.key !== trip.key && c.to !== body.dest.to)
        .filter((c) => c.arriveByMin <= leave && leave < c.endMin)
        .sort((a, b) => b.endMin - a.endMin);
      const ends = held.filter((c) => c.endMin === held[0].endMin).map((c) => note(c.name, c.endMin, body));
      if (ends.length) {
        seen.note++;
        assert.ok(
          ends.some((e) => e.title === overlap?.title && e.text === overlap.text),
          `${n} ${minute}: ${JSON.stringify(overlap)}`,
        );
      } else {
        seen.none++;
        assert.equal(overlap, undefined, `${n} ${minute}`);
      }
    }
  }
  assert.ok(seen.note > 200 && seen.none > 200, JSON.stringify(seen));
});
