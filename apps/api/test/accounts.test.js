import test from 'node:test';
import fs from 'node:fs';
import assert from 'node:assert/strict';

import { FROZEN_NOW, installGlobals, makeCtx, makeEnv, makeFetch, named } from './_stubs.mjs';
import { makeD1, makeEmail } from './_d1.mjs';
import worker from '../src/index.ts';
import { hashToken } from '../src/accounts/accounts.ts';
import { newPairCode, normalizePairCode } from '../src/accounts/devices.ts';
import { MAIL_TIMEOUT_MS, sendMail } from '../src/ops/mail.ts';
import { callerFor, d1Unavailable } from '../src/accounts/access.ts';
import { WALK } from '../src/config.ts';
import { classesOn, importedLessons, parseProfile, profileReply, rememberStops, upcomingClass } from '../src/timetable/profile.ts';
import { GRAPH } from '../src/answer/graph.ts';
import venuesJson from '../data/venues.json' with { type: 'json' };
import residencesJson from '../data/residences.json' with { type: 'json' };
import { BASE, IPHONE, cookieFor, joinWith, naming, pairWatch, phoneOn, send } from './_caller.mjs';

function setup() {
  installGlobals(makeFetch());
  const db = makeD1();
  const email = makeEmail();
  const env = { ...makeEnv(), DB: db, EMAIL: email, EMAIL_FROM: 'terminus@example.test' };
  return { db, email, env };
}

function call(env, path, { key, accept, ifMatch, tab, headers: extra, ...options } = {}) {
  const headers = {
    ...extra,
    ...(ifMatch ? { 'if-match': ifMatch } : {}),
    ...(tab === undefined ? {} : { 'x-terminus-account': tab }),
    ...(key ? { 'x-api-key': key } : {}),
    ...(accept ? { accept } : {}),
  };
  return send(env, path, { ...options, headers });
}

const signIn = cookieFor;

test('another site cannot post a sign-out', async () => {
  const { env } = setup();
  const post = (site) => call(env, '/api/auth/logout', { method: 'POST', form: {}, headers: { 'sec-fetch-site': site } });
  for (const site of ['cross-site', 'same-site']) assert.equal((await post(site)).status, 403, site);
  assert.equal((await post('same-origin')).status, 200);
});

test('a page on a sibling subdomain cannot change the account with the session cookie', async () => {
  const { env } = setup();
  const cookie = await signIn(env);
  const raw = async (path, headers, body) => {
    const ctx = makeCtx();
    const res = await worker.fetch(new Request(BASE + path, { method: 'POST', headers: await naming(env, headers), body }), env, ctx);
    await ctx.settle();
    return res;
  };
  const sneaky = { 'content-type': 'text/plain; x=application/json' };
  assert.equal((await raw('/api/me/pair-code', { cookie, 'sec-fetch-site': 'same-site' })).status, 403);
  assert.equal((await raw('/api/me/feedback', { ...sneaky, cookie, 'sec-fetch-site': 'same-site' }, '{"note":"hi"}')).status, 403);
  assert.equal((await raw('/api/auth/anon/web', { ...sneaky, 'sec-fetch-site': 'same-site' }, '{}')).status, 403);
  assert.equal((await raw('/api/auth/anon/web', sneaky, '{}')).status, 403, 'an old browser without the header: not read as JSON');
  assert.equal((await raw('/api/me/pair-code', { cookie, 'sec-fetch-site': 'same-origin' })).status, 200);
  assert.equal(
    (await raw('/api/auth/anon/web', { 'content-type': 'application/json; charset=utf-8', 'sec-fetch-site': 'same-origin' }, '{}')).status,
    201,
  );
  const token = await phoneOn(env, cookie);
  assert.equal((await raw('/api/me/pair-code', { authorization: `Bearer ${token}`, cookie, 'sec-fetch-site': 'cross-site' })).status, 200);
});

test('pairing codes have one ceiling for everyone, on lookups and redeems', async () => {
  const { env } = setup();
  const cookie = await signIn(env);
  const { code } = await (await call(env, '/api/me/pair-code', { method: 'POST', cookie })).json();
  const keys = [];
  const full = { ...env, RL_PAIR: { limit: async ({ key }) => (keys.push(key), { success: false }) } };
  assert.equal((await call(full, '/api/pair/check', { method: 'POST', body: { code } })).status, 429);
  assert.equal((await call(full, '/api/pair', { method: 'POST', body: { code } })).status, 429);
  assert.deepEqual(keys, ['pair:global', 'pair:global']);
  assert.equal((await call(env, '/api/pair', { method: 'POST', body: { code } })).status, 200);
});

test('tokens are stored hashed, never raw', async () => {
  const { env, db } = setup();
  const cookie = await signIn(env);
  const raw = cookie.split('=')[1];
  const rows = db._db.prepare('SELECT token_hash FROM sessions').all();
  assert.equal(rows.length, 1);
  assert.notEqual(rows[0].token_hash, raw);
  assert.match(rows[0].token_hash, /^[0-9a-f]{64}$/);
});

test('/api/me needs a session', async () => {
  const { env } = setup();
  assert.equal((await call(env, '/api/me')).status, 401);
  assert.equal((await call(env, '/api/me', { token: 'made-up' })).status, 401);
});

test('pairing: a code from the browser becomes a device token that can be revoked', async () => {
  const { env, email } = setup();
  const cookie = await signIn(env);

  const { code } = await (await call(env, '/api/me/pair-code', { method: 'POST', cookie })).json();
  assert.match(code, /^[2-9A-HJ-NP-TV-Z]{6}$/);

  const paired = await call(env, '/api/pair', { method: 'POST', body: { code: code.toLowerCase(), name: 'My phone' }, headers: IPHONE });
  assert.equal(paired.status, 200);
  const { token } = await paired.json();

  const me = await (await call(env, '/api/me', { token })).json();
  assert.deepEqual(me, {
    kind: 'device',
    devices: 2,
    hasRestoreTicket: false,
    needsReimport: false,
    reimportReason: null,
    term: null,
    onboarding: 'full',
  });

  assert.equal((await call(env, '/api/pair', { method: 'POST', body: { code, name: 'x' }, headers: IPHONE })).status, 400);

  assert.equal(email.sent.length, 0, 'nobody to tell');

  const { devices } = await (await call(env, '/api/me/devices', { cookie })).json();
  assert.deepEqual(
    devices.map((d) => [d.name, d.platform, d.current]),
    [
      ['Browser', 'web', true],
      ['My phone', 'ios', false],
    ],
  );
  const mine = await (await call(env, '/api/me/devices', { token })).json();
  assert.deepEqual(
    mine.devices.map((d) => d.current),
    [false, true],
  );
  const del = await call(env, `/api/me/devices/${devices[1].id}`, { method: 'DELETE', cookie });
  assert.equal(del.status, 200);
  assert.equal((await call(env, '/api/me', { token })).status, 401, 'a revoked device is signed out');
});

test('an expired pairing code is refused', async () => {
  const { env, db } = setup();
  const cookie = await signIn(env);
  const { code } = await (await call(env, '/api/me/pair-code', { method: 'POST', cookie })).json();
  db.exec('UPDATE pair_codes SET expires = 0');
  assert.equal((await call(env, '/api/pair', { method: 'POST', body: { code } })).status, 400);
});

test('a web session in use renews itself; a fresh one is left alone', async () => {
  const { env, db } = setup();
  const cookie = await signIn(env);
  const fresh = await call(env, '/api/me', { cookie, headers: { 'x-terminus-renew': '1' } });
  assert.equal(fresh.status, 200);
  assert.equal(fresh.headers.get('set-cookie'), null, 'nothing to renew yet');

  const soon = Date.now() + 8 * 86_400_000;
  db.exec(`UPDATE sessions SET expires = ${soon}`);
  const res = await call(env, '/api/me', { cookie, headers: { 'x-terminus-renew': '1' } });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('set-cookie'), /Max-Age=12960000$/);
  const { expires } = await db.prepare('SELECT expires FROM sessions').first();
  assert.ok(expires > Date.now() + 149 * 86_400_000);
});

test('logout ends the session', async () => {
  const { env } = setup();
  const cookie = await signIn(env);
  await phoneOn(env, cookie);
  const out = await call(env, '/api/auth/logout', { method: 'POST', cookie });
  assert.match(out.headers.get('set-cookie'), /Max-Age=0/);
  assert.equal((await call(env, '/api/me', { cookie })).status, 401);
});

test('profile: defaults, validated writes, and unknown stops rejected', async () => {
  const { env } = setup();
  const cookie = await signIn(env);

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
  const { env } = setup();
  const cookie = await signIn(env);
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
  const { env } = setup();
  const cookie = await signIn(env);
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
  const { env, db } = setup();
  const mine = await signIn(env);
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
  const { env } = setup();
  const cookie = await signIn(env);
  const day = await call(env, '/api/me/day', { cookie });
  assert.equal(day.status, 200);
});

test('/api/me/stops: the stops asked for, as Nearby shows them, with your walk only when it knows where you are', async () => {
  const { env } = setup();
  const cookie = await signIn(env);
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

test('/api/me/nearby names the origin it used, and gives a walk only from where the rider is', async () => {
  const { env } = setup();
  const cookie = await signIn(env);
  const near = async (query = '') => {
    const res = await call(env, `/api/me/nearby${query}`, { cookie });
    return { status: res.status, ...(await res.json()) };
  };
  const PRECISE = 'lat=1.2918&lon=103.7804&acc=15';
  const UTOWN = 'lat=1.3036&lon=103.7745';

  assert.deepEqual(await near(), { status: 400, error: 'turn on location, or add a home stop in Settings' });
  assert.deepEqual(await near(`?${UTOWN}&acc=2000`), {
    status: 400,
    error: 'your location is only approximate, so add a home stop in Settings',
  });
  assert.deepEqual((await near(`?${PRECISE}`)).origin, { kind: 'here' }, 'no home is needed to be here');

  await call(env, '/api/me/profile', { method: 'PUT', cookie, body: { home: { stops: ['PGP'] } } });
  const away = await near();
  assert.deepEqual(away.origin, { kind: 'home', label: 'Near home', text: 'Near home · PGP', why: 'Location unavailable' });
  const rough = await near(`?${UTOWN}&acc=2000`);
  assert.deepEqual(rough.origin, { kind: 'home', label: 'Near home', text: 'Near home · PGP', why: 'Approximate location' });
  const zh = await near('?lang=zh');
  assert.deepEqual(zh.origin, { kind: 'home', label: '家附近', text: '家附近 · PGP', why: '无法获取位置' });

  const codes = (r) => r.stops.map((s) => s.stop.code);
  for (const r of [away, rough]) {
    assert.ok(codes(r).includes('PGP'));
    assert.deepEqual([...new Set(r.stops.flatMap((s) => [s.walkS, s.distM]))], [null], 'no walk is claimed from home');
  }
  assert.deepEqual(codes(rough), codes(away), 'and so does the order');

  const atHome = await near(`?${PRECISE}`);
  assert.deepEqual(atHome.origin, { kind: 'here' }, 'a rider at home with a good fix is here');
  assert.ok(atHome.stops.every((s) => Number.isInteger(s.walkS) && Number.isInteger(s.distM)));
  const board = (r) => r.stops.find((s) => s.stop.code === 'PGP').board;
  assert.ok(board(away).length > 0);
  assert.deepEqual(board(away), board(atHome), 'the arrivals are the same from either origin');
  const edge = await near(`?${UTOWN}&acc=200`);
  assert.deepEqual([edge.origin.kind, codes(edge).includes('UTOWN')], ['here', true]);
});

test('/api/me/nearby?stopped=1 lists the services not running too', async () => {
  const { env } = setup();
  const realNow = Date.now;
  Date.now = () => Date.UTC(2026, 9, 7, 13, 30);
  try {
    const cookie = await signIn(env);
    const body = await (await call(env, '/api/me/nearby?lat=1.2918&lon=103.7804&stopped=1', { cookie })).json();
    const r1 = body.stops[0].board.find((r) => r.svc === 'R1');
    assert.deepEqual([r1.running, r1.stopped, r1.resumesAt], [false, 'ended', '2026-10-07T23:40:00.000Z']);
    assert.equal(body.stops[0].board.at(-1).running, false, 'after the running ones');
    const { starts } = body.stops[0];
    assert.equal(starts.words[0].title, '2 services finished for today');
    const same = async (path, stopOf) => assert.deepEqual(stopOf(await (await call(env, path, { cookie })).json()).starts, starts, path);
    const code = body.stops[0].stop.code;
    await same(`/api/me/stops?codes=${code}&stopped=1`, (b) => b.stops[0]);
    await same(`/api/arrivals?stop=${code}&stopped=1`, (b) => b);
    for (const path of ['/api/me/nearby?lat=1.2918&lon=103.7804', `/api/arrivals?stop=${code}`]) {
      const plain = await (await call(env, path, { cookie })).json();
      assert.equal('starts' in (plain.stops?.[0] ?? plain), false, `${path} without it`);
    }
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
  const { env } = setup();
  const cookie = await signIn(env);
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
  assert.deepEqual(rest.places, [
    { key: '_home', label: 'Home' },
    { key: 'mrt', label: 'KR MRT' },
  ]);

  const place = await (await call(env, '/api/me/next?place=mrt', { cookie })).json();
  assert.equal(place.mode, 'trip');
});

test('a device idle for 150 days is signed out', async () => {
  const { env, db } = setup();
  const cookie = await signIn(env);
  const token = await phoneOn(env, cookie);
  assert.equal((await call(env, '/api/me', { token })).status, 200);
  db.exec(`UPDATE sessions SET last_seen = 0 WHERE kind = 'device'`);
  installGlobals(makeFetch(), 149 * 86_400_000);
  assert.equal((await call(env, '/api/me', { token })).status, 200);
  db.exec(`UPDATE sessions SET last_seen = 0 WHERE kind = 'device'`);
  installGlobals(makeFetch(), 151 * 86_400_000);
  assert.equal((await call(env, '/api/me', { token })).status, 401);
});

test('delete account removes every row for the user', async () => {
  const { env, db } = setup();
  const cookie = await signIn(env);
  await call(env, '/api/me/profile', { method: 'PUT', cookie, body: { places: [{ key: 'mrt', label: 'KR MRT', to: 'KR-MRT' }] } });
  const iphone = await joinWith(env, { cookie }, IPHONE);
  const token = await pairWatch(env, { token: iphone });
  assert.equal((await call(env, '/api/me', { method: 'DELETE', token })).status, 403, 'a watch cannot delete the account');

  assert.ok((await call(env, '/api/me/keys', { method: 'POST', cookie, body: { name: 'My script' } })).ok);
  assert.ok((await call(env, '/api/me/feedback', { method: 'POST', cookie, body: { kind: 'other', note: 'hello', platform: 'web' } })).ok);
  const userId = db._db.prepare('SELECT id FROM users').get().id;
  db.exec(`INSERT INTO trip_outcomes (user_id, trip_key, day, outcome, at) VALUES ('${userId}', 'home:1080', '2026-10-01', 'arrived', 0)`);
  db.exec(`INSERT INTO trip_prefs (user_id, trip_key, pref, label, set_at) VALUES ('${userId}', 'home:1080', 'quiet', 'Home', 0)`);

  const res = await call(env, '/api/me', { method: 'DELETE', cookie });
  assert.equal(res.status, 200);
  for (const t of ['users', 'sessions', 'profiles', 'pair_codes', 'api_keys', 'feedback', 'trip_outcomes', 'trip_prefs']) {
    assert.equal(db._db.prepare(`SELECT count(*) AS n FROM ${t}`).get().n, 0, t);
  }
  assert.equal((await call(env, '/api/me', { token })).status, 401);
});

async function movedBrowser() {
  const w = setup();
  const made = await call(w.env, '/api/auth/anon/web', { method: 'POST', body: {} });
  const left = (await made.json()).me.accountTag;
  const cookie = await signIn(w.env);
  const { accountTag: now } = await (await call(w.env, '/api/me', { cookie })).json();
  const kept = () =>
    JSON.stringify(['users', 'sessions', 'profiles', 'pair_codes', 'api_keys'].map((t) => w.db._db.prepare(`SELECT * FROM ${t}`).all()));
  return { ...w, cookie, left, now, kept };
}

const CHANGES = [
  ['DELETE', '/api/me'],
  ['POST', '/api/me/pair-code'],
  ['POST', '/api/me/keys', { name: 'My script' }],
  ['PUT', '/api/me/profile', { gapHours: 3 }],
  ['POST', '/api/me/import', { share: 'https://nusmods.com/timetable/sem-1/share?MA1100=LEC:1' }],
  ['POST', '/api/me/import/apply', { share: 'https://nusmods.com/timetable/sem-1/share?MA1100=LEC:1', review: 'x' }],
  ['POST', '/api/auth/logout'],
  ['POST', '/api/auth/anon/web', {}],
  ['POST', '/api/pair/web', { code: 'ABCDEF' }],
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
  assert.equal((await link(w.now)).status, 200);
  assert.equal(
    (await call(w.env, `/api/me/profile?account=${w.left}`, { cookie: w.cookie, tab: null })).status,
    200,
    'only the export reads it',
  );
});

test('a bearer token is one account’s, and need not name it', async () => {
  const w = await movedBrowser();
  const token = await phoneOn(w.env, w.cookie);
  assert.equal((await call(w.env, '/api/me/profile', { method: 'PUT', token, body: { gapHours: 3 } })).status, 200);
  assert.equal((await call(w.env, '/api/me/profile', { method: 'PUT', token, body: { gapHours: 3 }, tab: w.left })).status, 412);
});

test('export returns the profile and sessions, never token hashes', async () => {
  const { env } = setup();
  const cookie = await signIn(env);
  await call(env, '/api/me/profile', { method: 'PUT', cookie, body: { gapHours: 3 } });
  const res = await call(env, '/api/me/export', { cookie });
  assert.match(res.headers.get('content-disposition'), /attachment/);
  const body = await res.json();
  assert.equal(body.profile.gapHours, 3);
  assert.equal(body.sessions.length, 1);
  assert.doesNotMatch(JSON.stringify(body), /[0-9a-f]{64}/);
  assert.deepEqual(Object.keys(body), ['created', 'lastSeen', 'startedIn', 'profile', 'today', 'sessions', 'apiKeys', 'feedback']);
});

test('export: each device with its app, version and push address, as the policy lists them', async () => {
  const { env, db } = setup();
  const cookie = await signIn(env);
  await phoneOn(env, cookie, 'Pixel 8');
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
  const { env, db } = setup();
  const cookie = await signIn(env);
  await phoneOn(env, cookie, 'iPhone');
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

test('home keeps stops only: coordinates are dropped on save', async () => {
  const { env, db } = setup();
  const cookie = await signIn(env);
  await call(env, '/api/me/profile', { method: 'PUT', cookie, body: { home: { lat: 1.2918, lon: 103.7804, stops: ['PGP'] } } });
  const raw = db._db.prepare('SELECT json FROM profiles').get().json;
  assert.doesNotMatch(raw, /103\.78/);
  assert.deepEqual(JSON.parse(raw).home, { stops: ['PGP'], residence: 'KEVII' });
  const near = await call(env, '/api/me/nearby', { cookie });
  assert.equal(near.status, 200, 'nearby without a location starts from the home stop');
});

test('every limit that refuses says when to try again', async () => {
  const { env } = setup();
  const cookie = await signIn(env);
  const never = { limit: async () => ({ success: false }) };
  const share = 'https://nusmods.com/timetable/sem-1/share?CS2030=LAB:B1';
  const cases = [
    ['RL_PUBLIC', 'GET', '/api/status.json'],
    ['RL_ANON_IP', 'POST', '/api/auth/anon', { body: {} }],
    ['RL_ANON_IP', 'POST', '/api/auth/anon/web', { body: {} }],
    ['RL_AUTH', 'POST', '/api/pair/check', { body: { code: 'ABC123' } }],
    ['RL_AUTH', 'POST', '/api/pair', { body: { code: 'ABC123' } }],
    ['RL_AUTH', 'GET', '/api/me', { token: 'nonsense' }],
    ['RL_AUTH', 'POST', '/api/me/import', { cookie, body: { share } }],
    ['RL_ANON', 'POST', '/api/auth/anon', { body: {} }],
    ['RL_PAIR', 'POST', '/api/pair/check', { body: { code: 'ABC123' } }],
    ['RL_PAIR', 'POST', '/api/pair', { body: { code: 'ABC123' } }],
    ['RL_ME', 'GET', '/api/me', { cookie }],
  ];
  for (const [binding, method, path, opts = {}] of cases) {
    const res = await call({ ...env, [binding]: never }, path, { method, ...opts });
    assert.equal(res.status, 429, `${binding} ${method} ${path}`);
    assert.equal(res.headers.get('retry-after'), '60', `${binding} ${method} ${path}`);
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
  const { env } = setup();
  const cookie = await signIn(env);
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
  const { env } = setup();
  const cookie = await signIn(env);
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
  const { env } = setup();
  const cookie = await signIn(env);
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
  const { env } = setup();
  const cookie = await signIn(env);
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
  const { env } = setup();
  const cookie = await signIn(env);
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
  const { env } = setup();
  const cookie = await signIn(env);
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
  const { env } = setup();
  const cookie = await signIn(env);
  const r = await call(env, '/api/me/profile', { method: 'PUT', cookie, body: { places: [], junk: 'x'.repeat(70_000) } });
  assert.equal(r.status, 400);
});

test('/api/me/next carries refreshAt: the next class start while one is ahead', async () => {
  const { env } = setup();
  const cookie = await signIn(env);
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

test('only the __Host- session cookie is read', async () => {
  const { env } = setup();
  const cookie = await signIn(env);
  const old = cookie.replace('__Host-tm_s=', 'tm_s=');
  assert.equal((await call(env, '/api/me', { cookie: old })).status, 401);
});

test('/api/me/next: a class carries a leave-by time, moved by the walk from home', async () => {
  const { env } = setup();
  const cookie = await signIn(env);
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

test('/api/me/next routes a placed off-campus class to the chosen stop', async () => {
  const { env } = setup();
  const cookie = await signIn(env);
  const plan = async (venue) => {
    const manual = [{ day: 4, arriveByMin: 660, endMin: 720, to: 'COM3', label: 'CS2030 @ DUKENUS', venue }];
    const res = await call(env, '/api/me/profile', { method: 'PUT', cookie, body: { home: { stops: ['PGP'] }, manual } });
    assert.deepEqual((await res.json()).manual, manual);
    return (await call(env, '/api/me/next', { cookie })).json();
  };
  const chosen = await plan('');
  assert.ok(chosen.leave);
  const placed = await plan('DUKENUS');
  assert.deepEqual(placed.leave, chosen.leave);
});

test('/api/me/next between classes counts the walk from the last room to its stop', async () => {
  const { env } = setup();
  const cookie = await signIn(env);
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
  const { env } = setup();
  const cookie = await signIn(env);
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
  const { env } = setup();
  const cookie = await signIn(env);
  const me = async () => (await (await call(env, '/api/me', { cookie })).json()).onboarding;
  assert.equal(await me(), 'full');
  await call(env, '/api/me/profile', { method: 'PUT', cookie, body: { home: { stops: ['PGP'] } } });
  assert.equal(await me(), null, 'an account that has saved something is set up');
  await call(env, '/api/me/profile', { method: 'PUT', cookie, body: { seen: ['onboarding'] } });
  assert.equal(await me(), null);
});

test('a food court works as a favourite and a destination', async () => {
  const { env } = setup();
  const cookie = await signIn(env);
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
  const { env } = setup();
  const cookie = await signIn(env);
  const ring = residencesJson.residences.PGP.areas[0];
  const [lat, lon] = [ring.reduce((s, p) => s + p[0], 0) / ring.length, ring.reduce((s, p) => s + p[1], 0) / ring.length].map((v) =>
    v.toFixed(4),
  );
  const put = (manual) => call(env, '/api/me/profile', { method: 'PUT', cookie, body: { home: { stops: ['PGP'] }, manual } });

  await put([{ day: 4, arriveByMin: 480, endMin: 530, to: 'COM3', label: 'CS2030' }]);
  const there = await (await call(env, `/api/me/next?lat=${lat}&lon=${lon}`, { cookie })).json();
  assert.equal(there.label, "You're home");
  assert.equal(there.arrived, true);
  const away = await (await call(env, '/api/me/next?place=_home&lat=1.2966&lon=103.7764', { cookie })).json();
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
  const { env } = setup();
  const cookie = await signIn(env);
  const ring = residencesJson.residences.PGP.areas[0];
  const [lat, lon] = [ring.reduce((s, p) => s + p[0], 0) / ring.length, ring.reduce((s, p) => s + p[1], 0) / ring.length].map((v) =>
    v.toFixed(4),
  );
  const { PGPR, PGP } = residencesJson.residences.PGP.stops;
  const walkTo = async (homeWalkMin) => {
    await call(env, '/api/me/profile', { method: 'PUT', cookie, body: { home: { stops: ['PGPR', 'PGP'] }, homeWalkMin } });
    const { bus } = await (await call(env, `/api/me/next?to=UTOWN&lat=${lat}&lon=${lon}`, { cookie })).json();
    return bus.walkS - (bus.stopCode === 'PGP' ? Math.round((PGP - PGPR) / 1.3) : 0);
  };
  assert.equal(await walkTo(6), 360, "six minutes, as set, not the hall's outline");
  assert.equal(await walkTo(9), 540);
});

test('/api/campus lists PGP and UTown Residence first, marked common, then the rest by name', async () => {
  const { env } = setup();
  const cookie = await signIn(env);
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
  const { env } = setup();
  const cookie = await signIn(env);
  const en = await call(env, '/api/campus?lang=en', { cookie });
  const zh = await call(env, '/api/campus?lang=zh', { cookie });
  const deck = (body) => body.destinations.find((d) => d.code === 'THE-DECK');
  assert.equal(deck(await en.json()).detail, 'Food court');
  assert.equal(deck(await zh.json()).detail, '食阁');
  assert.notEqual(en.headers.get('etag'), zh.headers.get('etag'));
});

test('/api/campus gives each residence its walk in minutes, at the normal pace, never under three', async () => {
  const { env } = setup();
  const cookie = await signIn(env);
  const { residences } = await (await call(env, '/api/campus', { cookie })).json();
  assert.equal(residences.find((r) => r.code === 'PGP').walkMin, 3);
  for (const r of residences) assert.equal(r.walkMin, Math.max(3, Math.round(r.walkM / WALK.speedMs / 60)), r.code);
});

test('the profile comes with its limits, wherever it is sent, and they are the ones enforced', async () => {
  const { env } = setup();
  const cookie = await signIn(env);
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
  const { env, db } = setup();
  const cookie = await signIn(env);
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
  const req = () => new Request(`${BASE}/api/campus`);
  assert.equal(await callerFor(env, req(), Date.now()), null);
  assert.equal((await call(env, '/api/campus')).status, 401);
  assert.equal((await call({ ...env, DB: undefined }, '/api/campus')).status, 401);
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
  const { env } = setup();
  const cookie = await signIn(env);
  assert.equal((await call(env, '/api/me/keys', { method: 'POST', cookie, body: {} })).status, 400);
  for (let i = 0; i < 5; i++)
    assert.equal((await call(env, '/api/me/keys', { method: 'POST', cookie, body: { name: `k${i}` } })).status, 201);
  assert.equal((await call(env, '/api/me/keys', { method: 'POST', cookie, body: { name: 'one too many' } })).status, 409);
  const token = await phoneOn(env, cookie, 'Phone');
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

test('feedback: a wrong answer is kept with the account, the operator emailed without the note, who or what, exported and deleted with it', async () => {
  const { env, email, db } = setup();
  env.ALERT_EMAIL = 'ops@example.test';
  const cookie = await signIn(env);
  const token = await phoneOn(env, cookie);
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
  assert.equal(sent.subject, 'terminus wrong answer');
  assert.match(sent.text, /Their note and the answer they saw are on the dashboard: https:\/\/\S+\/admin$/);
  assert.match(sent.html, /href="https:\/\/[^"]+\/admin"/);
  assert.doesNotMatch(JSON.stringify(sent), /It never came|PGP|Prince George|D2/);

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
  const cookie = await signIn(env);
  const post = (body) => call(env, '/api/me/feedback', { method: 'POST', cookie, body });
  assert.equal((await post({ reason: 'never-came', platform: 'web', context: { label: 'D2 · 4 min' } })).status, 201);
  const sent = email.sent.at(-1);
  assert.equal(sent.subject, 'terminus wrong answer: The bus never came');
  assert.match(sent.text, /What was wrong: The bus never came/);
  assert.doesNotMatch(sent.text, /their note/, 'no note, so none to read');
  assert.equal((await post({ reason: 'times-off', note: 'Seven minutes late', platform: 'web' })).status, 201, 'a reason and a note');
  const noted = email.sent.at(-1);
  assert.equal(noted.subject, 'terminus wrong answer: The times were off');
  assert.match(noted.text, /What was wrong: The times were off\n+Report \S+ Their note is on the dashboard/);
  assert.doesNotMatch(JSON.stringify(noted), /Seven minutes late/);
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
  const cookie = await signIn(env);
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
  const sent = email.sent.at(-1);
  assert.equal(sent.subject, 'terminus feedback');
  assert.match(sent.text, / on ios 3\.0\.0, /);
  assert.doesNotMatch(JSON.stringify(sent), /Love the Live Activity/);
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

test('feedback: validated, and capped at ten a day per account', async () => {
  const { env } = setup();
  const cookie = await signIn(env);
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
  const { env } = setup();
  env.HEALTH_TOKEN = 'operator-secret';
  const cookie = await signIn(env);
  await call(env, '/api/me/profile', { method: 'PUT', cookie, body: { home: { stops: ['PGP'] } } });
  const token = await phoneOn(env, cookie, 'MacBook', { platform: 'mac', client: 'mac/3.12.2' });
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
  const { n } = env.DB._db.prepare('SELECT page_count - freelist_count AS n FROM pragma_page_count, pragma_freelist_count').get();
  assert.deepEqual(s.database, { bytes: n * 4096, alertBytes: 2_000_000_000, maxBytes: 10_000_000_000 });
  assert.deepEqual(s.accounts, { total: 1, active1d: 1, active7d: 1, webSessions7d: 1 });
  assert.ok(!('apps' in s) && !('signups' in s) && !('signInMail' in s), 'no sign-up, setup or email counts');
  assert.deepEqual(s.devices, [{ platform: 'mac', total: 1, active7: 1 }]);
  assert.equal(s.feedback.last7d, 1);
  assert.equal(s.feedback.latest[0].answer, 'A1 · 2 min');
  assert.equal(s.analytics, null, 'no Analytics Engine token: skipped');
});

test('limits hold when requests arrive all at once: API keys and feedback', async () => {
  const { env, db } = setup();
  const cookie = await signIn(env);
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
  const { env } = setup();
  const cookie = await signIn(env);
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
  const { env, db } = setup();
  const cookie = await signIn(env);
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
  const { env } = setup();
  const cookie = await signIn(env);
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
  const { env, db } = setup();
  const cookie = await signIn(env);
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
  const { env } = setup();
  const cookie = await signIn(env);
  for (const date of ['2026-13-01', '2026-02-30', '2026-10-45']) {
    const res = await call(env, '/api/me/once', { method: 'POST', cookie, body: { to: 'COM3', atMin: 600, date } });
    assert.equal(res.status, 400, date);
  }
});

test('no client is sent half a character, from a profile saved with one or from a cut', async () => {
  const { env, db } = setup();
  const cookie = await signIn(env);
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

test('deleting, leaving or removing a device from an account reads no whole table', async () => {
  const { env, db } = setup();
  const children = db._db
    .prepare(
      `SELECT t.name AS child, f."from" AS via FROM sqlite_master t JOIN pragma_foreign_key_list(t.name) f
        WHERE t.type = 'table' AND f."table" IN ('users', 'sessions')`,
    )
    .all();
  assert.ok(children.some((c) => c.via === 'phone') && children.some((c) => c.via === 'maker'));
  const asked = new Set(children.map(({ child, via }) => `SELECT 1 FROM ${child} WHERE ${via} = ?`));
  const watched = (run) => {
    const { prepare } = env.DB;
    env.DB.prepare = (sql) => (asked.add(sql), prepare(sql));
    return run().finally(() => (env.DB.prepare = prepare));
  };
  const start = async () => (await (await call(env, '/api/auth/anon', { method: 'POST', body: { name: 'Phone' } })).json()).token;
  const [first, second] = [await start(), await start()];
  const other = await joinWith(env, { token: first }, IPHONE);
  const { devices } = await (await call(env, '/api/me/devices', { token: other })).json();
  await watched(async () => {
    const id = devices.find((d) => !d.current).id;
    assert.equal((await call(env, `/api/me/devices/${id}`, { method: 'DELETE', token: other })).status, 200);
    assert.equal((await call(env, '/api/auth/logout', { method: 'POST', token: other })).status, 409);
    assert.equal((await call(env, '/api/auth/logout?replaced=1', { method: 'POST', token: other })).status, 200);
    assert.equal((await call(env, '/api/me', { method: 'DELETE', token: second })).status, 200);
  });
  assert.equal(db._db.prepare('SELECT count(*) AS n FROM users').get().n, 0);
  for (const sql of asked) {
    const plan = db._db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...(sql.match(/\?/g) ?? []).map(() => 'x'));
    assert.deepEqual(
      plan.map((r) => r.detail).filter((d) => d.startsWith('SCAN') && d !== 'SCAN CONSTANT ROW'),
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
  const { env } = setup();
  const cookie = await signIn(env);
  await phoneOn(env, cookie);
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

test('import: a large set of unknown venues leaves room for the recognised classes', async () => {
  const { env } = setup();
  const cookie = await signIn(env);
  const module = lessonAt('COM3-0120');
  const [lesson] = module.semesterData[0].timetable;
  module.semesterData[0].timetable = Array.from({ length: 80 }, (_, i) => [
    { ...lesson, startTime: String(800 + i + (i >= 60 ? 40 : 0)).padStart(4, '0') },
    { ...lesson, startTime: String(800 + i + (i >= 60 ? 40 : 0)).padStart(4, '0'), venue: 'NOWHERE' },
  ]).flat();
  withNusmods({ CS2030: module });
  const result = await importing(env, cookie);
  assert.equal(result.status, 200);
  assert.equal(result.profile.trips.length, 80);
  assert.ok(result.unresolved.length > 0);
  assert.equal(result.unresolved.length + result.dropped, 80);
  result.profile.trips.push(
    ...result.unresolved.map(({ module, venue, day, arriveByMin, endMin, weeks }) => ({
      weeks,
      day,
      arriveByMin,
      endMin,
      label: `${module} @ ${venue}`,
      venue,
      to: 'COM3',
    })),
  );
  result.profile.unresolved = [];
  assert.equal((await call(env, '/api/me/profile', { method: 'PUT', cookie, body: result.profile })).status, 200);
});

test('import: skip Outram rooms automatically and keep the saved timetable on an outside-only import', async () => {
  const { env } = setup();
  const cookie = await signIn(env);
  withNusmods({ CS2030: lessonAt('EC-02-12'), GMS1000: lessonAt('DUKE-04-18') });
  const r = await importing(env, cookie, 'CS2030=LAB:B1&GMS1000=LAB:B1');
  assert.equal(r.status, 200);
  assert.deepEqual(
    r.profile.trips.map((t) => t.to),
    ['UTOWN'],
  );
  assert.deepEqual([r.outsideNetwork, r.online, r.profile.unresolved, r.unresolved], [1, 0, [], []]);
  const alone = await importing(env, cookie, 'GMS1000=LAB:B1');
  assert.equal(alone.status, 422);
  assert.match(alone.error, /shuttle network/);
  assert.deepEqual(await (await call(env, '/api/me/profile', { cookie })).json(), r.profile);
});

test('import: a timetable with only pending venues points to stop selection', async () => {
  const { env } = setup();
  const cookie = await signIn(env);
  withNusmods({ CS2030: lessonAt('OTHER-01') });
  const { profile } = await importing(env, cookie);
  const next = async () => (await call(env, '/api/me/next', { cookie })).json();
  const body = await next();
  assert.equal(body.label, 'No campus trips today');
  assert.match(body.detail, /Settings → Timetable/);
  assert.equal(body.card.glance, 'No trips');
  profile.unresolved[0].skipped = true;
  assert.equal((await call(env, '/api/me/profile', { method: 'PUT', cookie, body: profile })).status, 200);
  assert.doesNotMatch((await next()).detail, /choose.*stop/i);
});

test('import: pending venues survive setup, skips and stop choices survive re-import for the term', async () => {
  const { env } = setup();
  const cookie = await signIn(env);
  const read = async () => (await call(env, '/api/me/profile', { cookie })).json();
  const save = (body) => call(env, '/api/me/profile', { method: 'PUT', cookie, body });
  const module = lessonAt('COM1-0212');
  const rows = module.semesterData[0].timetable;
  rows.push({ ...rows[0], day: 'Wednesday', venue: 'OTHER-01' }, { ...rows[0], day: 'Friday', venue: 'NOWHERE' });
  withNusmods({ CS2030: module });
  const first = await importing(env, cookie);
  assert.equal(first.profile.trips.length, 1);
  assert.deepEqual(
    first.unresolved.map((u) => u.venue),
    ['OTHER-01', 'NOWHERE'],
  );

  assert.deepEqual((await read()).unresolved, first.unresolved);
  assert.equal((await save({ ...first.profile, seen: ['onboarding'] })).status, 200);
  const later = await read();
  assert.deepEqual(later.unresolved, first.unresolved);
  const [unknown, other] = later.unresolved;
  const placed = {
    day: unknown.day,
    arriveByMin: unknown.arriveByMin,
    endMin: unknown.endMin,
    venue: unknown.venue,
    label: 'CS2030 @ OTHER',
    to: 'COM3',
  };
  const skipped = { ...other, skipped: true };
  assert.equal((await save({ ...later, manual: [placed], unresolved: [skipped] })).status, 200);
  assert.deepEqual((await read()).unresolved, [skipped]);
  const again = await importing(env, cookie);
  assert.deepEqual([again.unresolved, again.profile.manual, again.profile.unresolved], [[], [placed], [skipped]]);
  rows[2].venue = 'ELSEWHERE';
  assert.deepEqual(
    (await importing(env, cookie)).unresolved.map((u) => u.venue),
    ['ELSEWHERE'],
  );
  rows.pop();
  assert.deepEqual((await importing(env, cookie)).profile.unresolved, []);
});

test('import: newly mapped venues respect existing placements and deliberate skips', async () => {
  const { env } = setup();
  const cookie = await signIn(env);
  withNusmods({ CS2030: lessonAt('EC-02-12'), CS2040: lessonAt('AC-SR5') });
  const link = 'CS2030=LAB:B1&CS2040=LAB:B1';
  const { profile } = await importing(env, cookie, link);
  const time = { day: 1, arriveByMin: 600, endMin: 720 };
  const placed = { ...time, venue: 'EC-02-12', to: 'COM3', label: 'CS2030 @ EC' };
  const skipped = { ...time, venue: 'AC-SR5', module: 'CS2040', skipped: true };
  const body = { ...profile, trips: [], manual: [placed], unresolved: [skipped] };
  assert.equal((await call(env, '/api/me/profile', { method: 'PUT', cookie, body })).status, 200);
  for (let i = 0; i < 2; i++) {
    const saved = await importing(env, cookie, link);
    assert.deepEqual(saved.profile.trips, []);
    assert.deepEqual(saved.profile.manual, [placed]);
    assert.deepEqual(saved.profile.unresolved, [{ ...skipped, weeks: [3, 4, 5] }]);
    assert.deepEqual(saved.unresolved, []);
  }
});

test('import: placed hybrid lessons keep their calendar, follow re-imports and leave with the module', async () => {
  const { env } = setup();
  const cookie = await signIn(env);
  const hybrid = lessonAt('E-Hybrid_A');
  const room = lessonAt('COM1-0212');
  room.semesterData[0].timetable[0].weeks = [6];
  withNusmods({ FE5214: hybrid, CS2030: room });
  const link = 'CS2030=LAB:B1&FE5214=LAB:B1';
  const { profile } = await importing(env, cookie, link);
  const [{ module, ...lesson }] = profile.unresolved;
  assert.deepEqual(lesson.weeks, [3, 4, 5]);
  profile.trips.push({ ...lesson, label: module + ' @ E-Hybrid_A', to: 'UTOWN' });
  profile.unresolved = [];
  const gym = { day: 2, arriveByMin: 600, to: 'COM3', label: 'Gym', venue: '' };
  profile.manual = [gym];
  const saved = await (await call(env, '/api/me/profile', { method: 'PUT', cookie, body: profile })).json();
  const on = (p, day) => classesOn(p, Date.parse(day + 'T09:00:00+08:00')).map((c) => c.venue);
  for (const p of [saved, (await importing(env, cookie, link)).profile]) {
    assert.deepEqual(p.unresolved, []);
    assert.deepEqual(on(p, '2026-09-07'), ['E-Hybrid_A']);
    assert.deepEqual(on(p, '2026-09-14'), ['COM1-0212']);
    assert.deepEqual(on(p, '2026-12-14'), []);
  }
  const dates = { start: '2026-09-07', end: '2026-10-05', weekInterval: 2 };
  hybrid.semesterData[0].timetable[0].weeks = dates;
  const updated = (await importing(env, cookie, link)).profile;
  assert.deepEqual(updated.trips.find((t) => t.to === 'UTOWN').weeks, dates);
  assert.deepEqual(on(updated, '2026-09-14'), ['COM1-0212']);
  const removed = (await importing(env, cookie)).profile;
  assert.deepEqual(
    removed.trips.map((t) => t.venue),
    ['COM1-0212'],
  );
  assert.deepEqual(removed.manual, [gym]);
  assert.deepEqual((await importing(env, cookie, link)).unresolved[0].weeks, dates);
});

test('import: conflicting manual and imported stops cannot claim the same changed end', () => {
  const term = { acadYear: '2026/2027', semester: 1 };
  const base = { venue: 'NOWHERE-01', day: 1, arriveByMin: 600 };
  const row = { ...base, label: 'CS2030 @ NOWHERE', to: 'COM3', endMin: 720 };
  const saved = { term, manual: [row], trips: [{ ...row, to: 'KV', chosenStop: true }], unresolved: [] };
  const unresolved = [{ ...base, module: 'CS2030', endMin: 780 }];
  const result = importedLessons(saved, { term, trips: [], unresolved });
  assert.deepEqual(result, { manual: [row], trips: [], choices: unresolved });
});

test('import: a skip between two ambiguous placements survives a profile reload', () => {
  const row = { venue: 'NOWHERE-01', day: 1, arriveByMin: 600, endMin: 720 };
  const manual = ['COM3', 'KV'].map((to) => ({ ...row, label: 'CS2030 @ NOWHERE', to }));
  const unresolved = [{ ...row, module: 'CS2030', skipped: true }];
  const saved = parseProfile({ manual, unresolved }, () => true);
  assert.deepEqual(saved.profile.unresolved, unresolved);
});

test('import: matching stops with different week-specific overrides stay separate in either order', () => {
  const term = { acadYear: '2026/2027', semester: 1 };
  const row = { venue: 'NOWHERE-01', day: 1, arriveByMin: 600 };
  const trip = { ...row, label: 'CS2030 @ NOWHERE', to: 'COM3', endMin: 720 };
  const trips = [
    { ...trip, weeks: [3] },
    { ...trip, weeks: [7], chosenStop: true },
  ];
  const profile = { term, manual: [], trips, unresolved: [] };
  for (const order of [
    [7, 3],
    [3, 7],
  ]) {
    const unresolved = order.map((week) => ({ ...row, module: 'CS2030', weeks: [week], endMin: 780 }));
    const saved = importedLessons(profile, { term, trips: [], unresolved });
    assert.deepEqual(
      saved.trips.sort((a, b) => a.weeks[0] - b.weeks[0]),
      trips.map((t) => ({ ...t, endMin: 780 })),
    );
  }
});

test('import: an unchanged manual lesson leaves just one possible new end for a skip', () => {
  const term = { acadYear: '2026/2027', semester: 1 };
  const row = { module: 'CS2030', venue: 'E-Hybrid_B', day: 1, arriveByMin: 600 };
  const manual = [{ day: 1, arriveByMin: 600, venue: row.venue, label: 'CS2030 @ E-Hybrid_B', to: 'COM3', endMin: 660 }];
  const saved = { term, manual, trips: [], unresolved: [{ ...row, endMin: 720, skipped: true }] };
  const listed = {
    term,
    trips: [],
    unresolved: [
      { ...row, endMin: 660 },
      { ...row, endMin: 750 },
    ],
  };
  assert.deepEqual(importedLessons(saved, listed).choices, [{ ...row, endMin: 750, skipped: true }]);
});

test('import: week rules keep separate stops when a room needs a stop again', () => {
  const term = { acadYear: '2026/2027', semester: 1 };
  const row = { venue: 'E-Hybrid_B', day: 1, arriveByMin: 600 };
  const saved = (to, weeks) => ({ ...row, to, weeks, label: 'CS2030 @ E-Hybrid_B', endMin: 720, chosenStop: true });
  const trips = [saved('COM3', [7]), saved('UTOWN', [3, 4, 5])];
  const unresolved = trips.map(({ weeks }) => ({ ...row, module: 'CS2030', weeks, endMin: 780 }));
  const profile = { term, manual: [], trips, unresolved: [] };
  const result = importedLessons(profile, { term, trips: [], unresolved });
  assert.deepEqual(
    result.trips,
    trips.map((t) => ({ ...t, endMin: 780 })),
  );
  assert.deepEqual(result.choices, []);
});

test('import: a range matches regardless of the order of its date fields', () => {
  const term = { acadYear: '2026/2027', semester: 1 };
  const row = { venue: 'LT21', day: 1, arriveByMin: 600, label: 'CS2030 @ LT21', endMin: 720, chosenStop: true };
  const trips = [
    { ...row, to: 'COM3', weeks: { start: '2026-08-10', end: '2026-08-31' } },
    { ...row, to: 'UTOWN', weeks: { start: '2026-10-05', end: '2026-10-26' } },
  ];
  const incoming = trips.map(({ weeks: { start, end } }) => ({
    ...row,
    to: 'S17',
    chosenStop: undefined,
    endMin: 780,
    weeks: { end, start },
  }));
  const result = importedLessons({ term, manual: [], trips, unresolved: [] }, { term, trips: incoming, unresolved: [] });
  assert.deepEqual(
    result.trips.map((t) => t.to),
    ['COM3', 'UTOWN'],
  );
});

test('import: a skip follows a changed end for both hybrid and mapped lessons', async () => {
  const { env } = setup();
  const cookie = await signIn(env);
  const link = 'CS2030=LAB:B1&FE5214=LAB:B1';
  withNusmods({ CS2030: lessonAt('EC-02-12', '1230'), FE5214: lessonAt('E-Hybrid_B', '1230') });
  const { profile } = await importing(env, cookie, link);
  const skipped = (module, venue) => ({ module, venue, day: 1, arriveByMin: 600, endMin: 720, skipped: true });
  const unresolved = [skipped('CS2030', 'EC-02-12'), skipped('FE5214', 'E-Hybrid_B')];
  await call(env, '/api/me/profile', { method: 'PUT', cookie, body: { ...profile, trips: [], unresolved } });
  const saved = await importing(env, cookie, link);
  assert.deepEqual(saved.profile.trips, []);
  assert.deepEqual(saved.unresolved, []);
  assert.deepEqual(
    saved.profile.unresolved,
    unresolved.map((u) => ({ ...u, endMin: 750, weeks: [3, 4, 5] })),
  );
});

test('import: a new end time keeps an unambiguous stop choice on a mapped or unplaced class', async () => {
  const { env } = setup();
  const cookie = await signIn(env);
  withNusmods({ CS2030: lessonAt('EC-02-12', '1300'), FE5214: lessonAt('E-Hybrid_B', '1300') });
  const link = 'CS2030=LAB:B1&FE5214=LAB:B1';
  const { profile } = await importing(env, cookie, link);
  const time = { day: 1, arriveByMin: 600, endMin: 720, to: 'COM3' };
  profile.manual = [{ ...time, venue: 'EC-02-12', label: 'CS2030 @ EC' }];
  profile.trips = [{ ...time, venue: 'E-Hybrid_B', label: 'FE5214 @ E-Hybrid_B' }];
  profile.unresolved = [];
  await call(env, '/api/me/profile', { method: 'PUT', cookie, body: profile });
  const saved = (await importing(env, cookie, link)).profile;
  assert.deepEqual(saved.manual, [{ ...profile.manual[0], endMin: 780 }]);
  assert.deepEqual(
    saved.trips.map((t) => [t.venue, t.to, t.endMin]),
    [['E-Hybrid_B', 'COM3', 780]],
  );
  assert.deepEqual(saved.unresolved, []);
});

test('import: a class with several date ranges runs in each range and only then', async () => {
  const { env } = setup();
  const cookie = await signIn(env);
  const hybrid = lessonAt('E-Hybrid_A');
  const rows = hybrid.semesterData[0].timetable;
  rows[0].weeks = { start: '2026-08-10', end: '2026-08-31' };
  rows.push({ ...rows[0], weeks: { start: '2026-10-05', end: '2026-10-26' } });
  withNusmods({ CS2030: hybrid });
  const { profile } = await importing(env, cookie);
  assert.equal(profile.unresolved.length, 1);
  profile.trips = [{ ...profile.unresolved[0], to: 'COM3', label: 'CS2030 @ E-Hybrid_A' }];
  profile.unresolved = [];
  const saved = await (await call(env, '/api/me/profile', { method: 'PUT', cookie, body: profile })).json();
  const runs = (p) => ['08-17', '09-07', '10-12'].map((date) => classesOn(p, Date.parse('2026-' + date + 'T09:00:00+08:00')).length);
  assert.deepEqual(runs(saved), [1, 0, 1]);
  assert.deepEqual(runs((await importing(env, cookie)).profile), [1, 0, 1]);
  delete rows[0].weeks;
  rows[1].weeks = [7];
  assert.deepEqual(runs((await importing(env, cookie)).profile), [1, 1, 1]);
});

test('a chosen stop overrides a newly mapped room when planning or previewing a class', async () => {
  const { env } = setup();
  const cookie = await signIn(env);
  const plan = async (venue, field) => {
    const body = {
      home: { stops: ['PGP'] },
      [field]: [{ day: 4, arriveByMin: 660, endMin: 720, to: 'COM3', venue, label: 'CS2030 @ EC' }],
    };
    await call(env, '/api/me/profile', { method: 'PUT', cookie, body });
    const saved = await (await call(env, '/api/me/profile', { cookie })).json();
    const next = await (await call(env, '/api/me/next', { cookie })).json();
    return [next.leave, upcomingClass(saved, Date.parse('2026-08-27T01:00:00Z'), false, (x) => x)?.where];
  };
  for (const field of ['trips', 'manual']) {
    const expected = await plan('', field);
    assert.ok(expected[0]);
    assert.match(expected[1], /COM3/);
    assert.deepEqual(await plan('EC-02-12', field), expected);
  }
});

test('saving a held automatic stop alongside an identical lesson with an override refreshes only the default', () => {
  const old = { day: 4, arriveByMin: 660, to: 'UHALL', label: 'MA1100 @ LT21', venue: 'LT21' };
  const saved = { trips: [old, { ...old, to: 'COM3', chosenStop: true }] };
  const next = structuredClone(saved);
  rememberStops(next, saved);
  assert.deepEqual(next.trips, [{ ...old, to: 'S17' }, saved.trips[1]]);
});

test('an explicit stop matching the current mapping survives a lost save reply', async () => {
  const { env } = setup();
  const cookie = await signIn(env);
  const trip = { day: 4, arriveByMin: 660, to: 'S17', chosenStop: true, label: 'MA1100 @ LT21', venue: 'LT21' };
  await call(env, '/api/me/profile', { method: 'PUT', cookie, body: { trips: [trip] } });
  const saved = await (await call(env, '/api/me/profile', { cookie })).json();
  assert.deepEqual(saved.trips, [trip]);
});

test('a stale automatic stop is refreshed before an unrelated profile save', async () => {
  const { env } = setup();
  const cookie = await signIn(env);
  const old = { day: 4, arriveByMin: 660, to: 'UHALL', label: 'MA1100 @ LT21', venue: 'LT21' };
  const reply = profileReply({ trips: [old, { ...old, to: 'COM3', chosenStop: true }] });
  assert.deepEqual(
    reply.trips.map((t) => t.to),
    ['S17', 'COM3'],
  );
  const saved = await (await call(env, '/api/me/profile', { method: 'PUT', cookie, body: { ...reply, lang: 'zh' } })).json();
  assert.deepEqual(
    saved.trips.map((t) => t.chosenStop),
    [undefined, true],
  );
});

test('saving a held timetable after a mapping change keeps an automatic stop automatic', async () => {
  const { env, db } = setup();
  const cookie = await signIn(env);
  const trip = { day: 4, arriveByMin: 660, to: 'UHALL', label: 'MA1100 @ LT21', venue: 'LT21' };
  const first = await call(env, '/api/me/profile', { method: 'PUT', cookie, body: { trips: [trip] } });
  const held = { trips: [trip] };
  db._db.prepare('UPDATE profiles SET json = ?').run(JSON.stringify(held));
  const saved = await (
    await call(env, '/api/me/profile', { method: 'PUT', cookie, ifMatch: first.headers.get('etag'), body: { ...held, lang: 'zh' } })
  ).json();
  assert.deepEqual([saved.trips[0].to, saved.trips[0].chosenStop], ['S17', undefined]);
});

test('an explicit stop choice can restore the old automatic stop after a mapping change', async () => {
  const { env, db } = setup();
  const cookie = await signIn(env);
  const trip = { day: 4, arriveByMin: 660, to: 'UHALL', label: 'MA1100 @ LT21', venue: 'LT21' };
  await call(env, '/api/me/profile', { method: 'PUT', cookie, body: { trips: [trip] } });
  db._db.prepare('UPDATE profiles SET json = ?').run(JSON.stringify({ trips: [trip] }));
  const current = await (await call(env, '/api/me/profile', { cookie })).json();
  assert.equal(current.trips[0].to, 'S17');
  current.trips[0] = { ...trip, chosenStop: true };
  await call(env, '/api/me/profile', { method: 'PUT', cookie, body: current });
  const saved = await (await call(env, '/api/me/profile', { cookie })).json();
  assert.deepEqual([saved.trips[0].to, saved.trips[0].chosenStop], ['UHALL', true]);
});

test('import: mapped date ranges keep separate choices, a shared changed end and all skipped weeks', async () => {
  const { env } = setup();
  const cookie = await signIn(env);
  const course = lessonAt('EC-02-12');
  const [first] = course.semesterData[0].timetable;
  const last = { ...first, weeks: [7] };
  course.semesterData[0].timetable.push(last);
  withNusmods({ CS2030: course });
  const { profile } = await importing(env, cookie);
  const save = async (body) => assert.equal((await call(env, '/api/me/profile', { method: 'PUT', cookie, body })).status, 200);
  profile.trips[1].to = 'COM3';
  await save(profile);
  const stops = async () => (await importing(env, cookie)).profile.trips.map((t) => [t.weeks, t.to, t.endMin]);
  assert.deepEqual(await stops(), [
    [[7], 'COM3', 720],
    [[3, 4, 5], 'UTOWN', 720],
  ]);
  first.endTime = last.endTime = '1300';
  assert.deepEqual(await stops(), [
    [[7], 'COM3', 780],
    [[3, 4, 5], 'UTOWN', 780],
  ]);
  profile.trips[0].to = 'COM3';
  await save(profile);
  assert.deepEqual(await stops(), [
    [[3, 4, 5], 'COM3', 780],
    [[7], 'COM3', 780],
  ]);
  await save({ ...profile, trips: [], manual: profile.trips });
  const prior = (await importing(env, cookie)).profile;
  assert.deepEqual(prior.trips, []);
  assert.deepEqual(
    prior.manual.map((t) => t.endMin),
    [780, 780],
  );
  const skipped = { module: 'CS2030', day: 1, arriveByMin: 600, endMin: 780, venue: first.venue, skipped: true };
  await save({ ...profile, trips: [], unresolved: [skipped] });
  assert.deepEqual((await importing(env, cookie)).profile.unresolved, [{ ...skipped, weeks: [3, 4, 5, 7] }]);
});

test('profile: reject malformed unresolved lessons without replacing saved entries', async () => {
  const { env } = setup();
  const cookie = await signIn(env);
  const row = { module: 'CS2030', day: 3, arriveByMin: 600, venue: 'DUKENUS' };
  for (const unresolved of [
    true,
    [null],
    [{ ...row, day: -1 }],
    [{ ...row, endMin: 599 }],
    [{ ...row, skipped: 'yes' }],
    Array(101).fill(row),
  ]) {
    const res = await call(env, '/api/me/profile', { method: 'PUT', cookie, body: { unresolved } });
    assert.equal(res.status, 400);
  }
});

test('import: a class placed by hand is not asked about again, and takes its new end time', async () => {
  const { env } = setup();
  const cookie = await signIn(env);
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
  const { env } = setup();
  const cookie = await signIn(env);
  const placed = { day: 1, arriveByMin: 600, endMin: 660, to: 'COM3', label: 'CS2030 @ NOWHERE', venue: 'NOWHERE-01' };
  const [shorter, longer] = ['1100', '1200'].map((end) => lessonAt('NOWHERE-01', end).semesterData[0].timetable[0]);
  await call(env, '/api/me/profile', { method: 'PUT', cookie, body: { manual: [placed] } });
  withNusmods({ CS2030: { semesterData: [{ semester: 1, timetable: [longer, shorter] }] } });
  const r = await importing(env, cookie);
  assert.deepEqual([r.unresolved.map((u) => u.endMin), r.profile.manual], [[720], [placed]]);
});

test('import: a changed end is carried only when one lesson and one placed class are left to match, in any order', async () => {
  const { env } = setup();
  const cookie = await signIn(env);
  const until = (endMin, to = 'COM3') => ({ day: 1, arriveByMin: 600, endMin, to, label: 'CS2030 @ NOWHERE', venue: 'NOWHERE-01' });
  const lesson = (end) => lessonAt('NOWHERE-01', end).semesterData[0].timetable[0];
  for (const [ends, placed, asked, kept] of [
    [['1130', '1230'], [until(720)], [690, 750], [until(720)]],
    [['1230', '1130'], [until(720)], [690, 750], [until(720)]],
    [['1230'], [until(690), until(720, 'KV')], [750], [until(690), until(720, 'KV')]],
    [['1230'], [until(720), until(720, 'KV')], [750], [until(720), until(720, 'KV')]],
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
  const { env } = setup();
  const cookie = await signIn(env);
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
  const { env } = setup();
  const cookie = await signIn(env);
  withNusmods({ CS2030: lessonAt('COM3-0120') });
  const now = await importing(env, cookie);
  assert.deepEqual([now.needsReimport, now.reimportReason], [false, null]);
  installGlobals(makeFetch(), Date.parse('2026-12-28T02:00:00Z'));
  withNusmods({ CS2030: lessonAt('COM3-0120') });
  const late = await signIn(env);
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
