import test from 'node:test';
import assert from 'node:assert/strict';

import { accountOf } from './_caller.mjs';
import { KNOWN, cookieOf, world } from './_form.mjs';
import { ACCOUNT_HEADER } from '../src/accounts/accounts.ts';

const MERGE = '/api/auth/app/merge';
const HOME = { account: 'KR-MRT', device: 'COM3' };
const OTHER = { account: 'device', device: 'account' };
const NOT_ANONYMOUS = [400, { error: 'that token is not an anonymous account' }];

async function choosing() {
  const w = world();
  const cleared = [];
  w.env.TRIPS = {
    idFromName: (id) => id,
    get: (id) => ({
      fetch: async (url) => {
        if (new URL(url).pathname === '/clear') cleared.push(id);
        return Response.json({});
      },
    }),
  };
  const setup = (id, stop) =>
    w.db._db
      .prepare('INSERT INTO profiles (user_id, json, updated) VALUES (?, ?, 1)')
      .run(id, JSON.stringify({ home: { stops: [stop], label: stop } }));
  const signIn = async (email) => {
    const asked = await (await w.post('/api/auth/app/start', { email, name: 'x' })).json();
    return (await (await w.post('/api/auth/app/code', { ...asked, code: w.email.lastCode() })).json()).token;
  };
  const anonymous = async () => (await (await w.post('/api/auth/anon', {})).json()).token;

  const anon = await anonymous();
  const device = w.row('SELECT id FROM users WHERE email IS NULL').id;
  setup(device, HOME.device);
  setup('known', HOME.account);
  const token = await signIn(KNOWN);
  const answer = async (keep, { as = token, of = anon } = {}) => {
    const res = await w.post(MERGE, { anon: of, keep }, { headers: { authorization: `Bearer ${as}` } });
    return [res.status, await res.json()];
  };
  const home = () => JSON.parse(w.row("SELECT json FROM profiles WHERE user_id = 'known'").json).home.stops[0];
  const slowly = (keep) => {
    const { batch } = w.env.DB;
    const reached = Promise.withResolvers();
    const go = Promise.withResolvers();
    w.env.DB.batch = async (list) => {
      if (!list.some((s) => s.sql.startsWith('DELETE FROM users'))) return batch(list);
      w.env.DB.batch = batch;
      reached.resolve();
      await go.promise;
      return batch(list);
    };
    const landed = answer(keep);
    return { reached: reached.promise, land: () => (go.resolve(), landed) };
  };
  return { ...w, cleared, device, anon, token, signIn, anonymous, answer, home, slowly };
}

const kept = ([status, { ok, profile }]) => [status, ok, profile?.home?.stops?.[0]];

for (const late of ['device', 'account']) {
  const chosen = OTHER[late];

  test(`keep: '${late}' given up on, and landing after keep: '${chosen}' was answered, changes nothing`, async () => {
    const w = await choosing();
    const first = w.slowly(late);
    await first.reached;
    assert.deepEqual(kept(await w.answer(chosen)), [200, true, HOME[chosen]]);
    assert.deepEqual(await first.land(), NOT_ANONYMOUS);
    assert.equal(w.home(), HOME[chosen]);
    assert.deepEqual(w.cleared, [w.device]);
  });

  test(`keep: '${late}' given up on, and landing while the same answer is asked again, is one answer`, async () => {
    const w = await choosing();
    const first = w.slowly(late);
    await first.reached;
    const again = await w.answer(late);
    assert.deepEqual(kept(again), [200, true, HOME[late]]);
    assert.deepEqual(await first.land(), again);
    assert.deepEqual([w.home(), w.cleared], [HOME[late], [w.device]]);
  });

  test(`keep: '${late}', once it has landed, is answered the same when it is repeated, and the other answer changes nothing`, async () => {
    const w = await choosing();
    const first = await w.answer(late);
    assert.deepEqual(kept(first), [200, true, HOME[late]]);
    for (let i = 0; i < 3; i++) {
      assert.deepEqual(await w.answer(late), first);
      assert.deepEqual(await w.answer(chosen), NOT_ANONYMOUS);
    }
    assert.deepEqual([w.home(), w.cleared], [HOME[late], [w.device]]);
  });

  test(`a repeat of keep: '${late}' leaves what was saved since alone, and says what that is`, async () => {
    const w = await choosing();
    await w.answer(late);
    w.db._db
      .prepare("UPDATE profiles SET json = ?, updated = 9 WHERE user_id = 'known'")
      .run(JSON.stringify({ home: { stops: ['UTOWN'] } }));
    assert.deepEqual(kept(await w.answer(late)), [200, true, 'UTOWN']);
    assert.equal(w.row("SELECT updated FROM profiles WHERE user_id = 'known'").updated, 9);
  });

  test(`a repeat of keep: '${late}' says nothing to anyone who does not hold both tokens`, async () => {
    const w = await choosing();
    const stranger = await w.signIn('stranger@example.com');
    const another = await w.anonymous();
    await w.answer(late);
    assert.deepEqual(await w.answer(late, { as: stranger }), NOT_ANONYMOUS, 'the device’s token alone');
    assert.deepEqual(await w.answer(late, { of: 'nope' }), NOT_ANONYMOUS, 'the account’s token alone');
    assert.deepEqual(await w.answer(late, { of: w.token }), NOT_ANONYMOUS, 'the account’s token twice');
    for (const as of [w.anon, 'nope']) assert.equal((await w.answer(late, { as }))[0], 401);
    const theirs = await w.answer('account', { as: stranger, of: another });
    assert.equal(theirs[0], 200, 'another device of their own still joins');
    assert.equal(w.home(), HOME[late]);
  });
}

test('an answer that lands after the account was deleted joins nothing and removes nothing', async () => {
  const w = await choosing();
  const first = w.slowly('device');
  await first.reached;
  w.db._db.exec("DELETE FROM users WHERE id = 'known'");
  assert.deepEqual(await first.land(), NOT_ANONYMOUS);
  assert.deepEqual([w.row('SELECT id FROM users').id, w.cleared], [w.device, []]);
});

test('what was answered is kept with the session that gave it, as a hash of the old token, and goes with it', async () => {
  const w = await choosing();
  await w.answer('device');
  assert.match(w.row('SELECT joined FROM sessions WHERE joined IS NOT NULL').joined, /^device:[0-9a-f]{64}$/);
  await w.post('/api/auth/logout', {}, { headers: { authorization: `Bearer ${w.token}` } });
  assert.equal(w.row('SELECT joined FROM sessions WHERE joined IS NOT NULL'), undefined);
});

test('an answer that lands after its session was ended joins nothing and removes nothing', async () => {
  const w = await choosing();
  const first = w.slowly('device');
  await first.reached;
  w.db._db.exec("DELETE FROM sessions WHERE user_id = 'known'");
  assert.deepEqual(await first.land(), NOT_ANONYMOUS);
  assert.deepEqual([w.home(), w.row('SELECT COUNT(*) AS n FROM users').n, w.cleared], [HOME.account, 2, []]);
});

async function choosingInABrowser() {
  const w = await choosing();
  w.later(120_000);
  await w.login(KNOWN);
  const cookie = cookieOf(await w.post('/api/auth/code', { email: KNOWN, code: w.email.lastCode() }));
  assert.ok(cookie);
  const everything = () => ['users', 'sessions', 'profiles'].map((t) => w.db._db.prepare(`SELECT * FROM ${t}`).all());
  return { ...w, cookie, everything };
}

for (const keep of ['device', 'account'])
  test(`keep: '${keep}' signed in by the cookie is refused, whatever account it names, and changes nothing`, async () => {
    const w = await choosingInABrowser();
    const mine = await accountOf(w.env, w.cookie);
    const before = w.everything();
    for (const [what, headers] of [
      ['its own account', { [ACCOUNT_HEADER]: mine }],
      ['no account', { [ACCOUNT_HEADER]: null }],
      ['another account', { [ACCOUNT_HEADER]: 'another' }],
      ['its own account, beside an empty bearer token', { [ACCOUNT_HEADER]: mine, authorization: 'Bearer ' }],
      ['its own account, beside another kind of authorization', { [ACCOUNT_HEADER]: mine, authorization: 'Basic eDp5' }],
    ]) {
      const res = await w.post(MERGE, { anon: w.anon, keep }, { cookie: w.cookie, headers });
      assert.deepEqual([res.status, await res.json()], [401, { error: 'sign in first' }], what);
    }
    assert.deepEqual(w.everything(), before);
    assert.deepEqual(w.cleared, []);
    assert.deepEqual(kept(await w.answer(keep)), [200, true, HOME[keep]], 'the app can still answer');
  });

test('a bearer token is the session even beside a cookie', async () => {
  const w = await choosingInABrowser();
  const merge = async (token) => {
    const headers = { authorization: `Bearer ${token}` };
    const res = await w.post(MERGE, { anon: w.anon, keep: 'device' }, { cookie: w.cookie, headers });
    return [res.status, await res.json()];
  };
  assert.equal((await merge('nope'))[0], 401);
  assert.equal(w.home(), HOME.account);
  assert.deepEqual(kept(await merge(w.token)), [200, true, HOME.device]);
});
