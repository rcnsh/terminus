import test from 'node:test';
import assert from 'node:assert/strict';

import { ADDRESS, signInWorld } from './_signin.mjs';
import { FROZEN_NOW } from './_stubs.mjs';

const CHECK_EMAIL = [200, { ok: true, message: 'Check your email for a sign-in code.', busy: false }];
const BUSY = [429, { error: 'sign-in is busy, try again in a minute' }];
const COOLDOWN = [429, { error: 'an email was sent to that address a moment ago; wait a minute and try again' }];
const HOUR_FULL = [429, { error: 'too many emails to that address in the last hour; try again later' }];
const UNSENT = [502, { error: 'could not send the email, try again later' }];
const HELD = [
  403,
  {
    error:
      'a sign-in to that address was turned down recently, so the app cannot ask again for a few hours; pair this device from the website instead',
  },
];
const STARTED = [201, ['request', 'poll', 'match', 'expires']];

const SAID_BUSY = [200, { ...CHECK_EMAIL[1], busy: true }];
const DAY_SPENT = [
  429,
  {
    error:
      'emails for new sign-ins are used up until 08:00; pair this device with a code from one that is signed in, or start without an email and add it later',
  },
];
const EMAILED = ['email', 'UPDATE inbox_mail'];
const COUNTED = ['take mail:refused', 'INSERT signin_mail'];

const claimed = (table) => ['INSERT inbox_mail', `INSERT ${table}`, 'INSERT signin_mail'];
const ASKED = ['INSERT form_asks'];
const WEB_ROW = claimed('magic_links');
const APP_ROW = claimed('login_requests');
const WEB_UNDONE = ['UPDATE signin_mail', 'DELETE magic_links', 'DELETE inbox_mail'];
const APP_UNDONE = ['UPDATE signin_mail', 'DELETE login_requests', 'DELETE inbox_mail'];

const LOGIN = [
  { given: [], reply: CHECK_EMAIL, wrote: [...WEB_ROW, 'take mail:new', ...EMAILED] },
  { given: ['known'], reply: CHECK_EMAIL, wrote: [...WEB_ROW, 'take mail:global', ...EMAILED] },
  { given: ['cooling'], reply: CHECK_EMAIL, wrote: [] },
  { given: ['noBudget'], reply: CHECK_EMAIL, wrote: [] },
  { given: ['blocked'], reply: CHECK_EMAIL, wrote: [] },
  { given: ['blocked', 'cooling', 'noBudget'], reply: CHECK_EMAIL, wrote: [] },
  { given: ['busy'], reply: CHECK_EMAIL, wrote: [...WEB_ROW, 'take mail:new', ...WEB_UNDONE, 'take mail:refused'] },
  { given: ['busy', 'known'], reply: CHECK_EMAIL, wrote: [...WEB_ROW, 'take mail:global', ...WEB_UNDONE, 'take mail:refused'] },
  { given: ['busy', 'blocked'], reply: CHECK_EMAIL, wrote: [] },
  { given: ['daySpent'], reply: SAID_BUSY, wrote: COUNTED },
  { given: ['daySpent', 'known'], reply: SAID_BUSY, wrote: [...WEB_ROW, 'take mail:global', ...EMAILED] },
  { given: ['busy', 'cooling'], reply: CHECK_EMAIL, wrote: [] },
  {
    given: ['mailFails'],
    reply: UNSENT,
    wrote: [...WEB_ROW, 'take mail:new', 'email', 'DELETE magic_links', 'UPDATE inbox_mail', 'UPDATE signin_mail'],
  },
  { given: ['kvFails'], reply: CHECK_EMAIL, wrote: [...WEB_ROW, 'take mail:new', ...EMAILED] },
  { given: ['noAddress'], reply: UNSENT, wrote: [] },
];

const START = [
  { given: [], reply: STARTED, wrote: [...APP_ROW, 'take mail:app', ...EMAILED], row: 'pending' },
  { given: ['held'], reply: HELD, wrote: [] },
  { given: ['held', 'cooling', 'noBudget', 'blocked', 'busy'], reply: HELD, wrote: [] },
  { given: ['cooling'], reply: COOLDOWN, wrote: [] },
  { given: ['noBudget'], reply: HOUR_FULL, wrote: [] },
  { given: ['blocked'], reply: STARTED, wrote: [...APP_ROW, 'take mail:app'], row: 'blocked' },
  { given: ['blocked', 'noBudget'], reply: HOUR_FULL, wrote: [] },
  { given: ['blocked', 'cooling'], reply: COOLDOWN, wrote: [] },
  { given: ['busy'], reply: BUSY, wrote: [...APP_ROW, 'take mail:app', ...APP_UNDONE, 'take mail:refused'] },
  { given: ['busy', 'blocked'], reply: BUSY, wrote: [...APP_ROW, 'take mail:app', ...APP_UNDONE, 'take mail:refused'] },
  {
    given: ['mailFails'],
    reply: UNSENT,
    wrote: [...APP_ROW, 'take mail:app', 'email', 'DELETE login_requests', 'UPDATE inbox_mail', 'UPDATE signin_mail'],
  },
  { given: ['daySpent'], reply: DAY_SPENT, wrote: COUNTED },
  { given: ['kvFails', 'held'], reply: STARTED, wrote: [...APP_ROW, 'take mail:app', ...EMAILED], row: 'pending' },
  { given: ['noDatabase', 'held'], reply: HELD, wrote: [] },
  { given: ['noAddress'], reply: UNSENT, wrote: [] },
];

const named = (given) => given.join(', ') || 'nothing in the way';

for (const { given: ways, reply, wrote } of LOGIN) {
  test(`POST /api/auth/login, ${named(ways)}: the same reply and the same writes`, async () => {
    const { post, given } = await signInWorld();
    for (const way of ways) await given[way]();
    const got = await post('/api/auth/login', { email: ADDRESS });
    assert.deepEqual([got.status, got.body], reply);
    assert.deepEqual(got.wrote, [...ASKED, ...wrote]);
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

const ADDING = [
  {
    way: 'held',
    status: 403,
    en: 'a sign-in to that address was turned down recently, so the app cannot ask again for a few hours; your settings are kept, so add the email later',
    zh: '最近有人拒绝了用这个邮箱登录的请求，所以应用几小时内不能再请求；你的设置会保留，请稍后再添加邮箱',
  },
  {
    way: 'daySpent',
    status: 429,
    en: 'emails for new sign-ins are used up until 08:00; your settings are kept, so add the email after that',
    zh: '新登录的邮件已用完，08:00 恢复；你的设置会保留，请在那之后再添加邮箱',
  },
];

for (const { way, status, en, zh } of ADDING) {
  test(`POST /api/auth/app/start, adding an email to an account without one, ${way}: says when to try again, not to pair`, async () => {
    const { post, given } = await signInWorld();
    const { body } = await post('/api/auth/anon', { name: 'Phone' });
    await given[way]();
    for (const [language, error] of [
      ['en', en],
      ['zh-CN', zh],
    ]) {
      const headers = { authorization: `Bearer ${body.token}`, 'accept-language': language };
      const got = await post('/api/auth/app/start', { email: ADDRESS, name: 'Phone' }, headers);
      assert.deepEqual([got.status, got.body], [status, { error }]);
    }
  });
}

const WRONG = [400, { error: 'that code did not work: check it, or use the link in the email' }];
const GUESSED = ['INSERT wrong_codes', 'UPDATE magic_links'];

async function codeSent() {
  const world = await signInWorld();
  await world.post('/api/auth/login', { email: ADDRESS });
  const right = world.email.lastCode();
  const wrong = right === '222222' ? '333333' : '222222';
  const enter = async (code) => {
    const { status, body, wrote } = await world.post('/api/auth/code', { email: ADDRESS, code });
    return [status, body, wrote];
  };
  return { ...world, right, wrong, enter };
}

test('POST /api/auth/code: a code past its time is the same as none, locked or not', async () => {
  for (const locked of [false, true]) {
    const { enter, given, right } = await codeSent();
    if (locked) await given.lockedOut();
    Date.now = () => FROZEN_NOW + 16 * 60_000;
    assert.deepEqual(await enter(right), [...WRONG, GUESSED]);
  }
});
