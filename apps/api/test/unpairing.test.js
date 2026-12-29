import test from 'node:test';
import assert from 'node:assert/strict';

import { makeCtx } from './_stubs.mjs';
import {
  ANDROID,
  BASE,
  IPHONE,
  MAC,
  codeFrom,
  cookieFor,
  cookieOf,
  joinInBrowser,
  joinWith,
  pairWatch,
  redeem,
  redeemInBrowser,
  startOn,
  userOf,
} from './_caller.mjs';
import { DAY, devicesOf, idOf, overlapping, status, withWatch, world } from './_setups.mjs';
import worker from '../src/index.ts';

const unpair = (w, by) => w.ask('/api/auth/logout', by, 'POST');

test('unpairing one of several devices ends that one and leaves the setup to the rest', async () => {
  const w = world();
  const phone = { token: await startOn(w.env) };
  const browser = { cookie: await joinInBrowser(w.env, phone) };
  const { status: said, cookie, body } = await unpair(w, browser);
  assert.deepEqual([said, body], [200, { ok: true }]);
  assert.match(cookie, /Max-Age=0/);
  assert.equal(await status(w, browser), 401);
  assert.equal((await w.ask('/api/me', phone)).body.devices, 1);
  assert.deepEqual([w.users().length, w.cleared], [1, []]);
});

const replace = (w, by) => w.ask('/api/auth/logout?replaced=1', by, 'POST');

test('only an explicit replacement can retire the last device, its trip and any Watch', async () => {
  for (const start of [async (w) => ({ token: await startOn(w.env) }), async (w) => ({ cookie: await cookieFor(w.env) })]) {
    const w = world();
    const first = await start(w);
    const [user] = w.users();
    const phone = { token: await joinWith(w.env, first, IPHONE, 'iPhone') };
    const watch = { token: await pairWatch(w.env, phone) };
    await w.ask('/api/me/profile', phone, 'PUT', { gapHours: 3 });
    await unpair(w, first);
    assert.deepEqual(w.users(), [user], 'one device is left');
    assert.equal(await status(w, watch), 200);
    assert.equal((await unpair(w, phone)).status, 409);
    assert.equal(await status(w, watch), 200);
    await replace(w, phone);
    assert.deepEqual(w.everything(), [[], [], [], []]);
    assert.deepEqual(w.cleared, [user]);
    assert.equal(await status(w, watch), 401, 'a Watch never keeps a setup');
  }
});

test('an expired device does not keep a setup', async () => {
  const w = world();
  const phone = { token: await startOn(w.env) };
  await joinWith(w.env, phone, MAC, 'MacBook');
  await joinInBrowser(w.env, phone);
  w.db._db.prepare("UPDATE sessions SET last_seen = last_seen - ? WHERE name = 'MacBook'").run(151 * DAY);
  w.db.exec("UPDATE sessions SET expires = 1 WHERE kind = 'web'");
  assert.equal((await unpair(w, phone)).status, 409);
  assert.equal(await status(w, phone), 200);
  await replace(w, phone);
  assert.deepEqual(w.users(), []);
});

test('two ordinary unpairs at once leave one working device', async () => {
  const w = world();
  const phone = { token: await startOn(w.env) };
  const [user] = w.users();
  const mac = { token: await joinWith(w.env, phone, MAC, 'MacBook') };
  const got = await overlapping(w, [() => unpair(w, phone), () => unpair(w, mac)]);
  assert.deepEqual(got.map((r) => r.status).toSorted(), [200, 409]);
  assert.deepEqual([await status(w, phone), await status(w, mac)].toSorted(), [200, 401]);
  assert.deepEqual(w.users(), [user]);
  assert.deepEqual(w.cleared, []);
});

test('a Watch that leaves goes alone', async () => {
  const w = world();
  const { phone, watch } = await withWatch(w.env);
  assert.equal((await unpair(w, watch)).status, 200);
  assert.equal(await status(w, watch), 401);
  assert.equal(await status(w, phone), 200);

  const other = { token: await pairWatch(w.env, phone) };
  w.db.exec('UPDATE sessions SET last_seen = 0 WHERE phone IS NULL');
  await unpair(w, other);
  assert.equal(w.users().length, 1, 'nor does it end a setup whose phone has expired');
});

test('any device can remove any other, and an iPhone’s Watches go with it', async () => {
  const w = world();
  const { phone, watch } = await withWatch(w.env);
  const browser = { cookie: await joinInBrowser(w.env, phone) };
  const mac = { token: await joinWith(w.env, browser, MAC, 'MacBook') };
  const others = { token: await joinWith(w.env, browser, IPHONE, 'Second iPhone') };
  const kept = { token: await pairWatch(w.env, others, 'Its Watch') };
  assert.equal((await w.ask(`/api/me/devices/${await idOf(w, phone)}`, browser, 'DELETE')).status, 200);
  assert.deepEqual([await status(w, phone), await status(w, watch)], [401, 401]);
  assert.equal((await w.ask(`/api/me/devices/${await idOf(w, browser)}`, mac, 'DELETE')).status, 200);
  assert.equal(await status(w, browser), 401);
  assert.deepEqual(
    (await devicesOf(w, mac)).map((d) => d.name),
    ['MacBook', 'Second iPhone', 'Its Watch'],
  );
  assert.equal((await w.ask(`/api/me/devices/${await idOf(w, kept)}`, mac, 'DELETE')).status, 200, 'a Watch alone too');
  assert.equal(await status(w, others), 200);
});

test('a device does not remove itself from the list, nor another setup’s', async () => {
  const w = world();
  const phone = { token: await startOn(w.env) };
  const stranger = { token: await startOn(w.env, ANDROID, 'Pixel 9') };
  const own = await w.ask(`/api/me/devices/${await idOf(w, phone)}`, phone, 'DELETE');
  assert.deepEqual([own.status, own.body], [400, { error: 'this is the device you are using: unpair it instead' }]);
  for (const id of [await idOf(w, stranger), 'x', '%', '_'.repeat(16)]) {
    const other = await w.ask(`/api/me/devices/${id}`, phone, 'DELETE');
    assert.deepEqual([other.status, other.body], [404, { error: 'no such device' }], id);
  }
  assert.deepEqual([await status(w, phone), await status(w, stranger)], [200, 200]);
});

test('of two devices removing each other at once, one stays', async () => {
  const w = world();
  const phone = { token: await startOn(w.env) };
  const mac = { token: await joinWith(w.env, phone, MAC, 'MacBook') };
  const ids = [await idOf(w, phone), await idOf(w, mac)];
  const got = await overlapping(w, [
    () => w.ask(`/api/me/devices/${ids[1]}`, phone, 'DELETE'),
    () => w.ask(`/api/me/devices/${ids[0]}`, mac, 'DELETE'),
  ]);
  assert.deepEqual(got.map((r) => r.status).toSorted(), [200, 401]);
  assert.deepEqual([await status(w, phone), await status(w, mac)].toSorted(), [200, 401]);
});

test('any device can delete the setup from all of them, one that joined it too', async () => {
  for (const start of [async (w) => ({ token: await startOn(w.env) }), async (w) => ({ cookie: await cookieFor(w.env) })]) {
    const w = world();
    const by = await start(w);
    const [user] = w.users();
    const mac = { token: await joinWith(w.env, by, MAC, 'MacBook') };
    const phone = { token: await joinWith(w.env, by, IPHONE, 'iPhone') };
    const watch = { token: await pairWatch(w.env, phone) };
    const stranger = { token: await startOn(w.env) };
    assert.equal((await w.ask('/api/me', phone, 'DELETE')).status, 200, 'one that joined by code');
    for (const gone of [by, mac, phone, watch]) assert.equal(await status(w, gone), 401);
    assert.equal(await status(w, stranger), 200);
    assert.deepEqual(w.cleared, [user]);
  }
});

test('a Mac can delete the setup only if its write beats the phone removing it', async () => {
  for (const removeFirst of [true, false]) {
    const w = world();
    const phone = { token: await startOn(w.env) };
    const mac = { token: await joinWith(w.env, phone, MAC, 'MacBook') };
    const id = await idOf(w, mac);
    const [user] = w.users();
    const remove = () => w.ask(`/api/me/devices/${id}`, phone, 'DELETE');
    const erase = () => w.ask('/api/me', mac, 'DELETE');
    const [first, second] = removeFirst ? [remove, erase] : [erase, remove];
    const { batch } = w.db;
    let winner;
    w.db.batch = async (statements) => {
      w.db.batch = batch;
      winner = await first();
      return batch(statements);
    };
    const late = await second();
    assert.equal(winner.status, 200);
    assert.equal(late.status, 401);
    assert.equal(await status(w, mac), 401);
    assert.equal(await status(w, phone), removeFirst ? 200 : 401);
    assert.deepEqual(w.users(), removeFirst ? [user] : []);
    assert.deepEqual(w.cleared, removeFirst ? [] : [user]);
  }
});

test('a leaving that fails in the database changes nothing', async () => {
  const w = world();
  const phone = { token: await startOn(w.env) };
  const before = w.everything();
  w.db.exec("CREATE TRIGGER broken BEFORE DELETE ON sessions BEGIN SELECT RAISE(ABORT, 'no'); END");
  const { error } = console;
  console.error = () => {};
  const { status: said } = await replace(w, phone).finally(() => (console.error = error));
  assert.equal(said, 500);
  assert.deepEqual([w.everything(), w.cleared], [before, []]);
});

test('an app that paired elsewhere ends its old setup with its old token, and not the new one', async () => {
  const w = world();
  const old = { token: await startOn(w.env) };
  const [left] = w.users();
  const mac = { token: await startOn(w.env, MAC, 'MacBook') };
  const joined = { token: await joinWith(w.env, mac, IPHONE, 'iPhone') };
  assert.equal(await status(w, old), 200, 'until it says so');
  await replace(w, old);
  assert.equal(await status(w, joined), 200);
  assert.ok(!w.users().includes(left));
  assert.deepEqual(w.cleared, [left]);
});

async function pairingBrowser(w) {
  const phone = { token: await startOn(w.env) };
  const cookie = await cookieFor(w.env);
  const left = await userOf(w.env, cookie);
  const res = await redeemInBrowser(w.env, await codeFrom(w.env, phone), { cookie });
  return { phone, left, old: { cookie }, joined: { cookie: cookieOf(res) } };
}

test('a browser whose pairing reply was lost keeps its own setup and its cookie', async () => {
  const w = world();
  const { old, left } = await pairingBrowser(w);
  assert.equal(w.rows('SELECT 1 FROM sessions WHERE unused = 1').length, 1, 'the server paired it');
  assert.equal(await status(w, old), 200);
  assert.ok(w.users().includes(left));
  assert.deepEqual(w.cleared, []);
});

test('a browser that pairs again after a lost reply takes one place, not two', async () => {
  const w = world();
  const phone = { token: await startOn(w.env) };
  for (const headers of [MAC, ANDROID, IPHONE]) await joinWith(w.env, phone, headers, 'Another');
  const old = { cookie: await cookieFor(w.env) };
  assert.equal((await redeemInBrowser(w.env, await codeFrom(w.env, phone), old)).status, 200);
  const again = await redeemInBrowser(w.env, await codeFrom(w.env, phone), old);
  assert.equal(again.status, 200);
  assert.equal((await redeem(w.env, await codeFrom(w.env, phone))).status, 409, 'it holds the fifth before the new cookie is used');
  assert.equal(await status(w, { cookie: cookieOf(again) }), 200);
  assert.equal((await w.ask('/api/me', phone)).body.devices, 5);
  assert.equal((await redeemInBrowser(w.env, await codeFrom(w.env, phone), old)).status, 409, 'the place is taken');
});

async function pairedTwice(w, phone) {
  const old = { cookie: await cookieFor(w.env) };
  const left = await userOf(w.env, old.cookie);
  const joined = [];
  for (let i = 0; i < 2; i++) joined.push({ cookie: cookieOf(await redeemInBrowser(w.env, await codeFrom(w.env, phone), old)) });
  return { old, left, joined };
}

test('of two pairings of a browser into one setup, whichever reply arrives last leaves it a working cookie', async () => {
  for (const kept of [0, 1]) {
    const w = world();
    const phone = { token: await startOn(w.env) };
    const { old, left, joined } = await pairedTwice(w, phone);
    assert.equal(await status(w, joined[kept]), 200);
    assert.equal(await status(w, joined[1 - kept]), 401);
    assert.equal(await status(w, old), 401);
    assert.deepEqual(w.cleared, [left]);
    assert.equal((await w.ask('/api/me', phone)).body.devices, 2);
    assert.equal((await devicesOf(w, phone)).length, 2);
    assert.equal(w.rows('SELECT 1 FROM sessions').length, 2);
    assert.equal(await status(w, joined[kept]), 200);
  }
});

test('two unused pairings of one browser leave the fifth place to another device', async () => {
  const w = world();
  const phone = { token: await startOn(w.env) };
  for (const headers of [MAC, ANDROID]) await joinWith(w.env, phone, headers, 'Another');
  const { joined } = await pairedTwice(w, phone);
  assert.equal((await redeem(w.env, await codeFrom(w.env, phone))).status, 200);
  assert.equal((await redeem(w.env, await codeFrom(w.env, phone))).status, 409);
  assert.equal(await status(w, joined[0]), 200);
  assert.equal(w.rows('SELECT 1 FROM sessions').length, 5);
});

test('two pairings of one browser first used at once leave it one place', async () => {
  const w = world();
  const phone = { token: await startOn(w.env) };
  const { joined } = await pairedTwice(w, phone);
  await overlapping(
    w,
    joined.map((by) => () => w.ask('/api/me', by)),
  );
  assert.deepEqual([await status(w, joined[0]), await status(w, joined[1])].toSorted(), [200, 401]);
  assert.equal((await devicesOf(w, phone)).length, 2);
});

test('whichever pairing cookie a browser is left with works, and the others end wherever they are', async () => {
  for (const kept of [0, 1]) {
    const w = world();
    const setups = [{ token: await startOn(w.env) }, { token: await startOn(w.env, MAC, 'MacBook') }];
    const old = { cookie: await cookieFor(w.env) };
    const left = await userOf(w.env, old.cookie);
    const joined = [];
    for (const by of setups) joined.push({ cookie: cookieOf(await redeemInBrowser(w.env, await codeFrom(w.env, by), old)) });
    assert.equal(await status(w, joined[kept]), 200);
    assert.equal(await status(w, joined[1 - kept]), 401);
    assert.deepEqual(w.cleared, [left]);
    assert.equal((await w.ask('/api/me', setups[kept])).body.devices, 2);
    assert.equal((await w.ask('/api/me', setups[1 - kept])).body.devices, 1);
    assert.equal(w.rows('SELECT 1 FROM sessions').length, 3);
  }
});

test('a browser whose pairing reply was lost goes on renewing its old cookie', async () => {
  const w = world();
  const { old } = await pairingBrowser(w);
  w.at(2 * DAY);
  assert.match((await w.ask('/api/me', { ...old, headers: { 'x-terminus-renew': '1' } })).cookie, /Max-Age=12960000/);
});

test('a slow reply does not put the old cookie back just after the browser has paired', async () => {
  const w = world();
  const phone = { token: await startOn(w.env) };
  const old = { cookie: await cookieFor(w.env) };
  w.at(2 * DAY);
  assert.equal((await redeemInBrowser(w.env, await codeFrom(w.env, phone), old)).status, 200);
  const late = await w.ask('/api/me', { ...old, headers: { 'x-terminus-renew': '1' } });
  assert.deepEqual([late.status, late.cookie], [200, null]);
});

test('the setup a browser left ends once the browser is seen to hold its new cookie', async () => {
  for (const use of [
    (w, by) => w.ask('/api/me', by),
    (w, by) => w.ask('/api/me/devices', by),
    (w, by) => w.ask('/api/auth/logout', by, 'POST'),
    (w, by) =>
      w.ask('/api/pair/check', by, 'POST', { code: 'ABCDEF' }).then(async () => {
        const code = await codeFrom(w.env, { token: await startOn(w.env) });
        return w.ask('/api/pair/check', by, 'POST', { code });
      }),
    async (w, by) => redeemInBrowser(w.env, await codeFrom(w.env, { token: await startOn(w.env) }), by),
  ]) {
    const w = world();
    const { old, left, joined } = await pairingBrowser(w);
    await use(w, joined);
    assert.equal(await status(w, old), 401, use);
    assert.ok(!w.users().includes(left), String(use));
    assert.deepEqual(w.cleared, [left]);
    assert.deepEqual(w.rows('SELECT 1 FROM sessions WHERE replaces NOT IN (SELECT token_hash FROM sessions)'), [], 'once');
  }
});

test('a browser that leaves a setup others still use leaves it to them', async () => {
  const w = world();
  const phone = { token: await startOn(w.env) };
  const browser = { cookie: await joinInBrowser(w.env, phone) };
  const elsewhere = { token: await startOn(w.env, MAC, 'MacBook') };
  const joined = { cookie: cookieOf(await redeemInBrowser(w.env, await codeFrom(w.env, elsewhere), browser)) };
  assert.equal(await status(w, joined), 200);
  assert.equal(await status(w, browser), 401);
  assert.equal((await w.ask('/api/me', phone)).body.devices, 1);
  assert.deepEqual(w.cleared, []);
});

test('a browser that pairs into the setup it is on is listed once and keeps it', async () => {
  const w = world();
  const phone = { token: await startOn(w.env) };
  const browser = { cookie: await joinInBrowser(w.env, phone) };
  const again = { cookie: cookieOf(await redeemInBrowser(w.env, await codeFrom(w.env, phone), browser)) };
  assert.equal(await status(w, again), 200);
  assert.equal((await devicesOf(w, phone)).length, 2);
  assert.deepEqual(w.cleared, []);
});

test('a setup’s trip is cleared after its rows, and though nobody waits for the reply', async () => {
  for (const leave of [() => ['POST', '/api/auth/logout?replaced=1'], () => ['DELETE', '/api/me']]) {
    const w = world();
    const token = await startOn(w.env);
    const [user] = w.users();
    const reached = Promise.withResolvers();
    const go = Promise.withResolvers();
    const { batch } = w.db;
    w.db.batch = async (statements) => {
      if (!statements.some((s) => s.sql.startsWith('DELETE FROM users'))) return batch(statements);
      reached.resolve();
      await go.promise;
      return batch(statements);
    };
    const [method, path] = leave();
    const ctx = makeCtx();
    const reply = worker.fetch(new Request(BASE + path, { method, headers: { authorization: `Bearer ${token}` } }), w.env, ctx);
    await reached.promise;
    assert.deepEqual([w.users(), w.cleared], [[user], []], 'its rows first');
    let over = false;
    const rest = ctx.settle().then(() => (over = true));
    await w.ask('/api/status.json');
    assert.equal(over, false, 'the runtime is told that there is more to do');
    go.resolve();
    await rest;
    assert.deepEqual([w.users(), w.cleared], [[], [user]], path);
    await reply;
  }
});

test('a last browser keeps its cookie, even on a replacement request', async () => {
  const w = world();
  const browser = { cookie: await cookieFor(w.env), headers: { 'accept-language': 'zh-CN' } };
  for (const send of [unpair, replace]) {
    const got = await send(w, browser);
    assert.deepEqual([got.status, got.cookie], [409, null]);
    assert.match(got.body.error, /课表/);
    assert.equal(await status(w, browser), 200);
  }
});

test('a cookie never requests app replacement even if it contains a device token', async () => {
  const w = world();
  const token = await startOn(w.env);
  const response = await replace(w, { cookie: `__Host-tm_s=${token}` });
  assert.equal(response.status, 409);
  assert.equal(await status(w, { token }), 200);
});

test('a delayed read outside the browser lock cannot overwrite the cookie after pairing', async () => {
  for (const path of ['/api/me/profile', '/api/me', '/api/me/next']) {
    const w = world();
    const phone = { token: await startOn(w.env) };
    const old = { cookie: await cookieFor(w.env) };
    w.at(2 * DAY);
    const late = await w.ask(path, old);
    const joined = { cookie: cookieOf(await redeemInBrowser(w.env, await codeFrom(w.env, phone), old)) };
    assert.equal(await status(w, joined), 200);
    assert.equal(late.cookie, null, path);
    assert.equal(await status(w, old), 401);
  }
});
