import test from 'node:test';
import assert from 'node:assert/strict';

import { FROZEN_NOW } from './_stubs.mjs';
import { ANDROID, codeFrom, cookieFor, joinInBrowser, joinWith, redeem, startOn } from './_caller.mjs';
import { DAY, status, withWatch, world } from './_setups.mjs';
import { deleteIdleAccounts } from '../src/ops/monitor.ts';
import { quietly } from './_quiet.mjs';

const seen = (w) => w.rows('SELECT last_seen FROM users')[0].last_seen;

async function sweptAt(w, ms) {
  w.at(ms);
  await quietly(() => deleteIdleAccounts(w.env, FROZEN_NOW + ms));
  return w.users().length;
}

test('a setup lasts as long as an activated device when the issuer has left', async () => {
  const w = world();
  const issuer = { token: await startOn(w.env) };
  const { token } = await (await redeem(w.env, await codeFrom(w.env, issuer))).json();
  w.at(60_001);
  assert.equal((await w.ask('/api/me?activate=1', { token })).status, 200);
  assert.equal((await w.ask('/api/auth/logout?replaced=1', issuer, 'POST')).status, 200);
  assert.equal(await sweptAt(w, 150 * DAY + 1), 1);
  assert.equal(await status(w, { token }), 200);
});

test('a setup goes 150 days after its last use, by an app, a browser or an API key', async () => {
  for (const use of [
    async (w, { phone }) => w.ask('/api/me/next', phone),
    async (w, { browser }) => w.ask('/api/me', browser),
    async (w, { key }) => w.ask('/api/lines?stop=PGP', { headers: { 'x-api-key': key } }),
  ]) {
    const w = world();
    const browser = { cookie: await cookieFor(w.env) };
    const phone = { token: await joinWith(w.env, browser, ANDROID, 'Pixel 9') };
    const { key } = (await w.ask('/api/me/keys', browser, 'POST', { name: 'Script' })).body;
    w.at(100 * DAY);
    await use(w, { phone, browser, key });
    assert.equal(await sweptAt(w, 249 * DAY), 1, String(use));
    assert.equal(await sweptAt(w, 251 * DAY), 0, String(use));
  }
});

test('an API key in use writes to its setup once an hour at most', async () => {
  const w = world();
  const browser = { cookie: await cookieFor(w.env) };
  const { key } = (await w.ask('/api/me/keys', browser, 'POST', { name: 'Script' })).body;
  const at = async (minutes) => {
    w.at(minutes * 60_000);
    await w.ask('/api/lines?stop=PGP', { headers: { 'x-api-key': key } });
    return (seen(w) - FROZEN_NOW) / 60_000;
  };
  assert.deepEqual([await at(30), await at(61), await at(90), await at(122)], [0, 61, 61, 122]);
});

test('an API key keeps no setup that nobody can reach any more', async () => {
  const w = world();
  const browser = { cookie: await cookieFor(w.env) };
  const phone = { token: await startOn(w.env) };
  const { key } = (await w.ask('/api/me/keys', browser, 'POST', { name: 'Script' })).body;
  const [{ user_id: user }] = w.rows('SELECT user_id FROM api_keys');
  const held = () => w.rows('SELECT last_seen FROM users WHERE id = ?', user)[0];
  const use = async (ms) => {
    w.at(ms);
    assert.equal((await w.ask('/api/lines?stop=PGP', { headers: { 'x-api-key': key } })).status, 200);
  };
  await use(149 * DAY);
  assert.equal(held().last_seen, FROZEN_NOW + 149 * DAY, 'its browser can still open it');
  await use(151 * DAY);
  assert.equal(held().last_seen, FROZEN_NOW + 149 * DAY, 'its browser has expired');
  await sweptAt(w, 300 * DAY);
  assert.equal(held(), undefined);
  assert.equal((await w.ask('/api/lines?stop=PGP', { headers: { 'x-api-key': key } })).status, 401);
  assert.equal(await status(w, phone), 401);
});

test('neither a Watch nor a session nobody has used lets an API key keep a setup', async () => {
  for (const change of ['phone = token_hash', 'unused = 1']) {
    const w = world();
    const browser = { cookie: await cookieFor(w.env) };
    const { key } = (await w.ask('/api/me/keys', browser, 'POST', { name: 'Script' })).body;
    w.db.exec(`UPDATE sessions SET ${change}`);
    w.at(DAY);
    await w.ask('/api/lines?stop=PGP', { headers: { 'x-api-key': key } });
    assert.equal(seen(w), FROZEN_NOW, change);
  }
});

test('a Watch in use does not keep its setup or its phone', async () => {
  const w = world();
  const { phone, watch } = await withWatch(w.env);
  w.at(100 * DAY);
  assert.equal(await status(w, watch), 200);
  assert.equal(seen(w), FROZEN_NOW);
  assert.equal(await sweptAt(w, 151 * DAY), 0);
  assert.deepEqual([await status(w, phone), await status(w, watch)], [401, 401]);
});

test('a browser session lasts 150 days from its last use, and its cookie as long, whichever page used it', async () => {
  for (const path of ['/api/me/next', '/api/me/profile']) {
    const w = world();
    const phone = { token: await startOn(w.env) };
    const browser = { cookie: await joinInBrowser(w.env, phone) };
    const cookieAt = async (ms) => {
      w.at(ms);
      assert.equal((await w.ask(path, browser)).cookie, null);
      const { status: said, cookie } = await w.ask('/api/me', { ...browser, headers: { 'x-terminus-renew': '1' } });
      return [said, cookie && /Max-Age=(\d+)/.exec(cookie)[1]];
    };
    assert.deepEqual(await cookieAt(DAY / 2), [200, null], path);
    assert.deepEqual(await cookieAt(100 * DAY), [200, '12960000'], path);
    assert.deepEqual(await cookieAt(249 * DAY), [200, '12960000'], path);
    assert.deepEqual(await cookieAt(400 * DAY), [401, null], path);
  }
});
