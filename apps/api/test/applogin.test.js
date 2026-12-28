import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';

import { installGlobals, makeDurableObjects, makeEnv, makeFetch, makeKV } from './_stubs.mjs';
import { makeD1, makeEmail } from './_d1.mjs';
import { BASE, send as call } from './_caller.mjs';
import {
  WRONG_CODES_PER_DAY,
  clientFrom,
  hasSetup,
  hashToken,
  inboxKey,
  carryInto,
  versionBelow,
  withCarried,
} from '../src/accounts/accounts.ts';
import { decide, enterCode, mailDevice } from '../src/accounts/applogin.ts';
import { endOfDayMs, sgtDate } from '../src/answer/trip.ts';
import { Trip } from '../src/push/tripdo.ts';
import { GRAPH } from '../src/answer/graph.ts';
import { PROFILE_LIMITS } from '../src/timetable/profile.ts';

const ME = 'student@u.nus.edu';
const HOME = { home: { stops: ['PGP'], residence: 'KEVII' } };

function setup() {
  installGlobals(makeFetch());
  const db = makeD1();
  const email = makeEmail();
  const env = { ...makeEnv(), DB: db, EMAIL: email, EMAIL_FROM: 'terminus@example.test', TRIPS: makeDurableObjects(Trip) };
  return { db, email, env };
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

function lastLink(email) {
  const m = /\/auth\/approve\?r=([A-Za-z0-9_-]+)/.exec(email.sent.at(-1)?.text ?? '');
  return m ? m[1] : null;
}

async function signInApp(env, email, { token, address = ME, name = 'Pixel 8' } = {}) {
  const started = await call(env, '/api/auth/app/start', { method: 'POST', token, body: { email: address, name } });
  assert.equal(started.status, 201);
  const s = await started.json();
  const approved = await call(env, '/auth/approve', { method: 'POST', form: { r: lastLink(email), n: String(s.match) } });
  assert.equal(approved.status, 200);
  const polled = await (await call(env, '/api/auth/app/poll', { method: 'POST', body: { request: s.request, poll: s.poll } })).json();
  assert.equal(polled.status, 'approved');
  return polled;
}

async function signInWeb(env, email, address = ME) {
  await call(env, '/api/auth/login', { method: 'POST', body: { email: address } });
  const res = await call(env, '/auth/verify', { method: 'POST', form: { t: email.lastToken() } });
  return res.headers.get('set-cookie').split(';')[0];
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

const WATCH = { 'x-terminus-client': 'ios-watch/3.11.0' };

async function pairWatch(env, phone) {
  const made = await call(env, '/api/me/pair-code', { method: 'POST', token: phone });
  assert.equal(made.status, 200);
  const { code } = await made.json();
  const paired = await call(env, '/api/pair', { method: 'POST', body: { code, name: 'Apple Watch', platform: 'ios' }, headers: WATCH });
  assert.equal(paired.status, 200);
  return (await paired.json()).token;
}

test('an account with an email pairs as many watches as it likes', async () => {
  const { env, email } = setup();
  const { token: phone } = await signInApp(env, email);
  for (let i = 0; i < 7; i++) await pairWatch(env, phone);
  const { devices } = await (await call(env, '/api/me/devices', { token: phone })).json();
  assert.equal(devices.filter((d) => d.watch).length, 7);
});

test('an anonymous account pairs another device: same account, no email to send', async () => {
  const { env, db, email } = setup();
  const phone = await anon(env);
  await call(env, '/api/me/profile', { method: 'PUT', token: phone, body: HOME });
  const watch = await pairWatch(env, phone);
  assert.equal(email.sent.length, 0, 'nobody to tell');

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
  assert.equal(client, 'ios-watch/3.11.0');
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
  const watch = await pairWatch(env, phone);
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
  const watch = await pairWatch(env, phone);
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

test('a watch paired to an anonymous account signs in with an email on its own, leaving the account to the phone', async () => {
  const { env, email, db } = setup();
  const phone = await anon(env);
  await call(env, '/api/me/profile', { method: 'PUT', token: phone, body: HOME });
  const watch = await pairWatch(env, phone);
  const r = await signInApp(env, email, { token: watch, address: 'someone@example.test', name: 'Apple Watch' });
  assert.equal(r.outcome, 'created');
  const me = await (await call(env, '/api/me', { token: phone })).json();
  assert.equal(me.email, null, 'the phone keeps its account, with no email added');
  assert.deepEqual((await (await call(env, '/api/me/profile', { token: phone })).json()).home, HOME.home);
  assert.equal((await (await call(env, '/api/me/profile', { token: r.token })).json()).home, null, 'nothing moved to the new account');
  assert.equal(db._db.prepare('SELECT COUNT(*) AS n FROM users').get().n, 2);
});

test("a watch's token can't fold its anonymous account into another account", async () => {
  const { env, email } = setup();
  const phone = await anon(env);
  const watch = await pairWatch(env, phone);
  const { token } = await signInApp(env, email, { address: 'someone@example.test' });
  const res = await call(env, '/api/auth/app/merge', { method: 'POST', token, body: { anon: watch, keep: 'device' } });
  assert.equal(res.status, 400);
  assert.equal((await call(env, '/api/me', { token: phone })).status, 200);
});

test('app sign-in: the email carries a link, never the number; the page asks for it to be typed', async () => {
  const { env, email } = setup();
  const s = await (await call(env, '/api/auth/app/start', { method: 'POST', body: { email: ME, name: 'MacBook Air' } })).json();
  assert.ok(s.request && s.poll && s.match >= 10 && s.match <= 99);
  const mail = email.sent.at(-1);
  assert.equal(mail.to, ME);
  assert.match(mail.subject, /^Your terminus code: [2-9]{6}$/);
  assert.match(mail.text, /in terminus on MacBook Air/);
  const words = mail.text.replace(/https?:\/\/\S+/g, '').replace('15 minutes', '');
  assert.doesNotMatch(words, new RegExp(`\\b${s.match}\\b`), 'the number is only on the device');

  const page = await (await call(env, `/auth/approve?r=${lastLink(email)}`)).text();
  assert.match(page, /Sign in to terminus on MacBook Air\?/);
  assert.match(page, /<input class="number" id="n" name="n" inputmode="numeric"/, 'a box to type the number into');
  assert.doesNotMatch(page, /name="n" value="\d+"/, 'never numbers to pick from, which let a stranger in one time in three');
  const read = page
    .replace(/<(style|script)\b[^>]*>[\s\S]*?<\/\1>/g, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/Requested [^.]*\./, ' ');
  assert.match(
    read,
    /Sign in to terminus on MacBook Air\?/,
    'the words a person reads, without the CSS or the requested date, are still checked',
  );
  assert.doesNotMatch(read, new RegExp(`\\b${s.match}\\b`), 'the page never shows the number');
  assert.equal((await call(env, `/auth/approve?r=${lastLink(email)}`)).status, 200);
  assert.equal(
    (await (await call(env, '/api/auth/app/poll', { method: 'POST', body: s })).json()).status,
    'pending',
    'opening the page twice (a mail scanner, then the user) changes nothing',
  );
});

test('app sign-in: the code is the only number the keyboard could offer from the email', async () => {
  const { env, email } = setup();
  await call(env, '/api/auth/app/start', { method: 'POST', body: { email: ME, name: 'iPhone 17 Pro' } });
  const mail = email.sent.at(-1);
  const code = mail.subject.match(/(\d{6})$/)[1];
  assert.match(mail.text, /in terminus on iPhone\. /);
  for (const body of [mail.text, mail.html.replace(/<(style|head)\b[\s\S]*?<\/\1>/g, ' ').replace(/<[^>]*>|&[a-z0-9#]+;/g, ' ')]) {
    const numbers = new Set(body.replace(/https?:\/\/\S+/g, '').match(/\b\d+\b/g));
    assert.deepEqual([...numbers].sort(), ['15', code].sort());
  }
});

test('the sign-in email names a device without its model number', () => {
  assert.equal(mailDevice('iPhone 17 Pro'), 'iPhone');
  assert.equal(mailDevice('Pixel 8a'), 'Pixel');
  assert.equal(mailDevice('Galaxy S24 Ultra'), 'Galaxy');
  assert.equal(mailDevice('MacBook Air'), 'MacBook Air');
  assert.equal(mailDevice('2nd phone'), '');
});

test('app sign-in: a wrong number kills the request', async () => {
  const { env, email } = setup();
  const s = await (await call(env, '/api/auth/app/start', { method: 'POST', body: { email: ME, name: 'Pixel' } })).json();
  const wrong = s.match === 99 ? 98 : s.match + 1;
  const res = await call(env, '/auth/approve', { method: 'POST', form: { r: lastLink(email), n: String(wrong) } });
  assert.equal(res.status, 400);
  assert.equal((await (await call(env, '/api/auth/app/poll', { method: 'POST', body: s })).json()).status, 'denied');
  assert.equal((await call(env, '/auth/approve', { method: 'POST', form: { r: lastLink(email), n: String(s.match) } })).status, 400);
});

test('app sign-in: "this wasn\'t me" cancels it and stops app sign-ins to the address for a while', async () => {
  const { env, email } = setup();
  const s = await (await call(env, '/api/auth/app/start', { method: 'POST', body: { email: ME, name: 'Pixel' } })).json();
  assert.equal((await call(env, '/auth/approve', { method: 'POST', form: { r: lastLink(email), n: 'none' } })).status, 200);
  assert.equal((await (await call(env, '/api/auth/app/poll', { method: 'POST', body: s })).json()).status, 'denied');
  const sent = email.sent.length;
  for (const addr of [ME, ME.replace('@', '+x@')]) {
    const again = await call(env, '/api/auth/app/start', { method: 'POST', body: { email: addr, name: 'Pixel' } });
    assert.equal(again.status, 403, `${addr}: refused, and not a 429, which the apps take as "wait" and would hold back pairing with`);
    assert.equal(again.headers.get('retry-after'), null);
    assert.match((await again.json()).error, /turned down recently/);
  }
  assert.equal(email.sent.length, sent, 'nothing more is emailed');
  assert.equal((await call(env, '/api/auth/app/start', { method: 'POST', body: { email: 'other@u.nus.edu', name: 'Pixel' } })).status, 201);
});

test('app sign-in: a code typed after the email cancelled the request says so, not that codes were wrong', async () => {
  const { env, email } = setup();
  const s = await (await call(env, '/api/auth/app/start', { method: 'POST', body: { email: ME, name: 'Pixel' } })).json();
  await call(env, '/auth/approve', { method: 'POST', form: { r: lastLink(email), n: 'none' } });
  const enter = async (headers) => {
    const res = await call(env, '/api/auth/app/code', { method: 'POST', body: { ...s, code: email.lastCode() }, headers });
    return [res.status, await res.json()];
  };
  assert.deepEqual(await enter({}), [400, { status: 'denied', error: 'that request was cancelled; start again' }]);
  assert.deepEqual(await enter({ 'accept-language': 'zh-CN' }), [400, { status: 'denied', error: '这个请求已取消，请重新开始' }]);
});

test('app sign-in: a code typed as the email decides the request gets that decision', async () => {
  for (const [approves, expected] of [
    [true, 'approved'],
    [false, 'cancelled'],
  ]) {
    const { env, db, email } = setup();
    const s = await (await call(env, '/api/auth/app/start', { method: 'POST', body: { email: ME, name: 'Pixel' } })).json();
    const { batch } = db;
    db.batch = async (list) => {
      db.batch = batch;
      await decide(db, lastLink(email), approves ? s.match : null, Date.now());
      return db.batch(list);
    };
    assert.equal(await enterCode(db, s.request, s.poll, email.lastCode(), Date.now()), expected);
  }
});

test('app sign-in: a wrong number does not hold the address', async () => {
  const { env, email } = setup();
  const s = await (await call(env, '/api/auth/app/start', { method: 'POST', body: { email: ME, name: 'Pixel' } })).json();
  await call(env, '/auth/approve', { method: 'POST', form: { r: lastLink(email), n: String(s.match === 99 ? 98 : s.match + 1) } });
  assert.equal(await env.KV.get(`held:${await hashToken(inboxKey(ME))}`), null);
});

test('app sign-in: the token is handed out once, and only for the right poll secret', async () => {
  const { env, email } = setup();
  const s = await (await call(env, '/api/auth/app/start', { method: 'POST', body: { email: ME, name: 'Pixel' } })).json();
  await call(env, '/auth/approve', { method: 'POST', form: { r: lastLink(email), n: String(s.match) } });
  const bad = await (await call(env, '/api/auth/app/poll', { method: 'POST', body: { request: s.request, poll: 'nope' } })).json();
  assert.equal(bad.status, 'expired');
  const ok = await (await call(env, '/api/auth/app/poll', { method: 'POST', body: s })).json();
  assert.equal(ok.status, 'approved');
  assert.equal(ok.outcome, 'created');
  const again = await (await call(env, '/api/auth/app/poll', { method: 'POST', body: s })).json();
  assert.deepEqual(again, { status: 'expired' });
  assert.equal((await (await call(env, '/api/me', { token: ok.token })).json()).email, ME);
});

test('app sign-in: one email a minute per address; a blocked address looks the same and never completes', async () => {
  const { env, email, db } = setup();
  db.exec(`INSERT INTO blocklist VALUES ('bad@example.com', 0)`);
  assert.equal((await call(env, '/api/auth/app/start', { method: 'POST', body: { email: ME, name: 'x' } })).status, 201);
  assert.equal((await call(env, '/api/auth/app/start', { method: 'POST', body: { email: ME, name: 'x' } })).status, 429);
  const before = email.sent.length;
  const res = await call(env, '/api/auth/app/start', { method: 'POST', body: { email: 'bad@example.com', name: 'x' } });
  assert.equal(res.status, 201);
  assert.equal(email.sent.length, before, 'no email to a blocked address');
  const s = await res.json();
  assert.equal((await (await call(env, '/api/auth/app/poll', { method: 'POST', body: s })).json()).status, 'pending');
});

test('adding an email to an anonymous account keeps everything; the old token is replaced', async () => {
  const { env, email, db } = setup();
  const old = await anon(env);
  await call(env, '/api/me/profile', { method: 'PUT', token: old, body: HOME });
  const r = await signInApp(env, email, { token: old });
  assert.equal(r.outcome, 'added-email');
  assert.equal((await call(env, '/api/me', { token: old })).status, 401, 'the anonymous token is gone');
  const profile = await (await call(env, '/api/me/profile', { token: r.token })).json();
  assert.deepEqual(profile.home, HOME.home);
  const u = db._db.prepare('SELECT email, email_added FROM users').get();
  assert.equal(u.email, ME);
  assert.ok(u.email_added > 0);
  assert.equal(email.sent.length, 1, 'no "device added" email: it is the same device');
});

test('signing in to an existing account from a fresh install drops the empty anonymous account', async () => {
  const { env, email, db } = setup();
  const cookie = await signInWeb(env, email);
  await call(env, '/api/me/profile', { method: 'PUT', cookie, body: HOME });
  const old = await anon(env);
  const id = anonId(db);
  await seedTrip(env, id);
  db.exec('DELETE FROM inbox_mail');
  const r = await signInApp(env, email, { token: old });
  assert.equal(r.outcome, 'signed-in');
  assert.equal(db._db.prepare('SELECT COUNT(*) AS n FROM users').get().n, 1);
  assert.equal(await hasTrip(env, id), false);
  assert.doesNotMatch(email.sent.at(-1).subject, /was added to/, 'approved from the inbox: no second email');
  assert.deepEqual((await (await call(env, '/api/me/profile', { token: r.token })).json()).home, HOME.home);
});

test("the device's setup moves to an account that has none", async () => {
  const { env, email, db } = setup();
  await signInWeb(env, email);
  db.exec('DELETE FROM inbox_mail');
  const old = await anon(env);
  await call(env, '/api/me/profile', { method: 'PUT', token: old, body: HOME });
  const r = await signInApp(env, email, { token: old });
  assert.equal(r.outcome, 'moved-setup');
  assert.deepEqual((await (await call(env, '/api/me/profile', { token: r.token })).json()).home, HOME.home);
  assert.equal(db._db.prepare('SELECT COUNT(*) AS n FROM users').get().n, 1);
});

test('both have a setup: the app chooses, and merge applies it', async () => {
  const { env, email, db } = setup();
  const cookie = await signInWeb(env, email);
  await call(env, '/api/me/profile', { method: 'PUT', cookie, body: { home: { stops: ['UTOWN'] } } });
  db.exec('DELETE FROM inbox_mail');
  const old = await anon(env);
  await call(env, '/api/me/profile', { method: 'PUT', token: old, body: HOME });
  const id = anonId(db);
  await seedTrip(env, id);
  const r = await signInApp(env, email, { token: old });
  assert.equal(r.outcome, 'choose');
  assert.equal(await hasTrip(env, id), true);
  assert.deepEqual((await (await call(env, '/api/me/profile', { token: r.token })).json()).home.stops, ['UTOWN']);

  assert.equal(
    (await call(env, '/api/auth/app/merge', { method: 'POST', token: r.token, body: { anon: 'nope', keep: 'device' } })).status,
    400,
  );
  const merged = await call(env, '/api/auth/app/merge', { method: 'POST', token: r.token, body: { anon: old, keep: 'device' } });
  assert.equal(merged.status, 200);
  assert.deepEqual((await merged.json()).profile.home.stops, ['PGP']);
  assert.equal(db._db.prepare('SELECT COUNT(*) AS n FROM users').get().n, 1);
  assert.equal((await call(env, '/api/me', { token: old })).status, 401);
  assert.equal(await hasTrip(env, id), false);
});

test('the client header names the platform and version; the User-Agent is only a fallback', () => {
  const req = (h) => new Request(BASE, { headers: h });
  assert.deepEqual(clientFrom(req({ 'x-terminus-client': 'android/1.4.0' })), { platform: 'android', client: 'android/1.4.0' });
  assert.deepEqual(clientFrom(req({ 'x-terminus-client': 'Android-Play/1.5.0' })), { platform: 'android', client: 'android-play/1.5.0' });
  assert.deepEqual(clientFrom(req({ 'x-terminus-client': 'ios/0.1', 'user-agent': 'CFNetwork' })), { platform: 'ios', client: 'ios/0.1' });
  assert.deepEqual(clientFrom(req({ 'x-terminus-client': 'toaster/1', 'user-agent': 'Dalvik/2.1' })), {
    platform: 'android',
    client: null,
  });
  assert.deepEqual(clientFrom(req({ 'user-agent': 'terminus/1 CFNetwork/1' })), { platform: 'mac', client: null });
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

test('a setup worth keeping has somewhere to go or somewhere to start', () => {
  const saved = (json) => hasSetup(json);
  assert.equal(saved(null), false);
  assert.equal(saved({ home: null, trips: [], manual: [], places: [], seen: ['onboarding'] }), false);
  assert.equal(saved({ home: { stops: ['PGP'] } }), true);
  assert.equal(saved({ places: [{ key: 'a' }] }), true);
  assert.equal(saved({ pinnedStops: ['PGP'] }), false, 'pinned stops never decide');
  assert.equal(saved({ once: [{ date: '2999-01-01' }] }), false, 'nor do one-off trips');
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

test('app sign-in: the code from the email, typed in the app, signs it in straight away', async () => {
  const { env, email } = setup();
  const s = await (await call(env, '/api/auth/app/start', { method: 'POST', body: { email: ME, name: 'Pixel' } })).json();
  const code = email.lastCode();
  assert.ok(code);
  const res = await call(env, '/api/auth/app/code', { method: 'POST', body: { ...s, code: code.toLowerCase().replace(/(...)/, '$1 ') } });
  assert.equal(res.status, 200);
  const r = await res.json();
  assert.equal(r.status, 'approved');
  assert.equal(r.outcome, 'created');
  assert.equal((await (await call(env, '/api/me', { token: r.token })).json()).email, ME);
  assert.equal((await call(env, '/api/auth/app/code', { method: 'POST', body: { ...s, code } })).status, 400);
  assert.deepEqual(await (await call(env, '/api/auth/app/poll', { method: 'POST', body: s })).json(), { status: 'expired' });
  assert.equal((await call(env, `/auth/approve?r=${lastLink(email)}`)).status, 400);
});

test('app sign-in: five wrong codes kill the request; the code needs the poll secret', async () => {
  const { env, email } = setup();
  const s = await (await call(env, '/api/auth/app/start', { method: 'POST', body: { email: ME, name: 'Pixel' } })).json();
  const code = email.lastCode();
  assert.equal(
    (await (await call(env, '/api/auth/app/code', { method: 'POST', body: { ...s, poll: 'nope', code } })).json()).status,
    'expired',
  );
  const wrong = code === '222222' ? '333333' : '222222';
  for (let i = 0; i < 4; i++) {
    const r = await call(env, '/api/auth/app/code', { method: 'POST', body: { ...s, code: wrong } });
    assert.equal((await r.json()).status, 'pending');
  }
  for (const last of [wrong, code])
    assert.deepEqual(await (await call(env, '/api/auth/app/code', { method: 'POST', body: { ...s, code: last } })).json(), {
      status: 'denied',
      error: 'too many wrong codes; start again',
    });
  assert.equal((await (await call(env, '/api/auth/app/poll', { method: 'POST', body: s })).json()).status, 'denied');
});

test("app sign-in: a day's wrong codes for an address stop its codes, not its link", async () => {
  const { env, email } = setup();
  env.DB._db
    .prepare('INSERT INTO wrong_codes (day, address, n) VALUES (?, ?, ?)')
    .run(new Date(Date.now()).toISOString().slice(0, 10), await hashToken(ME), WRONG_CODES_PER_DAY - 1);
  const s = await (await call(env, '/api/auth/app/start', { method: 'POST', body: { email: ME, name: 'Pixel' } })).json();
  const code = email.lastCode();
  const wrong = code === '222222' ? '333333' : '222222';
  assert.match(
    (await (await call(env, '/api/auth/app/code', { method: 'POST', body: { ...s, code: wrong } })).json()).error,
    /did not work/,
  );
  const res = await call(env, '/api/auth/app/code', { method: 'POST', body: { ...s, code } });
  assert.equal(res.status, 400);
  assert.deepEqual(await res.json(), {
    status: 'pending',
    error: 'that code did not work: check it, or use the link in the email',
  });
  assert.equal((await call(env, '/auth/approve', { method: 'POST', form: { r: lastLink(email), n: String(s.match) } })).status, 200);
  assert.equal((await (await call(env, '/api/auth/app/poll', { method: 'POST', body: s })).json()).status, 'approved');
});

test('app sign-in: wrong codes sent all at once still only get five tries', async () => {
  const { env, email } = setup();
  const s = await (await call(env, '/api/auth/app/start', { method: 'POST', body: { email: ME, name: 'Pixel' } })).json();
  const code = email.lastCode();
  const wrong = code === '222222' ? '333333' : '222222';
  await Promise.all(Array.from({ length: 20 }, () => call(env, '/api/auth/app/code', { method: 'POST', body: { ...s, code: wrong } })));
  assert.equal((await (await call(env, '/api/auth/app/code', { method: 'POST', body: { ...s, code } })).json()).status, 'denied');
});

test('app sign-in: the device name in the email is a name, not a message', async () => {
  const { env, email } = setup();
  await call(env, '/api/auth/app/start', { method: 'POST', body: { email: ME, name: 'Pixel\nVisit https://evil.example/x now' } });
  const text = email.sent.at(-1).text;
  assert.doesNotMatch(text, /evil\.example|https:\/\/evil/);
  assert.match(text, /Pixel Visit https evil example x/);
});

test('merging a device setup into the account is all or nothing', async () => {
  const { mergeAnonymous } = await import('../src/accounts/applogin.ts');
  const { loadProfileJson, openSession, saveProfileJson } = await import('../src/accounts/accounts.ts');
  const { env, db } = setup();
  const now = Date.now();
  const user = { id: 'u', email: ME };
  db._db.prepare('INSERT INTO users (id, email, created, last_seen) VALUES (?, ?, ?, ?)').run(user.id, user.email, now, now);
  await saveProfileJson(db, user.id, { home: { stops: ['COM3'] } }, now);
  const into = { user, tokenHash: await hashToken(await openSession(db, user.id, 'device', 'x', now)) };
  const old = await anon(env);
  await call(env, '/api/me/profile', { method: 'PUT', token: old, body: HOME });
  const id = anonId(db);
  const failing = {
    ...db,
    batch: async () => {
      throw new Error('D1_ERROR: Network connection lost.');
    },
  };
  await assert.rejects(mergeAnonymous(failing, into, old, 'device', now));
  assert.deepEqual((await loadProfileJson(db, user.id)).home.stops, ['COM3'], "D1 dropping the batch leaves the account's setup as it was");
  assert.equal(anonId(db), id, "and the device's account too");
  assert.deepEqual(await mergeAnonymous(db, into, old, 'device', now), { removed: id }, 'then it goes through whole');
  assert.deepEqual((await loadProfileJson(db, user.id)).home.stops, ['PGP']);
  assert.equal(anonId(db), undefined);
});

function beforeNextBatch(db, before) {
  const batch = db.batch.bind(db);
  db.batch = async (stmts) => {
    db.batch = batch;
    await before();
    return batch(stmts);
  };
}

test('app sign-in: a web sign-in taking the email mid-poll spends nothing; the next poll finishes it', async () => {
  const { env, email, db } = setup();
  const old = await anon(env);
  const s = await (await call(env, '/api/auth/app/start', { method: 'POST', token: old, body: { email: ME, name: 'Pixel 8' } })).json();
  await call(env, '/auth/approve', { method: 'POST', form: { r: lastLink(email), n: String(s.match) } });
  beforeNextBatch(db, () => db.exec(`INSERT INTO users (id, email, created, last_seen) VALUES ('web-user', '${ME}', 1, 1)`));
  const first = await (await call(env, '/api/auth/app/poll', { method: 'POST', body: s })).json();
  assert.deepEqual(first, { status: 'pending' });
  assert.equal((await call(env, '/api/me', { token: old })).status, 200, 'the anonymous token still works');
  const second = await (await call(env, '/api/auth/app/poll', { method: 'POST', body: s })).json();
  assert.equal(second.status, 'approved');
  assert.equal(second.outcome, 'signed-in');
  assert.equal(db._db.prepare("SELECT user_id FROM sessions WHERE kind = 'device'").get().user_id, 'web-user');
  assert.equal(db._db.prepare('SELECT COUNT(*) AS n FROM users').get().n, 1);
  assert.deepEqual(await (await call(env, '/api/auth/app/poll', { method: 'POST', body: s })).json(), { status: 'expired' });
});

test('app sign-in: two polls at once hand out one token', async () => {
  const { env, email, db } = setup();
  const s = await (await call(env, '/api/auth/app/start', { method: 'POST', body: { email: ME, name: 'Pixel' } })).json();
  await call(env, '/auth/approve', { method: 'POST', form: { r: lastLink(email), n: String(s.match) } });
  const polls = await Promise.all([1, 2, 3].map(async () => (await call(env, '/api/auth/app/poll', { method: 'POST', body: s })).json()));
  assert.equal(polls.filter((p) => p.status === 'approved').length, 1);
  assert.equal(db._db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE kind = 'device'").get().n, 1);
});

test('a web sign-in or pairing that fails part way can be tried again with the same link or code', async () => {
  const { env, email, db } = setup();
  const log = console.error;
  console.error = () => {};
  try {
    await call(env, '/api/auth/login', { method: 'POST', body: { email: ME } });
    const t = /\/auth\/verify\?t=([A-Za-z0-9_-]+)/.exec(email.sent.at(-1).text)[1];
    beforeNextBatch(db, () => {
      throw new Error('D1 hiccup');
    });
    assert.equal((await call(env, '/auth/verify', { method: 'POST', form: { t } })).status, 503);
    const ok = await call(env, '/auth/verify', { method: 'POST', form: { t } });
    assert.match(ok.headers.get('set-cookie') ?? '', /__Host-tm_s=[^;]+;/);
    const cookie = ok.headers.get('set-cookie').split(';')[0];

    const { code } = await (await call(env, '/api/me/pair-code', { method: 'POST', cookie })).json();
    beforeNextBatch(db, () => {
      throw new Error('D1 hiccup');
    });
    assert.equal((await call(env, '/api/pair', { method: 'POST', body: { code, name: 'Mac' } })).status, 503);
    const paired = await call(env, '/api/pair', { method: 'POST', body: { code, name: 'Mac' } });
    assert.equal(paired.status, 200);
    assert.equal((await call(env, '/api/pair', { method: 'POST', body: { code, name: 'Mac' } })).status, 400, 'still only once');
  } finally {
    console.error = log;
  }
});

const PINS = {
  device: ['UTOWN', 'PGP'],
  account: ['KR-MRT', 'PGP', 'CLB'],
  deviceFirst: ['UTOWN', 'PGP', 'KR-MRT', 'CLB'],
  accountFirst: ['KR-MRT', 'PGP', 'CLB', 'UTOWN'],
};
const ACCOUNT_HOME = { home: { stops: ['UTOWN'], residence: null } };

for (const [mine, theirs, outcome, keep, stop, pins] of [
  [{}, ACCOUNT_HOME, 'signed-in', null, 'UTOWN', PINS.accountFirst],
  [{}, {}, 'signed-in', null, undefined, PINS.accountFirst],
  [HOME, {}, 'moved-setup', null, 'PGP', PINS.deviceFirst],
  [HOME, ACCOUNT_HOME, 'choose', 'account', 'UTOWN', PINS.accountFirst],
  [HOME, ACCOUNT_HOME, 'choose', 'device', 'PGP', PINS.deviceFirst],
])
  test(`joining accounts keeps the pinned stops of both: ${outcome}${keep ? `, keep: ${keep}` : `, home ${stop ?? 'unset'}`}`, async () => {
    const { env, email, db } = setup();
    const cookie = await signInWeb(env, email);
    const save = (who, body) => call(env, '/api/me/profile', { method: 'PUT', ...who, body });
    assert.equal((await save({ cookie }, { ...theirs, pinnedStops: PINS.account })).status, 200);
    db.exec('DELETE FROM inbox_mail');
    const old = await anon(env);
    assert.equal((await save({ token: old }, { ...mine, pinnedStops: PINS.device })).status, 200);
    const r = await signInApp(env, email, { token: old });
    assert.equal(r.outcome, outcome);
    if (keep)
      assert.equal((await call(env, '/api/auth/app/merge', { method: 'POST', token: r.token, body: { anon: old, keep } })).status, 200);
    const profile = await (await call(env, '/api/me/profile', { token: r.token })).json();
    assert.deepEqual([profile.home?.stops[0], profile.pinnedStops], [stop, pins]);
    assert.equal(db._db.prepare('SELECT COUNT(*) AS n FROM users').get().n, 1);
  });

for (const [mine, theirs, stop, pins] of [
  [{}, ACCOUNT_HOME, 'UTOWN', PINS.accountFirst],
  [HOME, ACCOUNT_HOME, 'UTOWN', PINS.accountFirst],
  [HOME, {}, 'PGP', PINS.deviceFirst],
])
  test(`a browser that signs in keeps the pinned stops of both, whichever setup wins (${Object.keys(mine)}/${Object.keys(theirs)})`, async () => {
    const { env, email, db } = setup();
    const save = (cookie, body) => call(env, '/api/me/profile', { method: 'PUT', cookie, body });
    await save(await signInWeb(env, email), { ...theirs, pinnedStops: PINS.account });
    db.exec('DELETE FROM inbox_mail');
    const started = await call(env, '/api/auth/anon/web', { method: 'POST', body: {} });
    const browser = started.headers.get('set-cookie').split(';')[0];
    assert.equal((await save(browser, { ...mine, pinnedStops: PINS.device })).status, 200);
    await call(env, '/api/auth/login', { method: 'POST', cookie: browser, body: { email: ME } });
    const res = await call(env, '/auth/verify', { method: 'POST', cookie: browser, form: { t: email.lastToken() } });
    const cookie = res.headers.get('set-cookie').split(';')[0];
    const profile = await (await call(env, '/api/me/profile', { cookie })).json();
    assert.deepEqual([profile.home?.stops[0], profile.pinnedStops], [stop, pins]);
    assert.equal(db._db.prepare('SELECT COUNT(*) AS n FROM users').get().n, 1);
  });

for (const by of ['app', 'browser'])
  test(`an account that never set up is still offered setup after taking in pinned stops and one-off trips, until it saves something (${by})`, async () => {
    const { env, email, db } = setup();
    await signInWeb(env, email);
    db.exec('DELETE FROM inbox_mail');
    const pins = { pinnedStops: PINS.device, once: [trip('KV')] };
    let who;
    if (by === 'app') {
      const old = await anon(env);
      await call(env, '/api/me/profile', { method: 'PUT', token: old, body: pins });
      who = { token: (await signInApp(env, email, { token: old })).token };
    } else {
      const started = await call(env, '/api/auth/anon/web', { method: 'POST', body: {} });
      const browser = started.headers.get('set-cookie').split(';')[0];
      await call(env, '/api/me/profile', { method: 'PUT', cookie: browser, body: pins });
      await call(env, '/api/auth/login', { method: 'POST', cookie: browser, body: { email: ME } });
      const res = await call(env, '/auth/verify', { method: 'POST', cookie: browser, form: { t: email.lastToken() } });
      who = { cookie: res.headers.get('set-cookie').split(';')[0] };
    }
    const onboarding = async () => (await (await call(env, '/api/me', who)).json()).onboarding;
    const profile = await (await call(env, '/api/me/profile', who)).json();
    assert.deepEqual([profile.pinnedStops, await onboarding()], [PINS.device, 'full']);
    await call(env, '/api/me/profile', { method: 'PUT', ...who, body: { ...pins, clock: '24' } });
    assert.equal(await onboarding(), null);
  });

const DAY = 86_400_000;
const trip = (to, days = 1, arriveByMin = 600) => ({ date: sgtDate(Date.now() + days * DAY), arriveByMin, to, label: to });
const webAnon = async (env) =>
  (await call(env, '/api/auth/anon/web', { method: 'POST', body: {} })).headers.get('set-cookie').split(';')[0];

for (const by of ['app', 'browser'])
  for (const [name, mine, theirs, stop, outcome] of [
    ['only the device has a setup', HOME, {}, 'PGP', 'moved-setup'],
    ['only the account has a setup', {}, ACCOUNT_HOME, 'UTOWN', 'signed-in'],
    ['neither has a setup', {}, {}, undefined, 'signed-in'],
  ])
    test(`joining accounts keeps the one-off trips of both and never lets them decide: ${name} (${by})`, async () => {
      const { env, email, db } = setup();
      const save = async (who, body) => assert.equal((await call(env, '/api/me/profile', { method: 'PUT', ...who, body })).status, 200);
      await save({ cookie: await signInWeb(env, email) }, { ...theirs, once: [trip('COM3'), trip('CLB', -2)] });
      db.exec('DELETE FROM inbox_mail');
      let who;
      if (by === 'app') {
        const old = await anon(env);
        await save({ token: old }, { ...mine, once: [trip('KV'), trip('COM3')] });
        const r = await signInApp(env, email, { token: old });
        assert.equal(r.outcome, outcome);
        who = { token: r.token };
      } else {
        const cookie = await webAnon(env);
        await save({ cookie }, { ...mine, once: [trip('KV'), trip('COM3')] });
        await call(env, '/api/auth/login', { method: 'POST', cookie, body: { email: ME } });
        const res = await call(env, '/auth/verify', { method: 'POST', cookie, form: { t: email.lastToken() } });
        who = { cookie: res.headers.get('set-cookie').split(';')[0] };
      }
      const profile = await (await call(env, '/api/me/profile', who)).json();
      assert.deepEqual([profile.home?.stops[0], profile.once.map((o) => o.to).sort()], [stop, ['COM3', 'KV']]);
      assert.equal(db._db.prepare('SELECT COUNT(*) AS n FROM users').get().n, 1);
    });

test('app sign-in: a browser’s cookie is not the caller, so the account it is for is neither joined nor in the way', async () => {
  const { env, email, db } = setup();
  const start = (cookie, address) => call(env, '/api/auth/app/start', { method: 'POST', cookie, body: { email: address, name: 'x' } });
  const cookie = await webAnon(env);
  const s = await (await start(cookie, ME)).json();
  assert.equal(db._db.prepare('SELECT anon_user_id AS id FROM login_requests').get().id, null);
  await call(env, '/auth/approve', { method: 'POST', form: { r: lastLink(email), n: String(s.match) } });
  const polled = await (await call(env, '/api/auth/app/poll', { method: 'POST', body: { request: s.request, poll: s.poll } })).json();
  assert.equal(polled.outcome, 'created');
  const me = await (await call(env, '/api/me', { cookie })).json();
  assert.equal(me.anonymous, true, 'the browser keeps its own account');
  assert.equal((await start(await signInWeb(env, email, 'web@u.nus.edu'), 'other@u.nus.edu')).status, 201);
});

for (const keep of ['account', 'device'])
  test(`choosing one of two setups keeps the one-off trips of both, keep: ${keep}`, async () => {
    const { env, email, db } = setup();
    const save = (who, body) => call(env, '/api/me/profile', { method: 'PUT', ...who, body });
    await save({ cookie: await signInWeb(env, email) }, { ...ACCOUNT_HOME, once: [trip('COM3')] });
    db.exec('DELETE FROM inbox_mail');
    const old = await anon(env);
    await save({ token: old }, { ...HOME, once: [trip('KV')] });
    const r = await signInApp(env, email, { token: old });
    assert.equal(r.outcome, 'choose');
    assert.equal((await call(env, '/api/auth/app/merge', { method: 'POST', token: r.token, body: { anon: old, keep } })).status, 200);
    const profile = await (await call(env, '/api/me/profile', { token: r.token })).json();
    assert.deepEqual([profile.home.stops[0], profile.once.map((o) => o.to).sort()], [keep === 'device' ? 'PGP' : 'UTOWN', ['COM3', 'KV']]);
  });

test('one-off trips joined stop at the limit, the surviving ones first, past ones making room, whatever is stored', async () => {
  const { env, db } = setup();
  const now = Date.now();
  const live = { sql: '1 = ?', params: [1] };
  db.exec("INSERT INTO users (id, email, created, last_seen) VALUES ('u', 'u@u.nus.edu', 0, 0)");
  const own = Array.from({ length: 9 }, (_, i) => trip('COM3', 1, 600 + i));
  const others = [trip('KV', -1), trip('KV', 1), trip('KV', 2)];
  const want = [...own, others[1]];
  const join = async (once) => {
    db._db.prepare("INSERT OR REPLACE INTO profiles VALUES ('u', ?, 5)").run(JSON.stringify({ once }));
    await env.DB.batch(carryInto(env.DB, 'u', { once: others }, now, live));
    return JSON.parse(db._db.prepare("SELECT json FROM profiles WHERE user_id = 'u'").get().json).once;
  };
  assert.deepEqual(await join([trip('CLB', -1), ...own]), want);
  assert.deepEqual(withCarried({ once: [trip('CLB', -1), ...own] }, { once: others }, now).once, want);
  assert.deepEqual(await join(['nonsense', null, 3]), others.slice(1));
  assert.deepEqual(await join('nonsense'), others.slice(1));
  assert.deepEqual(await join([{ ...others[1], label: 'mine' }]), [{ ...others[1], label: 'mine' }, others[2]]);
  assert.deepEqual(await join([trip('KV', 0)]), [trip('KV', 0), ...others.slice(1)], 'one for today stays');
});

test('a nearly full profile takes the pinned stops first, then each one-off trip there is room for', async () => {
  const { env, db } = setup();
  const now = Date.now();
  db.exec("INSERT INTO users (id, email, created, last_seen) VALUES ('u', 'u@u.nus.edu', 0, 0)");
  const long = { ...trip('KV', 2), label: 'x'.repeat(60) };
  const from = { pinnedStops: ['UTOWN'], once: [trip('KV'), long, trip('KV', 3)] };
  const bytes = (x) => Buffer.byteLength(JSON.stringify(x));
  const roomFor = (kept) => {
    const base = { share: '', ...kept };
    return PROFILE_LIMITS.bytes - bytes(base);
  };
  for (const [name, kept] of [
    ['both short trips', { pinnedStops: ['UTOWN'], once: [from.once[0], from.once[2]] }],
    ['one trip', { pinnedStops: ['UTOWN'], once: [from.once[0]] }],
    ['the pinned stop alone', { pinnedStops: ['UTOWN'] }],
    ['nothing', {}],
  ]) {
    const full = { share: 'x'.repeat(roomFor(kept)) };
    const want = { ...full, ...kept };
    assert.equal(bytes(want), PROFILE_LIMITS.bytes);
    db._db.prepare("INSERT OR REPLACE INTO profiles VALUES ('u', ?, 5)").run(JSON.stringify(full));
    await env.DB.batch(carryInto(env.DB, 'u', from, now, { sql: '1 = ?', params: [1] }));
    assert.deepEqual(JSON.parse(db._db.prepare("SELECT json FROM profiles WHERE user_id = 'u'").get().json), want, name);
    assert.deepEqual(withCarried(full, from, now), want, name);
  }
});

test('pinned stops joined stop at the limit, and never at a profile the account could not save or read', async () => {
  const eight = GRAPH.stops.slice(0, 8).map((s) => s.code);
  const others = GRAPH.stops.slice(8, 16).map((s) => s.code);
  const live = { sql: '1 = ?', params: [1] };
  const { env, db } = setup();
  db.exec("INSERT INTO users (id, email, created, last_seen) VALUES ('u', 'u@u.nus.edu', 0, 0)");
  const stored = () => db._db.prepare("SELECT json, updated FROM profiles WHERE user_id = 'u'").get();
  const join = async (json, pins) => {
    db._db.prepare("INSERT OR REPLACE INTO profiles VALUES ('u', ?, 5)").run(json);
    await env.DB.batch(carryInto(env.DB, 'u', { pinnedStops: pins }, 1, live));
    return stored();
  };
  const full = await join(JSON.stringify({ gapHours: 3, pinnedStops: eight.slice(0, 6) }), others);
  assert.deepEqual(JSON.parse(full.json), { gapHours: 3, pinnedStops: [...eight.slice(0, 6), ...others.slice(0, 2)] });
  assert.equal(full.updated, 6, 'a new version, so another device sees it');
  const shared = await join(JSON.stringify({ pinnedStops: [eight[1], eight[0]] }), [eight[0], eight[2]]);
  assert.deepEqual(JSON.parse(shared.json).pinnedStops, [eight[1], eight[0], eight[2]], 'the surviving order is kept');
  const big = JSON.stringify({ share: '课'.repeat(5_450), pinnedStops: [] });
  assert.ok(Buffer.byteLength(big) <= PROFILE_LIMITS.bytes && Buffer.byteLength(big) > PROFILE_LIMITS.bytes - 20);
  assert.equal((await join(big, eight)).json, big);
  assert.equal((await join('{', eight)).json, '{');
  assert.deepEqual(withCarried({ pinnedStops: eight.slice(0, 6) }, { pinnedStops: others }, 1).pinnedStops, [
    ...eight.slice(0, 6),
    ...others.slice(0, 2),
  ]);
});
