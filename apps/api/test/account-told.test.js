import test from 'node:test';
import assert from 'node:assert/strict';

import { KNOWN, LIMITS, world } from './_form.mjs';
import { MAILS_PER_DAY } from '../src/accounts/mailshare.ts';

const NEW = 'newcomer@u.nus.edu';
const SECTION = 'ADR 0038, “When who has an account can be told”';
const MOMENT_AGO = 'an email was sent to that address a moment ago; wait a minute and try again';

const BUSY = 'sign-in is busy, try again in a minute';
const DAY_SPENT =
  'emails for new sign-ins are used up until 08:00; pair this device with a code from one that is signed in, or start without an email and add it later';

const appStart = (w, email, more) => w.post('/api/auth/app/start', { email, name: 'x' }, more);
const inApp = async (w, email) => {
  const res = await appStart(w, email, { ip: '10.9.0.1' });
  return [res.status, (await res.json()).error ?? 'started'];
};
const onForm = async (w, email) => {
  const res = await w.login(email, { ip: '10.9.0.2' });
  return [res.status, await res.json()];
};
const ownAccounts = async (w, ask) => {
  for (let i = 0; i < LIMITS.RL_MAIL; i++) {
    w.db._db.prepare('INSERT INTO users (id, email, created, last_seen) VALUES (?, ?, 0, 0)').run(`m${i}`, `mine${i}@attacker.example`);
    await ask(w, `mine${i}@attacker.example`, { ip: `10.8.0.${i}` });
  }
};

const NEW_DAY = ['the website’s day for new addresses spent', (w) => w.spend('new', MAILS_PER_DAY.stable)];
const NEW_MINUTE = ['the website’s minute for new addresses spent', (w) => w.flood(31)];
const KNOWN_MINUTE = [
  'the website’s minute for addresses with an account spent',
  (w) => ownAccounts(w, (_, email, more) => w.login(email, more)),
];
const APP_DAY = ['the apps’ day for new addresses spent', (w) => w.spend('app', MAILS_PER_DAY.stable)];
const APP_MINUTE = [
  'the apps’ minute for new addresses spent',
  async (w) => {
    for (let i = 0; i < LIMITS.RL_MAIL; i++) await appStart(w, `stranger${i}@example.com`, { ip: `10.7.0.${i}` });
  },
];
const APP_KNOWN_MINUTE = ['the apps’ minute for addresses with an account spent', (w) => ownAccounts(w, appStart)];
const APP_KNOWN_AND_DAY = [
  'that minute and the apps’ day for new addresses both spent',
  async (w) => {
    await APP_KNOWN_MINUTE[1](w);
    APP_DAY[1](w);
  },
];

const refusals = (w) => w.row('SELECT COALESCE(SUM(refused), 0) AS n FROM signin_mail').n;

async function tried(reach, byForm) {
  const got = {};
  for (const email of [KNOWN, NEW]) {
    const w = world();
    await reach(w);
    const [sent, refused] = [w.to().length, refusals(w)];
    if (byForm) got.form = [...(got.form ?? []), await onForm(w, email)];
    got[email] = { app: await inApp(w, email), emailed: w.to().length > sent, refused: refusals(w) - refused };
    assert.ok(
      w
        .to()
        .slice(sent)
        .every((to) => to === email),
    );
  }
  return got;
}

for (const {
  given: [state, reach],
  byForm = false,
  known,
  fresh,
  emailed,
} of [
  { given: APP_DAY, known: [201, 'started'], fresh: [429, DAY_SPENT], emailed: [true, false] },
  { given: APP_MINUTE, known: [201, 'started'], fresh: [429, BUSY], emailed: [true, false] },
  { given: NEW_DAY, byForm: true, known: [429, MOMENT_AGO], fresh: [201, 'started'], emailed: [true, true] },
  { given: NEW_MINUTE, byForm: true, known: [429, MOMENT_AGO], fresh: [201, 'started'], emailed: [true, true] },
  { given: KNOWN_MINUTE, byForm: true, known: [201, 'started'], fresh: [429, MOMENT_AGO], emailed: [true, true] },
  { given: APP_KNOWN_MINUTE, known: [429, BUSY], fresh: [201, 'started'], emailed: [false, true] },
  { given: APP_KNOWN_AND_DAY, known: [429, BUSY], fresh: [429, DAY_SPENT], emailed: [false, false] },
])
  test(`accepted: ${state}, ${byForm ? 'the form then an app tells' : 'an app’s route tells'} who has an account (${SECTION})`, async () => {
    const got = await tried(reach, byForm);
    if (byForm) assert.deepEqual(got.form[0], got.form[1], 'the form alone says nothing');
    assert.deepEqual([got[KNOWN].app, got[NEW].app], [known, fresh]);
    assert.deepEqual([got[KNOWN].emailed, got[NEW].emailed], emailed, 'who is emailed');
    assert.ok(got[KNOWN].refused + got[NEW].refused > 0, 'counted for the alert');
  });

test(`accepted: at the day’s last email for a new address, busy tells of each address with an account until the first without (${SECTION})`, async () => {
  const w = world();
  const have = ['a', 'b', 'c'].map((name) => `${name}@u.nus.edu`);
  for (const email of have) w.db._db.prepare('INSERT INTO users (id, email, created, last_seen) VALUES (?, ?, 0, 0)').run(email, email);
  w.spend('new', MAILS_PER_DAY.stable - 1);
  const said = [];
  for (const [i, email] of [...have, NEW, 'any@example.com'].entries()) {
    w.later(i * 60_000);
    said.push((await onForm(w, email))[1].busy);
  }
  assert.deepEqual(said, [false, false, false, false, true]);
  assert.deepEqual(w.to(), [...have, NEW], 'all of them are emailed');
  assert.equal(refusals(w), 1, 'only what comes after is counted');
});

for (const [state, reach] of [['nothing spent', () => {}], NEW_DAY, NEW_MINUTE, KNOWN_MINUTE])
  test(`while Cloudflare refuses to send, the form then an app says the same of every address: ${state}`, async () => {
    const got = [];
    for (const email of [KNOWN, NEW]) {
      const w = world();
      await reach(w);
      w.env.EMAIL = {
        send: async () => {
          throw Object.assign(new Error('x'), { code: 'E_DAILY_LIMIT_EXCEEDED' });
        },
      };
      got.push([await onForm(w, email), await inApp(w, email)]);
    }
    assert.deepEqual(got[0], got[1]);
    assert.equal(got[0][1][0], 502);
  });

for (const [state, reach] of [['nothing spent', () => {}], NEW_DAY, NEW_MINUTE])
  test(`a rate limiter that fails is answered on the form as a send that fails is, whatever the address: ${state}`, async () => {
    const down = async () => {
      throw new Error('down');
    };
    const said = {};
    for (const broken of ['the limiter', 'the send'])
      for (const which of ['known', 'new', 'blocked', 'asked a moment ago']) {
        const w = world();
        await reach(w);
        const email = which === 'known' ? KNOWN : NEW;
        if (which === 'blocked') w.db._db.prepare('INSERT INTO blocklist VALUES (?, 0)').run(email);
        if (which === 'asked a moment ago') await appStart(w, email, { ip: '10.9.0.3' });
        if (broken === 'the send') w.env.EMAIL = { send: down };
        else w.env.RL_MAIL = { limit: down };
        (said[broken] ??= []).push(await onForm(w, email));
      }
    assert.deepEqual(said['the limiter'], said['the send']);
    assert.deepEqual(said['the limiter'][0], said['the limiter'][1]);
  });
