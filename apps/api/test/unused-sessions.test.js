import test from 'node:test';
import assert from 'node:assert/strict';

import { FROZEN_NOW } from './_stubs.mjs';
import { ANDROID, IPHONE, MAC, WATCH, codeFrom, cookieFor, cookieOf, joinWith, redeem, redeemInBrowser, startOn } from './_caller.mjs';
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
    assert.equal((await w.ask('/api/auth/logout', phone, 'POST')).status, 409);
    await w.ask('/api/auth/logout?replaced=1', phone, 'POST');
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
      await w.ask('/api/auth/logout?replaced=1', phone, 'POST');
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

test('a fresh code or restore can reclaim a lost reply’s place without removing an active device', async () => {
  for (const lost of Object.values(LOST)) {
    for (const useTicket of [true, false]) {
      const w = world();
      const [phone, , , last] = await fullSetup(w.env);
      await w.ask('/api/auth/logout', last, 'POST');
      const pending = await lost(w, phone);
      w.at(60_001);
      assert.equal((await redeem(w.env, 'ABC234')).status, 400);
      assert.equal(w.rows('SELECT 1 FROM sessions WHERE unused = 1').length, 1);
      const next = useTicket ? await restore(w, phone) : { body: await (await redeem(w.env, await codeFrom(w.env, phone))).json() };
      assert.equal(await status(w, next.body), 200);
      assert.equal(await status(w, pending), 401);
      assert.equal(await devices(w, phone), 5);
    }
  }
});

test('a full set of Watches can reclaim an unused place after a minute without affecting other devices', async () => {
  const w = world();
  const phone = { token: await startOn(w.env) };
  const watch = { token: await joinWith(w.env, phone, WATCH, 'Watch') };
  const app = await LOST['an app'](w, phone);
  for (let i = 0; i < 4; i++) assert.equal((await redeem(w.env, await codeFrom(w.env, phone), WATCH)).status, 200);
  const code = await codeFrom(w.env, phone);
  assert.equal((await redeem(w.env, code, WATCH)).status, 409);
  w.at(60_001);
  assert.equal((await redeem(w.env, code, WATCH)).status, 200);
  assert.equal(w.rows('SELECT 1 FROM sessions WHERE phone IS NOT NULL').length, 5);
  assert.equal(await status(w, watch), 200);
  assert.equal(await status(w, app), 200);
});

test('the server identifies codes by issue time and advertises activation only to independent devices', async () => {
  const w = world();
  const phone = { token: await startOn(w.env) };
  for (const headers of [ANDROID, WATCH]) {
    const { code, issuedAt } = (await w.ask('/api/me/pair-code', phone, 'POST')).body;
    assert.equal(issuedAt, FROZEN_NOW);
    const result = await (await redeem(w.env, code, headers)).json();
    assert.equal(result.activate, headers !== WATCH);
  }
});

test('checking a pairing candidate never lets its issuer leave before the key is installed', async () => {
  const w = world();
  const phone = { token: await startOn(w.env) };
  const candidate = await LOST['an app'](w, phone);
  const check = await w.ask('/api/me?activate=1', candidate);
  assert.equal(check.status, 200);
  assert.equal(check.body.devices, 2);
  assert.equal(await devices(w, phone), 1);
  assert.equal((await w.ask('/api/auth/logout', phone, 'POST')).status, 409);
  assert.equal((await w.ask('/api/auth/logout', candidate, 'POST')).status, 200);
  assert.equal(await status(w, phone), 200);
  const next = await LOST['an app'](w, phone);
  assert.equal((await w.ask('/api/me?activate=1', next)).status, 200);
  assert.equal(await status(w, next), 200);
  assert.equal(await devices(w, phone), 2);
  assert.equal((await w.ask('/api/auth/logout', phone, 'POST')).status, 200);
});

test('a request to activate a pairing from an unused restore cannot bypass ticket validation', async () => {
  const w = world();
  const phone = { token: await startOn(w.env) };
  const pending = (await restore(w, phone)).body;
  assert.equal((await w.ask('/api/me?activate=1', pending)).status, 401);
  assert.equal((await w.ask('/api/me', phone)).body.hasRestoreTicket, true);
  await w.ask('/api/me/restore-ticket', phone, 'POST');
  assert.equal((await w.ask('/api/me?activate=1', pending)).status, 401);
});

test('a pairing activated from durable storage survives a competing pairing and the unused-session sweep', async () => {
  const w = world();
  const [phone, , , last] = await fullSetup(w.env);
  await w.ask('/api/auth/logout', last, 'POST');
  const candidate = await LOST['an app'](w, phone);
  w.at(60_001);
  assert.equal((await w.ask('/api/me?activate=1', candidate)).body.devices, 5);
  w.at(120_002);
  const code = await codeFrom(w.env, phone);
  assert.equal((await redeem(w.env, code)).status, 409);
  assert.equal((await restore(w, phone)).status, 409);
  await sweep(w, FROZEN_NOW + DAY + 1);
  assert.equal((await w.ask('/api/me?activate=1', candidate)).body.devices, 5);
  assert.equal(await status(w, candidate), 200);
  assert.equal(await devices(w, phone), 5);
});

test('an activated device remains reachable if the issuer replaces its own setup before the app reopens', async () => {
  const w = world();
  const phone = { token: await startOn(w.env) };
  const candidate = await LOST['an app'](w, phone);
  assert.equal((await w.ask('/api/me?activate=1', candidate)).status, 200);
  assert.equal((await devicesOf(w, phone)).length, 1);
  assert.equal((await w.ask('/api/auth/logout?replaced=1', phone, 'POST')).status, 200);
  assert.equal(await status(w, candidate), 200);
  assert.equal(await devices(w, candidate), 1);
});

test('two explicit replacements in a row do not leave a setup without devices', async () => {
  const w = world();
  const phone = { token: await startOn(w.env) };
  const candidate = await LOST['an app'](w, phone);
  assert.equal((await w.ask('/api/me?activate=1', candidate)).status, 200);
  await w.ask('/api/auth/logout?replaced=1', phone, 'POST');
  await w.ask('/api/auth/logout?replaced=1', candidate, 'POST');
  assert.deepEqual(w.users(), []);
});

test('a crash before adoption clears an abandoned installation after its issuer explicitly leaves', async () => {
  const w = world();
  const phone = { token: await startOn(w.env) };
  const [id] = w.users();
  const candidate = await LOST['an app'](w, phone);
  await w.ask('/api/me?activate=1', candidate);
  await w.ask('/api/auth/logout?replaced=1', phone, 'POST');
  assert.equal((await w.ask('/api/auth/logout?discard=1', candidate, 'POST')).status, 200);
  assert.deepEqual(w.users(), []);
  assert.deepEqual(w.cleared, [id]);
});

test('the earlier verification request cannot let the last installed device unpair', async () => {
  const w = world();
  const phone = { token: await startOn(w.env) };
  const candidate = await LOST['an app'](w, phone);
  assert.equal((await w.ask('/api/me?verify=1', candidate)).status, 426);
  assert.equal((await w.ask('/api/auth/logout', phone, 'POST')).status, 409);
  assert.equal((await w.ask('/api/auth/logout', candidate, 'POST')).status, 200);
  assert.equal(await status(w, phone), 200);
});

test('a pairing is hidden during installation and can still be removed if the app never reopens', async () => {
  const w = world();
  const phone = { token: await startOn(w.env) };
  const candidate = await LOST['an app'](w, phone);
  await w.ask('/api/me?activate=1', candidate);
  assert.equal((await devicesOf(w, phone)).length, 1);
  w.at(60_001);
  await w.ask('/api/me?activate=1', candidate);
  const other = (await devicesOf(w, phone)).find((d) => !d.current);
  assert.equal(other?.installing, true);
  assert.equal((await w.ask('/api/me/devices/' + other.id, phone, 'DELETE')).status, 200);
  assert.equal(await status(w, candidate), 401);
});

test('only explicit candidate cleanup can discard the last activation, and only until it is in use', async () => {
  const w = world();
  const phone = { token: await startOn(w.env) };
  const candidate = await LOST['an app'](w, phone);
  await w.ask('/api/me?activate=1', candidate);
  await w.ask('/api/auth/logout?replaced=1', phone, 'POST');
  assert.equal((await w.ask('/api/auth/logout', candidate, 'POST')).status, 409);
  assert.equal(await status(w, candidate), 200);
  assert.equal((await w.ask('/api/auth/logout?discard=1', candidate, 'POST')).status, 409);
  assert.equal(await status(w, candidate), 200);
});
