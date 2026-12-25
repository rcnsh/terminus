import test from 'node:test';
import assert from 'node:assert/strict';

import { FROZEN_NOW, installGlobals, makeEnv, makeFetch } from './_stubs.mjs';
import { makeD1, makeEmail } from './_d1.mjs';
import { CHECK_EVERY_MS, SIGNIN_FLOOD, checkSignInMail, runCron } from '../src/ops/monitor.ts';
import { adminStats } from '../src/ops/admin.ts';
import { utcDay } from '../src/accounts/mailshare.ts';

const DAY = 86_400_000;

function world({ beta = false } = {}) {
  let calls = 0;
  const answer = makeFetch();
  installGlobals((...a) => (calls++, answer(...a)));
  const email = makeEmail();
  const kvReads = [];
  const env = {
    ...makeEnv(),
    DB: makeD1(),
    EMAIL: email,
    EMAIL_FROM: 'terminus@example.test',
    ALERT_EMAIL: 'op@example.test',
    ...(beta ? { PUBLIC_ORIGIN: 'https://beta.terminus.run' } : {}),
  };
  const { get } = env.KV;
  env.KV.get = async (key, ...rest) => (kvReads.push(key), get(key, ...rest));
  const refused = (share, n, at = FROZEN_NOW) =>
    env.DB._db
      .prepare('INSERT OR REPLACE INTO signin_mail (day, share, sent, refused, refused_at) VALUES (?, ?, 30, ?, ?)')
      .run(utcDay(at), share, n, at);
  const failed = (share, n, at = FROZEN_NOW, late = 0) =>
    env.DB._db
      .prepare('INSERT OR REPLACE INTO signin_mail (day, share, failed, failed_at, late) VALUES (?, ?, ?, ?, ?)')
      .run(utcDay(at), share, n, at, late);
  const check = (nowMs = FROZEN_NOW) => checkSignInMail(env, env.DB, nowMs);
  return { env, email, refused, failed, check, kvReads, calls: () => calls };
}

test('a flood of refused sign-in emails is told to the operator once a day, by share', async () => {
  const w = world();
  w.refused('new', SIGNIN_FLOOD);
  w.refused('known', 0);
  assert.equal(await w.check(FROZEN_NOW + 60_000), true);
  assert.equal(w.email.sent.length, 1);
  const { subject, text, to } = w.email.sent[0];
  assert.deepEqual([subject, to], ['terminus: sign-in emails are being refused', 'op@example.test']);
  assert.match(text, /At least 20 sign-in emails were refused on \d{4}-\d\d-\d\d \(UTC\)/);
  assert.match(text, /The website, new people: 30 sent of 300, 20 or more refused\./);
  assert.match(text, /The website, people with an account: 30 sent, 0 or more refused\./);
  assert.match(text, /New people cannot always sign in by email on the website\./);
  assert.doesNotMatch(text, /People with an account cannot|in an app/, 'only what is refused is explained');
  assert.equal(await w.check(FROZEN_NOW + 120_000), false);
  assert.equal(w.email.sent.length, 1);
  w.refused('new', SIGNIN_FLOOD, FROZEN_NOW + DAY);
  assert.equal(await w.check(FROZEN_NOW + DAY), true, 'and again the next day');
});

test('a few refusals, or a flood that is over, are not told; nor does a quiet run read KV or call anything', async () => {
  const w = world();
  assert.equal(await w.check(), false);
  w.refused('new', SIGNIN_FLOOD - 1);
  assert.equal(await w.check(), false);
  w.refused('new', SIGNIN_FLOOD * 5);
  assert.equal(await w.check(FROZEN_NOW + CHECK_EVERY_MS), false);
  assert.deepEqual([w.email.sent.length, w.kvReads, w.calls()], [0, [], 0]);
});

test('emails that could not be sent are told to the operator too, in their own words', async () => {
  const w = world();
  w.failed('known', SIGNIN_FLOOD - 1);
  assert.equal(await w.check(), false);
  w.failed('known', SIGNIN_FLOOD);
  assert.equal(await w.check(), true);
  const { subject, text } = w.email.sent[0];
  assert.equal(subject, 'terminus: sign-in emails could not be sent');
  assert.match(text, /^20 sign-in emails could not be sent on \d{4}-\d\d-\d\d \(UTC\), the last at \d\d:\d\d UTC\./);
  assert.match(text, /The website, people with an account: 0 sent, 0 or more refused, 20 could not be sent\./);
  assert.match(text, /cf email-sending limits get/);
  assert.doesNotMatch(text, /a script|human check/, 'nothing says it is a flood');
});

test('emails held back by slow claims alone are told as that, and the mail service is not named', async () => {
  const w = world();
  w.failed('known', SIGNIN_FLOOD, FROZEN_NOW, SIGNIN_FLOOD);
  assert.equal(await w.check(), true);
  const { subject, text } = w.email.sent[0];
  assert.equal(subject, 'terminus: sign-in emails could not be sent');
  assert.match(
    text,
    /^20 sign-in emails could not be sent on .* UTC\. The database or the rate limiter took over 5 seconds for each of them/,
  );
  assert.match(text, /“sign-in email not sent, its claim took”/);
  assert.doesNotMatch(text, /Cloudflare|mail service|email-sending|a script/);
});

test('when some were refused by the mail service and some held back, the alert says how many of each', async () => {
  const w = world();
  w.failed('new', 14, FROZEN_NOW, 9);
  w.failed('app', 11, FROZEN_NOW, 2);
  assert.equal(await w.check(), true);
  const { text } = w.email.sent[0];
  assert.match(text, /^25 sign-in emails could not be sent on /);
  assert.match(text, /Cloudflare refused 14 of them or did not answer;/);
  assert.match(text, /The database or the rate limiter took over 5 seconds for 11 of them/);
});

test('refused and failed emails add up, and the alert gives each number', async () => {
  const w = world();
  w.refused('new', 12);
  w.failed('app', 8);
  assert.equal(await w.check(), true);
  assert.match(w.email.sent[0].text, /At least 12 sign-in emails were refused/);
  assert.match(w.email.sent[0].text, /8 sign-in emails could not be sent/);
});

test('the day Cloudflare’s emails run out, the alert cannot go either: the dashboard has the count, and the alert goes once it can', async () => {
  const w = world();
  w.failed('new', 40);
  const { send } = w.email;
  w.env.EMAIL = { send: async () => Promise.reject(new Error('quota')) };
  await assert.rejects(w.check());
  const [{ failed, lastFailed }] = (await adminStats(w.env, FROZEN_NOW)).signInMail;
  assert.deepEqual([failed, lastFailed], [40, new Date(FROZEN_NOW).toISOString()]);
  w.env.EMAIL = { send };
  assert.equal(await w.check(FROZEN_NOW + 60_000), true);
});

test('the alert says whom each share of the apps is for', async () => {
  const w = world();
  w.refused('app', SIGNIN_FLOOD);
  w.refused('app-known', 3);
  await w.check();
  const { text } = w.email.sent[0];
  assert.match(text, /The apps, new people: 30 sent of 300, 20 or more refused\./);
  assert.match(text, /The apps, people with an account: 30 sent, 3 or more refused\./);
  assert.match(
    text,
    /New people cannot always sign in by email in an app\..*People with an account cannot always sign in by email in an app\./,
  );
});

test('a flood whose last refusal falls just before 00:00 UTC is told by the run after it, once', async () => {
  const w = world();
  const midnight = Math.ceil(FROZEN_NOW / DAY) * DAY;
  w.refused('new', SIGNIN_FLOOD * 5, midnight - 11 * 60_000);
  assert.equal(await w.check(midnight), true);
  assert.match(w.email.sent[0].text, /At least 100 sign-in emails were refused on .*, the last at 23:49 UTC/);
  assert.equal(await w.check(midnight + 60_000), false);
  w.refused('new', SIGNIN_FLOOD, midnight + 2 * 60_000);
  assert.equal(await w.check(midnight + 15 * 60_000), true, 'the new day has its own');
  assert.equal(w.email.sent.length, 2);
});

test('an alert about one share hides no later flood of another the same day, and each is told once', async () => {
  const w = world();
  const at = (min) => FROZEN_NOW + min * 60_000;
  w.refused('new', SIGNIN_FLOOD);
  assert.equal(await w.check(at(1)), true);
  w.refused('new', 900, at(20));
  w.refused('known', SIGNIN_FLOOD - 1, at(20));
  assert.equal(await w.check(at(21)), false, 'the same share, and too few of another');
  w.refused('known', 900, at(30));
  assert.equal(await w.check(at(31)), true);
  assert.match(w.email.sent[1].text, /People with an account cannot always sign in by email on the website\./);
  assert.equal(await w.check(at(32)), false);
  w.failed('app-known', SIGNIN_FLOOD, at(40));
  w.failed('app', SIGNIN_FLOOD, at(40));
  assert.equal(await w.check(at(41)), true, 'two at once are one email');
  assert.equal(await w.check(at(42)), false);
  assert.equal(w.email.sent.length, 3);
});

test('a share that went over long ago is not told again because another is over now', async () => {
  const w = world();
  w.refused('new', 12);
  w.refused('app', 12);
  assert.equal(await w.check(), true, 'together they are enough');
  assert.equal(await w.check(FROZEN_NOW + 60_000), false);
  w.refused('app', SIGNIN_FLOOD, FROZEN_NOW + 5 * 60_000);
  assert.equal(await w.check(FROZEN_NOW + 6 * 60_000), true, 'one of them alone is told of by itself');
  assert.equal(await w.check(FROZEN_NOW + 7 * 60_000), false);
});

test('a day brings five alerts at most: the shares together, then each by itself', async () => {
  const w = world();
  const shares = ['known', 'new', 'app', 'app-known'];
  const total = Object.fromEntries(shares.map((share) => [share, 6]));
  const start = Math.floor(FROZEN_NOW / DAY) * DAY;
  for (let run = 0; run < 90; run++) {
    const now = start + run * CHECK_EVERY_MS + 60_000;
    for (const [i, share] of shares.entries()) {
      if (run > 2 + i * 2) total[share] += SIGNIN_FLOOD;
      w.refused(share, total[share], now);
    }
    await w.check(now);
  }
  assert.equal(w.email.sent.length, 5);
});

test('an alert that could not be emailed is tried again by the next run', async () => {
  const w = world();
  w.refused('app', SIGNIN_FLOOD);
  const { send } = w.email;
  w.env.EMAIL = { send: async () => Promise.reject(new Error('quota')) };
  await assert.rejects(w.check());
  w.env.EMAIL = { send };
  assert.equal(await w.check(FROZEN_NOW + 60_000), true);
});

test('with no address to tell, the day is not marked, so one set later hears of it', async () => {
  const w = world();
  w.refused('new', SIGNIN_FLOOD);
  w.env.ALERT_EMAIL = '';
  assert.equal(await w.check(), false);
  w.env.ALERT_EMAIL = 'op@example.test';
  assert.equal(await w.check(FROZEN_NOW + 60_000), true);
});

test('the 15-minute cron is what looks', async () => {
  const w = world();
  w.refused('new', SIGNIN_FLOOD);
  const { error, log } = console;
  console.error = console.log = () => {};
  try {
    await runCron(w.env, FROZEN_NOW + 60_000);
  } finally {
    Object.assign(console, { error, log });
  }
  const told = w.email.sent.filter((e) => e.subject === 'terminus: sign-in emails are being refused');
  assert.equal(told.length, 1);
});

test('the beta logs it and emails no one', async () => {
  const w = world({ beta: true });
  w.refused('new', SIGNIN_FLOOD);
  const lines = [];
  const err = console.error;
  console.error = (...a) => lines.push(a.join(' '));
  try {
    assert.equal(await w.check(), true);
  } finally {
    console.error = err;
  }
  assert.equal(w.email.sent.length, 0);
  assert.match(lines[0], /^beta: terminus: sign-in emails are being refused/);
});

test('the dashboard gets today’s sign-in emails by share', async () => {
  const w = world();
  w.refused('new', 5);
  w.refused('app', 7, FROZEN_NOW - DAY);
  const stats = await adminStats(w.env, FROZEN_NOW);
  assert.deepEqual(stats.signInMail, [
    { share: 'new', sent: 30, refused: 5, lastRefused: new Date(FROZEN_NOW).toISOString(), failed: 0, lastFailed: null },
  ]);
  assert.ok(stats.database.bytes > 0, 'and still the database size, read off the last answer of the same batch');
});
