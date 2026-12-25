import test from 'node:test';
import assert from 'node:assert/strict';

import { FROZEN_NOW } from './_stubs.mjs';
import { cookieOf, world } from './_form.mjs';

const EXPIRED = 5_000;

async function afterAFlood() {
  const w = world();
  const cookie = cookieOf(await w.post('/api/auth/anon/web', {}));
  const { id } = w.row('SELECT id FROM users WHERE email IS NULL');
  const add = w.db._db.prepare('INSERT INTO pair_codes (code, user_id, expires) VALUES (?, ?, ?)');
  for (let i = 0; i < EXPIRED; i++) add.run(`OLD${i}`, 'known', FROZEN_NOW - 1);
  const make = () => w.post('/api/me/pair-code', {}, { cookie });
  const count = (who) => w.row('SELECT COUNT(*) AS n FROM pair_codes WHERE user_id = ?', who).n;
  return { ...w, id, add, make, count };
}

test('making a pairing code replaces that account’s own and leaves every other row, expired ones too', async () => {
  const w = await afterAFlood();
  const first = await (await w.make()).json();
  const second = await (await w.make()).json();
  assert.equal(w.count(w.id), 1);
  assert.equal(w.count('known'), EXPIRED, 'the cron’s to clear');
  const pair = (code) => w.post('/api/pair', { code, name: 'w' }, { headers: { 'x-terminus-client': 'ios-watch/3.13.0' } });
  assert.equal((await pair(first.code)).status, 400);
  assert.equal((await pair(second.code)).status, 200);
});

test('a new code that an expired row still holds takes its place, and one in use is left alone', async (t) => {
  for (const [expires, status, owner] of [
    [FROZEN_NOW - 1, 200, 'mine'],
    [FROZEN_NOW + 60_000, 500, 'known'],
  ]) {
    const w = await afterAFlood();
    t.mock.method(crypto, 'getRandomValues', (b) => b.fill(0));
    w.add.run('222222', 'known', expires);
    const error = t.mock.method(console, 'error', () => {});
    assert.equal((await w.make()).status, status);
    error.mock.restore();
    t.mock.restoreAll();
    assert.equal(w.row("SELECT user_id FROM pair_codes WHERE code = '222222'").user_id, owner === 'mine' ? w.id : owner);
  }
});
