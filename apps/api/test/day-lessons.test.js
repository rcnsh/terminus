import test from 'node:test';
import assert from 'node:assert/strict';

import { installGlobals, makeCtx, makeDurableObjects, makeEnv, makeFetch } from './_stubs.mjs';
import { makeD1 } from './_d1.mjs';
import worker from '../src/index.ts';
import { openSession } from '../src/accounts/accounts.ts';
import { Trip } from '../src/push/tripdo.ts';

const at = (date, time) => Date.parse(`${date}T${time}:00+08:00`);
const [SUN, TUE, WED, THU] = ['2026-08-30', '2026-08-25', '2026-08-26', '2026-08-27'];
const TERM = { acadYear: '2026/2027', semester: 1 };
const WEEKS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13];
const SEMINAR = { module: 'GEA1000', venue: 'E-Hybrid_B', day: 4, arriveByMin: 660, endMin: 780, weeks: [3, 4, 5] };
const IDENTITY = { module: 'GEA1000', venue: 'E-Hybrid_B', day: 4, arriveByMin: 660, endMin: 780 };
const LAB = { day: 1, arriveByMin: 600, endMin: 720, to: 'COM3', label: 'CS1010S @ COM3', venue: 'COM3-0120', weeks: WEEKS };
const LECTURE = { day: 3, arriveByMin: 540, endMin: 660, to: 'BIZ2', label: 'MA2001 @ LT19', venue: 'LT19', weeks: WEEKS };
const BUSES = [{ name: 'D2', arrivalTime: '4', nextArrivalTime: '14', passengers: 'low' }];
const thursday = (arriveByMin, to = 'UTOWN') => ({ day: 4, arriveByMin, endMin: arriveByMin + 60, to, label: `CS2030 @ ${to}`, venue: '' });

async function student(profile, now) {
  const fetchImpl = makeFetch({ byStop: { PGP: BUSES, UTOWN: BUSES, COM3: BUSES, CLB: BUSES } });
  installGlobals(fetchImpl, now);
  const env = { ...makeEnv(), DB: makeD1() };
  env.TRIPS = makeDurableObjects(Trip, () => env);
  env.DB._db.prepare('INSERT INTO users (id, email, created, last_seen) VALUES (?, NULL, ?, ?)').run('u', now, now);
  const full = { home: { stops: ['PGP'] }, term: TERM, trips: [LAB, LECTURE], ...profile };
  env.DB._db.prepare('INSERT INTO profiles VALUES (?, ?, 1)').run('u', JSON.stringify(full));
  const authorization = `Bearer ${await openSession(env.DB, 'u', 'device', 'Phone', now)}`;
  let clock = now;
  Date.now = () => clock;
  const send = async (path, method = 'GET', body = undefined, lang = 'en') => {
    const ctx = makeCtx();
    const headers = { authorization, 'accept-language': lang, 'content-type': 'application/json' };
    const res = await worker.fetch(
      new Request(`https://bus.example.test${path}`, { method, headers, body: body && JSON.stringify(body) }),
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
    next: (query = '', lang) => send(`/api/me/next${query}`, 'GET', undefined, lang),
    day: (query = '', lang) => send(`/api/me/day${query}`, 'GET', undefined, lang),
    signal: (body) => send('/api/me/signal', 'POST', body),
    edit: async (change) => {
      const { limits: _limits, ...doc } = await send('/api/me/profile');
      change(doc);
      await send('/api/me/profile', 'PUT', doc);
    },
    to: (ms) => (clock = ms),
    calls: () => fetchImpl.requests.length,
  };
}

const says = ({ card }) => [card.kind, card.heading, card.title];
const rows = ({ items }) => items.map((i) => [i.kind, i.title, i.status]);

test('Thursday 10:30, GEA1000 at 11:00 has no stop: the card leads with it and opens that lesson', async () => {
  const s = await student({ unresolved: [SEMINAR] }, at(THU, '10:30'));
  const a = await s.next();
  assert.deepEqual(says(a), ['free', 'Thu · 11:00', 'GEA1000 needs a stop']);
  assert.equal(a.detail, 'Choose where to get off for your hybrid class.');
  assert.deepEqual(a.card.choose, { label: 'Choose a stop', lesson: IDENTITY });
  assert.equal(a.card.glance, 'Needs a stop');
  assert.equal(a.card.line, 'GEA1000 needs a stop · starts 11:00');
  assert.equal(a.refreshAt, '2026-08-27T05:00:00Z', 'it goes when the class ends');
  assert.deepEqual([a.leave ?? null, a.card.journey, a.card.remindAt, a.card.leaveBy, a.card.upcoming], [null, null, null, null, null]);
  assert.equal('needsStop' in a, false);

  const { items, note } = await s.day();
  assert.equal(note, null);
  assert.deepEqual(items, [
    {
      kind: 'lesson',
      reason: 'stop',
      key: 'lesson:4:660:780:GEA1000:E-Hybrid_B',
      label: 'GEA1000',
      title: 'GEA1000',
      line: 'Needs a stop',
      status: 'later',
      startsAt: '2026-08-27T03:00:00Z',
      endsAt: '2026-08-27T05:00:00Z',
      venue: 'E-Hybrid_B',
      removable: false,
      choose: { label: 'Choose a stop', lesson: IDENTITY },
    },
  ]);
  assert.equal(s.calls(), 0, 'a class with no stop asks no feed');
});

test('the prompt is worded in Chinese, and a named venue is named', async () => {
  const s = await student({ unresolved: [{ ...SEMINAR, venue: 'OTHER-01' }] }, at(THU, '10:30'));
  assert.equal((await s.next()).detail, 'Choose where to get off for OTHER-01.');
  const zh = await s.next('', 'zh-CN');
  assert.deepEqual(says(zh), ['free', '周四 · 11:00', 'GEA1000 需要选择车站']);
  assert.equal(zh.detail, '为 OTHER-01 选择下车的车站。');
  assert.deepEqual([zh.card.glance, zh.card.choose.label], ['需要选择车站', '选择车站']);
  assert.equal((await s.day('', 'zh-CN')).items[0].line, '需要选择车站');
  assert.equal((await s.next('?h12=1')).card.heading, 'Thu · 11:00\u00a0AM');
});

test('choosing CLB for it gives travel advice on the card and in Today', async () => {
  const s = await student({ unresolved: [SEMINAR] }, at(THU, '10:30'));
  await s.next();
  await s.edit((p) => {
    p.unresolved = [];
    p.trips.push({
      ...LAB,
      day: 4,
      arriveByMin: 660,
      endMin: 780,
      weeks: [3, 4, 5],
      to: 'CLB',
      label: 'GEA1000 @ E-Hybrid_B',
      venue: 'E-Hybrid_B',
    });
  });
  const a = await s.next();
  assert.equal(a.card.kind, 'class');
  assert.equal(a.dest.to, 'CLB');
  assert.ok(a.leave);
  assert.equal(a.card.choose, undefined);
  assert.deepEqual(rows(await s.day()), [['class', 'GEA1000 @ E-Hybrid_B', 'next']]);
});

test('outside its teaching weeks, on a holiday, after its term, skipped or over, it asks for nothing', async () => {
  const quiet = async (lesson, now) => {
    const s = await student({ unresolved: [lesson] }, now);
    const a = await s.next();
    assert.deepEqual([a.label, a.card.choose], ['No campus trips today', undefined], new Date(now).toISOString());
    assert.deepEqual(
      (await s.day()).items.filter((i) => i.choose),
      [],
    );
  };
  await quiet(SEMINAR, at('2026-08-20', '10:30'));
  await quiet({ ...SEMINAR, weeks: WEEKS }, at('2026-09-24', '10:30'));
  await quiet({ ...SEMINAR, weeks: WEEKS }, at('2026-11-26', '10:30'));
  await quiet({ ...SEMINAR, day: 1, weeks: WEEKS }, at('2026-11-09', '10:30'));
  await quiet({ ...SEMINAR, skipped: true }, at(THU, '10:30'));
  await quiet(SEMINAR, at(THU, '13:00'));
  await quiet(SEMINAR, at(TUE, '10:30'));
});

test('a class over keeps its place in Today with nothing to choose', async () => {
  const s = await student({ unresolved: [SEMINAR] }, at(THU, '12:59'));
  assert.ok((await s.next()).card.choose);
  s.to(at(THU, '13:00'));
  const [row] = (await s.day()).items;
  assert.deepEqual([row.status, row.line, row.choose], ['done', null, null]);
});

test('skipping the class takes the prompt away and restoring it brings it back', async () => {
  const s = await student({ unresolved: [SEMINAR] }, at(THU, '10:30'));
  await s.edit((p) => (p.unresolved[0].skipped = true));
  assert.equal((await s.next()).label, 'No campus trips today');
  assert.deepEqual((await s.day()).items, []);
  await s.edit((p) => delete p.unresolved[0].skipped);
  assert.equal((await s.next()).label, 'GEA1000 needs a stop');
  assert.equal((await s.day()).items.length, 1);
});

for (const [when, start, order] of [
  ['before', 840, ['lesson', 'class']],
  ['after', 640, ['class', 'lesson']],
])
  test(`a class with no stop ${when} a trip: the trip keeps the card, its origin, its times and its feed calls`, async () => {
    const trips = [thursday(start), thursday(900, 'COM3')];
    const with_ = await student({ trips, unresolved: [SEMINAR] }, at(THU, '10:15'));
    const [a, day] = [await with_.next(), await with_.day()];
    const calls = with_.calls();
    const without = await student({ trips }, at(THU, '10:15'));
    const [b, plain] = [await without.next(), await without.day()];
    assert.deepEqual(a, b);
    assert.deepEqual(
      day.items.filter((i) => i.kind === 'class'),
      plain.items,
    );
    assert.deepEqual(
      day.items.slice(0, 2).map((i) => i.kind),
      order,
    );
    assert.equal(calls, without.calls());
    assert.ok(calls > 0);
  });

test('once the only trip is off for today, the class with no stop leads, and undo gives the trip back', async () => {
  const s = await student({ trips: [thursday(840)], unresolved: [SEMINAR] }, at(THU, '10:30'));
  await s.signal({ kind: 'skipped', trip: '4:840:UTOWN' });
  const a = await s.next();
  assert.equal(a.label, 'GEA1000 needs a stop');
  assert.deepEqual(
    a.card.actions.map((x) => x.id),
    ['reset'],
  );
  await s.signal({ kind: 'reset', trip: '4:840:UTOWN' });
  assert.equal((await s.next()).dest.to, 'UTOWN');
});

test('not on campus today: no class is asked about', async () => {
  const s = await student({ trips: [thursday(840)], unresolved: [SEMINAR] }, at(THU, '10:30'));
  await s.signal({ kind: 'away' });
  const a = await s.next();
  assert.equal(a.label, 'Not on campus today');
  assert.notEqual(a.card.upcoming?.when, 'Today');
  assert.deepEqual((await s.day()).items, []);
});

test('an evening class with no stop is asked about past the usual hours, and over the way home once it is near', async () => {
  const late = { ...SEMINAR, arriveByMin: 1140, endMin: 1260 };
  const s = await student({ unresolved: [late] }, at(THU, '18:30'));
  const ON_CAMPUS = '?lat=1.303876&lon=103.774621&acc=10';
  assert.equal((await s.next()).label, 'GEA1000 needs a stop');
  assert.equal((await s.next(ON_CAMPUS)).label, 'GEA1000 needs a stop');
  assert.equal(s.calls(), 0);
  s.to(at(THU, '21:00'));
  assert.equal((await s.next()).label, 'Done for today');
  s.to(at(THU, '00:30'));
  assert.equal((await s.next(ON_CAMPUS)).dest.why, 'home', 'the way home after midnight comes first');
});

test('the way home says to ask again when an evening class with no stop is near enough to take the card', async () => {
  const s = await student({ trips: [], unresolved: [{ ...SEMINAR, arriveByMin: 1200, endMin: 1320 }] }, at(THU, '18:10'));
  const ON_CAMPUS = '?lat=1.303876&lon=103.774621&acc=10';
  const home = await s.next(ON_CAMPUS);
  assert.deepEqual([home.dest.why, home.refreshAt], ['home', '2026-08-27T10:30:00Z']);
  s.to(Date.parse(home.refreshAt));
  assert.equal((await s.next(ON_CAMPUS)).label, 'GEA1000 needs a stop');
});

test('a class under way keeps the card from the way home until it ends', async () => {
  const s = await student({ unresolved: [{ ...SEMINAR, arriveByMin: 990, endMin: 1110 }] }, at(THU, '18:05'));
  const ON_CAMPUS = '?lat=1.303876&lon=103.774621&acc=10';
  assert.equal((await s.next(ON_CAMPUS)).label, 'GEA1000 needs a stop');
  s.to(at(THU, '18:30'));
  assert.equal((await s.next(ON_CAMPUS)).dest.why, 'home');
});

test('with only classes that need stops and none today, the day has no campus trips and says to add stops', async () => {
  const s = await student({ trips: [], unresolved: [{ ...SEMINAR, weeks: [3, 4, 7] }] }, at(TUE, '10:30'));
  const a = await s.next();
  const hint = 'Add stops for your classes in Settings → Timetable.';
  assert.deepEqual([a.label, a.detail, a.card.glance], ['No campus trips today', hint, 'No trips']);
  assert.deepEqual(a.card.upcoming, { when: 'Thursday', title: 'GEA1000 at 11:00', where: 'Needs a stop', off: hint });
  const zh = await s.next('', 'zh-CN');
  assert.deepEqual([zh.label, zh.detail, zh.card.glance], ['今天没有校园行程', '请在“设置”→“课表”中为课程选择车站。', '没有行程']);
  assert.deepEqual([zh.card.upcoming.where, zh.card.upcoming.off], ['需要选择车站', zh.detail]);
  s.to(at('2026-09-22', '10:30'));
  assert.equal((await s.next()).card.upcoming.off, 'Recess week');
  s.to(at('2026-10-06', '10:30'));
  const over = await s.next();
  assert.deepEqual([over.label, over.detail, over.card.upcoming], ['No campus trips today', 'No campus trips coming up', null]);
});

test('Tuesday 13:30 with only an online tutorial: no campus trips, and Wednesday’s lecture with its stop', async () => {
  const s = await student({}, at(TUE, '13:30'));
  const a = await s.next();
  assert.deepEqual([a.label, a.card.title, a.card.glance], ['No campus trips today', 'No campus trips today', 'No trips']);
  assert.deepEqual(a.card.upcoming, { when: 'Tomorrow · Wed', title: 'MA2001 at 09:00', where: 'At LT19 · get off at BIZ 2', off: null });
  const zh = await s.next('', 'zh-CN');
  assert.deepEqual([zh.label, zh.card.glance], ['今天没有校园行程', '没有行程']);
});

test('a free Sunday has no campus trips, and an empty timetable still says so', async () => {
  assert.equal((await (await student({}, at(SUN, '10:30'))).next()).label, 'No campus trips today');
  const empty = await (await student({ trips: [], term: null }, at(SUN, '10:30'))).next();
  assert.deepEqual([empty.label, empty.card.glance, empty.card.upcoming], ['No timetable yet', 'Set up', null]);
});

test('after the last trip there are no more campus trips, said the same in both languages', async () => {
  const s = await student({ trips: [thursday(540), LAB] }, at(THU, '10:30'));
  assert.equal((await s.next()).label, 'No more campus trips today');
  assert.equal((await s.next('', 'zh-CN')).label, '今天没有其他校园行程了');
});

test('the next class shown is the next one, with or without a stop', async () => {
  const s = await student({ unresolved: [SEMINAR] }, at(WED, '11:30'));
  const { card, detail } = await s.next();
  assert.deepEqual(card.upcoming, { when: 'Tomorrow · Thu', title: 'GEA1000 at 11:00', where: 'Needs a stop', off: null });
  assert.equal(detail, 'Next: GEA1000, tomorrow 11:00');
});

const ONLINE = { kind: 'online', module: 'CS1010S', day: 4, arriveByMin: 840, endMin: 960, weeks: [3, 4, 5] };
const TBA = { kind: 'venueTba', module: 'MA2001', day: 4, arriveByMin: 540, endMin: 660, weeks: [3, 4, 5] };
const ON_CAMPUS = '?lat=1.303876&lon=103.774621&acc=10';

test('a day with only an online class and one without a venue: no campus trips, both listed by time, no feed asked', async () => {
  const s = await student({ listOnly: [ONLINE, TBA] }, at(THU, '10:30'));
  const a = await s.next();
  assert.deepEqual([a.label, a.card.glance, a.card.choose], ['No campus trips today', 'No trips', undefined]);
  assert.deepEqual([a.dest, a.leave ?? null, a.card.remindAt, a.card.journey, a.card.actions], [null, null, null, null, []]);
  const { items, note, dayEnd } = await s.day();
  assert.deepEqual([note, dayEnd], [null, '2026-08-27T10:00:00Z']);
  assert.deepEqual(items, [
    {
      kind: 'lesson',
      reason: 'venueTba',
      key: 'lesson:4:540:660:MA2001:venueTba',
      label: 'MA2001',
      title: 'MA2001',
      line: 'Venue TBA',
      status: 'later',
      startsAt: '2026-08-27T01:00:00Z',
      endsAt: '2026-08-27T03:00:00Z',
      removable: false,
      choose: null,
    },
    {
      kind: 'lesson',
      reason: 'online',
      key: 'lesson:4:840:960:CS1010S:online',
      label: 'CS1010S',
      title: 'CS1010S',
      line: 'Online',
      status: 'later',
      startsAt: '2026-08-27T06:00:00Z',
      endsAt: '2026-08-27T08:00:00Z',
      removable: false,
      choose: null,
    },
  ]);
  assert.deepEqual(
    (await s.day('', 'zh-CN')).items.map((i) => i.line),
    ['地点待定', '线上'],
  );
  assert.equal((await s.next('', 'zh-CN')).label, '今天没有校园行程');
  s.to(at(THU, '11:00'));
  assert.deepEqual(
    (await s.day()).items.map((i) => [i.status, i.line]),
    [
      ['done', 'Venue TBA'],
      ['later', 'Online'],
    ],
  );
  assert.equal(s.calls(), 0);
});

test('a class with nowhere to travel to is listed only in its teaching weeks, and not in a break, on a holiday or after the term', async () => {
  for (const lesson of [ONLINE, TBA]) {
    const listed = async (more, now) => (await (await student({ trips: [], listOnly: [{ ...lesson, ...more }] }, now)).day()).items.length;
    const weekly = { weeks: undefined };
    assert.equal(await listed({}, at(THU, '10:30')), 1);
    assert.equal(await listed(weekly, at(THU, '10:30')), 1);
    assert.equal(await listed({}, at('2026-08-20', '10:30')), 0, 'week 2');
    assert.equal(await listed({}, at(TUE, '10:30')), 0, 'another day');
    assert.equal(await listed(weekly, at('2026-09-24', '10:30')), 0, 'recess week');
    assert.equal(await listed(weekly, at('2026-11-19', '10:30')), 0, 'reading week');
    assert.equal(await listed(weekly, at('2026-12-10', '10:30')), 0, 'vacation');
    assert.equal(await listed({ ...weekly, day: 1 }, at('2026-11-09', '10:30')), 0, 'Deepavali, observed');
    assert.equal(await listed({ ...weekly, day: 1 }, at('2026-11-02', '10:30')), 1, 'the Monday before');
  }
});

const CAMPUS = [thursday(600), thursday(840, 'COM3')];
for (const [where, lesson] of [
  ['before the first class', { arriveByMin: 480, endMin: 540 }],
  ['between two classes', { arriveByMin: 720, endMin: 780 }],
  ['at the same time as a class', { arriveByMin: 840, endMin: 900 }],
  ['after the last class', { arriveByMin: 960, endMin: 1080 }],
])
  for (const base of [ONLINE, TBA])
    test(`${base.kind}, ${where}: every trip, origin, time, reminder, trip home and feed call is as without it`, async () => {
      const walk = async (listOnly) => {
        const s = await student({ trips: CAMPUS, listOnly }, at(THU, '07:30'));
        const seen = [];
        for (const time of ['07:30', '08:30', '09:20', '11:00', '12:30', '13:25', '15:00', '17:30', '18:30', '21:00']) {
          s.to(at(THU, time));
          for (const query of ['', ON_CAMPUS, `?place=_home`]) seen.push([time, query, await s.next(query)]);
          const { items } = await s.day();
          seen.push([time, items.filter((i) => i.kind === 'class')]);
          assert.equal(items.filter((i) => i.kind === 'lesson').length, listOnly.length, time);
        }
        return { seen, calls: s.calls() };
      };
      const [with_, without] = [await walk([{ ...base, ...lesson }]), await walk([])];
      assert.deepEqual(with_, without);
      assert.ok(without.calls > 0);
    });

test('a class at the same time as an online one comes first, and both are shown', async () => {
  const s = await student({ trips: CAMPUS, listOnly: [ONLINE] }, at(THU, '08:30'));
  assert.deepEqual(rows(await s.day()), [
    ['class', 'CS2030 @ UTOWN', 'next'],
    ['class', 'CS2030 @ COM3', 'later'],
    ['lesson', 'CS1010S', 'later'],
  ]);
});

test('with an online class still to come in the evening the day is not done, until it ends', async () => {
  const evening = { ...ONLINE, arriveByMin: 1140, endMin: 1260 };
  const plain = await (await student({}, at(THU, '18:30'))).next(ON_CAMPUS);
  const s = await student({ listOnly: [evening] }, at(THU, '00:30'));
  const words = ({ mode, label, card }) => [mode, label, card.glance, card.line];
  const none = ['rest', 'No campus trips today', 'No trips', 'No campus trips today · Next: CS1010S @ COM3, Monday 10:00'];
  assert.deepEqual(words(await s.next()), none);
  s.to(at(THU, '18:30'));
  const a = await s.next();
  assert.deepEqual([words(a), a.refreshAt], [none, '2026-08-27T13:00:00Z']);
  assert.equal((await s.day()).dayEnd, '2026-08-27T13:00:00Z');
  const home = await s.next(ON_CAMPUS);
  assert.deepEqual([home.dest.why, home], ['home', plain], 'the way home is the same');
  s.to(at(THU, '21:00'));
  assert.deepEqual(words(await s.next()).slice(0, 3), ['rest', 'Done for today', 'Done today']);
  const after = await student({ trips: [thursday(600)], listOnly: [evening] }, at(THU, '18:30'));
  const later = await after.next();
  assert.deepEqual(words(later).slice(0, 3), ['rest', 'No more campus trips today', 'No trips']);
  assert.equal(later.card.upcoming.title, 'CS2030 at 10:00');
  const before = await student({ trips: [thursday(600)], listOnly: [evening] }, at(THU, '05:00'));
  assert.deepEqual(words(await before.next()).slice(0, 3), ['rest', 'Day starts 06:00', 'From 06:00']);
});

const MORNING = { ...ONLINE, arriveByMin: 600, endMin: 660 };
const [NONE, NO_MORE, DONE] = ['No campus trips today', 'No more campus trips today', 'Done for today'];
const MIDNIGHT = '24:00';
for (const [day, profile, steps] of [
  [
    'one online class',
    { listOnly: [ONLINE] },
    [
      ['08:00', 'free', NONE, '16:00'],
      ['14:30', 'free', NONE, '16:00'],
      ['15:59', 'free', NONE, '16:00'],
      ['16:00', 'free', NO_MORE, '18:00'],
      ['18:00', 'rest', DONE, MIDNIGHT],
    ],
  ],
  [
    'one class without a venue',
    { listOnly: [TBA] },
    [
      ['10:59', 'free', NONE, '11:00'],
      ['11:00', 'free', NO_MORE, '18:00'],
    ],
  ],
  [
    'an online class in the morning and one in the afternoon',
    { listOnly: [MORNING, ONLINE] },
    [
      ['10:30', 'free', NONE, '16:00'],
      ['12:00', 'free', NONE, '16:00'],
      ['16:00', 'free', NO_MORE, '18:00'],
    ],
  ],
  [
    'a campus class, then an online one',
    { trips: [thursday(600)], listOnly: [ONLINE] },
    [
      ['10:15', 'free', NO_MORE, '18:00'],
      ['15:59', 'free', NO_MORE, '18:00'],
      ['16:00', 'free', NO_MORE, '18:00'],
      ['18:00', 'rest', DONE, MIDNIGHT],
    ],
  ],
  [
    'an online class that ends with the day',
    { listOnly: [{ ...ONLINE, endMin: 1080 }] },
    [
      ['17:59', 'free', NONE, '18:00'],
      ['18:00', 'rest', DONE, MIDNIGHT],
    ],
  ],
  [
    'an online class before the day starts',
    { dayStartMin: 720, listOnly: [MORNING] },
    [
      ['10:59', 'rest', NONE, '11:00'],
      ['11:00', 'rest', NO_MORE, '12:00'],
      ['12:00', 'free', NO_MORE, '18:00'],
    ],
  ],
  [
    'an online class in a day that ends late',
    { dayEndMin: 1380, listOnly: [{ ...ONLINE, arriveByMin: 1200, endMin: 1320 }] },
    [
      ['21:59', 'free', NONE, '22:00'],
      ['22:00', 'free', NO_MORE, '23:00'],
      ['23:00', 'rest', DONE, MIDNIGHT],
    ],
  ],
])
  test(`${day}: Now changes its words when the last class ends, and says when to ask again`, async () => {
    const s = await student(profile, at(THU, '00:30'));
    const midnight = at(THU, '00:00');
    for (const [time, mode, label, until] of steps) {
      s.to(at(THU, time));
      const a = await s.next();
      const refresh = (Date.parse(a.refreshAt) - midnight) / 60_000;
      const hhmm = `${String(Math.floor(refresh / 60)).padStart(2, '0')}:${String(refresh % 60).padStart(2, '0')}`;
      assert.deepEqual([time, a.mode, a.label, hhmm], [time, mode, label, until]);
    }
    assert.equal(s.calls(), 0);
  });

test('not on campus today keeps its words when an online class ends, and asks at no extra time', async () => {
  const s = await student({ trips: [thursday(1000)], listOnly: [ONLINE] }, at(THU, '14:30'));
  await s.signal({ kind: 'away' });
  const plain = await student({ trips: [thursday(1000)] }, at(THU, '14:30'));
  await plain.signal({ kind: 'away' });
  assert.deepEqual(await s.next(), await plain.next());
});

test('a timetable with nothing but online classes is a timetable', async () => {
  const s = await student({ trips: [], listOnly: [ONLINE] }, at(TUE, '10:30'));
  const a = await s.next();
  assert.deepEqual([a.label, a.detail, a.card.glance], ['No campus trips today', 'No campus trips coming up', 'No trips']);
  assert.equal(a.card.upcoming, null);
  s.to(at(THU, '10:30'));
  assert.equal((await s.next()).label, 'No campus trips today');
  s.to(at('2026-12-28', '10:30'));
  const share = 'https://nusmods.com/timetable/sem-1/share?CS1010S=TUT:1';
  const over = await student({ trips: [], listOnly: [ONLINE], share }, at('2026-12-28', '10:30'));
  assert.match((await over.next()).detail, /^Your timetable is for Sem 1 2026\/27/);
});

test('taking a trip off, or the whole day on campus, leaves online classes listed, and undo brings the trip back', async () => {
  const s = await student({ trips: [thursday(840)], listOnly: [ONLINE, TBA], unresolved: [SEMINAR] }, at(THU, '08:30'));
  const titles = async () => (await s.day()).items.map((i) => i.title);
  const whole = ['MA2001', 'GEA1000', 'CS2030 @ UTOWN', 'CS1010S'];
  assert.deepEqual(await titles(), whole);
  await s.signal({ kind: 'skipped', trip: '4:840:UTOWN' });
  assert.deepEqual(await titles(), ['MA2001', 'GEA1000', 'CS1010S']);
  await s.signal({ kind: 'reset', trip: '4:840:UTOWN' });
  assert.deepEqual(await titles(), whole);
  await s.signal({ kind: 'away' });
  assert.deepEqual(await titles(), ['MA2001', 'CS1010S']);
  assert.equal((await s.next()).label, 'Not on campus today');
  await s.signal({ kind: 'back' });
  assert.deepEqual(await titles(), whole);
});
