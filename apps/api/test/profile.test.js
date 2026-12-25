import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_PROFILE,
  GAP_RETURN_MIN,
  MAX_VENUE_WALK_S,
  PROFILE_LIMITS,
  isResting,
  nextClass,
  parseProfile,
  nextTripFor,
  restDetail,
  restLabel,
  timingFor,
  upcomingClass,
} from '../src/timetable/profile.ts';
import { withLang } from '../src/i18n.ts';
import { pinnable, readProfile } from '../src/accounts/profiles.ts';
import { GRAPH, GRAPH_PUBLIC } from '../src/answer/graph.ts';
import { allLandmarks, landmark } from '../src/answer/landmarks.ts';

const STOPS = new Set(['PGP', 'COM3', 'UTOWN', 'KR-MRT', 'LT27']);
const isStop = (c) => STOPS.has(c);

const thu = (h, m = 0) => Date.UTC(2026, 7, 27, h - 8, m);

function profile(trips, extra = {}) {
  return {
    ...structuredClone(DEFAULT_PROFILE),
    home: { lat: 1.2918, lon: 103.7804, stops: ['PGP'] },
    manual: trips,
    ...extra,
  };
}

const cls = (startH, endH, to, label = to) => ({ day: 4, arriveByMin: startH * 60, endMin: endH * 60, to, label, venue: '' });

const HALVES = /\\ud[89a-f]/i;
const TRAM = '\u{1f68b}';

test('a name or venue is cut and tidied to whole characters', () => {
  const venueOf = (venue) => parseProfile({ manual: [{ ...cls(10, 12, 'COM3', 'Lab'), venue }] }, isStop).profile.manual[0].venue;
  const x = 'x'.repeat(39);
  assert.equal(venueOf(`${x}${TRAM}`), x, 'the character the cut goes through is left out');
  assert.equal(venueOf(`${x.slice(1)}${TRAM}Y`), `${x.slice(1)}${TRAM}`);
  assert.equal(venueOf(`LT  15${TRAM.slice(0, 1)}`), 'LT 15');
  const half = TRAM.slice(0, 1);
  const r = parseProfile(
    {
      trips: [cls(10, 12, 'COM3', `Lab ${half} 2${TRAM}`)],
      places: [{ key: 'a', label: `Hall${TRAM.slice(1)} 4`, to: 'PGP' }],
      once: [{ date: '2026-08-27', arriveByMin: 600, to: 'PGP', label: `${half}Gym` }],
      share: `https://nusmods.com/${half}`,
    },
    isStop,
  );
  assert.deepEqual(
    [r.profile.trips[0].label, r.profile.places[0].label, r.profile.once[0].label, r.profile.share],
    [`Lab 2${TRAM}`, 'Hall 4', 'Gym', 'https://nusmods.com/'],
  );
  assert.equal(parseProfile({ manual: [cls(10, 12, 'COM3', half)] }, isStop).ok, false, 'half a character is no name');
});

test('a saved profile with half a character in it is repaired as it is read, retired stops or not', () => {
  const saved = (to) => ({
    ...structuredClone(DEFAULT_PROFILE),
    manual: [{ ...cls(10, 12, 'COM3', `Lab ${TRAM[0]}`), venue: `${'x'.repeat(39)}${TRAM[0]}` }, cls(13, 14, to)],
    places: [{ key: 'a', label: `Hall 4${TRAM[1]}`, to: 'PGP' }],
    share: `https://nusmods.com/${TRAM[0]}`,
  });
  for (const to of ['PGP', 'RETIRED']) {
    const p = readProfile(saved(to), GRAPH);
    assert.doesNotMatch(JSON.stringify(p), HALVES, to);
    assert.deepEqual([p.manual[0].label.trim(), p.manual[0].venue, p.places[0].label], ['Lab', 'x'.repeat(39), 'Hall 4']);
  }
});

test('before the first class: to it, from home', () => {
  const p = nextTripFor(profile([cls(10, 12, 'COM3'), cls(13, 14, 'LT27')]), thu(8));
  assert.deepEqual([p.to, p.why, p.from], ['COM3', 'class', 'PGP']);
});

test('between close classes: to the next, from the last venue', () => {
  const p = nextTripFor(profile([cls(10, 12, 'COM3'), cls(13, 14, 'LT27')]), thu(12, 10));
  assert.deepEqual([p.to, p.why, p.from], ['LT27', 'class', 'COM3']);
});

test('a class counts as next until it starts', () => {
  const p = nextTripFor(profile([cls(10, 12, 'COM3')]), thu(9, 59));
  assert.equal(p.to, 'COM3');
});

test('home since the last class: the next trip starts from home, however short the gap', () => {
  const tt = [cls(10, 12, 'COM3'), cls(13, 14, 'LT27')];
  const none = { skipped: new Set(), done: new Set() };
  const seen = nextTripFor(profile(tt), thu(12, 40), { ...none, done: new Set(['home:720']) });
  assert.deepEqual([seen.to, seen.from, seen.fromVenue], ['LT27', 'PGP', null]);
  const homeBy = new Map([['home:720', thu(12, 30)]]);
  assert.equal(nextTripFor(profile(tt), thu(12, 20), { ...none, homeBy }).from, 'COM3', 'still on the way');
  assert.equal(nextTripFor(profile(tt), thu(12, 30), { ...none, homeBy }).from, 'PGP');
  assert.equal(nextTripFor(profile(tt), thu(12, 40), none).from, 'COM3');
});

test('a gap longer than gapHours sends you home, then back', () => {
  const tt = [cls(10, 12, 'COM3'), cls(16, 18, 'UTOWN')];
  const during = nextTripFor(profile(tt), thu(12, 5));
  assert.deepEqual([during.to, during.why, during.from], ['PGP', 'gap-home', 'COM3']);

  const back = nextTripFor(profile(tt), thu(16) - GAP_RETURN_MIN * 60_000);
  assert.deepEqual([back.to, back.why, back.from], ['UTOWN', 'class', 'PGP']);
});

test('a class at the home stop after a long gap is planned from the last class, not from home to home', () => {
  const tt = [cls(10, 12, 'COM3'), cls(16, 18, 'UTOWN')];
  for (const at of [thu(12, 30), thu(14), thu(15, 30)]) {
    const p = nextTripFor(profile(tt, { home: { stops: ['UTOWN'] } }), at);
    assert.deepEqual([p.to, p.why, p.from, p.fromVenue], ['UTOWN', 'class', 'COM3', null], new Date(at).toISOString());
  }
});

test('a gap at or under gapHours does not', () => {
  const p = nextTripFor(profile([cls(10, 12, 'COM3'), cls(14, 15, 'UTOWN')]), thu(12, 5));
  assert.equal(p.why, 'class');
  assert.equal(p.to, 'UTOWN');
});

test('gapHours is per user', () => {
  const tt = [cls(10, 12, 'COM3'), cls(15, 16, 'UTOWN')];
  assert.equal(nextTripFor(profile(tt), thu(12, 5)).why, 'gap-home');
  assert.equal(nextTripFor(profile(tt, { gapHours: 4 }), thu(12, 5)).why, 'class');
});

test('after the last class: home', () => {
  const p = nextTripFor(profile([cls(10, 12, 'COM3')]), thu(12, 30));
  assert.deepEqual([p.to, p.why, p.from], ['PGP', 'home', 'COM3']);
});

test('no classes today: no plan', () => {
  const p = nextTripFor(profile([{ ...cls(10, 12, 'COM3'), day: 1 }]), thu(9));
  assert.equal(p, null);
});

test('no home set: long gaps and evenings fall back rather than invent a home', () => {
  const tt = [cls(10, 12, 'COM3'), cls(16, 18, 'UTOWN')];
  assert.equal(nextTripFor(profile(tt, { home: null }), thu(12, 5)).to, 'UTOWN');
  assert.equal(nextTripFor(profile(tt, { home: null }), thu(19)), null);
});

test('imported and manual classes are merged', () => {
  const p = nextTripFor({ ...profile([cls(13, 14, 'LT27')]), trips: [cls(10, 11, 'COM3')] }, thu(9));
  assert.equal(p.to, 'COM3');
});

test('parseProfile fills defaults and rejects bad input with a useful message', () => {
  const ok = parseProfile({}, isStop);
  assert.ok(ok.ok);
  assert.deepEqual(ok.profile, DEFAULT_PROFILE);

  const cases = [
    [{ gapHours: 0 }, /gapHours/],
    [{ home: 'PGP' }, /home must be/],
    [{ home: { lat: 1.3, lon: 103.7, stops: ['NOPE'] } }, /home.stops/],
    [{ manual: [{ day: 7, arriveByMin: 600, to: 'COM3', label: 'x' }] }, /manual\[0\]: day/],
    [{ manual: [{ day: 1, arriveByMin: 600, endMin: 500, to: 'COM3', label: 'x' }] }, /endMin/],
    [{ places: [{ key: 'Gym!', label: 'Gym', to: 'PGP' }] }, /key/],
    [
      {
        places: [
          { key: 'a', label: 'A', to: 'PGP' },
          { key: 'a', label: 'B', to: 'PGP' },
        ],
      },
      /duplicate/,
    ],
  ];
  for (const [input, re] of cases) {
    const r = parseProfile(input, isStop);
    assert.equal(r.ok, false, JSON.stringify(input));
    assert.match(r.error, re);
  }
});

test('a one-off trip or a date-range lesson on a day that does not exist is refused, not kept for ever', () => {
  const once = parseProfile({ once: [{ date: '2026-13-45', arriveByMin: 600, to: 'COM3', label: 'x' }] }, isStop);
  assert.equal(once.ok, false);
  assert.match(once.error, /once\[0\]: date/);
  for (const weeks of [
    { start: '2026-02-30', end: '2026-03-10' },
    { start: '2026-03-10', end: '2026-03-01' },
  ]) {
    const r = parseProfile({ manual: [{ day: 1, arriveByMin: 600, to: 'COM3', label: 'x', weeks }] }, isStop);
    assert.equal(r.ok, false, JSON.stringify(weeks));
    assert.match(r.error, /weeks/);
  }
  assert.ok(
    parseProfile(
      { manual: [{ day: 1, arriveByMin: 600, to: 'COM3', label: 'x', weeks: { start: '2026-03-02', end: '2026-03-02' } }] },
      isStop,
    ).ok,
  );
});

test('a label with a line break or control characters is saved on one line: it goes into notifications', () => {
  const r = parseProfile(
    {
      manual: [{ day: 1, arriveByMin: 600, to: 'COM3', label: 'CS2030\nLecture\u0000 @ COM1', venue: 'COM1\t01' }],
      places: [{ key: 'gym', label: 'The\r\nGym', to: 'PGP' }],
      once: [{ date: '2099-01-01', arriveByMin: 600, to: 'COM3', label: 'Lib\u0007rary ' }],
    },
    isStop,
  );
  assert.ok(r.ok, r.error);
  assert.equal(r.profile.manual[0].label, 'CS2030 Lecture @ COM1');
  assert.equal(r.profile.manual[0].venue, 'COM1 01');
  assert.equal(r.profile.places[0].label, 'The Gym');
  assert.equal(r.profile.once[0].label, 'Lib rary');
});

test('the limit errors, written as literals for their translation, name the limits enforced', () => {
  const pin = parseProfile({ pinnedStops: ['NOPE'] }, isStop);
  assert.match(pin.error, new RegExp(`up to ${PROFILE_LIMITS.pinnedStops} `));
  const walk = parseProfile({ homeWalkMin: -1 }, isStop);
  assert.match(walk.error, new RegExp(`${PROFILE_LIMITS.homeWalkMin.min} to ${PROFILE_LIMITS.homeWalkMin.max} minutes`));
});

test('pinnedStops: known stops in the user’s order, repeats dropped, at most 8', () => {
  const pinnable = (c) => isStop(c) || c === '16009';
  const r = parseProfile({ pinnedStops: ['utown', 'PGP', '16009', 'UTOWN'] }, isStop, isStop, pinnable);
  assert.ok(r.ok);
  assert.deepEqual(r.profile.pinnedStops, ['UTOWN', 'PGP', '16009']);
  assert.deepEqual(parseProfile({}, isStop).profile.pinnedStops, [], 'none until pinned');
  for (const bad of [['NOPE'], 'PGP', [1], null]) {
    const b = parseProfile({ pinnedStops: bad }, isStop, isStop, pinnable);
    assert.equal(b.ok, false, JSON.stringify(bad));
    assert.equal(b.error, 'pinnedStops must be up to 8 known stop codes');
  }
  const nine = ['PGP', 'COM3', 'UTOWN', 'KR-MRT', 'LT27', '16009', 'PGP', 'COM3', 'UTOWN'];
  const deduped = parseProfile({ pinnedStops: nine }, isStop, isStop, pinnable);
  assert.ok(deduped.ok);
  assert.deepEqual(deduped.profile.pinnedStops, ['PGP', 'COM3', 'UTOWN', 'KR-MRT', 'LT27', '16009']);
  const tooMany = parseProfile({ pinnedStops: Array.from({ length: 9 }, (_, i) => `S${i}`) }, isStop, isStop, () => true);
  assert.equal(tooMany.ok, false, 'nine different stops are too many');
});

test('resting hours: outside 06:00-18:00 by default', () => {
  const p = profile([cls(10, 12, 'COM3')]);
  assert.equal(isResting(p, thu(5, 59)), true);
  assert.equal(isResting(p, thu(6)), false);
  assert.equal(isResting(p, thu(17, 59)), false);
  assert.equal(isResting(p, thu(18)), true);
  assert.equal(isResting(p, thu(23)), true);
});

test('an evening class keeps the day open until 45 min after it ends', () => {
  const p = profile([cls(18, 20, 'LT27')]);
  assert.equal(isResting(p, thu(20, 30)), false);
  assert.equal(isResting(p, thu(20, 45)), true);
});

test('an early class opens the day 90 min before it', () => {
  const p = profile([{ ...cls(7, 8, 'COM3') }], { dayStartMin: 7 * 60 });
  assert.equal(isResting(p, thu(5, 30)), false);
  assert.equal(isResting(p, thu(5, 29)), true);
});

test('custom day hours are honoured', () => {
  const p = profile([], { dayStartMin: 8 * 60, dayEndMin: 22 * 60 });
  assert.equal(isResting(p, thu(7)), true);
  assert.equal(isResting(p, thu(21)), false);
});

test('the rest message names the next class', () => {
  const tt = [cls(10, 12, 'COM3', 'CS2030 @ COM1'), { ...cls(9, 10, 'UTOWN', 'GEA1000 @ UTown'), day: 5 }];
  assert.equal(restDetail(profile(tt), thu(20)), 'Next: GEA1000 @ UTown, tomorrow 09:00');
  assert.equal(restDetail(profile(tt), thu(5)), 'Next: CS2030 @ COM1, today 10:00');
  const monOnly = [{ ...cls(10, 12, 'COM3', 'CS2030 @ COM1'), day: 1 }];
  assert.equal(restDetail(profile(monOnly), thu(20)), 'Next: CS2030 @ COM1, Monday 10:00');
  assert.equal(restDetail(profile([]), thu(20)), 'Nothing on your timetable');
  assert.equal(nextClass(profile([]), thu(20)), null);
});

test("the next class's card: when, what, and where to get off", () => {
  const name = (code) => ({ COM3: 'COM 3', UTOWN: 'UTown' })[code] ?? code;
  const tt = [cls(10, 12, 'COM3', 'CS2030 @ COM1'), { ...cls(9, 10, 'UTOWN', 'GEA1000 @ UTown'), day: 5, venue: 'UT-AUD1' }];
  assert.deepEqual(upcomingClass(profile(tt), thu(20), false, name), {
    when: 'Tomorrow · Fri',
    title: 'GEA1000 at 09:00',
    where: 'At UT-AUD1 · get off at UTown',
    off: null,
  });
  const today = upcomingClass(profile(tt), thu(5), true, name);
  assert.deepEqual(
    { ...today, title: today.title.replace(/\s/g, ' ') },
    { when: 'Today', title: 'CS2030 at 10:00 AM', where: 'At COM 3', off: null },
  );
  assert.equal(upcomingClass(profile(tt), thu(20), false, name, new Set()).when, 'Tomorrow · Fri');
  assert.equal(
    withLang('zh', () => upcomingClass(profile(tt), thu(20), false, name).where),
    '在 UT-AUD1 · 在 UTown 下车',
  );
  assert.equal(upcomingClass(profile([]), thu(20), false, name), null);
});

test('day hours must be ordered', () => {
  const r = parseProfile({ dayStartMin: 1200, dayEndMin: 600 }, isStop);
  assert.equal(r.ok, false);
  assert.match(r.error, /start before it ends/);
});

test('timing: on time, tight and late against the class start', () => {
  const c = cls(10, 12, 'COM3', 'CS2030 @ COM1');
  const now = thu(9, 30);
  const arrive = (h, m) => new Date(thu(h, m)).toISOString();
  assert.deepEqual(
    [timingFor(arrive(9, 50), c, 120, now).status, timingFor(arrive(9, 50), c, 120, now).text],
    ['on-time', 'Arrive 09:52 · 8 min early'],
  );
  assert.equal(timingFor(arrive(9, 57), c, 60, now).status, 'tight');
  assert.equal(timingFor(arrive(9, 57), c, 60, now).text, 'Arrive 09:58 · 2 min early');
  assert.equal(timingFor(arrive(9, 59), c, 60, now).text, 'Arrive 10:00 · just in time');
  assert.equal(timingFor(arrive(9, 57), c, 60, now, true).text, 'Arrive 9:58\u00a0AM · 2 min early');
  assert.deepEqual([timingFor(arrive(10, 3), c, 120, now).status, timingFor(arrive(10, 3), c, 120, now).text], ['late', '~5 min late']);
  assert.equal(timingFor(arrive(9, 57), c, 60, now, false, true).text, 'Arrive ~09:58 · 2 min early');
  assert.equal(timingFor(null, c, 0, now), null, 'no arrival time, no claim');
});

test('rest label: early morning says when the day starts, not "Done for today"', () => {
  const tt = [{ day: 4, arriveByMin: 600, to: 'COM3', label: 'CS2030 @ COM1', venue: '' }];
  assert.equal(restLabel(profile(tt), thu(5)), 'Day starts 06:00');
  assert.equal(restLabel(profile(tt), thu(20)), 'Done for today');
});

test('timing: an absurd walk from the stop to the venue gives no lateness figure', () => {
  const trip = { day: 4, arriveByMin: 600, to: 'COM3', label: 'x', venue: '' };
  assert.equal(timingFor('2026-08-27T01:50:00Z', trip, MAX_VENUE_WALK_S + 1, thu(9, 30)), null);
  assert.ok(timingFor('2026-08-27T01:50:00Z', trip, 120, thu(9, 30)));
});

test('clock times go out without milliseconds', () => {
  const trip = { day: 4, arriveByMin: 600, to: 'COM3', label: 'x', venue: '' };
  assert.doesNotMatch(timingFor('2026-08-27T01:50:00Z', trip, 0, thu(9, 30)).classAt, /\.\d{3}Z$/);
});

test('between classes the plan names the room you leave from; from home it does not', () => {
  const tt = [
    { ...cls(10, 12, 'COM3'), venue: 'COM1-0212' },
    { ...cls(13, 14, 'LT27'), venue: 'LT27' },
  ];
  assert.equal(nextTripFor(profile(tt), thu(12, 10)).fromVenue, 'COM1-0212');
  assert.equal(nextTripFor(profile(tt), thu(8)).fromVenue, null);
  assert.equal(nextTripFor(profile(tt), thu(14, 30)).fromVenue, 'LT27');
});

test("clock and card text: campus time in the client's 12- or 24-hour style", async () => {
  const { clockMin, slackText } = await import('../src/clock.ts');
  assert.deepEqual(
    [clockMin(0), clockMin(0, true), clockMin(754, true), clockMin(1110, true), clockMin(1110)],
    ['00:00', '12:00\u00a0AM', '12:34\u00a0PM', '6:30\u00a0PM', '18:30'],
  );
  assert.deepEqual([slackText(260), slackText(20), slackText(-200)], ['4 min early', 'just in time', '~3 min late']);
});

test('a place code padded with spaces is refused, and every real one is short enough', () => {
  const known = (c) => pinnable(GRAPH)(c) || landmark(c) !== null;
  const codes = [...GRAPH.stops, ...GRAPH_PUBLIC.stops].map((s) => s.code).concat(allLandmarks().map(([code]) => code));
  for (const field of ['trips', 'manual', 'places', 'once']) {
    const entry = { ...cls(10, 12, 'COM3'), key: 'food', date: '2026-08-27' };
    const saved = (to) => parseProfile({ [field]: [{ ...entry, label: 'Food', to }] }, known).ok;
    for (const code of codes) assert.ok(saved(code), `${field} ${code}`);
    assert.equal(saved(`${'\u3000'.repeat(4_000)}FRONTIER-FOOD`), false, field);
    for (const padded of [' COM3', 'COM3 ', 'COM3\u3000', '\u3000FRONTIER-FOOD', 'COM3\n'])
      assert.equal(saved(padded), false, `${field} ${JSON.stringify(padded)}`);
  }
  assert.equal(PROFILE_LIMITS.placeCode, 24);
});
