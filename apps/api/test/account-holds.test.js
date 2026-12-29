import test from 'node:test';
import assert from 'node:assert/strict';

import { makeCtx } from './_stubs.mjs';
import { world } from './_form.mjs';
import { BASE, WATCH, cookieOf, naming, userOf } from './_caller.mjs';
import worker from '../src/index.ts';
import { hashToken } from '../src/accounts/accounts.ts';
import { ACCOUNT_OPERATIONS, ROUTE_POLICIES, isOwn } from '../src/routes.ts';

async function browserAccount() {
  const w = world();
  const cookie = cookieOf(await w.post('/api/auth/anon/web', {}));
  const id = await userOf(w.env, cookie);
  const { key } = await (await w.post('/api/me/keys', { name: 'script' }, { cookie })).json();
  return { w, id, own: { cookie }, apiKey: key };
}

test('a pairing code asked for just before the session ends, and written just after, is not made', async () => {
  const { w, id, own } = await browserAccount();
  const { prepare } = w.env.DB;
  let ended = null;
  w.env.DB.prepare = (text) => {
    if (/INSERT INTO pair_codes/.test(text) && !ended) {
      w.env.DB.prepare = prepare;
      ended = w.db._db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
    }
    return prepare.call(w.env.DB, text);
  };
  const res = await w.post('/api/me/pair-code', {}, own);
  assert.ok(ended);
  assert.equal(res.status, 401);
  assert.deepEqual(Object.keys(await res.json()), ['error']);
  assert.equal(w.row('SELECT COUNT(*) AS n FROM pair_codes WHERE user_id = ?', id).n, 0);
});

const ASKED = {
  '/api/arrivals': 'stop=KR-MRT',
  '/api/buses': 'svc=D2',
  '/api/line': 'svc=D2',
};
const SETUP = { home: { stops: ['PGP'] }, places: [{ key: 'mrt', label: 'PLANTED', to: 'KR-MRT' }] };

test('an API key made on an account opens nothing of it', async () => {
  const { w, own, apiKey } = await browserAccount();
  w.db._db.prepare("INSERT INTO users (id, created, last_seen) VALUES ('stranger', 0, 0)").run();
  w.db._db
    .prepare("INSERT INTO api_keys (id, user_id, key_hash, name, hint, created) VALUES ('s', 'stranger', ?, 's', 's', 0)")
    .run(await hashToken('tk_stranger'));
  const kept = () =>
    ['users', 'profiles', 'sessions', 'pair_codes', 'trip_days', 'trip_outcomes', 'trip_prefs', 'feedback'].map((t) =>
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
  assert.equal((await send('PUT', '/api/me/profile', own, SETUP)).status, 200);
  const sentAs = (key) => [{ 'x-api-key': key }, { authorization: `Bearer ${key}` }];
  const personal = [
    ...ACCOUNT_OPERATIONS.filter((o) => isOwn(o.operation)).map((o) => [o.method, o.path.replace('{id}', 'k'), {}]),
    ['PUT', '/api/me/profile', SETUP],
    ['POST', '/api/me/keys', { name: 'more' }],
  ];
  const before = kept();
  for (const headers of sentAs(apiKey)) {
    for (const [method, path, body] of personal) assert.equal((await send(method, path, headers, body)).status, 401, path);
    for (const path of ['/api/pair', '/api/pair/check'])
      assert.equal((await send('POST', path, { ...headers, ...WATCH }, { code: 'ABCDEF', name: 'x' })).status, 400, path);
    assert.equal((await send('POST', '/api/auth/logout', headers, {})).status, 200);
  }
  assert.deepEqual(kept(), before, 'nothing is changed');
  for (const [route, { keyed }] of ROUTE_POLICIES) {
    if (!keyed) continue;
    const path = `${route}?${ASKED[route] ?? ''}`;
    const [mine, other] = await Promise.all(
      [apiKey, 'tk_stranger'].map(async (key) => {
        const res = await send('GET', path, { 'x-api-key': key });
        assert.equal(res.status, 200, path);
        return res.text();
      }),
    );
    assert.equal(mine, other, path);
    assert.doesNotMatch(mine, /PLANTED/, path);
  }
});

test('every table that holds something of an account’s is one this file has thought about', () => {
  const w = world();
  const tables = w.db._db
    .prepare(
      "SELECT m.name FROM sqlite_master m JOIN pragma_table_info(m.name) c WHERE m.type = 'table' AND c.name = 'user_id' ORDER BY m.name",
    )
    .all()
    .map((r) => r.name);
  const opens = ['api_keys', 'pair_codes', 'sessions'];
  const holds = ['feedback', 'profiles', 'trip_days', 'trip_outcomes', 'trip_prefs'];
  assert.deepEqual(tables, [...opens, ...holds].toSorted());
});
