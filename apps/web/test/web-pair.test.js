import test from 'node:test';
import assert from 'node:assert/strict';
import { drawn, visit } from './_app.mjs';
import { settle } from './_dom.mjs';
import { read } from './_web.mjs';

const BODY = /<main[\s\S]*<\/main>/.exec(read('pair/index.html'))[0];
const HERE = { kind: 'web', devices: 1, onboarding: null, accountTag: 'here' };
const THERE = { ...HERE, devices: 2, accountTag: 'there' };
const LAPTOP = { name: 'Chrome on Windows', platform: 'web', paired: false };

async function open(query = '?code=ABC234', me = null, isMeKept = false) {
  const { load } = visit(`https://terminus.run/pair/${query}`, BODY);
  if (me) localStorage.setItem('terminus.account', me.accountTag);
  const asked = [];
  const s = { me, asked, left: null, reloads: 0 };
  globalThis.fetch = (path, init = {}) => {
    const url = new URL(path, 'https://terminus.run');
    if (url.pathname === '/api/me')
      return Promise.resolve(
        s.me
          ? Response.json(s.me, { headers: isMeKept ? { 'x-terminus-cached': '1' } : {} })
          : Response.json({ error: 'sign in' }, { status: 401 }),
      );
    return new Promise((ok, fail) => {
      const one = { path: url.pathname, body: init.body && JSON.parse(init.body), account: init.headers?.['x-terminus-account'] };
      one.answer = async (data, status = 200) => {
        ok(Response.json(data, { status }));
        await settle(20);
      };
      one.fails = async () => {
        fail(new TypeError('offline'));
        await settle(20);
      };
      asked.push(one);
    });
  };
  Object.defineProperty(location, 'replace', { value: (to) => (s.left = to), configurable: true });
  Object.defineProperty(location, 'reload', { value: () => s.reloads++, configurable: true });
  await load('pair/pair.js');
  await settle(20);
  await drawn();
  const $ = (q) => document.querySelector(q);
  return Object.assign(s, {
    $,
    of: (path) => asked.filter((x) => x.path === path),
    heading: () => $('#pair h1').textContent,
    press: async (text) => {
      [...document.querySelectorAll('#pair button')].find((b) => b.textContent === text).click();
      await settle(20);
      await drawn();
    },
  });
}
async function atConfirm(me, maker = LAPTOP) {
  const s = await open('?code=ABC234', me);
  await s.press('Pair this browser');
  await s.of('/api/pair/check')[0].answer(maker);
  return s;
}

test('a link with a code shows it for the app, and nothing is checked or paired by opening it', async () => {
  const s = await open('?code=abc-234');
  assert.equal(s.heading(), 'Add this device');
  assert.equal(s.$('.flaps').getAttribute('aria-label'), 'ABC 234');
  assert.equal(s.$('#type-code').textContent, 'Type the code above');
  assert.deepEqual(s.asked, []);
});

for (const query of ['', '?code=', '?code=AB12'])
  test(`a link without a whole code offers the box for one: ${query || 'nothing'}`, async () => {
    const s = await open(query);
    assert.equal(s.heading(), 'Pair with a code');
    assert.equal(s.$('.flap'), null);
    assert.ok(s.$('#pair-code'));
    assert.equal(s.$('#type-code').textContent, 'Type the code from your other device');
  });

test('a browser with no timetable pairs after the confirmation', async () => {
  const s = await atConfirm(null);
  assert.deepEqual(s.of('/api/pair/check')[0].body, { code: 'ABC234' });
  assert.equal(s.heading(), 'Pair with Chrome on Windows?');
  assert.match(s.$('#pair').textContent, /Only use a code you made yourself\./);
  assert.doesNotMatch(s.$('#pair').textContent, /Pairing replaces/);
  assert.equal(s.of('/api/pair/web').length, 0);
  assert.equal(s.$('#type-code').textContent, 'Type the code from your other device', 'no code is shown above it now');
  await s.press('Pair');
  s.me = THERE;
  await s.of('/api/pair/web')[0].answer({ ok: true });
  await s.of('/api/me/profile')[0].answer({ version: 1, clock: 'auto' });
  assert.equal(s.left, '/app/');
  assert.equal(localStorage.getItem('terminus.account'), 'there');
});

test('a browser with a timetable is told it will be replaced, and is not logged out of it first', async () => {
  const s = await atConfirm(HERE);
  assert.match(s.$('#pair').textContent, /Pairing replaces the timetable in this browser\./);
  await s.press('Replace and pair');
  const [pairing] = s.of('/api/pair/web');
  assert.equal(pairing.account, 'here', 'the server is told which timetable the page showed');
  s.me = THERE;
  await pairing.answer({ ok: true });
  await s.of('/api/me/profile')[0].answer({ version: 1, clock: 'auto' });
  assert.equal(s.left, '/app/');
  assert.equal(s.of('/api/auth/logout').length, 0);
});

test('Cancel goes back to the code, and the browser keeps its timetable', async () => {
  const s = await atConfirm(HERE);
  await s.press('Cancel');
  assert.equal(s.heading(), 'Add this device');
  assert.equal(s.of('/api/pair/web').length, 0);
  assert.equal(localStorage.getItem('terminus.account'), 'here');
});

test('a code from a device that shares this timetable goes no further', async () => {
  const s = await atConfirm(HERE, { ...LAPTOP, paired: true });
  assert.equal(s.heading(), 'Already paired');
  assert.match(s.$('#pair').textContent, /This browser already shares a timetable with Chrome on Windows\./);
  assert.equal(document.querySelector('#pair button'), null);
  assert.equal(s.of('/api/pair/web').length, 0);
});

test('a code that no longer works is said over a box for another', async () => {
  const s = await open();
  await s.press('Pair this browser');
  await s.of('/api/pair/check')[0].answer({ error: 'that code is wrong or has expired' }, 400);
  assert.equal(s.heading(), 'Pair with a code');
  assert.equal(s.$('.form-error').textContent, 'That code is wrong or has expired.');
});

test('a full timetable is said on the confirmation, and the browser keeps its own', async () => {
  const s = await atConfirm(HERE);
  await s.press('Replace and pair');
  const error = 'that timetable is already on 5 devices, the most there can be; remove one in Devices first';
  await s.of('/api/pair/web')[0].answer({ error }, 409);
  assert.match(s.$('.form-error').textContent, /^That timetable is already on 5 devices/);
  assert.deepEqual([s.left, localStorage.getItem('terminus.account')], [null, 'here']);
});

for (const [now, left] of [
  [THERE, '/app/'],
  [HERE, null],
])
  test(`a lost reply: ${left ? 'the browser moved, so the new timetable opens' : 'the browser did not move, so it says so'}`, async () => {
    const s = await atConfirm(HERE);
    await s.press('Replace and pair');
    s.me = now;
    await s.of('/api/pair/web')[0].fails();
    await s.of('/api/me/profile')[0]?.answer({ version: 1, clock: 'auto' });
    assert.equal(s.left, left);
    assert.equal(s.$('.form-error').textContent, left ? '' : "Couldn't reach terminus. Check your connection.");
  });

test('a page left behind by the browser is refused and loads again, with nothing paired twice', async () => {
  const s = await atConfirm(HERE);
  await s.press('Replace and pair');
  await s.of('/api/pair/web')[0].answer({ error: 'nothing was changed', otherAccount: true }, 412);
  assert.equal(s.reloads, 1);
  assert.equal(s.of('/api/pair/web').length, 1);
});
