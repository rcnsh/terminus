import test from 'node:test';
import assert from 'node:assert/strict';

import { FROZEN_NOW } from './_stubs.mjs';
import { ANDROID, cookieFor, joinInBrowser, joinWith, startOn } from './_caller.mjs';
import { DAY, status, withWatch, world } from './_setups.mjs';
import { deleteIdleAccounts } from '../src/ops/monitor.ts';
import { quietly } from './_quiet.mjs';

const seen = (w) => w.rows('SELECT last_seen FROM users')[0].last_seen;

async function sweptAt(w, ms) {
  w.at(ms);
  await quietly(() => deleteIdleAccounts(w.env, FROZEN_NOW + ms));
  return w.users().length;
}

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
  for (const path of ['/api/me', '/api/me/next', '/api/me/profile']) {
    const w = world();
    const phone = { token: await startOn(w.env) };
    const browser = { cookie: await joinInBrowser(w.env, phone) };
    const cookieAt = async (ms) => {
      w.at(ms);
      const { status: said, cookie } = await w.ask(path, browser);
      return [said, cookie && /Max-Age=(\d+)/.exec(cookie)[1]];
    };
    assert.deepEqual(await cookieAt(DAY / 2), [200, null], path);
    assert.deepEqual(await cookieAt(100 * DAY), [200, '12960000'], path);
    assert.deepEqual(await cookieAt(249 * DAY), [200, '12960000'], path);
    assert.deepEqual(await cookieAt(400 * DAY), [401, null], path);
  }
});
