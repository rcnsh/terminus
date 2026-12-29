import test from 'node:test';
import assert from 'node:assert/strict';

import { ANDROID, IPHONE, MAC, WATCH, cookieFor, joinWith, send, startOn } from './_caller.mjs';
import { DAY, FULL, devicesOf, fullSetup, idOf, status, world } from './_setups.mjs';
import { hashToken } from '../src/accounts/accounts.ts';

const USED = { error: 'that restore ticket no longer works' };
const ticketFor = async (w, by) => (await w.ask('/api/me/restore-ticket', by, 'POST')).body.ticket;
const restore = (w, ticket, headers = IPHONE, name = 'New iPhone') => w.ask('/api/restore', { headers }, 'POST', { ticket, name });

test('a restored phone rejoins its setup as a new device with its own key, and the old one keeps working', async () => {
  const w = world();
  const old = { token: await startOn(w.env) };
  await w.ask('/api/me/profile', old, 'PUT', { gapHours: 3 });
  const ticket = await ticketFor(w, old);
  const { status: said, body } = await restore(w, ticket);
  assert.equal(said, 200);
  assert.deepEqual(Object.keys(body), ['token', 'ticket']);
  assert.notEqual(body.token, old.token);
  assert.notEqual(body.ticket, ticket);
  const phone = { token: body.token };
  assert.equal((await w.ask('/api/me/profile', phone)).body.gapHours, 3);
  assert.deepEqual(
    (await devicesOf(w, phone)).map((d) => [d.name, d.platform, d.current]),
    [
      ['iPhone', 'ios', false],
      ['New iPhone', 'ios', true],
    ],
  );
  assert.equal((await w.ask('/api/me', old)).body.devices, 2);
});

test('a ticket is stored as its hash only, against the phone that asked', async () => {
  const w = world();
  const phone = { token: await startOn(w.env) };
  const ticket = await ticketFor(w, phone);
  assert.ok(!JSON.stringify(w.everything()).includes(ticket));
  assert.equal(w.rows('SELECT restore_hash FROM sessions')[0].restore_hash, await hashToken(ticket));
});

test('a ticket works once, and the original phone can back up with a fresh one', async () => {
  const w = world();
  const old = { token: await startOn(w.env) };
  const ticket = await ticketFor(w, old);
  const first = (await restore(w, ticket)).body;
  assert.equal(await status(w, first), 200);
  assert.equal((await restore(w, ticket)).status, 400);
  assert.equal((await w.ask('/api/me', old)).body.hasRestoreTicket, false);
  assert.equal((await w.ask('/api/me', first)).body.hasRestoreTicket, true);
  const fresh = await ticketFor(w, old);
  assert.equal((await w.ask('/api/me', old)).body.hasRestoreTicket, true);
  assert.equal((await restore(w, fresh)).status, 200);
  await w.ask(`/api/me/devices/${await idOf(w, old)}`, first, 'DELETE');
  const gone = await restore(w, ticket);
  assert.deepEqual([gone.status, gone.body], [400, USED]);
  assert.equal((await restore(w, first.ticket)).status, 200);
});

test('a ticket ends with its phone, however the phone goes', async () => {
  for (const end of [
    (w, by) => w.ask('/api/auth/logout', by, 'POST'),
    (w, by) => w.ask('/api/me', by, 'DELETE'),
    (w) => w.db._db.prepare("UPDATE sessions SET last_seen = last_seen - ? WHERE name = 'iPhone'").run(151 * DAY),
  ]) {
    const w = world();
    const phone = { token: await startOn(w.env) };
    await joinWith(w.env, phone, MAC, 'MacBook');
    const ticket = await ticketFor(w, phone);
    await end(w, phone);
    const got = await restore(w, ticket);
    assert.deepEqual([got.status, got.body], [400, USED], String(end));
  }
});

test('a new ticket takes the place of the last', async () => {
  const w = world();
  const phone = { token: await startOn(w.env) };
  const [first, second] = [await ticketFor(w, phone), await ticketFor(w, phone)];
  assert.equal((await restore(w, first)).status, 400);
  assert.equal((await restore(w, second)).status, 200);
});

test('a restore whose reply was lost is tried again without leaving a second device', async () => {
  const w = world();
  const old = { token: await startOn(w.env) };
  const ticket = await ticketFor(w, old);
  const lost = (await restore(w, ticket)).body;
  const got = (await restore(w, ticket)).body;
  assert.equal(w.rows('SELECT 1 FROM sessions').length, 2);
  assert.equal(await status(w, lost), 401);
  assert.equal(await status(w, got), 200);
  assert.equal((await restore(w, lost.ticket)).status, 400);
});

test('a lost reply takes no place on a setup with one place left', async () => {
  const w = world();
  const [phone, , , last] = await fullSetup(w.env);
  await w.ask('/api/auth/logout', last, 'POST');
  const ticket = await ticketFor(w, phone);
  await restore(w, ticket);
  assert.equal((await restore(w, ticket)).status, 200);
});

test('a restore onto a full setup is refused in words, changes nothing and works once there is room', async () => {
  const w = world();
  const [phone, android] = await fullSetup(w.env);
  const ticket = await ticketFor(w, phone);
  const before = w.everything();
  const got = await restore(w, ticket);
  assert.deepEqual([got.status, got.body], [409, { error: FULL }]);
  assert.deepEqual(w.everything(), before);
  await w.ask('/api/auth/logout', android, 'POST');
  assert.equal((await restore(w, ticket)).status, 200);
});

test('only a phone’s app keeps a ticket, and a Watch trades none', async () => {
  const w = world();
  for (const by of [{ token: await startOn(w.env, MAC, 'MacBook') }, { cookie: await cookieFor(w.env) }]) {
    const { status: said, body } = await w.ask('/api/me/restore-ticket', by, 'POST');
    assert.deepEqual([said, body], [403, { error: 'only a phone can keep a restore ticket' }]);
  }
  const phone = { token: await startOn(w.env, ANDROID, 'Pixel 9') };
  const ticket = await ticketFor(w, phone);
  assert.equal((await restore(w, ticket, WATCH, 'Apple Watch')).status, 400);
  assert.equal((await restore(w, ticket, ANDROID, 'Pixel 11')).status, 200);
});

test('only a phone trades a ticket, by its header or its platform', async () => {
  const w = world();
  const ticket = await ticketFor(w, { token: await startOn(w.env) });
  const before = w.everything();
  const ONLY = { error: 'only a phone can use a restore ticket' };
  for (const [headers, platform] of [
    [MAC, undefined],
    [MAC, 'ios'],
    [WATCH, undefined],
    [{}, 'mac'],
    [{}, 'web'],
    [{}, undefined],
  ]) {
    const got = await w.ask('/api/restore', { headers }, 'POST', { ticket, platform });
    assert.deepEqual([got.status, got.body], [400, ONLY], JSON.stringify([headers, platform]));
  }
  const zh = await restore(w, ticket, { ...MAC, 'accept-language': 'zh-CN' });
  assert.match(zh.body.error, /[\u4e00-\u9fff]/);
  assert.deepEqual(w.everything(), before);
  assert.equal((await w.ask('/api/restore', {}, 'POST', { ticket, platform: 'android' })).status, 200);
});

test('a missing, made-up or malformed ticket is refused, in the reader’s language', async () => {
  const w = world();
  for (const ticket of [undefined, null, '', 'made-up', 7, {}]) {
    const got = await restore(w, ticket);
    assert.deepEqual([got.status, got.body], [400, USED], String(ticket));
  }
  const zh = await restore(w, 'made-up', { ...IPHONE, 'accept-language': 'zh-CN' });
  assert.match(zh.body.error, /[\u4e00-\u9fff]/);
});

test('restoring is held to the same limits as pairing', async () => {
  const w = world();
  const phone = { token: await startOn(w.env) };
  const ticket = await ticketFor(w, phone);
  const before = w.everything();
  const asked = [];
  for (const name of ['RL_AUTH', 'RL_PAIR']) {
    const env = { ...w.env, [name]: { limit: async ({ key }) => (asked.push(key), { success: false }) } };
    assert.equal((await send(env, '/api/restore', { method: 'POST', body: { ticket } })).status, 429, name);
  }
  assert.deepEqual(asked, ['pair:unknown', 'pair:global']);
  assert.deepEqual(w.everything(), before);
});

test('a pending restore cannot survive rotation of its source ticket or grant further restores', async () => {
  const w = world();
  const old = { token: await startOn(w.env) };
  const pending = (await restore(w, await ticketFor(w, old))).body;
  assert.equal((await restore(w, pending.ticket)).status, 400);
  const fresh = await ticketFor(w, old);
  assert.equal(await status(w, pending), 401);
  assert.equal((await restore(w, fresh)).status, 200);
});

test('discarding a restored key the phone could not save leaves its backup usable', async () => {
  for (const query of ['', '?replaced=1']) {
    const w = world();
    const source = { token: await startOn(w.env) };
    const ticket = await ticketFor(w, source);
    const pending = (await restore(w, ticket)).body;
    assert.equal((await w.ask('/api/auth/logout' + query, pending, 'POST')).status, 200);
    assert.equal(await status(w, pending), 401);
    assert.equal((await restore(w, ticket)).status, 200);
  }
});
