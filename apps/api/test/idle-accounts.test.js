import test from 'node:test';
import assert from 'node:assert/strict';

import { FROZEN_NOW, installGlobals, makeAnalytics, makeEnv, makeFetch, makeKV, named } from './_stubs.mjs';
import { makeD1 } from './_d1.mjs';
import { IDLE_SWEEP, deleteIdleAccounts, runCron } from '../src/ops/monitor.ts';
import { SWEEP_BUDGET_MS } from '../src/ops/sweeps.ts';

const DAY = 86_400_000;
const NOW = FROZEN_NOW;
const RUN = 15 * 60_000;
const PER_RUN = IDLE_SWEEP.slice * IDLE_SWEEP.slices;
const CHILDREN = ['sessions', 'profiles', 'pair_codes', 'api_keys', 'feedback', 'trip_outcomes', 'trip_prefs', 'trip_days'];

const count = (db, table, where = '1') => db._db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get().n;

function fill(db, name, n, { email = false, seen }) {
  const from = `WITH RECURSIVE k(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM k WHERE i < ${n})`;
  const id = `'${name}-' || i`;
  const add = (table, columns, values) => db.exec(`INSERT INTO ${table} (${columns}) ${from} SELECT ${values} FROM k`);
  add('users', 'id, email, created, last_seen, via', `${id}, ${email ? `${id} || '@u.nus.edu'` : 'NULL'}, 0, ${seen} - i, 'app'`);
  add('sessions', 'token_hash, user_id, kind, created, last_seen', `'a-' || ${id}, ${id}, 'device', 0, ${NOW}`);
  add('sessions', 'token_hash, user_id, kind, created, last_seen', `'b-' || ${id}, ${id}, 'device', 0, ${NOW}`);
  add('profiles', 'user_id, json, updated', `${id}, '{}', 0`);
  add('pair_codes', 'code, user_id, expires', `${id}, ${id}, ${NOW + 30 * DAY}`);
  add('api_keys', 'id, user_id, key_hash, name, hint, created', `${id}, ${id}, ${id}, 'k', 'abcd', 0`);
  add('feedback', 'id, user_id, created, kind, note, platform', `${id}, ${id}, ${NOW}, 'other', 'x', 'web'`);
  add('trip_outcomes', 'user_id, trip_key, day, outcome, at', `${id}, 't', '2026-10-01', 'skipped', ${NOW}`);
  add('trip_prefs', 'user_id, trip_key, pref, set_at', `${id}, 't', 'quiet', ${NOW}`);
  add('trip_days', 'user_id, date, rev, day', `${id}, '2099-01-01', 1, '{}'`);
}

function world({ clear = async () => Response.json({ ok: true }) } = {}) {
  installGlobals(makeFetch(), NOW);
  const DB = makeD1();
  const slices = [];
  const cleared = [];
  const busy = { now: 0, most: 0 };
  const { prepare } = DB;
  DB.prepare = (sql) => {
    const st = prepare(sql);
    if (!sql.startsWith('DELETE FROM users')) return st;
    const timed = (bound) => ({
      ...bound,
      bind: (...p) => timed(bound.bind(...p)),
      async all() {
        const out = await bound.all();
        slices.push(out.results.length);
        return out;
      },
    });
    return timed(st);
  };
  const TRIPS = {
    idFromName: (name) => name,
    get: (name) => ({
      async fetch(url) {
        assert.equal(new URL(url).pathname, '/clear');
        busy.most = Math.max(busy.most, ++busy.now);
        try {
          await new Promise((done) => setImmediate(done));
          cleared.push(name);
          return await clear(name);
        } finally {
          busy.now--;
        }
      },
    }),
  };
  const env = { ...makeEnv(makeKV(), makeAnalytics()), DB, TRIPS, PUBLIC_ORIGIN: 'https://beta.terminus.run' };
  return { env, DB, slices, cleared, busy };
}

const quietly = async (fn) => {
  const { error } = console;
  console.error = () => {};
  try {
    return await fn();
  } finally {
    console.error = error;
  }
};

const whole = (DB) => {
  const users = count(DB, 'users');
  assert.deepEqual(
    CHILDREN.map((table) => [table, count(DB, table)]),
    CHILDREN.map((table) => [table, table === 'sessions' ? users * 2 : users]),
    'every account left has all its rows, and no row is left without its account',
  );
  assert.deepEqual(DB._db.prepare('PRAGMA foreign_key_check').all(), []);
};

test('a flood of unused accounts goes a bounded number a run, oldest first, until none is left; one used 59 days ago stays', async () => {
  const { env, DB, slices, cleared, busy } = world();
  const idle = 2 * PER_RUN + IDLE_SWEEP.slice + 7;
  fill(DB, 'idle', idle, { seen: NOW - 60 * DAY });
  fill(DB, 'used', 40, { seen: NOW - 59 * DAY });
  fill(DB, 'mail', 40, { seen: NOW - 400 * DAY, email: true });

  const left = [];
  const perRun = [];
  for (let run = 0; run < 4; run++) {
    const before = slices.length;
    await quietly(() => runCron(env, NOW + run));
    left.push(count(DB, 'users', "id LIKE 'idle-%'"));
    perRun.push(slices.slice(before));
    whole(DB);
    if (run === 0) assert.equal(count(DB, 'users', `last_seen < ${NOW - 60 * DAY - (idle - PER_RUN)}`), 40, 'the oldest went first');
  }
  const full = Array(IDLE_SWEEP.slices).fill(IDLE_SWEEP.slice);
  assert.deepEqual(perRun, [full, full, [IDLE_SWEEP.slice, 7], [0]]);
  assert.deepEqual(left, [idle - PER_RUN, idle - 2 * PER_RUN, 0, 0]);
  assert.equal(count(DB, 'users', "id LIKE 'used-%'"), 40);
  assert.equal(count(DB, 'users', "id LIKE 'mail-%'"), 40);
  assert.equal(new Set(cleared).size, idle);
  assert.equal(cleared.length, idle, 'each account’s trip state is cleared, once');
  assert.ok(cleared.every((name) => name.startsWith('idle-')));
  assert.ok(busy.most <= 20, `${busy.most} at once`);
});

test('a run keeps up with accounts made at the overall limit, 300 a minute', () => {
  assert.ok(PER_RUN >= 300 * (RUN / 60_000));
});

test('a run cut short at a slice leaves whole accounts only, is counted as a failed step, and the next run carries on', async () => {
  const { env, DB, slices } = world();
  fill(DB, 'idle', 3 * IDLE_SWEEP.slice, { seen: NOW - 60 * DAY });
  const { prepare } = DB;
  let asked = 0;
  DB.prepare = (sql) => {
    const st = prepare(sql);
    if (!sql.startsWith('DELETE FROM users')) return st;
    return {
      bind: (...p) => ({
        all: () => (++asked === 2 ? Promise.reject(new Error('D1 went away')) : st.bind(...p).all()),
      }),
    };
  };
  await quietly(() => runCron(env, NOW));
  assert.equal(count(DB, 'users'), 2 * IDLE_SWEEP.slice);
  whole(DB);
  const failed = env.AE.events.map(named).filter((r) => r.kind === 'error' && r.route === 'cron clean-up: idle accounts');
  assert.deepEqual(
    failed.map((r) => r.reason),
    ['D1 went away'],
  );
  assert.ok(await env.KV.get('housekeeping:day'), 'the rest of the day’s clean-up is not held up by it');

  await quietly(() => runCron(env, NOW + RUN));
  assert.equal(count(DB, 'users'), 0);
  whole(DB);
  assert.deepEqual(slices, [500, 500, 500, 0]);
});

test('trip state that will not clear does not stop the accounts going, and a slow run starts no new slice past its time', async () => {
  const broken = world({ clear: async () => new Response('no', { status: 500 }) });
  fill(broken.DB, 'idle', IDLE_SWEEP.slice + 1, { seen: NOW - 60 * DAY });
  await quietly(() => deleteIdleAccounts(broken.env, NOW));
  assert.equal(count(broken.DB, 'users'), 0);

  let clock = NOW;
  const slow = world({
    clear: async () => {
      clock += (SWEEP_BUDGET_MS / IDLE_SWEEP.slice) * 0.6;
      return Response.json({ ok: true });
    },
  });
  Date.now = () => clock;
  fill(slow.DB, 'idle', 5 * IDLE_SWEEP.slice, { seen: NOW - 60 * DAY });
  assert.equal(await deleteIdleAccounts(slow.env, NOW), 2 * IDLE_SWEEP.slice);
  whole(slow.DB);
});
