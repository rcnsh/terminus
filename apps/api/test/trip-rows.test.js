import test, { mock } from 'node:test';
import assert from 'node:assert/strict';

import { FROZEN_NOW } from './_stubs.mjs';
import { TRIP, tripWorld } from './_tripworld.mjs';
import { clearTrip, endOfDayMs, loadDay, saveSignals, sgtDate, updateTrip } from '../src/answer/trip.ts';
import { writeDayRow } from '../src/answer/triprow.ts';
import { housekeeping } from '../src/ops/monitor.ts';
import { Trip } from '../src/push/tripdo.ts';

const TODAY = sgtDate(FROZEN_NOW);
const DAY_MS = 86_400_000;
const skipped = (key = TRIP) => [{ key, rec: { kind: 'skipped', at: FROZEN_NOW } }];

const rowsIn = (env) =>
  env.DB._db
    .prepare('SELECT user_id, date, rev, day FROM trip_days ORDER BY user_id')
    .all()
    .map((r) => ({ ...r, day: JSON.parse(r.day) }));
const rowOf = (env, id = 'u') => rowsIn(env).find((r) => r.user_id === id);

const quiet = (t) => {
  const error = console.error;
  const said = [];
  console.error = (...args) => said.push(args.join(' '));
  t.after(() => (console.error = error));
  return said;
};

const failRows = (env, times) => {
  const prepare = env.DB.prepare;
  let left = times;
  env.DB.prepare = (sql) => {
    if (/INSERT INTO trip_days/.test(sql) && left > 0) {
      left--;
      throw new Error('D1 down');
    }
    return prepare(sql);
  };
  return () => (left = 0);
};

test('every change the Trip object keeps is copied to its own row in D1', async () => {
  const { env } = await tripWorld();
  await saveSignals(env, 'u', skipped(), FROZEN_NOW);
  await env.TRIPS.settle();
  assert.deepEqual(rowOf(env).day, await loadDay(env, 'u', FROZEN_NOW));
  const { rev } = rowOf(env);
  await updateTrip(env, 'u', { watch: { userId: 'u', at: FROZEN_NOW + 600_000 } }, FROZEN_NOW);
  await env.TRIPS.settle();
  assert.equal(rowOf(env).day.watch, FROZEN_NOW + 600_000);
  assert.ok(rowOf(env).rev > rev);
  assert.equal(rowsIn(env).length, 1);
});

test('two devices changing the day at once: the row ends as the object has it, with both', async () => {
  const { env } = await tripWorld();
  await Promise.all(['a', 'b', 'c', 'd'].map((key) => saveSignals(env, 'u', skipped(key), FROZEN_NOW)));
  await env.TRIPS.settle();
  assert.deepEqual(Object.keys(rowOf(env).day.trips).sort(), ['a', 'b', 'c', 'd']);
  assert.deepEqual(rowOf(env).day, await loadDay(env, 'u', FROZEN_NOW));
});

test('an update that changes nothing writes no row', async () => {
  const { env } = await tripWorld();
  const watch = { watch: { userId: 'u', at: FROZEN_NOW + 600_000 } };
  await updateTrip(env, 'u', watch, FROZEN_NOW);
  await env.TRIPS.settle();
  const { rev } = rowOf(env);
  failRows(env, Infinity);
  await updateTrip(env, 'u', watch, FROZEN_NOW);
  await env.TRIPS.settle();
  assert.equal(rowOf(env).rev, rev);
});

test('a write that lands late never puts an older record back', async () => {
  const { env } = await tripWorld();
  const day = (kind) => ({ date: TODAY, trips: { [TRIP]: { kind, at: FROZEN_NOW } } });
  await writeDayRow(env.DB, 'u', day('left'), 20);
  await writeDayRow(env.DB, 'u', day('skipped'), 10);
  assert.equal(rowOf(env).day.trips[TRIP].kind, 'left');
  await writeDayRow(env.DB, 'u', { date: sgtDate(FROZEN_NOW + DAY_MS), trips: {} }, 1);
  await writeDayRow(env.DB, 'u', day('skipped'), 30);
  assert.deepEqual(rowOf(env).day.trips, {}, 'a new day beats any record of the day before');
});

test('a failed row write keeps the change, sets no alarm of its own, and is tried again', async (t) => {
  const said = quiet(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { env } = await tripWorld();
  failRows(env, 1);
  await saveSignals(env, 'u', skipped(), FROZEN_NOW);
  await new Promise((r) => setImmediate(r));
  assert.equal(rowOf(env), undefined);
  assert.equal((await loadDay(env, 'u', FROZEN_NOW)).trips[TRIP].kind, 'skipped');
  assert.equal(env.TRIPS.alarms.get('u'), endOfDayMs(FROZEN_NOW), 'only midnight');
  t.mock.timers.tick(1_000);
  await new Promise((r) => setImmediate(r));
  assert.equal(rowOf(env).day.trips[TRIP].kind, 'skipped');
  assert.equal(said.length, 1);
});

test('the object says whether its row is written, and which revision is not', async (t) => {
  quiet(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { env } = await tripWorld();
  const rowed = async () => (await env.TRIPS.get('u').fetch('https://trip/rowed', { method: 'POST', body: '{}' })).json();
  assert.deepEqual(await rowed(), { written: true, rev: 0 }, 'nothing to write');
  const heal = failRows(env, Infinity);
  await saveSignals(env, 'u', skipped(), FROZEN_NOW);
  const { rev } = env.TRIPS.instances.get('u').storage._map.get('row');
  assert.deepEqual(await rowed(), { written: false, rev });
  heal();
  assert.deepEqual(await rowed(), { written: true, rev });
  assert.equal(rowOf(env).rev, rev);
});

test('a row still owed when the object left memory is written at its next contact', async (t) => {
  quiet(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { env } = await tripWorld();
  const heal = failRows(env, Infinity);
  await saveSignals(env, 'u', skipped(), FROZEN_NOW);
  await new Promise((r) => setImmediate(r));
  heal();
  const { storage } = env.TRIPS.instances.get('u');
  const pending = [];
  let queue = Promise.resolve();
  const blockConcurrencyWhile = (fn) => (queue = queue.then(fn));
  const again = new Trip({ storage, waitUntil: (p) => pending.push(p), blockConcurrencyWhile }, env);
  await again.fetch(
    new Request('https://trip/update', {
      method: 'POST',
      body: JSON.stringify({ user: 'u', date: TODAY, deleteAt: endOfDayMs(FROZEN_NOW) }),
    }),
  );
  await Promise.all(pending);
  assert.equal(rowOf(env).day.trips[TRIP].kind, 'skipped');
});

test('midnight takes the row with the record; the cron takes one the object could not', async () => {
  const { env, clock } = await tripWorld();
  await saveSignals(env, 'u', skipped(), FROZEN_NOW);
  await env.TRIPS.settle();
  clock(endOfDayMs(FROZEN_NOW));
  await env.TRIPS.fireAlarms();
  assert.deepEqual(rowsIn(env), []);
  await writeDayRow(env.DB, 'u', { date: TODAY, trips: {} }, 1);
  await housekeeping(env.DB, FROZEN_NOW, false);
  assert.equal(rowsIn(env).length, 1, "today's stays");
  await housekeeping(env.DB, FROZEN_NOW + DAY_MS, false);
  assert.deepEqual(rowsIn(env), []);
});

test("a deleted account's row goes with it, and a change still under way cannot bring it back", async () => {
  const { env } = await tripWorld();
  await saveSignals(env, 'u', skipped(), FROZEN_NOW);
  await env.TRIPS.settle();
  env.DB._db.prepare("DELETE FROM users WHERE id = 'u'").run();
  assert.deepEqual(rowsIn(env), []);
  await saveSignals(env, 'u', skipped('b'), FROZEN_NOW);
  await env.TRIPS.settle();
  assert.deepEqual(rowsIn(env), []);
  await clearTrip(env, 'u');
  await saveSignals(env, 'u', skipped('c'), FROZEN_NOW);
  await env.TRIPS.settle();
  assert.deepEqual(rowsIn(env), []);
});

test('a Worker from before the rows still has its change kept, and copied once the account is known', async () => {
  const { env } = await tripWorld();
  const old = (u) =>
    env.TRIPS.get('u').fetch('https://trip/update', {
      method: 'POST',
      body: JSON.stringify({ date: TODAY, deleteAt: endOfDayMs(FROZEN_NOW), ...u }),
    });
  mock.timers.enable({ apis: ['setTimeout'] });
  await old({ items: skipped() });
  await new Promise((r) => setImmediate(r));
  mock.timers.reset();
  assert.deepEqual(rowsIn(env), []);
  await saveSignals(env, 'u', skipped('b'), FROZEN_NOW);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(Object.keys(rowOf(env).day.trips).sort(), [TRIP, 'b'].sort());
});

test('one failed read of its own storage does not stop an object writing its row afterwards', async (t) => {
  quiet(t);
  const { env } = await tripWorld();
  await saveSignals(env, 'u', skipped(), FROZEN_NOW);
  await env.TRIPS.settle();
  const { storage } = env.TRIPS.instances.get('u');
  const get = storage.get;
  let broken = true;
  storage.get = async (key) => {
    if (Array.isArray(key) && broken) {
      broken = false;
      throw new Error('storage');
    }
    return get(key);
  };
  const rowed = () => env.TRIPS.get('u').fetch('https://trip/rowed', { method: 'POST', body: '{}' });
  await assert.rejects(rowed());
  assert.equal((await (await rowed()).json()).written, true);
});
