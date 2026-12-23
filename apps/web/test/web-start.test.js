import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import NEW_PROFILE from '../../../fixtures/setup/profile.json' with { type: 'json' };
import { buildCampusMap, buildDestinations } from '../../api/src/map/campus.ts';
import { GRAPH } from '../../api/src/answer/graph.ts';
import { residenceList } from '../../api/src/answer/residences.ts';
import { CARD, drawn, visit } from './_app.mjs';
import { pass } from './_clock.mjs';
import { settle } from './_dom.mjs';
import { useLang } from './_web.mjs';

const map = buildCampusMap(GRAPH);
const CAMPUS = { stops: map.stops, routes: map.routes, destinations: buildDestinations(GRAPH), residences: residenceList() };
const MADE = {
  ok: true,
  me: { email: null, anonymous: true, onboarding: 'full' },
  profile: { version: 1, ...NEW_PROFILE },
  profileVersion: '"0"',
};
const KEY = { turnstileSiteKey: 'key' };

const PARTS = ['settings', 'onboarding', 'settings-pages', 'search-box', 'search'];
const parts = { fail: false, held: null };
registerHooks({
  resolve(spec, ctx, next) {
    if (parts.fail && spec.endsWith('settings-pages.js')) throw new TypeError('Failed to fetch dynamically imported module');
    return next(spec, ctx);
  },
});
const unhandled = [];
process.on('unhandledRejection', (err) => unhandled.push(err));

function fakeCheck() {
  const check = { drawn: 0, resets: 0, options: null, isFrameBlocked: false };
  const frameSpeaks = () => window.dispatchEvent(Object.assign(new Event('message'), { origin: 'https://challenges.cloudflare.com' }));
  globalThis.turnstile = window.turnstile = {
    render: (box, options) => {
      check.drawn++;
      check.box = box;
      check.options = options;
      if (!check.isFrameBlocked) queueMicrotask(frameSpeaks);
      return 'widget';
    },
    reset: () => {
      check.resets++;
      if (!check.isFrameBlocked) queueMicrotask(frameSpeaks);
    },
  };
  check.says = async (name, ...args) => {
    const answer = check.options[name](...args);
    await settle(20);
    return answer;
  };
  check.passes = (token) => check.says('callback', token);
  return check;
}

async function openAccount({
  config = {},
  search = '?next=/app/',
  me = null,
  tab = {},
  lang = 'en',
  dark = false,
  prepare = () => {},
} = {}) {
  sessionStorage?.clear?.();
  const { load } = visit(`https://terminus.run/account/${search}`, '<main id="root"></main><nav id="who"></nav>');
  sessionStorage.clear();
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
  delete window.turnstile;
  delete globalThis.turnstile;
  const check = config.turnstileSiteKey ? fakeCheck() : null;
  useLang(lang);
  globalThis.matchMedia = window.matchMedia = (q) => ({ matches: dark && /dark/.test(q), addEventListener() {}, removeEventListener() {} });
  prepare();
  const asked = [];
  globalThis.fetch = (path, init = {}) => {
    const url = new URL(path, 'https://terminus.run');
    if (url.pathname === '/api/me')
      return (
        asked.push({ path: '/api/me' }), Promise.resolve(me ? Response.json(me) : Response.json({ error: 'Sign in' }, { status: 401 }))
      );
    return new Promise((ok, fail) => {
      const body = init.body ? JSON.parse(init.body) : undefined;
      const one = { path: url.pathname, method: init.method ?? 'GET', body, ifMatch: init.headers?.['if-match'] };
      one.answer = async (data, status = 200, headers = {}) => {
        ok(Response.json(data, { status, headers }));
        await settle(20);
      };
      one.fails = async () => {
        fail(new TypeError('offline'));
        await settle(20);
      };
      asked.push(one);
      if (url.pathname === '/api/auth/config') one.answer(config);
    });
  };
  if (!parts.fail) await Promise.all(PARTS.map((name) => load(`account/${name}.js`)));
  await load('account/app.js');
  await settle(30);
  const of = (path) => asked.filter((x) => x.path === path);
  const $ = (s) => document.querySelector(s);
  const click = async (el) => {
    el.click();
    await settle(20);
    await pass(160);
  };
  let left = null;
  let reloads = 0;
  Object.defineProperty(location, 'reload', { value: () => reloads++, configurable: true });
  const replace = location.replace.bind(location);
  Object.defineProperty(location, 'replace', { value: (to) => (left = to), configurable: true });
  return {
    asked,
    check,
    registered,
    $,
    click,
    accounts: () => of('/api/auth/anon/web'),
    puts: () => asked.filter((x) => x.method === 'PUT'),
    campus: () => of('/api/campus'),
    imports: () => of('/api/me/import'),
    left: () => left,
    of,
    reloads: () => reloads,
    endedElsewhere: async () => {
      for (const f of heard) f({ data: { kind: 'campus', status: 401 } });
      await settle(20);
    },
    replace,
    tapStart: () => click($('.signin-alt .link-btn')),
    next: () => click($('.ob-actions .btn.accent')),
    skipLink: () => $('.ob-top .link-btn'),
    heading: () => ($('#root > [hidden] .onboard') || !$('.onboard') ? null : $('.onboard h1').textContent),
    trouble: () => $('.ob-trouble')?.textContent ?? null,
    again: () => click($('.ob-trouble button')),
    pickHome: () => click($('.ob-common .ob-tile')),
    pages: () => asked.map((x) => x.path),
    say: () => sessionStorage.getItem('terminus.say'),
  };
}
const CHECKING = "Still checking that you're a person. This can take a little while on some phones.";
const waitLine = (s) => s.$('.ob-wait').textContent;
const landed = async (s) => s.accounts().at(-1).answer(MADE, 201);
const saved = (put, version = 1) => put.answer({ ...put.body }, 200, { etag: `"${version}"` });
const OFFLINE = "Couldn't create your account. Couldn't reach terminus. Check your connection.";

test('setup is on screen at the tap, with the account still being made', async () => {
  const s = await openAccount();
  await s.tapStart();
  assert.equal(s.heading(), 'Welcome to terminus');
  assert.equal(s.accounts().length, 1);
  assert.deepEqual(s.pages(), ['/api/auth/config', '/api/me', '/api/auth/anon/web'], 'and nothing else asked for');
  await landed(s);
  assert.equal(s.heading(), 'Welcome to terminus', 'the reply changes nothing on screen');
  assert.equal(s.campus().length, 1);
  assert.equal(s.puts().length, 0);
  assert.equal(s.$('.signin'), null);
  assert.deepEqual(s.registered, ['/sw.js']);
});

test('nothing makes an account before the tap', async () => {
  const s = await openAccount({ config: KEY });
  await s.check.passes('token');
  assert.equal(s.accounts().length, 0);
});

test('what is chosen before the reply goes in one save, made on the new account', async () => {
  const s = await openAccount();
  await s.tapStart();
  await s.click(document.querySelector('input[name="ob-clock"][value="24"]'));
  await s.next();
  await s.next();
  assert.equal(s.heading(), 'Where your day starts');
  assert.ok(s.$('[aria-busy="true"] .ob-tile'), 'the list is still on its way');
  await s.next();
  await s.click([...document.querySelectorAll('.ob-pace')][2]);
  await s.next();
  assert.equal(s.puts().length, 0);
  await landed(s);
  assert.equal(s.puts().length, 1);
  assert.equal(s.puts()[0].ifMatch, '"0"');
  assert.deepEqual([s.puts()[0].body.clock, s.puts()[0].body.walkPace, s.puts()[0].body.version], ['24', 'fast', 1]);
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
  await s.next();
  await s.next();
  await s.pickHome();
  await s.next();
  assert.equal(s.heading(), 'How you get around', 'moved on with the save on its way');
  assert.equal(s.puts().length, 1);
  await s.next();
  assert.equal(s.puts().length, 1, 'one at a time');
  await s.next();
  await saved(s.puts()[0]);
  assert.equal(s.puts().length, 2);
  assert.deepEqual(s.puts()[1].body.seen, ['onboarding']);
  assert.equal(s.puts()[1].body.walkPace, 'normal');
  assert.equal(s.left(), null);
  await saved(s.puts()[1], 2);
  await pass(240);
  assert.equal(s.left(), '/app/');
});

for (const [name, fail, reason] of [
  ['offline', (x) => x.fails(), OFFLINE],
  ['a server error', (x) => x.answer({ error: 'something broke' }, 500), "Couldn't create your account. Something broke."],
  [
    'the human check refused',
    (x) => x.answer({ error: 'the human check failed, try again' }, 400),
    "Couldn't create your account. The human check failed, try again.",
  ],
  [
    'the human check not answering the server',
    (x) => x.answer({ error: 'the human check is not answering, try again in a minute' }, 503),
    "Couldn't create your account. The human check is not answering, try again in a minute.",
  ],
])
  test(`${name}: the step and the choices stay, and Try again makes one more call, with a new token`, async () => {
    const s = await openAccount({ config: KEY });
    await s.check.passes('one');
    await s.tapStart();
    assert.equal(s.accounts()[0].body.turnstile, 'one');
    await s.click(document.querySelector('input[name="ob-clock"][value="24"]'));
    await s.next();
    await fail(s.accounts()[0]);
    assert.equal(s.heading(), 'Your timetable');
    assert.equal(s.trouble(), `${reason}Try again`);
    assert.equal(s.check.resets, 1);
    await pass(60_000);
    assert.equal(s.accounts().length, 1, 'never by itself');
    await s.again();
    assert.equal(s.trouble(), null);
    assert.equal(s.accounts().length, 1, 'the new token is waited for');
    await s.check.passes('two');
    assert.equal(s.accounts().length, 2);
    assert.equal(s.accounts()[1].body.turnstile, 'two');
    await landed(s);
    assert.equal(s.puts().length, 1);
    assert.equal(s.puts()[0].body.clock, '24');
    assert.equal(s.check.drawn, 1, 'the same check all along');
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

test('a tap before the token shows setup, and the account waits for the token', async () => {
  const s = await openAccount({ config: KEY });
  await s.tapStart();
  assert.equal(s.heading(), 'Welcome to terminus');
  assert.equal(s.accounts().length, 0);
  assert.ok(s.check.box.isConnected, "the check's box stays in the page");
  assert.equal(s.$('.signin').getAttribute('class'), 'signin behind');
  await s.check.passes('late');
  assert.equal(s.accounts().length, 1);
  assert.equal(s.accounts()[0].body.turnstile, 'late');
});

const NOT_LOADED =
  "Couldn't reach the check that you're a person. Check your connection, or turn off ad or tracker blocking for this page, then try again.";
const UNFINISHED = "The check that you're a person hasn't finished yet. Try again in a moment.";
const NOT_PASSED =
  "That didn't pass. The check starts again in a few seconds. If it keeps failing, turn off ad or tracker blocking for this page, or try another browser.";
const COMPLETE = 'Complete the check above, then try again.';
const said = (s) => s.$('#login-error').textContent;
const note = (s) => s.$('.check-note')?.textContent ?? null;
const onForm = (s) => s.heading() === null && s.$('.signin').getAttribute('class') === 'signin';

test('a check with no answer in thirty seconds brings the form back, still running, and the next tap goes on where setup was', async () => {
  const s = await openAccount({ config: KEY });
  await s.tapStart();
  await s.next();
  await pass(29_600);
  assert.equal(s.heading(), 'Your timetable');
  await pass(400);
  assert.ok(onForm(s));
  assert.equal(said(s), UNFINISHED);
  assert.deepEqual([s.accounts().length, s.check.resets, s.check.drawn], [0, 0, 1]);
  await s.tapStart();
  assert.equal(s.heading(), 'Your timetable');
  assert.equal(s.check.resets, 0, 'waited for, not started over');
  await s.check.passes('slow');
  assert.equal(s.accounts()[0].body.turnstile, 'slow');
});

test('a token that comes after the page gave up is kept, and the next tap sends it at once', async () => {
  const s = await openAccount({ config: KEY });
  await s.tapStart();
  await pass(30_000);
  await s.check.passes('late');
  assert.equal(s.accounts().length, 0, 'only a tap makes an account');
  await s.tapStart();
  assert.equal(s.accounts()[0].body.turnstile, 'late');
  assert.equal(s.check.resets, 0);
});

const FAILED =
  "This browser didn't pass the check that you're a person. Turn off ad or tracker blocking for this page, or try another browser.";
const OURS = "The check that you're a person isn't working on our side. Please try again later.";
const SLOW = "The check that you're a person took too long. Try again.";
const tells = (code) => (check) => check.says('error-callback', code);
for (const [name, tell, message] of [
  ['fails', tells('600010'), `${FAILED} (600010)`],
  ['fails another way', tells('300030'), `${FAILED} (300030)`],
  ['fails with a number for its code', tells(300030), `${FAILED} (300030)`],
  [
    'fails on the clock',
    tells('200100'),
    "The check that you're a person failed. Make sure your device's clock is right, then try again. (200100)",
  ],
  ['fails to load its frame', tells('200500'), `${NOT_LOADED} (200500)`],
  ['fails by timing out', tells('110600'), `${SLOW} (110600)`],
  ['fails for our own mistake', tells('110200'), `${OURS} (110200)`],
  ['fails for a key turned off', tells('400070'), `${OURS} (400070)`],
  [
    'does not support the browser',
    (check) => check.says('unsupported-callback'),
    "This browser can't run the check that you're a person. Update it, or use another one.",
  ],
  ['times out waiting for the person', (check) => check.says('timeout-callback'), `${SLOW} (110620)`],
])
  test(`a check that ${name} says so on the form at once`, async (t) => {
    const logged = t.mock.method(console, 'error', () => {});
    const s = await openAccount({ config: KEY });
    await s.tapStart();
    const answer = await tell(s.check);
    assert.ok(onForm(s));
    assert.equal(said(s) || note(s), message);
    assert.equal(s.accounts().length, 0);
    if (/fails/.test(name)) {
      assert.equal(answer, true, 'so Turnstile neither throws nor logs it again');
      assert.equal(logged.mock.callCount(), 1);
    }
  });

test('a tap after a failure says so at once and starts the check over, once a tap', async (t) => {
  const logged = t.mock.method(console, 'error', () => {});
  const s = await openAccount({ config: KEY });
  await s.check.says('error-callback', '600010');
  assert.equal(said(s), '', 'nobody has asked for anything yet');
  await s.tapStart();
  assert.ok(onForm(s));
  assert.equal(said(s), `${FAILED} (600010)`);
  assert.equal(s.check.resets, 1);
  await s.tapStart();
  assert.equal(s.heading(), 'Welcome to terminus', 'the new try is waited for');
  await s.check.says('error-callback', '600010');
  assert.ok(onForm(s));
  assert.deepEqual([s.check.resets, logged.mock.callCount()], [1, 1], 'one line however often the same code comes');
});

test("a failure, then a token from Turnstile's own next try: the message says so, and the tap uses the token", async (t) => {
  t.mock.method(console, 'error', () => {});
  const s = await openAccount({ config: KEY });
  await s.tapStart();
  await s.check.says('error-callback', '300030');
  assert.equal(said(s), `${FAILED} (300030)`);
  await pass(10_000);
  await s.tapStart();
  assert.equal(s.heading(), 'Welcome to terminus');
  assert.equal(s.check.resets, 0, 'its own second try is running');
  await s.check.says('error-callback', '300030');
  await s.check.passes('at last');
  assert.equal(said(s), '');
  assert.equal(note(s), 'Check complete. Now try again.');
  assert.equal(s.accounts().length, 0);
  await s.tapStart();
  assert.equal(s.accounts()[0].body.turnstile, 'at last');
});

function blockScripts(how) {
  delete window.turnstile;
  delete globalThis.turnstile;
  const added = [];
  const append = document.head.append.bind(document.head);
  document.head.append = (el) => {
    if (el.tagName !== 'SCRIPT') return append(el);
    added.push(el);
    if (how === 'blocked') queueMicrotask(() => el.onerror(new Event('error')));
    if (how === 'emptied') queueMicrotask(() => el.onload());
  };
  return added;
}

for (const how of ['blocked', 'emptied'])
  test(`a check whose script is ${how} says so on the form at once, and the next tap asks for it again`, async (t) => {
    t.mock.method(console, 'error', () => {});
    let added;
    const s = await openAccount({ config: KEY, prepare: () => (added = blockScripts(how)) });
    await s.tapStart();
    assert.ok(onForm(s));
    assert.equal(said(s), NOT_LOADED);
    const before = added.length;
    await s.tapStart();
    assert.equal(added.length, before + 1);
    assert.equal(s.accounts().length, 0);
  });

test('a check whose script is slow is waited for, and never asked for twice', async () => {
  let added;
  const s = await openAccount({ config: KEY, prepare: () => (added = blockScripts('slow')) });
  await s.tapStart();
  await pass(30_000);
  assert.ok(onForm(s));
  assert.equal(said(s), UNFINISHED);
  await s.tapStart();
  assert.equal(added.length, 1);
  const check = fakeCheck();
  added[0].onload();
  await settle(20);
  await check.passes('from a slow script');
  assert.equal(s.accounts()[0].body.turnstile, 'from a slow script');
});

const sendCode = async (s) => {
  const box = s.$('#login-email');
  box.value = 'a@u.nus.edu';
  box.dispatchEvent(new Event('input', { bubbles: true }));
  box.form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await settle(20);
};
const emails = (s) => s.of('/api/auth/login');

test('a check whose frame says nothing in ten seconds has not loaded; Turnstile starts it over, not the page', async (t) => {
  t.mock.method(console, 'error', () => {});
  let check;
  const s = await openAccount({
    config: KEY,
    prepare: () => {
      check = fakeCheck();
      check.isFrameBlocked = true;
    },
  });
  await s.tapStart();
  await pass(9_600);
  assert.equal(s.heading(), 'Welcome to terminus');
  await pass(400);
  assert.ok(onForm(s));
  assert.equal(said(s), NOT_LOADED);
  await s.tapStart();
  assert.equal(check.resets, 0);
  await check.says('error-callback', '300030');
  assert.equal(said(s), `${NOT_LOADED} (300030)`);
  await pass(10_000);
  await s.tapStart();
  await check.passes('unblocked');
  assert.equal(s.accounts()[0].body.turnstile, 'unblocked');
});

test('a frame blocked after a first check that worked is noticed as soon', async () => {
  const s = await openAccount({ config: KEY });
  await s.check.passes('one');
  s.check.isFrameBlocked = true;
  await sendCode(s);
  await emails(s)[0].answer({ error: 'something broke' }, 500);
  await sendCode(s);
  await pass(10_000);
  assert.equal(said(s), NOT_LOADED);
});

test('an email waits for the check, then goes with its token, each token once', async () => {
  const s = await openAccount({ config: KEY });
  await sendCode(s);
  assert.equal(s.$('.signin-form .btn').textContent, 'Sending…');
  assert.equal(emails(s).length, 0);
  await s.check.passes('one');
  assert.equal(emails(s)[0].body.turnstile, 'one');
  assert.equal(s.check.resets, 0);
  await emails(s)[0].answer({ error: 'something broke' }, 500);
  assert.equal(s.check.resets, 1);
  await sendCode(s);
  assert.equal(emails(s).length, 1);
  await s.check.passes('two');
  assert.equal(emails(s)[1].body.turnstile, 'two');
});

test('an email whose check fails or never answers says why, sends nothing, and starts nothing over', async (t) => {
  t.mock.method(console, 'error', () => {});
  const s = await openAccount({ config: KEY });
  await sendCode(s);
  await pass(30_000);
  assert.equal(said(s), UNFINISHED);
  assert.equal(s.check.resets, 0);
  await sendCode(s);
  await s.check.says('error-callback', '600010');
  assert.equal(said(s), `${FAILED} (600010)`);
  assert.equal(s.$('.signin-form .btn').disabled, false);
  assert.equal(emails(s).length, 0);
});

for (const when of ['before the tap', 'after it'])
  test(`a check that needs the person, ${when}, brings the form back, and the next tap goes on where setup was`, async () => {
    const s = await openAccount({ config: KEY });
    if (when === 'before the tap') s.check.options['before-interactive-callback']();
    await s.tapStart();
    if (when === 'after it') {
      await s.next();
      s.check.options['before-interactive-callback']();
      await settle(20);
    }
    assert.equal(s.heading(), null, 'setup is out of sight');
    assert.equal(s.$('.signin').getAttribute('class'), 'signin');
    assert.equal(said(s), '');
    assert.equal(note(s), 'Complete the check above, then try again.');
    await drawn();
    assert.equal(document.activeElement, s.check.box, 'and the check has the focus');
    assert.equal(s.accounts().length, 0);
    await s.check.passes('by hand');
    assert.equal(note(s), 'Check complete. Now try again.');
    assert.equal(s.accounts().length, 0, 'only a tap makes an account');
    await s.tapStart();
    assert.equal(s.heading(), when === 'after it' ? 'Your timetable' : 'Welcome to terminus');
    assert.equal(s.accounts().length, 1);
    assert.equal(s.accounts()[0].body.turnstile, 'by hand');
  });

test('the email form sends the person to the box the same way, and a box nobody was sent to says nothing', async () => {
  const s = await openAccount({ config: KEY });
  await s.check.says('before-interactive-callback');
  assert.equal(note(s), null);
  await sendCode(s);
  assert.equal(note(s), 'Complete the check above, then try again.');
  await drawn();
  assert.equal(document.activeElement, s.check.box);
  await s.check.passes('ticked');
  assert.equal(note(s), 'Check complete. Now try again.');
  await s.check.says('expired-callback');
  assert.equal(note(s), "Checking that you're a person…", 'Turnstile checks again by itself');
  await s.check.says('before-interactive-callback');
  assert.equal(note(s), 'Complete the check above, then try again.');
  await s.check.passes('again');
  assert.equal(note(s), 'Check complete. Now try again.');
  await sendCode(s);
  assert.equal(emails(s)[0].body.turnstile, 'again');
});

test('a check that asks or fails while adding an email leaves the page and the address as they were', async (t) => {
  t.mock.method(console, 'error', () => {});
  const me = { email: null, anonymous: true, onboarding: null };
  const s = await openSettings({ config: KEY, search: '?add=1', me });
  assert.equal(s.$('.signin h1').textContent, 'Add an email');
  await s.check.says('before-interactive-callback');
  await sendCode(s);
  assert.equal(note(s), 'Complete the check above, then try again.');
  await s.check.says('error-callback', '600010');
  await sendCode(s);
  assert.equal(note(s), `${NOT_PASSED} (600010)`);
  assert.equal(s.$('.signin h1').textContent, 'Add an email');
  assert.equal(s.$('#login-email').value, 'a@u.nus.edu');
});

test('Cancel takes the check\u2019s message with it: the form opens clean the next time, and a wait left behind says nothing', async () => {
  const s = await openSettings({ config: KEY, search: '?add=1', me: { email: null, anonymous: true, onboarding: null } });
  const cancel = () => s.click(s.$('.signin-form > .btn.ghost'));
  await s.check.says('before-interactive-callback');
  await sendCode(s);
  assert.equal(note(s), COMPLETE);
  await cancel();
  await s.click(s.$('#add-email'));
  assert.deepEqual([said(s), note(s)], ['', null]);
  await sendCode(s);
  await cancel();
  await s.click(s.$('#add-email'));
  await pass(30_000);
  assert.deepEqual([said(s), note(s)], ['', null]);
});

test('Cancel leaves the old box behind: nothing it says later reaches the form opened after it', async () => {
  const s = await openSettings({ config: KEY, search: '?add=1', me: { email: null, anonymous: true, onboarding: null } });
  await s.check.says('before-interactive-callback');
  const old = s.check.options;
  await s.click(s.$('.signin-form > .btn.ghost'));
  await s.click(s.$('#add-email'));
  assert.notEqual(s.check.options, old, 'a box of its own');
  old['error-callback']('300030');
  await settle(20);
  assert.deepEqual([said(s), note(s)], ['', null]);
});

test('sent to the box once, then set up: "Add an email" starts in the field', async () => {
  const s = await openAccount({ config: KEY, search: '' });
  await s.check.says('before-interactive-callback');
  await s.tapStart();
  assert.equal(note(s), COMPLETE);
  await s.check.passes('by hand');
  await s.tapStart();
  await landed(s);
  await s.click(s.skipLink());
  await saved(s.puts()[0]);
  await pass(500);
  await s.click(s.$('#add-email'));
  await drawn();
  assert.equal(document.activeElement.id, 'login-email');
});

for (const [name, tap] of [
  ['back from setup', (s) => s.tapStart()],
  ['for an email', (s) => sendCode(s)],
])
  test(`the line under the box says what the box says, ${name}: asked, checking, refused, asked again, done`, async (t) => {
    t.mock.method(console, 'error', () => {});
    const s = await openAccount({ config: KEY });
    await s.check.says('before-interactive-callback');
    await tap(s);
    const lines = [note(s)];
    for (const [event, ...args] of [
      ['after-interactive-callback'],
      ['error-callback', '600010'],
      ['before-interactive-callback'],
      ['timeout-callback'],
      ['after-interactive-callback'],
      ['before-interactive-callback'],
      ['unsupported-callback'],
      ['before-interactive-callback'],
      ['callback', 'token'],
      ['error-callback', '300030'],
    ]) {
      await s.check.says(event, ...args);
      lines.push(note(s));
      assert.equal(said(s), '', 'in one place only');
    }
    assert.deepEqual(lines, [
      COMPLETE,
      "Checking that you're a person…",
      `${NOT_PASSED} (600010)`,
      COMPLETE,
      `${SLOW} (110620)`,
      "Checking that you're a person…",
      COMPLETE,
      "This browser can't run the check that you're a person. Update it, or use another one.",
      COMPLETE,
      'Check complete. Now try again.',
      `${NOT_PASSED} (300030)`,
    ]);
    assert.equal(s.check.resets, 0);
  });

test('a tick that is refused before any tap says so too, and a tap then keeps the line in its place', async (t) => {
  t.mock.method(console, 'error', () => {});
  const s = await openAccount({ config: KEY });
  await s.check.says('before-interactive-callback');
  await s.check.says('after-interactive-callback');
  assert.equal(note(s), null);
  await s.check.says('error-callback', '600010');
  assert.equal(note(s), `${NOT_PASSED} (600010)`);
  await sendCode(s);
  assert.equal(note(s), `${NOT_PASSED} (600010)`);
  assert.deepEqual([said(s), s.check.resets, emails(s).length], ['', 1, 0]);
});

test('a failure with no box, then a box: the line moves to the box', async (t) => {
  t.mock.method(console, 'error', () => {});
  const s = await openAccount({ config: KEY });
  await sendCode(s);
  await s.check.says('error-callback', '600010');
  assert.deepEqual([said(s), note(s)], [`${FAILED} (600010)`, null]);
  await s.check.says('before-interactive-callback');
  assert.deepEqual([said(s), note(s)], ['', COMPLETE]);
});

for (const [name, options, forced, theme, language] of [
  ['light', {}, null, 'light', 'en'],
  ['dark', { dark: true }, null, 'dark', 'en'],
  ['light though the system is dark', { dark: true }, 'light', 'light', 'en'],
  ['dark though the system is light', {}, 'dark', 'dark', 'en'],
  ['Chinese', { lang: 'zh' }, null, 'light', 'zh-CN'],
])
  test(`the check is part of a page that is ${name}, and stays out of sight until the person is needed`, async () => {
    const prepare = () => forced && document.documentElement.setAttribute('data-theme', forced);
    const s = await openAccount({ config: KEY, ...options, prepare });
    const { appearance, size, theme: drawn, language: spoken } = s.check.options;
    assert.deepEqual(
      { appearance, size, theme: drawn, language: spoken },
      { appearance: 'interaction-only', size: 'flexible', theme, language },
    );
    const order = [...document.querySelectorAll('.signin-form input, .turnstile, .signin-form button')];
    assert.deepEqual(
      order.slice(0, 3).map((el) => el.id || el.className),
      ['login-email', 'turnstile', 'btn accent wide'],
      'after the email, before either way on',
    );
    useLang('en');
  });

test('the list of halls says what it waits for after 3 s, until the step is left', async () => {
  const s = await openAccount({ config: KEY });
  await s.tapStart();
  await s.next();
  await s.next();
  await drawn();
  await pass(3_000);
  assert.equal(waitLine(s), CHECKING);
  await s.next();
  await drawn();
  assert.equal(waitLine(s), '');
});

test('the list of halls: a skeleton while it comes, gone after a failure, and asked for again when it fails itself', async () => {
  const s = await openAccount();
  await s.tapStart();
  await s.next();
  await s.next();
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

test('Skip setup before the reply waits, busy, then saves and goes to the app', async () => {
  const s = await openAccount();
  await s.tapStart();
  await s.click(s.skipLink());
  assert.equal(s.skipLink().disabled, true);
  assert.equal(s.accounts().length, 1);
  await landed(s);
  assert.equal(s.puts().length, 1);
  assert.deepEqual(s.puts()[0].body.seen, ['onboarding']);
  await saved(s.puts()[0]);
  await pass(240);
  assert.equal(s.left(), '/app/');
  assert.equal(s.say(), null);
});

const stepsInert = (s) => s.$('.ob-card').hasAttribute('inert');
const clock24 = () => document.querySelector('input[name="ob-clock"][value="24"]');
const lastButton = () => document.querySelector('.ob-actions .btn.accent');
const toLastStep = async (s) => {
  for (let i = 0; i < 4; i++) await s.next();
  assert.equal(s.heading(), "You're set");
};

for (const [name, reach, button, saves] of [
  ['Skip setup', async () => {}, (s) => s.skipLink(), [['onboarding']]],
  ['the last button', toLastStep, lastButton, [[], ['onboarding']]],
])
  test(`${name}, with the account held 20 s: it says so at once, setup stops, and the reply ends it once`, async () => {
    const s = await openAccount({ config: KEY });
    await s.tapStart();
    await reach(s);
    const step = s.heading();
    const before = button(s).textContent;
    button(s).click();
    await settle(20);
    await drawn();
    assert.notEqual(before, 'Starting…');
    assert.equal(button(s).textContent, 'Starting…');
    assert.equal(button(s).disabled, true);
    assert.ok(stepsInert(s));
    assert.equal(s.$('.onboard').getAttribute('aria-busy'), 'true');
    assert.equal(document.querySelectorAll('.is-starting').length, 1, 'only the button that was tapped');
    await pass(2_900);
    assert.equal(waitLine(s), '');
    await pass(100);
    assert.equal(waitLine(s), CHECKING);
    await s.check.passes('token');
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
    assert.equal(s.accounts().length, 1);
    assert.deepEqual(
      s.puts().map((put) => put.body.seen),
      saves,
    );
  });

test('Skip setup held, then failed: the steps are back as they were, with the choices made before', async () => {
  const s = await openAccount();
  await s.tapStart();
  clock24().click();
  await s.click(s.skipLink());
  await drawn();
  await pass(3_000);
  assert.ok(stepsInert(s));
  await s.accounts()[0].fails();
  assert.equal(s.skipLink().textContent, 'Skip setup');
  assert.equal(stepsInert(s), false);
  assert.equal(waitLine(s), '');
  assert.equal(s.trouble(), `${OFFLINE}Try again`);
  assert.equal(clock24().checked, true);
  await s.next();
  assert.equal(s.heading(), 'Your timetable');
  await pass(20_000);
  assert.deepEqual([s.accounts().length, s.left()], [1, null], 'no leave left waiting');
});

test('Skip setup held, then the check asks for the person: back on the form, and setup is usable after the next tap', async () => {
  const s = await openAccount({ config: KEY });
  await s.tapStart();
  await s.click(s.skipLink());
  await s.check.says('before-interactive-callback');
  assert.equal(note(s), COMPLETE);
  await s.check.passes('by hand');
  await s.tapStart();
  assert.equal(s.heading(), 'Welcome to terminus');
  assert.equal(stepsInert(s), false);
  assert.equal(s.skipLink().textContent, 'Skip setup');
});

test('an import waiting for the account gets the same line, and does not move a step that was left', async () => {
  const s = await openAccount();
  await s.tapStart();
  await s.next();
  const box = s.$('#ob-share');
  box.value = 'https://nusmods.com/timetable/sem-1/share?CS2030=LEC:1';
  box.dispatchEvent(new Event('input', { bubbles: true }));
  await settle();
  await s.next();
  assert.equal(stepsInert(s), false);
  await drawn();
  await pass(3_000);
  assert.equal(waitLine(s), 'Still making your account…');
  assert.match(s.$('.onboard').textContent, /Importing…/);
  await s.click(s.$('.ob-actions .btn.ghost'));
  assert.equal(s.heading(), 'Welcome to terminus');
  await landed(s);
  await s.imports()[0].answer({ profile: { ...MADE.profile, trips: [{}] }, term: 'AY2026/27 Sem 1' }, 200, { etag: '"1"' });
  await pass(500);
  assert.equal(s.heading(), 'Welcome to terminus');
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

test('an import before the reply says Importing… until there is an account to import into', async () => {
  const s = await openAccount();
  await s.tapStart();
  await s.next();
  const box = s.$('#ob-share');
  box.value = 'https://nusmods.com/timetable/sem-1/share?CS2030=LEC:1';
  box.dispatchEvent(new Event('input', { bubbles: true }));
  await settle();
  await s.next();
  assert.match(s.$('.onboard').textContent, /Importing…/);
  assert.equal(s.imports().length, 0);
  await landed(s);
  assert.equal(s.imports().length, 1);
  await s.imports()[0].answer({ profile: { ...MADE.profile, trips: [{}] }, term: 'AY2026/27 Sem 1' }, 200, { etag: '"1"' });
  await pass(160);
  assert.equal(s.heading(), 'Where your day starts');
});

test('a last save that fails says so on Now, and the app opens anyway', async () => {
  const s = await openAccount();
  await s.tapStart();
  await landed(s);
  await s.click(s.skipLink());
  await s.puts()[0].answer({ error: 'something broke' }, 500);
  await pass(240);
  assert.equal(s.left(), '/app/');
  assert.equal(s.say(), 'Not saved. Something broke.');
});

test("a step's save that fails for the network goes again with the last one; one the server refuses is said", async () => {
  const s = await openAccount();
  await s.tapStart();
  await landed(s);
  await s.click(document.querySelector('input[name="ob-clock"][value="24"]'));
  await s.next();
  await s.puts()[0].fails();
  assert.equal(s.puts().length, 1);
  assert.equal(s.$('.toast.show'), null);
  await s.click(s.skipLink());
  assert.deepEqual([s.puts()[1].body.clock, s.puts()[1].body.seen], ['24', ['onboarding']]);

  const refused = await openAccount();
  await refused.tapStart();
  await landed(refused);
  await refused.click(document.querySelector('input[name="ob-clock"][value="24"]'));
  await refused.next();
  await refused.puts()[0].answer({ error: 'bad clock' }, 400);
  assert.match(refused.$('.toast.show').textContent, /Not saved. Bad clock./);
});

test('setup that has not loaded at the tap leaves the form, and says why', async () => {
  parts.fail = true;
  const s = await openAccount();
  await s.tapStart();
  assert.equal(s.$('#login-error').textContent, "Couldn't reach terminus. Check your connection.");
  assert.equal(s.accounts().length, 0);
  parts.fail = false;
  await s.tapStart();
  assert.equal(s.heading(), 'Welcome to terminus');
  assert.deepEqual(unhandled, []);
});

test('the human check is timed from its box to its first token, its own retry included, and not once it asks for the person', async () => {
  const { drawFrame } = await import('./_app.mjs');
  const checks = () => {
    drawFrame();
    return performance.getEntriesByType('measure').filter(({ name }) => name === 'check_passed').length;
  };
  const quiet = await openAccount({ config: KEY });
  await quiet.check.says('error-callback', '300030');
  assert.equal(checks(), 0);
  await quiet.check.passes('one');
  assert.equal(checks(), 1);
  await quiet.check.passes('two');
  assert.equal(checks(), 1);
  performance.clearMeasures();
  const asked = await openAccount({ config: KEY });
  await asked.check.says('before-interactive-callback');
  await asked.check.passes('by hand');
  assert.equal(checks(), 0);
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
const A_HOME = { ...MADE.profile, version: 4, home: { stops: ['PGPR', 'PGP'] }, walkPace: 'fast' };
const chosenHome = () => document.querySelectorAll('.ob-tile[aria-checked="true"]').length;
const previewText = () => document.querySelector('.side-preview')?.textContent ?? '';

async function throughSetup(s) {
  await s.tapStart();
  assert.equal(s.puts().length, 0, 'nothing is saved before there is an account');
  await landed(s);
  await s.next();
  await s.next();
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
      await s.next();
      await s.next();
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
  assert.equal(s.heading(), 'Welcome to terminus');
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
