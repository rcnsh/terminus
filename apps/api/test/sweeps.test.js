import test from 'node:test';
import assert from 'node:assert/strict';

import { FROZEN_NOW, installGlobals, makeAnalytics, makeEnv, makeFetch, makeKV, named } from './_stubs.mjs';
import { makeD1, makeEmail } from './_d1.mjs';
import { SCALE, accounts, clearAll, refusingLargeDeletes, upTo } from './_sweeps.mjs';
import { quietly } from './_quiet.mjs';
import { runCron } from '../src/ops/monitor.ts';
import { DAILY, EVERY_RUN, SLICES, clearOld } from '../src/ops/sweeps.ts';
import { sgtDate } from '../src/answer/trip.ts';
import { utcDay } from '../src/accounts/mailshare.ts';

const NOW = FROZEN_NOW;
const DAY = 86_400_000;
const RUN = 15 * 60_000;
const PER_DAY = (300 * 60 * 24) / SCALE;

function world(limits) {
  installGlobals(makeFetch(), NOW);
  const env = { ...makeEnv(makeKV(), makeAnalytics()), DB: makeD1(), EMAIL: makeEmail(), PUBLIC_ORIGIN: 'https://beta.terminus.run' };
  return { env, db: env.DB, seen: refusingLargeDeletes(env.DB, limits) };
}

const count = (db, table, where = '1') => db._db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get().n;
const mark = (env) => env.KV.get('housekeeping:day');

async function runsUntil(env, done, { most = 96, from = NOW } = {}) {
  let runs = 0;
  while (!(await done())) {
    assert.ok(runs < most, `not done after ${runs} runs`);
    await quietly(() => runCron(env, from + runs++ * RUN));
  }
  return runs;
}

const ROWS = {
  'old sign-in links': {
    table: 'magic_links',
    add: (i, old) => `(token_hash, email, created, expires) ${upTo(i)} SELECT '${old}' || i, 'a@b.c', 0, ${NOW} ${old ? '- 1' : ''} FROM k`,
  },
  'old app sign-ins': {
    table: 'login_requests',
    add: (i, old) =>
      `(id, email, poll_hash, link_hash, code_hash, match, device_name, status, created, expires) ${upTo(i)}
       SELECT '${old}' || i, 'a@b.c', 'p', '${old}' || i, 'c', 10, 'x', 'pending', 0, ${NOW} ${old ? '- 1' : ''} FROM k`,
  },
  'old pairing codes': {
    table: 'pair_codes',
    add: (i, old) => `(code, user_id, expires) ${upTo(i)} SELECT '${old}' || i, 'u' || i, ${NOW} ${old ? '- 1' : ''} FROM k`,
  },
  'old trip days': {
    table: 'trip_days',
    add: (i, old) =>
      `(user_id, date, rev, day) ${upTo(i)} SELECT ${old ? "'u'" : "'v'"} || i, '${sgtDate(old ? NOW - DAY : NOW)}', 1, '{}' FROM k`,
  },
  'old sign-in email counts': {
    table: 'signin_mail',
    add: (i, old) => `(day, share, sent) ${upTo(i)} SELECT '${utcDay(NOW - (old ? 2 : 1) * DAY)}', 'x' || i, 1 FROM k`,
  },
  'old wrong-code counts': {
    table: 'wrong_codes',
    add: (i, old) => `(day, address, n) ${upTo(i)} SELECT '${utcDay(NOW - (old ? DAY : 0))}', 'x' || i, 1 FROM k`,
  },
  'old inbox counts': {
    table: 'inbox_mail',
    add: (i, old) =>
      `(id, address, inbox, inbox_until, at, again) ${upTo(i)} SELECT '${old}' || i, 'x' || i, 'x' || i, 0, ${NOW - 3_600_000} ${old ? '' : '+ 1'}, 0 FROM k`,
  },
  'old form counts': {
    table: 'form_asks',
    add: (i, old) => `(minute, n) ${upTo(i)} SELECT ${NOW / 60_000 - 5} ${old ? '-' : '- 1 +'} i, 1 FROM k`,
  },
  'old web sessions': {
    table: 'sessions',
    add: (i, old) =>
      `(token_hash, user_id, kind, created, last_seen, expires) ${upTo(i)} SELECT 'w${old}' || i, 'u' || i, 'web', 0, 0, ${NOW} ${old ? '- 1' : ''} FROM k`,
  },
  'idle devices': {
    table: 'sessions',
    add: (i, old) =>
      `(token_hash, user_id, kind, created, last_seen) ${upTo(i)} SELECT 'd${old}' || i, 'u' || i, 'device', 0, ${NOW - 90 * DAY} ${old ? '- 1' : ''} FROM k`,
  },
  'trip history': {
    table: 'trip_outcomes',
    add: (i, old) =>
      `(user_id, trip_key, day, outcome, at) ${upTo(i)} SELECT 'u' || i, '${old}', 'd', 'skipped', ${NOW} ${old ? '' : '+ 1'} FROM k`,
  },
  'trip choices': {
    table: 'trip_prefs',
    add: (i, old) => `(user_id, trip_key, pref, set_at) ${upTo(i)} SELECT 'u' || i, '${old}', 'quiet', ${NOW} ${old ? '' : '+ 1'} FROM k`,
  },
  'old reports': {
    table: 'feedback',
    add: (i, old) =>
      `(id, user_id, created, kind, note, platform) ${upTo(i)} SELECT '${old}' || i, 'u' || i, ${NOW - 365 * DAY} ${old ? '- 1' : ''}, 'other', 'x', 'web' FROM k`,
  },
  'old crowd sightings': {
    table: 'crowd_seen',
    add: (i, old) => `(plate, stop, day, slot) ${upTo(i)} SELECT 'P' || i, 'COM3', '${sgtDate(NOW - (old ? 2 : 1) * DAY)}', 1 FROM k`,
  },
};

test('every delete the cron runs is a bounded slice of its own, and takes the old rows only', async () => {
  const all = [...EVERY_RUN, ...DAILY];
  assert.deepEqual(all.map((s) => s.name).sort(), Object.keys(ROWS).sort());
  for (const sweep of all) {
    const { table, add } = ROWS[sweep.name];
    const { db, seen } = world();
    const old = sweep.slice + 3;
    accounts(db, 'u', old, { seen: NOW });
    accounts(db, 'v', 3, { seen: NOW });
    db.exec(`INSERT INTO ${table} ${add(old, 'old')}`);
    db.exec(`INSERT INTO ${table} ${add(3, '')}`);
    const { cleared } = await clearAll(db, NOW, [sweep]);
    assert.deepEqual(
      [sweep.name, count(db, table), seen.deletes.length, seen.most, cleared],
      [sweep.name, 3, 2, sweep.slice, [sweep.name]],
    );
  }
});

test('the most rows a slice may take stay far below what D1 refuses, and none may be of a size with no limit', () => {
  for (const { name, slice } of [...EVERY_RUN, ...DAILY]) assert.ok(slice > 0 && slice <= 5_000, name);
});

test('a day of browser accounts made at the limit, their sessions all expired: never refused, and the rest goes meanwhile', async () => {
  const { env, db, seen } = world();
  const then = NOW - 31 * DAY;
  accounts(db, 'w', PER_DAY, { seen: then });
  db.exec(
    `INSERT INTO sessions (token_hash, user_id, kind, created, last_seen, expires) ${upTo(PER_DAY)}
     SELECT 'h' || i, 'w' || i, 'web', ${then}, ${then}, ${then + 30 * DAY} FROM k`,
  );
  accounts(db, 'u', 5, { seen: NOW, email: true });
  for (const name of ['old reports', 'trip history', 'trip choices', 'idle devices'])
    db.exec(`INSERT INTO ${ROWS[name].table} ${ROWS[name].add(5, 'old')}`);

  await quietly(() => runCron(env, NOW));
  assert.equal(count(db, 'sessions'), PER_DAY - SLICES * 1_000);
  assert.deepEqual(
    [count(db, 'feedback'), count(db, 'trip_outcomes'), count(db, 'trip_prefs')],
    [0, 0, 0],
    'the backlog holds up nothing beside it',
  );
  assert.equal(await mark(env), `${sgtDate(NOW)} idle devices,old reports,old crowd sightings`);

  const before = seen.deletes.length;
  await quietly(() => runCron(env, NOW + RUN));
  const again = seen.deletes.slice(before).filter((sql) => /feedback|crowd_seen|'device'/.test(sql));
  assert.deepEqual(again, [], 'what is done for the day is not read again');

  const runs = await runsUntil(env, () => count(db, 'sessions') === 0, { from: NOW + 2 * RUN });
  assert.ok(runs <= 3, `${runs} more runs`);
  await quietly(() => runCron(env, NOW + 8 * RUN));
  assert.equal(await mark(env), sgtDate(NOW + 8 * RUN));
  assert.deepEqual(seen.refused, []);
});

test('accounts that each said "not going" to 32 trips in a day: never refused, and gone in a few runs', async () => {
  const { env, db, seen } = world();
  const then = NOW - DAY;
  accounts(db, 'a', 10_000 / SCALE, { seen: NOW, via: 'app' });
  db.exec(
    `INSERT INTO trip_outcomes (user_id, trip_key, day, outcome, at) ${upTo(10_000 / SCALE)}, t(j) AS (SELECT 1 UNION ALL SELECT j + 1 FROM t WHERE j < 32)
     SELECT 'a' || i, 'trip' || j, '2026-09-01', 'skipped', ${then} FROM k, t`,
  );
  assert.equal(count(db, 'trip_outcomes'), 320_000 / SCALE);
  assert.equal(await runsUntil(env, () => count(db, 'trip_outcomes') === 0), 1);
  assert.deepEqual(seen.refused, []);
});

test('a statement that fails is counted as its own step, stops no other, and only it runs again at the next run', async () => {
  let down = true;
  const { env, db, seen } = world({ fails: (sql) => down && /trip_outcomes|magic_links/.test(sql) });
  accounts(db, 'u', 5, { seen: NOW });
  for (const { table, add } of Object.values(ROWS)) db.exec(`INSERT INTO ${table} ${add(5, 'old')}`);
  await quietly(() => runCron(env, NOW));
  const failed = env.AE.events.map(named).filter((r) => r.kind === 'error' && r.route.startsWith('cron clean-up'));
  assert.deepEqual(failed.map((r) => r.route).sort(), ['cron clean-up: old sign-in links', 'cron clean-up: trip history']);
  const left = () => Object.values(ROWS).flatMap(({ table }) => (count(db, table) ? [table] : []));
  assert.deepEqual(left(), ['magic_links', 'trip_outcomes']);
  down = false;
  const before = seen.deletes.length;
  await quietly(() => runCron(env, NOW + RUN));
  assert.deepEqual(left(), []);
  assert.equal(seen.deletes.slice(before).filter((sql) => /feedback|sessions|crowd_seen/.test(sql)).length, 0);
  assert.equal(await mark(env), sgtDate(NOW));
});

test('two backlogs of different lengths: each part is done for the day once, whichever run ends it', async () => {
  const { env, db } = world();
  accounts(db, 'u', 25_000, { seen: NOW });
  db.exec(`INSERT INTO sessions ${ROWS['old web sessions'].add(25_000, 'old')}`);
  db.exec(`INSERT INTO sessions ${ROWS['idle devices'].add(15_000, 'old')}`);
  const marks = [];
  for (let run = 0; run < 3; run++) {
    await quietly(() => runCron(env, NOW + run * RUN));
    marks.push((await mark(env)).split(/[ ,](?=old|idle)/).sort());
  }
  const today = sgtDate(NOW);
  const others = ['old crowd sightings', 'old reports'];
  assert.deepEqual(marks, [[today, ...others], [today, 'idle devices', ...others], [today]]);
});

test('no slice starts past the time a run has, and what is left waits for the next', async () => {
  const { db, seen } = world();
  accounts(db, 'u', 3_000, { seen: NOW });
  db.exec(`INSERT INTO pair_codes ${ROWS['old pairing codes'].add(3_000, 'old')}`);
  const none = await clearOld(db, EVERY_RUN, NOW, NOW, (_name, fn) => fn());
  assert.deepEqual([none, seen.deletes], [{ cleared: [], bytes: null }, []]);
  assert.equal((await clearOld(db, EVERY_RUN, NOW, NOW + 1, (_name, fn) => fn())).cleared.length, EVERY_RUN.length);
});

test('KV failing: the daily parts run again rather than never', async () => {
  const { env, db, seen } = world();
  env.KV.get = async () => {
    throw new Error('KV is down');
  };
  db.exec(`INSERT INTO crowd_seen ${ROWS['old crowd sightings'].add(5, 'old')}`);
  await quietly(() => runCron(env, NOW));
  assert.equal(count(db, 'crowd_seen'), 0);
  assert.ok(seen.deletes.length >= 9);
});
