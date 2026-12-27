import test from 'node:test';
import assert from 'node:assert/strict';

import { FROZEN_NOW } from './_stubs.mjs';
import { KNOWN, LIMITS, byApp, byForm, world } from './_form.mjs';
import { at } from './_held.mjs';
import { clearAll } from './_sweeps.mjs';
import { MAIL_TIMEOUT_MS } from '../src/accounts/accounts.ts';

const MIN = 60_000;
const HOUR = 60 * MIN;
const MOMENT_AGO = 'an email was sent to that address a moment ago; wait a minute and try again';
const HOUR_FULL = 'too many emails to that address in the last hour; try again later';
const BUSY = 'sign-in is busy, try again in a minute';
const UNSENT = 'could not send the email, try again later';
const NEWCOMER = 'newcomer@u.nus.edu';
const tagged = (i) => `victim+${i}@example.com`;

for (const [name, ask] of [
  ['the form', byForm],
  ['the apps', byApp],
  ['the form and the apps', (w, email, i) => (i % 2 ? byApp : byForm)(w, email, i)],
])
  test(`30 requests at once to one inbox, by ${name}, send one email`, async () => {
    const w = world();
    await Promise.all(Array.from({ length: 30 }, (_, i) => ask(w, tagged(i), i)));
    assert.equal(w.to().length, 1);
    assert.equal(
      w.db._db
        .prepare('SELECT sent FROM signin_mail')
        .all()
        .reduce((n, r) => n + r.sent, 0),
      1,
      'and spend one of a share',
    );
  });

test('one inbox is sent ten emails in any hour, by the form and the apps together, however the hour falls', async () => {
  const w = world();
  for (let i = 0; i < 11; i++) {
    w.later(40 * MIN + i * 2 * MIN);
    await (i % 2 ? byApp : byForm)(w, tagged(i));
    assert.equal(w.to().length, Math.min(i + 1, 10), `email ${i + 1}`);
  }
  const refused = await byApp(w, tagged(11));
  assert.deepEqual([(await refused.json()).error, refused.headers.get('retry-after')], [HOUR_FULL, String(40 * 60)]);
  w.later(40 * MIN + HOUR - 1000);
  await byForm(w, tagged(12));
  assert.equal(w.to().length, 10, 'inside the hour');
  w.later(40 * MIN + HOUR);
  await byForm(w, tagged(13));
  assert.equal(w.to().length, 11, 'an hour after the first');
});

const DOWN = Object.assign(new Error('no post today'), { code: 'E_DAILY_LIMIT_EXCEEDED' });
const mailDay = (w) => ({ ...w.row('SELECT sent, refused, failed FROM signin_mail') });

test('an email Cloudflare refuses to send can be asked for again at once, spends none of the day, and is counted as failed', async () => {
  for (const ask of [byForm, byApp]) {
    const w = world();
    const { send } = w.email;
    w.email.send = async () => {
      throw DOWN;
    };
    for (let i = 0; i < 9; i++) assert.equal((await ask(w, 'newcomer@u.nus.edu', i)).status, 502);
    assert.deepEqual(mailDay(w), { sent: 0, refused: 0, failed: 9 });
    w.email.send = send;
    assert.ok((await ask(w, 'newcomer@u.nus.edu')).ok);
    assert.deepEqual([w.to(), mailDay(w)], [['newcomer@u.nus.edu'], { sent: 1, refused: 0, failed: 9 }]);
  }
});

const MINE = 'mine@attacker.example';
const TRIED = {
  'an address Cloudflare refuses': (w) => {
    const { send } = w.email;
    w.email.send = async (msg) => {
      if (msg.to !== MINE) return send(msg);
      throw Object.assign(new Error('x'), { code: 'E_RECIPIENT_SUPPRESSED' });
    };
  },
  'an address on the blocklist': (w) => w.db._db.prepare('INSERT INTO blocklist VALUES (?, 0)').run(MINE),
  'any other address': () => {},
};
for (const [which, set] of Object.entries(TRIED))
  for (const [route, ask, shares] of [
    ['the form', byForm, { known: 'mail:global', new: 'mail:new' }],
    ['the apps', byApp, { known: 'mail:app-known', new: 'mail:app' }],
  ])
    for (const who of ['known', 'new'])
      test(`${which}, ${who === 'known' ? 'with an account' : 'new'}, takes no more than ten of a share in an hour, by ${route}`, async () => {
        const w = world();
        set(w);
        if (who === 'known') w.db._db.prepare("INSERT INTO users (id, email, created, last_seen) VALUES ('mine', ?, 0, 0)").run(MINE);
        let taken = 0;
        for (let minute = 0; minute < 60; minute++) {
          w.later(minute * MIN);
          for (let i = 0; i < 12; i++) await ask(w, MINE, i % 3);
          taken += w.env.RL_MAIL.used.get(shares[who]) ?? 0;
        }
        assert.ok(taken <= 10, `${taken} taken`);
      });

test('a short mail outage does not use up the day for new people', async () => {
  const w = world();
  const { send } = w.email;
  w.spend('new', 280);
  w.email.send = async () => {
    throw DOWN;
  };
  await w.flood(25);
  w.email.send = send;
  w.later(10 * MIN);
  await byForm(w, 'newcomer@u.nus.edu');
  assert.deepEqual([w.to(), mailDay(w)], [['newcomer@u.nus.edu'], { sent: 281, refused: 0, failed: 25 }]);
});

test('an email that timed out may have gone: it still counts towards the day', async (t) => {
  for (const ask of [byForm, byApp]) {
    const w = world();
    let hung;
    const waiting = new Promise((r) => (hung = r));
    w.email.send = () => (hung(), new Promise(() => {}));
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const asked = ask(w, 'newcomer@u.nus.edu');
    await waiting;
    t.mock.timers.tick(MAIL_TIMEOUT_MS);
    assert.equal((await asked).status, 502);
    t.mock.timers.reset();
    assert.deepEqual(mailDay(w), { sent: 1, refused: 0, failed: 1 });
  }
});

for (const spent of ['the minute', 'the day'])
  test(`with ${spent} for new addresses spent, asking for plus-tags of an inbox keeps nobody from their email, on the website or in an app`, async () => {
    const w = world();
    if (spent === 'the day') w.spend('new', 300);
    for (let i = 0; i < 60; i++) {
      w.later(i * MIN);
      if (spent === 'the minute' && i < 10) await w.flood(31, `stranger${i}-`);
      if (i < 10) await byForm(w, KNOWN.replace('@', `+${i}@`), 1);
      if (i % 6) continue;
      const before = w.to().length;
      const res = await (i % 12 ? byApp : byForm)(w, KNOWN, 2);
      assert.ok(res.ok, `minute ${i}: ${res.status}`);
      assert.deepEqual(w.to().slice(before), [KNOWN], `minute ${i}`);
    }
  });

test('a refused request leaves nothing for its inbox, by the form or an app, for the minute or the day', async () => {
  const refusals = {
    'the form’s day': [byForm, 'new', (w) => w.spend('new', 300)],
    'the form’s minute': [byForm, 'new', (w) => w.flood(LIMITS.RL_MAIL)],
    'the apps’ day': [byApp, 'app', (w) => w.spend('app', 300)],
    'the apps’ minute': [
      byApp,
      'app',
      (w) => Promise.all(Array.from({ length: LIMITS.RL_MAIL }, (_, i) => byApp(w, `a${i}@example.com`, i))),
    ],
  };
  for (const [name, [ask, share, set]] of Object.entries(refusals)) {
    const w = world();
    await set(w);
    const rows = () =>
      w.row('SELECT (SELECT COUNT(*) FROM inbox_mail) + (SELECT COUNT(*) FROM magic_links) + (SELECT COUNT(*) FROM login_requests) AS n').n;
    const [before, sent] = [rows(), w.to().length];
    for (let i = 0; i < 3; i++) await ask(w, 'newcomer@u.nus.edu', 40 + i);
    assert.deepEqual([rows(), w.to().length], [before, sent], name);
    assert.equal(w.row('SELECT refused FROM signin_mail WHERE share = ?', share).refused, 3, name);
  }
});

test('once a share for new addresses is full, its refusals claim no inbox for a few seconds, so none stands in the way of its owner', async () => {
  for (const [ask, key, share] of [
    [byForm, 'mail:new', 'new'],
    [byApp, 'mail:app', 'app'],
  ]) {
    const w = world();
    const claims = [];
    const { batch } = w.env.DB;
    w.env.DB.batch = (list) => {
      if (list.some((s) => s.sql.startsWith('INSERT INTO inbox_mail'))) claims.push(1);
      return batch(list);
    };
    const asked = () => [claims.length, w.env.RL_MAIL.used.get(key)];
    for (let i = 0; i < LIMITS.RL_MAIL + 1; i++) await ask(w, `stranger${i}@example.com`, i);
    assert.deepEqual(asked(), [31, 31], 'the first refusal has to ask');
    at(4_999);
    const said = await Promise.all(Array.from({ length: 10 }, (_, i) => ask(w, KNOWN.replace('@', `+${i}@`), 40 + i)));
    assert.deepEqual(asked(), [31, 31]);
    assert.equal(w.row('SELECT refused FROM signin_mail WHERE share = ?', share).refused, 11, 'each is still counted');
    if (ask === byApp) for (const res of said) assert.deepEqual([res.status, (await res.json()).error], [429, BUSY]);
    await ask(w, KNOWN);
    assert.equal(w.to().at(-1), KNOWN);
    at(5_000);
    await ask(w, 'stranger@example.com', 60);
    assert.deepEqual(w.env.RL_MAIL.used.get(key), 32, 'then it asks again');
    w.later(MIN);
    await ask(w, 'stranger@example.com');
    assert.equal(w.to().at(-1), 'stranger@example.com');
  }
});

test('a share for people with an account is asked every time: nobody waits longer for it than its minute', async () => {
  for (const [ask, key] of [
    [byForm, 'mail:global'],
    [byApp, 'mail:app-known'],
  ]) {
    const w = world();
    const { limit } = w.env.RL_MAIL;
    let full = true;
    w.env.RL_MAIL.limit = async (a) => (a.key === key && full ? { success: false } : limit(a));
    await ask(w, KNOWN);
    assert.deepEqual(w.to(), []);
    full = false;
    await ask(w, KNOWN, 1);
    assert.deepEqual(w.to(), [KNOWN]);
  }
});

test('a rate limiter that throws sends nothing and says so: it leaves no link, no held inbox and no email counted, and is itself counted', async () => {
  for (const [ask, email, share, status, error] of [
    [byForm, NEWCOMER, 'new', 502, UNSENT],
    [byForm, KNOWN, 'known', 502, UNSENT],
    [byApp, NEWCOMER, 'app', 429, BUSY],
    [byApp, KNOWN, 'app-known', 429, BUSY],
  ]) {
    const w = world();
    w.env.RL_MAIL = {
      limit: async () => {
        throw new Error('limiter down');
      },
    };
    const res = await ask(w, email);
    assert.deepEqual([res.status, await res.json()], [status, { error }]);
    const left = w.row(
      'SELECT (SELECT COUNT(*) FROM magic_links) + (SELECT COUNT(*) FROM login_requests) AS waiting, (SELECT COUNT(*) FROM inbox_mail) AS held',
    );
    assert.deepEqual({ ...left }, { waiting: 0, held: 0 });
    assert.deepEqual({ ...w.row('SELECT share, sent, refused FROM signin_mail') }, { share, sent: 0, refused: 1 });
    w.later(1000);
    assert.ok((await ask(w, email)).ok);
    assert.deepEqual(w.to(), [email]);
  }
});

test('requests racing for the last of the apps’ day are told what happened, and the refused are counted', async () => {
  const w = world();
  w.spend('app', 295);
  const got = await Promise.all(Array.from({ length: LIMITS.RL_MAIL }, (_, i) => byApp(w, `a${i}@example.com`, i)));
  const said = await Promise.all(got.map(async (r) => (r.status === 201 ? 'started' : (await r.json()).error)));
  assert.equal(said.filter((s) => s === 'started').length, 5);
  assert.equal(said.filter((s) => s === MOMENT_AGO).length, 0);
  assert.equal(w.to().length, 5);
  assert.equal(w.row("SELECT refused FROM signin_mail WHERE share = 'app'").refused, 25);
});

test('the rows keep no address, and go after the hour', async () => {
  const w = world();
  await byForm(w, KNOWN);
  assert.match(w.row('SELECT inbox FROM inbox_mail').inbox, /^[0-9a-f]{64}$/);
  await clearAll(w.db, FROZEN_NOW + HOUR - 1);
  assert.ok(w.row('SELECT 1 FROM inbox_mail'));
  await clearAll(w.db, FROZEN_NOW + HOUR);
  assert.equal(w.row('SELECT 1 FROM inbox_mail'), undefined);
});

test('an address tried ten times in an hour is told so, though none was sent, and one asked twice in a minute only to wait it out', async () => {
  const w = world();
  const { send } = w.email;
  w.email.send = async () => {
    throw DOWN;
  };
  for (let i = 0; i < 10; i++) {
    w.later(i * MIN);
    await byApp(w, NEWCOMER);
  }
  w.email.send = send;
  w.later(10 * MIN);
  const full = await byApp(w, NEWCOMER);
  assert.deepEqual([full.status, (await full.json()).error, full.headers.get('retry-after')], [429, HOUR_FULL, String(50 * 60)]);
  await byApp(w, KNOWN);
  const soon = await byApp(w, KNOWN);
  assert.deepEqual([(await soon.json()).error, soon.headers.get('retry-after')], [MOMENT_AGO, '60']);
});
