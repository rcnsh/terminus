import test from 'node:test';
import fs from 'node:fs';
import assert from 'node:assert/strict';

import { FROZEN_NOW, installGlobals, makeCtx, makeEnv, makeFetch, named } from './_stubs.mjs';
import { makeD1, makeEmail } from './_d1.mjs';
import worker from '../src/index.ts';
import { MAIL_TIMEOUT_MS, hashToken, newPairCode, normalizePairCode, sendMail } from '../src/accounts/accounts.ts';
import { callerFor, d1Unavailable } from '../src/accounts/access.ts';
import { WALK } from '../src/config.ts';
import { GRAPH } from '../src/answer/graph.ts';
import venuesJson from '../data/venues.json' with { type: 'json' };
import residencesJson from '../data/residences.json' with { type: 'json' };
import { BASE, naming, send } from './_caller.mjs';

const INVITED = 'friend@u.nus.edu';
const BLOCKED = 'spammer@example.com';

function setup() {
  installGlobals(makeFetch());
  const db = makeD1();
  db.exec(`INSERT INTO blocklist VALUES ('${BLOCKED}', 0)`);
  const email = makeEmail();
  const env = { ...makeEnv(), DB: db, EMAIL: email, EMAIL_FROM: 'terminus@example.test' };
  return { db, email, env };
}

function call(env, path, { key, accept, ifMatch, tab, ...options } = {}) {
  const headers = {
    ...(ifMatch ? { 'if-match': ifMatch } : {}),
    ...(tab === undefined ? {} : { 'x-terminus-account': tab }),
    ...(key ? { 'x-api-key': key } : {}),
    ...(accept ? { accept } : {}),
  };
  return send(env, path, { ...options, headers });
}

async function signIn(env, email) {
  await call(env, '/api/auth/login', { method: 'POST', body: { email: INVITED } });
  const res = await call(env, '/auth/verify', { method: 'POST', form: { t: email.lastToken() } });
  assert.equal(res.status, 303);
  return res.headers.get('set-cookie').split(';')[0];
}

test('sign-up is open; a blocked address gets the same reply and no email', async () => {
  const { env, email } = setup();
  const a = await call(env, '/api/auth/login', { method: 'POST', body: { email: 'Friend@U.NUS.edu ' } });
  const b = await call(env, '/api/auth/login', { method: 'POST', body: { email: BLOCKED } });
  const c = await call(env, '/api/auth/login', { method: 'POST', body: { email: 'anyone@gmail.com' } });
  assert.equal(a.status, 200);
  assert.deepEqual(await a.json(), await b.json(), 'the reply must not reveal the blocklist');
  assert.equal(c.status, 200);
  assert.deepEqual(
    email.sent.map((m) => m.to),
    [INVITED, 'anyone@gmail.com'],
  );
});

test('an older sign-in page still works: it is told there is no check to load, and what it sends of one is ignored', async () => {
  const { env, email } = setup();
  const asked = [];
  globalThis.fetch = async (url) => {
    asked.push(String(url));
    return Response.json({ success: false });
  };
  const config = await call(env, '/api/auth/config');
  assert.equal(config.status, 200);
  assert.deepEqual(await config.json(), { turnstileSiteKey: null });
  const tokens = [null, 'a token from Cloudflare', '', 7, { a: 1 }];
  for (const [i, turnstile] of tokens.entries()) {
    const to = `old${i}@u.nus.edu`;
    assert.equal((await call(env, '/api/auth/login', { method: 'POST', body: { email: to, turnstile, next: '/app/' } })).status, 200);
    assert.equal(email.sent.at(-1).to, to);
    const made = await call(env, '/api/auth/anon/web', { method: 'POST', body: { turnstile } });
    assert.equal(made.status, 201);
    assert.ok(made.headers.get('set-cookie'));
  }
  assert.deepEqual(asked, []);
});

test('web setup recognises its session across reloads and changes tags on sign-in', async () => {
  const { env, email } = setup();
  const tag = async (res) => {
    const { me } = await res.json();
    const cookie = res.headers.get('set-cookie').split(';')[0];
    assert.match(me.sessionTag, /^[a-f0-9]{24}$/);
    assert.equal((await (await call(env, '/api/me', { cookie })).json()).sessionTag, me.sessionTag);
    return me.sessionTag;
  };
  const made = await call(env, '/api/auth/anon/web', { method: 'POST', body: {} });
  const cookie = made.headers.get('set-cookie').split(';')[0];
  const first = await tag(made);
  await call(env, '/api/auth/login', { method: 'POST', cookie, body: { email: INVITED } });
  const signed = await call(env, '/api/auth/code', { method: 'POST', cookie, body: { email: INVITED, code: email.lastCode() } });
  assert.notEqual(await tag(signed), first);
});

test('opening the link does not spend it; the POST does, once', async () => {
  const { env, email } = setup();
  await call(env, '/api/auth/login', { method: 'POST', body: { email: INVITED } });
  const t = email.lastToken();

  const get = await call(env, `/auth/verify?t=${t}`);
  assert.equal(get.status, 200, 'a mail scanner fetching the link must not use it up');
  assert.match(await get.text(), /method="post"/);

  const first = await call(env, '/auth/verify', { method: 'POST', form: { t } });
  assert.equal(first.status, 303);
  assert.match(first.headers.get('set-cookie'), /tm_s=.+HttpOnly; Secure; SameSite=Lax/);

  const again = await call(env, '/auth/verify', { method: 'POST', form: { t } });
  assert.equal(again.status, 400);
});

test('wrong emailed codes sent all at once still only get five tries', async () => {
  const { env, email } = setup();
  await call(env, '/api/auth/login', { method: 'POST', body: { email: INVITED } });
  const code = email.lastCode();
  const wrong = code === '222222' ? '333333' : '222222';
  await Promise.all(
    Array.from({ length: 20 }, () => call(env, '/api/auth/code', { method: 'POST', body: { email: INVITED, code: wrong } })),
  );
  assert.equal((await call(env, '/api/auth/code', { method: 'POST', body: { email: INVITED, code } })).status, 400);
});

test('signing in from the web app: the emailed link goes back to it, and nowhere else', async () => {
  const { env, email } = setup();
  await call(env, '/api/auth/login', { method: 'POST', body: { email: INVITED, next: '/app/' } });
  const text = email.sent.at(-1).text;
  assert.match(text, /\/auth\/verify\?t=[A-Za-z0-9_-]+&next=app/);
  const t = email.lastToken();
  assert.match(await (await call(env, `/auth/verify?t=${t}&next=app`)).text(), /name="next" value="app"/);
  const res = await call(env, '/auth/verify', { method: 'POST', form: { t, next: 'app' } });
  assert.equal(res.headers.get('location'), '/account/?next=/app/');

  const { env: env2, email: email2 } = setup();
  await call(env2, '/api/auth/login', { method: 'POST', body: { email: INVITED, next: 'https://evil.example/' } });
  assert.doesNotMatch(email2.sent.at(-1).text, /next=/);
  const other = await call(env2, '/auth/verify', { method: 'POST', form: { t: email2.lastToken(), next: 'https://evil.example/' } });
  assert.equal(other.headers.get('location'), '/account');
});

test('another site cannot post a sign-in link or a sign-out', async () => {
  const { env, email } = setup();
  await call(env, '/api/auth/login', { method: 'POST', body: { email: INVITED } });
  const t = email.lastToken();
  const post = async (path, site, body) => {
    const ctx = makeCtx();
    const headers = { 'content-type': 'application/x-www-form-urlencoded' };
    if (site) headers['sec-fetch-site'] = site;
    const res = await worker.fetch(new Request(BASE + path, { method: 'POST', headers, body }), env, ctx);
    await ctx.settle();
    return res;
  };
  for (const site of ['cross-site', 'same-site']) {
    assert.equal((await post('/auth/verify', site, new URLSearchParams({ t }).toString())).status, 403, site);
    assert.equal((await post('/api/auth/logout', site, '')).status, 403, site);
  }
  assert.equal((await post('/auth/verify', 'same-origin', new URLSearchParams({ t }).toString())).status, 303);
});

test('a page on a sibling subdomain cannot change the account with the session cookie', async () => {
  const { env, email } = setup();
  const cookie = await signIn(env, email);
  const raw = async (path, headers, body) => {
    const ctx = makeCtx();
    const res = await worker.fetch(new Request(BASE + path, { method: 'POST', headers: await naming(env, headers), body }), env, ctx);
    await ctx.settle();
    return res;
  };
  const sneaky = { 'content-type': 'text/plain; x=application/json' };
  assert.equal((await raw('/api/me/pair-code', { cookie, 'sec-fetch-site': 'same-site' })).status, 403);
  assert.equal((await raw('/api/me/feedback', { ...sneaky, cookie, 'sec-fetch-site': 'same-site' }, '{"note":"hi"}')).status, 403);
  assert.equal((await raw('/api/auth/code', { ...sneaky, 'sec-fetch-site': 'same-site' }, '{}')).status, 403);
  const before = email.sent.length;
  assert.equal(
    (await raw('/api/auth/login', sneaky, JSON.stringify({ email: INVITED }))).status,
    400,
    'an old browser without the header: not read as JSON',
  );
  assert.equal(email.sent.length, before);
  assert.equal((await raw('/api/me/pair-code', { cookie, 'sec-fetch-site': 'same-origin' })).status, 200);
  assert.equal(
    (
      await raw(
        '/api/auth/login',
        { 'content-type': 'application/json; charset=utf-8', 'sec-fetch-site': 'same-origin' },
        JSON.stringify({ email: 'other@u.nus.edu' }),
      )
    ).status,
    200,
  );
  const { code } = await (await call(env, '/api/me/pair-code', { method: 'POST', cookie })).json();
  const { token } = await (await call(env, '/api/pair', { method: 'POST', body: { code } })).json();
  assert.equal((await raw('/api/me/pair-code', { authorization: `Bearer ${token}`, cookie, 'sec-fetch-site': 'cross-site' })).status, 200);
});

test('pairing codes have one ceiling for everyone, on lookups and redeems', async () => {
  const { env, email } = setup();
  const cookie = await signIn(env, email);
  const { code } = await (await call(env, '/api/me/pair-code', { method: 'POST', cookie })).json();
  const keys = [];
  const full = { ...env, RL_PAIR: { limit: async ({ key }) => (keys.push(key), { success: false }) } };
  assert.equal((await call(full, '/api/pair/check', { method: 'POST', body: { code } })).status, 429);
  assert.equal((await call(full, '/api/pair', { method: 'POST', body: { code } })).status, 429);
  assert.deepEqual(keys, ['pair:global', 'pair:global']);
  assert.equal((await call(env, '/api/pair', { method: 'POST', body: { code } })).status, 200);
});

test('the emailed code signs in once, and spends the link with it', async () => {
  const { env, email } = setup();
  await call(env, '/api/auth/login', { method: 'POST', body: { email: INVITED } });
  const msg = email.sent.at(-1);
  const code = email.lastCode();
  assert.match(code, /^[2-9]{6}$/, 'digits, which the keyboard offers from the email');
  assert.equal(msg.subject, `Your terminus code: ${code}`);
  assert.match(msg.text, /because someone entered this address/);

  const typed = `${code.slice(0, 3).toLowerCase()} -${code.slice(3)}`;
  const res = await call(env, '/api/auth/code', { method: 'POST', body: { email: ' Friend@U.NUS.edu', code: typed } });
  assert.equal(res.status, 200);
  const cookie = res.headers.get('set-cookie');
  assert.match(cookie, /tm_s=.+HttpOnly; Secure; SameSite=Lax/);
  const me = await call(env, '/api/me', { cookie: cookie.split(';')[0] });
  assert.equal((await me.json()).email, INVITED);

  assert.equal((await call(env, '/api/auth/code', { method: 'POST', body: { email: INVITED, code } })).status, 400, 'code is single-use');
  assert.equal((await call(env, '/auth/verify', { method: 'POST', form: { t: email.lastToken() } })).status, 400, 'its link went with it');
});

test('a spent link kills its code', async () => {
  const { env, email } = setup();
  await call(env, '/api/auth/login', { method: 'POST', body: { email: INVITED } });
  const code = email.lastCode();
  assert.equal((await call(env, '/auth/verify', { method: 'POST', form: { t: email.lastToken() } })).status, 303);
  assert.equal((await call(env, '/api/auth/code', { method: 'POST', body: { email: INVITED, code } })).status, 400);
});

test('a code only works for its own address, and dies after five wrong guesses', async () => {
  const { env, email } = setup();
  await call(env, '/api/auth/login', { method: 'POST', body: { email: INVITED } });
  const code = email.lastCode();
  const wrong = code === '222222' ? '333333' : '222222';

  assert.equal((await call(env, '/api/auth/code', { method: 'POST', body: { email: 'other@u.nus.edu', code } })).status, 400);
  assert.equal((await call(env, '/api/auth/code', { method: 'POST', body: { email: INVITED, code: 'nope' } })).status, 400);
  for (let i = 0; i < 5; i++) {
    assert.equal((await call(env, '/api/auth/code', { method: 'POST', body: { email: INVITED, code: wrong } })).status, 400);
  }
  assert.equal((await call(env, '/api/auth/code', { method: 'POST', body: { email: INVITED, code } })).status, 400, 'dead after 5 misses');
  assert.equal((await call(env, '/auth/verify', { method: 'POST', form: { t: email.lastToken() } })).status, 303);
});

test('the code is stored hashed, never raw', async () => {
  const { env, email } = setup();
  await call(env, '/api/auth/login', { method: 'POST', body: { email: INVITED } });
  assert.ok(!JSON.stringify([...env.KV._map]).includes(INVITED));
  const { code_hash } = env.DB._db.prepare('SELECT * FROM magic_links').get();
  assert.equal(code_hash, await hashToken(email.lastCode()));
  assert.ok(!JSON.stringify([...env.KV._map, env.DB._db.prepare('SELECT * FROM magic_links').all()]).includes(email.lastCode()));
});

test('tokens are stored hashed, never raw', async () => {
  const { env, email, db } = setup();
  const cookie = await signIn(env, email);
  const raw = cookie.split('=')[1];
  const rows = db._db.prepare('SELECT token_hash FROM sessions').all();
  assert.equal(rows.length, 1);
  assert.notEqual(rows[0].token_hash, raw);
  assert.match(rows[0].token_hash, /^[0-9a-f]{64}$/);
});

test('on the beta, emails come from "terminus beta" and link to the beta site', async () => {
  const { env, email } = setup();
  env.PUBLIC_ORIGIN = 'https://beta.terminus.run';
  const cookie = await signIn(env, email);
  assert.equal(email.sent[0].from.name, 'terminus beta');

  const { code } = await (await call(env, '/api/me/pair-code', { method: 'POST', cookie })).json();
  await call(env, '/api/pair', { method: 'POST', body: { code, name: 'Pixel' } });
  assert.equal(email.sent.at(-1).from.name, 'terminus beta');
  assert.match(email.sent.at(-1).text, /https:\/\/beta\.terminus\.run\/account/);
  assert.doesNotMatch(email.sent.at(-1).text, /https:\/\/terminus\.run/);
});

test('with LINK_ORIGIN, emailed links go there: the old address, if a network refuses terminus.run', async () => {
  const { env, email } = setup();
  env.LINK_ORIGIN = 'https://terminus.rcn.sh';
  const cookie = await signIn(env, email);
  const { code } = await (await call(env, '/api/me/pair-code', { method: 'POST', cookie })).json();
  await call(env, '/api/pair', { method: 'POST', body: { code, name: 'Pixel' } });
  assert.match(email.sent.at(-1).text, /https:\/\/terminus\.rcn\.sh\/account/);
  assert.doesNotMatch(email.sent.at(-1).text, /https:\/\/terminus\.run/);
});

test('/api/me needs a session', async () => {
  const { env } = setup();
  assert.equal((await call(env, '/api/me')).status, 401);
  assert.equal((await call(env, '/api/me', { token: 'made-up' })).status, 401);
});

test('pairing: a code from the web session becomes a device token that can be revoked', async () => {
  const { env, email } = setup();
  const cookie = await signIn(env, email);

  const { code } = await (await call(env, '/api/me/pair-code', { method: 'POST', cookie })).json();
  assert.match(code, /^[2-9A-HJ-NP-TV-Z]{6}$/);

  const paired = await call(env, '/api/pair', { method: 'POST', body: { code: code.toLowerCase(), name: 'Pixel' } });
  assert.equal(paired.status, 200);
  const { token } = await paired.json();

  const me = await (await call(env, '/api/me', { token })).json();
  assert.deepEqual(me, {
    email: INVITED,
    anonymous: false,
    kind: 'device',
    needsReimport: false,
    reimportReason: null,
    term: null,
    onboarding: 'full',
  });

  assert.equal((await call(env, '/api/pair', { method: 'POST', body: { code, name: 'x' } })).status, 400);

  assert.equal(email.sent.at(-1).to, INVITED);
  assert.equal(email.sent.at(-1).subject, 'terminus was added to Pixel');

  assert.equal((await call(env, '/api/me/pair-code', { method: 'POST', token })).status, 200);

  const { devices } = await (await call(env, '/api/me/devices', { cookie })).json();
  assert.equal(devices.length, 1);
  assert.equal(devices[0].name, 'Pixel');
  assert.equal(devices[0].current, false, 'the browser asking is not the device');
  const mine = await (await call(env, '/api/me/devices', { token })).json();
  assert.equal(mine.devices[0].current, true);
  const del = await call(env, `/api/me/devices/${devices[0].id}`, { method: 'DELETE', cookie });
  assert.equal(del.status, 200);
  assert.equal(email.sent.at(-1).subject, 'terminus was added to Pixel', 'removing a device sends no email');
  assert.equal((await call(env, '/api/me', { token })).status, 401, 'a revoked device is signed out');
});

test('pairing: an app that names its platform in the body, with no client header, is listed by it', async () => {
  const { env, email } = setup();
  const cookie = await signIn(env, email);
  const { code } = await (await call(env, '/api/me/pair-code', { method: 'POST', cookie })).json();
  const paired = await call(env, '/api/pair', { method: 'POST', body: { code, name: 'iPhone', platform: 'ios' } });
  assert.equal(paired.status, 200);
  const { devices } = await (await call(env, '/api/me/devices', { cookie })).json();
  assert.equal(devices[0].platform, 'ios');
  assert.equal(devices[0].watch, false, 'an iPhone, not a watch');
});

test('an expired pairing code is refused', async () => {
  const { env, email, db } = setup();
  const cookie = await signIn(env, email);
  const { code } = await (await call(env, '/api/me/pair-code', { method: 'POST', cookie })).json();
  db.exec('UPDATE pair_codes SET expires = 0');
  assert.equal((await call(env, '/api/pair', { method: 'POST', body: { code } })).status, 400);
});

test('a web session in use renews itself; a fresh one is left alone', async () => {
  const { env, email, db } = setup();
  const cookie = await signIn(env, email);
  const fresh = await call(env, '/api/me', { cookie });
  assert.equal(fresh.status, 200);
  assert.equal(fresh.headers.get('set-cookie'), null, 'nothing to renew yet');

  const soon = Date.now() + 8 * 86_400_000;
  db.exec(`UPDATE sessions SET expires = ${soon}`);
  const res = await call(env, '/api/me', { cookie });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('set-cookie'), /Max-Age=2592000/);
  const { expires } = await db.prepare('SELECT expires FROM sessions').first();
  assert.ok(expires > Date.now() + 29 * 86_400_000);
});

test('a web session in daily use still ends 180 days after sign-in, except with no email to sign in again', async () => {
  const { env, email, db } = setup();
  const cookie = await signIn(env, email);
  const old = Date.now() - 181 * 86_400_000;
  db.exec(`UPDATE sessions SET created = ${old}, expires = ${Date.now() + 20 * 86_400_000}`);
  assert.equal((await call(env, '/api/me', { cookie })).status, 401);
  const anon = db._db.prepare('SELECT user_id FROM sessions').get().user_id;
  db.exec(`UPDATE users SET email = NULL WHERE id = '${anon}'`);
  assert.equal((await call(env, '/api/me', { cookie })).status, 200);
});

test('logout ends the session', async () => {
  const { env, email } = setup();
  const cookie = await signIn(env, email);
  const out = await call(env, '/api/auth/logout', { method: 'POST', cookie });
  assert.match(out.headers.get('set-cookie'), /Max-Age=0/);
  assert.equal((await call(env, '/api/me', { cookie })).status, 401);
});

test('profile: defaults, validated writes, and unknown stops rejected', async () => {
  const { env, email } = setup();
  const cookie = await signIn(env, email);

  const empty = await (await call(env, '/api/me/profile', { cookie })).json();
  assert.equal(empty.gapHours, 2);
  assert.deepEqual(empty.places, []);

  const bad = await call(env, '/api/me/profile', {
    method: 'PUT',
    cookie,
    body: { places: [{ key: 'gym', label: 'Gym', to: 'NOWHERE' }] },
  });
  assert.equal(bad.status, 400);
  assert.match((await bad.json()).error, /known stop/);

  const good = await call(env, '/api/me/profile', {
    method: 'PUT',
    cookie,
    body: { home: { lat: 1.2918, lon: 103.7804, stops: ['PGP'] }, places: [{ key: 'mrt', label: 'KR MRT', to: 'KR-MRT' }] },
  });
  assert.equal(good.status, 200);
  const saved = await (await call(env, '/api/me/profile', { cookie })).json();
  assert.deepEqual(saved.home.stops, ['PGP']);
  assert.equal(saved.places[0].to, 'KR-MRT');
  assert.deepEqual(saved.pinnedStops, []);

  const pinned = await call(env, '/api/me/profile', { method: 'PUT', cookie, body: { ...saved, pinnedStops: ['YIH', '16009', 'yih'] } });
  assert.equal(pinned.status, 200);
  assert.deepEqual((await pinned.json()).pinnedStops, ['YIH', '16009'], "shuttle stops, or a public stop by LTA's code");
  assert.deepEqual(
    (await (await call(env, '/api/me/profile', { cookie })).json()).pinnedStops,
    ['YIH', '16009'],
    'kept, and read back whole',
  );
  const badPin = await call(env, '/api/me/profile', { method: 'PUT', cookie, body: { pinnedStops: ['NOWHERE'] } });
  assert.equal(badPin.status, 400);
  assert.equal((await badPin.json()).error, 'pinnedStops must be up to 8 known stop codes');
});

test('/api/me/next with nothing set up asks for setup instead of inventing a trip', async () => {
  const { env, email } = setup();
  const cookie = await signIn(env, email);
  const body = await (await call(env, '/api/me/next', { cookie })).json();
  assert.equal(body.mode, 'free');
  assert.equal(body.label, 'No timetable yet');
  assert.equal(body.card.glance, 'Set up');
  assert.deepEqual(body.arrivals, [], 'no bus it has no reason to suggest');
});

test('an anonymous account and its session are saved together or not at all', async () => {
  const { env } = setup();
  const users = () => env.DB._db.prepare('SELECT count(*) AS n FROM users').get().n;
  const before = users();
  const start = () => call(env, '/api/auth/anon', { method: 'POST', body: { name: 'Phone' } });
  env.DB._db.exec("CREATE TRIGGER refuse BEFORE INSERT ON sessions BEGIN SELECT RAISE(ABORT, 'no room'); END");
  assert.equal((await start()).status, 500);
  assert.equal(users(), before, 'no account nobody can sign in to');
  env.DB._db.exec('DROP TRIGGER refuse');
  const { token } = await (await start()).json();
  const session = env.DB._db
    .prepare(
      'SELECT s.kind, s.expires, s.token_hash, u.email, u.via FROM sessions s JOIN users u ON u.id = s.user_id ORDER BY s.rowid DESC',
    )
    .get();
  assert.deepEqual(
    { ...session },
    { kind: 'device', expires: null, token_hash: await hashToken(token), email: null, via: 'app' },
    'only the hash of the token is kept',
  );
});

test('/api/me/next reads the profile with the session, in one D1 round trip, and logs how long it took', async () => {
  const { env, email } = setup();
  const cookie = await signIn(env, email);
  await call(env, '/api/me/profile', {
    method: 'PUT',
    cookie,
    body: { home: { lat: 1.2918, lon: 103.7804, stops: ['PGP'] }, places: [{ key: 'mrt', label: 'KR MRT', to: 'KR-MRT' }] },
  });
  const asked = [];
  const prepare = env.DB.prepare;
  env.DB.prepare = (sql) => (asked.push(sql), prepare(sql));
  const points = [];
  env.AE = { writeDataPoint: (p) => points.push(p) };
  const body = await (await call(env, '/api/me/next?place=mrt', { cookie })).json();
  assert.equal(body.stop.code, 'PGP', "the profile's home, read with the session");
  assert.ok(asked.some((q) => /FROM sessions s JOIN users u .* LEFT JOIN profiles p/s.test(q)));
  assert.ok(!asked.some((q) => /FROM profiles WHERE user_id/.test(q)), 'no second read for the profile');
  const next = points.filter((p) => p.blobs[0] === 'next');
  assert.equal(next.length, 1, 'one row per answer');
  assert.ok(named(next[0]).tookMs >= 0);
  assert.deepEqual(next[0].indexes, ['next']);

  asked.length = 0;
  await call(env, '/api/me/devices', { cookie });
  assert.ok(!asked.some((q) => /profiles/.test(q)), 'a route that needs no profile reads the session alone');
});

test('a profile read with the session is only ever the session’s own, and none is read for a session that has ended', async () => {
  const { env, email, db } = setup();
  const mine = await signIn(env, email);
  await call(env, '/api/me/profile', { method: 'PUT', cookie: mine, body: { home: { stops: ['PGP'] } } });
  const { token: theirs } = await (await call(env, '/api/auth/anon', { method: 'POST', body: { name: 'Phone' } })).json();
  const { token: empty } = await (await call(env, '/api/auth/anon', { method: 'POST', body: { name: 'Phone' } })).json();
  await call(env, '/api/me/profile', { method: 'PUT', token: theirs, body: { home: { stops: ['UTOWN'] } } });
  const read = async (as) => {
    const res = await call(env, '/api/me/profile', as);
    return [(await res.json()).home?.stops ?? null, res.headers.get('etag')];
  };
  const version = (stop) => `"${db._db.prepare('SELECT updated FROM profiles WHERE json LIKE ?').get(`%${stop}%`).updated}"`;
  assert.deepEqual(await read({ cookie: mine }), [['PGP'], version('PGP')]);
  assert.deepEqual(await read({ token: theirs }), [['UTOWN'], version('UTOWN')]);
  assert.deepEqual(await read({ token: empty }), [null, '"0"'], 'an account with nothing saved gets the defaults, not a neighbour’s');
  const near = async (as) => ((await (await call(env, '/api/me/nearby', as)).json()).stops ?? []).map((n) => n.stop.code);
  const [atMine, atTheirs, atNone] = [await near({ cookie: mine }), await near({ token: theirs }), await near({ token: empty })];
  assert.ok(atMine.includes('PGP') && !atMine.includes('UTOWN'), atMine.join());
  assert.ok(atTheirs.includes('UTOWN') && !atTheirs.includes('PGP'), atTheirs.join());
  assert.deepEqual(atNone, []);

  db.exec("UPDATE sessions SET expires = 1 WHERE kind = 'web'");
  for (const path of ['/api/me', '/api/me/profile', '/api/me/next', '/api/me/nearby', '/api/me/notice']) {
    const res = await call(env, path, { cookie: mine });
    assert.deepEqual([res.status, await res.json()], [401, { error: 'sign in first' }], path);
  }
});

test('/api/me/day answers for an account with no profile saved', async () => {
  const { env, email } = setup();
  const cookie = await signIn(env, email);
  const day = await call(env, '/api/me/day', { cookie });
  assert.equal(day.status, 200);
});

test('/api/me/stops: the stops asked for, as Nearby shows them, with your walk only when it knows where you are', async () => {
  const { env, email } = setup();
  const cookie = await signIn(env, email);
  const near = await (await call(env, '/api/me/nearby?lat=1.2918&lon=103.7804', { cookie })).json();
  const res = await call(env, '/api/me/stops?codes=pgp,NOWHERE,COM3&lat=1.2918&lon=103.7804', { cookie });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(
    body.stops.map((s) => s.stop.code),
    ['PGP', 'COM3'],
    'in the order asked, an unknown code left out',
  );
  const pgp = near.stops.find((s) => s.stop.code === 'PGP');
  assert.deepEqual(body.stops[0].board, pgp.board, "the same board as Nearby's");
  assert.equal(body.stops[0].walkS, pgp.walkS, 'and the same walk');
  assert.ok(body.stops[0].board.every((r) => typeof r.dest === 'string'));

  const pub = await (await call(env, '/api/me/stops?codes=YIH,16009', { cookie })).json();
  assert.deepEqual(
    pub.stops.map((s) => s.stop.code),
    ['YIH', '16009'],
  );
  const yih = (body) => body.stops[0].board.map((r) => r.svc);
  const yihAlone = await (await call(env, '/api/me/stops?codes=YIH', { cookie })).json();
  assert.deepEqual(yih(pub), yih(yihAlone), "a public-only pin doesn't add public buses to the other stops' boards");
  const away = await (await call(env, '/api/me/stops?codes=PGP', { cookie })).json();
  assert.equal(away.stops[0].walkS, null, 'no location: no walk');
  assert.equal((await call(env, '/api/me/stops', { cookie })).status, 400);
  assert.equal((await call(env, `/api/me/stops?codes=${'A,B,C,D,E,F,G,H,I'}`, { cookie })).status, 400, 'more than can be pinned');
});

test('/api/me/nearby?stopped=1 lists the services not running too', async () => {
  const { env, email } = setup();
  const realNow = Date.now;
  Date.now = () => Date.UTC(2026, 9, 7, 13, 30);
  try {
    const cookie = await signIn(env, email);
    const body = await (await call(env, '/api/me/nearby?lat=1.2918&lon=103.7804&stopped=1', { cookie })).json();
    const r1 = body.stops[0].board.find((r) => r.svc === 'R1');
    assert.deepEqual([r1.running, r1.stopped, r1.resumesAt], [false, 'ended', '2026-10-07T23:40:00.000Z']);
    assert.equal(body.stops[0].board.at(-1).running, false, 'after the running ones');
  } finally {
    Date.now = realNow;
  }
});

test('the public API still works without the DB binding', async () => {
  installGlobals(makeFetch());
  const ctx = makeCtx();
  const res = await worker.fetch(new Request(`${BASE}/api/me`), makeEnv(), ctx);
  assert.equal(res.status, 503);
  const health = await worker.fetch(new Request(`${BASE}/api/health`), makeEnv(), ctx);
  assert.equal(health.status, 200);
});

test('pairing codes avoid look-alike characters and normalise user input', () => {
  for (let i = 0; i < 200; i++) assert.match(newPairCode(), /^[2-9A-HJ-NP-TV-Z]{6}$/);
  assert.equal(normalizePairCode('ab3-d4'), null, 'too short once cleaned');
  assert.equal(normalizePairCode(' abc-def '), 'ABCDEF');
  assert.equal(normalizePairCode('ABCDE0'), null, 'zero is not in the alphabet');
});

test('/api/me/next rests outside the day, but favourites still answer', async () => {
  const { env, email } = setup();
  const cookie = await signIn(env, email);
  await call(env, '/api/me/profile', {
    method: 'PUT',
    cookie,
    body: {
      home: { lat: 1.2918, lon: 103.7804, stops: ['PGP'] },
      places: [{ key: 'mrt', label: 'KR MRT', to: 'KR-MRT' }],
      manual: [{ day: 5, arriveByMin: 600, endMin: 720, to: 'COM3', label: 'CS2030 @ COM1' }],
    },
  });
  installGlobals(makeFetch(), Date.UTC(2026, 7, 27, 12, 30));
  const rest = await (await call(env, '/api/me/next', { cookie })).json();
  assert.equal(rest.mode, 'rest');
  assert.equal(rest.label, 'Done for today');
  assert.equal(rest.detail, 'Next: CS2030 @ COM1, tomorrow 10:00');
  assert.deepEqual(rest.places, [{ key: 'mrt', label: 'KR MRT' }]);

  const place = await (await call(env, '/api/me/next?place=mrt', { cookie })).json();
  assert.equal(place.mode, 'trip');
});

test('a device idle for 90 days is signed out', async () => {
  const { env, email, db } = setup();
  const cookie = await signIn(env, email);
  const { code } = await (await call(env, '/api/me/pair-code', { method: 'POST', cookie })).json();
  const { token } = await (await call(env, '/api/pair', { method: 'POST', body: { code } })).json();
  assert.equal((await call(env, '/api/me', { token })).status, 200);
  db.exec(`UPDATE sessions SET last_seen = 0 WHERE kind = 'device'`);
  installGlobals(makeFetch(), 91 * 86_400_000);
  assert.equal((await call(env, '/api/me', { token })).status, 401);
});

test('delete account removes every row for the user', async () => {
  const { env, email, db } = setup();
  const cookie = await signIn(env, email);
  await call(env, '/api/me/profile', { method: 'PUT', cookie, body: { places: [{ key: 'mrt', label: 'KR MRT', to: 'KR-MRT' }] } });
  const { code } = await (await call(env, '/api/me/pair-code', { method: 'POST', cookie })).json();
  const { token } = await (await call(env, '/api/pair', { method: 'POST', body: { code } })).json();
  assert.equal((await call(env, '/api/me', { method: 'DELETE', token })).status, 403, 'a device cannot delete the account');

  assert.ok((await call(env, '/api/me/keys', { method: 'POST', cookie, body: { name: 'My script' } })).ok);
  assert.ok((await call(env, '/api/me/feedback', { method: 'POST', cookie, body: { kind: 'other', note: 'hello', platform: 'web' } })).ok);
  const userId = db._db.prepare('SELECT id FROM users').get().id;
  db.exec(`INSERT INTO trip_outcomes (user_id, trip_key, day, outcome, at) VALUES ('${userId}', 'home:1080', '2026-10-01', 'arrived', 0)`);
  db.exec(`INSERT INTO trip_prefs (user_id, trip_key, pref, label, set_at) VALUES ('${userId}', 'home:1080', 'quiet', 'Home', 0)`);
  db.exec(`INSERT INTO login_requests (id, email, poll_hash, link_hash, code_hash, match, device_name, platform, status, created, expires)
    VALUES ('r', '${INVITED}', 'p', 'l', 'c', 7, 'Pixel', 'android', 'pending', 0, ${Date.now() + 60_000})`);

  const res = await call(env, '/api/me', { method: 'DELETE', cookie });
  assert.equal(res.status, 200);
  for (const t of [
    'users',
    'sessions',
    'profiles',
    'pair_codes',
    'magic_links',
    'api_keys',
    'feedback',
    'trip_outcomes',
    'trip_prefs',
    'login_requests',
  ]) {
    assert.equal(db._db.prepare(`SELECT count(*) AS n FROM ${t}`).get().n, 0, t);
  }
  assert.equal((await call(env, '/api/me', { token })).status, 401);
});

async function movedBrowser() {
  const w = setup();
  const made = await call(w.env, '/api/auth/anon/web', { method: 'POST', body: {} });
  const left = (await made.json()).me.accountTag;
  const cookie = await signIn(w.env, w.email);
  const { accountTag: now } = await (await call(w.env, '/api/me', { cookie })).json();
  const kept = () =>
    JSON.stringify(['users', 'sessions', 'profiles', 'pair_codes', 'api_keys'].map((t) => w.db._db.prepare(`SELECT * FROM ${t}`).all()));
  return { ...w, cookie, left, now, kept };
}

const CHANGES = [
  ['DELETE', '/api/me'],
  ['DELETE', '/api/me/sessions'],
  ['POST', '/api/me/pair-code'],
  ['POST', '/api/me/keys', { name: 'My script' }],
  ['PUT', '/api/me/profile', { gapHours: 3 }],
  ['POST', '/api/me/import', { share: 'https://nusmods.com/timetable/sem-1/share?MA1100=LEC:1' }],
  ['POST', '/api/auth/logout'],
  ['POST', '/api/auth/anon/web', {}],
  ['GET', '/api/me/export'],
];

for (const [who, tab] of [
  ['the account the browser has left', (w) => w.left],
  ['no account', () => null],
])
  test(`signed in by the cookie, a request that changes something and names ${who} is refused and changes nothing`, async () => {
    const w = await movedBrowser();
    const before = w.kept();
    for (const [method, path, body] of CHANGES) {
      const res = await call(w.env, path, { method, cookie: w.cookie, body, tab: tab(w) });
      assert.equal(res.status, 412, `${method} ${path}`);
      assert.deepEqual(await res.json(), {
        error:
          'nothing was changed, because this page is not for the account this browser is signed in to. Reload the page, then try again',
        otherAccount: true,
      });
      assert.equal(res.headers.get('set-cookie'), null, `${method} ${path}`);
    }
    assert.equal(w.kept(), before);
    assert.equal(
      (await call(w.env, '/api/me/profile', { method: 'PUT', cookie: w.cookie, body: { gapHours: 3 }, tab: w.now })).status,
      200,
    );
    assert.equal((await call(w.env, '/api/me', { method: 'DELETE', cookie: w.cookie, tab: w.now })).status, 200);
  });

test('a read may go unnamed, is refused when it names another account, and asking who is signed in always answers', async () => {
  const w = await movedBrowser();
  for (const path of ['/api/me/profile', '/api/me/devices', '/api/me/next']) {
    assert.equal((await call(w.env, path, { cookie: w.cookie, tab: null })).status, 200, path);
    assert.equal((await call(w.env, path, { cookie: w.cookie, tab: w.left })).status, 412, path);
  }
  const who = await call(w.env, '/api/me', { cookie: w.cookie, tab: w.left });
  assert.equal((await who.json()).accountTag, w.now);
});

test('signed in by the cookie, the card and the day say whose they are, whether or not the request named the account', async () => {
  const w = await movedBrowser();
  for (const path of ['/api/me/next', '/api/me/day']) {
    for (const tab of [null, w.now]) {
      const res = await call(w.env, path, { cookie: w.cookie, tab });
      assert.deepEqual([res.status, res.headers.get('x-terminus-account')], [200, w.now], `${path} naming ${tab}`);
    }
    const refused = await call(w.env, path, { cookie: w.cookie, tab: w.left });
    assert.deepEqual([refused.status, refused.headers.get('x-terminus-account')], [412, null], path);
  }
});

test('a bearer token is not told whose the card and the day are, even beside a cookie', async () => {
  const w = await movedBrowser();
  const { token } = await (await call(w.env, '/api/auth/anon', { method: 'POST', body: {} })).json();
  for (const path of ['/api/me/next', '/api/me/day'])
    for (const cookie of [undefined, w.cookie]) {
      const res = await call(w.env, path, { token, cookie });
      assert.deepEqual([res.status, res.headers.get('x-terminus-account')], [200, null], path);
    }
});

test('a link to the export names its account in the address', async () => {
  const w = await movedBrowser();
  const link = (account) => call(w.env, `/api/me/export?account=${account}`, { cookie: w.cookie, tab: null });
  assert.equal((await link(w.left)).status, 412);
  assert.equal((await (await link(w.now)).json()).email, INVITED);
  assert.equal(
    (await call(w.env, `/api/me/profile?account=${w.left}`, { cookie: w.cookie, tab: null })).status,
    200,
    'only the export reads it',
  );
});

test('a code typed on a page that shows another account does not sign the browser in over this one', async () => {
  const w = await movedBrowser();
  installGlobals(makeFetch(), Date.UTC(2026, 7, 27, 12));
  await call(w.env, '/api/auth/login', { method: 'POST', body: { email: 'other@u.nus.edu' } });
  const code = () => ({ email: 'other@u.nus.edu', code: w.email.lastCode() });
  for (const tab of [w.left, null]) {
    const res = await call(w.env, '/api/auth/code', { method: 'POST', cookie: w.cookie, body: code(), tab });
    assert.equal(res.status, 412);
    assert.equal(res.headers.get('set-cookie'), null);
  }
  assert.equal(
    (await call(w.env, '/api/auth/code', { method: 'POST', cookie: w.cookie, body: code(), tab: w.now })).status,
    200,
    'the code was not spent',
  );
});

test('a bearer token is one account’s, and need not name it', async () => {
  const w = await movedBrowser();
  const { code } = await (await call(w.env, '/api/me/pair-code', { method: 'POST', cookie: w.cookie })).json();
  const { token } = await (await call(w.env, '/api/pair', { method: 'POST', body: { code } })).json();
  assert.equal((await call(w.env, '/api/me/profile', { method: 'PUT', token, body: { gapHours: 3 } })).status, 200);
  assert.equal((await call(w.env, '/api/me/profile', { method: 'PUT', token, body: { gapHours: 3 }, tab: w.left })).status, 412);
});

test('signing in again to the same account keeps an open page working; a new account under the email does not', async () => {
  const { env, email } = setup();
  let hour = 0;
  const signInAsNew = async () => {
    installGlobals(makeFetch(), Date.UTC(2026, 7, 27, hour++));
    const cookie = await signIn(env, email);
    return { cookie, ...(await (await call(env, '/api/me', { cookie })).json()) };
  };
  const first = await signInAsNew();
  const again = await signInAsNew();
  assert.notEqual(again.sessionTag, first.sessionTag);
  assert.equal(again.accountTag, first.accountTag);
  const save = (cookie) => call(env, '/api/me/profile', { method: 'PUT', cookie, body: { gapHours: 3 }, tab: first.accountTag });
  assert.equal((await save(again.cookie)).status, 200);
  await call(env, '/api/me', { method: 'DELETE', cookie: again.cookie });
  const remade = await signInAsNew();
  assert.equal((await save(remade.cookie)).status, 412);
});

test('export returns the profile and sessions, never token hashes', async () => {
  const { env, email } = setup();
  const cookie = await signIn(env, email);
  await call(env, '/api/me/profile', { method: 'PUT', cookie, body: { gapHours: 3 } });
  const res = await call(env, '/api/me/export', { cookie });
  assert.match(res.headers.get('content-disposition'), /attachment/);
  const body = await res.json();
  assert.equal(body.email, INVITED);
  assert.equal(body.profile.gapHours, 3);
  assert.equal(body.sessions.length, 1);
  assert.doesNotMatch(JSON.stringify(body), /[0-9a-f]{64}/);
  for (const k of ['created', 'lastSeen', 'startedIn', 'emailAdded', 'askFrom', 'today', 'signInRequests']) assert.ok(k in body, k);
});

test('export: each device with its app, version and push address, as the policy lists them', async () => {
  const { env, email, db } = setup();
  const cookie = await signIn(env, email);
  const { code } = await (await call(env, '/api/me/pair-code', { method: 'POST', cookie })).json();
  await call(env, '/api/pair', { method: 'POST', body: { code, name: 'Pixel 8' } });
  db.exec(`UPDATE sessions SET platform = 'android', client = 'android/2.4.2', push_token = 'fcm-token' WHERE kind = 'device'`);
  const body = await (await call(env, '/api/me/export', { cookie })).json();
  const phone = body.sessions.find((s) => s.kind === 'device');
  assert.deepEqual(
    { name: phone.name, platform: phone.platform, app: phone.app, push: phone.push },
    {
      name: 'Pixel 8',
      platform: 'android',
      app: 'android/2.4.2',
      push: { service: 'firebase', address: 'fcm-token' },
    },
  );
  assert.equal(body.sessions.find((s) => s.kind === 'web').push, null);
  assert.equal(phone.liveActivityPush, null);
  assert.equal(phone.pushLanguage, null);
});

test("export: an iPhone's push address, its Live Activity's (and the one that starts it) and the language it's pushed in", async () => {
  const { env, email, db } = setup();
  const cookie = await signIn(env, email);
  const { code } = await (await call(env, '/api/me/pair-code', { method: 'POST', cookie })).json();
  await call(env, '/api/pair', { method: 'POST', body: { code, name: 'iPhone' } });
  const [push, live, start] = [`apns:${'ab'.repeat(32)}`, `apnsla:${'cd'.repeat(40)}`, `apnsstart:${'ef'.repeat(40)}`];
  db.exec(
    `UPDATE sessions SET platform = 'ios', push_token = '${push}', live_token = '${live}', start_token = '${start}', push_lang = 'zh', push_h12 = 1 WHERE kind = 'device'`,
  );
  const body = await (await call(env, '/api/me/export', { cookie })).json();
  const phone = body.sessions.find((s) => s.kind === 'device');
  assert.deepEqual(
    {
      push: phone.push,
      liveActivityPush: phone.liveActivityPush,
      liveActivityStartPush: phone.liveActivityStartPush,
      pushLanguage: phone.pushLanguage,
      pushClock: phone.pushClock,
    },
    {
      push: { service: 'apple', address: push },
      liveActivityPush: { service: 'apple', address: live },
      liveActivityStartPush: { service: 'apple', address: start },
      pushLanguage: 'zh',
      pushClock: '12',
    },
  );
});

test('sign out everywhere ends every session', async () => {
  const { env, email } = setup();
  const cookie = await signIn(env, email);
  const { code } = await (await call(env, '/api/me/pair-code', { method: 'POST', cookie })).json();
  const { token } = await (await call(env, '/api/pair', { method: 'POST', body: { code } })).json();
  const res = await call(env, '/api/me/sessions', { method: 'DELETE', cookie });
  assert.equal((await res.json()).ended, 2);
  assert.equal((await call(env, '/api/me', { token })).status, 401);
  assert.equal((await call(env, '/api/me', { cookie })).status, 401);
});

test('sign out everywhere also cancels pairing codes and sign-in links made before it', async () => {
  const { env, email } = setup();
  const cookie = await signIn(env, email);
  const { code } = await (await call(env, '/api/me/pair-code', { method: 'POST', cookie })).json();
  const realNow = Date.now;
  Date.now = () => realNow() + 120_000;
  try {
    await call(env, '/api/auth/login', { method: 'POST', body: { email: INVITED } });
    const link = email.lastToken();
    assert.equal((await call(env, '/api/me/sessions', { method: 'DELETE', cookie })).status, 200);
    assert.equal((await call(env, '/api/pair', { method: 'POST', body: { code } })).status, 400);
    assert.equal((await call(env, '/auth/verify', { method: 'POST', form: { t: link } })).status, 400);
  } finally {
    Date.now = realNow;
  }
});

test('home keeps stops only: coordinates are dropped on save', async () => {
  const { env, email, db } = setup();
  const cookie = await signIn(env, email);
  await call(env, '/api/me/profile', { method: 'PUT', cookie, body: { home: { lat: 1.2918, lon: 103.7804, stops: ['PGP'] } } });
  const raw = db._db.prepare('SELECT json FROM profiles').get().json;
  assert.doesNotMatch(raw, /103\.78/);
  assert.deepEqual(JSON.parse(raw).home, { stops: ['PGP'], residence: 'KEVII' });
  const near = await call(env, '/api/me/nearby', { cookie });
  assert.equal(near.status, 200, 'nearby without a location starts from the home stop');
});

test('every limit that refuses says when to try again', async () => {
  const { env, email } = setup();
  const cookie = await signIn(env, email);
  const never = { limit: async () => ({ success: false }) };
  const share = 'https://nusmods.com/timetable/sem-1/share?CS2030=LAB:B1';
  const cases = [
    ['RL_PUBLIC', 'GET', '/api/auth/config'],
    ['RL_PUBLIC', 'POST', '/auth/verify', { form: { t: 'x' } }],
    ['RL_PUBLIC', 'GET', '/auth/approve?r=x'],
    ['RL_PUBLIC', 'POST', '/api/auth/app/poll', { body: { request: 'r', poll: 'p' } }, '10'],
    ['RL_AUTH', 'POST', '/api/auth/login', { body: { email: INVITED } }],
    ['RL_AUTH', 'POST', '/api/auth/code', { body: { email: INVITED, code: 'ABC123' } }],
    ['RL_ANON_IP', 'POST', '/api/auth/anon', { body: {} }],
    ['RL_ANON_IP', 'POST', '/api/auth/anon/web', { body: {} }],
    ['RL_AUTH', 'POST', '/api/auth/app/start', { body: { email: INVITED } }],
    ['RL_AUTH', 'POST', '/api/auth/app/code', { body: { request: 'r', poll: 'p', code: 'ABC123' } }],
    ['RL_AUTH', 'POST', '/auth/approve', { form: { r: 'x', n: '1' } }],
    ['RL_AUTH', 'POST', '/api/pair/check', { body: { code: 'ABC123' } }],
    ['RL_AUTH', 'POST', '/api/pair', { body: { code: 'ABC123' } }],
    ['RL_AUTH', 'GET', '/api/me', { token: 'nonsense' }],
    ['RL_AUTH', 'POST', '/api/me/import', { cookie, body: { share } }],
    ['RL_ANON', 'POST', '/api/auth/anon', { body: {} }],
    ['RL_PAIR', 'POST', '/api/pair/check', { body: { code: 'ABC123' } }],
    ['RL_PAIR', 'POST', '/api/pair', { body: { code: 'ABC123' } }],
    ['RL_ME', 'GET', '/api/me', { cookie }],
  ];
  for (const [binding, method, path, opts = {}, after = '60'] of cases) {
    const res = await call({ ...env, [binding]: never }, path, { method, ...opts });
    assert.equal(res.status, 429, `${binding} ${method} ${path}`);
    assert.equal(res.headers.get('retry-after'), after, `${binding} ${method} ${path}`);
  }
});

test('no 429 in the API goes out without a retry-after', () => {
  const dir = new URL('../src/', import.meta.url);
  const bare = [];
  for (const f of fs.readdirSync(dir, { recursive: true })) {
    if (!f.endsWith('.ts') || f === 'openapi.ts' || f.startsWith('openapi/')) continue;
    for (const [n, line] of fs.readFileSync(new URL(f, dir), 'utf8').split('\n').entries()) {
      if (/,\s*429\s*\)/.test(line)) bare.push(`${f}:${n + 1}`);
    }
  }
  assert.deepEqual(bare, []);
});

test('signed in, the map and answers are limited per account, not per IP', async () => {
  const { env, email } = setup();
  const cookie = await signIn(env, email);
  const never = { limit: async () => ({ success: false }) };
  assert.equal((await call({ ...env, RL_PUBLIC: never }, '/api/campus', { cookie })).status, 200);
  const keys = [];
  const own = { limit: async ({ key }) => (keys.push(key), { success: !key.startsWith('acct:') }) };
  assert.equal((await call({ ...env, RL_ME: own }, '/api/campus', { cookie })).status, 429);
  assert.ok(
    keys.some((k) => /^acct:.+/.test(k)),
    'keyed by account',
  );
  assert.equal((await call({ ...env, RL_PUBLIC: never }, '/api/campus')).status, 429);
  assert.equal((await call(env, '/api/campus')).status, 401);
});

function withNusmods(modules, { down = [] } = {}) {
  const inner = globalThis.fetch;
  globalThis.fetch = async (u, init) => {
    const m = /api\.nusmods\.com\/v2\/[^/]+\/modules\/([^.]+)\.json/.exec(String(u));
    if (!m) return inner(u, init);
    if (down.includes(m[1])) return new Response('bad gateway', { status: 502 });
    const mod = modules[m[1]];
    return mod ? Response.json(mod) : new Response('not found', { status: 404 });
  };
}

const LAB = {
  semesterData: [
    {
      semester: 1,
      timetable: [
        {
          lessonType: 'Laboratory',
          classNo: 'B1',
          day: 'Monday',
          startTime: '1000',
          endTime: '1200',
          venue: 'COM3-0120',
          weeks: [3, 4, 5],
        },
      ],
    },
  ],
};

test('import: limited per account, since each one fetches from NUSMods', async () => {
  const { env, email } = setup();
  const cookie = await signIn(env, email);
  withNusmods({ CS2030: LAB });
  const keys = [];
  const res = await call(
    { ...env, RL_AUTH: { limit: async ({ key }) => (keys.push(key), { success: !key.startsWith('import:') }) } },
    '/api/me/import',
    {
      method: 'POST',
      cookie,
      body: { share: 'https://nusmods.com/timetable/sem-1/share?CS2030=LAB:B1' },
    },
  );
  assert.equal(res.status, 429);
  assert.ok(
    keys.some((k) => /^import:.+/.test(k)),
    'keyed by account',
  );
});

test('import: a NUSMods failure changes nothing and names the module', async () => {
  const { env, email } = setup();
  const cookie = await signIn(env, email);
  withNusmods({ CS2030: LAB });
  const ok = await call(env, '/api/me/import', {
    method: 'POST',
    cookie,
    body: { share: 'https://nusmods.com/timetable/sem-1/share?CS2030=LAB:B1' },
  });
  assert.equal(ok.status, 200);
  const first = await ok.json();
  assert.equal(first.profile.trips.length, 1);
  assert.equal(first.term, 'Sem 1 2026/27');

  withNusmods({ CS2030: LAB }, { down: ['MA1521'] });
  const bad = await call(env, '/api/me/import', {
    method: 'POST',
    cookie,
    body: { share: 'https://nusmods.com/timetable/sem-1/share?CS2030=LAB:B1&MA1521=LEC:1' },
  });
  assert.equal(bad.status, 502);
  assert.match((await bad.json()).error, /MA1521/);
  const after = await (await call(env, '/api/me/profile', { cookie })).json();
  assert.equal(after.trips.length, 1, 'the working timetable survives');
});

test('import: nothing found is refused, not saved as an empty timetable', async () => {
  const { env, email } = setup();
  const cookie = await signIn(env, email);
  await call(env, '/api/me/profile', { method: 'PUT', cookie, body: { manual: [{ day: 1, arriveByMin: 600, to: 'COM3', label: 'Gym' }] } });
  withNusmods({});
  const r = await call(env, '/api/me/import', {
    method: 'POST',
    cookie,
    body: { share: 'https://nusmods.com/timetable/sem-1/share?CS9999=LEC:1' },
  });
  assert.equal(r.status, 422);
  assert.match((await r.json()).error, /CS9999/);
});

test('import: bad module codes and oversized links are rejected up front', async () => {
  const { env, email } = setup();
  const cookie = await signIn(env, email);
  withNusmods({});
  const odd = await call(env, '/api/me/import', {
    method: 'POST',
    cookie,
    body: { share: 'https://nusmods.com/timetable/sem-1/share?..%2Fx=LEC:1' },
  });
  assert.equal(odd.status, 400);
  const many = Array.from({ length: 16 }, (_, i) => `CS${1000 + i}=LEC:1`).join('&');
  const big = await call(env, '/api/me/import', {
    method: 'POST',
    cookie,
    body: { share: `https://nusmods.com/timetable/sem-1/share?${many}` },
  });
  assert.equal(big.status, 400);
  assert.match((await big.json()).error, /limit is 15/);
});

test('import: a link that is not a NUSMods share link, or has no modules, is a 400', async () => {
  const { env, email } = setup();
  const cookie = await signIn(env, email);
  withNusmods({});
  for (const share of [
    '',
    'not a link',
    'https://example.com/timetable/sem-1/share?CS2030=LAB:B1',
    'http://nusmods.com/timetable/sem-1/share?CS2030=LAB:B1',
    `https://nusmods.com/?${'x'.repeat(2000)}`,
  ]) {
    const r = await call(env, '/api/me/import', { method: 'POST', cookie, body: { share } });
    assert.equal(r.status, 400, share.slice(0, 60));
    assert.equal((await r.json()).error, 'not a valid NUSMods share link');
  }
  const none = await call(env, '/api/me/import', {
    method: 'POST',
    cookie,
    body: { share: 'https://nusmods.com/timetable/sem-1/share?hidden=CS2030' },
  });
  assert.equal(none.status, 400);
  assert.equal((await none.json()).error, 'no modules found in that link');
  assert.equal((await call(env, '/api/me/import', { method: 'POST', cookie, body: {} })).status, 400);
});

test('email: odd characters are refused; +tags and gmail dots share one cooldown and the blocklist', async () => {
  const { env, email } = setup();
  assert.equal((await call(env, '/api/auth/login', { method: 'POST', body: { email: 'x,spammer@example.com' } })).status, 400);
  assert.equal((await call(env, '/api/auth/login', { method: 'POST', body: { email: '<a>@example.com' } })).status, 400);
  await call(env, '/api/auth/login', { method: 'POST', body: { email: 'spammer+1@example.com' } });
  await call(env, '/api/auth/login', { method: 'POST', body: { email: 'Jo.Tan@gmail.com' } });
  await call(env, '/api/auth/login', { method: 'POST', body: { email: 'jotan+x@gmail.com' } });
  assert.deepEqual(
    email.sent.map((m) => m.to),
    ['jo.tan@gmail.com'],
    'blocked via +tag; second gmail spelling cooled down',
  );
});

test('an unexpected error is logged and answered with a bare 500', async () => {
  const { env } = setup();
  const errors = [];
  const orig = console.error;
  console.error = (...a) => errors.push(a.join(' '));
  env.DB.prepare = () => {
    throw new Error('D1_ERROR: no such column: secret_internals');
  };
  const r = await call(env, '/api/me?lat=1.29&lon=103.77', { cookie: '__Host-tm_s=whatever' });
  console.error = orig;
  assert.equal(r.status, 500);
  assert.deepEqual(await r.json(), { error: 'something went wrong on our side' });
  assert.ok(errors.some((e) => e.includes('/api/me') && !e.includes('103.77')));
});

test('oversized JSON bodies are refused', async () => {
  const { env, email } = setup();
  const cookie = await signIn(env, email);
  const r = await call(env, '/api/me/profile', { method: 'PUT', cookie, body: { places: [], junk: 'x'.repeat(70_000) } });
  assert.equal(r.status, 400);
});

test('pair/check names the account (masked) without spending the code', async () => {
  const { env, email } = setup();
  const cookie = await signIn(env, email);
  const { code } = await (await call(env, '/api/me/pair-code', { method: 'POST', cookie })).json();
  const r = await call(env, '/api/pair/check', { method: 'POST', body: { code } });
  assert.deepEqual(await r.json(), { account: 'f•••@u.nus.edu', anonymous: false });
  assert.equal((await call(env, '/api/pair', { method: 'POST', body: { code, name: 'p' } })).status, 200, 'still usable');
  assert.equal((await call(env, '/api/pair/check', { method: 'POST', body: { code } })).status, 400, 'spent now');
});

test('/api/me/next carries refreshAt: the next class start while one is ahead', async () => {
  const { env, email } = setup();
  const cookie = await signIn(env, email);
  await call(env, '/api/me/profile', {
    method: 'PUT',
    cookie,
    body: { home: { stops: ['PGP'] }, manual: [{ day: 4, arriveByMin: 600, endMin: 720, to: 'COM3', label: 'CS2030' }] },
  });
  const body = await (await call(env, '/api/me/next', { cookie })).json();
  assert.equal(body.refreshAt, '2026-08-27T02:00:00Z');
  const place = await (await call(env, '/api/me/next?to=UTOWN', { cookie })).json();
  assert.equal(place.refreshAt, undefined);
});

test('the sign-in page names the account and refuses a dead link up front; the cookie is __Host-', async () => {
  const { env, email } = setup();
  await call(env, '/api/auth/login', { method: 'POST', body: { email: INVITED } });
  const page = await call(env, `/auth/verify?t=${email.lastToken()}`);
  const html = await page.text();
  assert.match(html, /friend@u\.nus\.edu/);
  assert.equal(page.headers.get('referrer-policy'), 'no-referrer');
  assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.equal((await call(env, '/auth/verify?t=nonsense')).status, 400);
  const res = await call(env, '/auth/verify', { method: 'POST', form: { t: email.lastToken() } });
  assert.match(res.headers.get('set-cookie'), /^__Host-tm_s=.*Secure/);
});

test('only the __Host- session cookie is read', async () => {
  const { env, email } = setup();
  const cookie = await signIn(env, email);
  const old = cookie.replace('__Host-tm_s=', 'tm_s=');
  assert.equal((await call(env, '/api/me', { cookie: old })).status, 401);
});

test('/api/me/next: a class carries a leave-by time, moved by the walk from home', async () => {
  const { env, email } = setup();
  const cookie = await signIn(env, email);
  const put = (homeWalkMin) =>
    call(env, '/api/me/profile', {
      method: 'PUT',
      cookie,
      body: { home: { stops: ['PGP'] }, homeWalkMin, manual: [{ day: 4, arriveByMin: 660, endMin: 720, to: 'COM3', label: 'CS2030' }] },
    });
  await put(0);
  const a = await (await call(env, '/api/me/next', { cookie })).json();
  assert.equal(a.dest.why, 'class');
  assert.ok(a.leave, 'a class has a leave-by');
  assert.ok(Date.parse(a.leave.at) < Date.parse('2026-08-27T03:00:00Z'));
  await put(5);
  const b = await (await call(env, '/api/me/next', { cookie })).json();
  assert.equal(Date.parse(a.leave.at) - Date.parse(b.leave.at), 5 * 60_000);
  assert.equal(b.leave.estimated, a.leave.estimated);
});

test('/api/me/next between classes counts the walk from the last room to its stop', async () => {
  const { env, email } = setup();
  const cookie = await signIn(env, email);
  const put = (venue) =>
    call(env, '/api/me/profile', {
      method: 'PUT',
      cookie,
      body: {
        home: { stops: ['PGP'] },
        manual: [
          { day: 4, arriveByMin: 480, endMin: 530, to: 'AS5', label: 'EC1101E', venue },
          { day: 4, arriveByMin: 600, endMin: 660, to: 'COM3', label: 'CS2030' },
        ],
      },
    });
  await put('');
  const a = await (await call(env, '/api/me/next', { cookie })).json();
  await put('ARTSCTN');
  const b = await (await call(env, '/api/me/next', { cookie })).json();
  assert.equal(b.dest.label, 'CS2030');
  assert.equal(Date.parse(a.leave.at) - Date.parse(b.leave.at), Math.round(venuesJson.venues.ARTSCTN.m / 1.3) * 1000);
});

test('/api/me/next: a slower walking pace means leaving earlier', async () => {
  const { env, email } = setup();
  const cookie = await signIn(env, email);
  const m = venuesJson.venues.ARTSCTN.m;
  const put = (walkPace) =>
    call(env, '/api/me/profile', {
      method: 'PUT',
      cookie,
      body: {
        home: { stops: ['PGP'] },
        walkPace,
        manual: [
          { day: 4, arriveByMin: 480, endMin: 530, to: 'AS5', label: 'EC1101E', venue: 'ARTSCTN' },
          { day: 4, arriveByMin: 600, endMin: 660, to: 'COM3', label: 'CS2030' },
        ],
      },
    });
  await put('normal');
  const normal = await (await call(env, '/api/me/next', { cookie })).json();
  await put('slow');
  const slow = await (await call(env, '/api/me/next', { cookie })).json();
  assert.ok(Date.parse(normal.leave.at) - Date.parse(slow.leave.at) >= (Math.round(m / 1.1) - Math.round(m / 1.3)) * 1000);
  assert.equal(normal.walkSpeedMs, 1.3, 'the speed comes with the answer, for walk times the apps show themselves');
  assert.equal(slow.walkSpeedMs, 1.1);
});

test('/api/me: a new account gets the full setup, then never again', async () => {
  const { env, email } = setup();
  const cookie = await signIn(env, email);
  const me = async () => (await (await call(env, '/api/me', { cookie })).json()).onboarding;
  assert.equal(await me(), 'full');
  await call(env, '/api/me/profile', { method: 'PUT', cookie, body: { home: { stops: ['PGP'] } } });
  assert.equal(await me(), null, 'an account that has saved something is set up');
  await call(env, '/api/me/profile', { method: 'PUT', cookie, body: { seen: ['onboarding'] } });
  assert.equal(await me(), null);
});

test('a food court works as a favourite and a destination', async () => {
  const { env, email } = setup();
  const cookie = await signIn(env, email);
  const put = await call(env, '/api/me/profile', {
    method: 'PUT',
    cookie,
    body: { home: { stops: ['PGP'] }, places: [{ key: 'deck', label: 'Deck', to: 'THE-DECK' }] },
  });
  assert.equal(put.status, 200);
  const home = await call(env, '/api/me/profile', { method: 'PUT', cookie, body: { home: { stops: ['THE-DECK'] } } });
  assert.equal(home.status, 400, 'home is stops only');
  const next = await (await call(env, '/api/me/next?place=deck', { cookie })).json();
  assert.equal(next.dest.to, 'THE-DECK');
  assert.equal(next.dest.label, 'Deck');
  assert.equal(next.stop.code, 'PGP');
  assert.doesNotMatch(next.label, /Set up|No start point/, 'routed from home to one of its stops');
});

test('/api/me/next in your residence: "You\'re home" after the last class, leave-by in a long gap', async () => {
  const { env, email } = setup();
  const cookie = await signIn(env, email);
  const ring = residencesJson.residences.PGP.areas[0];
  const [lat, lon] = [ring.reduce((s, p) => s + p[0], 0) / ring.length, ring.reduce((s, p) => s + p[1], 0) / ring.length].map((v) =>
    v.toFixed(4),
  );
  const put = (manual) => call(env, '/api/me/profile', { method: 'PUT', cookie, body: { home: { stops: ['PGP'] }, manual } });

  await put([{ day: 4, arriveByMin: 480, endMin: 530, to: 'COM3', label: 'CS2030' }]);
  const there = await (await call(env, `/api/me/next?lat=${lat}&lon=${lon}`, { cookie })).json();
  assert.equal(there.label, "You're home");
  assert.equal(there.arrived, true);
  const away = await (await call(env, '/api/me/next?lat=1.2966&lon=103.7764', { cookie })).json();
  assert.equal(away.dest.why, 'home', 'elsewhere on campus, still the way home');

  await put([
    { day: 4, arriveByMin: 480, endMin: 530, to: 'COM3', label: 'CS2030' },
    { day: 4, arriveByMin: 840, endMin: 900, to: 'LT27', label: 'MA1521' },
  ]);
  const gap = await (await call(env, `/api/me/next?lat=${lat}&lon=${lon}`, { cookie })).json();
  assert.equal(gap.dest.why, 'class');
  assert.equal(gap.dest.label, 'MA1521');
  assert.ok(gap.leave, 'says when to leave home for it');
});

test('/api/me/next from inside your residence counts your own walk to your stop', async () => {
  const { env, email } = setup();
  const cookie = await signIn(env, email);
  const ring = residencesJson.residences.PGP.areas[0];
  const [lat, lon] = [ring.reduce((s, p) => s + p[0], 0) / ring.length, ring.reduce((s, p) => s + p[1], 0) / ring.length].map((v) =>
    v.toFixed(4),
  );
  const { PGPR, PGP } = residencesJson.residences.PGP.stops;
  const walkTo = async (homeWalkMin) => {
    await call(env, '/api/me/profile', { method: 'PUT', cookie, body: { home: { stops: ['PGPR', 'PGP'] }, homeWalkMin } });
    const { leave } = await (await call(env, `/api/me/next?to=UTOWN&lat=${lat}&lon=${lon}`, { cookie })).json();
    return leave.walkS - (leave.stopCode === 'PGP' ? Math.round((PGP - PGPR) / 1.3) : 0);
  };
  assert.equal(await walkTo(6), 360, "six minutes, as set, not the hall's outline");
  assert.equal(await walkTo(9), 540);
});

test('/api/campus lists PGP and UTown Residence first, marked common, then the rest by name', async () => {
  const { env, email } = setup();
  const cookie = await signIn(env, email);
  const { residences } = await (await call(env, '/api/campus', { cookie })).json();
  const common = residences.filter((r) => r.common);
  assert.deepEqual(
    common.map((r) => r.code),
    ['PGP', 'UTR'],
  );
  assert.deepEqual(residences.slice(0, 2), common, 'the common ones lead');
  const rest = residences.slice(2).map((r) => r.name);
  assert.deepEqual(
    rest,
    [...rest].sort((a, b) => a.localeCompare(b)),
  );
  assert.ok(residences.slice(2).every((r) => r.common === false));
});

test("/api/campus words a landmark's kind in the request's language, each with its own ETag", async () => {
  const { env, email } = setup();
  const cookie = await signIn(env, email);
  const en = await call(env, '/api/campus?lang=en', { cookie });
  const zh = await call(env, '/api/campus?lang=zh', { cookie });
  const deck = (body) => body.destinations.find((d) => d.code === 'THE-DECK');
  assert.equal(deck(await en.json()).detail, 'Food court');
  assert.equal(deck(await zh.json()).detail, '食阁');
  assert.notEqual(en.headers.get('etag'), zh.headers.get('etag'));
});

test('/api/campus gives each residence its walk in minutes, at the normal pace, never under three', async () => {
  const { env, email } = setup();
  const cookie = await signIn(env, email);
  const { residences } = await (await call(env, '/api/campus', { cookie })).json();
  assert.equal(residences.find((r) => r.code === 'PGP').walkMin, 3);
  for (const r of residences) assert.equal(r.walkMin, Math.max(3, Math.round(r.walkM / WALK.speedMs / 60)), r.code);
});

test('the profile comes with its limits, wherever it is sent, and they are the ones enforced', async () => {
  const { env, email } = setup();
  const cookie = await signIn(env, email);
  const want = {
    pinnedStops: 8,
    label: 60,
    places: 12,
    placeLabel: 24,
    homeStops: 3,
    homeWalkMin: { min: 0, max: 30 },
    trips: 100,
    usual: 30,
    once: 10,
  };
  const got = await (await call(env, '/api/me/profile', { cookie })).json();
  assert.deepEqual(got.limits, want);
  const put = await call(env, '/api/me/profile', { method: 'PUT', cookie, body: { ...got, homeWalkMin: want.homeWalkMin.max } });
  assert.equal(put.status, 200);
  assert.deepEqual((await put.json()).limits, want, 'sent back whole, as the apps do, the limits are ignored');
  assert.equal(
    (await call(env, '/api/me/profile', { method: 'PUT', cookie, body: { homeWalkMin: want.homeWalkMin.max + 1 } })).status,
    400,
  );
  const stops = GRAPH.stops.map((x) => x.code);
  assert.equal(
    (await call(env, '/api/me/profile', { method: 'PUT', cookie, body: { pinnedStops: stops.slice(0, want.pinnedStops) } })).status,
    200,
  );
  assert.equal(
    (await call(env, '/api/me/profile', { method: 'PUT', cookie, body: { pinnedStops: stops.slice(0, want.pinnedStops + 1) } })).status,
    400,
  );
  assert.equal(
    (
      await call(env, '/api/me/profile', {
        method: 'PUT',
        cookie,
        body: { places: [{ key: 'x', label: 'x'.repeat(want.placeLabel + 1), to: 'COM3' }] },
      })
    ).status,
    400,
  );
});

test('API keys: made on the account page, shown once, work anywhere, revocable', async () => {
  const { env, db, email } = setup();
  const cookie = await signIn(env, email);
  const made = await (await call(env, '/api/me/keys', { method: 'POST', cookie, body: { name: 'My script' } })).json();
  assert.match(made.key, /^tk_/);
  assert.equal(made.hint, made.key.slice(-4));
  assert.equal(db._db.prepare('SELECT count(*) AS n FROM api_keys WHERE key_hash = ?').get(made.key).n, 0);

  assert.equal((await call(env, '/api/arrivals?stop=COM3', { key: made.key })).status, 200);
  assert.equal((await call(env, '/api/arrivals?stop=COM3', { token: made.key })).status, 200, 'as a bearer token too');
  assert.equal((await call(env, '/api/arrivals?stop=COM3', { key: 'tk_nonsense' })).status, 401);
  assert.equal((await call(env, '/api/me', { key: made.key })).status, 401);

  const list = await (await call(env, '/api/me/keys', { cookie })).json();
  assert.deepEqual(
    list.keys.map((k) => k.name),
    ['My script'],
  );
  assert.equal('key' in list.keys[0], false, 'never shown again');
  assert.ok(list.keys[0].lastUsed, 'last use is recorded');
  const exported = await (await call(env, '/api/me/export', { cookie })).json();
  assert.equal(exported.apiKeys[0].name, 'My script');

  assert.equal((await call(env, `/api/me/keys/${made.id}`, { method: 'DELETE', cookie })).status, 200);
  assert.equal((await call(env, '/api/arrivals?stop=COM3', { key: made.key })).status, 401, 'revoked');
});

test('the answers open to no one without a key or a token, whatever the env holds', async () => {
  const { env } = setup();
  env[Symbol.for('terminus.testOpen')] = true;
  const req = () => new Request(`${BASE}/api/stops/pairs`);
  assert.equal(await callerFor(env, req(), Date.now()), null);
  assert.equal((await call(env, '/api/stops/pairs')).status, 401);
  assert.equal((await call({ ...env, DB: undefined }, '/api/stops/pairs')).status, 401);
});

test('a session token that happens to start tk_ is still a session, not a missing key', async () => {
  const { env, db } = setup();
  const { token } = await (await call(env, '/api/auth/anon', { method: 'POST', body: { name: 'Pixel' } })).json();
  const unlucky = `tk_${token.slice(3)}`;
  db._db.prepare('UPDATE sessions SET token_hash = ? WHERE token_hash = ?').run(await hashToken(unlucky), await hashToken(token));
  assert.equal((await call(env, '/api/arrivals?stop=COM3', { token: unlucky })).status, 200, 'random base64url: 1 in 262,144 starts tk_');
  assert.equal((await call(env, '/api/arrivals?stop=COM3', { token: 'tk_nonsense' })).status, 401);
});

test('/api/buses remembers who was let in for a while; /me and the other answers never do', async () => {
  const { env, db } = setup();
  const { token } = await (await call(env, '/api/auth/anon', { method: 'POST', body: { name: 'Pixel' } })).json();
  const prepare = env.DB.prepare.bind(env.DB);
  let lookups = 0;
  env.DB = {
    ...env.DB,
    prepare: (sql) => (sql.includes('FROM sessions s JOIN users') && lookups++, prepare(sql)),
    batch: env.DB.batch.bind(env.DB),
  };
  const at = (ms, path) => {
    installGlobals(makeFetch(), ms);
    return call(env, path, { token });
  };
  assert.equal((await at(FROZEN_NOW, '/api/buses?svc=D2')).status, 200);
  assert.equal((await at(FROZEN_NOW + 5_000, '/api/buses?svc=D2')).status, 200);
  assert.equal((await at(FROZEN_NOW + 10_000, '/api/buses?svc=A1')).status, 200);
  assert.equal(lookups, 1, 'one look-up for three polls');
  db._db.prepare('DELETE FROM sessions').run();
  assert.equal(
    (await at(FROZEN_NOW + 15_000, '/api/buses?svc=D2')).status,
    200,
    'signed out, the map sees buses for the rest of the half-minute',
  );
  assert.equal((await at(FROZEN_NOW + 15_000, '/api/arrivals?stop=COM3')).status, 401);
  assert.equal((await at(FROZEN_NOW + 15_000, '/api/me')).status, 401);
  assert.equal((await at(FROZEN_NOW + 30_000, '/api/buses?svc=D2')).status, 401, 'then asked again, and refused');
  assert.equal((await at(FROZEN_NOW + 31_000, '/api/buses?svc=D2')).status, 401);
});

test('API keys: a name is required, five at most, and a phone cannot make them', async () => {
  const { env, email } = setup();
  const cookie = await signIn(env, email);
  assert.equal((await call(env, '/api/me/keys', { method: 'POST', cookie, body: {} })).status, 400);
  for (let i = 0; i < 5; i++)
    assert.equal((await call(env, '/api/me/keys', { method: 'POST', cookie, body: { name: `k${i}` } })).status, 201);
  assert.equal((await call(env, '/api/me/keys', { method: 'POST', cookie, body: { name: 'one too many' } })).status, 409);
  const { code } = await (await call(env, '/api/me/pair-code', { method: 'POST', cookie })).json();
  const { token } = await (await call(env, '/api/pair', { method: 'POST', body: { code, name: 'Phone' } })).json();
  assert.equal((await call(env, '/api/me/keys', { method: 'POST', token, body: { name: 'from phone' } })).status, 403);
});

test('/api/me without any token is a plain 401 and does not count as a guess', async () => {
  const { env } = setup();
  let calls = 0;
  env.RL_AUTH = {
    limit: async () => {
      calls++;
      return { success: false };
    },
  };
  assert.equal((await call(env, '/api/me')).status, 401);
  assert.equal(calls, 0);
  assert.equal((await call(env, '/api/me', { token: 'nonsense' })).status, 429, 'a presented bad token still counts');
});

test('feedback: a wrong answer is kept with the account, its note emailed without who or what, exported and deleted with it', async () => {
  const { env, email, db } = setup();
  env.ALERT_EMAIL = 'ops@example.test';
  const cookie = await signIn(env, email);
  const { code } = await (await call(env, '/api/me/pair-code', { method: 'POST', cookie })).json();
  const { token } = await (await call(env, '/api/pair', { method: 'POST', body: { code } })).json();
  assert.equal((await call(env, '/api/me/feedback', { method: 'POST', body: { platform: 'mac' } })).status, 401);

  const answer = { label: 'D2 · 4 min', stop: { code: 'PGP', name: "Prince George's Park" }, quality: 'live' };
  const res = await call(env, '/api/me/feedback', {
    method: 'POST',
    token,
    body: { note: 'It never came', platform: 'mac', appVersion: '1.3.9', context: answer },
  });
  assert.equal(res.status, 201, 'from a paired device too');
  const sent = email.sent.at(-1);
  assert.equal(sent.to, 'ops@example.test');
  assert.equal(sent.subject, 'terminus wrong answer: It never came');
  assert.match(sent.text, /It never came/);
  assert.doesNotMatch(`${sent.subject}\n${sent.text}`, new RegExp(`${INVITED}|PGP|Prince George|D2`));

  const row = db._db.prepare('SELECT kind, note, platform, app_version, context FROM feedback').get();
  assert.deepEqual(
    { ...row },
    { kind: 'wrong', note: 'It never came', platform: 'mac', app_version: '1.3.9', context: JSON.stringify(answer) },
  );
  const exported = await (await call(env, '/api/me/export', { cookie })).json();
  assert.deepEqual(
    exported.feedback.map((f) => [f.note, f.answer.label]),
    [['It never came', 'D2 · 4 min']],
  );

  await call(env, '/api/me', { method: 'DELETE', cookie });
  assert.equal(db._db.prepare('SELECT count(*) AS n FROM feedback').get().n, 0);
});

test('feedback: a reason picked from the sheet is enough on its own, said in words in the email and on the dashboard', async () => {
  const { env, email, db } = setup();
  env.ALERT_EMAIL = 'ops@example.test';
  env.HEALTH_TOKEN = 'operator-secret';
  const cookie = await signIn(env, email);
  const post = (body) => call(env, '/api/me/feedback', { method: 'POST', cookie, body });
  assert.equal((await post({ reason: 'never-came', platform: 'web', context: { label: 'D2 · 4 min' } })).status, 201);
  const sent = email.sent.at(-1);
  assert.equal(sent.subject, 'terminus wrong answer: The bus never came');
  assert.match(sent.text, /What was wrong: The bus never came/);
  assert.doesNotMatch(sent.text, /They said/, 'no note, so nothing they said');
  assert.equal((await post({ reason: 'times-off', note: 'Seven minutes late', platform: 'web' })).status, 201, 'a reason and a note');
  assert.match(email.sent.at(-1).text, /What was wrong: The times were off\n+They said: Seven minutes late/);
  assert.deepEqual(
    db._db
      .prepare('SELECT reason, note FROM feedback ORDER BY created, rowid')
      .all()
      .map((r) => [r.reason, r.note]),
    [
      ['never-came', ''],
      ['times-off', 'Seven minutes late'],
    ],
  );
  assert.equal((await post({ reason: 'bored', platform: 'web' })).status, 400, 'only the listed reasons');
  assert.equal((await post({ reason: 7, note: 'x', platform: 'web' })).status, 400);
  assert.equal((await post({ kind: 'other', reason: 'never-came', note: 'x', platform: 'web' })).status, 400, 'feedback has no reason');
  const exported = await (await call(env, '/api/me/export', { cookie })).json();
  assert.deepEqual(
    exported.feedback.map((f) => f.reason),
    ['never-came', 'times-off'],
  );
  const stats = await (
    await worker.fetch(new Request(BASE + '/api/admin/stats', { headers: { 'x-health-token': 'operator-secret' } }), env, makeCtx())
  ).json();
  assert.deepEqual(stats.feedback.latest.map((f) => f.reason).sort(), ['The bus never came', 'The times were off']);

  const del = (body, headers = { 'x-health-token': 'operator-secret' }) =>
    worker.fetch(
      new Request(BASE + '/api/admin/reports/delete', {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
      env,
      makeCtx(),
    );
  const gone = stats.feedback.latest.find((f) => f.reason === 'The bus never came').id;
  assert.equal((await del({ id: gone }, {})).status, 404, 'operator only');
  assert.equal((await del({ id: 'not one' })).status, 400);
  assert.equal(db._db.prepare('SELECT count(*) AS n FROM feedback').get().n, 2);
  assert.equal((await del({ id: gone })).status, 204);
  assert.equal((await del({ id: gone })).status, 204, 'already gone');
  assert.deepEqual(
    db._db
      .prepare('SELECT reason FROM feedback')
      .all()
      .map((r) => r.reason),
    ['times-off'],
  );
});

test('feedback: the iPhone app sends both kinds as platform ios; an unknown platform is refused', async () => {
  const { env, email, db } = setup();
  env.ALERT_EMAIL = 'ops@example.test';
  const cookie = await signIn(env, email);
  const post = (body) => call(env, '/api/me/feedback', { method: 'POST', cookie, body });
  assert.equal(
    (await post({ reason: 'never-came', platform: 'ios', appVersion: '3.0.0', context: { label: 'D2 · 4 min' } })).status,
    201,
    'Is this wrong?',
  );
  assert.equal(
    (await post({ kind: 'other', note: 'Love the Live Activity', platform: 'ios', appVersion: '3.0.0' })).status,
    201,
    'Send feedback',
  );
  assert.match(email.sent.at(-1).text, / on ios 3\.0\.0, /);
  assert.deepEqual(
    db._db
      .prepare('SELECT DISTINCT platform FROM feedback')
      .all()
      .map((r) => r.platform),
    ['ios'],
  );
  const bad = await post({ note: 'x', platform: 'windows' });
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).error, "platform is 'android', 'mac', 'ios' or 'web'");
});

test('feedback: a stop suggestion names a building and its stop, and the email carries the entry for venue-stops.json', async () => {
  const { env, email, db } = setup();
  env.ALERT_EMAIL = 'ops@example.test';
  env.HEALTH_TOKEN = 'operator-secret';
  const cookie = await signIn(env, email);
  const post = (body) => call(env, '/api/me/feedback', { method: 'POST', cookie, body });
  assert.equal(
    (await post({ kind: 'stop', venue: 'com1-0208', stop: 'CLB', note: 'The bridge goes straight there', platform: 'web' })).status,
    201,
  );
  const sent = email.sent.at(-1);
  assert.equal(sent.subject, 'terminus stop suggestion: COM1 from CLB');
  assert.match(sent.text, /Building: COM1\nThe stop they use: .+ \(CLB\)\nIts stops now: COM3, CLB/);
  assert.ok(sent.text.includes('"COM1": {"stops":["CLB"],"why":"The bridge goes straight there"}'), sent.text);
  for (const part of [sent.text, sent.html]) {
    assert.match(part, /Who sent it/);
    assert.doesNotMatch(part, /the answer they saw/, 'a suggestion comes with no answer');
  }
  assert.equal((await post({ kind: 'stop', venue: 'LT21', stop: 'UHALL', platform: 'android' })).status, 201, 'no note needed');
  assert.deepEqual(
    db._db
      .prepare('SELECT kind, reason, note, context FROM feedback ORDER BY created, rowid')
      .all()
      .map((r) => [r.kind, r.reason, r.note, JSON.parse(r.context).venue]),
    [
      ['other', 'better-stop', 'The bridge goes straight there', 'COM1'],
      ['other', 'better-stop', '', 'LT21'],
    ],
  );
  const refused = async (body, why) => {
    const res = await post({ kind: 'stop', platform: 'web', ...body });
    assert.equal(res.status, 400, why);
    return (await res.json()).error;
  };
  assert.match(await refused({ venue: 'NOWHERE', stop: 'CLB' }, 'a building the table knows'), /like LT21/);
  assert.equal(await refused({ venue: 'LT21', stop: 'NOPE' }, 'a stop on the map'), 'choose a stop');
  assert.match(await refused({ venue: 'LT21', stop: 'S17' }, 'its stop already'), /already/);
  assert.match(await refused({ venue: 'LT21', stop: 'LT27' }, 'the stop across the road from it'), /already/);
  const stats = await (
    await worker.fetch(new Request(BASE + '/api/admin/stats', { headers: { 'x-health-token': 'operator-secret' } }), env, makeCtx())
  ).json();
  assert.deepEqual(stats.feedback.latest.map((f) => [f.reason, f.answer]).sort(), [
    ['A better stop for a building', `COM1: use ${GRAPH.stops.find((x) => x.code === 'CLB').name}`],
    ['A better stop for a building', `LT21: use ${GRAPH.stops.find((x) => x.code === 'UHALL').name}`],
  ]);
});

test('feedback: an account without an email is asked to sign in, and nothing is kept or emailed', async () => {
  const { env, email, db } = setup();
  env.ALERT_EMAIL = 'ops@example.test';
  const { token } = await (await call(env, '/api/auth/anon', { method: 'POST', body: {} })).json();
  const res = await call(env, '/api/me/feedback', {
    method: 'POST',
    token,
    body: { kind: 'other', note: 'Add Kent Vale', platform: 'android' },
  });
  assert.equal(res.status, 403);
  assert.equal((await res.json()).error, 'sign in to send feedback');
  const wrong = await call(env, '/api/me/feedback', {
    method: 'POST',
    token,
    body: { note: 'It never came', platform: 'android', context: { label: 'D2 · 4 min' } },
  });
  assert.equal(wrong.status, 403, 'a wrong answer too');
  assert.equal(db._db.prepare('SELECT count(*) AS n FROM feedback').get().n, 0);
  assert.equal(email.sent.filter((m) => m.to === 'ops@example.test').length, 0);
});

for (const [way, spend] of [
  ['code', (email, address) => ['/api/auth/code', { body: { email: address, code: email.lastCode() } }]],
  ['link', (email) => ['/auth/verify', { form: { t: email.lastToken() } }]],
])
  test(`signing in by ${way} moves the browser’s notifications to its new session, or ends them when the account is another`, async () => {
    const { env, email, db } = setup();
    const signInAs = async (address, cookie) => {
      db.exec('DELETE FROM inbox_mail');
      await call(env, '/api/auth/login', { method: 'POST', body: { email: address } });
      const [path, sent] = spend(email, address);
      return (await call(env, path, { method: 'POST', cookie, ...sent })).headers.get('set-cookie').split(';')[0];
    };
    const first = await signInAs('first@u.nus.edu');
    const otherBrowser = await signInAs('first@u.nus.edu');
    const elsewhere = await signInAs('elsewhere@u.nus.edu');
    db.exec(`UPDATE sessions SET push_token = 'webpush:' || token_hash, push_lang = 'en', push_alerts = 1, push_h12 = 1,
      live_token = 'live:' || token_hash, start_token = 'start:' || token_hash`);
    const live = async (cookie) => (await call(env, '/api/me', { cookie })).status === 200;
    const pushOf = async (cookie) =>
      Object.values(
        db._db
          .prepare('SELECT push_token, push_lang, push_alerts, push_h12, live_token, start_token FROM sessions WHERE token_hash = ?')
          .get(await hashToken(cookie.split('=')[1])),
      );
    const NONE = Array(6).fill(null);
    const [mine, others, theirs] = [await pushOf(first), await pushOf(otherBrowser), await pushOf(elsewhere)];
    const untouched = async () => assert.deepEqual([await pushOf(otherBrowser), await pushOf(elsewhere)], [others, theirs]);

    assert.equal((await call(env, '/auth/verify', { method: 'POST', cookie: first, form: { t: 'spent' } })).status, 400);
    assert.deepEqual([await live(first), await pushOf(first)], [true, mine], 'a link that does not work ends nothing');

    const again = await signInAs('first@u.nus.edu', first);
    assert.deepEqual([await pushOf(first), await pushOf(again)], [NONE, mine], 'the same account keeps its reminders');
    await untouched();

    const second = await signInAs('second@u.nus.edu', again);
    assert.deepEqual([await pushOf(first), await pushOf(again), await pushOf(second)], [NONE, NONE, NONE]);
    await untouched();
    for (const cookie of [first, again, second, otherBrowser, elsewhere]) assert.equal(await live(cookie), true);
  });

test('feedback: validated, and capped at ten a day per account', async () => {
  const { env, email } = setup();
  const cookie = await signIn(env, email);
  const post = (body) => call(env, '/api/me/feedback', { method: 'POST', cookie, body });
  assert.equal((await post({ platform: 'web' })).status, 400, 'a wrong answer needs a note');
  assert.equal((await post({ platform: 'web', context: { label: 'D2 · 4 min' } })).status, 400, 'the answer alone is not enough');
  assert.equal((await post({ note: '   ', platform: 'web', context: { label: 'D2 · 4 min' } })).status, 400, 'nor is a blank note');
  assert.equal((await post({ kind: 'other', platform: 'web' })).status, 400, "'other' needs a note");
  assert.equal((await post({ note: 'x', platform: 'watch' })).status, 400, 'only the apps and the website');
  assert.equal((await post({ note: 'x'.repeat(1001), platform: 'web' })).status, 400);
  assert.equal((await post({ note: 'x', platform: 'web', context: 'D2' })).status, 400, 'context is an object');
  assert.equal((await post({ note: 'x', platform: 'web', context: { pad: 'x'.repeat(17_000) } })).status, 400);
  for (let i = 0; i < 10; i++) assert.equal((await post({ note: `report ${i}`, platform: 'web' })).status, 201);
  const capped = await post({ note: 'one more', platform: 'web' });
  assert.equal(capped.status, 409, 'a 429 would make every client hold back its other requests');
  assert.equal(capped.headers.get('retry-after'), null);
  assert.match((await capped.json()).error, /try again tomorrow/);
});

test('/api/admin/stats: operator only; counts accounts, devices by platform and reports', async () => {
  const { env, email } = setup();
  env.HEALTH_TOKEN = 'operator-secret';
  const cookie = await signIn(env, email);
  await call(env, '/api/me/profile', { method: 'PUT', cookie, body: { home: { stops: ['PGP'] } } });
  const { code } = await (await call(env, '/api/me/pair-code', { method: 'POST', cookie })).json();
  const pairRes = await worker.fetch(
    new Request(BASE + '/api/pair', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'user-agent': 'Terminus/25 CFNetwork/3860 Darwin/25.0.0' },
      body: JSON.stringify({ code, name: 'MacBook' }),
    }),
    env,
    makeCtx(),
  );
  const { token } = await pairRes.json();
  await call(env, '/api/me/feedback', {
    method: 'POST',
    token,
    body: { note: 'wrong stop', platform: 'mac', context: { label: 'A1 · 2 min' } },
  });

  assert.equal((await call(env, '/api/admin/stats')).status, 404, 'no token: looks like nothing is there');
  const wrong = await worker.fetch(new Request(BASE + '/api/admin/stats', { headers: { 'x-health-token': 'nope' } }), env, makeCtx());
  assert.equal(wrong.status, 404);
  const res = await worker.fetch(
    new Request(BASE + '/api/admin/stats', { headers: { 'x-health-token': 'operator-secret' } }),
    env,
    makeCtx(),
  );
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const s = await res.json();
  const { n } = env.DB._db.prepare('SELECT page_count AS n FROM pragma_page_count').get();
  assert.deepEqual(s.database, { bytes: n * 4096, alertBytes: 2_000_000_000, maxBytes: 10_000_000_000 });
  assert.equal(s.accounts.total, 1);
  assert.equal(s.accounts.new7d, 1);
  assert.equal(s.accounts.withHome, 1);
  assert.equal(s.accounts.active1d, 1);
  assert.deepEqual(s.devices, [{ platform: 'mac', total: 1, active7: 1 }]);
  assert.equal(s.feedback.last7d, 1);
  assert.equal(s.feedback.latest[0].email, INVITED);
  assert.equal(s.feedback.latest[0].answer, 'A1 · 2 min');
  assert.equal(s.analytics, null, 'no Analytics Engine token: skipped');
});

test('a device paired before platforms were recorded gets one on its next request', async () => {
  const { env, email, db } = setup();
  const cookie = await signIn(env, email);
  const { code } = await (await call(env, '/api/me/pair-code', { method: 'POST', cookie })).json();
  const { token } = await (await call(env, '/api/pair', { method: 'POST', body: { code, name: 'Pixel' } })).json();
  assert.equal(db._db.prepare("SELECT platform FROM sessions WHERE kind = 'device'").get().platform, null);
  db._db.prepare("UPDATE sessions SET last_seen = ? WHERE kind = 'device'").run(Date.now() - 86_400_000);
  await worker.fetch(
    new Request(BASE + '/api/me/profile', {
      headers: { authorization: `Bearer ${token}`, 'user-agent': 'Dalvik/2.1.0 (Linux; U; Android 16; Pixel 8)' },
    }),
    env,
    makeCtx(),
  );
  assert.equal(db._db.prepare("SELECT platform FROM sessions WHERE kind = 'device'").get().platform, 'android');
});

test('a browser can use terminus without an email, and an email added later keeps its setup', async () => {
  const { env, email } = setup();
  const anon = await call(env, '/api/auth/anon/web', { method: 'POST', body: {} });
  assert.equal(anon.status, 201);
  const cookie = anon.headers.get('set-cookie').split(';')[0];
  const me = await (await call(env, '/api/me', { cookie })).json();
  assert.equal(me.anonymous, true);
  assert.equal(me.email, null);
  const put = await call(env, '/api/me/profile', {
    method: 'PUT',
    cookie,
    body: { home: { stops: ['PGP'] }, places: [], trips: [], manual: [] },
  });
  assert.equal(put.status, 200);

  await call(env, '/api/auth/login', { method: 'POST', body: { email: INVITED } });
  const res = await call(env, '/auth/verify', { method: 'POST', form: { t: email.lastToken() }, cookie });
  assert.equal(res.status, 303);
  const signedIn = res.headers.get('set-cookie').split(';')[0];
  const after = await (await call(env, '/api/me', { cookie: signedIn })).json();
  assert.equal(after.email, INVITED);
  assert.deepEqual((await (await call(env, '/api/me/profile', { cookie: signedIn })).json()).home, { stops: ['PGP'], residence: 'KEVII' });
  assert.equal((await call(env, '/api/me', { cookie })).status, 401);
});

test('an email that has an account already wins over a browser without one', async () => {
  const { env, email } = setup();
  const owner = await signIn(env, email);
  await call(env, '/api/me/profile', {
    method: 'PUT',
    cookie: owner,
    body: { home: { stops: ['KR-MRT'] }, places: [], trips: [], manual: [] },
  });
  const cookie = (await call(env, '/api/auth/anon/web', { method: 'POST', body: {} })).headers.get('set-cookie').split(';')[0];
  await call(env, '/api/me/profile', { method: 'PUT', cookie, body: { home: { stops: ['PGP'] }, places: [], trips: [], manual: [] } });
  env.DB._db.exec('DELETE FROM inbox_mail');
  await call(env, '/api/auth/login', { method: 'POST', body: { email: INVITED } });
  const res = await call(env, '/auth/verify', { method: 'POST', form: { t: email.lastToken() }, cookie });
  const signedIn = res.headers.get('set-cookie').split(';')[0];
  assert.deepEqual((await (await call(env, '/api/me/profile', { cookie: signedIn })).json()).home, { stops: ['KR-MRT'], residence: null });
  assert.equal((await call(env, '/api/me', { cookie })).status, 401, 'the browser account is gone');
});

test('limits hold when requests arrive all at once: API keys and feedback', async () => {
  const { env, db, email } = setup();
  const cookie = await signIn(env, email);
  await Promise.all(Array.from({ length: 12 }, (_, i) => call(env, '/api/me/keys', { method: 'POST', cookie, body: { name: `k${i}` } })));
  assert.equal(db._db.prepare('SELECT count(*) AS n FROM api_keys').get().n, 5);
  await Promise.all(
    Array.from({ length: 25 }, () => call(env, '/api/me/feedback', { method: 'POST', cookie, body: { note: 'x', platform: 'web' } })),
  );
  assert.equal(db._db.prepare('SELECT count(*) AS n FROM feedback').get().n, 10);
});

test('feedback emails to the operator stop at fifty a day; the reports are still kept', async () => {
  const { mailFeedback, OPERATOR_MAILS_PER_DAY } = await import('../src/ops/feedback.ts');
  const { env, email } = setup();
  env.ALERT_EMAIL = 'ops@example.test';
  const f = { kind: 'other', note: 'x', platform: 'web', appVersion: null, context: null };
  const day = Date.UTC(2026, 9, 1, 2, 0, 0);
  for (let i = 0; i < OPERATOR_MAILS_PER_DAY + 5; i++) await mailFeedback(env, `f${i}`, f, day);
  assert.equal(email.sent.length, OPERATOR_MAILS_PER_DAY);
  await mailFeedback(env, 'next', f, day + 86_400_000);
  assert.equal(email.sent.length, OPERATOR_MAILS_PER_DAY + 1, 'a new day');
});

test('the pairing QR code opens the pair page in a browser, not an API error', async () => {
  const { env } = setup();
  env.ASSETS = {
    fetch: async (req) => new Response(`page for ${new URL(req.url).pathname}`, { headers: { 'content-type': 'text/html' } }),
  };
  const res = await call(env, '/pair?code=ABC234');
  assert.equal(res.status, 200);
  assert.equal(await res.text(), 'page for /pair');
  assert.equal((await call(env, '/api/pair', { method: 'POST', body: { code: 'nope' } })).status, 400);
});

test("a page that isn't there is the not-found page for a browser, still a 404", async () => {
  const { env } = setup();
  const pages = { '/not-found/': 'no bus stops here' };
  env.ASSETS = {
    fetch: async (req) => {
      const page = pages[new URL(req.url).pathname];
      return page ? new Response(page, { headers: { 'content-type': 'text/html' } }) : new Response('not found', { status: 404 });
    },
  };
  const browser = await call(env, '/no-such-page', { accept: 'text/html,application/xhtml+xml' });
  assert.equal(browser.status, 404);
  assert.match(browser.headers.get('content-type'), /text\/html/);
  assert.equal(await browser.text(), 'no bus stops here');
  const script = await call(env, '/no-such-page.js', { accept: '*/*' });
  assert.equal(script.status, 404);
  assert.equal(await script.text(), 'not found');
});

test('profile: a save sent with If-Match is refused when another device saved first; one without is not', async () => {
  const { env, email } = setup();
  const cookie = await signIn(env, email);
  const fresh = await call(env, '/api/me/profile', { cookie });
  assert.equal(fresh.headers.get('etag'), '"0"', 'never saved');
  const first = await call(env, '/api/me/profile', { method: 'PUT', cookie, ifMatch: '"0"', body: { home: { stops: ['PGP'] } } });
  assert.equal(first.status, 200);
  const v1 = first.headers.get('etag');
  assert.match(v1, /^"[1-9]\d*"$/);
  assert.equal((await call(env, '/api/me/profile', { cookie })).headers.get('etag'), v1);

  const other = await call(env, '/api/me/profile', { method: 'PUT', cookie, ifMatch: `W/${v1}`, body: { home: { stops: ['UTOWN'] } } });
  assert.equal(other.status, 200);
  assert.notEqual(other.headers.get('etag'), v1, 'a new version, even within the same millisecond');
  const stale = await call(env, '/api/me/profile', { method: 'PUT', cookie, ifMatch: v1, body: { home: { stops: ['KR-MRT'] } } });
  assert.equal(stale.status, 412);
  assert.equal((await stale.json()).error, 'your settings were changed on another device; try again');
  assert.deepEqual((await (await call(env, '/api/me/profile', { cookie })).json()).home.stops, ['UTOWN']);
  assert.equal(
    (await call(env, '/api/me/profile', { method: 'PUT', cookie, ifMatch: '"0"', body: {} })).status,
    412,
    'one is saved already',
  );

  assert.equal((await call(env, '/api/me/profile', { method: 'PUT', cookie, body: { home: { stops: ['KR-MRT'] } } })).status, 200);
  assert.deepEqual(
    (await (await call(env, '/api/me/profile', { cookie })).json()).home.stops,
    ['KR-MRT'],
    'without If-Match, the last save wins',
  );
});

test('a one-off trip added while another device saves is not lost, nor is the other save', async () => {
  const { env, email, db } = setup();
  const cookie = await signIn(env, email);
  const tomorrow = new Date(Date.now() + 8 * 3_600_000 + 86_400_000).toISOString().slice(0, 10);
  const add = (to, atMin) => call(env, '/api/me/once', { method: 'POST', cookie, body: { to, atMin, date: tomorrow } });
  assert.equal((await add('COM3', 600)).status, 200);
  const prepare = db.prepare;
  let armed = true;
  db.prepare = (sql) => {
    const st = prepare(sql);
    if (!sql.startsWith('SELECT json')) return st;
    return {
      ...st,
      bind: (...p) => {
        const b = st.bind(...p);
        return {
          ...b,
          async all() {
            const rows = await b.all();
            if (armed) {
              armed = false;
              db._db
                .prepare("UPDATE profiles SET json = json_insert(json, '$.once[#]', json(?)), updated = updated + 1")
                .run(JSON.stringify({ date: tomorrow, arriveByMin: 1000, to: 'KR-MRT', label: 'KR MRT' }));
            }
            return rows;
          },
        };
      },
    };
  };
  assert.equal((await add('UTOWN', 900)).status, 200);
  db.prepare = prepare;
  const saved = (await (await call(env, '/api/me/profile', { cookie })).json()).once.map((o) => o.to).sort();
  assert.deepEqual(saved, ['COM3', 'KR-MRT', 'UTOWN']);
});

test('D1 down: the answers and /me say 503 with Retry-After; one dropped query is tried again', async () => {
  const { env, email } = setup();
  const cookie = await signIn(env, email);
  const log = console.error;
  console.error = () => {};
  const prepare = env.DB.prepare;
  try {
    let fails = 1;
    env.DB.prepare = (sql) => {
      if (fails > 0) {
        fails--;
        throw new Error('D1_ERROR: Network connection lost.');
      }
      return prepare(sql);
    };
    assert.equal((await call(env, '/api/campus', { cookie })).status, 200, 'a single dropped query is retried');

    env.DB.prepare = () => {
      throw new Error('D1_ERROR: Network connection lost.');
    };
    for (const path of ['/api/campus', '/api/me']) {
      const r = await call(env, path, { cookie });
      assert.equal(r.status, 503, path);
      assert.equal(r.headers.get('retry-after'), '30');
      assert.deepEqual(await r.json(), { error: "terminus can't reach your account right now; try again in a minute" });
    }

    env.DB.prepare = () => {
      throw new Error('D1 DB is overloaded. Too many requests queued.');
    };
    for (const path of ['/api/campus', '/api/me']) assert.equal((await call(env, path, { cookie })).status, 503, path);

    let tries = 0;
    env.DB.prepare = () => {
      tries++;
      throw new Error('D1_ERROR: no such column: last_used: SQLITE_ERROR');
    };
    const broken = await call(env, '/api/campus', { cookie });
    assert.equal(broken.status, 500);
    assert.equal(broken.headers.get('retry-after'), null);
    assert.equal(tries, 1);
  } finally {
    env.DB.prepare = prepare;
    console.error = log;
  }
});

test('a last_seen update that fails is logged, and the request still answers', async () => {
  const { env, email, db } = setup();
  const cookie = await signIn(env, email);
  db._db.prepare('UPDATE sessions SET last_seen = ?').run(Date.now() - 86_400_000);
  const errors = [];
  const log = console.error;
  console.error = (...a) => errors.push(a.join(' '));
  const batch = db.batch;
  db.batch = async () => {
    throw new Error('D1_ERROR: Network connection lost.');
  };
  try {
    assert.equal((await call(env, '/api/me', { cookie })).status, 200);
  } finally {
    db.batch = batch;
    console.error = log;
  }
  assert.ok(
    errors.some((e) => e.startsWith('last_seen not updated')),
    errors.join('\n'),
  );
});

test('a code whose sign-in fails part way can be typed again', async () => {
  const { env, email, db } = setup();
  await call(env, '/api/auth/login', { method: 'POST', body: { email: INVITED } });
  const code = email.lastCode();
  const batch = db.batch;
  db.batch = async () => {
    throw new Error('D1_ERROR: Network connection lost.');
  };
  const log = console.error;
  console.error = () => {};
  try {
    assert.ok((await call(env, '/api/auth/code', { method: 'POST', body: { email: INVITED, code } })).status >= 500);
  } finally {
    db.batch = batch;
    console.error = log;
  }
  assert.equal((await call(env, '/api/auth/code', { method: 'POST', body: { email: INVITED, code } })).status, 200);
});

test('only an unreachable D1 counts as an outage; a fault in the query stays a 500', () => {
  for (const msg of [
    'D1_ERROR: Network connection lost.',
    'D1 DB is overloaded. Requests queued for too long.',
    'D1 DB is overloaded. Too many requests queued.',
    'D1_ERROR: internal error',
  ]) {
    assert.equal(d1Unavailable(new Error(msg)), true, msg);
  }
  for (const msg of [
    "D1_TYPE_ERROR: Type 'undefined' not supported for value 'undefined'",
    'D1_ERROR: too many SQL variables: SQLITE_ERROR',
    'D1_ERROR: string or blob too big: SQLITE_TOOBIG',
    'D1_ERROR: UNIQUE constraint failed: users.email',
    'D1_ERROR: no such column: reply_to',
    'fetch to NUS timed out',
  ]) {
    assert.equal(d1Unavailable(new Error(msg)), false, msg);
  }
});

test('an email send that hangs fails after MAIL_TIMEOUT_MS, as a failed send does', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const env = { EMAIL: { send: () => new Promise(() => {}) } };
  const sending = sendMail(env, { from: 'a@example.test', to: 'b@example.test', subject: 's', text: 't' });
  t.mock.timers.tick(MAIL_TIMEOUT_MS - 1);
  let settled = false;
  sending.catch(() => {}).finally(() => (settled = true));
  await Promise.resolve();
  assert.equal(settled, false);
  t.mock.timers.tick(1);
  await assert.rejects(sending, /timed out/);
  await sendMail(
    { EMAIL: { send: async () => ({ messageId: 'x' }) } },
    { from: 'a@example.test', to: 'b@example.test', subject: 's', text: 't' },
  );
});

test('a one-off trip on a date that does not exist is a 400, not a server error', async () => {
  const { env, email } = setup();
  const cookie = await signIn(env, email);
  for (const date of ['2026-13-01', '2026-02-30', '2026-10-45']) {
    const res = await call(env, '/api/me/once', { method: 'POST', cookie, body: { to: 'COM3', atMin: 600, date } });
    assert.equal(res.status, 400, date);
  }
});

test('no client is sent half a character, from a profile saved with one or from a cut', async () => {
  const { env, email, db } = setup();
  const cookie = await signIn(env, email);
  const tram = '\u{1f68b}';
  const halves = /\\ud[89a-f]/i;
  const day = new Date(Date.now() + 8 * 3_600_000).getUTCDay();
  const manual = [
    { day, arriveByMin: 1439, to: 'COM3', label: `${'L'.repeat(18)}${tram}${'L'.repeat(18)}${tram}ab`, venue: 'x'.repeat(39) + tram },
  ];
  const put = await call(env, '/api/me/profile', { method: 'PUT', cookie, body: { home: { stops: ['PGP'] }, manual } });
  assert.equal(put.status, 200);
  assert.equal((await put.clone().json()).manual[0].venue, 'x'.repeat(39));
  assert.doesNotMatch(await put.text(), halves);

  const tomorrow = new Date(Date.now() + 8 * 3_600_000 + 86_400_000).toISOString().slice(0, 10);
  const label = `${'g'.repeat(59)}${tram}`;
  const once = await call(env, '/api/me/once', { method: 'POST', cookie, body: { to: 'COM3', atMin: 600, date: tomorrow, label } });
  assert.equal(once.status, 200);

  const read = async (path) => {
    const res = await call(env, path, { cookie });
    assert.equal(res.status, 200, path);
    const text = await res.text();
    assert.doesNotMatch(text, halves, path);
    return JSON.parse(text);
  };
  for (const path of ['/api/me/profile', '/api/me/next', '/api/me/day']) await read(path);
  assert.equal((await read('/api/me/profile')).once[0].label, 'g'.repeat(59));

  const row = JSON.parse(db._db.prepare('SELECT json FROM profiles').get().json);
  row.manual[0].venue += tram[0];
  row.manual[0].label = `Lab ${tram[0]}`;
  db._db.prepare('UPDATE profiles SET json = ?').run(JSON.stringify(row));
  assert.match(db._db.prepare('SELECT json FROM profiles').get().json, halves);
  for (const path of ['/api/me/next', '/api/me/day', '/api/me'])
    await call(env, path, { cookie }).then(async (r) => assert.doesNotMatch(await r.text(), halves, path));
  const p = await read('/api/me/profile');
  assert.deepEqual([p.manual[0].label, p.manual[0].venue], ['Lab', 'x'.repeat(39)]);
});

test('deleting an account, or signing out everywhere, reads no whole table', async () => {
  const { env, db } = setup();
  const asked = new Set(['SELECT 1 FROM pair_codes WHERE user_id = ?']);
  const prepare = env.DB.prepare;
  const user = async (path) => {
    const { token } = await (await call(env, '/api/auth/anon', { method: 'POST', body: { name: 'Phone' } })).json();
    db.exec("UPDATE sessions SET kind = 'web', expires = 9999999999999");
    env.DB.prepare = (sql) => (asked.add(sql), prepare(sql));
    assert.equal((await call(env, path, { method: 'DELETE', token })).status, 200, path);
    env.DB.prepare = prepare;
  };
  await user('/api/me');
  await user('/api/me/sessions');
  assert.ok(asked.size >= 7, [...asked].join('\n'));
  for (const sql of asked) {
    const plan = db._db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...(sql.match(/\?/g) ?? []).map(() => 'x'));
    assert.deepEqual(
      plan.map((r) => r.detail).filter((d) => d.startsWith('SCAN')),
      [],
      sql,
    );
  }
});

test('a form on another site cannot start an account, from a browser that sends no Sec-Fetch-Site', async () => {
  const { env, db } = setup();
  for (const type of ['text/plain', 'application/x-www-form-urlencoded']) {
    const headers = { 'content-type': type, origin: 'https://evil.example' };
    const res = await worker.fetch(new Request(`${BASE}/api/auth/anon/web`, { method: 'POST', headers, body: 'a=b' }), env, makeCtx());
    assert.equal(res.status, 403);
    assert.equal(res.headers.get('set-cookie'), null);
  }
  assert.equal(db._db.prepare('SELECT COUNT(*) AS n FROM users').get().n, 0);
});

test('a form on another site cannot sign a visitor out, from a browser that sends no Sec-Fetch-Site', async () => {
  const { env, email } = setup();
  const cookie = await signIn(env, email);
  const out = async (headers) =>
    worker.fetch(new Request(`${BASE}/api/auth/logout`, { method: 'POST', headers: await naming(env, headers) }), env, makeCtx());
  for (const origin of ['https://evil.example', 'null']) {
    const res = await out({ origin, 'content-type': 'application/x-www-form-urlencoded' });
    assert.equal(res.status, 403);
    assert.equal(res.headers.get('set-cookie'), null);
  }
  assert.equal((await out({ origin: new URL(BASE).origin, cookie })).status, 200);
  assert.equal((await out({})).status, 200);
});

const lessonAt = (venue, endTime = '1200') => ({
  semesterData: [
    {
      semester: 1,
      timetable: [{ lessonType: 'Laboratory', classNo: 'B1', day: 'Monday', startTime: '1000', endTime, venue, weeks: [3, 4, 5] }],
    },
  ],
});
const importing = async (env, cookie, link = 'CS2030=LAB:B1', query = '') => {
  const body = { share: `https://nusmods.com/timetable/sem-1/share?${link}` };
  const res = await call(env, `/api/me/import${query}`, { method: 'POST', cookie, body });
  return { status: res.status, ...(await res.json()) };
};

test('import: a class placed by hand is not asked about again, and takes its new end time', async () => {
  const { env, email } = setup();
  const cookie = await signIn(env, email);
  const placed = { day: 1, arriveByMin: 600, endMin: 720, to: 'COM3', label: 'CS2030 @ NOWHERE', venue: 'NOWHERE-01' };
  const gym = { day: 1, arriveByMin: 600, endMin: 660, to: 'KV', label: 'Gym', venue: '' };
  withNusmods({ CS2030: lessonAt('NOWHERE-01') });
  assert.equal((await importing(env, cookie)).unresolved.length, 1, 'asked about the first time');
  await call(env, '/api/me/profile', { method: 'PUT', cookie, body: { manual: [placed, gym] } });
  const again = await importing(env, cookie);
  assert.deepEqual([again.unresolved, again.profile.manual], [[], [placed, gym]]);

  withNusmods({ CS2030: lessonAt('NOWHERE-01', '1300') });
  const longer = await importing(env, cookie);
  assert.deepEqual([longer.unresolved, longer.profile.manual], [[], [{ ...placed, endMin: 780 }, gym]]);
  assert.deepEqual((await (await call(env, '/api/me/profile', { cookie })).json()).manual, longer.profile.manual, 'saved');

  withNusmods({ CS2030: lessonAt('NOWHERE-02') });
  const moved = await importing(env, cookie);
  assert.deepEqual([moved.unresolved.map((u) => u.venue), moved.profile.manual], [['NOWHERE-02'], longer.profile.manual]);
});

test('import: two classes in one slot with different ends are two, and a stop for one is not taken from the other', async () => {
  const { env, email } = setup();
  const cookie = await signIn(env, email);
  const placed = { day: 1, arriveByMin: 600, endMin: 660, to: 'COM3', label: 'CS2030 @ NOWHERE', venue: 'NOWHERE-01' };
  const [shorter, longer] = ['1100', '1200'].map((end) => lessonAt('NOWHERE-01', end).semesterData[0].timetable[0]);
  await call(env, '/api/me/profile', { method: 'PUT', cookie, body: { manual: [placed] } });
  withNusmods({ CS2030: { semesterData: [{ semester: 1, timetable: [longer, shorter] }] } });
  const r = await importing(env, cookie);
  assert.deepEqual([r.unresolved.map((u) => u.endMin), r.profile.manual], [[720], [placed]]);
});

test('import: a changed end is carried only when one lesson and one placed class are left to match, in any order', async () => {
  const { env, email } = setup();
  const cookie = await signIn(env, email);
  const until = (endMin, to = 'COM3') => ({ day: 1, arriveByMin: 600, endMin, to, label: 'CS2030 @ NOWHERE', venue: 'NOWHERE-01' });
  const lesson = (end) => lessonAt('NOWHERE-01', end).semesterData[0].timetable[0];
  for (const [ends, placed, asked, kept] of [
    [['1130', '1230'], [until(720)], [690, 750], [until(720)]],
    [['1230', '1130'], [until(720)], [690, 750], [until(720)]],
    [['1230'], [until(690), until(720, 'KV')], [750], [until(690), until(720, 'KV')]],
    [['1130', '1230'], [until(690), until(720, 'KV')], [], [until(690), until(750, 'KV')]],
    [['1230', '1230'], [until(720)], [], [until(750)]],
  ]) {
    await call(env, '/api/me/profile', { method: 'PUT', cookie, body: { manual: placed } });
    withNusmods({ CS2030: { semesterData: [{ semester: 1, timetable: ends.map(lesson) }] } });
    const r = await importing(env, cookie);
    assert.deepEqual([r.unresolved.map((u) => u.endMin).sort(), r.profile.manual], [asked, kept], `${ends} over ${placed.length}`);
  }
});

test('import: a timetable that is all online says so, in both languages, and changes nothing', async () => {
  const { env, email } = setup();
  const cookie = await signIn(env, email);
  withNusmods({ CS2030: lessonAt('E-Learn_C') });
  const en = await importing(env, cookie);
  assert.deepEqual(
    [en.status, en.error],
    [422, 'Nothing imported: the classes in that link are online or have no venue yet. Your timetable was not changed.'],
  );
  const zh = await importing(env, cookie, 'CS2030=LAB:B1', '?lang=zh');
  assert.equal(zh.error, '没有导入任何课：这个链接里的课是线上课，或还没有上课地点。你的课表没有改动。');
  const none = await importing(env, cookie, 'CS2030=LAB:B9');
  assert.match(none.error, /no classes in that link run in Sem 1 2026\/27/);
  const half = await importing(env, cookie, 'CS2030=LAB:B1&CS9999=LEC:1');
  assert.match(half.error, /CS9999 has no classes/);
});

test('import: a link for a semester that has ended still needs a re-import', async () => {
  const { env, email } = setup();
  const cookie = await signIn(env, email);
  withNusmods({ CS2030: lessonAt('COM3-0120') });
  const now = await importing(env, cookie);
  assert.deepEqual([now.needsReimport, now.reimportReason], [false, null]);
  installGlobals(makeFetch(), Date.parse('2026-12-28T02:00:00Z'));
  withNusmods({ CS2030: lessonAt('COM3-0120') });
  const late = await signIn(env, email);
  const ended = await importing(env, late);
  assert.deepEqual([ended.status, ended.needsReimport, ended.reimportReason], [200, true, 'ended']);
  const me = await (await call(env, '/api/me', { cookie: late })).json();
  assert.deepEqual([me.needsReimport, me.reimportReason], [true, 'ended']);

  withNusmods({ CS2030: lessonAt('NOWHERE-01') });
  const unplaced = await importing(env, late);
  assert.deepEqual([unplaced.profile.trips, unplaced.unresolved.length], [[], 1]);
  assert.deepEqual([unplaced.needsReimport, unplaced.reimportReason], [true, 'ended'], 'with every class still to place');
  const after = await (await call(env, '/api/me', { cookie: late })).json();
  assert.deepEqual([after.needsReimport, after.reimportReason], [true, 'ended']);
});
