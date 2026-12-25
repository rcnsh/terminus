import test from 'node:test';
import assert from 'node:assert/strict';

import { makeD1 } from './_d1.mjs';
import { exportAccount, sendFailure } from '../src/accounts/accounts.ts';
import { takeShare } from '../src/accounts/mailshare.ts';
import { logAnswer, logCronError, logError, logPoll } from '../src/ops/analytics.ts';
import { loadDay } from '../src/answer/trip.ts';

const NOW = Date.parse('2026-08-27T01:00:00Z');

async function logged(fn) {
  const lines = [];
  const err = console.error;
  console.error = (...a) => lines.push(a.map(String).join(' '));
  try {
    return { value: await fn(), lines };
  } finally {
    console.error = err;
  }
}

test('sign-in emails at their overall limit are logged, the sign of a flood no other limit holds', async () => {
  const keys = [];
  const RL_MAIL = {
    limit: async ({ key }) => {
      keys.push(key);
      return { success: key !== 'mail:global' };
    },
  };
  const web = await logged(() => takeShare({ RL_MAIL }, 'known', 0));
  assert.equal(web.value, 'full');
  assert.deepEqual(web.lines, ['sign-in emails are at their overall limit: mail:global']);
  const app = await logged(() => takeShare({ RL_MAIL }, 'app', 0));
  assert.equal(app.value, 'taken');
  assert.deepEqual(app.lines, []);
  assert.deepEqual(keys, ['mail:global', 'mail:app']);
});

test('a failed send is named by its error and Cloudflare’s code, never by its message', () => {
  assert.equal(sendFailure(Object.assign(new Error('to a@u.nus.edu'), { code: 'E_DAILY_LIMIT_EXCEEDED' })), 'Error E_DAILY_LIMIT_EXCEEDED');
  assert.equal(sendFailure(Object.assign(new TypeError('x'), { code: 'a@u.nus.edu' })), 'TypeError');
  assert.equal(sendFailure(new Error('email send timed out')), 'Error');
  assert.equal(sendFailure('a@u.nus.edu'), 'string');
  const hostile = new Error('x');
  Object.defineProperty(hostile, 'code', {
    get() {
      throw new Error('to a@u.nus.edu');
    },
  });
  assert.equal(sendFailure(hostile), 'Error');
  assert.equal(sendFailure(Object.assign(new Error('x'), { name: 'a@u.nus.edu' })), 'Error');
});

test('the export shows a web push address it cannot parse as it is, rather than failing', async () => {
  const db = makeD1();
  db._db.prepare("INSERT INTO users (id, email, created, last_seen) VALUES ('u1', 'a@u.nus.edu', 0, 0)").run();
  const insert = db._db.prepare(
    "INSERT INTO sessions (token_hash, user_id, kind, name, created, last_seen, push_token) VALUES (?, 'u1', 'device', ?, 0, 0, ?)",
  );
  insert.run('h1', 'Broken', 'web:{"endpoint":');
  insert.run('h2', 'Browser', 'web:{"endpoint":"https://push.example.test/x"}');
  insert.run('h3', 'Pixel', 'fcm-token');
  const out = await exportAccount(db, { id: 'u1', email: 'a@u.nus.edu' });
  const byName = Object.fromEntries(out.sessions.map((d) => [d.name, d.push]));
  assert.deepEqual(byName.Broken, { service: 'web', address: '{"endpoint":' });
  assert.deepEqual(byName.Browser, { service: 'web', address: { endpoint: 'https://push.example.test/x' } });
  assert.deepEqual(byName.Pixel, { service: 'firebase', address: 'fcm-token' });
});

test('an analytics write that throws is swallowed by every logger', () => {
  let tries = 0;
  const env = {
    AE: {
      writeDataPoint: () => (
        tries++,
        (() => {
          throw new Error('AE quota');
        })()
      ),
    },
  };
  const answer = { stop: { code: 'PGP', confidence: 1 }, quality: 'live', arrivals: [{ svc: 'D2', etaS: 60 }], label: 'x' };
  assert.doesNotThrow(() => logAnswer(env, { answer, best: null, dest: 'UTOWN', hadCoords: false, walkAllS: null }));
  assert.doesNotThrow(() => logError(env, '/api/me/devices/abc'));
  assert.doesNotThrow(() => logCronError(env, 'upstream'));
  assert.doesNotThrow(() => logPoll(env, 'upstream', 'D2', 3));
  assert.equal(tries, 5, 'each row tried to write: the answer, its arrival, and the three others');
});

test("a trip's state that can't be read is logged and the answer goes on without it", async () => {
  const env = {
    TRIPS: {
      idFromName: (n) => n,
      get: () => ({
        fetch: async () => {
          throw new Error('storage reset');
        },
      }),
    },
  };
  const { value, lines } = await logged(() => loadDay(env, 'u1', NOW));
  assert.equal(value, null);
  assert.deepEqual(lines, ['trip state unavailable Error']);
  const refusing = { TRIPS: { idFromName: (n) => n, get: () => ({ fetch: async () => new Response('overloaded', { status: 503 }) }) } };
  assert.equal(await loadDay(refusing, 'u1', NOW), null);
});
