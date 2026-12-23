import test from 'node:test';
import assert from 'node:assert/strict';

import { ADDRESS, signInWorld } from './_signin.mjs';
import { FROZEN_NOW } from './_stubs.mjs';

const CHECK_EMAIL = [200, { ok: true, message: 'Check your email for a sign-in code.' }];
const BUSY = [429, { error: 'sign-in is busy, try again in a minute' }];
const COOLDOWN = [429, { error: 'an email was sent to that address a moment ago; wait a minute and try again' }];
const UNSENT = [502, { error: 'could not send the email, try again later' }];
const HELD = [
  403,
  {
    error:
      'a sign-in to that address was turned down recently, so the app cannot ask again for a few hours; pair this device from the website instead',
  },
];
const STARTED = [201, ['request', 'poll', 'match', 'expires']];

const WEB_ROW = ['DELETE magic_links', 'INSERT magic_links'];
const APP_ROW = ['DELETE login_requests', 'INSERT login_requests'];

const LOGIN = [
  { given: [], reply: CHECK_EMAIL, wrote: ['take mail:global', 'put mailhour 1', ...WEB_ROW, 'put code', 'email', 'put mail 1'] },
  { given: ['recent'], reply: CHECK_EMAIL, wrote: [] },
  { given: ['cooling'], reply: CHECK_EMAIL, wrote: [] },
  { given: ['noBudget'], reply: CHECK_EMAIL, wrote: [] },
  { given: ['blocked'], reply: CHECK_EMAIL, wrote: ['take mail:global'] },
  { given: ['blocked', 'recent', 'cooling', 'noBudget'], reply: CHECK_EMAIL, wrote: ['take mail:global'] },
  { given: ['busy'], reply: BUSY, wrote: ['take mail:global'] },
  { given: ['busy', 'blocked'], reply: BUSY, wrote: ['take mail:global'] },
  { given: ['busy', 'cooling'], reply: CHECK_EMAIL, wrote: [] },
  {
    given: ['mailFails'],
    reply: UNSENT,
    wrote: ['take mail:global', 'put mailhour 1', ...WEB_ROW, 'put code', 'email', 'DELETE magic_links', 'forget code'],
  },
  {
    given: ['kvFails', 'cooling', 'noBudget'],
    reply: CHECK_EMAIL,
    wrote: ['take mail:global', 'put mailhour 1', ...WEB_ROW, 'put code', 'email', 'put mail 1'],
  },
  { given: ['noBlocklist', 'cooling'], reply: UNSENT, wrote: [] },
  { given: ['noRecent', 'cooling'], reply: UNSENT, wrote: [] },
  { given: ['noRecent', 'blocked'], reply: CHECK_EMAIL, wrote: ['take mail:global'] },
  { given: ['noRecent', 'blocked', 'busy'], reply: BUSY, wrote: ['take mail:global'] },
];

const START = [
  { given: [], reply: STARTED, wrote: ['take mail:app', 'put mailhour 1', ...APP_ROW, 'email', 'put mail 1'], row: 'pending' },
  { given: ['held'], reply: HELD, wrote: [] },
  { given: ['held', 'recent', 'cooling', 'noBudget', 'blocked', 'busy'], reply: HELD, wrote: [] },
  { given: ['recent'], reply: COOLDOWN, wrote: [] },
  { given: ['cooling'], reply: COOLDOWN, wrote: [] },
  { given: ['noBudget'], reply: COOLDOWN, wrote: [] },
  { given: ['blocked'], reply: STARTED, wrote: ['take mail:app', ...APP_ROW, 'put mail 1'], row: 'blocked' },
  { given: ['blocked', 'noBudget'], reply: STARTED, wrote: ['take mail:app', ...APP_ROW, 'put mail 1'], row: 'blocked' },
  { given: ['blocked', 'cooling'], reply: COOLDOWN, wrote: [] },
  { given: ['blocked', 'recent'], reply: COOLDOWN, wrote: [] },
  { given: ['busy'], reply: BUSY, wrote: ['take mail:app'] },
  { given: ['busy', 'blocked'], reply: BUSY, wrote: ['take mail:app'] },
  {
    given: ['mailFails'],
    reply: UNSENT,
    wrote: ['take mail:app', 'put mailhour 1', ...APP_ROW, 'email', 'DELETE login_requests'],
  },
  {
    given: ['kvFails', 'held', 'cooling', 'noBudget'],
    reply: STARTED,
    wrote: ['take mail:app', 'put mailhour 1', ...APP_ROW, 'email', 'put mail 1'],
    row: 'pending',
  },
  { given: ['noDatabase', 'held'], reply: HELD, wrote: [] },
  { given: ['noRecent', 'cooling'], reply: UNSENT, wrote: [] },
  { given: ['noBlocklist', 'recent'], reply: COOLDOWN, wrote: [] },
  { given: ['noBlocklist', 'cooling'], reply: COOLDOWN, wrote: [] },
  { given: ['noBlocklist'], reply: UNSENT, wrote: [] },
  { given: ['noBlocklist', 'noBudget'], reply: UNSENT, wrote: [] },
];

const named = (given) => given.join(', ') || 'nothing in the way';

for (const { given: ways, reply, wrote } of LOGIN) {
  test(`POST /api/auth/login, ${named(ways)}: the same reply and the same writes`, async () => {
    const { post, given } = await signInWorld();
    for (const way of ways) await given[way]();
    const got = await post('/api/auth/login', { email: ADDRESS });
    assert.deepEqual([got.status, got.body], reply);
    assert.deepEqual(got.wrote, wrote);
  });
}

for (const { given: ways, reply, wrote, row } of START) {
  test(`POST /api/auth/app/start, ${named(ways)}: the same reply and the same writes`, async () => {
    const { env, post, given } = await signInWorld();
    for (const way of ways) await given[way]();
    const got = await post('/api/auth/app/start', { email: ADDRESS, name: 'Phone' });
    assert.deepEqual([got.status, reply === STARTED ? Object.keys(got.body) : got.body], reply);
    assert.deepEqual(got.wrote, wrote);
    assert.equal(env.DB._db.prepare('SELECT status FROM login_requests').get()?.status, row);
  });
}

const WRONG = [400, { error: 'that code is wrong or has expired' }];
const LOCKED = [400, { error: 'too many wrong codes for this address today; use the link in the email' }];
const SPENT_A_TRY = 'UPDATE magic_links';

async function codeSent() {
  const world = await signInWorld();
  await world.post('/api/auth/login', { email: ADDRESS });
  const right = world.email.lastCode();
  const wrong = right === '222222' ? '333333' : '222222';
  return { ...world, right, wrong, enter: (code) => world.post('/api/auth/code', { email: ADDRESS, code }) };
}

test('POST /api/auth/code: the right code signs in, once', async () => {
  const { enter, right } = await codeSent();
  const got = await enter(right);
  assert.deepEqual([got.status, got.body], [200, { ok: true }]);
  assert.deepEqual(got.wrote, [SPENT_A_TRY, 'INSERT users', 'INSERT sessions', 'DELETE magic_links', 'forget code']);
  const again = await enter(right);
  assert.deepEqual([again.status, again.body, again.wrote], [...WRONG, []]);
});

test('POST /api/auth/code: a wrong code is counted, and the fifth forgets the code', async () => {
  const { enter, wrong, right } = await codeSent();
  for (const n of [1, 2, 3, 4, 5]) {
    const got = await enter(wrong);
    assert.deepEqual([got.status, got.body], WRONG);
    assert.deepEqual(got.wrote, [SPENT_A_TRY, `put wrongcodes ${n}`, ...(n === 5 ? ['forget code'] : [])]);
  }
  const late = await enter(right);
  assert.deepEqual([late.status, late.body, late.wrote], [...WRONG, []]);
});

test('POST /api/auth/code: an address out of tries is told so only while a code waits, and nothing is written', async () => {
  const { enter, given, right } = await codeSent();
  await given.lockedOut();
  const locked = await enter(right);
  assert.deepEqual([locked.status, locked.body, locked.wrote], [...LOCKED, []]);

  const none = await signInWorld();
  await none.given.lockedOut();
  const got = await none.post('/api/auth/code', { email: ADDRESS, code: '222222' });
  assert.deepEqual([got.status, got.body, got.wrote], [...WRONG, []]);
});

test('POST /api/auth/code: a code past its time is the same as none, locked or not', async () => {
  for (const locked of [false, true]) {
    const { enter, given, right } = await codeSent();
    if (locked) await given.lockedOut();
    Date.now = () => FROZEN_NOW + 16 * 60_000;
    const got = await enter(right);
    assert.deepEqual([got.status, got.body, got.wrote], [...WRONG, []]);
  }
});

test('POST /api/auth/code: with KV failing there is no code to check, and nothing is written', async () => {
  const { enter, given, right } = await codeSent();
  await given.kvFails();
  const got = await enter(right);
  assert.deepEqual([got.status, got.body, got.wrote], [...WRONG, []]);
});
