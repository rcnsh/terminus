import test from 'node:test';
import assert from 'node:assert/strict';

import { makeD1 } from './_d1.mjs';
import { outcomeWrite, tripPrefs } from '../src/accounts/outcomes.ts';
import { sgtDate } from '../src/answer/trip.ts';
import { prefsAfter, prefsFor } from '../src/answer/rider.ts';
import { DEFAULT_PROFILE } from '../src/timetable/profile.ts';

const NOW = Date.parse('2026-08-27T01:00:00Z');
const DAY = 86_400_000;
const USER = 'u1';
const KEY = '4:600:UTOWN';
const weekly = () => true;
const tripOf = (runsOn) => (key) => (key === KEY ? { label: 'GEA1000 @ UTown', runsOn } : null);

function setup(rows) {
  const db = makeD1();
  db._db.prepare("INSERT INTO users (id, email, created, last_seen) VALUES (?, 'a@u.nus.edu', 0, 0)").run(USER);
  for (const [daysAgo, outcome] of rows) {
    const at = NOW - daysAgo * DAY;
    db._db
      .prepare('INSERT INTO trip_outcomes (user_id, trip_key, day, outcome, at) VALUES (?, ?, ?, ?, ?)')
      .run(USER, KEY, sgtDate(at), outcome, at);
  }
  return db;
}
const suggestion = async (db, runsOn = weekly, now = NOW) => (await tripPrefs(db, USER, now, tripOf(runsOn))).suggestion;

test('a miss older than 30 days, though still kept, does not count toward the three', async () => {
  assert.equal(
    await suggestion(
      setup([
        [7, 'missed'],
        [14, 'missed'],
        [31, 'missed'],
      ]),
    ),
    null,
  );
  assert.equal(
    (
      await suggestion(
        setup([
          [7, 'missed'],
          [14, 'missed'],
          [29, 'missed'],
        ]),
      )
    ).id,
    `earlier:${KEY}`,
  );
});

test('"Not going" is offered only when the last three were all skipped', async () => {
  assert.equal(
    (
      await suggestion(
        setup([
          [7, 'skipped'],
          [14, 'skipped'],
          [21, 'skipped'],
        ]),
      )
    ).id,
    `quiet:${KEY}`,
  );
  assert.equal(
    await suggestion(
      setup([
        [7, 'skipped'],
        [14, 'boarded'],
        [21, 'skipped'],
      ]),
    ),
    null,
  );
  assert.equal(
    await suggestion(
      setup([
        [7, 'skipped'],
        [14, 'skipped'],
      ]),
    ),
    null,
  );
});

test('"weeks running" counts weeks, not taps: a week attended without a tap breaks the run', async () => {
  const skippedOn = (...days) => suggestion(setup(days.map((d) => [d, 'skipped'])));
  assert.equal((await skippedOn(0, 7, 14)).id, `quiet:${KEY}`, 'today counts');
  assert.equal(await skippedOn(0, 14, 28), null, 'every other week');
  assert.equal(await skippedOn(7, 14, 28), null, 'a week between the second and the third');
  assert.equal(await skippedOn(14, 21, 28), null, 'back at it last week');
});

test('the skips are counted in classes that ran: every other week, or either side of recess week or a holiday', async () => {
  const offered = async (days, over = {}) => {
    const db = setup([]);
    const at = (date) => Date.parse(`${date}T00:00:00+08:00`);
    const day = new Date(`${days[0]}T00:00:00Z`).getUTCDay();
    const trip = { day, arriveByMin: 600, endMin: 660, to: 'UTOWN', label: 'GEA1000 @ UTown', venue: '', ...over };
    for (const d of days)
      db._db
        .prepare("INSERT INTO trip_outcomes (user_id, trip_key, day, outcome, at) VALUES (?, ?, ?, 'skipped', ?)")
        .run(USER, `${day}:600:UTOWN`, d, at(d));
    const profile = { ...DEFAULT_PROFILE, trips: [trip], term: { acadYear: '2026/2027', semester: 1 } };
    return (await prefsFor(db, USER, profile, at(days.at(-1)) + 12 * 3_600_000)).suggestion;
  };
  const fortnightly = await offered(['2026-08-13', '2026-08-27', '2026-09-10'], { weeks: [1, 3, 5, 8] });
  assert.match(fortnightly.text, /3 times in a row/);
  assert.ok(await offered(['2026-09-10', '2026-09-17', '2026-10-01']), 'recess week between');
  assert.ok(await offered(['2026-09-03', '2026-09-17', '2026-10-08'], { weeks: [2, 4, 6, 8] }), 'every other week, across recess week');
  assert.ok(await offered(['2026-11-02', '2026-11-16', '2026-11-23']), 'the Monday off for Deepavali between');
  assert.equal(await offered(['2026-08-13', '2026-08-27', '2026-09-10']), null, 'a weekly class, gone to in between');
  assert.equal(await offered(['2026-08-13', '2026-08-27', '2026-09-10'], { weeks: [1, 3, 4, 5] }), null, 'one class gone to');
});

test('a turned-down "stop reminders" is not suggested again for 30 days', async () => {
  const dismissed = (db, at) =>
    db._db.prepare("INSERT INTO trip_prefs (user_id, trip_key, pref, label, set_at) VALUES (?, ?, 'no-quiet', NULL, ?)").run(USER, KEY, at);
  const db = setup([
    [7, 'skipped'],
    [14, 'skipped'],
    [21, 'skipped'],
  ]);
  dismissed(db, NOW - DAY);
  assert.equal(await suggestion(db), null);
  const old = setup([
    [7, 'skipped'],
    [14, 'skipped'],
    [21, 'skipped'],
  ]);
  dismissed(old, NOW - 31 * DAY);
  assert.equal((await suggestion(old)).id, `quiet:${KEY}`);
});

test('what a tap said counts in the answer to it, is kept with no trips set up, and fails aloud', async () => {
  const profile = {
    ...DEFAULT_PROFILE,
    manual: [{ day: 4, arriveByMin: 600, endMin: 660, to: 'UTOWN', label: 'GEA1000 @ UTown', venue: '' }],
  };
  const db = setup([
    [7, 'skipped'],
    [14, 'skipped'],
  ]);
  const say = (outcome, p = profile) => prefsAfter(db, USER, p, NOW, outcomeWrite(db, USER, KEY, outcome, NOW));
  const today = () => db._db.prepare('SELECT outcome FROM trip_outcomes WHERE day = ?').get(sgtDate(NOW))?.outcome;
  assert.equal((await say('skipped')).suggestion.id, `quiet:${KEY}`, 'the third in a row, seen at once');
  assert.equal((await say('clear')).suggestion, null, 'and undone at once');
  assert.equal(today(), undefined);
  await say('missed', DEFAULT_PROFILE);
  assert.equal(today(), 'missed');
  db._db.exec("CREATE TRIGGER refuse BEFORE INSERT ON trip_outcomes BEGIN SELECT RAISE(ABORT, 'full'); END");
  await assert.rejects(say('boarded'), /full/);
});

test('an account keeps at most a day of trips said not going to, however the requests arrive', async () => {
  const db = setup([]);
  const count = () => db._db.prepare('SELECT COUNT(*) AS n FROM trip_outcomes WHERE user_id = ?').get(USER).n;
  const outcomeOf = (key) => db._db.prepare('SELECT outcome FROM trip_outcomes WHERE user_id = ? AND trip_key = ?').get(USER, key)?.outcome;
  for (let i = 0; i < 40; i++) await outcomeWrite(db, USER, `4:${i}:UTOWN`, 'skipped', NOW).run();
  assert.equal(count(), 32);
  assert.equal(outcomeOf('4:39:UTOWN'), undefined);
  await outcomeWrite(db, USER, '4:0:UTOWN', 'missed', NOW).run();
  assert.equal(outcomeOf('4:0:UTOWN'), 'missed', 'one already kept can still change');
  assert.equal(count(), 32);
  await outcomeWrite(db, USER, '4:0:UTOWN', 'clear', NOW).run();
  await outcomeWrite(db, USER, '4:39:UTOWN', 'skipped', NOW).run();
  assert.equal(outcomeOf('4:39:UTOWN'), 'skipped', 'a place freed is a place to use');
  await outcomeWrite(db, USER, '4:1:UTOWN', 'skipped', NOW + DAY).run();
  assert.equal(count(), 33, 'the next day has its own');
  db._db.exec("INSERT INTO users (id, email, created, last_seen) VALUES ('another', NULL, 0, 0)");
  await outcomeWrite(db, 'another', '4:0:UTOWN', 'skipped', NOW).run();
  assert.equal(
    db._db.prepare("SELECT COUNT(*) AS n FROM trip_outcomes WHERE user_id = 'another'").get().n,
    1,
    'another account has its own',
  );
});
