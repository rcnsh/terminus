import test from 'node:test';
import assert from 'node:assert/strict';
import { drawn, visit } from './_app.mjs';
import { pass } from './_clock.mjs';
import { settle } from './_dom.mjs';
import { read, web } from './_web.mjs';

const BODY = /<main[\s\S]*<\/main>/.exec(read('pair/index.html'))[0];
const HERE = { kind: 'web', devices: 1, onboarding: null, accountTag: 'here' };
const THERE = { ...HERE, devices: 2, accountTag: 'there' };
const LAPTOP = { name: 'Chrome on Windows', platform: 'web', paired: false };

const FAILS = 'fails';
const kept = (me) => ({ kept: me });
async function meReply(s) {
  s.meAsks++;
  if (s.verify) await s.verify;
  if (s.me === FAILS) throw new TypeError('offline');
  if (s.me?.kept) return Response.json(s.me.kept, { headers: { 'x-terminus-cached': '1' } });
  return s.me ? Response.json(s.me) : Response.json({ error: 'sign in' }, { status: 401 });
}

async function open(query = '?code=ABC234', me = null, mark = me?.accountTag ?? me?.kept?.accountTag) {
  const { load } = visit(`https://terminus.run/pair/${query}`, BODY);
  if (mark) localStorage.setItem('terminus.account', mark);
  const asked = [];
  const s = { me, asked, renew: [], meAsks: 0, left: null, reloads: 0 };
  globalThis.fetch = (path, init = {}) => {
    const url = new URL(path, 'https://terminus.run');
    if (url.pathname === '/api/me') {
      s.renew.push(init.headers?.['x-terminus-renew']);
      return meReply(s);
    }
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

test('a second tab waits through verification and cannot replace the new session with its earlier confirmation', async () => {
  const s = await atConfirm(HERE);
  const other = await web('account/join.js');
  (await web('account/dom.js')).showAccountOf(HERE);
  await s.press('Replace and pair');
  const before = s.meAsks;
  const second = assert.rejects(other.pairWith('DEF456', HERE));
  await drawn();
  assert.equal(s.meAsks, before);
  assert.equal(s.of('/api/pair/web').length, 1);
  const verified = Promise.withResolvers();
  s.verify = verified.promise;
  await s.of('/api/pair/web')[0].answer({ ok: true });
  assert.equal(s.meAsks, before + 1, 'only the first tab can check the new cookie');
  s.me = THERE;
  verified.resolve();
  await second;
  await drawn();
  assert.equal(s.meAsks, before + 2, 'the next tab checks the cookie again under the lock');
  assert.equal(s.of('/api/pair/web').length, 1);
  await s.of('/api/me/profile')[0].answer({ version: 1, clock: 'auto' });
  assert.equal(s.left, '/app/');
});

for (const [name, was, now] of [
  ['an account appeared', null, THERE],
  ['the account changed', HERE, THERE],
  ['the session ended', HERE, null],
  ['the browser rejoined the same account', { ...HERE, sessionTag: 'before' }, { ...HERE, sessionTag: 'after' }],
])
  test(`Pair with an old confirmation after ${name} reloads without spending the code`, async () => {
    const s = await atConfirm(was);
    s.me = now;
    await s.press(was ? 'Replace and pair' : 'Pair');
    assert.equal(s.of('/api/pair/web').length, 0);
    assert.equal(s.reloads, 1);
  });

test('pairing cannot use a kept identity to replace a session', async () => {
  const s = await atConfirm(HERE);
  s.me = kept(HERE);
  await s.press('Replace and pair');
  await pass(60_000);
  assert.equal(s.of('/api/pair/web').length, 0);
  assert.match(s.$('.form-error').textContent, /Check your connection/);
});

for (const locks of [
  undefined,
  {
    request: async () => {
      throw new DOMException('denied', 'SecurityError');
    },
  },
])
  test(`a browser with ${locks ? 'blocked' : 'no'} Web Locks keeps its account and pairing code`, async () => {
    const s = await atConfirm(HERE);
    Object.defineProperty(navigator, 'locks', { value: locks });
    await s.press('Replace and pair');
    assert.equal(s.of('/api/pair/web').length, 0);
    assert.match(s.$('.form-error').textContent, /Try another browser/);
    assert.equal(localStorage.getItem('terminus.account'), 'here');
  });

test('Cancel goes back to the code box, then Back to the code, and the browser keeps its timetable', async () => {
  const s = await atConfirm(HERE);
  await s.press('Cancel');
  assert.equal(s.heading(), 'Pair with a code');
  assert.equal(s.$('#pair-code').value, 'ABC234');
  await s.press('Back');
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

const typeCode = async (s, code = 'ABC234') => {
  const box = s.$('#pair-code');
  box.value = code;
  box.dispatchEvent(new Event('input', { bubbles: true }));
  await settle(20);
  await drawn();
};

test('Cancel on a page opened without a code goes back to the box, ready for another code', async () => {
  const s = await open('');
  await typeCode(s);
  await s.of('/api/pair/check')[0].answer(LAPTOP);
  await drawn();
  await s.press('Cancel');
  assert.equal(s.heading(), 'Pair with a code');
  assert.equal(document.activeElement, s.$('#pair-code'));
  await typeCode(s, 'ABC235');
  assert.equal(s.of('/api/pair/check').length, 2);
});

for (const [name, unknown] of [
  ['could not be asked', FAILS],
  ['is known only from a kept copy', kept(HERE)],
])
  test(`who is here ${name}: nothing is checked until the server says, and then the timetable here is named and said to be replaced`, async () => {
    const s = await open('?code=ABC234', unknown);
    await s.press('Pair this browser');
    assert.equal(s.of('/api/pair/check').length, 0);
    s.me = HERE;
    await pass(5_000);
    await settle(20);
    const [check] = s.of('/api/pair/check');
    assert.equal(check.account, 'here');
    await check.answer(LAPTOP);
    assert.match(s.$('#pair').textContent, /Pairing replaces the timetable in this browser/);
    await s.press('Replace and pair');
    assert.equal(s.of('/api/pair/web')[0].account, 'here');
  });

test('who is here stays unknown: the page says so, and finding out later is not taken for a pairing', async () => {
  const s = await open('?code=ABC234', FAILS);
  await s.press('Pair this browser');
  await pass(60_000);
  await settle(20);
  assert.equal(s.$('.form-error').textContent, "Couldn't reach terminus. Check your connection.");
  assert.equal(s.$('#pair-code').value, 'ABC234', 'the code is still there');
  s.me = HERE;
  await s.press('Continue');
  await s.of('/api/pair/check')[0].answer(LAPTOP);
  assert.equal(s.left, null);
  assert.equal(s.heading(), 'Pair with Chrome on Windows?');
});

for (const [name, was, now] of [
  ['the browser is still on its own timetable', HERE, HERE],
  ['the browser kept no cookie', null, null],
])
  test(`a pairing that the server took, but ${name}: it says it did not finish, and asks for a new code`, async () => {
    const s = await atConfirm(was);
    await s.press(was ? 'Replace and pair' : 'Pair');
    s.me = now;
    await s.of('/api/pair/web')[0].answer({ ok: true });
    await drawn();
    assert.equal(s.left, null);
    assert.equal(s.heading(), 'Pair with a code');
    assert.equal(s.$('.form-error').textContent, 'Pairing didn’t finish. Get a new code and try again.');
    await typeCode(s, 'ABC235');
    assert.equal(s.of('/api/pair/check').length, 2);
  });

test('a pairing that worked waits until the server says whose timetable it is, then opens it as that one', async () => {
  const s = await atConfirm(HERE);
  await s.press('Replace and pair');
  s.me = FAILS;
  await s.of('/api/pair/web')[0].answer({ ok: true });
  assert.equal(s.left, null);
  s.me = { ...THERE, onboarding: 'full' };
  await pass(5_000);
  await settle(20);
  await s.of('/api/me/profile')[0].answer({ version: 1, clock: '12' });
  assert.equal(s.left, '/account/?next=/app/');
  assert.equal(localStorage.getItem('terminus.account'), 'there');
  assert.equal(localStorage.getItem('terminus.clock'), '12');
});

test('a pairing that worked while the connection went for good stays on the page, and the next tap opens it without the spent code', async () => {
  const s = await atConfirm(HERE);
  await s.press('Replace and pair');
  s.me = FAILS;
  await s.of('/api/pair/web')[0].answer({ ok: true });
  await pass(60_000);
  await settle(20);
  assert.equal(s.left, null);
  assert.equal(s.$('.form-error').textContent, "Couldn't reach terminus. Check your connection.");
  s.me = THERE;
  await s.press('Replace and pair');
  await s.of('/api/me/profile')[0].answer({ version: 1, clock: 'auto' });
  assert.equal(s.left, '/app/');
  assert.equal(s.of('/api/pair/web').length, 1);
});

test('a removed browser that opens this page keeps the mark the start page reads to say what happened', async () => {
  const s = await open('', null, 'gone');
  assert.equal(localStorage.getItem('terminus.account'), 'gone');
  await typeCode(s);
  assert.equal(s.of('/api/pair/check')[0].account, undefined);
  dispatchEvent(Object.assign(new Event('storage'), { key: 'terminus.account', newValue: 'there' }));
  assert.equal(s.reloads, 1, 'and still hears of a timetable another tab gets');
});

test('another tab’s renewal finishes before pairing, and pairing itself never renews the old cookie', async () => {
  const s = await atConfirm(HERE);
  const other = await web('account/dom.js');
  const held = Promise.withResolvers();
  s.verify = held.promise;
  const reading = other.api('/api/me');
  await drawn();
  assert.equal(s.renew.at(-1), '1');
  const before = s.meAsks;
  await s.press('Replace and pair');
  assert.equal(s.meAsks, before);
  assert.equal(s.of('/api/pair/web').length, 0);
  held.resolve();
  await reading;
  await drawn();
  assert.equal(s.renew.at(-1), undefined);
  s.me = THERE;
  await s.of('/api/pair/web')[0].answer({ ok: true });
  assert.equal(s.renew.at(-1), undefined);
  await s.of('/api/me/profile')[0].answer({ version: 1, clock: 'auto' });
  assert.equal(s.left, '/app/');
});
