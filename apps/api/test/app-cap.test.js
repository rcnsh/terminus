import test from 'node:test';
import assert from 'node:assert/strict';

import { FROZEN_NOW } from './_stubs.mjs';
import { KNOWN, LIMITS, world } from './_form.mjs';
import { ADDRESS, signInWorld } from './_signin.mjs';
import { MAILS_PER_DAY } from '../src/accounts/mailshare.ts';

const NEW = 'newcomer@u.nus.edu';
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const MIDNIGHT = Math.ceil(FROZEN_NOW / DAY) * DAY - FROZEN_NOW;
const DAY_SPENT = {
  error:
    'emails for new sign-ins are used up until 08:00; pair this device with a code from one that is signed in, or start without an email and add it later',
};
const BUSY = { error: 'sign-in is busy, try again in a minute' };

const start = (w, email, { ip = '10.9.0.1', name = 'Pixel 9', headers } = {}) =>
  w.post('/api/auth/app/start', { email, name }, { ip, headers });
const said = async (res) => ({ status: res.status, wait: res.headers.get('retry-after'), body: await res.json() });
const together = (n, ask) => Promise.all(Array.from({ length: n }, (_, i) => ask(i)));
const ownerships = (w, n) => {
  for (let i = 0; i < n; i++)
    w.db._db.prepare('INSERT INTO users (id, email, created, last_seen) VALUES (?, ?, 0, 0)').run(`o${i}`, `owner${i}@u.nus.edu`);
};

test('300 app requests from one address do not shut out someone with an account; a new person is told what to do', async () => {
  const w = world();
  for (let min = 0, n = 0; min < 30; min++) {
    w.later(MIDNIGHT + min * MIN);
    for (let i = 0; i < 10; i++) assert.equal((await start(w, `m${n++}@example.com`, { ip: '10.1.0.1' })).status, 201);
  }
  for (const hours of [1, 6, 12]) {
    w.later(MIDNIGHT + hours * HOUR);
    const asked = await said(await start(w, KNOWN));
    assert.equal(asked.status, 201, `${hours} h`);
    const done = await (await w.post('/api/auth/app/code', { ...asked.body, code: w.email.lastCode() })).json();
    assert.deepEqual([done.status, done.outcome, done.email], ['approved', 'signed-in', KNOWN]);
    assert.deepEqual(await said(await start(w, NEW)), { status: 429, wait: '1', body: DAY_SPENT });
  }
  w.later(MIDNIGHT + DAY - 1);
  assert.equal((await start(w, NEW)).status, 429);
  w.later(MIDNIGHT + DAY);
  for (const email of [KNOWN, NEW]) assert.equal((await start(w, email)).status, 201, email);
});

test('the sentence for a new address is in Chinese too', async () => {
  const w = world();
  w.spend('app', MAILS_PER_DAY.stable);
  const { body } = await said(await start(w, NEW, { headers: { 'accept-language': 'zh-CN' } }));
  assert.match(body.error, /08:00.*配对代码.*邮箱/);
});

test('at the day’s last emails, requests together send no more than are left to new addresses, and all to people with an account', async () => {
  const w = world();
  ownerships(w, 20);
  w.spend('app', MAILS_PER_DAY.stable - 5);
  const got = await together(40, async (i) =>
    said(await start(w, i % 2 ? `owner${i >> 1}@u.nus.edu` : `n${i}@example.com`, { ip: `10.2.${i}.1` })),
  );
  const owners = got.filter((_, i) => i % 2);
  const strangers = got.filter((_, i) => !(i % 2));
  assert.ok(owners.every((r) => r.status === 201));
  assert.equal(strangers.filter((r) => r.status === 201).length, 5);
  for (const r of strangers.filter((x) => x.status !== 201)) assert.deepEqual(r, { status: 429, wait: '1', body: DAY_SPENT });
  assert.equal(w.to().length, 25);
  assert.deepEqual(
    w.db._db
      .prepare('SELECT share, sent, refused FROM signin_mail ORDER BY share')
      .all()
      .map((r) => ({ ...r })),
    [
      { share: 'app', sent: MAILS_PER_DAY.stable, refused: 15 },
      { share: 'app-known', sent: 20, refused: 0 },
    ],
  );
});

test('the apps’ share for people with an account and the website’s are apart: neither shuts the other', async () => {
  const w = world();
  ownerships(w, LIMITS.RL_MAIL);
  await together(LIMITS.RL_MAIL, (i) => start(w, `owner${i}@u.nus.edu`, { ip: `10.2.${i}.1` }));
  assert.deepEqual(await said(await start(w, KNOWN)), { status: 429, wait: '60', body: BUSY });
  await w.login(KNOWN);
  assert.equal(w.to().at(-1), KNOWN);

  const other = world();
  ownerships(other, LIMITS.RL_MAIL);
  await together(LIMITS.RL_MAIL, (i) => other.login(`owner${i}@u.nus.edu`, { ip: `10.2.${i}.1` }));
  assert.equal((await start(other, KNOWN)).status, 201);
});

test('a new address past the minute’s emails is told to try again in a minute', async () => {
  const w = world();
  await together(LIMITS.RL_MAIL, (i) => start(w, `n${i}@example.com`, { ip: `10.2.${i}.1` }));
  assert.deepEqual(await said(await start(w, NEW)), { status: 429, wait: '60', body: BUSY });
  assert.equal((await start(w, KNOWN)).status, 201);
});

test('while there is room, an app request does and says the same whether or not the address has an account', async () => {
  const did = [];
  for (const ways of [['known'], []]) {
    const { postInRounds, given, env } = await signInWorld();
    for (const way of ways) await given[way]();
    env.DB._db
      .prepare("INSERT INTO signin_mail (day, share, sent) VALUES (?, 'app', 299)")
      .run(new Date(FROZEN_NOW).toISOString().slice(0, 10));
    const checks = ['d1 SELECT blocklist', 'kv held'];
    const seen = [];
    for (const expected of [[checks, ['d1 batch of 3'], ['d1 UPDATE inbox_mail']], [checks]]) {
      const { res, status, body, wrote, rounds } = await postInRounds(expected, '/api/auth/app/start', { email: ADDRESS, name: 'Phone' });
      seen.push({
        status,
        wait: res.headers.get('retry-after'),
        body: status === 201 ? Object.keys(body) : body,
        wrote: wrote.map((x) => (x.startsWith('take ') ? 'take a share' : x)),
        rounds,
      });
    }
    did.push(seen);
  }
  assert.deepEqual(did[0], did[1]);
  assert.deepEqual(
    did[0].map((s) => s.status),
    [201, 429],
  );
});

for (const spent of ['nothing', 'app'])
  test(`the form, then an app, says nothing of the address, with ${spent} spent for the day`, async () => {
    const got = [];
    for (const email of [KNOWN, NEW]) {
      const w = world();
      if (spent !== 'nothing') w.spend(spent, MAILS_PER_DAY.stable);
      await w.login(email);
      got.push(await said(await start(w, email)));
    }
    assert.deepEqual(got[0], got[1]);
    assert.equal(got[0].status, 429);
  });

for (const [client, name] of [
  ['android/3.12.2', 'Google Pixel 9'],
  ['ios/3.12.2', 'iPhone 17 Pro'],
  ['mac/3.12.2', 'MacBook Air'],
])
  test(`${client} asks as it did, and gets replies it can read`, async () => {
    const w = world();
    const headers = { 'x-terminus-client': client };
    for (const email of [KNOWN, NEW]) {
      const { status, body } = await said(await start(w, email, { name, headers }));
      assert.equal(status, 201);
      assert.deepEqual([typeof body.request, typeof body.poll, Number.isInteger(body.match)], ['string', 'string', true]);
      const { request, poll } = body;
      assert.deepEqual(await (await w.post('/api/auth/app/poll', { request, poll }, { headers })).json(), { status: 'pending' });
    }
    w.later(2 * MIN);
    w.db._db.prepare("UPDATE signin_mail SET sent = 300 WHERE share = 'app'").run();
    assert.equal((await start(w, KNOWN, { name, headers })).status, 201);
    const refused = await said(await start(w, NEW, { name, headers }));
    assert.equal(typeof refused.body.error, 'string');
    assert.ok(Number(refused.wait) > 0, 'a wait of 0 or none is read as a minute');
    assert.equal((await w.post('/api/auth/anon', { name }, { headers })).status, 201, 'starting without an email');
  });
