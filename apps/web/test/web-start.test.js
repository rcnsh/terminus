import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import NEW_PROFILE from '../../../fixtures/setup/profile.json' with { type: 'json' };
import { CAMPUS } from './_campus.mjs';
import { CARD, drawn, visit } from './_app.mjs';
import { APPLY, PREVIEW, REVIEW, adds, group, replaces } from './_import.mjs';
import { pass } from './_clock.mjs';
import { web } from './_web.mjs';
import { settle } from './_dom.mjs';

const MADE = {
  ok: true,
  me: { kind: 'web', devices: 1, onboarding: 'full', sessionTag: 'anon', accountTag: 'anon' },
  profile: { version: 1, ...NEW_PROFILE },
  profileVersion: '"0"',
};
const SET_UP = { kind: 'web', devices: 1, onboarding: null, accountTag: 'first' };
const PARTS = ['settings', 'onboarding', 'settings-pages', 'search-box', 'search'];
const SETTLED = { ...MADE.profile, seen: ['onboarding'] };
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
    imports: () => of(PREVIEW),
    applies: () => of(APPLY),
    left: () => left,
    of,
    reloads: () => reloads,
    endedElsewhere: async () => {
      for (const f of heard) f({ data: { kind: 'campus', status: 401 } });
      await settle(20);
    },
    tapStart: () => click($('.welcome .btn.accent')),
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
const OFFLINE = "Couldn't start. Couldn't reach terminus. Check your connection.";

test('setup is on screen at the tap, with the account still being made', async () => {
  const s = await openAccount();
  await s.tapStart();
  assert.equal(s.heading(), 'Where do you live?');
  assert.equal(s.$('.welcome:not([inert])'), null, 'the form is gone at the tap, and only its picture is left to move off');
  assert.equal(s.accounts().length, 1);
  assert.deepEqual(s.pages(), ['/api/me', '/api/auth/anon/web'], 'and nothing else asked for');
  await landed(s);
  assert.equal(s.heading(), 'Where do you live?', 'the reply changes nothing on screen');
  assert.equal(s.campus().length, 1);
  assert.equal(s.puts().length, 0);
  await pass(444);
  assert.equal(s.$('.welcome'), null);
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

test('Skip setup goes on the last step, keeps its place and comes back with Back', async () => {
  const s = await openAccount();
  await s.tapStart();
  const spare = () => [s.skipLink().classList.contains('is-spare'), s.skipLink().disabled];
  assert.deepEqual(spare(), [false, false]);
  await s.next();
  assert.deepEqual(spare(), [false, false]);
  await s.next();
  assert.equal(s.heading(), 'Get the app');
  assert.deepEqual(spare(), [true, true]);
  await s.click(s.$('.ob-back'));
  assert.equal(s.heading(), 'Your timetable');
  assert.deepEqual(spare(), [false, false]);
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
  s.$('.welcome .btn.accent').click();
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
  const s = await openAccount({ me: SET_UP });
  await s.of('/api/me/profile')[0].answer(A_HOME, 200, { etag: '"4"' });
  await s.campus()[0].answer(CAMPUS);
  await settle(20);
  assert.equal(s.left(), '/app/');
  assert.equal(s.arriving(), null);
});

test('the start page carries no ids, since the picture that moves off is a copy of it', async () => {
  await openAccount();
  assert.equal(document.querySelectorAll('.welcome [id]').length, 0);
});

test('with reduced motion asked for, the form and a step change at once and leave no picture', async () => {
  const s = await openAccount();
  globalThis.matchMedia = window.matchMedia = (q) => ({
    matches: /reduced-motion/.test(q),
    addEventListener() {},
    removeEventListener() {},
  });
  s.$('.welcome .btn.accent').click();
  await settle(20);
  assert.equal(s.heading(), 'Where do you live?');
  assert.equal(s.$('.welcome'), null);
  await pass(300);
  s.$('.ob-actions .ob-next').click();
  await settle(20);
  assert.equal(s.heading(), 'Your timetable');
  assert.equal(document.querySelector('.ob-ghost'), null);
});

for (const [name, fail, reason] of [
  ['offline', (x) => x.fails(), OFFLINE],
  ['a server error', (x) => x.answer({ error: 'something broke' }, 500), "Couldn't start. Something broke."],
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
  assert.equal(s.trouble(), "Couldn't start. Too many attempts, try again in a minute.Try again");
  await s.again();
  assert.equal(s.accounts().length, 1);
  assert.equal(s.trouble(), "Couldn't start. terminus is busy. Try again in a minute.Try again");
});

test('the list of halls says what it waits for after 3 s, until the step is left', async () => {
  const s = await openAccount();
  await s.tapStart();
  await drawn();
  await pass(3_000);
  assert.equal(waitLine(s), 'Still starting…');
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
  ['Skip setup', toTimetable, (s) => s.skipLink(), [['onboarding']]],
  ['the last button', toLastStep, lastButton, [['onboarding']]],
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
    await pass(120);
    assert.equal(waitLine(s), 'Still starting…');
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

test('parts from another version load the page again, once, and not while the start page is only getting ready', async () => {
  parts.fail = 'another version';
  try {
    const s = await openAccount();
    assert.equal(s.reloads(), 0, 'nothing was asked for yet');
    await s.tapStart();
    assert.deepEqual([s.reloads(), s.$('.welcome .form-error').textContent, s.accounts().length], [1, '', 0]);
    const again = await openAccount({ isReloaded: true });
    await again.tapStart();
    assert.equal(again.reloads(), 0, 'it did not help the first time');
    assert.match(again.$('.welcome .form-error').textContent, /Couldn't reach terminus/);
  } finally {
    parts.fail = false;
  }
});

test('with a timetable, parts from another version load the page again, and one that opens may do so at the next deploy', async () => {
  parts.fail = 'another version';
  try {
    const s = await openAccount({ search: '', me: { ...SET_UP, sessionTag: 'a' } });
    for (const one of s.asked) await one.answer?.(one.path === '/api/campus' ? CAMPUS : { version: 1, ...NEW_PROFILE });
    assert.equal(s.reloads(), 1);
  } finally {
    parts.fail = false;
  }
  const s = await openAccount({ search: '', me: { ...SET_UP, sessionTag: 'a' }, isReloaded: true });
  await settle(20);
  assert.deepEqual([s.reloads(), history.state.isReloaded], [0, false]);
});

const CODE = 'ABC234';
const PHONE = { name: 'Sam’s phone', platform: 'ios', paired: false };
const WRONG = { error: 'that code is wrong or has expired' };
const FULL = { error: 'that timetable is already on 5 devices, the most there can be; remove one in Devices first' };
const checks = (s) => s.of('/api/pair/check');
const pairings = (s) => s.of('/api/pair/web');
const ghost = (s) => s.$('.welcome .btn.ghost');
const joinHeading = (s) => s.$('.join h1').textContent;
const joinError = (s) => s.$('.join .form-error').textContent;
const pairButton = (s) => s.$('.join .btn.accent');
const typeInto = async (s, text) => {
  const box = s.$('#pair-code');
  box.value = text;
  box.dispatchEvent(new Event('input', { bubbles: true }));
  await settle(20);
};
const typeCode = async (s, text = CODE) => {
  await s.click(ghost(s));
  await typeInto(s, text);
};
const answersAs = (s, me) => (s.now.me = me);

async function openFree({ me = null, ...options } = {}) {
  const now = { me };
  const reply = async () => (now.me ? Response.json(now.me) : Response.json({ error: 'Sign in' }, { status: 401 }));
  return Object.assign(await openAccount({ ...options, me: reply }), { now });
}
async function atConfirm(options) {
  const s = await openFree(options);
  await typeCode(s);
  await checks(s)[0].answer(PHONE);
  s.asked.length = 0;
  return s;
}

test('the start page has two ways in and says what neither asks for', async () => {
  const s = await openAccount();
  assert.deepEqual(
    [...document.querySelectorAll('.welcome button')].map((x) => x.textContent),
    ['Start', 'Pair with a code'],
  );
  assert.match(s.$('.welcome').textContent, /No account, no email\./);
  assert.equal(document.querySelector('input'), null);
});

test('a browser removed from its timetable forgets what it kept, says what happened, and says it once', async () => {
  const s = await openFree({ said: 'first' });
  localStorage.setItem('pinned-count', '2');
  assert.match(s.$('.welcome [role="status"]').textContent, /^This browser is no longer paired\./);
  assert.doesNotMatch(s.$('.welcome').textContent, /No account, no email/);
  assert.equal(localStorage.getItem('terminus.account'), '');
  const again = await openAccount({ said: localStorage.getItem('terminus.account') });
  assert.equal(again.$('.welcome [role="status"]'), null);
});

test('a code is checked at its sixth letter and nothing changes until Pair is tapped; then the browser opens on that timetable', async () => {
  const s = await openFree();
  localStorage.setItem('terminus.clock', '24');
  await typeCode(s, 'abc-23');
  assert.equal(checks(s).length, 0);
  await typeInto(s, 'abc-234');
  assert.deepEqual(
    checks(s).map((x) => x.body),
    [{ code: CODE }],
  );
  await checks(s)[0].answer(PHONE);
  assert.equal(joinHeading(s), 'Pair with Sam’s phone?');
  assert.doesNotMatch(s.$('.join').textContent, /Pairing replaces/, 'nothing here to replace');
  await pass(60_000);
  assert.equal(pairings(s).length, 0);
  pairButton(s).click();
  await settle(20);
  assert.deepEqual(
    pairings(s).map((x) => x.body),
    [{ code: CODE }],
  );
  answersAs(s, SET_UP);
  await pairings(s)[0].answer({ ok: true });
  await s.reads()[0].answer({ ...SETTLED, clock: '12' });
  assert.equal(s.left(), '/app/');
  assert.ok(s.arriving());
  assert.equal(localStorage.getItem('terminus.account'), 'first');
  assert.equal(localStorage.getItem('terminus.clock'), '12', 'the first card is in that timetable’s clock');
  assert.equal(s.of('/api/auth/logout').length, 0);
});

test('a timetable not set up yet opens its setup', async () => {
  const s = await atConfirm();
  pairButton(s).click();
  await settle(20);
  answersAs(s, { ...SET_UP, onboarding: 'full' });
  await pairings(s)[0].answer({ ok: true });
  await s.reads()[0].answer(MADE.profile);
  assert.equal(s.left(), '/account/?next=/app/');
});

test('pairing over a setup begun here says it will be replaced', async () => {
  const s = await openFree();
  await s.tapStart();
  await landed(s);
  await s.campus()[0].answer(CAMPUS);
  await s.pickHome();
  await atHistory(() => history.back());
  for (const put of s.puts()) await saved(put);
  await typeCode(s);
  await checks(s)[0].answer(PHONE);
  assert.match(s.$('.join').textContent, /Pairing replaces the timetable in this browser/);
});

test('a code from a device this browser already shares with goes no further', async () => {
  const s = await openFree();
  await typeCode(s);
  await checks(s)[0].answer({ ...PHONE, paired: true });
  assert.equal(joinHeading(s), 'Already paired');
  assert.equal(document.querySelector('.join button'), null);
  assert.equal(s.$('.join a').getAttribute('href'), '/app/');
  assert.equal(pairings(s).length, 0);
});

test('a wrong code stays on the page, with the box ready for another', async () => {
  const s = await openFree();
  await typeCode(s);
  await checks(s)[0].answer(WRONG, 400);
  assert.equal(joinError(s), 'That code is wrong or has expired.');
  assert.equal(document.activeElement, s.$('#pair-code'));
  await typeInto(s, 'ABC235');
  assert.equal(checks(s).length, 2);
});

test('letters typed as soon as the box opens are not selected, so the next one does not replace them', async () => {
  const s = await openFree();
  ghost(s).click();
  await settle();
  const box = s.$('#pair-code');
  let selected = 0;
  box.select = () => selected++;
  await typeInto(s, 'AB');
  await drawn();
  await pass(300);
  assert.equal(document.activeElement, box);
  assert.equal(selected, 0);
  await typeInto(s, CODE);
  await checks(s)[0].answer(WRONG, 400);
  await drawn();
  assert.equal(selected, 1, 'a wrong code is, to be typed over');
});

test('Cancel on the confirmation goes back to the code box, and Back to the start page', async () => {
  const s = await atConfirm();
  await s.click(ghost(s));
  assert.equal(joinHeading(s), 'Pair with a code');
  assert.equal(s.$('#pair-code').value, CODE);
  await s.click(ghost(s));
  assert.equal(s.$('.welcome h1').textContent, 'Welcome to terminus');
});

test('a start whose reply was lost, then a code: the timetable it did make is opened, not taken for a pairing', async () => {
  const s = await openFree();
  await s.tapStart();
  await s.accounts()[0].fails();
  await atHistory(() => history.back());
  answersAs(s, SET_UP);
  await typeCode(s);
  assert.equal(checks(s).length, 0);
  assert.deepEqual([s.reloads(), s.left()], [1, null]);
});

test('a timetable that is full says so, and the browser keeps what it had', async () => {
  const s = await atConfirm();
  pairButton(s).click();
  await settle(20);
  await pairings(s)[0].answer(FULL, 409);
  assert.match(joinError(s), /^That timetable is already on 5 devices/);
  assert.equal(joinHeading(s), 'Pair with Sam’s phone?', 'still there to try once one is removed');
  assert.equal(pairButton(s).disabled, false);
  assert.equal(s.left(), null);
});

test('a code that runs out before Pair is tapped goes back to the box', async () => {
  const s = await atConfirm();
  pairButton(s).click();
  await settle(20);
  await pairings(s)[0].answer(WRONG, 400);
  assert.equal(joinHeading(s), 'Pair with a code');
  assert.equal(joinError(s), 'That code is wrong or has expired.');
});

test('two taps on Pair, or a Cancel while it waits, make one pairing', async () => {
  const s = await atConfirm();
  const [pair, cancel] = [pairButton(s), ghost(s)];
  pair.click();
  pair.click();
  await settle(20);
  assert.deepEqual([pair.disabled, cancel.disabled], [true, true]);
  pair.click();
  cancel.click();
  await settle(20);
  await pass(30_000);
  assert.equal(pairings(s).length, 1);
  assert.equal(s.$('.join h1').textContent, 'Pair with Sam’s phone?');
});

test('a pairing whose reply is lost, though the browser did move, opens the new timetable', async () => {
  const s = await atConfirm();
  pairButton(s).click();
  await settle(20);
  answersAs(s, SET_UP);
  await pairings(s)[0].fails();
  await s.reads()[0].answer(SETTLED);
  assert.equal(s.left(), '/app/');
  assert.equal(pairings(s).length, 1, 'the spent code is not sent again');
});

test('a pairing that never reached the server says so, and Pair tries again', async () => {
  const s = await atConfirm();
  pairButton(s).click();
  await settle(20);
  await pairings(s)[0].fails();
  assert.equal(joinError(s), "Couldn't reach terminus. Check your connection.");
  assert.equal(s.left(), null);
  pairButton(s).click();
  await settle(20);
  assert.equal(pairings(s).length, 2);
});

test('a lost reply that nothing could check at the time is settled at the next tap, not paired again', async () => {
  const s = await atConfirm();
  pairButton(s).click();
  await settle(20);
  await pairings(s)[0].fails();
  assert.ok(joinError(s));
  answersAs(s, SET_UP);
  pairButton(s).click();
  await settle(20);
  await s.reads()[0].answer(SETTLED);
  assert.equal(s.left(), '/app/');
  assert.equal(pairings(s).length, 1);
});

test('a late reply still opens the new timetable, once', async () => {
  const s = await atConfirm();
  pairButton(s).click();
  await settle(20);
  await pass(15_000);
  assert.equal(pairButton(s).textContent, 'Pairing…');
  answersAs(s, SET_UP);
  await pairings(s)[0].answer({ ok: true });
  await s.reads()[0].answer(SETTLED);
  assert.deepEqual([s.left(), pairings(s).length], ['/app/', 1]);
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
const applyLands = (s, trips, { unresolved = [] } = {}) =>
  s
    .applies()
    .at(-1)
    .answer({ profile: { ...MADE.profile, trips, share: LINK, unresolved }, term: TERM, unresolved }, 200, { etag: '"1"' });
const importLands = async (s, trips, { left = [], ...more } = {}) => {
  await s.imports().at(-1).answer(adds(trips.length, left));
  await applyLands(s, trips, more);
};
const receipt = (s) => s.$('.ob-page .ob-saved')?.textContent.replace(/\s+/g, ' ').trim() ?? null;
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

test('an import waiting for the account says so, and a step that is left imports nothing', async () => {
  const s = await openAccount();
  await s.tapStart();
  await toTimetable(s);
  await typeLink(s);
  await s.click(s.$('.ob-next'));
  assert.equal(stepsInert(s), false);
  await drawn();
  await pass(3_000);
  assert.equal(waitLine(s), 'Still starting…');
  assert.equal(nextText(s), 'Importing…');
  assert.equal(s.imports().length, 0);
  await s.click(s.$('.ob-back'));
  assert.equal(s.heading(), 'Where do you live?');
  await landed(s);
  await savesLand(s);
  await pass(500);
  assert.equal(s.heading(), 'Where do you live?');
  assert.deepEqual([s.imports().length, s.applies().length], [0, 0]);
  await s.next();
  assert.deepEqual([s.$('#ob-share').value, nextText(s)], [LINK, 'Import'], 'the link is still there');
});

for (const [name, leave] of [
  ['Back', (s) => s.click(s.$('.ob-back'))],
  ['Skip setup', (s) => s.click(s.skipLink())],
  ['another link', (s) => typeLink(s, `${LINK}&GEA1000=TUT:1`)],
])
  test(`${name} while the link is being read: its answer asks nothing and saves nothing`, async () => {
    const s = await atTimetable();
    await typeLink(s);
    await s.click(s.$('.ob-next'));
    await leave(s);
    for (const answer of [adds(), replaces()]) await s.imports()[0].answer(answer);
    assert.deepEqual([s.applies().length, s.$('.import-review')], [0, null]);
  });

test('in setup a link that would remove classes asks first, and Back from the question saves nothing', async () => {
  const s = await atTimetable();
  await typeLink(s);
  await s.click(s.$('.ob-next'));
  await s.imports()[0].answer(replaces());
  assert.equal(s.$('.import-review h2').textContent, 'Replace imported classes?');
  await atHistory(() => history.back());
  assert.deepEqual([s.heading(), s.$('.import-review'), s.applies().length], ['Where do you live?', null, 0]);
  await s.next();
  await savesLand(s);
  await s.click(s.$('.ob-next'));
  await s.imports()[1].answer(replaces());
  await s.click(s.$('.import-review .accent'));
  assert.deepEqual(s.applies()[0].body, { share: LINK, review: REVIEW });
  await applyLands(s, [lesson(1, 600, 'CS2030 @ COM3')]);
  assert.deepEqual([s.$('.import-review'), nextText(s)], [null, 'Continue']);
  assert.equal(s.$('.ob-note').textContent, '1 module not found. XX9999 has no classes in Sem 2.');
});

test('an import stays on the step and lists the classes from Monday until Continue', async () => {
  const s = await atTimetable();
  assert.equal(nextText(s), "I'll do this later");
  await typeLink(s);
  await s.click(s.$('.ob-next'));
  await s.click(s.$('.ob-next'));
  assert.equal(s.imports().length, 1, 'a second tap imports nothing more');
  await importLands(s, [lesson(0, 540, 'PS1101 @ LT9'), lesson(3, 600, 'CS2040 @ COM1'), lesson(3, 480, 'CS2030 @ COM3', 'COM3-0120')]);
  assert.equal(s.heading(), 'Your timetable');
  assert.equal(receipt(s), 'Timetable saved');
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
  assert.deepEqual([nextText(s), fieldButton(s)], ['Import', null], 'another link is not in yet');
  await typeLink(s);
  await s.next();
  assert.equal(s.heading(), 'Get the app');
  assert.equal(receipt(s), 'Timetable saved');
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

test('an import already being saved when the step is left is shown there on coming back', async () => {
  const s = await atTimetable();
  await typeLink(s);
  await s.click(s.$('.ob-next'));
  await s.imports()[0].answer(adds());
  await s.click(s.$('.ob-back'));
  await s.next();
  assert.equal(nextText(s), 'Importing…');
  await savesLand(s);
  await applyLands(s, [lesson(1, 600, 'CS2030 @ COM3')]);
  assert.equal(s.heading(), 'Your timetable');
  assert.deepEqual([s.$('#ob-share').value, nextText(s)], [LINK, 'Continue']);
  assert.equal(document.querySelectorAll('.ob-week li').length, 1);
});

const TAKEN = { error: 'your timetable changed after you checked this import', preview: replaces({ review: 'd.e.f' }) };
const UNSAVED = {
  'a lost reply': [(x) => x.fails(), "Couldn't reach terminus. Check your connection."],
  'a refusal': [(x) => x.answer({ error: 'NUSMods did not answer' }, 502), 'NUSMods did not answer.'],
  'a 409': [(x) => x.answer(TAKEN, 409), 'Your timetable changed after you checked this import.'],
};
const savingInSetup = async () => {
  const s = await atTimetable();
  await typeLink(s);
  await s.click(s.$('.ob-next'));
  await s.imports()[0].answer(adds());
  return s;
};
const savesOf = (s) => s.puts().filter((x) => x.body.seen?.includes('onboarding'));
const stepSays = (s) => (s.$('.import-review [role="alert"]') ?? s.$('.ob-page > .form-error'))?.textContent;

test('Skip setup while an import is being saved waits for it, then leaves with the new timetable', async () => {
  const s = await savingInSetup();
  await s.click(s.skipLink());
  assert.deepEqual([s.heading(), s.skipLink().textContent, savesOf(s).length], ['Your timetable', 'Starting…', 0]);
  await applyLands(s, [lesson(1, 600, 'CS2030 @ COM3')]);
  await pass(1_000);
  assert.equal(savesOf(s).length, 1);
  assert.deepEqual(
    savesOf(s)[0].body.trips?.map((x) => x.label),
    ['CS2030 @ COM3'],
  );
});

for (const [name, [end, words]] of Object.entries(UNSAVED))
  test(`Skip setup, then ${name}: setup stays on the step and says why, and Skip setup again leaves`, async () => {
    const s = await savingInSetup();
    await s.click(s.skipLink());
    await end(s.applies()[0]);
    assert.deepEqual([s.heading(), stepSays(s), s.$('#ob-share').value], ['Your timetable', words, LINK]);
    assert.deepEqual([savesOf(s).length, s.$('.onboard').getAttribute('aria-busy'), s.skipLink().disabled], [0, null, false]);
    if (s.$('.import-review')) await s.click(s.$('.import-review .ghost'));
    await s.click(s.skipLink());
    await pass(1_000);
    assert.equal(savesOf(s).length, 1);
  });

test('a browser Back while Skip setup waits goes back once the import fails, which is said there and kept on its step', async () => {
  const s = await savingInSetup();
  await s.click(s.skipLink());
  await atHistory(() => history.back());
  assert.equal(s.heading(), 'Your timetable');
  await UNSAVED['a lost reply'][0](s.applies()[0]);
  await pass(500);
  const [, words] = UNSAVED['a lost reply'];
  assert.deepEqual([s.heading(), s.$('.toast')?.textContent.includes(words)], ['Where do you live?', true]);
  await s.next();
  assert.deepEqual([stepSays(s), s.$('#ob-share').value], [words, LINK]);
});

test('Skip setup from another step waits too, and a failure is said there', async () => {
  const s = await savingInSetup();
  await s.click(s.$('.ob-back'));
  await s.click(s.skipLink());
  assert.equal(savesOf(s).length, 0);
  const [end, words] = UNSAVED['a 409'];
  await end(s.applies()[0]);
  assert.deepEqual([s.heading(), s.$('.toast')?.textContent.includes(words)], ['Where do you live?', true]);
  assert.deepEqual([s.$('.import-review'), savesOf(s).length], [null, 0]);
  await s.click(s.skipLink());
  await pass(1_000);
  assert.equal(savesOf(s).length, 1);
});

test('Skip setup that fails puts the focus back on Skip setup, unless it opens a question', async () => {
  for (const [name, [end]] of Object.entries(UNSAVED)) {
    const s = await savingInSetup();
    s.skipLink().focus();
    const waiting = s.click(s.skipLink());
    document.activeElement.blur();
    await waiting;
    assert.deepEqual([document.activeElement, s.skipLink().disabled], [document.body, true]);
    await end(s.applies()[0]);
    const asks = name === 'a 409';
    assert.deepEqual([Boolean(s.$('.import-review')), document.activeElement === s.skipLink()], [asks, !asks], name);
  }
});

test('closing the question in setup puts the focus back on Import', async () => {
  const s = await atTimetable();
  await typeLink(s);
  await s.click(s.$('.ob-next'));
  await s.imports()[0].answer(replaces());
  await s.click(s.$('.import-review .ghost'));
  assert.deepEqual([nextText(s), document.activeElement === s.$('.ob-next')], ['Import', true]);
});

test('a class with no stop is only counted in setup, and the same link is not imported twice', async () => {
  const s = await atTimetable();
  await typeLink(s);
  await s.click(s.$('.ob-next'));
  await importLands(s, [lesson(1, 600, 'CS2030 @ COM3')], {
    unresolved: [{ module: 'CS2030', day: 3, arriveByMin: 540, venue: 'DUKENUS', offCampus: true }],
  });
  const counted = /^Timetable saved ?1 class needs a stop ?You can choose stops later in Settings → Timetable\.$/;
  assert.equal(s.heading(), 'Your timetable');
  assert.match(receipt(s), counted);
  assert.equal(document.querySelectorAll('.ob-page select, .unplaced').length, 0);
  s.$('#ob-share').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await settle(20);
  assert.equal(s.imports().length, 1);
});

test('an import that is refused is said on the step, which can still be left', async () => {
  const s = await atTimetable();
  await typeLink(s, 'hello');
  await s.click(s.$('.ob-next'));
  await s.imports()[0].answer({ error: 'not a valid NUSMods share link' }, 400);
  assert.equal(s.$('.ob-page .form-error').textContent, 'Not a valid NUSMods share link.');
  assert.deepEqual([nextText(s), fieldButton(s).textContent], ["I'll do this later", 'Import']);
  await s.click(fieldButton(s));
  assert.equal(s.imports().length, 2, 'the same link can be tried again');
  await s.imports()[1].answer({ error: 'not a valid NUSMods share link' }, 400);
  await s.next();
  assert.equal(s.heading(), 'Get the app');
  assert.equal(receipt(s), null);
});

test('an import with nothing placed is saved too, and says what was left out', async () => {
  const s = await atTimetable();
  await typeLink(s);
  await s.click(s.$('.ob-next'));
  await importLands(s, [], {
    unresolved: [
      { module: 'CS2030', day: 3, arriveByMin: 540, venue: 'HYBRID_A' },
      { module: 'CS2040', day: 4, arriveByMin: 540, venue: 'HYBRID_B' },
    ],
    left: [
      group('missing', 1, '1 module not found', 'MA1521 has no classes in Sem 1'),
      group('dropped', 1, '1 class cannot be saved', 'CS2030', [{ name: 'CS2030', when: 'Mon 10:00', where: 'LT19' }]),
      group('needsStop', 2, '2 classes need a stop', 'CS2030 and CS2040'),
      group('outsideNetwork', 2, '2 classes outside the shuttle network', 'Not added to your timetable'),
    ],
  });
  assert.equal(s.heading(), 'Your timetable');
  assert.equal(nextText(s), 'Continue');
  assert.equal(s.$('.ob-left').textContent, '2 classes need a stop');
  assert.deepEqual(
    [...document.querySelectorAll('.ob-page .ob-note')].map((el) => el.textContent),
    [
      '1 module not found. MA1521 has no classes in Sem 1.',
      '1 class cannot be saved. CS2030.',
      '2 classes outside the shuttle network. Not added to your timetable.',
    ],
  );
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

test("a step's save that fails is said; for the network it goes again with the last one, and a refused one does not", async () => {
  const s = await openAccount();
  await s.tapStart();
  await landed(s);
  await walkSeven();
  await s.next();
  await s.puts()[0].fails();
  await s.reads()[0].fails();
  assert.equal(s.puts().length, 1);
  assert.match(s.$('.toast.show').textContent, /Not saved. Check your connection./);
  await s.click(s.skipLink());
  assert.deepEqual([s.puts()[1].body.homeWalkMin, s.puts()[1].body.seen], [7, ['onboarding']]);

  const refused = await openAccount();
  await refused.tapStart();
  await landed(refused);
  await walkSeven();
  await refused.next();
  await refused.puts()[0].answer({ error: 'bad walk' }, 400);
  assert.match(refused.$('.toast.show').textContent, /Not saved. Bad walk./);
  await refused.click(refused.skipLink());
  assert.equal(refused.puts()[1].body.homeWalkMin, MADE.profile.homeWalkMin);
});

test('setup that has not loaded at the tap leaves the form, and says why', async () => {
  parts.fail = true;
  const s = await openAccount();
  await s.tapStart();
  assert.equal(s.$('.welcome .form-error').textContent, "Couldn't reach terminus. Check your connection.");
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
    'set up already',
    async () => {
      const s = await openAccount({ search: '', me: SET_UP });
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
  const s = await openAccount({ search: '', me: SET_UP, ...options });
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
  assert.equal(second.$('.welcome'), null, 'and no other account can be made on top of it');
  assert.match(second.$('#root').textContent, /^This browser is no longer paired\. Start again$/);
});

test('word that the session ended, while the page still loads the account, is not covered by what loads', async () => {
  const s = await openAccount({ search: '', me: SET_UP, tab: { [ENDED]: '1' } });
  await s.endedElsewhere();
  await s.of('/api/me/profile')[0].answer(A_HOME, 200, { etag: '"4"' });
  await s.campus()[0].answer(CAMPUS);
  await drawn();
  assert.equal(s.$('#app'), null);
  assert.match(s.$('#root').textContent, /This browser is no longer paired/);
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
  assert.match(s.$('#root').textContent, /This browser is no longer paired/);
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

test('a page opened on a step an earlier setup left goes back over the steps before the start page shows', async () => {
  const s = await openAccount({ steps: 2 });
  await atHistory(() => {});
  assert.ok(s.$('.welcome'));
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
  await s.next();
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
  await s.next();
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
  assert.ok(s.$('.welcome .btn.ghost'));
  assert.equal(s.heading(), null);
  await s.tapStart();
  assert.equal(s.accounts().length, 1);
  await atHistory(() => history.back());
  await landed(s);
  assert.ok(s.$('.welcome .btn.ghost'), 'the late reply does not take us back into setup');
  await atHistory(() => history.forward());
  assert.equal(s.heading(), null);
  await s.tapStart();
  assert.equal(s.heading(), 'Where do you live?');
  assert.equal(s.accounts().length, 1);
  assert.equal(s.puts().length, 0);
});

test('returning to the start page keeps choices and an unsubmitted timetable link through a wrong code', async () => {
  const s = await openAccount();
  await s.tapStart();
  await landed(s);
  await s.campus()[0].answer(CAMPUS);
  await s.pickHome();
  await s.next();
  for (let i = 0; i < s.puts().length; i++) await saved(s.puts()[i], i + 1);
  await typeLink(s);
  for (let i = 0; i < 2; i++) await atHistory(() => history.back());
  assert.equal(s.$('.welcome .btn.accent').textContent, 'Resume setup');
  await typeCode(s);
  await checks(s)[0].answer(WRONG, 400);
  await s.click(ghost(s));
  await s.tapStart();
  assert.equal(chosenHome(), 1);
  await s.next();
  assert.equal(s.$('#ob-share').value, LINK);
  assert.equal(s.accounts().length, 1, 'no new timetable after entering a code');
});

test('a limit on new timetables still lets someone pair after Back', async () => {
  const s = await openAccount();
  await s.tapStart();
  await s.accounts()[0].answer({ error: 'too many attempts' }, 429, { 'retry-after': '60' });
  await atHistory(() => history.back());
  await typeCode(s);
  await checks(s)[0].answer(PHONE);
  assert.equal(joinHeading(s), 'Pair with Sam’s phone?');
  assert.equal(s.accounts().length, 1);
});

test('a backed-out setup waits for creation and saves before it checks a code', async () => {
  const s = await openAccount();
  await s.tapStart();
  await walkSeven();
  await s.next();
  await atHistory(() => history.back());
  await atHistory(() => history.back());
  await typeCode(s);
  assert.equal(checks(s).length, 0);
  await landed(s);
  assert.equal(checks(s).length, 0);
  await saved(s.puts()[0]);
  assert.equal(checks(s).length, 1);
});

test('a code typed after a backed-out setup waits for an import already being saved', async () => {
  const s = await atTimetable();
  await typeLink(s);
  await s.click(s.$('.ob-next'));
  await s.imports()[0].answer(adds());
  for (let i = 0; i < 2; i++) await atHistory(() => history.back());
  await typeCode(s);
  for (const put of s.puts().filter((x) => !x.done)) await saved(put);
  assert.equal(checks(s).length, 0);
  await s.applies()[0].answer({ error: 'that link has no classes' }, 400);
  await settle(20);
  assert.equal(checks(s).length, 1, 'a failed import does not stop the pairing');
  assert.equal(joinError(s), '');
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
    await saved(s.puts()[0]);
    const put = s.puts()[1];
    assert.equal(put.body.home?.residence, 'PGP');
    assert.deepEqual(put.body.seen, ['onboarding']);
    assert.equal(s.left(), null);
    await saved(put, 2);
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
    for (const account of [SET_UP, MADE.me]) {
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

test('a home chosen and left without Continue is saved once', async () => {
  const s = await openAccount();
  await s.tapStart();
  await landed(s);
  await s.campus()[0].answer(CAMPUS);
  await s.pickHome();
  assert.equal(s.puts().length, 1);
  await atHistory(() => history.back());
  assert.ok(s.$('.welcome .btn.ghost'));
  assert.equal(s.puts().length, 1);
  assert.ok(s.puts()[0].body.home.stops.length > 0);
  await saved(s.puts()[0]);
  await s.tapStart();
  assert.equal(chosenHome(), 1);
  await atHistory(() => history.back());
  assert.equal(s.puts().length, 1, 'a saved choice is not sent again');
});

const notSaved = async (s, put) => {
  await put.answer({ error: 'broken' }, 500);
  await s.reads().at(-1).answer(MADE.profile, 200, { etag: '"0"' });
};
for (const way of ['Continue', 'Back'])
  test(`${way} on a later step, before the home's save fails, sends it once more`, async () => {
    const s = await openAccount();
    await s.tapStart();
    await landed(s);
    await s.campus()[0].answer(CAMPUS);
    await s.pickHome();
    await s.next();
    await notSaved(s, s.puts()[0]);
    assert.equal(s.puts().length, 2, 'Continue on the first step counts too');
    await s.click(s.$(way === 'Back' ? '.ob-back' : '.ob-next'));
    await notSaved(s, s.puts()[1]);
    assert.equal(s.puts().length, 3);
    assert.equal(s.puts()[2].body.home.residence, 'PGP');
    assert.equal(s.$('.toast.show'), null);
    await notSaved(s, s.puts()[2]);
    assert.equal(s.puts().length, 3, 'nothing pressed since');
    assert.match(s.$('.toast.show').textContent, /Not saved. Broken./);
    await s.click(s.$('.ob-next'));
    assert.equal(s.puts().length, 4, 'the next press sends it');
    await saved(s.puts()[3]);
    assert.equal(s.$('.toast.show'), null);
  });

const LATER = {
  'no reply': async (s, put) => {
    await put.fails();
    await s.reads().at(-1).fails();
  },
  'a broken server': notSaved,
};
const LATER_SAYS = { 'no reply': 'Check your connection', 'a broken server': 'Broken' };
for (const [why, fails] of Object.entries(LATER))
  for (const pressed of ['before', 'after'])
    test(`a home that fails twice for ${why}, Continue pressed ${pressed} the first failure, is said and waits for the next press`, async () => {
      const s = await openAccount();
      const says = () => s.$('.toast.show p')?.textContent ?? null;
      const words = `Not saved. ${LATER_SAYS[why]}.`;
      await s.tapStart();
      await landed(s);
      await s.campus()[0].answer(CAMPUS);
      await s.pickHome();
      if (pressed === 'before') await s.next();
      await fails(s, s.puts()[0]);
      if (pressed === 'before') assert.equal(says(), null, 'it is being sent again');
      else {
        assert.equal(says(), words);
        await pass(5_000);
        assert.deepEqual([s.puts().length, says()], [1, words]);
        await s.click(s.$('.toast-close'));
        await s.next();
      }
      assert.equal(s.puts().length, 2);
      await fails(s, s.puts()[1]);
      await pass(5_000);
      assert.deepEqual([s.puts().length, s.heading(), says()], [2, 'Your timetable', words]);
      await s.click(s.$('.ob-back'));
      assert.equal(s.puts().length, 3);
      assert.equal(s.puts()[2].body.home.residence, 'PGP');
      await saved(s.puts()[2]);
      assert.equal(says(), null, 'it is saved now');
      assert.equal(chosenHome(), 1);
    });

test('a home turned away as too many requests is said at once, and goes with the first press after the wait', async () => {
  for (const pressed of ['before', 'after']) {
    const s = await openAccount();
    await s.tapStart();
    await landed(s);
    await s.campus()[0].answer(CAMPUS);
    await s.pickHome();
    if (pressed === 'before') await s.next();
    await s.puts()[0].answer({ error: 'slow down' }, 429);
    if (pressed === 'after') await s.next();
    assert.deepEqual([s.puts().length, s.$('.toast.show p').textContent], [1, 'Not saved. terminus is busy. Try again in a minute.']);
    await pass(61_000);
    assert.equal(s.puts().length, 1, 'nothing pressed since');
    await s.click(s.$('.ob-back'));
    assert.equal(s.puts()[1].body.home.residence, 'PGP');
    await saved(s.puts()[1]);
    assert.equal(s.$('.toast.show'), null);
  }
});

test('a home the server refuses is said once and is not sent again', async () => {
  for (const pressed of ['before', 'after']) {
    const s = await openAccount();
    await s.tapStart();
    await landed(s);
    await s.campus()[0].answer(CAMPUS);
    await s.pickHome();
    if (pressed === 'before') await s.next();
    await s.puts()[0].answer({ error: 'bad home' }, 400);
    await s.click(s.$('.ob-next'));
    assert.equal(s.puts().length, 1, 'nothing waits');
    assert.match(s.$('.toast.show').textContent, /Not saved. Bad home./);
  }
});

test('a home that waits goes with the last save, which is said on Now when it fails too', async () => {
  for (const works of [true, false]) {
    const s = await openAccount();
    await s.tapStart();
    await landed(s);
    await s.campus()[0].answer(CAMPUS);
    await s.pickHome();
    await notSaved(s, s.puts()[0]);
    await s.click(s.skipLink());
    const last = s.puts()[1];
    assert.deepEqual([last.body.home.residence, last.body.seen], ['PGP', ['onboarding']]);
    if (works) await saved(last);
    else await notSaved(s, last);
    await pass(1_000);
    assert.deepEqual([s.puts().length, s.left(), s.say()], [2, '/app/', works ? null : 'Not saved. Broken.']);
  }
});

const homeStep = async () => {
  const s = await openAccount();
  await s.tapStart();
  await landed(s);
  await s.campus()[0].answer(CAMPUS);
  return s;
};
const pickStop = async (s, name) => {
  if (!s.$('.home-stop-field')) await s.click([...document.querySelectorAll('.ob-tile')].at(-1));
  await s.click(s.$('.home-stop-field'));
  await s.click(
    [...document.querySelectorAll('.home-stops [role="option"]')].find((el) => el.querySelector('strong').textContent === name),
  );
};
const typeWalk = async (value) => {
  walkBox().value = value;
  walkBox().dispatchEvent(new Event('input', { bubbles: true }));
  await drawn();
};
const PICKS = {
  'a stop': (s) => pickStop(s, 'Museum'),
  'a residence': (s) => s.pickHome(),
};
const ELSEWHERE = { stops: ['COM3'], residence: null };
const otherDeviceSaid = async (s, put, doc) => {
  await put.answer({ error: 'changed elsewhere' }, 412);
  await s
    .reads()
    .at(-1)
    .answer({ ...put.body, ...doc }, 200, { etag: '"9"' });
  return s.puts().at(-1);
};
const homeAndWalk = (put) => [put.ifMatch, put.body.home?.stops ?? null, put.body.homeWalkMin];

for (const [what, pick] of Object.entries(PICKS)) {
  test(`once ${what} is saved, Continue, Back and picking it again send nothing, so another device's newer home stays`, async () => {
    const s = await homeStep();
    await pick(s);
    await saved(s.puts()[0]);
    await pick(s);
    for (let i = 0; i < 2; i++) {
      await s.next();
      assert.equal(s.heading(), 'Your timetable');
      await s.click(s.$('.ob-back'));
    }
    assert.equal(s.puts().length, 1);
    await s.click(s.skipLink());
    const last = await otherDeviceSaid(s, s.puts()[1], { home: ELSEWHERE, homeWalkMin: 11 });
    assert.deepEqual([homeAndWalk(last), last.body.seen], [['"9"', ['COM3'], 11], ['onboarding']]);
  });

  test(`a new walk, after ${what} is saved, does not carry the home`, async () => {
    for (const leave of [(s) => s.next(), (s) => s.click(s.$('.ob-back')), (s) => s.click(s.skipLink())]) {
      const s = await homeStep();
      await pick(s);
      await saved(s.puts()[0]);
      await typeWalk('9');
      await leave(s);
      const put = await otherDeviceSaid(s, s.puts()[1], { home: ELSEWHERE, homeWalkMin: 11 });
      assert.deepEqual(homeAndWalk(put), ['"9"', ['COM3'], 9]);
    }
  });

  test(`${what} that failed to save is the rider's newer choice, and wins over another device's`, async () => {
    const s = await homeStep();
    await pick(s);
    const chosen = s.puts()[0].body.home.stops;
    await notSaved(s, s.puts()[0]);
    await s.next();
    assert.equal(s.puts().length, 2);
    const put = await otherDeviceSaid(s, s.puts()[1], { home: ELSEWHERE, homeWalkMin: 11 });
    assert.deepEqual(homeAndWalk(put).slice(0, 2), ['"9"', chosen]);
    await saved(put, 10);
    await s.click(s.$('.ob-next'));
    assert.equal(s.puts().length, 3);
  });
}

test('a new stop does not carry the walk, and takes one typed before it', async () => {
  for (const typed of [null, '9']) {
    const s = await homeStep();
    await pickStop(s, 'Museum');
    await saved(s.puts()[0]);
    if (typed) await typeWalk(typed);
    await pickStop(s, 'COM 3');
    const put = await otherDeviceSaid(s, s.puts()[1], { home: { stops: ['UTOWN'], residence: null }, homeWalkMin: 11 });
    assert.deepEqual(homeAndWalk(put), ['"9"', ['COM3'], typed ? 9 : 11]);
    await saved(put, 10);
    await s.next();
    assert.equal(s.puts().length, 3);
  }
});

for (const [what, pick] of Object.entries(PICKS)) {
  test(`${what} picked again after a new walk does not carry the home, unless the home is not saved yet`, async () => {
    for (const isSaved of [true, false]) {
      const s = await homeStep();
      await pick(s);
      const { home, homeWalkMin } = s.puts()[0].body;
      if (isSaved) await saved(s.puts()[0]);
      else await notSaved(s, s.puts()[0]);
      await typeWalk('9');
      if (isSaved && what === 'a residence') {
        await s.next();
        await saved(s.puts()[1], 2);
        await s.click(s.$('.ob-back'));
      }
      await pick(s);
      const put = await otherDeviceSaid(s, s.puts().at(-1), { home: ELSEWHERE, homeWalkMin: 11 });
      assert.deepEqual(homeAndWalk(put), ['"9"', isSaved ? ['COM3'] : home.stops, what === 'a stop' ? 9 : homeWalkMin]);
    }
  });

  test(`${what} that waits is sent once by picking it again, and not again once saved`, async () => {
    const s = await homeStep();
    await pick(s);
    await notSaved(s, s.puts()[0]);
    assert.equal(s.puts().length, 1, 'it waits');
    await pick(s);
    assert.equal(s.puts().length, 2);
    assert.deepEqual(s.puts()[1].body.home, s.puts()[0].body.home);
    await saved(s.puts()[1]);
    await pick(s);
    assert.equal(s.puts().length, 2);
  });
}

test('the nearest stop, found after the step is left, saves nothing', async () => {
  for (const isLeft of [false, true]) {
    const s = await homeStep();
    let found;
    Object.defineProperty(navigator, 'geolocation', { value: { getCurrentPosition: (ok) => (found = ok) }, configurable: true });
    await s.click([...document.querySelectorAll('.ob-tile')].at(-1));
    await s.click([...document.querySelectorAll('.ob-nearest button')][0]);
    if (isLeft) await s.next();
    const { lat, lon } = CAMPUS.stops.find((x) => x.code === 'MUSEUM');
    found({ coords: { latitude: lat, longitude: lon, accuracy: 10 } });
    await settle(20);
    assert.equal(s.puts().length, isLeft ? 0 : 1);
  }
});

const giveWidth = (t, width) => {
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => width });
  t.after(() => delete HTMLElement.prototype.clientWidth);
};
const removeStop = async (s) => {
  await s.click(s.$('.home-stop-field'));
  await s.click([...document.querySelectorAll('.home-stops button')].find((el) => el.textContent === 'Remove home stop'));
};
const homeShown = (s) => ({
  tile: [...document.querySelectorAll('.ob-tile[aria-checked="true"] strong')].map((el) => el.textContent),
  field: s.$('.home-stop-field')?.dataset.stop ?? null,
  signs: [...document.querySelectorAll('.ob-signs .plate-name')].map((el) => el.textContent),
});

for (const width of [390, 320])
  test(`${width} px wide, with the home stop removed the step still shows each choice and saves the walk`, async (t) => {
    const s = await homeStep();
    giveWidth(t, width);
    await pickStop(s, 'Museum');
    assert.deepEqual(homeShown(s), { tile: ['Off campus'], field: 'MUSEUM', signs: ['Museum'] });
    await saved(s.puts()[0]);
    await removeStop(s);
    assert.deepEqual(homeShown(s), { tile: ['Off campus'], field: '', signs: [] });
    await saved(s.puts()[1], 2);
    await typeWalk('9');
    await s.next();
    assert.equal(s.heading(), 'Your timetable');
    assert.deepEqual([s.puts().length, s.puts()[2]?.body.home, s.puts()[2]?.body.homeWalkMin], [3, null, 9]);
    await saved(s.puts()[2], 3);
    await s.click(s.$('.ob-back'));
    await pickStop(s, 'Museum');
    await saved(s.puts()[3], 4);
    await removeStop(s);
    await saved(s.puts()[4], 5);
    await pickStop(s, 'COM 3');
    assert.deepEqual(homeShown(s), { tile: ['Off campus'], field: 'COM3', signs: ['COM 3'] });
    await s.pickHome();
    assert.equal(homeShown(s).tile.length, 1);
    assert.notDeepEqual(homeShown(s).tile, ['Off campus']);
  });

const homeAtTimetable = async () => {
  const s = await openAccount();
  await s.tapStart();
  await landed(s);
  await s.campus()[0].answer(CAMPUS);
  await s.pickHome();
  await s.next();
  await notSaved(s, s.puts()[0]);
  await typeLink(s);
  return s;
};

test("Import, before the home's save fails, sends it once more and then reads the link", async () => {
  const s = await homeAtTimetable();
  await s.click(s.$('.ob-next'));
  await notSaved(s, s.puts()[1]);
  assert.deepEqual([s.puts().length, s.imports().length], [3, 0]);
  assert.equal(s.puts()[2].body.home.residence, 'PGP');
  await notSaved(s, s.puts()[2]);
  assert.deepEqual([s.puts().length, s.imports().length], [3, 1]);
});

for (const asks of [false, true])
  for (const lands of [true, false])
    test(`leaving setup with a home that waits and an import ${asks ? 'that asked' : 'that only adds'} saves the home after it ${lands ? 'lands' : 'fails'}`, async () => {
      const s = await homeAtTimetable();
      await notSaved(s, s.puts()[1]);
      await s.click(s.$('.ob-next'));
      await notSaved(s, s.puts()[2]);
      await s.imports()[0].answer(asks ? replaces() : adds());
      if (asks) await s.click(s.$('.import-review .accent'));
      await notSaved(s, s.puts()[3]);
      await s.click(s.skipLink());
      assert.deepEqual([s.puts().length, s.applies().length], [4, 1]);
      if (lands) await applyLands(s, [lesson(1, 600, 'CS2030')]);
      else await s.applies()[0].answer({ error: 'NUSMods did not answer' }, 502);
      const put = s.puts()[4];
      assert.equal(put.body.home.residence, 'PGP');
      await put.answer(put.body, 200, { etag: '"2"' });
      await pass(1_000);
      if (!lands) return assert.deepEqual([s.puts().length, s.heading(), stepSays(s)], [5, 'Your timetable', 'NUSMods did not answer.']);
      assert.equal(put.ifMatch, '"1"');
      assert.deepEqual(
        put.body.trips.map((x) => x.label),
        ['CS2030'],
      );
      const last = s.puts()[5];
      assert.deepEqual([last.body.home.residence, last.body.seen], ['PGP', ['onboarding']]);
      await last.answer(last.body, 200, { etag: '"3"' });
      await pass(1_000);
      assert.deepEqual([s.left(), s.say()], ['/app/', null]);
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
  assert.equal(s.$('.welcome .btn.accent').textContent, 'Start');

  const again = await openAccount({ me: { ...MADE.me, onboarding: null }, tab: setupTab() });
  await again.reads()[0].answer(s.puts()[0].body, 200, { etag: '"1"' });
  await again.campus()[0].answer(CAMPUS);
  await drawn();
  assert.equal(again.$('.welcome .btn.accent').textContent, 'Start');
  await again.tapStart();
  assert.equal(walkBox().value, '7');
  assert.equal(again.accounts().length, 0);
});

test('setup met on opening the page can go Back to the start page, and survives a reload after saving home', async () => {
  const me = { ...SET_UP, sessionTag: 'here' };
  const s = await openAccount({ me: { ...me, onboarding: 'full' } });
  await s.reads()[0].answer(MADE.profile, 200, { etag: '"0"' });
  await s.campus()[0].answer(CAMPUS);
  await drawn();
  assert.equal(s.heading(), 'Where do you live?');
  assert.ok(s.$('.ob-back'));
  await s.pickHome();
  await s.next();
  await saved(s.puts()[0]);
  const again = await openAccount({ me, tab: setupTab() });
  await again.reads()[0].answer(s.puts()[0].body, 200, { etag: '"1"' });
  await again.campus()[0].answer(CAMPUS);
  await drawn();
  assert.equal(again.heading(), 'Where do you live?');
  assert.ok(again.$('.ob-back'));
});

const otherTabShows = async (account) => {
  window.dispatchEvent(Object.assign(new Event('storage'), { key: 'terminus.account', newValue: account }));
  await settle(20);
};
test('the account page reloads when another tab shows the browser on another account, and only then', async () => {
  const me = { ...SET_UP };
  const s = await openAccount({ search: '', me });
  await s.reads()[0].answer(SETTLED, 200, { etag: '"1"' });
  await s.campus()[0].answer(CAMPUS);
  await drawn();
  assert.equal(localStorage.getItem('terminus.account'), 'first');
  document.dispatchEvent(new Event('visibilitychange'));
  window.dispatchEvent(new Event('focus'));
  await otherTabShows('first');
  window.dispatchEvent(Object.assign(new Event('storage'), { key: 'added-places', newValue: 'second' }));
  await settle(20);
  assert.deepEqual(
    [s.of('/api/me').length, s.reloads()],
    [2, 0],
    'coming back to this tab asks once, and the same account in another tab asks nothing',
  );
  await otherTabShows('second');
  assert.equal(s.reloads(), 1);
  await otherTabShows('third');
  assert.equal(s.reloads(), 1, 'not over and over while it still shows the same account');
});

for (const [name, live, reloads, words] of [
  ['the same account', 'first', 0, 'first'],
  ['another account', 'second', 1, 'live'],
])
  test(`the account page opened on a kept answer says nothing to the other tabs, and once live finds ${name}`, async () => {
    const me = { ...SET_UP };
    const meHeaders = { 'x-terminus-cached': '1' };
    const s = await openAccount({ search: '', me, meHeaders, said: 'live' });
    assert.equal(s.reads()[0].account, 'first');
    await s.reads()[0].answer(SETTLED, 200, { etag: '"1"' });
    await s.campus()[0].answer(CAMPUS);
    await drawn();
    assert.ok(s.$('#app'), 'the page is shown');
    assert.equal(localStorage.getItem('terminus.account'), 'live');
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
  const kept = SET_UP;
  const waiting = [];
  let isOpen = false;
  const me = async () => {
    if (isOpen) return new Promise((ok, fail) => waiting.push({ ok, fail }));
    isOpen = true;
    return Response.json(kept, { headers: { 'x-terminus-cached': '1' } });
  };
  const s = await openAccount({ search: '', me, said: 'live' });
  await s.reads()[0].answer(SETTLED, 200, { etag: '"1"' });
  await s.campus()[0].answer(CAMPUS);
  await drawn();
  const ask = async () => {
    window.dispatchEvent(new Event('online'));
    await settle(20);
    return waiting.at(-1);
  };
  const answer = async (one, devices) => {
    one.ok(Response.json({ ...kept, devices }));
    await settle(20);
    return s.$('[data-page="devices"] .row-sum').textContent;
  };
  const good = await ask();
  const lost = await ask();
  lost.fail(new TypeError('offline'));
  await settle(20);
  assert.equal(await answer(good, 2), '2 devices', 'the later one failed');
  const [older, newer] = [await ask(), await ask()];
  assert.equal(await answer(older, 3), '3 devices');
  assert.equal(await answer(newer, 2), '2 devices', 'both in turn');
  const [late, first] = [await ask(), await ask()];
  await answer(first, 4);
  assert.equal(await answer(late, 3), '4 devices', 'the older one came last');
});

test('the start page names nobody, and reloads when another tab gets a timetable', async () => {
  const s = await openAccount({ search: '' });
  assert.equal(localStorage.getItem('terminus.account') ?? '', '');
  await typeCode(s);
  assert.deepEqual(
    checks(s).map((x) => x.account),
    [undefined],
  );
  await otherTabShows('');
  assert.equal(s.reloads(), 0);
  await otherTabShows('first');
  assert.equal(s.reloads(), 1);
});

test('a session ended elsewhere shows on the account page at its next request, not as a save that failed', async () => {
  const me = { ...SET_UP };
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
  assert.equal(localStorage.getItem('terminus.account'), 'first', 'so the page that loads can say what happened');
});

test('a setting is not carried over to the account the browser has moved to', async () => {
  const me = { ...SET_UP };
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

test('Start in a signed-out tab waits for another tab to verify its pairing cookie', async () => {
  let paired = false;
  const s = await openAccount({ me: async () => (paired ? Response.json(SET_UP) : Response.json({}, { status: 401 })) });
  const other = await web('account/join.js');
  const pairing = other.pairWith('ABC234', null);
  await drawn();
  const [request] = s.of('/api/pair/web');
  assert.ok(request);
  await s.tapStart();
  assert.equal(s.accounts().length, 0);
  paired = true;
  await request.answer({ ok: true });
  assert.equal((await pairing).accountTag, SET_UP.accountTag);
  await settle(20);
  assert.equal(s.accounts().length, 1);
  await s.accounts()[0].answer({ otherAccount: true }, 412);
  assert.equal(s.reloads(), 1);
});

for (const locks of [
  undefined,
  {
    request: async () => {
      throw new DOMException('blocked', 'SecurityError');
    },
  },
]) {
  test(`Start refuses to create a setup with ${locks ? 'blocked' : 'missing'} Web Locks`, async () => {
    const s = await openAccount();
    Object.defineProperty(navigator, 'locks', { value: locks });
    await s.tapStart();
    assert.equal(s.accounts().length, 0);
    assert.match(s.$('.welcome .form-error').textContent, /Try another browser/);
  });

  test(`an existing session warns about expiry with ${locks ? 'blocked' : 'missing'} Web Locks`, async () => {
    const s = await openAccount({ me: SET_UP, search: '' });
    Object.defineProperty(navigator, 'locks', { value: locks });
    const dom = await s.load('account/dom.js');
    assert.equal((await dom.api('/api/me')).accountTag, SET_UP.accountTag);
    const { toastText } = await s.load('account/profile.js');
    assert.match(toastText.get()?.text ?? '', /Pair another device/);
  });
}
