import test from 'node:test';
import assert from 'node:assert/strict';

import nusmods from './fixtures/calendar/nusmods.json' with { type: 'json' };
import holidays from './fixtures/calendar/holidays.json' with { type: 'json' };
import { FROZEN_NOW, installGlobals, makeAnalytics, makeCtx, makeEnv, makeFetch, makeKV } from './_stubs.mjs';
import { makeD1 } from './_d1.mjs';
import { copyFromKv, writeCopy } from '../src/kvcopies.ts';
import defineSite from '../cloudflare.config.ts';
import worker from '../src/index.ts';
import { CRONS, runCron } from '../src/ops/monitor.ts';
import { useCalendar } from '../src/timetable/calendar.ts';
import { NUSMODS_CALENDAR, refreshCalendar } from '../src/timetable/calendarsync.ts';

const MIN = '{"android":"3.0.0"}';

const rows = (db) =>
  db._db
    .prepare('SELECT key, value, checked FROM kv_copies ORDER BY key')
    .all()
    .map((r) => ({ ...r }));
const world = (seed = { 'config:minClient': { android: '3.0.0' } }) => ({ ...makeEnv(makeKV(seed)), DB: makeD1(), KV_COPIES: 'on' });

test.beforeEach(() => useCalendar(null));

test('a copy holds what KV said and when, a missing key as nothing, and never goes back in time', async () => {
  const env = world();
  await copyFromKv(env, ['config:minClient', 'calendar:data'], 1_000);
  assert.deepEqual(rows(env.DB), [
    { key: 'calendar:data', value: null, checked: 1_000 },
    { key: 'config:minClient', value: MIN, checked: 1_000 },
  ]);
  await writeCopy(env, 'config:minClient', 'newer', 3_000);
  await writeCopy(env, 'config:minClient', 'read earlier, written later', 2_000);
  assert.deepEqual(rows(env.DB)[1], { key: 'config:minClient', value: 'newer', checked: 3_000 });
});

test('a key KV will not give keeps the copy it had, with its age, and the other key is still copied', async () => {
  const env = world();
  await copyFromKv(env, ['config:minClient', 'calendar:data'], 1_000);
  const get = env.KV.get;
  env.KV.get = (key, ...rest) => (key === 'config:minClient' ? Promise.reject(new Error('KV is down')) : get(key, ...rest));
  await assert.rejects(copyFromKv(env, ['config:minClient', 'calendar:data'], 2_000), /KV is down/);
  assert.deepEqual(
    rows(env.DB).map((r) => r.checked),
    [2_000, 1_000],
  );
});

test('the cron copies both settings with the switch on, and writes nothing with it off', async () => {
  for (const [on, copies] of [
    ['on', 2],
    ['off', 0],
    [undefined, 0],
  ]) {
    installGlobals(makeFetch());
    const env = { ...world(), KV_COPIES: on };
    await runCron(env, FROZEN_NOW);
    const kept = rows(env.DB);
    assert.equal(kept.length, copies, String(on));
    assert.ok(kept.every((r) => r.checked === FROZEN_NOW));
  }
});

test('a newly fetched calendar is copied as it is written, and a copy that fails does not fail the refresh', async () => {
  const fetchSources = async (url) => Response.json(String(url) === NUSMODS_CALENDAR ? nusmods : holidays);
  const now = Date.UTC(2026, 9, 5, 2, 0);
  installGlobals(fetchSources, now);
  const env = world();
  assert.equal(await refreshCalendar(env, now), 'updated');
  assert.deepEqual(rows(env.DB), [{ key: 'calendar:data', value: await env.KV.get('calendar:data'), checked: now }]);
  const broken = world();
  broken.DB.prepare = () => {
    throw new Error('D1 is down');
  };
  assert.equal(await refreshCalendar(broken, now), 'updated');
  assert.ok(await broken.KV.get('calendar:data'));
});

async function scheduled(cron, change = {}) {
  const did = [];
  const feed = makeFetch();
  installGlobals(async (input, init) => {
    did.push(`fetch ${new URL(typeof input === 'string' ? input : input.url).host}`);
    return feed(input, init);
  }, FROZEN_NOW);
  useCalendar(null);
  const env = { ...world(), AE: makeAnalytics(), ...change };
  const kv = env.KV;
  env.KV = { ...kv };
  for (const op of ['get', 'put', 'delete', 'list']) {
    env.KV[op] = (key, ...rest) => {
      did.push(`${op} ${typeof key === 'string' ? key : ''}`);
      return change.kvFails ? Promise.reject(new Error('KV is down')) : kv[op](key, ...rest);
    };
  }
  const { prepare } = env.DB;
  env.DB.prepare = (sql) => (did.push(sql.includes('kv_copies') ? 'copy' : `sql ${sql}`), prepare(sql));
  env.EMAIL = { send: async () => void did.push('email') };
  await worker.scheduled({ cron, scheduledTime: FROZEN_NOW }, env, makeCtx());
  return { did, env };
}

test('a site has the 2-minute schedule only while its copies are on, so a Worker from before it never runs on it', () => {
  for (const mode of [undefined, 'beta']) {
    const { triggers, env } = defineSite({ mode }).worker;
    const on = env.KV_COPIES.value === 'on';
    assert.deepEqual(
      triggers.map((t) => t.schedule),
      on ? Object.values(CRONS) : [CRONS.checks],
    );
  }
});

test('the 2-minute run reads the minimum from KV, writes its copy, and does nothing else: no fetch, no cron step', async () => {
  const { did, env } = await scheduled('*/2 * * * *');
  assert.deepEqual(did, ['get config:minClient', 'copy']);
  assert.deepEqual(rows(env.DB), [{ key: 'config:minClient', value: MIN, checked: FROZEN_NOW }]);
  assert.deepEqual(env.AE.events, []);
});

test('with the switch off the 2-minute run reads and writes nothing', async () => {
  for (const KV_COPIES of ['off', undefined]) assert.deepEqual((await scheduled('*/2 * * * *', { KV_COPIES })).did, []);
});

test('a schedule the Worker does not know does nothing', async () => {
  for (const cron of ['*/5 * * * *', '', undefined]) assert.deepEqual((await scheduled(cron)).did, []);
});

test('the 15-minute run does what it does with the switch off, plus its two copies', async () => {
  const off = (await scheduled('*/15 * * * *', { KV_COPIES: 'off' })).did;
  const on = (await scheduled('*/15 * * * *')).did;
  const at = on.indexOf('copy');
  assert.deepEqual(on.splice(at - 2, 4), ['get config:minClient', 'get calendar:data', 'copy', 'copy']);
  assert.deepEqual(on, off);
  assert.ok(off.includes('fetch proxy.example.test') && off.some((d) => d.startsWith('sql DELETE')), 'the checks and the housekeeping ran');
});

test('a failed 2-minute run is logged as a cron step is, and leaves the row to age', async () => {
  const DB = makeD1();
  await writeCopy({ ...world(), DB }, 'config:minClient', MIN, 1_000);
  const { env } = await scheduled('*/2 * * * *', { DB, kvFails: true });
  assert.deepEqual(rows(DB), [{ key: 'config:minClient', value: MIN, checked: 1_000 }]);
  assert.deepEqual(
    env.AE.named('error').map((e) => e.route),
    ['cron minimum version copy'],
  );
});
