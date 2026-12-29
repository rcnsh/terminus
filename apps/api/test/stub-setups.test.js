import test from 'node:test';
import assert from 'node:assert/strict';

import { FROZEN_NOW } from './_stubs.mjs';
import { ANDROID, IPHONE, MAC, WATCH, redeem, redeemInBrowser, send } from './_caller.mjs';
import { devicesOf, world } from './_setups.mjs';
import { CALLERS, FIXED_CODES, SETUPS, makeCode, makeSetup, makeTicket, seedCodes, setupAsked } from '../scripts/dev/stub-setups.mjs';

const PROFILE = { gapHours: 3 };
const asked = (query) => setupAsked(new URLSearchParams(query));

test('the stub’s fixed codes pair a phone, a Mac, a browser and a Watch, and one of them is full', async () => {
  const w = world();
  await seedCodes(w.db, PROFILE, FROZEN_NOW);
  assert.equal((await redeem(w.env, 'TEST67', ANDROID)).status, 200);
  assert.equal((await redeem(w.env, 'TEST78', MAC)).status, 200);
  assert.equal((await redeem(w.env, 'TEST89', WATCH)).status, 200);
  assert.equal((await redeemInBrowser(w.env, 'TEST22')).status, 200);
  assert.equal((await redeem(w.env, 'TEST55', IPHONE)).status, 409);
  assert.equal(w.users().length, FIXED_CODES.length);
});

test('the stub makes each setup a client has to show, seen from each device', async () => {
  const w = world();
  const counts = { one: 1, watch: 1, several: 3, full: 5 };
  for (const devices of SETUPS)
    for (const platform of CALLERS) {
      const want = asked({ devices, platform });
      if (devices === 'watch' && platform !== 'ios') {
        assert.match(want.error, /iPhone/);
        continue;
      }
      const { token } = await makeSetup(w.db, want, PROFILE, FROZEN_NOW);
      const list = await devicesOf(w, { token });
      const mine = list.find((d) => d.current);
      assert.equal(mine.platform, platform);
      const extra = devices === 'several' && platform === 'mac' ? 1 : 0;
      assert.equal(list.filter((d) => !d.watch).length, counts[devices] + extra, `${devices} ${platform}`);
      assert.equal(
        list.some((d) => d.watch),
        devices !== 'one',
      );
      if (devices === 'several') assert.ok(list.some((d) => d.platform === 'web'));
      assert.equal((await w.ask('/api/me/profile', { token })).body.gapHours, 3);
    }
  assert.match(asked({ devices: 'six' }).error, /one, watch, several, full/);
  assert.match(asked({ platform: 'tv' }).error, /ios, android, mac, web/);
});

test('the stub gives out codes and restore tickets that the Worker takes, and none to a Mac', async () => {
  const w = world();
  const code = await makeCode(w.db, asked({ platform: 'web' }), PROFILE, FROZEN_NOW);
  assert.equal((await redeem(w.env, code)).status, 200);
  const trade = async (query) => {
    const ticket = await makeTicket(w.db, asked(query), PROFILE, FROZEN_NOW);
    return ticket && (await send(w.env, '/api/restore', { method: 'POST', body: { ticket }, headers: IPHONE })).status;
  };
  assert.equal(await trade({}), 200);
  assert.equal(await trade({ devices: 'full', platform: 'android' }), 409);
  assert.equal(await trade({ platform: 'mac' }), null);
});
