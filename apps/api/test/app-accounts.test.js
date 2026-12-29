import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';

import { installGlobals, makeDurableObjects, makeEnv, makeFetch, makeKV } from './_stubs.mjs';
import { makeD1 } from './_d1.mjs';
import { BASE, WATCH, pairWatch, send as call } from './_caller.mjs';
import { clientFrom, versionBelow } from '../src/accounts/accounts.ts';
import { endOfDayMs, sgtDate } from '../src/answer/trip.ts';
import { Trip } from '../src/push/tripdo.ts';

const HOME = { home: { stops: ['PGP'], residence: 'KEVII' } };

function setup() {
  installGlobals(makeFetch());
  const db = makeD1();
  const env = { ...makeEnv(), DB: db, TRIPS: makeDurableObjects(Trip) };
  return { db, env };
}

async function anon(env, name = 'Pixel 8') {
  const res = await call(env, '/api/auth/anon', {
    method: 'POST',
    body: { name, platform: 'android' },
    headers: { 'x-terminus-client': 'android/1.4.0' },
  });
  assert.equal(res.status, 201);
  return (await res.json()).token;
}

function anonId(db) {
  return db._db.prepare('SELECT id FROM users WHERE email IS NULL').get()?.id;
}

async function seedTrip(env, userId) {
  const now = Date.now();
  const res = await env.TRIPS.get(userId).fetch('https://trip/update', {
    method: 'POST',
    body: JSON.stringify({
      date: sgtDate(now),
      items: [{ key: '4:600:UTOWN', rec: { kind: 'skipped', at: now } }],
      deleteAt: endOfDayMs(now),
    }),
  });
  assert.equal(res.status, 200);
}

async function hasTrip(env, userId) {
  const day = await (await env.TRIPS.get(userId).fetch(`https://trip/day?date=${sgtDate(Date.now())}`)).json();
  const kept = [...(env.TRIPS.instances.get(userId)?.storage._map.keys() ?? [])].filter((k) => k !== 'gone' && k !== 'deleteAt');
  return day !== null || kept.length > 0;
}

test('an app starts with an anonymous account that works like any device', async () => {
  const { env, db } = setup();
  const token = await anon(env);
  const me = await (await call(env, '/api/me', { token })).json();
  assert.equal(me.email, null);
  assert.equal(me.anonymous, true);
  assert.equal(me.onboarding, 'full');

  assert.equal((await call(env, '/api/me/profile', { method: 'PUT', token, body: HOME })).status, 200);
  const next = await call(env, '/api/me/next', { token });
  assert.equal(next.status, 200);

  const row = db._db.prepare('SELECT u.email, u.via, s.platform, s.client, s.name FROM users u JOIN sessions s ON s.user_id = u.id').get();
  assert.deepEqual({ ...row }, { email: null, via: 'app', platform: 'android', client: 'android/1.4.0', name: 'Pixel 8' });
});

test('an anonymous account cannot make API keys, but its app can delete it', async () => {
  const { env, db } = setup();
  const token = await anon(env);
  assert.equal((await call(env, '/api/me/keys', { method: 'POST', token, body: { name: 'x' } })).status, 403);
  const id = anonId(db);
  await seedTrip(env, id);
  assert.equal((await call(env, '/api/me', { method: 'DELETE', token })).status, 200);
  assert.equal(db._db.prepare('SELECT COUNT(*) AS n FROM users').get().n, 0);
  assert.equal(await hasTrip(env, id), false);
});

test('an anonymous account pairs another device: same account', async () => {
  const { env, db } = setup();
  const phone = await anon(env);
  await call(env, '/api/me/profile', { method: 'PUT', token: phone, body: HOME });
  const watch = await pairWatch(env, { token: phone });

  const me = await (await call(env, '/api/me', { token: watch })).json();
  assert.equal(me.anonymous, true);
  assert.equal((await call(env, '/api/me/next', { token: watch, headers: WATCH })).status, 200);
  assert.deepEqual((await (await call(env, '/api/me/profile', { token: watch })).json()).home, HOME.home);
  assert.equal(db._db.prepare('SELECT COUNT(*) AS n FROM users').get().n, 1);

  const { devices } = await (await call(env, '/api/me/devices', { token: phone })).json();
  assert.deepEqual(
    devices.map((d) => [d.name, d.platform, d.watch, d.current]),
    [
      ['Pixel 8', 'android', false, true],
      ['Apple Watch', 'ios', true, false],
    ],
    'the phone sees the watch as a watch; its platform stays ios for older apps',
  );
  const client = db._db.prepare("SELECT client FROM sessions WHERE name = 'Apple Watch'").get().client;
  assert.equal(client, WATCH['x-terminus-client']);
});

test('a watch is a watch in the devices list by the app it runs, whatever it is named; an iPhone is not', async () => {
  const { env } = setup();
  const phone = await anon(env);
  const made = await call(env, '/api/me/pair-code', { method: 'POST', token: phone });
  const { code } = await made.json();
  assert.equal(
    (await call(env, '/api/pair', { method: 'POST', body: { code, name: 'iPhone' }, headers: WATCH })).status,
    200,
    'named as an iPhone, no platform in the body: the header alone says watch',
  );
  const { devices } = await (await call(env, '/api/me/devices', { token: phone })).json();
  assert.deepEqual(
    devices.map((d) => [d.platform, d.watch]),
    [
      ['android', false],
      ['ios', true],
    ],
  );
});

test("an anonymous account's phone removes its paired watch, which is signed out", async () => {
  const { env } = setup();
  const phone = await anon(env);
  const watch = await pairWatch(env, { token: phone });
  const { devices } = await (await call(env, '/api/me/devices', { token: phone })).json();
  const id = devices.find((d) => !d.current).id;
  assert.equal((await call(env, `/api/me/devices/${id}`, { method: 'DELETE', token: phone })).status, 200);
  assert.equal((await call(env, '/api/me', { token: watch })).status, 401);
  assert.equal((await call(env, '/api/me', { token: phone })).status, 200);
});

test("an anonymous account's pairing codes work once, last 10 minutes, and a new one replaces the old", async () => {
  const { env } = setup();
  const phone = await anon(env);
  const code = async () => (await (await call(env, '/api/me/pair-code', { method: 'POST', token: phone })).json()).code;
  const pair = (c) => call(env, '/api/pair', { method: 'POST', body: { code: c, name: 'Apple Watch' }, headers: WATCH });
  const first = await code();
  const second = await code();
  assert.equal((await pair(first)).status, 400, 'replaced by the second');
  assert.equal((await pair(second)).status, 200);
  assert.equal((await pair(second)).status, 400, 'spent');
  const late = await code();
  installGlobals(makeFetch(), Date.now() + 10 * 60_000 + 1);
  assert.equal((await pair(late)).status, 400, 'expired');
});

test("pair/check names an anonymous account's code without an address, in the asker's language", async () => {
  const { env } = setup();
  const phone = await anon(env);
  const { code } = await (await call(env, '/api/me/pair-code', { method: 'POST', token: phone })).json();
  const en = await call(env, '/api/pair/check', { method: 'POST', body: { code }, headers: WATCH });
  assert.equal(en.status, 200);
  assert.deepEqual(await en.json(), { account: 'an account without an email', anonymous: true });
  const zh = await call(env, '/api/pair/check', { method: 'POST', body: { code }, headers: { ...WATCH, 'accept-language': 'zh-CN' } });
  assert.deepEqual(await zh.json(), { account: '一个没有邮箱的账户', anonymous: true });
  assert.equal(
    (await call(env, '/api/pair', { method: 'POST', body: { code, name: 'p' }, headers: WATCH })).status,
    200,
    'not spent by the check',
  );
});

test("only the watch app takes an anonymous account's code: a link someone sent can't pair your phone to their account", async () => {
  const { env, db } = setup();
  const theirs = await anon(env);
  const { code } = await (await call(env, '/api/me/pair-code', { method: 'POST', token: theirs })).json();
  const phone = { 'x-terminus-client': 'ios/3.11.0' };
  const check = await call(env, '/api/pair/check', { method: 'POST', body: { code }, headers: phone });
  assert.equal(check.status, 400);
  assert.deepEqual(await check.json(), { error: 'that code is wrong or has expired' });
  const inChinese = await call(env, '/api/pair/check', { method: 'POST', body: { code }, headers: { 'accept-language': 'zh-CN' } });
  assert.deepEqual(await inChinese.json(), { error: '配对代码不对或已失效' });
  for (const headers of [phone, { 'x-terminus-client': 'android/3.11.0' }, {}]) {
    const paired = await call(env, '/api/pair', { method: 'POST', body: { code, name: 'iPhone', platform: 'ios' }, headers });
    assert.equal(paired.status, 400);
  }
  assert.equal(db._db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n, 1, 'no session made');
  assert.equal(
    (await call(env, '/api/pair', { method: 'POST', body: { code, name: 'Apple Watch' }, headers: WATCH })).status,
    200,
    'still unspent',
  );
});

test("a watch paired to an anonymous account can't delete it, pair or remove devices; the phone can", async () => {
  const { env, db } = setup();
  const phone = await anon(env);
  const watch = await pairWatch(env, { token: phone });
  const { devices } = await (await call(env, '/api/me/devices', { token: watch })).json();
  const phoneId = devices.find((d) => d.name === 'Pixel 8').id;
  const refused = [
    ['DELETE', '/api/me'],
    ['POST', '/api/me/pair-code'],
    ['DELETE', `/api/me/devices/${phoneId}`],
  ];
  for (const [method, path] of refused) {
    const res = await call(env, path, { method, token: watch, headers: WATCH });
    assert.equal(res.status, 403, `${method} ${path}`);
    assert.deepEqual(await res.json(), { error: 'only the device that started this account can do that' });
  }
  const zh = await call(env, '/api/me', { method: 'DELETE', token: watch, headers: { ...WATCH, 'accept-language': 'zh-CN' } });
  assert.deepEqual(await zh.json(), { error: '只有创建这个账户的设备才能这样做' });
  assert.equal((await call(env, '/api/me', { token: phone })).status, 200, 'the phone is still signed in');
  assert.equal(db._db.prepare('SELECT COUNT(*) AS n FROM users').get().n, 1);
  assert.equal((await call(env, '/api/auth/logout', { method: 'POST', token: watch })).status, 200, 'the watch can still sign itself out');
  assert.equal((await call(env, '/api/me', { token: watch })).status, 401);
  assert.equal((await call(env, '/api/me', { method: 'DELETE', token: phone })).status, 200, 'the phone deletes the account');
});

test('the client header names the platform and version; the User-Agent says nothing', () => {
  const req = (h) => new Request(BASE, { headers: h });
  assert.deepEqual(clientFrom(req({ 'x-terminus-client': 'android/1.4.0' })), { platform: 'android', client: 'android/1.4.0' });
  assert.deepEqual(clientFrom(req({ 'x-terminus-client': 'Android-Play/1.5.0' })), { platform: 'android', client: 'android-play/1.5.0' });
  assert.deepEqual(clientFrom(req({ 'x-terminus-client': 'ios/0.1', 'user-agent': 'CFNetwork' })), { platform: 'ios', client: 'ios/0.1' });
  assert.deepEqual(clientFrom(req({ 'x-terminus-client': 'toaster/1', 'user-agent': 'Dalvik/2.1' })), { platform: null, client: null });
  assert.deepEqual(clientFrom(req({ 'user-agent': 'terminus/1 CFNetwork/1' })), { platform: null, client: null });
});

test('versions compare by number, a pre-release before its release', () => {
  assert.equal(versionBelow('2.5.9', '2.6.0'), true);
  assert.equal(versionBelow('2.6.0', '2.6.0'), false);
  assert.equal(versionBelow('2.10.0', '2.6.0'), false);
  assert.equal(versionBelow('2.6', '2.6.0'), false);
  assert.equal(versionBelow('2.6.0-beta.3', '2.6.0'), true);
  assert.equal(versionBelow('2.6.0-beta.3', '2.6.0-beta.4'), true);
  assert.equal(versionBelow('2.6.0-beta.10', '2.6.0-beta.4'), false);
  assert.equal(versionBelow('2.6.0', '2.6.0-beta.4'), false);
  assert.equal(versionBelow('2.7.0-beta.1', '2.6.0'), false);
  assert.equal(versionBelow('2.6.0+build-1', '2.6.0'), false);
  assert.equal(versionBelow('2.6.0-beta.3+build-1', '2.6.0'), true);
  assert.equal(versionBelow('nightly', '2.6.0'), false);
  assert.equal(versionBelow('1.0.0', 'soon'), false);
});

test('an app older than config:minClient is told to update; everyone else is served', async () => {
  const { env } = setup();
  const as = (client) => ({ token, headers: client ? { 'x-terminus-client': client } : {} });
  const token = await anon(env);
  assert.equal((await call(env, '/api/me/profile', as('android/1.0.0'))).status, 200);

  const strict = { ...env, KV: makeKV({ 'config:minClient': { android: '2.6.0' } }) };
  const old = await call(strict, '/api/me/profile', as('android/2.5.9'));
  assert.equal(old.status, 426);
  assert.deepEqual(await old.json(), { error: 'Update terminus to keep using it.', update: true });
  assert.equal((await call(strict, '/api/me/profile', as('android-beta/2.6.0-beta.3'))).status, 426);
  assert.equal((await call(strict, '/api/me/profile', as('android/2.6.0'))).status, 200);
  assert.equal((await call(strict, '/api/me/profile', as('android-play/2.7.1'))).status, 200);
  assert.equal((await call(strict, '/api/me/profile', as(null))).status, 200, 'no header: the web app and API users');
  assert.equal((await call(strict, '/api/me/profile', as('mac/1.0.0'))).status, 200, 'a platform with no minimum');
  assert.equal((await call(strict, '/api/me/push', { ...as('android/2.5.9'), method: 'DELETE' })).status, 200);
  assert.equal((await call(strict, '/api/auth/logout', { ...as('android/2.5.9'), method: 'POST' })).status, 200);
  const other = await anon(env);
  assert.equal(
    (await call(strict, '/api/me', { token: other, headers: { 'x-terminus-client': 'android/2.5.9' }, method: 'DELETE' })).status,
    200,
  );
});

test('the bus answers refuse an old app too, in Chinese for zh', async () => {
  const { env } = setup();
  const token = await anon(env);
  const strict = { ...env, KV: makeKV({ 'config:minClient': { mac: '2.6.0' } }) };
  const old = await call(strict, '/api/campus', { token, headers: { 'x-terminus-client': 'mac/2.5.0', 'accept-language': 'zh-CN' } });
  assert.equal(old.status, 426);
  assert.deepEqual(await old.json(), { error: '请更新 terminus 以继续使用。', update: true });
  assert.equal((await call(strict, '/api/campus', { token, headers: { 'x-terminus-client': 'mac/2.6.0' } })).status, 200);
  const typo = { ...strict, KV: makeKV() };
  await typo.KV.put('config:minClient', '{android: 2.6');
  assert.equal((await call(typo, '/api/campus', { token, headers: { 'x-terminus-client': 'mac/1.0.0' } })).status, 200);
});

test('migration 0006 keeps every row when it rebuilds users (D1 cascades on DROP TABLE)', () => {
  const dir = new URL('../migrations/', import.meta.url);
  const files = readdirSync(dir)
    .filter((n) => n.endsWith('.sql'))
    .sort();
  const at = files.indexOf('0006_anonymous.sql');
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const f of files.slice(0, at)) db.exec(readFileSync(new URL(f, dir), 'utf8'));
  db.exec(`INSERT INTO users VALUES ('u1', 'a@b.com', 1);
    INSERT INTO sessions VALUES ('h1', 'u1', 'device', 'Pixel', 1, 500, NULL, 'android');
    INSERT INTO profiles VALUES ('u1', '{}', 1);
    INSERT INTO api_keys VALUES ('k1', 'u1', 'kh', 'n', 'abcd', 1, NULL);
    INSERT INTO feedback VALUES ('f1', 'u1', 1, 'wrong', '', 'web', NULL, NULL);
    INSERT INTO pair_codes VALUES ('ABCDEF', 'u1', 9);`);
  db.exec(readFileSync(new URL(files[at], dir), 'utf8'));
  for (const t of ['users', 'sessions', 'profiles', 'api_keys', 'feedback', 'pair_codes']) {
    assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n, 1, t);
  }
  assert.equal(db.prepare('SELECT last_seen FROM users').get().last_seen, 500);
  db.exec("DELETE FROM users WHERE id = 'u1'");
  for (const t of ['sessions', 'profiles', 'api_keys', 'feedback', 'pair_codes']) {
    assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n, 0, t);
  }
});

test('a pairing that fails part way can be tried again with the same code', async (t) => {
  const { env, db } = setup();
  t.mock.method(console, 'error', () => {});
  const { code } = await (await call(env, '/api/me/pair-code', { method: 'POST', token: await anon(env) })).json();
  const pair = () => call(env, '/api/pair', { method: 'POST', body: { code, name: 'Apple Watch' }, headers: WATCH });
  const { batch } = db;
  db.batch = async () => {
    throw new Error('D1_ERROR: Network connection lost.');
  };
  assert.equal((await pair()).status, 503);
  db.batch = batch;
  assert.equal((await pair()).status, 200);
  assert.equal((await pair()).status, 400, 'still only once');
});
