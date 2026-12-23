import test from 'node:test';
import assert from 'node:assert/strict';

import { ADDRESS, signInWorld } from './_signin.mjs';
import { timingOf } from '../src/timing.ts';
import '../src/site/mail.ts';

const LOGIN_CHECKS = ['d1 SELECT blocklist', 'd1 recent', 'kv mail', 'kv mailhour'];
const START_CHECKS = ['d1 SELECT blocklist', 'd1 recent', 'kv held', 'kv mail', 'kv mailhour'];
const CODE_CHECKS = ['kv code', 'kv wrongcodes'];

const START = { path: '/api/auth/app/start', body: { email: ADDRESS, name: 'Phone' } };
const LOGIN = { path: '/api/auth/login', body: { email: ADDRESS } };

const took = ({ res, rounds }) => ({ rounds, d1Trips: timingOf(res).d1Trips });

for (const { path, body, given: ways, rounds, d1Trips } of [
  { ...LOGIN, given: [], rounds: [LOGIN_CHECKS, ['kv mailhour'], ['d1 batch of 2']], d1Trips: 3 },
  { ...LOGIN, given: ['blocked'], rounds: [LOGIN_CHECKS], d1Trips: 2 },
  { ...LOGIN, given: ['recent'], rounds: [LOGIN_CHECKS], d1Trips: 2 },
  { ...LOGIN, given: ['cooling'], rounds: [LOGIN_CHECKS], d1Trips: 2 },
  { ...LOGIN, given: ['noBudget'], rounds: [LOGIN_CHECKS], d1Trips: 2 },
  { ...START, given: [], rounds: [START_CHECKS, ['kv mailhour'], ['d1 batch of 2']], d1Trips: 3 },
  { ...START, given: ['held'], rounds: [START_CHECKS], d1Trips: 2 },
  { ...START, given: ['recent'], rounds: [START_CHECKS], d1Trips: 2 },
  { ...START, given: ['cooling'], rounds: [START_CHECKS], d1Trips: 2 },
  { ...START, given: ['noBudget'], rounds: [START_CHECKS], d1Trips: 2 },
  { ...START, given: ['blocked'], rounds: [START_CHECKS, ['d1 batch of 2']], d1Trips: 3 },
]) {
  test(`POST ${path}, ${ways.join(', ') || 'nothing in the way'}: its checks are one wait`, async () => {
    const { state, post, given } = await signInWorld();
    for (const way of ways) await given[way]();
    state.inRounds = true;
    assert.deepEqual(took(await post(path, body)), { rounds, d1Trips });
  });
}

test('POST /api/auth/code: the code and the day’s wrong ones are one wait, whether or not a code is there', async () => {
  const { state, email, post } = await signInWorld();
  const enter = (code) => post('/api/auth/code', { email: ADDRESS, code });
  state.inRounds = true;
  assert.deepEqual(took(await enter('222222')), { rounds: [CODE_CHECKS], d1Trips: 0 });
  await post(LOGIN.path, LOGIN.body);
  const code = email.lastCode();
  assert.deepEqual(took(await enter(code === '222222' ? '333333' : '222222')), {
    rounds: [CODE_CHECKS, ['d1 UPDATE magic_links'], ['kv wrongcodes']],
    d1Trips: 1,
  });
  assert.deepEqual(took(await enter(code)), {
    rounds: [CODE_CHECKS, ['d1 UPDATE magic_links'], ['d1 SELECT magic_links'], ['d1 SELECT users'], ['d1 batch of 3']],
    d1Trips: 4,
  });
});

test('POST /api/auth/app/poll: one D1 trip while it waits, and no KV', async () => {
  const { env, state, post } = await signInWorld();
  const { body: asked } = await post(START.path, START.body);
  const poll = () => post('/api/auth/app/poll', asked);
  state.inRounds = true;
  const waiting = await poll();
  assert.equal(waiting.body.status, 'pending');
  assert.deepEqual(took(waiting), { rounds: [['d1 SELECT login_requests']], d1Trips: 1 });
  env.DB._db.exec("UPDATE login_requests SET status = 'approved'");
  const approved = await poll();
  assert.equal(approved.body.status, 'approved');
  assert.deepEqual(took(approved), {
    rounds: [['d1 SELECT login_requests'], ['d1 SELECT login_requests'], ['d1 SELECT users'], ['d1 batch of 3']],
    d1Trips: 4,
  });
});
