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
  const check = { drawn: 0, resets: 0, options: null };
  globalThis.turnstile = window.turnstile = {
    render: (box, options) => {
      check.drawn++;
      check.box = box;
      check.options = options;
      return 'widget';
    },
    reset: () => check.resets++,
  };
  check.passes = async (token) => {
    check.options.callback(token);
    await settle(20);
  };
  return check;
}

async function openAccount({ config = {}, search = '?next=/app/', me = null, tab = {} } = {}) {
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

test('a token that never comes ends the wait after ten seconds, with no account asked for', async () => {
  const s = await openAccount({ config: KEY });
  await s.tapStart();
  await pass(9_800);
  assert.equal(s.trouble(), null);
  await pass(200);
  assert.equal(s.trouble(), "Couldn't create your account. The human check is not answering, try again in a minute.Try again");
  assert.equal(s.accounts().length, 0);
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
    assert.equal(s.$('#login-error').textContent, 'Complete the check above, then try again.');
    assert.equal(s.accounts().length, 0);
    await s.check.passes('by hand');
    assert.equal(s.accounts().length, 0, 'only a tap makes an account');
    await s.tapStart();
    assert.equal(s.heading(), when === 'after it' ? 'Your timetable' : 'Welcome to terminus');
    assert.equal(s.accounts().length, 1);
    assert.equal(s.accounts()[0].body.turnstile, 'by hand');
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
