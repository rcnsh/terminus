import test from 'node:test';
import assert from 'node:assert/strict';

import { installGlobals, makeEnv, makeFetch, makeKV } from './_stubs.mjs';
import { makeD1 } from './_d1.mjs';
import { getArrivals, renewToken } from '../src/feeds/fms.ts';
import { getPublicArrivals } from '../src/feeds/lta.ts';
import { GRAPH_PUBLIC } from '../src/answer/graph.ts';
import { CALLS_KEPT, PUBLIC_PROBE, checkPublicFeed, checkUpstream, remindTerm } from '../src/ops/monitor.ts';
import { remindUser } from '../src/push/push.ts';
import { CALLS_ALLOWED, RequestTiming, keepingBack, withTimedBindings, withTiming } from '../src/timing.ts';

const NOW = Date.parse('2026-08-05T04:00:00Z');
const NOTICE = { title: 'a', body: 'b', zhTitle: 'c', zhBody: 'd' };

const pem = async (algorithm) => {
  const { privateKey } = await crypto.subtle.generateKey(algorithm, true, ['sign', 'verify']);
  const der = Buffer.from(await crypto.subtle.exportKey('pkcs8', privateKey)).toString('base64');
  return `-----BEGIN PRIVATE KEY-----\n${der}\n-----END PRIVATE KEY-----\n`;
};
const APPLE = { APNS_KEY: await pem({ name: 'ECDSA', namedCurve: 'P-256' }), APNS_KEY_ID: 'K', APNS_TEAM_ID: 'T', APNS_TOPIC: 'x.y' };
const rsa = { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' };
const GOOGLE = { FCM_SERVICE_ACCOUNT: JSON.stringify({ project_id: 'p', client_email: 'a@b.c', private_key: await pem(rsa) }) };
const iphone = (i) => `apns:${String(i).padStart(64, '0')}`;
const android = (i) => `fcm:${i}`;

const quietly = async (fn) => {
  const { error, warn, log } = console;
  console.error = console.warn = console.log = () => {};
  try {
    return await fn();
  } finally {
    Object.assign(console, { error, warn, log });
  }
};

const withCalls = (calls, fn) => withTiming(new RequestTiming(), () => keepingBack(CALLS_ALLOWED - calls, fn));

function world(service, token) {
  installGlobals(makeFetch(), NOW);
  const env = withTimedBindings({ ...makeEnv(makeKV()), DB: makeD1(), ...service });
  const add = (user, phones) => {
    env.DB.exec(`INSERT INTO users (id, email, created, last_seen) VALUES ('${user}', '${user}', 0, ${NOW})`);
    for (const i of phones)
      env.DB.exec(
        `INSERT INTO sessions (token_hash, user_id, kind, created, last_seen, push_token) VALUES ('s${i}', '${user}', 'device', 0, ${NOW}, '${token(i)}')`,
      );
  };
  add('cut', [1, 2, 3]);
  add('next', [4]);
  const apple = { refuses: () => false };
  globalThis.fetch = async (url, init) => {
    if (String(url).includes('oauth2.googleapis.com')) return Response.json({ access_token: 't' });
    if (apple.refuses(init.headers.authorization)) return Response.json({ reason: 'ExpiredProviderToken' }, { status: 403 });
    return Response.json({ name: 'sent' });
  };
  return { env, apple };
}

for (const [name, service, token] of [
  ['Apple', APPLE, iphone],
  ['Google', GOOGLE, android],
])
  test(`a reminder cut short by the calls running out leaves ${name} as it was: the next push goes`, async () => {
    for (let calls = 0; calls <= 7; calls++) {
      const { env } = world(service, token);
      await quietly(() => withCalls(calls, () => remindUser(env, 'cut', NOTICE, NOW)));
      assert.deepEqual(await remindUser(env, 'next', NOTICE, NOW), { sent: 1, failed: 0 }, `after ${calls} calls`);
    }
  });

test("Apple refusing an old key's token, with no call left to read the new one, is not Apple being down", async () => {
  const { env, apple } = world(APPLE, iphone);
  const nowS = NOW / 1000;
  await env.KV.put('apns:jwt:K', JSON.stringify({ jwt: 'old', iat: nowS - 60 }));
  await remindUser(env, 'next', NOTICE, NOW);
  await env.KV.put('apns:jwt:K', JSON.stringify({ jwt: 'new', iat: nowS - 30 }));
  apple.refuses = (authorization) => authorization === 'bearer old';
  await quietly(() => withCalls(2, () => remindUser(env, 'cut', NOTICE, NOW)));
  assert.deepEqual(await remindUser(env, 'next', NOTICE, NOW), { sent: 1, failed: 0 });
});

test('a feed call refused for want of calls opens no breaker and leaves no failure behind, whichever call it is', async () => {
  const code = 'COM3';
  for (let calls = 0; calls <= 24; calls++) {
    installGlobals(makeFetch(), NOW);
    const waits = [];
    const ctx = { waitUntil: (p) => waits.push(p) };
    const env = withTimedBindings({ ...makeEnv(makeKV()), LTA_ACCOUNT_KEY: 'k' });
    const nus = () => getArrivals(env, ctx, code, NOW);
    const lta = () => getPublicArrivals(env, ctx, GRAPH_PUBLIC, ...PUBLIC_PROBE, NOW);
    await quietly(async () => {
      for (const work of [() => checkUpstream(env, NOW), () => checkPublicFeed(env, NOW), () => renewToken(env, NOW), nus, lta])
        await withCalls(calls, work).catch(() => {});
      await Promise.all(waits);
    });
    const kept = [...caches.default._store.keys()].filter((k) => /breaker|failed/.test(k));
    assert.deepEqual(kept, [], `${calls} calls`);
    const state = JSON.parse((await env.KV.get('monitor:upstream')) ?? '{"up":true}');
    assert.deepEqual([state.up, state.failures ?? 0], [true, 0], `${calls} calls`);
    assert.equal((await nus()).available, true, `${calls} calls`);
  }
});

test('term reminders over many runs, however few calls each has: every phone once, whoever has many', async () => {
  const some = (i) => (i % 7 === 0 ? 30 : i % 3 === 0 ? 4 : 1);
  const all30 = () => 30;
  for (const [service, token] of [
    [APPLE, iphone],
    [GOOGLE, android],
  ])
    for (const [calls, phonesOf, batch] of [
      [230, some, 30],
      [260, some, 30],
      [300, some, 30],
      [230, all30, 10],
    ]) {
      installGlobals(makeFetch(), NOW);
      const env = withTimedBindings({ ...makeEnv(makeKV()), DB: makeD1(), ...service });
      let all = 0;
      for (let i = 0; i < 60; i++) {
        env.DB.exec(`INSERT INTO users (id, email, created, last_seen) VALUES ('p${100 + i}', 'p${i}', 0, ${NOW})`);
        env.DB.exec(`INSERT INTO profiles (user_id, json, updated) VALUES ('p${100 + i}', '{"trips":[{}]}', 0)`);
        for (let n = phonesOf(i); n > 0; n--, all++)
          env.DB.exec(
            `INSERT INTO sessions (token_hash, user_id, kind, created, last_seen, push_token) VALUES ('s${all}', 'p${100 + i}', 'device', 0, ${NOW}, '${token(all)}')`,
          );
      }
      const got = new Map();
      globalThis.fetch = async (url, init) => {
        if (String(url).includes('oauth2')) return Response.json({ access_token: 't' });
        const to = service === APPLE ? String(url).split('/').at(-1) : JSON.parse(init.body).message.token;
        got.set(to, (got.get(to) ?? 0) + 1);
        return Response.json({ name: 'sent' });
      };
      const reached = [];
      const short = CALLS_ALLOWED - CALLS_KEPT.afterReminders - calls;
      for (let run = 0; run < 70; run++) {
        const timing = Object.assign(new RequestTiming(), { sent: short });
        await quietly(() => withTiming(timing, () => remindTerm(env, NOW + run * 60_000, batch)));
        reached.push(got.size);
      }
      assert.deepEqual([got.size, Math.max(...got.values())], [all, 1], `${calls} calls a run: ${reached}`);
      assert.equal(await env.KV.get('term:retry'), null);
    }
});

test('a person with more phones than any run could reach is left out, and holds up nobody', async () => {
  installGlobals(makeFetch(), NOW);
  const env = withTimedBindings({ ...makeEnv(makeKV()), DB: makeD1(), ...GOOGLE });
  for (const [user, phones] of [
    ['a-many', 1_200],
    ['b-one', 1],
  ]) {
    env.DB.exec(`INSERT INTO users (id, email, created, last_seen) VALUES ('${user}', '${user}', 0, ${NOW})`);
    env.DB.exec(`INSERT INTO profiles (user_id, json, updated) VALUES ('${user}', '{"trips":[{}]}', 0)`);
    env.DB.exec(
      `INSERT INTO sessions (token_hash, user_id, kind, created, last_seen, push_token)
       WITH RECURSIVE k(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM k WHERE i < ${phones}) SELECT '${user}' || i, '${user}', 'device', 0, ${NOW}, 'fcm:' || i FROM k`,
    );
  }
  let sent = 0;
  globalThis.fetch = async (url) =>
    String(url).includes('oauth2') ? Response.json({ access_token: 't' }) : (sent++, Response.json({ name: 'x' }));
  assert.equal(await quietly(() => withCalls(9_500, () => remindTerm(env, NOW))), 1);
  assert.equal(sent, 1);
  assert.equal(await env.KV.get('term:retry'), null);
});
