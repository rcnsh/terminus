import test from 'node:test';
import assert from 'node:assert/strict';

import { ADDRESS, signInWorld } from './_signin.mjs';
import { timingOf } from '../src/timing.ts';

const LOGIN_CHECKS = ['d1 batch of 2'];
const START_CHECKS = ['d1 SELECT blocklist', 'kv held'];
const BEHIND_THE_REPLY = ['d1 UPDATE inbox_mail'];

const START = { path: '/api/auth/app/start', body: { email: ADDRESS, name: 'Phone' } };
const LOGIN = { path: '/api/auth/login', body: { email: ADDRESS } };

const d1TripsOf = ({ res }) => timingOf(res).d1Trips;

for (const { path, body, given: ways, rounds, d1Trips } of [
  { ...LOGIN, given: [], rounds: [LOGIN_CHECKS, ['d1 batch of 3'], BEHIND_THE_REPLY], d1Trips: 2 },
  { ...LOGIN, given: ['blocked'], rounds: [LOGIN_CHECKS], d1Trips: 1 },
  { ...LOGIN, given: ['cooling'], rounds: [LOGIN_CHECKS], d1Trips: 1 },
  { ...LOGIN, given: ['noBudget'], rounds: [LOGIN_CHECKS], d1Trips: 1 },
  { ...START, given: [], rounds: [START_CHECKS, ['d1 batch of 3'], BEHIND_THE_REPLY], d1Trips: 2 },
  { ...START, given: ['held'], rounds: [START_CHECKS], d1Trips: 1 },
  { ...START, given: ['cooling'], rounds: [START_CHECKS], d1Trips: 1 },
  { ...START, given: ['noBudget'], rounds: [START_CHECKS], d1Trips: 1 },
  { ...START, given: ['blocked'], rounds: [START_CHECKS, ['d1 batch of 3']], d1Trips: 2 },
]) {
  test(`POST ${path}, ${ways.join(', ') || 'nothing in the way'}: its checks are one wait`, async () => {
    const { postInRounds, given } = await signInWorld();
    for (const way of ways) await given[way]();
    assert.equal(d1TripsOf(await postInRounds(rounds, path, body)), d1Trips);
  });
}

test('POST /api/auth/code: a wrong code is one D1 trip, whether or not a code is there, and no KV', async () => {
  const { email, post, postInRounds } = await signInWorld();
  const enter = (rounds, code) => postInRounds(rounds, '/api/auth/code', { email: ADDRESS, code });
  const wrong = [['d1 batch of 2']];
  assert.equal(d1TripsOf(await enter(wrong, '222222')), 1);
  await post(LOGIN.path, LOGIN.body);
  const code = email.lastCode();
  assert.equal(d1TripsOf(await enter(wrong, code === '222222' ? '333333' : '222222')), 1);
  const right = [['d1 batch of 2'], ['d1 SELECT magic_links'], ['d1 SELECT users'], ['d1 batch of 4']];
  assert.equal(d1TripsOf(await enter(right, code)), 4);
});

test('POST /api/auth/app/poll: one D1 trip while it waits, and no KV', async () => {
  const { env, post, postInRounds } = await signInWorld();
  const { body: asked } = await post(START.path, START.body);
  const poll = (rounds) => postInRounds(rounds, '/api/auth/app/poll', asked);
  const waiting = await poll([['d1 SELECT login_requests']]);
  assert.equal(waiting.body.status, 'pending');
  assert.equal(d1TripsOf(waiting), 1);
  env.DB._db.exec("UPDATE login_requests SET status = 'approved'");
  const approved = await poll([['d1 SELECT login_requests'], ['d1 SELECT login_requests'], ['d1 SELECT users'], ['d1 batch of 3']]);
  assert.equal(approved.body.status, 'approved');
  assert.equal(d1TripsOf(approved), 4);
});
