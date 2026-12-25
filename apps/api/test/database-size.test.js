import test from 'node:test';
import assert from 'node:assert/strict';

import { FROZEN_NOW, installGlobals, makeAnalytics, makeEnv, makeFetch, makeKV, named } from './_stubs.mjs';
import { makeD1, makeEmail } from './_d1.mjs';
import { clearAll } from './_sweeps.mjs';
import { DB_ALERT_BYTES, DB_MAX_BYTES, sizeAfter } from '../src/ops/dbsize.ts';
import { checkDatabaseSize, runCron } from '../src/ops/monitor.ts';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

function world(bytes, { fails = () => false } = {}) {
  installGlobals(makeFetch(), FROZEN_NOW);
  const env = {
    ...makeEnv(makeKV(), makeAnalytics()),
    DB: makeD1(),
    EMAIL: makeEmail(),
    EMAIL_FROM: 'login@example.test',
    ALERT_EMAIL: 'ops@example.test',
  };
  const asked = [];
  const size = { bytes };
  const { prepare } = env.DB;
  const sized = (sql, st) => ({
    ...st,
    bind: (...p) => sized(sql, st.bind(...p)),
    run: async () => {
      if (fails(sql)) throw new Error('D1_ERROR: exceeded execution limits');
      const r = await st.run();
      return { ...r, meta: { ...r.meta, size_after: size.bytes } };
    },
  });
  env.DB.prepare = (sql) => (asked.push(sql), sized(sql, prepare(sql)));
  const keys = [];
  for (const op of ['get', 'put']) {
    const real = env.KV[op];
    env.KV[op] = (key, ...rest) => (keys.push(`${op} ${key}`), real(key, ...rest));
  }
  return { env, size, asked, keys, mails: () => env.EMAIL.sent.filter((m) => m.subject.includes('database')) };
}

const quietly = async (fn) => {
  const { error } = console;
  const said = [];
  console.error = (...a) => said.push(a.join(' '));
  try {
    await fn();
  } finally {
    console.error = error;
  }
  return said;
};

test('the size comes with the clean-up’s own answer, and falls again when rows go', async () => {
  const DB = makeD1();
  const size = async () => (await clearAll(DB, FROZEN_NOW)).bytes;
  const empty = await size();
  assert.ok(empty > 0);
  DB.exec(`INSERT INTO users (id, email, created, last_seen) VALUES ('u', NULL, 0, ${FROZEN_NOW})`);
  DB.exec("INSERT INTO profiles (user_id, json, updated) VALUES ('u', hex(zeroblob(1000000)), 0)");
  assert.ok((await size()) > empty + 1_500_000);
  DB.exec("DELETE FROM users WHERE id = 'u'");
  assert.ok((await size()) < empty + 100_000);
  for (const none of [[], [{ results: [] }], [{ meta: {} }]]) assert.equal(sizeAfter(none), null);
});

test('under the alert size a run asks nothing more and emails nobody', async () => {
  const over = world(DB_ALERT_BYTES);
  const under = world(DB_ALERT_BYTES - 1);
  await quietly(() => runCron(under.env, FROZEN_NOW));
  assert.equal(under.mails().length, 0);
  assert.ok(!under.keys.some((k) => k.includes('database')), under.keys.join());
  await quietly(() => runCron(over.env, FROZEN_NOW));
  assert.deepEqual(under.asked, over.asked, 'nor does the size take a statement of its own');
});

test('past it, whichever run sees it emails the operator, then again only after a week', async () => {
  const { env, size, mails } = world(300_000);
  await quietly(() => runCron(env, FROZEN_NOW));
  assert.ok(await env.KV.get('housekeeping:day'), 'the daily clean-up is done');
  size.bytes = 2_345_000_000;
  await quietly(() => runCron(env, FROZEN_NOW + HOUR / 4));
  assert.equal(mails().length, 1, 'within 15 minutes, not at the next daily clean-up');
  assert.equal(mails()[0].subject, 'terminus: the database is at 2.3 GB of 10 GB');
  assert.equal(mails()[0].to, 'ops@example.test');
  assert.match(mails()[0].text, /RL_ANON/);
  assert.match(mails()[0].text, /\/admin\/#\/accounts/);
  await quietly(() => runCron(env, FROZEN_NOW + HOUR));
  assert.equal(await checkDatabaseSize(env, DB_MAX_BYTES, FROZEN_NOW + 7 * DAY), false);
  assert.equal(mails().length, 1);
  assert.equal(await checkDatabaseSize(env, DB_MAX_BYTES, FROZEN_NOW + 8 * DAY), true);
  assert.equal(mails().length, 2);
});

test('the clean-up failing does not silence it: any answer will do, and with none it asks once', async () => {
  const isDelete = (sql) => sql.startsWith('DELETE');
  for (const [fails, reads] of [
    [isDelete, 1],
    [(sql) => isDelete(sql) && !sql.includes('pair_codes'), 0],
  ]) {
    const { env, asked, mails } = world(3_000_000_000, { fails });
    await quietly(() => runCron(env, FROZEN_NOW));
    await quietly(() => runCron(env, FROZEN_NOW + HOUR / 4));
    assert.equal(mails().length, 1);
    assert.equal(asked.filter((sql) => sql === 'SELECT 1').length, 2 * reads);
  }
});

test('with the database out of reach the size is a failed step, not a silence', async () => {
  const { env, mails } = world(3_000_000_000, { fails: () => true });
  await quietly(() => runCron(env, FROZEN_NOW));
  assert.equal(mails().length, 0);
  assert.equal(env.AE.events.map(named).filter((r) => r.route === 'cron database size').length, 1);
});

test('an email that fails is a failed step, and is tried again at the next run', async () => {
  const { env, mails } = world(DB_ALERT_BYTES);
  const { send } = env.EMAIL;
  env.EMAIL.send = async (m) => {
    if (m.subject.includes('database')) throw new Error('email down');
    return send(m);
  };
  await quietly(() => runCron(env, FROZEN_NOW));
  const failed = env.AE.events.map(named).filter((r) => r.kind === 'error' && r.route === 'cron database size');
  assert.equal(failed.length, 1);
  env.EMAIL.send = send;
  await quietly(() => runCron(env, FROZEN_NOW + HOUR / 4));
  assert.equal(mails().length, 1);
});

test('with nobody to email it stays unsaid, and the beta says it in its log, once', async () => {
  const nobody = world(DB_ALERT_BYTES);
  delete nobody.env.ALERT_EMAIL;
  assert.equal(await checkDatabaseSize(nobody.env, DB_ALERT_BYTES, FROZEN_NOW), false);
  nobody.env.ALERT_EMAIL = 'ops@example.test';
  assert.equal(await checkDatabaseSize(nobody.env, DB_ALERT_BYTES, FROZEN_NOW), true, 'so an address set later hears of it');

  const { env } = world(DB_ALERT_BYTES);
  env.PUBLIC_ORIGIN = 'https://beta.terminus.run';
  const said = await quietly(async () => {
    for (let i = 0; i < 3; i++) await checkDatabaseSize(env, DB_ALERT_BYTES, FROZEN_NOW + i * HOUR);
  });
  assert.equal(env.EMAIL.sent.length, 0);
  assert.equal(said.filter((l) => l.startsWith('beta: terminus: the database is at 2 GB')).length, 1);
});

test('the email says how long new accounts alone would take, and that it can go faster, at any size', async () => {
  for (const [bytes, said] of [
    [DB_ALERT_BYTES, 'about 5 hours'],
    [6_000_000_000, 'about 2 hours'],
    [9_500_000_000, 'about 18 minutes'],
    [9_990_000_000, 'less than 2 minutes'],
    [DB_MAX_BYTES + 1, 'less than 2 minutes'],
  ]) {
    const { env, mails } = world(bytes);
    assert.equal(await checkDatabaseSize(env, bytes, FROZEN_NOW), true);
    const { text } = mails()[0];
    assert.ok(text.includes(`New accounts alone, 300 a minute and each as full as it can be, would fill the rest in ${said}.`), text);
    assert.match(text, /Accounts already made can fill it faster/);
    assert.match(text, /That does not slow accounts already made/);
    assert.doesNotMatch(text, /fastest/i, 'no floor: nothing limits all accounts together');
    assert.equal(text.match(/\d+ (?:hours|minutes)/g).length, 1, 'one length of time in it');
  }
});
