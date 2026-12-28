import test from 'node:test';
import assert from 'node:assert/strict';

import { makeCtx } from './_stubs.mjs';
import { BASE, KNOWN, cookieOf, world } from './_form.mjs';
import { naming } from './_caller.mjs';
import worker from '../src/index.ts';
import { hashToken } from '../src/accounts/accounts.ts';
import { ACCOUNT_OPERATIONS, ROUTE_POLICIES, isOwn } from '../src/routes.ts';

const NEW = 'newcomer@u.nus.edu';
const WATCH = { 'x-terminus-client': 'ios-watch/3.13.0' };
const as = (token) => ({ headers: { authorization: `Bearer ${token}` } });

async function heldBefore(by) {
  const w = world();
  const ask = async (...a) => (await w.post(...a)).json();
  const opened = by === 'app' ? await ask('/api/auth/anon', { name: 'Pixel' }) : null;
  const cookie = opened ? null : cookieOf(await w.post('/api/auth/anon/web', {}));
  const own = opened ? as(opened.token) : { cookie };
  const { id } = w.row('SELECT id FROM users WHERE email IS NULL');
  const pairCode = async () => (await ask('/api/me/pair-code', {}, own)).code;
  const pair = (code, headers) => w.post('/api/pair', { code, name: 'x' }, { headers });

  const watch = (await (await pair(await pairCode(), WATCH)).json()).token;
  assert.ok(watch);
  w.db._db.prepare("UPDATE sessions SET push_token = 'push' WHERE user_id = ?").run(id);
  const key = 'tk_held';
  if (by === 'app')
    w.db._db
      .prepare("INSERT INTO api_keys (id, user_id, key_hash, name, hint, created) VALUES ('k', ?, ?, 'k', 'k', 0)")
      .run(id, await hashToken(key));
  const apiKey = by === 'app' ? key : (await ask('/api/me/keys', { name: 'script' }, own)).key;
  assert.equal(await usesKey(w, apiKey), true);

  const start = (email, more) => ask('/api/auth/app/start', { email, name: 'Other' }, { ip: '10.2.0.1', ...more });
  const elsewhere = await start('other@u.nus.edu', own);
  const elsewhereCode = w.email.lastCode();
  const collected = await start(NEW);
  w.db._db.prepare("UPDATE login_requests SET status = 'approved', created = 0 WHERE id = ?").run(collected.request);
  return { w, id, own, cookie, watch, apiKey, elsewhere, elsewhereCode, collected, pairCode, pair, ask };
}

const usesKey = async (w, key) =>
  (await worker.fetch(new Request(`${BASE}/api/next`, { headers: { 'x-api-key': key } }), w.env, makeCtx())).status === 200;

async function addEmail(h, by) {
  const { w } = h;
  if (by === 'app') {
    const asked = await h.ask('/api/auth/app/start', { email: NEW, name: 'Pixel' }, h.own);
    const done = await h.ask('/api/auth/app/code', { ...asked, code: w.email.lastCode() });
    assert.equal(done.outcome, 'added-email');
    return as(done.token);
  }
  await w.login(NEW, { cookie: h.cookie });
  const done =
    by === 'code'
      ? await w.post('/api/auth/code', { email: NEW, code: w.email.lastCode() }, { cookie: h.cookie })
      : await w.post('/auth/verify', null, { cookie: h.cookie, form: { t: w.email.lastToken() } });
  return { cookie: cookieOf(done) };
}

for (const by of ['code', 'link', 'app'])
  test(`an email added by the ${by}: nothing made on the account before it opens it any more`, async (t) => {
    const h = await heldBefore(by);
    const { w } = h;
    w.db._db.exec('DELETE FROM inbox_mail');
    const now = await addEmail(h, by);
    assert.equal(w.row('SELECT id FROM users WHERE email = ?', NEW).id, h.id, 'the same account');
    const me = (who) => w.post('/api/me/pair-code', {}, who).then((r) => r.status);

    await t.test('the sign-in that added it works', async () => assert.equal(await me(now), 200));
    await t.test('its earlier session', async () => assert.equal(await me(h.own), 401));
    await t.test('a watch paired to it, and every push address', async () => {
      assert.equal(await me(as(h.watch)), 401);
      assert.equal(w.row('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ? AND push_token IS NOT NULL', h.id).n, 0);
    });
    await t.test('an API key stays, for the routes that say nothing of the account', async () =>
      assert.equal(await usesKey(w, h.apiKey), true),
    );
    await t.test('an app sign-in to the email, confirmed and not collected', async () =>
      assert.equal((await h.ask('/api/auth/app/poll', h.collected)).status, 'expired'),
    );
    await t.test('an app sign-in to another email, asked for by the account', async () => {
      const done = await h.ask('/api/auth/app/code', { ...h.elsewhere, code: h.elsewhereCode });
      assert.deepEqual([done.outcome, done.email], ['created', 'other@u.nus.edu']);
      assert.notEqual(w.row("SELECT id FROM users WHERE email = 'other@u.nus.edu'").id, h.id);
    });
    await t.test('its old token, as an account to fold into another', async () => {
      const token = h.cookie?.split('=')[1] ?? h.own.headers.authorization.slice(7);
      const other = as((await h.ask('/api/auth/anon', { name: 'y' })).token);
      assert.equal((await w.post('/api/auth/app/merge', { anon: token, keep: 'device' }, other)).status, 400);
    });
  });

for (const by of ['code', 'link', 'app'])
  test(`an email added by the ${by}: a pairing code made before it opens the account to no one`, async () => {
    const h = await heldBefore(by);
    const code = await h.pairCode();
    h.w.db._db.exec('DELETE FROM inbox_mail');
    await addEmail(h, by);
    for (const headers of [{}, WATCH]) assert.equal((await h.pair(code, headers)).status, 400);
    assert.equal(h.w.row('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?', h.id).n, 1);
  });

test('a wrong code takes nothing from the account it was typed on', async () => {
  const h = await heldBefore('code');
  await h.w.login(NEW, { cookie: h.cookie });
  const code = await h.pairCode();
  assert.equal((await h.w.post('/api/auth/code', { email: NEW, code: '222222' }, { cookie: h.cookie })).status, 400);
  assert.equal(await usesKey(h.w, h.apiKey), true);
  assert.equal((await h.pair(code, WATCH)).status, 200);
});

test('an app sign-in to the email still waiting for its code is left: it opens only from the inbox', async () => {
  const h = await heldBefore('code');
  h.w.db._db.prepare("UPDATE login_requests SET status = 'pending' WHERE id = ?").run(h.collected.request);
  await addEmail(h, 'code');
  assert.equal((await h.ask('/api/auth/app/poll', h.collected)).status, 'pending');
});

test('a pairing code asked for just before the email is added, and written just after, is not made', async () => {
  const h = await heldBefore('code');
  const { w } = h;
  await w.login(NEW, { cookie: h.cookie });
  const { prepare } = w.env.DB;
  let added = null;
  w.env.DB.prepare = (text) => {
    if (/INSERT INTO pair_codes/.test(text) && !added) {
      w.env.DB.prepare = prepare;
      w.db._db.prepare('UPDATE users SET email = ? WHERE id = ?').run(NEW, h.id);
      added = w.db._db.prepare('DELETE FROM sessions WHERE user_id = ?').run(h.id);
    }
    return prepare.call(w.env.DB, text);
  };
  const res = await w.post('/api/me/pair-code', {}, h.own);
  assert.ok(added);
  assert.equal(res.status, 401);
  assert.deepEqual(Object.keys(await res.json()), ['error']);
  assert.equal(w.row('SELECT COUNT(*) AS n FROM pair_codes WHERE user_id = ?', h.id).n, 0);
});

const ASKED = {
  '/api/next': 'from=KR-MRT&to=COM3',
  '/api/trip': 'from=KR-MRT&to=COM3',
  '/api/arrivals': 'stop=KR-MRT',
  '/api/buses': 'svc=D2',
  '/api/line': 'svc=D2',
};
const SETUP = { home: { stops: ['PGP'] }, places: [{ key: 'mrt', label: 'PLANTED', to: 'KR-MRT' }] };

test('an API key made on an account opens nothing of it, before or after an email is added', async () => {
  const h = await heldBefore('code');
  const { w } = h;
  w.db._db.prepare("INSERT INTO users (id, email, created, last_seen) VALUES ('stranger', NULL, 0, 0)").run();
  w.db._db
    .prepare("INSERT INTO api_keys (id, user_id, key_hash, name, hint, created) VALUES ('s', 'stranger', ?, 's', 's', 0)")
    .run(await hashToken('tk_stranger'));
  const waiting = await h.ask('/api/auth/anon', { name: 'z' });
  const kept = () =>
    ['users', 'profiles', 'sessions', 'pair_codes', 'login_requests', 'trip_days', 'trip_outcomes', 'trip_prefs', 'feedback'].map((t) =>
      w.db._db.prepare(`SELECT * FROM ${t}`).all(),
    );
  const send = async (method, path, headers, body) => {
    w.later(0);
    return worker.fetch(
      new Request(BASE + path, {
        method,
        headers: await naming(w.env, { 'content-type': 'application/json', ...headers }),
        body: method === 'GET' ? undefined : JSON.stringify(body),
      }),
      w.env,
      makeCtx(),
    );
  };
  assert.equal((await send('PUT', '/api/me/profile', h.own, SETUP)).status, 200);
  const sentAs = (key) => [{ 'x-api-key': key }, { authorization: `Bearer ${key}` }];
  const personal = [
    ...ACCOUNT_OPERATIONS.filter((o) => isOwn(o.operation)).map((o) => [o.method, o.path.replace('{id}', 'k'), {}]),
    ['PUT', '/api/me/profile', SETUP],
    ['POST', '/api/me/keys', { name: 'more' }],
    ['POST', '/api/auth/app/merge', { anon: waiting.token, keep: 'device' }],
  ];
  const opensNothing = async (when) => {
    const before = kept();
    for (const headers of sentAs(h.apiKey)) {
      for (const [method, path, body] of personal) assert.equal((await send(method, path, headers, body)).status, 401, `${when}: ${path}`);
      for (const path of ['/api/pair', '/api/pair/check'])
        assert.equal((await send('POST', path, headers, { code: 'ABCDEF', name: 'x' })).status, 400, `${when}: ${path}`);
      assert.equal((await send('POST', '/api/auth/logout', headers, {})).status, 200);
    }
    assert.deepEqual(kept(), before, `${when}: nothing is changed`);
    for (const [route, { keyed }] of ROUTE_POLICIES) {
      if (!keyed) continue;
      const path = `${route}?${ASKED[route] ?? ''}`;
      const [mine, other] = await Promise.all(
        [h.apiKey, 'tk_stranger'].map(async (key) => {
          const res = await send('GET', path, { 'x-api-key': key });
          assert.equal(res.status, 200, path);
          return res.text();
        }),
      );
      assert.equal(mine, other, `${when}: ${path}`);
      assert.doesNotMatch(mine, /PLANTED|newcomer/, `${when}: ${path}`);
    }
  };
  await opensNothing('before');
  w.db._db.exec('DELETE FROM inbox_mail');
  await addEmail(h, 'code');
  await opensNothing('after');
  w.later(61_000);
  const asked = await (
    await send('POST', '/api/auth/app/start', { authorization: `Bearer ${h.apiKey}` }, { email: 'other2@u.nus.edu', name: 'x' })
  ).json();
  assert.equal(w.row('SELECT anon_user_id FROM login_requests WHERE id = ?', asked.request).anon_user_id, null);
});

test('someone with an account who signs in where another account was started keeps every device of their own', async () => {
  const w = world();
  w.db._db
    .prepare("INSERT INTO sessions (token_hash, user_id, kind, created, last_seen, paired) VALUES ('mine', 'known', 'device', 0, 0, 1)")
    .run();
  w.db._db.prepare("INSERT INTO pair_codes (code, user_id, expires) VALUES ('ABCDEF', 'known', 9e15)").run();
  const cookie = cookieOf(await w.post('/api/auth/anon/web', {}));
  await w.login(KNOWN, { cookie });
  assert.equal((await w.post('/api/auth/code', { email: KNOWN, code: w.email.lastCode() }, { cookie })).status, 200);
  assert.ok(w.row("SELECT 1 FROM sessions WHERE token_hash = 'mine'"));
  assert.ok(w.row("SELECT 1 FROM pair_codes WHERE code = 'ABCDEF'"));
});

test('every table that holds something of an account’s is one this file has thought about', () => {
  const w = world();
  const tables = w.db._db
    .prepare(
      "SELECT m.name FROM sqlite_master m JOIN pragma_table_info(m.name) c WHERE m.type = 'table' AND c.name IN ('user_id', 'anon_user_id') ORDER BY m.name",
    )
    .all()
    .map((r) => r.name);
  const opens = ['api_keys', 'login_requests', 'pair_codes', 'sessions'];
  const holds = ['feedback', 'profiles', 'trip_days', 'trip_outcomes', 'trip_prefs'];
  assert.deepEqual(tables, [...opens, ...holds].toSorted());
});
