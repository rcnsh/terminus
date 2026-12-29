import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ANDROID,
  IPHONE,
  MAC,
  SAFARI,
  WATCH,
  codeFrom,
  cookieFor,
  cookieOf,
  joinInBrowser,
  joinWith,
  pairWatch,
  redeem,
  redeemInBrowser,
  startOn,
} from './_caller.mjs';
import { DAY, FULL, WRONG, devicesOf, fullSetup, idOf, overlapping, status, withWatch, world } from './_setups.mjs';
import { browserName } from '../src/accounts/browser.ts';

test('every client can make a code and every client can redeem one, and all of them share one setup', async () => {
  const w = world();
  const makers = {
    iphone: { token: await startOn(w.env, IPHONE) },
    android: { token: await startOn(w.env, ANDROID, 'Pixel 9') },
    mac: { token: await startOn(w.env, MAC, 'MacBook') },
    browser: { cookie: await cookieFor(w.env) },
  };
  for (const [name, by] of Object.entries(makers)) {
    await w.ask('/api/me/profile', by, 'PUT', { gapHours: 3 });
    for (const headers of [IPHONE, ANDROID, MAC]) {
      const joined = { token: await joinWith(w.env, by, headers, 'New') };
      assert.equal((await w.ask('/api/me/profile', joined)).body.gapHours, 3, `${name} to ${headers['x-terminus-client']}`);
    }
    const joined = { cookie: await joinInBrowser(w.env, by) };
    assert.equal((await w.ask('/api/me/profile', joined)).body.gapHours, 3, `${name} to a browser`);
    assert.equal((await w.ask('/api/me', by)).body.devices, 5, name);
  }
});

test('the devices are listed with browsers and Watches, oldest first, and only the first kind is counted', async () => {
  const w = world();
  const phone = { token: await startOn(w.env) };
  w.at(1_000);
  const watch = { token: await pairWatch(w.env, phone) };
  w.at(2_000);
  const browser = { cookie: await joinInBrowser(w.env, phone) };
  const list = await devicesOf(w, browser);
  assert.deepEqual(
    list.map(({ name, platform, watch, current }) => [name, platform, watch, current]),
    [
      ['iPhone', 'ios', false, false],
      ['Apple Watch', 'ios', true, false],
      ['Safari on Mac', 'web', false, true],
    ],
  );
  assert.deepEqual(
    list.map((d) => d.phone),
    [null, list[0].id, null],
    'the Watch names its phone',
  );
  for (const by of [phone, watch, browser]) assert.equal((await w.ask('/api/me', by)).body.devices, 2);
});

test('a browser and an unnamed device are named in the reader’s language', async () => {
  const w = world();
  const phone = { token: await startOn(w.env, ANDROID, '') };
  await joinInBrowser(w.env, phone);
  await joinInBrowser(w.env, phone, { headers: { 'user-agent': 'curl/8' } });
  const named = async (headers) => (await devicesOf(w, { ...phone, headers })).map((d) => d.name);
  assert.deepEqual(await named({}), ['Android phone', 'Safari on Mac', 'Browser']);
  assert.deepEqual(await named({ 'accept-language': 'zh-CN' }), ['Android 手机', 'Mac 上的 Safari', '浏览器']);
});

test('a browser is named by its make and system, and by nothing finer', () => {
  const chrome = 'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0';
  for (const [agent, name] of [
    [SAFARI['user-agent'], 'Safari on Mac'],
    [
      'Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1',
      'Safari on iPhone',
    ],
    [
      'Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/150.0.1 Mobile/15E148 Safari/604.1',
      'Chrome on iPhone',
    ],
    [`Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${chrome} Safari/537.36`, 'Chrome on Windows'],
    [`Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${chrome} Safari/537.36 Edg/150.0.0.0`, 'Edge on Windows'],
    [`Mozilla/5.0 (Linux; Android 16; SM-S938B) ${chrome} Mobile Safari/537.36`, 'Chrome on Android'],
    [
      'Mozilla/5.0 (Linux; Android 16; SM-S938B) AppleWebKit/537.36 SamsungBrowser/29.0 Chrome/136.0.0.0 Mobile Safari/537.36',
      'Samsung Internet on Android',
    ],
    ['Mozilla/5.0 (X11; Linux x86_64; rv:150.0) Gecko/20100101 Firefox/150.0', 'Firefox on Linux'],
    ['curl/8.0', 'Browser'],
    ['', 'Browser'],
    [null, 'Browser'],
  ])
    assert.equal(browserName(agent), name, agent);
});

test('checking a code names the device that made it, and says when the asker is already on that setup', async () => {
  const w = world();
  const phone = { token: await startOn(w.env, IPHONE, 'My iPhone') };
  const mac = { token: await joinWith(w.env, phone, MAC, 'MacBook') };
  const stranger = { cookie: await cookieFor(w.env) };
  const check = async (code, by) => {
    const { status, body } = await w.ask('/api/pair/check', by, 'POST', { code });
    return [status, body];
  };
  const code = await codeFrom(w.env, phone);
  assert.deepEqual(await check(code), [200, { name: 'My iPhone', platform: 'ios', paired: false }]);
  assert.deepEqual(await check(code, stranger), [200, { name: 'My iPhone', platform: 'ios', paired: false }]);
  assert.deepEqual(await check(code, mac), [200, { name: 'My iPhone', platform: 'ios', paired: true }]);
  assert.deepEqual(await check(code, { token: 'gone' }), [200, { name: 'My iPhone', platform: 'ios', paired: false }]);
  assert.equal((await redeem(w.env, code)).status, 200, 'asking does not spend it');
  assert.deepEqual(await check(code), [400, { error: WRONG }]);

  const web = { cookie: await joinInBrowser(w.env, phone) };
  assert.deepEqual(await check(await codeFrom(w.env, web), web), [200, { name: 'Safari on Mac', platform: 'web', paired: true }]);
});

test('a sixth device is refused in words, the code is kept, and there is room again once one goes', async () => {
  const w = world();
  const [phone, android] = await fullSetup(w.env);
  await pairWatch(w.env, phone);
  assert.equal((await w.ask('/api/me', phone)).body.devices, 5, 'a Watch takes no place');
  const code = await codeFrom(w.env, phone);
  const before = w.everything();
  for (const join of [() => redeem(w.env, code), () => redeemInBrowser(w.env, code)]) {
    const res = await join();
    assert.equal(res.status, 409);
    assert.equal(res.headers.get('set-cookie'), null);
    assert.deepEqual(await res.json(), { error: FULL });
  }
  const zh = await redeem(w.env, code, { ...ANDROID, 'accept-language': 'zh-CN' });
  assert.match((await zh.json()).error, /5 台设备/);
  assert.deepEqual(w.everything(), before, 'nothing changed');
  await w.ask(`/api/me/devices/${await idOf(w, android)}`, phone, 'DELETE');
  assert.equal((await redeem(w.env, code)).status, 200);
});

test('of two devices redeeming one code at once, one gets in', async () => {
  const w = world();
  const phone = { token: await startOn(w.env) };
  for (const second of [redeem, redeemInBrowser]) {
    const code = await codeFrom(w.env, phone);
    const got = await overlapping(w, [() => redeem(w.env, code), () => second(w.env, code)]);
    assert.deepEqual(got.map((r) => r.status).toSorted(), [200, 400]);
  }
  assert.equal(w.rows('SELECT 1 FROM sessions').length, 3);
});

test('of two devices racing for the last place, one gets in, by a code or by a restore ticket', async () => {
  const w = world();
  const [phone, , , last] = await fullSetup(w.env);
  await w.ask('/api/auth/logout', last, 'POST');
  const { ticket } = (await w.ask('/api/me/restore-ticket', phone, 'POST')).body;
  const code = await codeFrom(w.env, phone);
  const got = await overlapping(w, [() => redeem(w.env, code), () => w.ask('/api/restore', { headers: IPHONE }, 'POST', { ticket })]);
  assert.deepEqual(got.map((r) => r.status).toSorted(), [200, 409]);
  assert.equal(w.rows('SELECT 1 FROM sessions').length, 5);
});

test('a pairing that fails in the database changes nothing, and the code still works', async () => {
  const w = world();
  const phone = { token: await startOn(w.env) };
  const code = await codeFrom(w.env, phone);
  const before = w.everything();
  w.db.exec("CREATE TRIGGER broken BEFORE DELETE ON pair_codes BEGIN SELECT RAISE(ABORT, 'no'); END");
  const { error } = console;
  console.error = () => {};
  const res = await redeem(w.env, code).finally(() => (console.error = error));
  assert.equal(res.status, 500);
  assert.deepEqual(w.everything(), before);
  w.db.exec('DROP TRIGGER broken');
  assert.equal((await redeem(w.env, code)).status, 200);
});

test('a code goes with the device that made it, and with the next one any device of the setup makes', async () => {
  const w = world();
  const phone = { token: await startOn(w.env) };
  const mac = { token: await joinWith(w.env, phone, MAC, 'MacBook') };
  const removed = await codeFrom(w.env, mac);
  await w.ask(`/api/me/devices/${await idOf(w, mac)}`, phone, 'DELETE');
  assert.equal((await redeem(w.env, removed)).status, 400, 'its maker was removed');

  const other = { cookie: await joinInBrowser(w.env, phone) };
  const first = await codeFrom(w.env, phone);
  const second = await codeFrom(w.env, other);
  assert.equal((await redeem(w.env, first)).status, 400, 'replaced');
  assert.equal((await redeem(w.env, second)).status, 200);
});

test('a Watch pairs only with a code its iPhone made, and takes no notice of any other', async () => {
  const w = world();
  const iphone = { token: await startOn(w.env) };
  for (const by of [
    { token: await joinWith(w.env, iphone, ANDROID, 'Pixel 9') },
    { token: await joinWith(w.env, iphone, MAC, 'MacBook') },
    { cookie: await joinInBrowser(w.env, iphone) },
  ]) {
    const code = await codeFrom(w.env, by);
    const checked = await w.ask('/api/pair/check', { headers: WATCH }, 'POST', { code });
    assert.deepEqual([checked.status, checked.body], [400, { error: WRONG }]);
    const res = await redeem(w.env, code, WATCH, 'Apple Watch');
    assert.deepEqual([res.status, await res.json()], [400, { error: WRONG }]);
    const joined = await redeem(w.env, code);
    assert.equal(joined.status, 200, 'the code is still there for a phone');
    await w.ask('/api/auth/logout', { token: (await joined.json()).token }, 'POST');
  }
  assert.ok(await pairWatch(w.env, iphone));
  assert.equal((await devicesOf(w, iphone)).filter((d) => d.watch).length, 1);
});

test('a Watch counts itself among the devices no more on its first request than later', async () => {
  const w = world();
  const phone = { token: await startOn(w.env) };
  const { token } = await (await redeem(w.env, await codeFrom(w.env, phone), WATCH, 'Apple Watch')).json();
  assert.equal((await w.ask('/api/me', { token })).body.devices, 1);
  assert.equal((await w.ask('/api/me', { token })).body.devices, 1);
});

test('five Watches at most, counted apart from the devices', async () => {
  const w = world();
  const [phone] = await fullSetup(w.env);
  for (let i = 0; i < 5; i++) assert.ok(await pairWatch(w.env, phone));
  const res = await redeem(w.env, await codeFrom(w.env, phone), WATCH, 'Apple Watch');
  assert.equal(res.status, 409);
  assert.match((await res.json()).error, /^you already have 5 watches paired/);
});

test('a Watch cannot make a code, remove a device, delete the setup or keep a restore ticket', async () => {
  const w = world();
  const { phone, watch } = await withWatch(w.env);
  const id = await idOf(w, phone);
  for (const [method, path] of [
    ['POST', '/api/me/pair-code'],
    ['DELETE', `/api/me/devices/${id}`],
    ['DELETE', '/api/me'],
    ['POST', '/api/me/restore-ticket'],
  ]) {
    const { status, body } = await w.ask(path, watch, method);
    assert.deepEqual([status, body], [403, { error: 'do this on your iPhone' }], path);
  }
  assert.equal(await status(w, phone), 200);
});

test('a device unused for 150 days is not listed, takes no place, and its codes and Watches are no good', async () => {
  const w = world();
  const [phone, ...others] = await fullSetup(w.env);
  const old = { token: others[2].token };
  const hash = w.rows("SELECT token_hash FROM sessions WHERE name = 'Old iPhone'")[0].token_hash;
  await pairWatch(w.env, old, 'Its Watch');
  const code = await codeFrom(w.env, old);
  w.db._db.prepare('UPDATE sessions SET last_seen = last_seen - ? WHERE token_hash = ?').run(151 * DAY, hash);
  w.db._db.prepare("UPDATE sessions SET expires = 1 WHERE kind = 'web'").run();
  assert.deepEqual(
    (await devicesOf(w, phone)).map((d) => d.name),
    ['iPhone', 'Pixel 9', 'MacBook'],
  );
  assert.equal((await w.ask('/api/me', phone)).body.devices, 3);
  assert.equal((await redeem(w.env, code)).status, 400);
  assert.equal((await redeem(w.env, await codeFrom(w.env, phone))).status, 200);
});

test('a browser pairs with JSON of its own site, and is given the cookie every other browser session has', async () => {
  const w = world();
  const phone = { token: await startOn(w.env) };
  const code = await codeFrom(w.env, phone);
  const form = await w.ask('/api/pair/web', { headers: { 'content-type': 'text/plain' } }, 'POST');
  assert.equal(form.status, 403);
  const res = await redeemInBrowser(w.env, code);
  assert.deepEqual(await res.json(), { ok: true });
  assert.match(res.headers.get('set-cookie'), /^__Host-tm_s=\S+; Path=\/; HttpOnly; Secure; SameSite=Lax; Max-Age=12960000$/);
  assert.equal((await w.ask('/api/me', { cookie: cookieOf(res) })).body.kind, 'web');
});

test('a browser that asks for another setup than the page it shows changes nothing', async () => {
  const w = world();
  const phone = { token: await startOn(w.env) };
  const cookie = await cookieFor(w.env);
  const code = await codeFrom(w.env, phone);
  const before = w.everything();
  for (const named of [null, 'another']) {
    const res = await redeemInBrowser(w.env, code, { cookie, headers: { ...SAFARI, 'x-terminus-account': named } });
    assert.equal(res.status, 412, String(named));
    assert.equal((await res.json()).otherAccount, true);
  }
  assert.deepEqual(w.everything(), before);
});
