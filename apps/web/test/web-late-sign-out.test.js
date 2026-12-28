import test from 'node:test';
import assert from 'node:assert/strict';
import { NINE, drawn, setNow } from './_app.mjs';
import { pass } from './_clock.mjs';
import { ORIGIN, off, world } from './_world.mjs';

const A = 'A@u.nus.edu';
const B = 'B@u.nus.edu';
const PLACES = JSON.stringify([{ to: 'COM3', label: 'COM3' }]);
const placesKept = () => {
  const kept = JSON.parse(localStorage.getItem('added-places'));
  return JSON.stringify(kept?.list ?? kept);
};
const OUT = ['POST', '/api/auth/logout'];
const EVERYWHERE = ['DELETE', '/api/me/sessions'];
const DELETE = ['DELETE', '/api/me'];

function gate() {
  let open;
  const opened = new Promise((done) => (open = done));
  return { opened, open };
}

async function signedIn() {
  setNow(NINE);
  const W = world();
  W.isTagged = true;
  await W.open();
  await W.lands(off());
  const seen = { unsubscribed: 0, reloads: 0, went: [] };
  const held = { registration: null, subscription: null };
  const subscription = { unsubscribe: async () => void seen.unsubscribed++ };
  const pushManager = {
    getSubscription: async () => {
      await held.subscription?.opened;
      return subscription;
    },
  };
  navigator.serviceWorker.getRegistration = async () => {
    await held.registration?.opened;
    return { pushManager };
  };
  Object.defineProperty(location, 'reload', { value: () => seen.reloads++, configurable: true });
  Object.defineProperty(location, 'href', {
    get: () => 'https://terminus.run/app/',
    set(to) {
      seen.went.push(to);
    },
    configurable: true,
  });
  localStorage.setItem('added-places', PLACES);
  const tells = (words) => {
    localStorage.setItem('terminus.account', words);
    dispatchEvent(Object.assign(new Event('storage'), { key: 'terminus.account', newValue: words }));
  };
  const becomesB = async () => {
    W.who = B;
    tells(`of ${B}+`);
    await drawn();
    localStorage.setItem('added-places', PLACES);
  };
  const asked = ([method, path]) => W.net.filter((x) => !x.done && x.method === method && x.path === path).at(-1);
  return { W, seen, held, tells, becomesB, asked };
}

async function drawsAccount(W) {
  const { html, render } = await W.page.load('assets/ui.js');
  const { Account } = await W.page.load('account/settings-pages.js');
  const root = document.body.appendChild(document.createElement('div'));
  const draw = async (who) => {
    render(html`<${Account} me=${{ email: who, anonymous: false, accountTag: `of ${who}` }} onSignOut=${W.page.dom.signOut} />`, root);
    await drawn();
  };
  const press = async (text) => {
    [...root.querySelectorAll('button')].find((b) => b.textContent === text).click();
    await drawn();
  };
  await draw(A);
  return { root, draw, press };
}

const presses = {
  'Sign out': [OUT, (page) => page.press('Sign out')],
  'Sign out everywhere': [
    EVERYWHERE,
    (page) => {
      globalThis.confirm = () => true;
      return page.press('Sign out everywhere');
    },
  ],
  'Delete account': [
    DELETE,
    async (page) => {
      await page.press('Delete account');
      await page.press('Delete');
    },
  ],
};
const endings = {
  'is lost': (one) => one.fails(),
  'says it worked': (one) => one.reply({ ok: true }),
};

const isUntouched = ({ W, seen }) => {
  assert.equal(placesKept(), PLACES);
  assert.equal(localStorage.getItem('terminus.account'), `of ${B}+`);
  assert.deepEqual(seen, { unsubscribed: 0, reloads: 0, went: [] });
  assert.equal(W.page.dom.isLeaving(), false);
};
const isForgotten = ({ seen }) => {
  assert.equal(localStorage.getItem('added-places'), null);
  assert.equal(seen.unsubscribed, 1);
  assert.equal(seen.reloads + seen.went.length, 1);
};

for (const [name, [request, start]] of Object.entries(presses))
  for (const [ending, end] of Object.entries(endings))
    test(`${name}: a reply that ${ending} after the page moved to another account leaves that account alone`, async () => {
      const s = await signedIn();
      const page = await drawsAccount(s.W);
      await start(page);
      const one = s.asked(request);
      await s.becomesB();
      await page.draw(B);
      await end(one);
      await drawn();
      isUntouched(s);
      assert.doesNotMatch(document.body.textContent, /Deleting|reach terminus/);
    });

test('a sign-out that is lost before this page has heard of the new account leaves that account alone', async () => {
  const s = await signedIn();
  s.W.page.dom.signOut();
  await drawn();
  localStorage.setItem('terminus.account', `of ${B}+`);
  await s.asked(OUT).fails();
  await drawn();
  isUntouched(s);
});

for (const step of ['registration', 'subscription'])
  for (const [name, [request, start]] of Object.entries(presses))
    test(`${name}: an account that arrives while the ${step} is looked up keeps its reminders and its page`, async () => {
      const s = await signedIn();
      const page = await drawsAccount(s.W);
      s.held[step] = gate();
      await start(page);
      await s.asked(request).reply({ ok: true });
      await drawn();
      assert.equal(localStorage.getItem('added-places'), null, 'the account that left is forgotten first');
      await s.becomesB();
      s.held[step].open();
      await pass(2_000);
      isUntouched(s);
    });

test('deleting the new account waits for its own reply, whatever comes of the earlier one', async () => {
  const s = await signedIn();
  const page = await drawsAccount(s.W);
  await presses['Delete account'][1](page);
  const first = s.asked(DELETE);
  await s.becomesB();
  await page.draw(B);
  await presses['Delete account'][1](page);
  const second = s.asked(DELETE);
  assert.notEqual(second, first);
  assert.equal(second.account, `of ${B}`);
  await first.fails();
  assert.match(page.root.textContent, /Deleting/);
  s.W.who = null;
  await second.reply({ ok: true });
  await drawn();
  isForgotten(s);
});

for (const [name, [request, start]] of Object.entries(presses))
  test(`${name}: the account still here is forgotten, also when it has added an email since`, async () => {
    const s = await signedIn();
    s.tells(`of ${A}`);
    await drawn();
    const page = await drawsAccount(s.W);
    await start(page);
    s.tells(`of ${A}+`);
    await drawn();
    s.W.who = null;
    await s.asked(request).reply({ ok: true });
    await drawn();
    isForgotten(s);
    assert.equal(localStorage.getItem('terminus.account'), '');
  });

test('a sign-out that is lost still forgets the account here, and does not say that nobody is signed in', async () => {
  const s = await signedIn();
  s.W.page.dom.signOut();
  await drawn();
  await s.asked(OUT).fails();
  await drawn();
  isForgotten(s);
  assert.equal(localStorage.getItem('terminus.account'), `of ${A}+`);
});

const NOBODY = () => Response.json({ error: 'sign in' }, { status: 401 });
const reads = {
  'an arrival board': ['app/buses.js', '/api/arrivals', (buses) => buses.loadBoard('PGP')],
  'the stop signs': ['app/buses.js', '/api/me/stops', (buses) => buses.loadSigns(['PGP'])],
};
async function asks(s, [file, path, start]) {
  const module = await s.W.page.load(file);
  start(module).catch(() => {});
  await drawn();
  const one = s.asked(['GET', path]);
  assert.ok(one, `${path} was asked`);
  return one;
}

for (const [name, what] of Object.entries(reads)) {
  test(`${name} asked for by an account that has left and answered 401 leaves the new account alone`, async () => {
    const s = await signedIn();
    const one = await asks(s, what);
    await s.becomesB();
    await one.reply(NOBODY());
    await drawn();
    isUntouched(s);
    assert.deepEqual(s.W.left, []);
  });

  test(`${name} answered 401 for the account still here signs it out`, async () => {
    const s = await signedIn();
    const one = await asks(s, what);
    s.W.who = null;
    await one.reply(NOBODY());
    await drawn();
    assert.equal(localStorage.getItem('added-places'), null);
    assert.equal(localStorage.getItem('terminus.account'), '');
    assert.equal(s.seen.unsubscribed, 1);
    assert.deepEqual(s.W.left, ['/account/?next=/app/']);
  });
}

test('an account that arrives while a session that ended is cleared away keeps its reminders and its page', async () => {
  const s = await signedIn();
  s.held.subscription = gate();
  const one = await asks(s, reads['an arrival board']);
  await one.reply(NOBODY());
  await drawn();
  assert.equal(localStorage.getItem('added-places'), null, 'the account that left is forgotten first');
  await s.becomesB();
  s.held.subscription.open();
  await pass(2_000);
  isUntouched(s);
  assert.deepEqual(s.W.left, []);
});

for (const [isStale, isFull] of [
  [false, false],
  [false, true],
  [true, false],
  [true, true],
])
  test(`a refused look for a new campus map ${isStale ? 'from the account before leaves the next one signed in' : 'signs out the account that asked'}${isFull ? ', with storage full' : ''}`, async () => {
    const { W, seen, becomesB, asked } = await signedIn();
    const kept = Response.json({ stops: [] }, { headers: { 'x-terminus-cached': '1' } });
    await (await W.caches.open('map-v1')).put(`${ORIGIN}/api/campus`, kept);
    if (isFull) {
      W.fillsStorage();
      await W.changesAccount(A);
      await W.lands(off());
    }
    await W.fetch('/api/campus');
    await drawn();
    const look = asked(['GET', '/api/campus']);
    if (isStale) {
      await W.changesAccount(B);
      await becomesB();
      await W.lands(off());
    }
    await look.reply(new Response('{}', { status: 401 }));
    await drawn();
    assert.equal(localStorage.getItem('terminus.account'), isStale ? `of ${B}+` : '');
    assert.equal(seen.unsubscribed, isStale ? 0 : 1);
    assert.deepEqual(W.left, isStale ? [] : ['/account/?next=/app/']);
    if (!isFull) assert.equal(Boolean(await W.kept('/api/me')), isStale);
  });

for (const answer of ['told', 'refused', 'offline'])
  test(`a launch that finds nobody signed in starts again when another tab signs in before it has left: ${answer} who it is`, async () => {
    setNow(NINE);
    const W = world();
    W.isTagged = true;
    W.holdsMe = true;
    await W.open();
    const lookup = gate();
    let reloads = 0;
    Object.defineProperty(location, 'reload', { value: () => reloads++, configurable: true });
    navigator.serviceWorker.getRegistration = async () => void (await lookup.opened);
    for (const x of W.waiting('/api/me')) await x.reply(new Response('{}', { status: 401 }));
    await drawn();
    W.holdsMe = answer !== 'told';
    W.who = B;
    localStorage.setItem('terminus.account', `of ${B}+`);
    dispatchEvent(Object.assign(new Event('storage'), { key: 'terminus.account', newValue: `of ${B}+` }));
    await drawn();
    for (const x of W.waiting('/api/me')) await (answer === 'refused' ? x.reply(new Response('{}', { status: 503 })) : x.fails());
    lookup.open();
    await pass(2_000);
    assert.deepEqual([W.left, reloads > 0], [[], true]);
  });
