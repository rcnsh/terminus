import test from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';

import { installGlobals, makeAnalytics, makeEnv, makeFetch, makeKV, named } from './_stubs.mjs';
import { makeD1, makeEmail } from './_d1.mjs';
import { upTo } from './_sweeps.mjs';
import { CALLS_KEPT, IDLE_SWEEP, runCron } from '../src/ops/monitor.ts';
import { recordActive } from '../src/ops/usage.ts';
import { recordSettings } from '../src/ops/settings.ts';
import { recordEta } from '../src/ops/eta.ts';
import { shadowEta } from '../src/ops/etashadow.ts';
import { dayKey } from '../src/map/timelapse.ts';
import { DAILY, EVERY_RUN, SLICES, clearDaily, clearOld } from '../src/ops/sweeps.ts';
import { RequestTiming, called, callsLeft, keepingBack, withTimedBindings, withTiming } from '../src/timing.ts';

const CLOUDFLARE_ALLOWS = 10_000;
const NOW = Date.parse('2026-08-05T04:00:00Z');
const TODAY = '2026-08-05';
const TERM = '2026/2027 1';
const PEOPLE = 800;
const PEOPLE_IDS = Array.from({ length: PEOPLE }, (_, i) => `u${i + 1}`).sort();
const IDLE = IDLE_SWEEP.slice * IDLE_SWEEP.slices;

const { privateKey } = await crypto.subtle.generateKey(
  { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
  true,
  ['sign', 'verify'],
);
const der = Buffer.from(await crypto.subtle.exportKey('pkcs8', privateKey)).toString('base64');
const FCM_SERVICE_ACCOUNT = JSON.stringify({
  project_id: 'p',
  client_email: 'a@b.c',
  private_key: `-----BEGIN PRIVATE KEY-----\n${der}\n-----END PRIVATE KEY-----\n`,
});

const quietly = async (fn) => {
  const { error } = console;
  console.error = () => {};
  try {
    return await fn();
  } finally {
    console.error = error;
  }
};

async function worstRun({ tripsAnswer = true, phones = 1 } = {}) {
  installGlobals(makeFetch(), NOW);
  const spent = { d1: 0, kv: 0, trip: 0, fetch: 0, email: 0 };
  const total = () => Object.values(spent).reduce((a, b) => a + b);
  let refused = 0;
  const call = async (kind, work) => {
    spent[kind]++;
    if (total() > CLOUDFLARE_ALLOWS) {
      refused++;
      throw new Error('Too many subrequests by single Worker invocation');
    }
    return work();
  };

  const DB = makeD1();
  DB.exec(`INSERT INTO users (id, email, created, last_seen) ${upTo(IDLE)} SELECT 'idle' || i, NULL, 0, 0 FROM k`);
  DB.exec(`INSERT INTO users (id, email, created, last_seen) ${upTo(PEOPLE)} SELECT 'u' || i, 'e' || i, 0, ${NOW} FROM k`);
  DB.exec(`INSERT INTO profiles (user_id, json, updated) ${upTo(PEOPLE)} SELECT 'u' || i, '{"trips":[{}]}', 0 FROM k`);
  DB.exec(
    `INSERT INTO sessions (token_hash, user_id, kind, created, last_seen, push_token) ${upTo(PEOPLE * phones)}
     SELECT 's' || i, 'u' || (1 + i % ${PEOPLE}), 'device', 0, ${NOW}, 'fcm:' || i FROM k`,
  );
  const { prepare, batch } = DB;
  const swept = [];
  const counted = (sql, st) => ({
    ...st,
    real: st,
    bind: (...p) => counted(sql, Object.assign(st.bind(...p), { slice: p.at(-1) })),
    run: () =>
      call('d1', () => {
        if (!sql.includes('WHERE rowid IN')) return st.run();
        swept.push(sql);
        return { results: [], meta: { changes: st.slice, size_after: 300_000 } };
      }),
    all: () => call('d1', () => st.all()),
    first: (column) => call('d1', () => st.first(column)),
  });
  DB.prepare = (sql) => counted(sql, prepare(sql));
  DB.batch = (list) => call('d1', () => batch(list.map((s) => s.real)));

  const first = PEOPLE_IDS.slice(0, PEOPLE / 2);
  const KV = makeKV();
  await KV.put('calendar:next', String(NOW + 1));
  await KV.put('trips:armed', `${TODAY} ${first.at(-1)}`);
  await KV.put('trips:retry', `${TODAY} ${first.join(' ')}`);
  await KV.put('term:reminded', `${TERM} ${first.at(-1)}#1`);
  await KV.put('term:retry', JSON.stringify({ term: TERM, run: 1, users: first.map((u) => [u, 1]) }));
  const kept = (key) => KV._map.get(key) ?? null;
  for (const op of ['get', 'put', 'delete']) {
    const real = KV[op];
    KV[op] = (...a) => call('kv', () => real.apply(KV, a));
  }

  const asked = { armed: new Set(), cleared: [] };
  const TRIPS = {
    idFromName: (id) => id,
    get: (id) => ({
      fetch: (url) =>
        call('trip', () => {
          if (new URL(url).pathname === '/clear') asked.cleared.push(id);
          else asked.armed.add(id);
          if (!tripsAnswer) throw new Error('down');
          return Response.json({ date: TODAY, trips: {} });
        }),
    }),
  };
  const EMAIL = makeEmail();
  const { send } = EMAIL;
  EMAIL.send = (m) => call('email', () => send(m));
  const { fetch } = globalThis;
  let beats = 0;
  let pushes = 0;
  globalThis.fetch = (url, init) =>
    call('fetch', () => {
      const { host } = new URL(url);
      if (host === 'beat.test') return new Response(`${++beats}`);
      if (host === 'oauth2.googleapis.com') return Response.json({ access_token: 't' });
      if (host !== 'fcm.googleapis.com') return fetch(url, init);
      pushes++;
      return Response.json({ name: 'sent' });
    });
  const env = {
    ...makeEnv(KV, makeAnalytics()),
    DB,
    EMAIL,
    TRIPS,
    FCM_SERVICE_ACCOUNT,
    PUBLIC_ORIGIN: 'https://beta.terminus.run',
    HEARTBEAT_URL: 'https://beat.test/x',
  };
  await quietly(() => runCron(env, NOW));
  globalThis.fetch = fetch;
  const idleLeft = DB._db.prepare("SELECT COUNT(*) AS n FROM users WHERE id LIKE 'idle%'").get().n;
  const failed = env.AE.events.map(named).filter((r) => r.kind === 'error');
  return { spent, total: total(), refused, beats, pushes, swept, idleLeft, failed: failed.map((r) => r.route), kept, ...asked };
}

for (const tripsAnswer of [true, false])
  test(`the worst run, Trip objects ${tripsAnswer ? 'answering' : 'all failing'}: all of it fits, and the heartbeat goes`, async () => {
    const run = await worstRun({ tripsAnswer });
    assert.deepEqual([run.beats, run.refused], [1, 0], JSON.stringify(run.spent));
    assert.equal(run.swept.length, SLICES * (EVERY_RUN.length + DAILY.length));
    assert.equal(run.armed.size, PEOPLE);
    assert.equal(run.pushes, PEOPLE);
    assert.equal(run.idleLeft, 0);
    assert.equal(run.cleared.length, IDLE, 'each cleared once: one that fails empties itself at midnight');
    assert.deepEqual(run.failed, []);
    assert.ok(run.total < 8_000, `${run.total} calls`);
  });

test('reminders that take most of a run: what can wait stops in time, and nothing is refused', async () => {
  const run = await worstRun({ phones: 8 });
  assert.deepEqual([run.beats, run.refused], [1, 0], JSON.stringify(run.spent));
  assert.equal(run.armed.size, PEOPLE);
  assert.equal(run.pushes, PEOPLE * 8);
  assert.ok(run.idleLeft > 0 && run.idleLeft < IDLE, `${run.idleLeft} left for the next run`);
  assert.equal(run.idleLeft % IDLE_SWEEP.slice, 0);
  assert.equal(run.cleared.length, IDLE - run.idleLeft, 'no account goes without its trip state being cleared');
  assert.deepEqual(run.failed, [], 'stopping early is no failure');
});

test('reminders that would take more than a run has: the rest is still done, and nobody is started who cannot be finished', async () => {
  const phones = 15;
  const run = await worstRun({ phones });
  assert.deepEqual([run.beats, run.refused], [1, 0], JSON.stringify(run.spent));
  assert.equal(run.armed.size, PEOPLE);
  const { users } = JSON.parse(run.kept('term:retry'));
  assert.ok(users.length > 0);
  assert.equal(run.pushes, (PEOPLE - users.length) * phones, 'all of a person’s phones or none');
  const waited = new Set(PEOPLE_IDS.slice(0, PEOPLE / 2));
  assert.deepEqual(
    users.filter(([id, tries]) => tries !== (waited.has(id) ? 1 : 0)),
    [],
    'waiting for the next run is not one of their tries',
  );
  assert.ok(run.swept.length > 0);
  assert.ok(run.kept('housekeeping:day') === null, 'every daily part had more to delete');
  assert.deepEqual([run.idleLeft, run.cleared.length], [IDLE, 0]);
  assert.deepEqual(run.failed, []);
});

test('a call past what is kept back is refused before it is made, one inside another keeps back its own', async () => {
  const timing = new RequestTiming();
  let made = 0;
  const one = () => called('kv', async () => ++made);
  assert.equal(callsLeft(), Infinity, 'outside the cron nothing is held back');
  await withTiming(timing, async () => {
    assert.equal(callsLeft(), Infinity, 'nor in a request');
    await keepingBack(CLOUDFLARE_ALLOWS - 3, async () => {
      assert.equal(callsLeft(), 3);
      await one();
      await keepingBack(CLOUDFLARE_ALLOWS - 2, async () => {
        await one();
        await assert.rejects(one(), /no calls left/);
        await keepingBack(0, () => assert.rejects(one(), /no calls left/));
      });
      await one();
      await assert.rejects(one(), /no calls left/);
      assert.equal(callsLeft(), 0);
    });
    await one();
  });
  assert.equal(made, 4);
});

test('a sweep with no calls left waits for the next run, and is not counted as failing', async () => {
  let asked = 0;
  const statement = { bind: () => statement, run: () => called('kv', async () => (asked++, { meta: { changes: 5_000 } })) };
  const steps = [];
  const step = async (name, fn) => steps.push([name, await fn().then(() => 'ran', String)]);
  const calls = SLICES + 2;
  const { cleared } = await withTiming(new RequestTiming(), () =>
    keepingBack(CLOUDFLARE_ALLOWS - calls, () => clearOld({ prepare: () => statement }, EVERY_RUN, NOW, Infinity, step)),
  );
  assert.deepEqual([asked, cleared], [calls, []]);
  assert.deepEqual(
    steps,
    EVERY_RUN.map(({ name }) => [name, 'ran']),
  );
});

test('the steps after the reminders fit in what the reminders keep for them, at their most', async () => {
  const day = '2026-08-04';
  installGlobals(makeFetch(), NOW);
  const KV = makeKV();
  for (const collector of ['active', 'settings', 'eta']) await KV.put(`config:collect:${collector}`, 'on');
  const recorded = gzipSync(JSON.stringify({ v: 1, date: day, services: [], routes: {}, samples: [], pollMs: 30_000 }));
  const files = new Map([[dayKey(day), { body: recorded }]]);
  const read = async (key) => {
    const file = files.get(key);
    return file ? { ...file, arrayBuffer: async () => new Uint8Array(file.body).buffer, json: async () => JSON.parse(file.body) } : null;
  };
  const FILES = { get: read, head: read, put: async (key, body, options) => void files.set(key, { body, ...options }) };
  const DB = makeD1();
  const endsOnTheLast = (n = 0) => ({ bind: () => endsOnTheLast(), run: async () => ({ meta: { changes: ++n < SLICES ? 5_000 : 0 } }) });
  const { prepare } = DB;
  DB.prepare = (sql) => (sql.includes('WHERE rowid IN') ? endsOnTheLast() : prepare(sql));
  const env = withTimedBindings({
    ...makeEnv(KV, makeAnalytics()),
    DB,
    FILES,
    ETA_MODEL: 'shadow',
    ANALYTICS_TOKEN: 't',
    CF_ACCOUNT_ID: 'c',
  });
  const noRows = async () => Response.json({ data: [] });
  const calls = {};
  for (const [name, step] of [
    ['usage', () => recordActive(env, NOW)],
    ['settings', () => recordSettings(env, NOW)],
    ['eta', () => recordEta(env, NOW, noRows)],
    ['etaModel', () => shadowEta(env, NOW, noRows)],
    ['daily clean-up', () => clearDaily(env, NOW, Infinity, (_name, fn) => fn())],
  ]) {
    const timing = new RequestTiming();
    await withTiming(timing, step);
    calls[name] = timing.sent;
  }
  const total = Object.values(calls).reduce((a, b) => a + b);
  assert.deepEqual([calls, total], [{ usage: 4, settings: 4, eta: 60, etaModel: 146, 'daily clean-up': 52 }, 266], 'as internals.md says');
  assert.ok(total <= CALLS_KEPT.afterReminders - CALLS_KEPT.heartbeat);
});
