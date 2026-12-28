import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import NEW_PROFILE from '../../../fixtures/setup/profile.json' with { type: 'json' };
import { CAMPUS } from './_campus.mjs';
import { CARD, drawn, visit } from './_app.mjs';
import { pass } from './_clock.mjs';
import { settle } from './_dom.mjs';

const MADE = {
  ok: true,
  me: { email: null, anonymous: true, onboarding: 'full', sessionTag: 'anon' },
  profile: { version: 1, ...NEW_PROFILE },
  profileVersion: '"0"',
};
const PARTS = ['settings', 'onboarding', 'settings-pages', 'search-box', 'search'];
const parts = { fail: false, held: null };
const broken = { file: null, asked: new Set() };
registerHooks({
  resolve(spec, ctx, next) {
    if (parts.fail && spec.split('?')[0].endsWith('settings-pages.js'))
      throw parts.fail === 'another version'
        ? new SyntaxError("The requested module './dom.js' does not provide an export named 'clockIn'")
        : new TypeError('Failed to fetch dynamically imported module');
    const address = spec.split('/').at(-1);
    if (address === broken.file) broken.asked.add(address);
    if (broken.asked.has(address)) throw new TypeError('Failed to fetch dynamically imported module');
    return next(spec, ctx);
  },
});
const unhandled = [];
process.on('unhandledRejection', (err) => unhandled.push(err));

async function openAccount({
  search = '?next=/app/',
  me = null,
  meHeaders = {},
  tab = {},
  steps = 0,
  said = null,
  isReloaded = false,
} = {}) {
  const { load } = visit(`https://terminus.run/account/${search}`, '<main id="root"></main><nav id="who"></nav>');
  if (said !== null) localStorage.setItem('terminus.account', said);
  for (let i = 1; i <= steps; i++) history.pushState({ setupStep: i }, '');
  if (isReloaded) history.replaceState({ isReloaded }, '');
  for (const [key, value] of Object.entries(tab)) sessionStorage.setItem(key, value);
  Object.defineProperty(document, 'readyState', { value: 'complete', configurable: true });
  const registered = [];
  const heard = [];
  Object.defineProperty(navigator, 'serviceWorker', {
    value: {
      register: async (path) => registered.push(path),
      addEventListener: (type, f) => type === 'message' && heard.push(f),
    },
    configurable: true,
  });
  globalThis.matchMedia = window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  const asked = [];
  globalThis.fetch = (path, init = {}) => {
    const url = new URL(path, 'https://terminus.run');
    if (url.pathname === '/api/me')
      return (
        asked.push({ path: '/api/me' }),
        typeof me === 'function'
          ? me()
          : Promise.resolve(me ? Response.json(me, { headers: meHeaders }) : Response.json({ error: 'Sign in' }, { status: 401 }))
      );
    return new Promise((ok, fail) => {
      const body = init.body ? JSON.parse(init.body) : undefined;
      const one = {
        path: url.pathname,
        method: init.method ?? 'GET',
        body,
        ifMatch: init.headers?.['if-match'],
        account: init.headers?.['x-terminus-account'],
      };
      one.answer = async (data, status = 200, headers = {}) => {
        ok(Response.json(data, { status, headers }));
        await settle(20);
      };
      one.fails = async () => {
        fail(new TypeError('offline'));
        await settle(20);
      };
      asked.push(one);
    });
  };
  let left = null;
  let reloads = 0;
  Object.defineProperty(location, 'reload', { value: () => reloads++, configurable: true });
  Object.defineProperty(location, 'replace', { value: (to) => (left = to), configurable: true });
  if (!parts.fail && !broken.file) await Promise.all(PARTS.map((name) => load(`account/${name}.js`)));
  await load('account/app.js');
  await settle(30);
  const of = (path) => asked.filter((x) => x.path === path);
  const $ = (s) => document.querySelector(s);
  const click = async (el) => {
    el.click();
    await settle(20);
    await pass(300);
  };
  return {
    load,
    asked,
    registered,
    $,
    click,
    accounts: () => of('/api/auth/anon/web'),
    puts: () => asked.filter((x) => x.method === 'PUT'),
    reads: () => asked.filter((x) => x.path === '/api/me/profile' && x.method === 'GET'),
    campus: () => of('/api/campus'),
    imports: () => of('/api/me/import'),
    left: () => left,
    of,
    reloads: () => reloads,
    endedElsewhere: async () => {
      for (const f of heard) f({ data: { kind: 'campus', status: 401 } });
      await settle(20);
    },
    tapStart: () => click($('.signin-alt .link-btn')),
    next: () => click($('.ob-actions .ob-next')),
    skipLink: () => $('.ob-top .link-btn'),
    heading: () => $('.onboard h1')?.textContent ?? null,
    trouble: () => $('.ob-trouble')?.textContent ?? null,
    again: () => click($('.ob-trouble button')),
    pickHome: () => click($('.ob-common .ob-tile')),
    pages: () => asked.map((x) => x.path),
    say: () => sessionStorage.getItem('terminus.say'),
    arriving: () => sessionStorage.getItem('terminus.arriving'),
  };
}
const waitLine = (s) => s.$('.ob-wait').textContent;
const walkBox = () => document.querySelector('#ob-walk');
const walkSeven = async () => {
  walkBox().value = '7';
  walkBox().dispatchEvent(new Event('input', { bubbles: true }));
  await settle();
};
const landed = async (s) => s.accounts().at(-1).answer(MADE, 201);
const saved = (put, version = 1) => put.answer({ ...put.body }, 200, { etag: `"${version}"` });
const OFFLINE = "Couldn't create your account. Couldn't reach terminus. Check your connection.";

test('setup is on screen at the tap, with the account still being made', async () => {
  const s = await openAccount();
  await s.tapStart();
  assert.equal(s.heading(), 'Where do you live?');
  assert.equal(s.$('.signin:not([inert])'), null, 'the form is gone at the tap, and only its picture is left to move off');
  assert.equal(s.accounts().length, 1);
  assert.deepEqual(s.pages(), ['/api/me', '/api/auth/anon/web'], 'and nothing else asked for');
  await landed(s);
  assert.equal(s.heading(), 'Where do you live?', 'the reply changes nothing on screen');
  assert.equal(s.campus().length, 1);
  assert.equal(s.puts().length, 0);
  await pass(444);
  assert.equal(s.$('.signin'), null);
  assert.deepEqual(s.registered, ['/sw.js']);
});

test('the line marks the step on screen, from the first one', async () => {
  const s = await openAccount();
  await s.tapStart();
  const line = () => [s.$('.ob-line').getAttribute('aria-label'), s.$('.ob-line [aria-current="step"]')?.textContent];
  assert.deepEqual(line(), ['Step 1 of 3', 'Your stop']);
  await s.next();
  assert.deepEqual(line(), ['Step 2 of 3', 'Classes']);
  assert.equal(document.querySelectorAll('.ob-line .passed').length, 1);
  await s.next();
  assert.deepEqual(line(), ['Step 3 of 3', 'Apps']);
});

test('nothing makes an account before the tap', async () => {
  const s = await openAccount();
  await pass(60_000);
  assert.deepEqual(s.pages(), ['/api/me']);
});

test('what is chosen before the reply goes in one save, made on the new account', async () => {
  const s = await openAccount();
  await s.tapStart();
  assert.equal(s.heading(), 'Where do you live?');
  assert.ok(s.$('[aria-busy="true"] .ob-tile'), 'the list is still on its way');
  await walkSeven();
  await s.next();
  assert.equal(s.heading(), 'Your timetable');
  await s.next();
  assert.equal(s.heading(), 'Get the app');
  assert.equal(s.puts().length, 0);
  await landed(s);
  assert.equal(s.puts().length, 1);
  assert.equal(s.puts()[0].ifMatch, '"0"');
  assert.deepEqual([s.puts()[0].body.homeWalkMin, s.puts()[0].body.walkPace, s.puts()[0].body.version], [7, 'normal', 1]);
  assert.equal(
    s.pages().some((p) => /\/me\/(next|day)/.test(p)),
    false,
  );
});

test('a step does not wait for its save, and the last tap saves with what is still unsaved', async () => {
  const s = await openAccount();
  await s.tapStart();
  await landed(s);
  await s.campus()[0].answer(CAMPUS);
  await s.pickHome();
  await s.next();
  await s.next();
  assert.equal(s.heading(), 'Get the app', 'moved on with the save on its way');
  assert.equal(s.puts().length, 1);
  await s.next();
  assert.equal(s.puts().length, 1, 'one at a time');
  await saved(s.puts()[0]);
  assert.equal(s.puts().length, 2);
  assert.deepEqual(s.puts()[1].body.seen, ['onboarding']);
  assert.equal(s.puts()[1].body.walkPace, 'normal');
  assert.equal(s.left(), null);
  assert.equal(s.arriving(), null);
  await saved(s.puts()[1], 2);
  await pass(240);
  assert.equal(s.left(), '/app/');
  assert.equal(s.say(), null);
  assert.ok(s.arriving(), 'and Now is told it comes after setup');
});

test('a step changes at the tap, and the one left is a picture that goes once it has moved off', async () => {
  const s = await openAccount();
  await s.tapStart();
  await pass(444);
  s.$('.ob-actions .ob-next').click();
  await settle(20);
  assert.equal(s.heading(), 'Your timetable');
  const picture = document.querySelector('.ob-ghost');
  assert.equal(picture.querySelector('h1').textContent, 'Where do you live?');
  assert.deepEqual([picture.inert, picture.getAttribute('aria-hidden')], [true, 'true'], 'it takes no tap and is not read out');
  assert.equal(document.querySelectorAll('.onboard h1').length, 1, 'one step is in the page');
  await pass(260);
  assert.equal(document.querySelector('.ob-ghost'), null);
});

test('the second tap of a double tap is not taken by the step that has just come', async () => {
  const s = await openAccount();
  await s.tapStart();
  await pass(444);
  s.$('.ob-actions .ob-next').click();
  await settle(20);
  await pass(150);
  s.$('.ob-actions .ob-next').click();
  s.$('.ob-actions .ob-back').click();
  await settle(20);
  assert.equal(s.heading(), 'Your timetable');
  assert.equal(s.$('.ob-actions .ob-next').disabled, false, 'and the button is not left busy');
  await pass(150);
  s.$('.ob-actions .ob-next').click();
  await settle(20);
  assert.equal(s.heading(), 'Get the app', 'a tap after that is taken');
});

test('the second tap of a double tap on the start link is not taken by what comes under it', async () => {
  const s = await openAccount();
  await s.tapStart();
  await landed(s);
  await s.campus()[0].answer(CAMPUS);
  await s.click(s.$('.ob-back'));
  s.$('.signin-alt .link-btn').click();
  await settle(20);
  const hall = s.$('.ob-common .ob-tile');
  hall.click();
  s.skipLink().click();
  await settle(20);
  assert.equal(hall.getAttribute('aria-checked'), 'false');
  assert.equal(s.skipLink().disabled, false, 'nor by Skip setup');
  await pass(300);
  hall.click();
  await settle(20);
  assert.equal(hall.getAttribute('aria-checked'), 'true', 'a tap after that is taken');
});

test('Skip setup on the first step, with the account still being made, saves once and leaves', async () => {
  const s = await openAccount();
  await s.tapStart();
  await s.click(s.skipLink());
  assert.equal(s.heading(), 'Where do you live?');
  assert.ok(s.$('.ob-page').hasAttribute('inert'));
  await landed(s);
  assert.deepEqual(
    s.puts().map((put) => put.body.seen),
    [['onboarding']],
  );
  await saved(s.puts()[0]);
  await pass(500);
  assert.equal(s.left(), '/app/');
  assert.equal(s.accounts().length, 1);
});

test('someone already set up, passing through on the way to the app, is not told Now comes after setup', async () => {
  const s = await openAccount({ me: EMAIL });
  await s.of('/api/me/profile')[0].answer(A_HOME, 200, { etag: '"4"' });
  await s.campus()[0].answer(CAMPUS);
  await settle(20);
  assert.equal(s.left(), '/app/');
  assert.equal(s.arriving(), null);
});

test('the sign-in form is styled by class alone, since its picture carries no ids', async () => {
  const s = await openAccount();
  const ids = [...document.querySelectorAll('.signin [id]')].map((el) => el.id);
  assert.ok(ids.includes('sent-step'));
  const css = readFileSync(new URL('../public/account/account.css', import.meta.url), 'utf8');
  assert.deepEqual(
    ids.filter((id) => css.includes(`#${id} `) || css.includes(`#${id}:`) || css.includes(`#${id},`) || css.includes(`#${id}.`)),
    [],
  );
  assert.ok(s.$('.signin .sent-step'));
});

test('with reduced motion asked for, the form and a step change at once and leave no picture', async () => {
  const s = await openAccount();
  globalThis.matchMedia = window.matchMedia = (q) => ({
    matches: /reduced-motion/.test(q),
    addEventListener() {},
    removeEventListener() {},
  });
  s.$('.signin-alt .link-btn').click();
  await settle(20);
  assert.equal(s.heading(), 'Where do you live?');
  assert.equal(s.$('.signin'), null);
  await pass(300);
  s.$('.ob-actions .ob-next').click();
  await settle(20);
  assert.equal(s.heading(), 'Your timetable');
  assert.equal(document.querySelector('.ob-ghost'), null);
});

for (const [name, fail, reason] of [
  ['offline', (x) => x.fails(), OFFLINE],
  ['a server error', (x) => x.answer({ error: 'something broke' }, 500), "Couldn't create your account. Something broke."],
])
  test(`${name}: the step and the choices stay, and Try again makes one more call`, async () => {
    const s = await openAccount();
    await s.tapStart();
    await walkSeven();
    await s.next();
    await fail(s.accounts()[0]);
    assert.equal(s.heading(), 'Your timetable');
    assert.equal(s.trouble(), `${reason}Try again`);
    await pass(60_000);
    assert.equal(s.accounts().length, 1, 'never by itself');
    await s.again();
    assert.equal(s.trouble(), null);
    assert.equal(s.accounts().length, 2);
    await landed(s);
    assert.equal(s.puts().length, 1);
    assert.equal(s.puts()[0].body.homeWalkMin, 7);
  });

test('too many attempts: the same, and for the next minute Try again asks the server nothing', async () => {
  const s = await openAccount();
  await s.tapStart();
  await s.accounts()[0].answer({ error: 'too many attempts, try again in a minute' }, 429, { 'retry-after': '60' });
  assert.equal(s.trouble(), "Couldn't create your account. Too many attempts, try again in a minute.Try again");
  await s.again();
  assert.equal(s.accounts().length, 1);
  assert.equal(s.trouble(), "Couldn't create your account. terminus is busy. Try again in a minute.Try again");
});

test('the list of halls says what it waits for after 3 s, until the step is left', async () => {
  const s = await openAccount();
  await s.tapStart();
  await drawn();
  await pass(3_000);
  assert.equal(waitLine(s), 'Still making your account…');
  await s.next();
  await drawn();
  assert.equal(waitLine(s), '');
});

test('the list of halls: a skeleton while it comes, gone after a failure, and asked for again when it fails itself', async () => {
  const s = await openAccount();
  await s.tapStart();
  const waiting = () => Boolean(s.$('[aria-busy="true"] .ob-tile .sk'));
  assert.equal(waiting(), true);
  await s.accounts()[0].fails();
  assert.equal(waiting(), false, 'nothing is on its way');
  await s.again();
  assert.equal(waiting(), true);
  await landed(s);
  assert.equal(s.campus().length, 1);
  await s.campus()[0].fails();
  assert.equal(s.trouble(), "Couldn't reach terminus. Check your connection.Try again");
  await s.again();
  await s.campus()[1].answer(CAMPUS);
  assert.equal(s.trouble(), null);
  assert.match(s.$('.ob-common').textContent, /UTown Residence/);
});

test('the list of halls coming in leaves the walk field as it is, so it keeps its place in the entrance and its focus', async () => {
  const s = await openAccount();
  await s.tapStart();
  const box = walkBox();
  box.focus();
  await landed(s);
  await s.campus()[0].answer(CAMPUS);
  assert.ok(s.$('.ob-common .ob-tile'));
  assert.equal(walkBox(), box);
  assert.equal(document.activeElement, box);
});

const toTimetable = async (s) => {
  await s.next();
  assert.equal(s.heading(), 'Your timetable');
};
const stepsInert = (s) => s.$('.ob-page').hasAttribute('inert');
const lastButton = () => document.querySelector('.ob-actions .ob-next');
const toLastStep = async (s) => {
  for (let i = 0; i < 2; i++) await s.next();
  assert.equal(s.heading(), 'Get the app');
};

for (const [name, reach, button, saves] of [
  ['Skip setup', toTimetable, (s) => s.skipLink(), [[], ['onboarding']]],
  ['the last button', toLastStep, lastButton, [[], ['onboarding']]],
])
  test(`${name}, with the account held 20 s: setup stops at once, it says so 150 ms later, and the reply ends it once`, async () => {
    const s = await openAccount();
    await s.tapStart();
    await reach(s);
    const step = s.heading();
    const before = button(s).textContent;
    button(s).click();
    await settle(20);
    await drawn();
    assert.notEqual(before, 'Starting…');
    assert.equal(button(s).textContent, before);
    assert.equal(s.$('.onboard').classList.contains('starting'), false);
    assert.equal(button(s).disabled, true);
    assert.ok(stepsInert(s));
    assert.equal(s.$('.onboard').getAttribute('aria-busy'), 'true');
    assert.equal(document.querySelectorAll('.is-starting').length, 1, 'only the button that was tapped');
    await pass(150);
    assert.equal(button(s).textContent, 'Starting…');
    assert.ok(s.$('.onboard').classList.contains('starting'));
    await pass(2_750);
    assert.equal(waitLine(s), '');
    await pass(100);
    assert.equal(waitLine(s), 'Still making your account…');
    await pass(17_000);
    assert.equal(s.heading(), step);
    assert.equal(s.accounts().length, 1);
    await landed(s);
    assert.equal(waitLine(s), '');
    assert.equal(s.puts().length, 1);
    await pass(1_500);
    assert.ok(stepsInert(s), 'not to be used while the last save is out either');
    assert.equal(button(s).textContent, 'Starting…');
    for (let i = 0; i < s.puts().length; i++) await saved(s.puts()[i], i + 1);
    await pass(500);
    assert.equal(s.left(), '/app/');
    assert.equal(s.say(), null);
    assert.equal(s.accounts().length, 1);
    assert.deepEqual(
      s.puts().map((put) => put.body.seen),
      saves,
    );
  });

test('an email goes at the tap, and a refusal is said on the form with the address kept', async () => {
  const s = await openAccount();
  const box = s.$('#login-email');
  box.value = 'a@u.nus.edu';
  box.dispatchEvent(new Event('input', { bubbles: true }));
  await settle();
  const send = async () => {
    box.form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await settle(20);
  };
  await send();
  const emails = () => s.of('/api/auth/login');
  assert.deepEqual(
    emails().map(({ body }) => body),
    [{ email: 'a@u.nus.edu', next: '/app/' }],
  );
  assert.equal(s.$('.signin-form .btn').textContent, 'Sending…');
  await emails()[0].answer({ error: 'something broke' }, 500);
  assert.equal(s.$('#login-error').textContent, 'Something broke.');
  assert.equal(box.value, 'a@u.nus.edu');
  await send();
  await emails()[1].answer({ ok: true });
  assert.equal(s.$('#sent-step').hidden, false);
});

async function codeAsked(s, reply) {
  const email = s.$('#login-email');
  email.value = 'a@u.nus.edu';
  email.dispatchEvent(new Event('input', { bubbles: true }));
  await settle();
  email.form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await settle(20);
  await s.of('/api/auth/login')[0].answer(reply);
}

test('while sign-in emails are turned away, the page says a code may not come and how else to get in', async () => {
  const s = await openAccount();
  await codeAsked(s, { ok: true, busy: true });
  assert.match(s.$('#sent-hint').textContent, /^Sign-in emails are busy, so a code may not reach a@u\.nus\.edu\./);
  assert.match(s.$('.signin-other').textContent, /Pair with a code instead/);
  await s.click(s.$('.signin-other .link-btn'));
  assert.equal(s.heading(), 'Where do you live?');
  assert.equal(s.accounts().length, 1);
});

test('a start that failed on the code page is not said again on the email form', async () => {
  parts.fail = true;
  try {
    const s = await openAccount();
    await codeAsked(s, { ok: true, busy: true });
    await s.click(s.$('.signin-other .link-btn'));
    assert.match(s.$('.signin-other .form-error').textContent, /Couldn't reach terminus/);
    await s.click(s.$('#sent-step .btn.ghost'));
    assert.equal(s.$('#sent-step').hidden, true);
    assert.equal(s.$('#login-error').textContent, '');
  } finally {
    parts.fail = false;
  }
});

test('a start that fails after the code page was left is not said on the email form', async () => {
  parts.fail = true;
  try {
    const s = await openAccount();
    await codeAsked(s, { ok: true, busy: true });
    s.$('.signin-other .link-btn').click();
    s.$('#sent-step .btn.ghost').click();
    await settle(20);
    await pass(300);
    assert.equal(s.$('#sent-step').hidden, true);
    assert.equal(s.$('#login-error').textContent, '');
    await s.tapStart();
    assert.match(s.$('#login-error').textContent, /Couldn't reach terminus/);
  } finally {
    parts.fail = false;
  }
});

const SIGNED_IN = { email: 'a@u.nus.edu', anonymous: false, onboarding: null, sessionTag: 'a' };

test('parts from another version load the page again, once, and not while the sign-in form is only getting ready', async () => {
  parts.fail = 'another version';
  try {
    const s = await openAccount();
    assert.equal(s.reloads(), 0, 'nothing was asked for yet');
    await s.tapStart();
    assert.deepEqual([s.reloads(), s.$('#login-error').textContent, s.accounts().length], [1, '', 0]);
    const again = await openAccount({ isReloaded: true });
    await again.tapStart();
    assert.equal(again.reloads(), 0, 'it did not help the first time');
    assert.match(again.$('#login-error').textContent, /Couldn't reach terminus/);
  } finally {
    parts.fail = false;
  }
});

test('signed in, parts from another version load the page again, and one that opens may do so at the next deploy', async () => {
  parts.fail = 'another version';
  try {
    const s = await openAccount({ search: '', me: SIGNED_IN });
    for (const one of s.asked) await one.answer?.(one.path === '/api/campus' ? CAMPUS : { version: 1, ...NEW_PROFILE });
    assert.equal(s.reloads(), 1);
  } finally {
    parts.fail = false;
  }
  const s = await openAccount({ search: '', me: SIGNED_IN, isReloaded: true });
  await settle(20);
  assert.deepEqual([s.reloads(), history.state.isReloaded], [0, false]);
});

for (const busy of [false, undefined])
  test(`at other times it says the code was sent, and nothing of other ways (busy: ${busy})`, async () => {
    const s = await openAccount();
    await codeAsked(s, { ok: true, busy });
    assert.match(s.$('#sent-hint').textContent, /^We sent a code to a@u\.nus\.edu\./);
    assert.equal(s.$('.signin-other'), null);
  });

async function codeTyped(s, reply, status = 200) {
  await codeAsked(s, { ok: true, busy: false });
  s.asked.length = 0;
  const code = s.$('#code-input');
  code.value = '472958';
  code.dispatchEvent(new Event('input', { bubbles: true }));
  await settle(20);
  await s.of('/api/auth/code')[0].answer(reply, status);
  await pass(1_000);
}
const HELD = { ok: true, me: { email: 'a@u.nus.edu', onboarding: null }, profile: { version: 1, clock: '12' }, profileVersion: '"5"' };

for (const search of ['?next=/app/', '?add=1&next=/app/'])
  test(`the sixth digit goes straight to the app, with one request from this page (${search})`, async () => {
    const s = await openAccount({ search });
    localStorage.setItem('terminus.clock', '24');
    await codeTyped(s, HELD);
    assert.deepEqual(s.pages(), ['/api/auth/code']);
    assert.equal(s.left(), '/app/');
    assert.ok(s.arriving(), 'and Now is told it comes after a sign-in');
    assert.equal(s.reloads(), 0);
    assert.equal(localStorage.getItem('terminus.clock'), '12', 'the first card is in the account’s clock');
  });

for (const [who, search, reply] of [
  ['someone new, who has setup to do', '?next=/app/', { ...HELD, me: { ...HELD.me, onboarding: 'full' } }],
  ['someone signing in to Settings', '', HELD],
  ['a reply from a server before this', '?next=/app/', { ok: true }],
])
  test(`${who}: the page loads again, as it did, and asks nothing first`, async () => {
    const s = await openAccount({ search });
    await codeTyped(s, reply);
    assert.deepEqual([s.pages(), s.reloads(), s.left()], [['/api/auth/code'], 1, null]);
  });

test('a wrong code stays on the page, with the box ready for another', async () => {
  const s = await openAccount();
  await codeTyped(s, { error: 'that code did not work: check it, or use the link in the email' }, 400);
  assert.deepEqual([s.reloads(), s.left()], [0, null]);
  assert.equal(s.$('#code-error').textContent, 'That code did not work: check it, or use the link in the email.');
  assert.equal(s.$('#sent-step .btn.accent').disabled, false);
});

test('Skip setup held, then failed: the steps are back as they were, with the choices made before', async () => {
  const s = await openAccount();
  await s.tapStart();
  await walkSeven();
  await s.click(s.skipLink());
  await drawn();
  await pass(3_000);
  assert.ok(stepsInert(s));
  await s.accounts()[0].fails();
  assert.equal(s.skipLink().textContent, 'Skip setup');
  assert.equal(stepsInert(s), false);
  assert.equal(waitLine(s), '');
  assert.equal(s.trouble(), `${OFFLINE}Try again`);
  assert.equal(walkBox().value, '7');
  await s.next();
  assert.equal(s.heading(), 'Your timetable');
  await pass(20_000);
  assert.deepEqual([s.accounts().length, s.left()], [1, null], 'no leave left waiting');
});

test('the timetable step opens NUSMods in a new tab, so setup is still there to come back to', async () => {
  const s = await openAccount();
  await s.tapStart();
  await landed(s);
  await toTimetable(s);
  const link = s.$('.open-nusmods a');
  assert.equal(link.textContent, 'Open NUSMods');
  assert.deepEqual([link.href, link.target, link.rel], ['https://nusmods.com/timetable', '_blank', 'noopener']);
});

const LINK = 'https://nusmods.com/timetable/sem-1/share?CS2030=LEC:1';
const TERM = 'Sem 1 2026/27';
const lesson = (day, arriveByMin, label, venue = '') => ({ day, arriveByMin, to: 'COM3', label, venue });
const typeLink = async (s, text = LINK) => {
  const box = s.$('#ob-share');
  box.value = text;
  box.dispatchEvent(new Event('input', { bubbles: true }));
  await settle();
};
const fieldButton = (s) => s.$('.link-field button');
const savesLand = async (s) => {
  for (const put of s.puts().filter((x) => !x.done)) {
    put.done = true;
    await saved(put);
  }
};
const nextText = (s) => s.$('.ob-next').textContent;
const importLands = (s, trips, more = {}) =>
  s
    .imports()
    .at(-1)
    .answer({ profile: { ...MADE.profile, trips, share: LINK }, term: TERM, unresolved: [], ...more }, 200, { etag: '"1"' });
async function atTimetable({ readText } = {}) {
  const s = await openAccount();
  Object.defineProperty(navigator, 'clipboard', { value: readText && { readText }, configurable: true });
  await s.tapStart();
  await landed(s);
  await s.campus()[0].answer(CAMPUS);
  await toTimetable(s);
  await savesLand(s);
  return s;
}

test('an import waiting for the account says so, and does not move a step that was left', async () => {
  const s = await openAccount();
  await s.tapStart();
  await toTimetable(s);
  await typeLink(s);
  await s.click(fieldButton(s));
  assert.equal(stepsInert(s), false);
  await drawn();
  await pass(3_000);
  assert.equal(waitLine(s), 'Still making your account…');
  assert.equal(fieldButton(s).textContent, 'Importing…');
  assert.equal(s.imports().length, 0);
  await s.click(s.$('.ob-back'));
  assert.equal(s.heading(), 'Where do you live?');
  await landed(s);
  await savesLand(s);
  await importLands(s, [lesson(1, 600, 'CS2030 @ COM3')]);
  await pass(500);
  assert.equal(s.heading(), 'Where do you live?');
  assert.equal(s.$('.toast.show').textContent.trim(), `Imported 1 class for ${TERM}.`);
});

test('imported classes are listed from Monday, and only then does the main button say Continue', async () => {
  const s = await atTimetable();
  assert.equal(nextText(s), "I'll do this later");
  await typeLink(s);
  await s.click(fieldButton(s));
  await s.click(fieldButton(s));
  assert.equal(s.imports().length, 1, 'a second tap imports nothing more');
  await importLands(s, [lesson(0, 540, 'PS1101 @ LT9'), lesson(3, 600, 'CS2040 @ COM1'), lesson(3, 480, 'CS2030 @ COM3', 'COM3-0120')]);
  assert.equal(s.heading(), 'Your timetable', 'it stays, to show them');
  assert.deepEqual(
    [...document.querySelectorAll('.ob-week li')].map((el) => [
      el.querySelector('.ob-day').textContent,
      el.querySelector('strong').textContent,
    ]),
    [
      ['Wed', 'CS2030 @ COM3'],
      ['Wed', 'CS2040 @ COM1'],
      ['Sun', 'PS1101 @ LT9'],
    ],
  );
  assert.equal(nextText(s), 'Continue');
  assert.equal(fieldButton(s), null);
  await typeLink(s, `${LINK}&GEA1000=TUT:1`);
  assert.deepEqual([nextText(s), fieldButton(s).textContent], ["I'll do this later", 'Import'], 'another link is not in yet');
  await typeLink(s);
  await s.next();
  assert.equal(s.heading(), 'Get the app');
});

test('Paste takes the link out of what was copied and imports it', async () => {
  const s = await atTimetable({ readText: async () => `My timetable: ${LINK} see you` });
  assert.equal(fieldButton(s).textContent, 'Paste');
  await s.click(fieldButton(s));
  assert.deepEqual([s.$('#ob-share').value, s.imports()[0].body], [LINK, { share: LINK }]);
});

test('Paste with no link copied, or refused by the browser, says what to do; with no clipboard there is no button', async () => {
  const said = (s) => s.$('.ob-page [role="status"]').textContent;
  const other = await atTimetable({ readText: async () => 'hello' });
  await other.click(fieldButton(other));
  assert.deepEqual([said(other), other.$('#ob-share').value, other.imports().length], ['Copy the link in NUSMods first.', '', 0]);
  const refused = await atTimetable({
    readText: async () => {
      throw new DOMException('no', 'NotAllowedError');
    },
  });
  await refused.click(fieldButton(refused));
  assert.match(said(refused), /^Couldn't paste\./);
  assert.equal(fieldButton(await atTimetable()), null);
});

test('an import that lands after the step was left and come back to is shown there', async () => {
  const s = await atTimetable();
  await typeLink(s);
  await s.click(fieldButton(s));
  await s.click(s.$('.ob-back'));
  await s.next();
  assert.equal(fieldButton(s).textContent, 'Importing…');
  await savesLand(s);
  await importLands(s, [lesson(1, 600, 'CS2030 @ COM3')]);
  assert.deepEqual([s.$('#ob-share').value, nextText(s)], [LINK, 'Continue']);
  assert.equal(document.querySelectorAll('.ob-week li').length, 1);
});

test('a class still to be placed is offered again on coming back, and the same link is not imported twice', async () => {
  const s = await atTimetable();
  await typeLink(s);
  await s.click(fieldButton(s));
  await importLands(s, [lesson(1, 600, 'CS2030 @ COM3')], {
    unresolved: [{ module: 'CS2030', day: 3, arriveByMin: 540, venue: 'DUKENUS', offCampus: true }],
  });
  await s.next();
  await s.click(s.$('.ob-back'));
  assert.ok(s.$('.unplaced select'));
  s.$('#ob-share').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await settle(20);
  assert.equal(s.imports().length, 1);
});

test('an import that is refused is said on the step, which can still be left', async () => {
  const s = await atTimetable();
  await typeLink(s, 'hello');
  await s.click(fieldButton(s));
  await s.imports()[0].answer({ error: 'not a valid NUSMods share link' }, 400);
  assert.equal(s.$('.ob-page .form-error').textContent, 'Not a valid NUSMods share link.');
  assert.deepEqual([nextText(s), fieldButton(s).textContent], ["I'll do this later", 'Import']);
  await s.next();
  assert.equal(s.heading(), 'Get the app');
});

test('a class whose venue has no stop can be placed in setup, and joins the list', async () => {
  const s = await atTimetable();
  await typeLink(s);
  await s.click(fieldButton(s));
  await importLands(s, [], { unresolved: [{ module: 'CS2030', day: 3, arriveByMin: 540, venue: 'DUKENUS', offCampus: true }] });
  assert.equal(nextText(s), 'Continue');
  const stop = s.$('.unplaced select');
  stop.value = 'COM3';
  stop.dispatchEvent(new Event('change', { bubbles: true }));
  await drawn();
  assert.equal(s.$('.unplaced'), null);
  assert.equal(s.$('.ob-week strong').textContent, 'CS2030 @ DUKENUS');
  assert.equal(s.puts().at(-1).body.manual.length, 1);
});

test('Skip setup after a failure tries again, once', async () => {
  const s = await openAccount();
  await s.tapStart();
  await s.accounts()[0].fails();
  await s.click(s.skipLink());
  assert.equal(s.accounts().length, 2);
  await s.accounts()[1].fails();
  assert.equal(s.skipLink().disabled, false);
  assert.equal(s.trouble(), `${OFFLINE}Try again`);
  assert.equal(s.left(), null);
});

test('a last save that fails says so on Now, and the app opens anyway', async () => {
  const s = await openAccount();
  await s.tapStart();
  await landed(s);
  await s.click(s.skipLink());
  await s.puts()[0].answer({ error: 'something broke' }, 500);
  await pass(240);
  assert.equal(s.left(), null, 'not before one read has said whether it was made');
  await s.reads()[0].answer(MADE.profile, 200, { etag: '"0"' });
  await pass(240);
  assert.equal(s.left(), '/app/');
  assert.equal(s.say(), 'Not saved. Something broke.');
});

test("a step's save that fails for the network goes again with the last one; one the server refuses is said", async () => {
  const s = await openAccount();
  await s.tapStart();
  await landed(s);
  await walkSeven();
  await s.next();
  await s.puts()[0].fails();
  await s.reads()[0].fails();
  assert.equal(s.puts().length, 1);
  assert.equal(s.$('.toast.show'), null);
  await s.click(s.skipLink());
  assert.deepEqual([s.puts()[1].body.homeWalkMin, s.puts()[1].body.seen], [7, ['onboarding']]);

  const refused = await openAccount();
  await refused.tapStart();
  await landed(refused);
  await walkSeven();
  await refused.next();
  await refused.puts()[0].answer({ error: 'bad walk' }, 400);
  assert.match(refused.$('.toast.show').textContent, /Not saved. Bad walk./);
});

test('setup that has not loaded at the tap leaves the form, and says why', async () => {
  parts.fail = true;
  const s = await openAccount();
  await s.tapStart();
  assert.equal(s.$('#login-error').textContent, "Couldn't reach terminus. Check your connection.");
  assert.equal(s.accounts().length, 0);
  parts.fail = false;
  await s.tapStart();
  assert.equal(s.heading(), 'Where do you live?');
  assert.deepEqual(unhandled, []);
});

for (const file of ['settings.js', 'onboarding.js', 'settings-pages.js'])
  test(`a part that failed to load (${file}), which the browser remembers, is asked for at a new address at the next tap`, async () => {
    broken.file = file;
    const s = await openAccount();
    assert.deepEqual([...broken.asked], [file]);
    broken.file = null;
    try {
      await s.tapStart();
      assert.equal(s.heading(), 'Where do you live?');
    } finally {
      broken.asked.clear();
    }
  });

test('the marks: the first step ends its wait before the account, which has its own', async () => {
  const s = await openAccount();
  await s.tapStart();
  const marks = () => performance.getEntriesByType('measure').map(({ name }) => name);
  const { drawFrame } = await import('./_app.mjs');
  drawFrame();
  assert.deepEqual(marks(), ['start_tap_next_screen']);
  await landed(s);
  drawFrame();
  assert.deepEqual(marks(), ['start_tap_next_screen', 'start_account_ready']);
});

const EMAIL = { email: 'a@u.nus.edu', anonymous: false, onboarding: null };
const A_HOME = { ...MADE.profile, version: 4, home: { stops: ['PGPR', 'PGP'], residence: 'PGP' }, walkPace: 'fast' };
const chosenHome = () => document.querySelectorAll('.ob-tile[aria-checked="true"]').length;
const previewText = () => document.querySelector('.side-preview')?.textContent ?? '';

async function throughSetup(s) {
  await s.tapStart();
  assert.equal(s.puts().length, 0, 'nothing is saved before there is an account');
  await landed(s);
  await s.campus()[0]?.answer(CAMPUS);
  assert.equal(chosenHome(), 0, 'no home stop chosen');
  while (s.puts().some((x) => !x.done)) {
    const put = s.puts().find((x) => !x.done);
    put.done = true;
    await saved(put);
  }
  await s.click(s.skipLink());
  await saved(s.puts().at(-1), 2);
  await pass(240);
  return s;
}
const afterReload = (s, options) => (s.reloads() ? openAccount(options) : s);

for (const [name, open] of [
  [
    'made in this page',
    async () => {
      const s = await openAccount({ search: '' });
      await s.tapStart();
      await landed(s);
      await s.campus()[0].answer(CAMPUS);
      await s.pickHome();
      assert.equal(chosenHome(), 1);
      return s;
    },
  ],
  [
    'signed in by email',
    async () => {
      const s = await openAccount({ search: '', me: EMAIL });
      await s.of('/api/me/profile')[0].answer(A_HOME, 200, { etag: '"4"' });
      await s.campus()[0].answer(CAMPUS);
      await drawn();
      await s.of('/api/me/next')[0].answer(CARD);
      for (const put of s.puts()) await saved(put, 5);
      assert.match(previewText(), /GEA1000/);
      return s;
    },
  ],
])
  test(`an account ${name}, ended elsewhere, leaves nothing for the next one made in the tab: no home stop, save or card`, async () => {
    const first = await open();
    const before = first.asked.length;
    await first.endedElsewhere();
    const second = await afterReload(first, { search: '' });
    if (second === first) first.asked.splice(0, before);
    await throughSetup(second);
    for (const { body } of second.puts()) assert.deepEqual([body.home, body.walkPace], [null, 'normal']);
    assert.ok(document.querySelector('.side-preview'));
    assert.doesNotMatch(previewText(), /GEA1000/);
    assert.equal(first.reloads(), 1);
  });

test('word that a session ended leaves the form and setup alone while this page has had no account', async () => {
  const s = await openAccount();
  await s.endedElsewhere();
  assert.equal(s.reloads(), 0);
  await s.tapStart();
  await s.endedElsewhere();
  assert.equal(s.reloads(), 0);
  assert.equal(s.heading(), 'Where do you live?');
});

const ENDED = 'terminus.ended';
const inTab = () => (sessionStorage.getItem(ENDED) ? { [ENDED]: sessionStorage.getItem(ENDED) } : {});
const openSettings = async (options) => {
  const s = await openAccount({ search: '', me: EMAIL, ...options });
  await s.of('/api/me/profile')[0].answer(A_HOME, 200, { etag: '"4"' });
  await s.campus()[0].answer(CAMPUS);
  await drawn();
  return s;
};

test('an account that still answers after its session ended reloads the page once, not for ever', async () => {
  const first = await openSettings();
  await first.endedElsewhere();
  await first.endedElsewhere();
  assert.equal(first.reloads(), 1);
  const second = await openSettings({ tab: inTab() });
  assert.ok(second.$('#app'));
  await second.endedElsewhere();
  await second.endedElsewhere();
  await drawn();
  assert.equal(second.reloads(), 0);
  assert.equal(second.$('#app'), null, 'nothing of the account stays on screen');
  assert.equal(second.$('.signin'), null, 'and no other account can be made on top of it');
  assert.match(second.$('#root').textContent, /^You’re signed out\. Sign in again$/);
});

test('word that the session ended, while the page still loads the account, is not covered by what loads', async () => {
  const s = await openAccount({ search: '', me: EMAIL, tab: { [ENDED]: '1' } });
  await s.endedElsewhere();
  await s.of('/api/me/profile')[0].answer(A_HOME, 200, { etag: '"4"' });
  await s.campus()[0].answer(CAMPUS);
  await drawn();
  assert.equal(s.$('#app'), null);
  assert.match(s.$('#root').textContent, /You’re signed out/);
});

test('once the form has been shown, the next account made in the tab can end the same way', async () => {
  const s = await openAccount({ search: '', tab: { [ENDED]: '1' } });
  await s.tapStart();
  await landed(s);
  await s.endedElsewhere();
  assert.equal(s.reloads(), 1);
});

test('with storage blocked nothing can count the reloads, so there are none', async () => {
  const s = await openSettings();
  sessionStorage.setItem = () => {
    throw new Error('blocked');
  };
  await s.endedElsewhere();
  await drawn();
  assert.equal(s.reloads(), 0);
  assert.match(s.$('#root').textContent, /You’re signed out/);
});

const atHistory = async (move) => {
  move();
  await pass(50);
  await settle(20);
  await pass(300);
};
const inHistory = () => history.state?.setupStep ?? 0;

test('the browser’s Back goes to the step before, and Forward stays so no choice goes unsaved', async () => {
  const s = await openAccount();
  await s.tapStart();
  await landed(s);
  await s.next();
  await s.next();
  assert.equal(s.heading(), 'Get the app');
  await atHistory(() => history.back());
  assert.equal(s.heading(), 'Your timetable');
  await atHistory(() => history.back());
  assert.equal(s.heading(), 'Where do you live?');
  await atHistory(() => history.forward());
  assert.equal(s.heading(), 'Where do you live?');
  assert.equal(inHistory(), 0);
  assert.equal(s.left(), null);
});

test('a page opened on a step an earlier setup left goes back over the steps before sign-in shows', async () => {
  const s = await openAccount({ steps: 2 });
  await atHistory(() => {});
  assert.ok(s.$('.signin'));
  assert.equal(inHistory(), 0);
  await s.tapStart();
  assert.equal(s.heading(), 'Where do you live?');
});

test('the Back on a step takes its history entry with it', async () => {
  const s = await openAccount();
  await s.tapStart();
  await landed(s);
  await s.next();
  assert.equal(inHistory(), 1);
  await atHistory(() => s.$('.ob-back').click());
  assert.equal(s.heading(), 'Where do you live?');
  assert.equal(inHistory(), 0);
});

test('leaving setup goes back over its steps, so Back from the app does not land on them', async () => {
  const s = await openAccount();
  await s.tapStart();
  await landed(s);
  await s.next();
  await s.next();
  assert.equal(inHistory(), 2);
  await s.click(s.skipLink());
  await saved(s.puts()[0]);
  if (s.puts()[1]) await saved(s.puts()[1], 2);
  for (let i = 0; i < 4; i++) await atHistory(() => {});
  assert.equal(s.left(), '/app/');
  assert.equal(inHistory(), 0);
});

test('Back while a last save is held is shown once it has failed', async () => {
  const s = await openAccount();
  await s.tapStart();
  await s.next();
  await s.next();
  await s.click(s.skipLink());
  await atHistory(() => history.back());
  assert.equal(s.heading(), 'Get the app', 'setup is still leaving');
  await s.accounts().at(-1).fails();
  await pass(300);
  assert.equal(s.heading(), 'Your timetable');
});

test('Forward onto a step once setup is over comes straight back', async () => {
  const s = await openAccount({ search: '' });
  await s.tapStart();
  await landed(s);
  await s.next();
  await s.click(s.skipLink());
  await saved(s.puts()[0]);
  if (s.puts()[1]) await saved(s.puts()[1], 2);
  for (let i = 0; i < 4; i++) await atHistory(() => {});
  assert.equal(s.heading(), null, 'Settings is on screen');
  await atHistory(() => history.forward());
  assert.equal(inHistory(), 0);
});

test('Back on the first question and a second start share the unfinished account request', async () => {
  const s = await openAccount();
  await s.tapStart();
  assert.ok(s.$('.ob-back'));
  await s.click(s.$('.ob-back'));
  assert.ok(s.$('#login-email'));
  assert.equal(s.heading(), null);
  await s.tapStart();
  assert.equal(s.accounts().length, 1);
  await atHistory(() => history.back());
  await landed(s);
  assert.ok(s.$('#login-email'), 'the late reply does not take us back into setup');
  await atHistory(() => history.forward());
  assert.equal(s.heading(), null);
  await s.tapStart();
  assert.equal(s.heading(), 'Where do you live?');
  assert.equal(s.accounts().length, 1);
  assert.equal(s.puts().length, 0);
});

test('returning to the form keeps choices and an unsubmitted timetable link through a wrong code', async () => {
  const s = await openAccount();
  await s.tapStart();
  await landed(s);
  await s.campus()[0].answer(CAMPUS);
  await s.pickHome();
  await s.next();
  await saved(s.puts()[0]);
  await typeLink(s);
  for (let i = 0; i < 2; i++) await atHistory(() => history.back());
  assert.equal(s.$('.signin-alt button')?.textContent, 'Resume setup');
  await codeTyped(s, { error: 'wrong code' }, 400);
  await s.click(s.$('#sent-step .btn.ghost'));
  await s.tapStart();
  assert.equal(chosenHome(), 1);
  await s.next();
  assert.equal(s.$('#ob-share').value, LINK);
  assert.equal(s.accounts().length, 0, 'no new account after entering a code');
});

test('an anonymous creation limit still lets someone request a sign-in email after Back', async () => {
  const s = await openAccount();
  await s.tapStart();
  await s.accounts()[0].answer({ error: 'too many attempts' }, 429, { 'retry-after': '60' });
  await atHistory(() => history.back());
  assert.ok(s.$('#login-email'));
  await codeAsked(s, { ok: true });
  assert.equal(s.$('#sent-step').hidden, false);
  assert.equal(s.accounts().length, 1);
});

test('a backed-out setup waits for creation and saves before sending a sign-in link', async () => {
  const s = await openAccount();
  await s.tapStart();
  await walkSeven();
  await s.next();
  await atHistory(() => history.back());
  await atHistory(() => history.back());
  const input = s.$('#login-email');
  assert.ok(input);
  input.value = 'a@u.nus.edu';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await settle();
  input.form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await settle(20);
  const requests = () => s.of('/api/auth/login').length;
  assert.equal(requests(), 0);
  await landed(s);
  assert.equal(requests(), 0);
  await saved(s.puts()[0]);
  assert.equal(requests(), 1);
});

const submitEmail = async (s) => {
  const input = s.$('#login-email');
  input.value = 'a@u.nus.edu';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await settle();
  input.form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await settle(20);
};
const logins = (s) => s.of('/api/auth/login').length;

test('a sign-in link from a backed-out setup waits for an import tapped before the account was made', async () => {
  const s = await openAccount();
  await s.tapStart();
  await s.next();
  await typeLink(s);
  await s.click(fieldButton(s));
  for (let i = 0; i < 2; i++) await atHistory(() => history.back());
  await submitEmail(s);
  await landed(s);
  for (const put of s.puts()) await saved(put);
  assert.equal(s.imports().length, 1);
  assert.equal(logins(s), 0);
  await s.imports()[0].answer({ error: 'that link has no classes' }, 400);
  await settle(20);
  assert.equal(logins(s), 1, 'a failed import does not stop the email');
  assert.equal(s.$('#login-error').textContent, '');
});

const setupTab = () => ({ 'terminus.setup': sessionStorage.getItem('terminus.setup') });

test('Skip saves a chosen hall with completion before leaving setup', async () => {
  for (const search of ['?next=/app/', '']) {
    const s = await openAccount({ search });
    await s.tapStart();
    await landed(s);
    await s.campus()[0].answer(CAMPUS);
    await s.pickHome();
    await s.click(s.skipLink());
    const [put] = s.puts();
    assert.equal(put.body.home?.residence, 'PGP');
    assert.deepEqual(put.body.seen, ['onboarding']);
    assert.equal(s.left(), null);
    await saved(put);
    await pass(600);
    if (search) assert.equal(s.left(), '/app/');
    else assert.equal(s.heading(), null);
    if (s.puts()[1]) await saved(s.puts()[1], 2);
  }
});

test('a different web session ignores both active and paused setup in the same tab', async () => {
  const s = await openAccount();
  await s.tapStart();
  await landed(s);
  const active = setupTab();
  await atHistory(() => history.back());
  const paused = setupTab();
  for (const tab of [active, paused]) {
    for (const account of [EMAIL, MADE.me]) {
      const me = { ...account, onboarding: null, sessionTag: 'another' };
      const again = await openAccount({ me, tab });
      await again.reads()[0].answer(A_HOME, 200, { etag: '"4"' });
      await again.campus()[0].answer(CAMPUS);
      await drawn();
      assert.equal(again.left(), '/app/');
      assert.equal(sessionStorage.getItem('terminus.setup'), null);
    }
  }
});

test('a new email added to a backed-out setup carries on with setup, with no Back to the form', async () => {
  for (const search of ['?next=/app/', '']) {
    const s = await openAccount({ search });
    await s.tapStart();
    await landed(s);
    await s.campus()[0].answer(CAMPUS);
    await s.pickHome();
    await s.next();
    for (let i = 0; i < s.puts().length; i++) await saved(s.puts()[i], i + 1);
    for (let i = 0; i < 2; i++) await atHistory(() => history.back());
    const home = s.puts().at(-1).body;
    const me = { ...EMAIL, sessionTag: 'signed' };
    await codeTyped(s, { ok: true, me, profile: home, profileVersion: '"3"' });
    assert.deepEqual([s.left(), s.reloads()], [null, 1]);
    const again = await openAccount({ search, me, tab: setupTab() });
    await again.reads()[0].answer(home, 200, { etag: '"3"' });
    await again.campus()[0].answer(CAMPUS);
    await drawn();
    assert.equal(again.heading(), 'Where do you live?');
    assert.equal(again.$('.ob-back'), null);
  }
});

test('a home chosen and left without Continue is saved on the way back to the form', async () => {
  const s = await openAccount();
  await s.tapStart();
  await landed(s);
  await s.campus()[0].answer(CAMPUS);
  await s.pickHome();
  assert.equal(s.puts().length, 0);
  await atHistory(() => history.back());
  assert.ok(s.$('#login-email'));
  assert.equal(s.puts().length, 1);
  assert.ok(s.puts()[0].body.home.stops.length > 0);
  await saved(s.puts()[0]);
  await s.tapStart();
  assert.equal(chosenHome(), 1);
  await atHistory(() => history.back());
  assert.equal(s.puts().length, 1, 'a saved choice is not sent again');
});

test('a walk time alone is not setup to resume, before a reload or after', async () => {
  const s = await openAccount();
  await s.tapStart();
  await landed(s);
  await s.campus()[0].answer(CAMPUS);
  await walkSeven();
  await s.next();
  await saved(s.puts()[0]);
  for (let i = 0; i < 2; i++) await atHistory(() => history.back());
  assert.equal(s.$('.signin-alt .link-btn').textContent, 'Use terminus in this browser only');

  const again = await openAccount({ me: { ...MADE.me, onboarding: null }, tab: setupTab() });
  await again.reads()[0].answer(s.puts()[0].body, 200, { etag: '"1"' });
  await again.campus()[0].answer(CAMPUS);
  await drawn();
  assert.equal(again.$('.signin-alt .link-btn').textContent, 'Use terminus in this browser only');
  await again.tapStart();
  assert.equal(walkBox().value, '7');
  assert.equal(again.accounts().length, 0);
});

test('first email setup has no Back to sign-in and survives a reload after saving home', async () => {
  const me = { ...EMAIL, sessionTag: 'signed' };
  const s = await openAccount({ me: { ...me, onboarding: 'full' } });
  await s.reads()[0].answer(MADE.profile, 200, { etag: '"0"' });
  await s.campus()[0].answer(CAMPUS);
  await drawn();
  assert.equal(s.heading(), 'Where do you live?');
  assert.equal(s.$('.ob-back'), null);
  await s.pickHome();
  await s.next();
  await saved(s.puts()[0]);
  const again = await openAccount({ me, tab: setupTab() });
  await again.reads()[0].answer(s.puts()[0].body, 200, { etag: '"1"' });
  await again.campus()[0].answer(CAMPUS);
  await drawn();
  assert.equal(again.heading(), 'Where do you live?');
  assert.equal(again.$('.ob-back'), null);
});

const otherTabShows = async (account) => {
  window.dispatchEvent(Object.assign(new Event('storage'), { key: 'terminus.account', newValue: account }));
  await settle(20);
};
const SETTLED = { ...MADE.profile, seen: ['onboarding'] };

test('the account page reloads when another tab shows the browser on another account, and only then', async () => {
  const me = { ...EMAIL, onboarding: null, accountTag: 'first' };
  const s = await openAccount({ search: '', me });
  await s.reads()[0].answer(SETTLED, 200, { etag: '"1"' });
  await s.campus()[0].answer(CAMPUS);
  await drawn();
  assert.equal(localStorage.getItem('terminus.account'), 'first+');
  document.dispatchEvent(new Event('visibilitychange'));
  window.dispatchEvent(new Event('focus'));
  await otherTabShows('first+');
  window.dispatchEvent(Object.assign(new Event('storage'), { key: 'added-places', newValue: 'second+' }));
  await settle(20);
  assert.deepEqual(
    [s.of('/api/me').length, s.reloads()],
    [2, 0],
    'coming back to this tab asks once, and the same account in another tab asks nothing',
  );
  await otherTabShows('second+');
  assert.equal(s.reloads(), 1);
  await otherTabShows('third+');
  assert.equal(s.reloads(), 1, 'not over and over while it still shows the same account');
});

for (const [name, live, reloads, words] of [
  ['the same account', 'first', 0, 'first+'],
  ['another account', 'second', 1, 'live+'],
])
  test(`the account page opened on a kept answer says nothing to the other tabs, and once live finds ${name}`, async () => {
    const me = { ...EMAIL, onboarding: null, accountTag: 'first' };
    const meHeaders = { 'x-terminus-cached': '1' };
    const s = await openAccount({ search: '', me, meHeaders, said: 'live+' });
    assert.equal(s.reads()[0].account, 'first');
    await s.reads()[0].answer(SETTLED, 200, { etag: '"1"' });
    await s.campus()[0].answer(CAMPUS);
    await drawn();
    assert.ok(s.$('#logout'), 'the page is shown');
    assert.equal(localStorage.getItem('terminus.account'), 'live+');
    const before = s.of('/api/me').length;
    await pass(120_000);
    assert.equal(s.of('/api/me').length, before, 'asks nothing on a timer');
    delete meHeaders['x-terminus-cached'];
    me.accountTag = live;
    window.dispatchEvent(new Event('online'));
    await settle(20);
    assert.deepEqual([s.reloads(), localStorage.getItem('terminus.account')], [reloads, words]);
  });

test('on the account page the newest answer about the account counts, though a later request fails or an older one comes after', async () => {
  const kept = { ...EMAIL, onboarding: null, accountTag: 'first' };
  const waiting = [];
  let isOpen = false;
  const me = async () => {
    if (isOpen) return new Promise((ok, fail) => waiting.push({ ok, fail }));
    isOpen = true;
    return Response.json(kept, { headers: { 'x-terminus-cached': '1' } });
  };
  const s = await openAccount({ search: '', me, said: 'live+' });
  await s.reads()[0].answer(SETTLED, 200, { etag: '"1"' });
  await s.campus()[0].answer(CAMPUS);
  await drawn();
  const ask = async () => {
    window.dispatchEvent(new Event('online'));
    await settle(20);
    return waiting.at(-1);
  };
  const answer = async (one, email) => {
    one.ok(Response.json({ ...kept, email }));
    await settle(20);
    return localStorage.getItem('terminus.account');
  };
  const good = await ask();
  const lost = await ask();
  lost.fail(new TypeError('offline'));
  await settle(20);
  assert.equal(await answer(good, 'a@u.nus.edu'), 'first+', 'the later one failed');
  const [older, newer] = [await ask(), await ask()];
  assert.equal(await answer(older, null), 'first');
  assert.equal(await answer(newer, 'a@u.nus.edu'), 'first+', 'both in turn');
  const [late, first] = [await ask(), await ask()];
  await answer(first, 'a@u.nus.edu');
  assert.equal(await answer(late, null), 'first+', 'the older one came last');
});

test('an email added in another tab reloads an account page that shows none, also while its own form is open', async () => {
  const me = { ...EMAIL, email: null, anonymous: true, onboarding: null, accountTag: 'first' };
  const s = await openAccount({ search: '', me });
  await s.reads()[0].answer(SETTLED, 200, { etag: '"1"' });
  await s.campus()[0].answer(CAMPUS);
  await drawn();
  assert.equal(localStorage.getItem('terminus.account'), 'first');
  s.$('#add-email').click();
  await settle(20);
  assert.ok(s.$('#login-email'));
  await otherTabShows('first+');
  assert.equal(s.reloads(), 1);
});

test('the sign-in page names nobody, and reloads when another tab signs in', async () => {
  const s = await openAccount({ search: '' });
  assert.equal(localStorage.getItem('terminus.account') ?? '', '');
  const email = s.$('#login-email');
  email.value = 'you@u.nus.edu';
  email.dispatchEvent(new Event('input', { bubbles: true }));
  email.form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await settle(20);
  assert.deepEqual(
    s.of('/api/auth/login').map((x) => x.account),
    [undefined],
  );
  await otherTabShows('');
  assert.equal(s.reloads(), 0);
  await otherTabShows('first+');
  assert.equal(s.reloads(), 1);
});

test('Sign out on a page the browser has left signs nobody out and forgets nothing here', async () => {
  const me = { ...EMAIL, onboarding: null, accountTag: 'first' };
  const s = await openAccount({ search: '', me });
  await s.reads()[0].answer(SETTLED, 200, { etag: '"1"' });
  await s.campus()[0].answer(CAMPUS);
  await drawn();
  localStorage.setItem('pinned-count', '2');
  s.$('#logout').click();
  await settle(20);
  const [out] = s.of('/api/auth/logout');
  assert.equal(out.account, 'first');
  await out.answer({ error: 'nothing was changed', otherAccount: true }, 412);
  assert.equal(s.reloads(), 1);
  assert.equal(localStorage.getItem('pinned-count'), '2');
});

test('Sign out that does not reach the server leaves here, but does not tell the other tabs that nobody is signed in', async () => {
  const me = { ...EMAIL, onboarding: null, accountTag: 'first' };
  const s = await openAccount({ search: '', me });
  await s.reads()[0].answer(SETTLED, 200, { etag: '"1"' });
  await s.campus()[0].answer(CAMPUS);
  await drawn();
  s.$('#logout').click();
  await settle(20);
  await s.of('/api/auth/logout')[0].fails();
  await pass(2500);
  assert.equal(s.reloads(), 1);
  assert.equal(localStorage.getItem('terminus.account'), 'first+');
});

test('a session ended elsewhere shows on the account page at its next request, not as a save that failed', async () => {
  const me = { ...EMAIL, onboarding: null, accountTag: 'first' };
  const s = await openAccount({ search: '', me });
  await s.reads()[0].answer(SETTLED, 200, { etag: '"1"' });
  await s.campus()[0].answer(CAMPUS);
  await drawn();
  if (s.puts()[0]) await saved(s.puts()[0], 2);
  const P = await s.load('account/profile.js');
  P.edit((x) => (x.gapHours += 1));
  await settle(20);
  await s.puts().at(-1).answer({ error: 'sign in' }, 401);
  await pass(2500);
  assert.equal(s.reloads(), 1);
  assert.equal(localStorage.getItem('terminus.account'), '');
});

test('a setting is not carried over to the account the browser has moved to', async () => {
  const me = { ...EMAIL, onboarding: null, accountTag: 'first' };
  const s = await openAccount({ search: '', me });
  await s.reads()[0].answer({ ...MADE.profile, seen: ['onboarding'] }, 200, { etag: '"1"' });
  await s.campus()[0].answer(CAMPUS);
  await drawn();
  if (s.puts()[0]) await saved(s.puts()[0], 2);
  const P = await s.load('account/profile.js');
  const { gapHours } = P.profile.get();
  const refused = { error: 'nothing was changed', otherAccount: true };
  const change = async () => {
    P.edit((x) => (x.gapHours = gapHours + 1));
    await settle(20);
    return s.puts().at(-1);
  };

  const put = await change();
  assert.equal(put.account, 'first');
  const puts = s.puts().length;
  me.accountTag = 'second';
  await put.answer(refused, 412);
  assert.deepEqual([s.puts().length, s.reads().length], [puts, 1], 'not tried again on whatever account is there now');
  assert.equal(P.profile.get().gapHours, gapHours, 'what was not saved is not shown as if it was');
  assert.match(document.body.textContent, /Not saved\. Nothing was changed/);
  assert.equal(s.reloads(), 1);
});
