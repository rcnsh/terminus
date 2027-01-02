import test from 'node:test';
import assert from 'node:assert/strict';
import { nextFor } from '../src/answer/next.ts';
import { blankAnswer } from '../src/answer/format.ts';
import { DEFAULT_PROFILE, classKey } from '../src/timetable/profile.ts';
import { GRAPH } from '../src/answer/graph.ts';
import { indexGraph } from '../src/answer/resolve.ts';

const MIDNIGHT = Date.parse('2026-08-27T00:00:00+08:00');
const at = (minute) => MIDNIGHT + minute * 60_000;
const clock = (ms) => new Date(ms + 8 * 3_600_000).toISOString().slice(11, 16);
const stopAt = (code) => {
  const { lat, lon } = indexGraph(GRAPH).byCode.get(code);
  return { lat, lon };
};
const NOWHERE = { lat: null, lon: null };
const HOME = { stops: ['PGP'] };
const RIDERS = {
  'on campus': { home: HOME, here: stopAt('UTOWN') },
  'at home': { home: HOME, here: stopAt('PGP') },
  'no location': { home: HOME, here: NOWHERE },
  'on campus with no home': { home: null, here: stopAt('UTOWN') },
  'no home or location': { home: null, here: NOWHERE },
};

const BUS = { quality: 'live', stop: { code: 'UTOWN', name: 'UTown', confidence: 1 } };
const deps = {
  collectArrivals: async () => new Map(),
  answerFor: async (_env, _ctx, _input, _label, now) => ({ ...blankAnswer(now, 'A bus', ''), ...BUS }),
};
const ctx = { waitUntil() {}, passThroughOnException() {} };

const lesson = (arriveByMin, endMin, more) => ({ module: `GE${arriveByMin}`, venue: 'E-Hybrid_B', day: 4, arriveByMin, endMin, ...more });
const placed = (arriveByMin) => ({
  day: 4,
  arriveByMin,
  endMin: arriveByMin + 60,
  to: 'COM3',
  label: `CS${arriveByMin} @ COM3`,
  venue: '',
});
const LESSONS = {
  'twice before the day starts': [lesson(300, 420), lesson(330, 390)],
  'at midday': [lesson(660, 780)],
  'over the end of the day': [lesson(1050, 1170)],
  'in the evening': [lesson(1200, 1320)],
  'in the evening, to midnight': [lesson(1290, 1440)],
  'in the morning and evening': [lesson(480, 600), lesson(1200, 1320)],
  'overlapping in the evening': [lesson(1140, 1320), lesson(1200, 1260)],
  'skipped in the evening': [lesson(1200, 1320, { skipped: true })],
};
const AROUND = {
  'nothing else': () => [],
  'a trip before': ([first]) => [placed(Math.max(120, first.arriveByMin - 180))],
  'a trip after': ([first]) => [placed(Math.min(1380, first.endMin + 30))],
  'trips before and after': ([first]) => [placed(Math.max(120, first.arriveByMin - 180)), placed(Math.min(1380, first.endMin + 30))],
};

const DAYS = {
  '': () => null,
  ', trips marked not going': (trips) => ({ trips: Object.fromEntries(trips.map((c) => [classKey(c), { kind: 'skipped', at: at(-60) }])) }),
  ', not on campus today': (trips) => ({ trips: { [classKey(trips[0])]: { kind: 'skipped', at: at(-60), away: true } } }),
};

function shown({ mode, dest, label, detail, arrived, refreshAt, card }, trip) {
  const words = mode === 'trip' && !arrived ? [] : [label, detail, card.upcoming];
  return { label, refreshAt: Date.parse(refreshAt), plan: JSON.stringify([mode, dest, trip.key, arrived, card.choose, words]) };
}

const LISTED = {
  'online before the day starts': [[300, 345]],
  'online at midday': [[660, 780]],
  'online over the end of the day': [[1050, 1170]],
  'online in the evening, twice': [
    [1140, 1200],
    [1260, 1440],
  ],
};
const listOnlyFor = (times) => times.map(([arriveByMin, endMin]) => ({ kind: 'online', module: 'CS1010S', day: 4, arriveByMin, endMin }));

const days = [];
for (const [when, unresolved] of Object.entries(LESSONS))
  for (const [around, tripsFor] of Object.entries(AROUND))
    for (const [where, { home, here }] of Object.entries(RIDERS))
      for (const [marked, dayFor] of Object.entries(DAYS)) {
        if (marked && around !== 'trips before and after') continue;
        const manual = tripsFor(unresolved);
        const profile = { ...DEFAULT_PROFILE, home, unresolved, manual };
        days.push({ name: `${when}, ${around}, ${where}${marked}`, here, rider: { userId: 'u', profile, day: dayFor(manual) } });
      }

const listedDays = [];
for (const [when, times] of Object.entries(LISTED))
  for (const [around, tripsFor] of Object.entries({ ...AROUND, 'a trip tomorrow': () => [{ ...placed(600), day: 5 }] }))
    for (const [where, { home, here }] of Object.entries(RIDERS).slice(0, 3))
      for (const [marked, dayFor] of Object.entries(DAYS)) {
        if (marked && around !== 'trips before and after') continue;
        const listOnly = listOnlyFor(times);
        const manual = tripsFor(listOnly);
        const profile = { ...DEFAULT_PROFILE, home, listOnly, manual };
        listedDays.push({ name: `${when}, ${around}, ${where}${marked}`, here, rider: { userId: 'u', profile, day: dayFor(manual) } });
      }
days.push(...listedDays);

test('whenever a plan changes only because time passed, every earlier answer said to ask again by then', async () => {
  const late = [];
  for (const { name, here, rider } of days) {
    const ask = { at: here, place: null, to: null, h12: false };
    let was = null;
    let told = 0;
    for (let minute = 0; minute < 1440; minute++) {
      const { body, trip } = await nextFor({}, ctx, deps, rider, ask, at(minute));
      const now = shown(body, trip);
      if (was && now.plan !== was.plan) {
        if (told > at(minute)) late.push(`${name}: ${clock(at(minute))} "${was.label}" to "${now.label}", told ${clock(told)}`);
        told = 0;
      }
      told = Math.max(told, now.refreshAt);
      was = now;
    }
  }
  assert.deepEqual(late, []);
});

const WORDS_AND_TIMES = ['label', 'detail', 'refreshAt', 'title', 'line', 'glance', 'staleAt', 'nextChangeAt'];
const withoutWords = (body) => JSON.parse(JSON.stringify(body, (key, value) => (WORDS_AND_TIMES.includes(key) ? undefined : value)));

test('an online class changes no trip, way home, origin, mode or wake, and only the words for a day without trips', async () => {
  const env = { TRIPS: {}, VAPID_PRIVATE_KEY: 'x' };
  const wrong = [];
  let kept = 0;
  let over = 0;
  for (const { name, here, rider } of listedDays) {
    const ask = { at: here, place: null, to: null, h12: false };
    const plain = { ...rider, profile: { ...rider.profile, listOnly: [] } };
    const last = Math.max(...rider.profile.listOnly.map((u) => u.endMin));
    const isTripDay = rider.profile.manual.some((c) => c.day === 4);
    for (let minute = 0; minute < 1440; minute += 15) {
      const [with_, without] = [
        await nextFor(env, ctx, deps, rider, ask, at(minute)),
        await nextFor(env, ctx, deps, plain, ask, at(minute)),
      ];
      if (with_.wakeAt !== without.wakeAt || with_.trip.key !== without.trip.key) wrong.push(`${name}: ${clock(at(minute))} wake or trip`);
      assert.deepEqual(with_.update, without.update, name);
      const isEmpty = without.body.mode === 'free' && without.body.label === 'No timetable yet';
      const isListedAhead = without.body.label === 'Done for today' && minute < last;
      if (isListedAhead) {
        assert.match(with_.body.label, /^No (more )?campus trips today$/, name);
        assert.deepEqual(withoutWords(with_.body), withoutWords(without.body), name);
        if (rider.profile.manual.length) assert.equal(with_.body.detail, without.body.detail, name);
        kept++;
      } else if (!isTripDay && !isEmpty && minute >= last && minute < DEFAULT_PROFILE.dayEndMin) {
        if (with_.body.mode === 'trip') assert.equal(with_.body.label, without.body.label, name);
        else assert.equal(with_.body.label, 'No more campus trips today', name);
        assert.deepEqual(withoutWords(with_.body), withoutWords(without.body), name);
        over++;
      } else if (!isEmpty && JSON.stringify(with_.body) !== JSON.stringify(without.body)) {
        const [a, b] = [with_.body, without.body];
        const isSameHeadline =
          !isTripDay && a.mode === b.mode && a.label === b.label && (!rider.profile.manual.length || a.detail === b.detail);
        if (!isSameHeadline) wrong.push(`${name}: ${clock(at(minute))} "${b.label}" to "${a.label}"`);
      }
    }
  }
  assert.deepEqual(wrong, []);
  assert.ok(kept > 0);
  assert.ok(over > 0);
});
