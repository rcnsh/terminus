import test from 'node:test';
import assert from 'node:assert/strict';

import { FROZEN_NOW } from './_stubs.mjs';
import { KNOWN, LIMITS, cookieOf, shown, world } from './_form.mjs';
import { MAILS_PER_DAY, utcDay } from '../src/accounts/mailshare.ts';

const SENT = { ok: true, message: 'Check your email for a sign-in code.' };

test('a flood of made-up addresses spends only their own share: someone with an account is still emailed', async () => {
  const w = world();
  await w.flood();
  assert.equal(w.to().length, LIMITS.RL_MAIL, 'the strangers’ share and no more');
  const real = await w.login(KNOWN, { ip: '10.9.0.1' });
  assert.equal(real.status, 200);
  assert.equal(w.to().at(-1), KNOWN);
  assert.equal(w.env.RL_MAIL.used.get('mail:global'), 1);
  await w.login('newcomer@u.nus.edu', { ip: '10.9.0.2' });
  assert.equal(w.to().includes('newcomer@u.nus.edu'), false);
});

test('while emails are being turned away, the reply is the same for every address and says so', async () => {
  const w = world();
  await w.flood();
  w.db._db.prepare('INSERT INTO blocklist VALUES (?, 0)').run('spammer@example.com');
  const replies = [];
  for (const [i, address] of [KNOWN, 'newcomer@u.nus.edu', 'spammer@example.com', KNOWN].entries())
    replies.push(await shown(await w.login(address, { ip: `10.9.0.${i}` })));
  for (const r of replies) assert.deepEqual(r, replies[0]);
  assert.deepEqual(replies[0].body, { ...SENT, busy: true });
});

test('the request that begins the refusals is already told that emails are busy, whichever address it is for', async () => {
  for (const address of [KNOWN, 'newcomer@u.nus.edu']) {
    const w = world();
    await w.flood(LIMITS.RL_MAIL - 1);
    assert.deepEqual((await shown(await w.login('last@example.com', { ip: '10.9.0.1' }))).body, { ...SENT, busy: false });
    assert.deepEqual((await shown(await w.login(address, { ip: '10.9.0.1' }))).body, { ...SENT, busy: true });
    assert.equal(w.to().includes(address), address === KNOWN);
  }
});

const heldEmail = (w) => {
  const asked = Promise.withResolvers();
  const sent = Promise.withResolvers();
  w.env.EMAIL = { send: () => (asked.resolve(), sent.promise) };
  return { asked: asked.promise, send: () => sent.resolve({}) };
};

test('while emails are being turned away, the reply does not wait for the email; at other times it does', async () => {
  const w = world();
  const first = heldEmail(w);
  let replied = false;
  const calm = w.login(KNOWN, { wait: false }).then(() => (replied = true));
  await first.asked;
  assert.equal((await w.post('/api/auth/code', { email: KNOWN, code: '222222' }, { ip: '10.9.0.1' })).status, 400);
  assert.equal(replied, false, 'a whole other request is answered while the first waits for its email');
  first.send();
  await calm;

  w.later(2 * 60_000);
  w.db._db.prepare('INSERT INTO form_asks (minute, n) VALUES (?, 40)').run(Math.floor(FROZEN_NOW / 60_000) + 1);
  const second = heldEmail(w);
  const busy = await w.login(KNOWN, { wait: false });
  assert.deepEqual(await busy.json(), { ...SENT, busy: true });
  await second.asked;
  second.send();
  await w.settling.at(-1).settle();
});

test('new addresses have a day’s cap, which requests arriving together cannot pass, and known ones have none', async () => {
  const w = world();
  w.spend('new', MAILS_PER_DAY.stable - 1);
  await Promise.all(Array.from({ length: 6 }, (_, i) => w.login(`new${i}@u.nus.edu`)));
  assert.equal(w.to().length, 1);
  assert.equal(w.row("SELECT sent FROM signin_mail WHERE share = 'new'").sent, MAILS_PER_DAY.stable);
  const next = await w.login('next@u.nus.edu', { ip: '10.9.0.1' });
  assert.equal((await next.json()).busy, true);
  assert.equal(w.to().length, 1);
  await w.login(KNOWN, { ip: '10.9.0.2' });
  assert.equal(w.to().at(-1), KNOWN);
  w.later(86_400_000);
  await w.login('next@u.nus.edu');
  assert.equal(w.to().at(-1), 'next@u.nus.edu', 'the next day');
});

test('both sites’ capped shares together leave Cloudflare’s 1,000 emails a day some room for people with an account', () => {
  assert.equal(2 * (MAILS_PER_DAY.stable + MAILS_PER_DAY.beta), 700);
});

test('the apps’ day spent leaves the website’s sign-in open, and not busy, for every address', async () => {
  const w = world();
  w.spend('app', MAILS_PER_DAY.stable);
  assert.equal((await w.post('/api/auth/app/start', { email: 'other@u.nus.edu', name: 'Pixel' })).status, 429);
  const people = [KNOWN, 'newcomer@u.nus.edu'];
  for (const address of people) assert.equal((await (await w.login(address)).json()).busy, false);
  assert.deepEqual(w.to(), people);
});

test('refusals are counted by day and share, with no address, and the counting is held too', async () => {
  const w = world();
  await w.flood(35);
  assert.deepEqual(
    { ...w.row('SELECT * FROM signin_mail') },
    {
      day: utcDay(FROZEN_NOW),
      share: 'new',
      sent: 30,
      refused: 5,
      refused_at: FROZEN_NOW,
      failed: 0,
      failed_at: null,
      late: 0,
    },
  );
  w.env.RL_MAIL = { limit: async ({ key }) => ({ success: false, key }) };
  await w.login('one-more@example.com', { ip: '10.9.0.1' });
  assert.equal(w.row('SELECT refused FROM signin_mail').refused, 5, 'past the counting’s own limit nothing is written');
});

const claimingTogether = (w, n) => {
  const { batch } = w.env.DB;
  const all = Promise.withResolvers();
  let here = 0;
  w.env.DB.batch = async (list) => {
    if (list.some((s) => s.sql.startsWith('INSERT INTO inbox_mail'))) {
      if (++here === n) all.resolve();
      await all.promise;
    }
    return batch(list);
  };
};
const ROUTES = [
  ['the form, an address with an account', 'mail:global', 'known', (w, i) => w.login(KNOWN, { ip: `10.3.0.${Math.floor(i / 10)}` })],
  ['the form, a new address', 'mail:new', 'new', (w, i) => w.login('one@example.com', { ip: `10.3.0.${Math.floor(i / 10)}` })],
  [
    'an app, an address with an account',
    'mail:app-known',
    'app-known',
    (w, i) => w.post('/api/auth/app/start', { email: KNOWN, name: 'x' }, { ip: `10.3.0.${Math.floor(i / 10)}` }),
  ],
  [
    'an app',
    'mail:app',
    'app',
    (w, i) => w.post('/api/auth/app/start', { email: 'one@example.com', name: 'x' }, { ip: `10.3.0.${Math.floor(i / 10)}` }),
  ],
];

for (const [from, key, share, ask] of ROUTES) {
  test(`${from}: thirty requests at once for one address send one email and spend one of the share`, async () => {
    const w = world();
    claimingTogether(w, 30);
    await Promise.all(Array.from({ length: 30 }, (_, i) => ask(w, i)));
    assert.equal(w.to().length, 1);
    assert.equal(w.env.RL_MAIL.used.get(key), 1);
    assert.equal(w.row('SELECT sent FROM signin_mail WHERE share = ?', share).sent, 1);
  });

  test(`${from}: each refusal by the share is counted once and leaves nothing, so the next minute's request is emailed`, async () => {
    const w = world();
    claimingTogether(w, 30);
    const { limit } = w.env.RL_MAIL;
    let refused = 0;
    w.env.RL_MAIL.limit = async (a) => (a.key === key ? (refused++, { success: false }) : limit(a));
    await Promise.all(Array.from({ length: 30 }, (_, i) => ask(w, i)));
    assert.equal(w.to().length, 0);
    assert.deepEqual({ ...w.row('SELECT sent, refused FROM signin_mail WHERE share = ?', share) }, { sent: 0, refused });
    assert.ok(refused >= 1);
    assert.equal(w.row('SELECT (SELECT COUNT(*) FROM magic_links) + (SELECT COUNT(*) FROM login_requests) AS n').n, 0);
    w.later(60_000);
    await ask(w, 40);
    assert.equal(w.to().length, 1);
  });
}

test('thirty requests at once for one account do not keep the next person with an account waiting', async () => {
  const w = world();
  claimingTogether(w, 30);
  w.db._db.prepare("INSERT INTO users (id, email, created, last_seen) VALUES ('second', 'second@u.nus.edu', 0, 0)").run();
  await Promise.all(Array.from({ length: 30 }, (_, i) => ROUTES[0][3](w, i)));
  await w.login('second@u.nus.edu', { ip: '10.9.0.1' });
  assert.equal(w.to().at(-1), 'second@u.nus.edu');
});

const without = (w) => w.row('SELECT COUNT(*) AS n FROM users WHERE email IS NULL').n;

test('the form makes no account and sets no cookie, for a new address or one with an account', async () => {
  const w = world();
  for (const address of ['newcomer@u.nus.edu', KNOWN]) assert.equal((await w.login(address)).headers.get('set-cookie'), null);
  assert.equal(w.row('SELECT COUNT(*) AS n FROM users').n, 1);
  assert.equal(w.row('SELECT COUNT(*) AS n FROM sessions').n, 0);
});

for (const way of ['code', 'link'])
  test(`a new address gets its account when the ${way} proves it, and not before`, async () => {
    const w = world();
    await w.login('newcomer@u.nus.edu');
    const done =
      way === 'code'
        ? await w.post('/api/auth/code', { email: 'newcomer@u.nus.edu', code: w.email.lastCode() })
        : await w.post('/auth/verify', null, { form: { t: w.email.lastToken() } });
    assert.equal(done.status, way === 'code' ? 200 : 303);
    assert.deepEqual(
      { ...w.row('SELECT via, email_added FROM users WHERE email = ?', 'newcomer@u.nus.edu') },
      { via: 'web', email_added: null },
    );
    assert.deepEqual([w.row('SELECT COUNT(*) AS n FROM users').n, without(w)], [2, 0]);
    assert.equal((await (await w.get('/api/me', cookieOf(done))).json()).email, 'newcomer@u.nus.edu');
  });

test('someone with an account signs in to it from a browser with none, and nothing else is made', async () => {
  const w = world();
  await w.login(KNOWN);
  assert.equal((await w.post('/api/auth/code', { email: KNOWN, code: w.email.lastCode() })).status, 200);
  assert.deepEqual({ ...w.row('SELECT COUNT(*) AS n, MIN(id) AS id FROM users') }, { n: 1, id: 'known' });
});

test('the reply says nothing of whether the browser has an account, and what it says is busy does not turn on it', async () => {
  for (const flooded of [false, true]) {
    const w = world();
    const session = cookieOf(await w.post('/api/auth/anon/web', {}, { ip: '10.8.0.1' }));
    if (flooded) await w.flood();
    const none = await shown(await w.login('one@u.nus.edu', { ip: '10.9.0.1' }));
    const some = await shown(await w.login('two@u.nus.edu', { ip: '10.9.0.2', cookie: session }));
    assert.deepEqual(none, { status: 200, body: { ...SENT, busy: flooded }, cookie: null });
    assert.deepEqual(some, none);
  }
});

test('one address spending its own limit on new accounts cannot tell from the form who has an account', async () => {
  const w = world();
  const ip = '10.5.0.1';
  for (let i = 0; i < LIMITS.RL_ANON_IP; i++) await w.post('/api/auth/anon/web', {}, { ip });
  assert.equal((await w.post('/api/auth/anon/web', {}, { ip })).status, 429);
  const told = [];
  for (const address of [KNOWN, 'stranger@u.nus.edu']) {
    const form = await shown(await w.login(address, { ip }));
    const app = await w.post('/api/auth/app/start', { email: address, name: 'x' }, { ip });
    told.push([form, app.status, await app.json()]);
  }
  assert.deepEqual(told[0], told[1]);
  assert.deepEqual(w.to(), [KNOWN, 'stranger@u.nus.edu']);
});

test('three hundred new accounts a minute do not stop the emails to new addresses', async () => {
  const w = world();
  for (let i = 0; i < LIMITS.RL_ANON; i++) await w.post('/api/auth/anon/web', {}, { ip: `10.6.0.${Math.floor(i / 50)}` });
  assert.equal((await w.post('/api/auth/anon/web', {}, { ip: '10.6.1.1' })).status, 429);
  const people = Array.from({ length: LIMITS.RL_MAIL }, (_, i) => `person${i}@u.nus.edu`);
  for (const [i, person] of people.entries()) assert.equal((await (await w.login(person, { ip: `10.7.0.${i}` })).json()).busy, false);
  assert.deepEqual(w.to(), people);
});

test('an email opened by its owner never goes to the account of whoever asked for it', async () => {
  const w = world();
  const attacker = cookieOf(await w.post('/api/auth/anon/web', {}));
  await w.login('victim@u.nus.edu', { cookie: attacker });
  const opened = await w.post('/auth/verify', null, { ip: '10.9.0.1', form: { t: w.email.lastToken() } });
  assert.equal((await (await w.get('/api/me', cookieOf(opened))).json()).email, 'victim@u.nus.edu');
  assert.equal((await (await w.get('/api/me', attacker)).json()).email, null);
});

test('another site cannot make a visitor’s browser ask for sign-in emails', async () => {
  const w = world();
  for (const site of ['cross-site', 'same-site'])
    assert.equal((await w.login('newcomer@u.nus.edu', { headers: { 'sec-fetch-site': site } })).status, 403);
  assert.equal(w.to().length, 0);
  assert.equal(w.row('SELECT COUNT(*) AS n FROM users').n, 1);
});
