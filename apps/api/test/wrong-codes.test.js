import test from 'node:test';
import assert from 'node:assert/strict';

import { FROZEN_NOW } from './_stubs.mjs';
import { KNOWN, shown, world } from './_form.mjs';
import { ADDRESS, signInWorld } from './_signin.mjs';
import { clearAll } from './_sweeps.mjs';
import { WRONG_CODES_PER_DAY } from '../src/accounts/accounts.ts';

const NEW = 'newcomer@u.nus.edu';
const MIN = 61_000;
const HOUR = 3_600_000;
const wrongFor = (right) => (right === '222222' ? '333333' : '222222');

const guess = async (w, email, code) => shown(await w.post('/api/auth/code', { email, code }, { ip: '10.5.0.1' }));

async function wrongGuesses(w, email, { rounds = 4, from = 0 } = {}) {
  const said = [];
  for (let round = 0; round < rounds; round++) {
    w.later(from + round * MIN);
    await w.login(email);
    const wrong = w.to().at(-1) === email ? wrongFor(w.email.lastCode()) : '222222';
    for (let i = 0; i < 5; i++) said.push(await guess(w, email, wrong));
  }
  return said;
}

const atLast = async (w, email, ms) => {
  w.later(ms);
  await w.login(email);
  return w.email.lastCode();
};

test('a wrong code on the website is answered alike with a code waiting and without, however many there have been', async () => {
  const said = [];
  for (const email of [KNOWN, NEW]) {
    const w = world();
    w.spend('new', 300);
    said.push([...(await wrongGuesses(w, email, { rounds: 6 })), await guess(w, email, '222222')]);
    assert.equal(w.to().includes(email), email === KNOWN);
  }
  assert.deepEqual(said[0], said[1]);
  for (const s of said.flat()) assert.deepEqual(s, said[0][0]);
});

test('a wrong code in an app is answered alike, whatever codes the website sent to the address', async () => {
  const said = [];
  for (const email of [KNOWN, NEW]) {
    const w = world();
    w.spend('new', 300);
    await wrongGuesses(w, email);
    w.later(5 * MIN);
    const asked = await (await w.post('/api/auth/app/start', { email, name: 'x' })).json();
    const wrong = wrongFor(w.email.lastCode());
    const got = [];
    for (let i = 0; i < 6; i++) got.push(await shown(await w.post('/api/auth/app/code', { ...asked, code: wrong })));
    said.push(got);
  }
  assert.deepEqual(said[0], said[1]);
  assert.deepEqual(
    said[0].map((s) => s.body.status),
    ['pending', 'pending', 'pending', 'pending', 'denied', 'denied'],
  );
});

for (const n of [1, 5, 6, WRONG_CODES_PER_DAY + 1])
  test(`guess ${n} does the same work on the website with a code waiting and without`, async () => {
    const did = [];
    for (const waits of [true, false]) {
      const { post, postInRounds, env, email } = await signInWorld();
      if (waits) await post('/api/auth/login', { email: ADDRESS });
      const code = waits ? wrongFor(email.lastCode()) : '222222';
      const guessed = ['/api/auth/code', { email: ADDRESS, code }];
      for (let i = 1; i < n; i++) await post(...guessed);
      const { rounds, wrote, status, body } = await postInRounds([['d1 batch of 2']], ...guessed);
      did.push({ rounds, wrote, status, body });
      const counted = env.DB._db.prepare('SELECT address, n FROM wrong_codes ORDER BY address').all();
      assert.equal(
        counted.reduce((sum, r) => sum + r.n, 0),
        n,
        'every guess writes a count',
      );
    }
    assert.deepEqual(did[0], did[1]);
  });

test('after the day’s wrong codes no code is checked, on the website or in an app, and the link still works', async () => {
  const w = world();
  await wrongGuesses(w, KNOWN);
  const right = await atLast(w, KNOWN, 5 * MIN);
  const link = w.email.lastToken();
  const refused = await guess(w, KNOWN, right);
  assert.equal(refused.status, 400);
  assert.deepEqual(refused, await guess(w, KNOWN, wrongFor(right)), 'a right code is not told apart from a wrong one');

  w.later(7 * MIN);
  const asked = await (await w.post('/api/auth/app/start', { email: KNOWN, name: 'x' })).json();
  const inApp = await w.post('/api/auth/app/code', { ...asked, code: w.email.lastCode() });
  assert.equal(inApp.status, 400);
  assert.equal(w.row('SELECT status FROM login_requests').status, 'pending');

  assert.equal((await w.post('/auth/verify', null, { form: { t: link } })).status, 303);
  const next = await atLast(w, KNOWN, 24 * HOUR);
  assert.equal((await guess(w, KNOWN, next)).status, 200, 'the next day codes work again');
});

test('guesses arriving together are each counted: no more than the day’s wrong codes are ever checked', async () => {
  const w = world();
  for (let round = 0; round < 6; round++) {
    const right = await atLast(w, KNOWN, round * MIN);
    const got = await Promise.all(Array.from({ length: 9 }, () => guess(w, KNOWN, wrongFor(right))));
    assert.ok(got.every((g) => g.status === 400));
  }
  assert.equal(w.row("SELECT n FROM wrong_codes WHERE address != ''").n, 6 * 5);
  const right = await atLast(w, KNOWN, 7 * MIN);
  assert.equal((await guess(w, KNOWN, right)).status, 400);
});

test('guessing at an address with no code waiting takes nothing from the codes sent to it later', async () => {
  const w = world();
  for (let i = 0; i < 9; i++) await guess(w, KNOWN, '222222');
  w.later(MIN);
  for (let i = 0; i < 9; i++) await guess(w, KNOWN, '222222');
  w.later(2 * MIN);
  for (let i = 0; i < 9; i++) await guess(w, KNOWN, '222222');
  const right = await atLast(w, KNOWN, 3 * MIN);
  assert.equal((await guess(w, KNOWN, right)).status, 200);
  assert.deepEqual({ ...w.row('SELECT address, n FROM wrong_codes') }, { address: '', n: 27 });
});

test('the counts keep no address, and go when their day is over', async () => {
  const w = world();
  await wrongGuesses(w, KNOWN, { rounds: 1 });
  assert.match(w.row("SELECT address FROM wrong_codes WHERE address != ''").address, /^[0-9a-f]{64}$/);
  await clearAll(w.db, FROZEN_NOW);
  assert.ok(w.row('SELECT 1 FROM wrong_codes'));
  await clearAll(w.db, FROZEN_NOW + 24 * HOUR);
  assert.equal(w.row('SELECT 1 FROM wrong_codes'), undefined);
});
