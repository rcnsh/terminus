import test from 'node:test';
import assert from 'node:assert/strict';

import { FROZEN_NOW } from './_stubs.mjs';
import { ANDROID, IPHONE, MAC, codeFrom, cookieFor, cookieOf, joinWith, redeem, redeemInBrowser, startOn } from './_caller.mjs';
import { DAY, devicesOf, fullSetup, status, world } from './_setups.mjs';
import { quietly } from './_quiet.mjs';
import { DAILY, clearOld } from '../src/ops/sweeps.ts';

const restore = async (w, by) => {
  const { ticket } = (await w.ask('/api/me/restore-ticket', by, 'POST')).body;
  return w.ask('/api/restore', { headers: IPHONE }, 'POST', { ticket, name: 'New iPhone' });
};

const LOST = {
  'an app': async (w, by) => ({ token: (await (await redeem(w.env, await codeFrom(w.env, by))).json()).token }),
  'a browser': async (w, by) => ({ cookie: cookieOf(await redeemInBrowser(w.env, await codeFrom(w.env, by))) }),
  'a browser with a setup of its own': async (w, by) => {
    const cookie = await cookieFor(w.env);
    return { cookie: cookieOf(await redeemInBrowser(w.env, await codeFrom(w.env, by), { cookie })) };
  },
  'a restored phone': async (w, by) => ({ token: (await restore(w, by)).body.token }),
};

const sweep = (w, nowMs) => clearOld(w.db, DAILY, nowMs, Infinity, (_, run) => run());
const devices = async (w, by) => (await w.ask('/api/me', by)).body.devices;

for (const [who, lost] of Object.entries(LOST)) {
  test(`${who} whose reply was lost does not keep a setup its last device leaves`, async () => {
    const w = world();
    const phone = { token: await startOn(w.env) };
    const [user] = w.users();
    await w.ask('/api/me/profile', phone, 'PUT', { gapHours: 3 });
    const mac = { token: await joinWith(w.env, phone, MAC, 'MacBook') };
    const unused = await lost(w, phone);
    await w.ask('/api/auth/logout', mac, 'POST');
    assert.ok(w.users().includes(user), 'a device in use is left');
    await w.ask('/api/auth/logout', phone, 'POST');
    assert.ok(!w.users().includes(user));
    assert.deepEqual(w.rows('SELECT 1 FROM profiles'), []);
    assert.deepEqual(w.cleared, [user]);
    assert.equal(await status(w, unused), 401);
  });

  test(`${who} counts from its first request on`, async () => {
    const w = world();
    const phone = { token: await startOn(w.env) };
    const [user] = w.users();
    const joined = await lost(w, phone);
    assert.deepEqual([await devices(w, phone), (await devicesOf(w, phone)).length], [1, 1], 'nobody is known to hold it');
    assert.equal(await devices(w, joined), 2, 'it counts itself');
    assert.deepEqual([await devices(w, phone), (await devicesOf(w, phone)).length], [2, 2]);
    await w.ask('/api/auth/logout', phone, 'POST');
    assert.ok(w.users().includes(user));
    assert.equal(await status(w, joined), 200);
  });

  test(`${who} never seen is cleared a day after it was made, and one seen once is not`, async () => {
    for (const used of [false, true]) {
      const w = world();
      const phone = { token: await startOn(w.env) };
      const joined = await lost(w, phone);
      const [{ token_hash: hash }] = w.rows('SELECT token_hash FROM sessions ORDER BY rowid DESC LIMIT 1');
      if (used) assert.equal(await status(w, joined), 200);
      const held = () => w.rows('SELECT 1 FROM sessions WHERE token_hash = ?', hash).length;
      await sweep(w, FROZEN_NOW + DAY);
      assert.equal(held(), 1);
      await sweep(w, FROZEN_NOW + DAY + 1);
      assert.equal(held(), used ? 1 : 0);
      assert.equal(await status(w, phone), 200, 'a setup started here is in use from the start');
    }
  });
}

test('a session nobody has used still holds its place among the five', async () => {
  const w = world();
  const [phone, , , last] = await fullSetup(w.env);
  await w.ask('/api/auth/logout', last, 'POST');
  await LOST['an app'](w, phone);
  assert.equal(await devices(w, phone), 4);
  assert.equal((await redeem(w.env, await codeFrom(w.env, phone))).status, 409);
  assert.equal((await restore(w, phone)).status, 409);
});

test('a first request that cannot be recorded is refused, and the next one is recorded', async () => {
  const w = world();
  const phone = { token: await startOn(w.env) };
  const joined = await LOST['an app'](w, phone);
  w.db.exec("CREATE TRIGGER broken BEFORE UPDATE ON sessions BEGIN SELECT RAISE(ABORT, 'no'); END");
  assert.equal((await quietly(() => w.ask('/api/me/next', joined))).status, 500);
  w.db.exec('DROP TRIGGER broken');
  assert.equal((await w.ask('/api/me/next', joined)).status, 200);
  assert.equal(await devices(w, phone), 2);
});

test('of a last device leaving and a new one’s first request at once, the new one is told if the setup is gone', async () => {
  const w = world();
  const phone = { token: await startOn(w.env) };
  const joined = await LOST['an app'](w, phone);
  const { batch } = w.db;
  let left = null;
  w.db.batch = async (statements) => {
    if (!left && statements[0].sql.startsWith('UPDATE sessions')) {
      left = true;
      await w.ask('/api/auth/logout', phone, 'POST');
    }
    return batch(statements);
  };
  assert.equal(await status(w, joined), 401);
  assert.equal(left, true);
  assert.deepEqual(w.users(), []);
});

test('an answer route’s request is use as well', async () => {
  const w = world();
  const phone = { token: await startOn(w.env, ANDROID, 'Pixel 9') };
  const joined = await LOST['an app'](w, phone);
  assert.equal((await w.ask('/api/lines?stop=PGP', joined)).status, 200);
  assert.equal(await devices(w, phone), 2);
});
