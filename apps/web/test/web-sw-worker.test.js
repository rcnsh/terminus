import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { read } from './_web.mjs';
import { shellHash, shellHashes, shellPaths } from '../../api/scripts/deploy/shell.mjs';

const ORIGIN = 'https://terminus.example';
const SOURCE = read('sw.js');
const SPEED = 100;

const keyOf = (req) => (typeof req === 'string' ? new URL(req, ORIGIN).href : req.url);

const said = (req, name) => (typeof req === 'string' ? null : req.headers.get(name));

function memoryCache() {
  const kept = new Map();
  const asked = new Map();
  return {
    kept,
    async match(req, opts = {}) {
      const at = keyOf(req);
      const res = kept.get(opts.ignoreSearch ? [...kept.keys()].find((x) => x.split('?')[0] === at.split('?')[0]) : at);
      if (
        res &&
        !opts.ignoreVary &&
        /accept-language/i.test(res.headers.get('vary') ?? '') &&
        said(req, 'accept-language') !== asked.get(keyOf(req))
      )
        return undefined;
      return res?.clone();
    },
    async put(req, res) {
      kept.set(keyOf(req), res.clone());
      asked.set(keyOf(req), said(req, 'accept-language'));
    },
    async delete(req) {
      return kept.delete(keyOf(req));
    },
    async keys() {
      return [...kept.keys()].map((u) => new Request(u));
    },
  };
}

const SHIPPED = { id: 'one', hashes: shellHashes().split(' ') };

function worker({
  fetch = () => Promise.reject(new TypeError('offline')),
  language = 'en-SG',
  globals = {},
  shell = SHIPPED,
  stores = new Map(),
  windows = [],
} = {}) {
  const listeners = {};
  const caches = {
    async open(name) {
      if (!stores.has(name)) stores.set(name, memoryCache());
      return stores.get(name);
    },
    async delete(name) {
      return stores.delete(name);
    },
    async has(name) {
      return stores.has(name);
    },
    async keys() {
      return [...stores.keys()];
    },
    async match(req) {
      for (const c of stores.values()) {
        const hit = await c.match(req);
        if (hit) return hit;
      }
      return undefined;
    },
  };
  const shown = [];
  const self = {
    registration: { showNotification: async (_, options) => void shown.push(options) },
    location: new URL(`${ORIGIN}/sw.js`),
    navigator: { language, onLine: true },
    terminusShell: shell,
    addEventListener: (type, f) => {
      listeners[type] = f;
    },
    skipWaiting: async () => {},
    clients: {
      claim: async () => {},
      matchAll: async () => windows,
      get: async (id) => windows.find((w) => w.id === id),
      openWindow: async () => null,
    },
  };
  const ctx = {
    self,
    caches,
    fetch,
    navigator: self.navigator,
    Request,
    Response,
    Headers,
    URL,
    URLSearchParams,
    AbortSignal,
    crypto,
    setTimeout: (f, ms, ...args) => setTimeout(f, ms / SPEED, ...args),
    clearTimeout,
    ...globals,
  };
  vm.createContext(ctx);
  vm.runInContext(SOURCE, ctx);
  const dispatch = (path, { from = '', opens = '', navigate = false, ...init } = {}) => {
    let responded = null;
    const waits = [];
    const request = new Request(new URL(path, ORIGIN), init);
    if (navigate) Object.defineProperty(request, 'mode', { value: 'navigate' });
    listeners.fetch({
      request,
      clientId: from,
      resultingClientId: opens,
      respondWith: (p) => {
        responded = Promise.resolve(p);
      },
      waitUntil: (p) => waits.push(p),
    });
    return { responded, waits };
  };
  const run = async (type, more = {}) => {
    const waits = [];
    listeners[type]({ ...more, waitUntil: (p) => waits.push(p) });
    await Promise.all(waits);
  };
  return { ctx, caches, stores, shown, listeners, dispatch, run, get: (name) => vm.runInContext(name, ctx) };
}

const json = (body, init = {}) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' }, ...init });
function within(p, ms = 2_000) {
  let timer;
  const late = new Promise((_, fail) => {
    timer = setTimeout(fail, ms, new Error('no answer'));
  });
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
}
function held() {
  const { promise, resolve: release } = Promise.withResolvers();
  return { promise, release };
}

test('each address gets its way of fetching, and the live ones are left alone', () => {
  const w = worker({ fetch: () => Promise.resolve(new Response('')) });
  const calls = [];
  for (const name of ['networkFirst', 'cacheFirst', 'shellFile', 'appPage', 'tiles', 'networkThenKept', 'campusKept']) {
    w.ctx[name] = (req, arg) => {
      calls.push([name, typeof arg === 'string' ? arg : null]);
      return new Response('');
    };
  }
  const way = (path, init) => {
    calls.length = 0;
    const { responded } = w.dispatch(path, init);
    return responded ? (calls[0] ?? ['fetch']) : null;
  };
  const cases = [
    ['/api/me', ['networkFirst', null]],
    ['/api/me/next?lat=1.3&lon=103.7&h12=1', ['networkFirst', null]],
    ['/api/me/day', ['networkFirst', null]],
    ['/app/', null],
    ['/app/app.js', ['shellFile', '/app/app.js']],
    ['/assets/zh.js', ['shellFile', '/assets/zh.js']],
    ['/vendor/preact-10.29.8/preact.mjs', ['shellFile', '/vendor/preact-10.29.8/preact.mjs']],
    ['/vendor/maplibre-gl@6.11.2/maplibre-gl.js', ['cacheFirst', null]],
    ['/map/fonts/Noto%20Sans%20Regular/0-255.pbf', ['cacheFirst', null]],
    ['/map/sprites/v4/light.png', ['cacheFirst', null]],
    ['/map/campus.pmtiles', ['tiles', null]],
    ['/app/map.js', ['shellFile', '/app/map.js']],
    ['/account/settings.js', ['shellFile', '/account/settings.js']],
    ['/api/campus', ['campusKept', null]],
    ['/map/style.json', ['networkThenKept', null]],
    ['/api/arrivals?stop=COM3', null],
    ['/api/buses?svc=A1', null],
    ['/api/me/nearby', null],
    ['/api/line?svc=D1', null],
    ['/account/app.js', null],
    ['https://elsewhere.example/app/app.js', null],
  ];
  for (const [path, expected] of cases) assert.deepEqual(way(path), expected, path);
  assert.deepEqual(way('/app/?url=x', { navigate: true }), ['appPage', null]);
  assert.equal(way('/api/me/next', { method: 'POST', body: '{}' }), null);
  assert.deepEqual(way('/api/auth/logout', { method: 'POST' }), ['fetch']);
  assert.equal(way('/api/auth/logout'), null);
});

test('soonest: the network when it answers in time, else the kept copy, else the network after all', async () => {
  const { ctx } = worker();
  const wait = 20;
  const event = () => ({
    waits: [],
    waitUntil(p) {
      this.waits.push(p);
    },
  });
  const copy = async () => new Response('kept');
  const none = async () => undefined;
  const text = async (p) => (await p).text();

  assert.equal(await text(ctx.soonest(Promise.resolve(new Response('net')), copy, event(), wait)), 'net');
  const e = event();
  assert.equal(await text(ctx.soonest(new Promise(() => {}), copy, e, wait)), 'kept');
  assert.equal(e.waits.length, 1);
  const slowNet = held();
  const noneThenNet = async () => {
    slowNet.release(new Response('net'));
    return undefined;
  };
  assert.equal(await text(ctx.soonest(slowNet.promise, noneThenNet, event(), wait)), 'net');
  const started = Date.now();
  assert.equal(await text(ctx.soonest(Promise.reject(new TypeError('offline')), copy, event(), 5_000)), 'kept');
  assert.ok(Date.now() - started < 1_000);
  await assert.rejects(ctx.soonest(Promise.reject(new TypeError('offline')), none, event(), wait), { message: 'offline' });
  const noCopyOfTheirs = async () => null;
  await assert.rejects(ctx.soonest(Promise.reject(new TypeError('offline')), noCopyOfTheirs, event(), wait), { message: 'offline' });
  const lateNet = held();
  const nullThenNet = async () => {
    lateNet.release(new Response('late'));
    return null;
  };
  assert.equal(await text(ctx.soonest(lateNet.promise, nullThenNet, event(), wait)), 'late');
});

test('/api/me/next: kept with when it was fetched, and served after SLOW_MS when the network hangs', async () => {
  let answer = () => Promise.resolve(json({ label: 'fresh' }));
  const w = worker({ fetch: (req) => answer(req) });
  const zh = { headers: { 'accept-language': 'zh-Hans' } };
  const before = Date.now();
  const first = await w.dispatch('/api/me/next?lat=1.3&lon=103.7', zh).responded;
  assert.equal((await first.json()).label, 'fresh');
  assert.equal(first.headers.get('x-terminus-cached'), null, 'the live reply is not marked');

  const hang = held();
  answer = () => hang.promise;
  const started = Date.now();
  const { responded, waits } = w.dispatch('/api/me/next?lat=1.31&lon=103.71', zh);
  const res = await within(responded);
  const took = (Date.now() - started) * SPEED;
  assert.ok(took >= w.get('SLOW_MS') * 0.9, `waited ${took} ms (scaled)`);
  assert.equal((await res.json()).label, 'fresh');
  const at = Number(res.headers.get('x-terminus-cached'));
  assert.ok(at >= before && at <= Date.now(), 'marked with when it was fetched');
  hang.release(json({ label: 'late' }));
  await within(Promise.all(waits));
  answer = () => Promise.reject(new TypeError('offline'));
  assert.equal((await (await w.dispatch('/api/me/next', zh).responded).json()).label, 'late');
});

test('/api/me/day: a list asked for first and answered last, by another tab, never replaces the newer kept one', async () => {
  let now = 1_000_000;
  const clock = class extends Date {
    static now() {
      return now;
    }
  };
  const first = held();
  const answers = [first.promise, Promise.resolve(json({ list: 'newer' })), Promise.resolve(json({ list: 'newest' }))];
  const w = worker({ fetch: () => answers.shift() ?? Promise.reject(new TypeError('offline')), globals: { Date: clock } });
  const older = w.dispatch('/api/me/day');
  await new Promise((ok) => setImmediate(ok));
  now += 1_000;
  await w.dispatch('/api/me/day').responded;
  now += 1_000;
  first.release(json({ list: 'older' }));
  assert.equal((await (await within(older.responded)).json()).list, 'older', 'its own tab still gets it');
  const kept = await w.dispatch('/api/me/day').responded.then(() => w.caches.match(`${ORIGIN}/api/me/day`));
  assert.equal((await kept.json()).list, 'newest');
  const copy = await w.dispatch('/api/me/day').responded;
  assert.equal(Number(copy.headers.get('x-terminus-asked')), 1_002_000, 'the copy says when it was asked for');
});

test('/api/me/day: the kept list is the newer of two, whichever came last; a clock moved back does not stop it for good', async () => {
  let now = 5_000_000;
  const clock = class extends Date {
    static now() {
      return now;
    }
  };
  const slow = held();
  const answers = [slow.promise, Promise.resolve(json({ list: 'newer' }))];
  const w = worker({ fetch: () => answers.shift(), globals: { Date: clock } });
  const keptList = async () => (await (await w.caches.match(`${ORIGIN}/api/me/day`)).json()).list;
  const older = w.dispatch('/api/me/day');
  await new Promise((ok) => setImmediate(ok));
  now += 1_000;
  await w.dispatch('/api/me/day').responded;
  slow.release(json({ list: 'older' }));
  await within(older.responded);
  assert.equal(await keptList(), 'newer');
  now -= 3_600_000;
  answers.push(Promise.resolve(json({ list: 'after the clock moved' })));
  await w.dispatch('/api/me/day').responded;
  assert.equal(await keptList(), 'after the clock moved');
  answers.push(Promise.resolve(json({ list: 'asked long before' })));
  await asks(w, '/api/me/day', 1_000);
  assert.equal(await keptList(), 'asked long before');
});

const mark = async (w) => (await w.caches.match(`${ORIGIN}/whose`))?.text();
const sgtToday = () => new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10);
const tapsNotGoing = async (w, trip = 'x') => {
  const whose = await w.get('markNow')();
  return () => w.run('notificationclick', { action: 'skipped', notification: { close() {}, data: { trip, whose, date: sgtToday() } } });
};
const press = (w, path, body, lang = 'en') =>
  w.dispatch(path, { method: 'POST', body: JSON.stringify(body), headers: { 'accept-language': lang, 'content-type': 'application/json' } })
    .responded;
const keptCards = async (w) => {
  const data = await w.caches.open(w.get('DATA'));
  const urls = (await data.keys()).map((x) => x.url).filter((x) => x.includes('/api/me/next'));
  return Object.fromEntries(
    await Promise.all(urls.map(async (url) => [url.replace(`${ORIGIN}/api/me/next`, ''), (await (await data.match(url)).json()).label])),
  );
};

test('the answer to a press is kept as the card it is for: the plan, a favourite or a stop', async () => {
  const w = worker({ fetch: async (req) => json({ label: `${new URL(req.url).pathname} ${(await req.clone().json()).trip}` }) });
  await press(w, '/api/me/signal?h12=1', { kind: 'away', trip: '4:600:UTOWN' });
  await press(w, '/api/me/step', { trip: 'place:home', to: null });
  await press(w, '/api/me/step', { trip: 'to:COM3', to: null });
  assert.deepEqual(await keptCards(w), {
    '?h12=1&lang=en': '/api/me/signal 4:600:UTOWN',
    '?place=home&lang=en': '/api/me/step place:home',
    '?to=COM3&lang=en': '/api/me/step to:COM3',
  });
});

test('a card kept in the other language goes once a press is answered, and a favourite’s stays', async () => {
  const w = worker({ fetch: () => Promise.resolve(json({ label: 'card' })) });
  const ask = (path, lang) => w.dispatch(path, { headers: { 'accept-language': lang } }).responded;
  await ask('/api/me/next', 'zh');
  await ask('/api/me/next?place=home', 'zh');
  await press(w, '/api/me/signal', { kind: 'back', trip: 'day' });
  assert.deepEqual(Object.keys(await keptCards(w)).sort(), ['?lang=en', '?place=home&lang=zh']);
});

test('a card asked for before the answer to a press is not kept after it, however late it lands', async () => {
  let now = 1_000_000;
  const clock = class extends Date {
    static now() {
      return now;
    }
  };
  const slow = held();
  const w = worker({
    fetch: (req) => (req.method === 'GET' ? slow.promise : Promise.resolve(json({ label: 'pressed' }))),
    globals: { Date: clock },
  });
  const early = w.dispatch('/api/me/next', { headers: { 'accept-language': 'en' } });
  await new Promise((ok) => setImmediate(ok));
  now += 45_000;
  await press(w, '/api/me/signal', { kind: 'back', trip: 'day' });
  slow.release(json({ label: 'from before' }));
  await within(early.responded);
  await Promise.all(early.waits);
  assert.deepEqual(await keptCards(w), { '?lang=en': 'pressed' });
});

test('an answer to a press that is refused, breaks off or overtakes a later one is passed on and not kept', async () => {
  const broken = () => new Response(new ReadableStream({ start: (c) => c.error(new TypeError('cut off')) }), { status: 200 });
  const first = held();
  const answers = [Promise.resolve(json({ label: 'refused' }, { status: 400 })), broken(), first.promise, json({ label: 'later' })];
  const w = worker({ fetch: async () => answers.shift() });
  assert.equal((await press(w, '/api/me/signal', { kind: 'skipped', trip: 'a' })).status, 400);
  assert.deepEqual(await keptCards(w), {});
  const cut = await press(w, '/api/me/signal', { kind: 'skipped', trip: 'a' });
  assert.equal(cut.status, 200, 'the page still learns that the server took it');
  await assert.rejects(cut.text());
  assert.deepEqual(await keptCards(w), {});
  const earlier = press(w, '/api/me/signal', { kind: 'skipped', trip: 'a' });
  await press(w, '/api/me/signal', { kind: 'skipped', trip: 'b' });
  first.release(json({ label: 'earlier' }));
  assert.equal((await (await earlier).json()).label, 'earlier');
  assert.deepEqual(await keptCards(w), { '?lang=en': 'later' });
});

test('“Not going” on a notification is kept as a press the page reads, and goes with the account', async () => {
  const told = [];
  const windows = [{ id: 'a', url: `${ORIGIN}/app/`, postMessage: (x) => told.push(x.kind) }];
  const w = worker({ fetch: () => Promise.resolve(json({})), windows });
  await w.dispatch('/api/me/day').responded;
  const before = Date.now();
  await (
    await tapsNotGoing(w, '4:840:COM3')
  )();
  const data = await w.caches.open(w.get('DATA'));
  const at = (await data.keys()).map((x) => new URL(x.url).pathname).find((x) => x.startsWith('/app/pressed/'));
  const one = await (await data.match(at)).json();
  assert.ok(one.n >= before && at === `/app/pressed/${one.n}`);
  assert.deepEqual(
    { ...one, n: 0, date: '' },
    { n: 0, known: null, isBack: false, isAll: false, keys: ['4:840:COM3'], rows: [], order: [], date: '', whose: await mark(w) },
  );
  assert.match(one.date, /^\d{4}-\d\d-\d\d$/);
  assert.deepEqual(told, ['refresh']);
  await w.dispatch('/api/auth/logout', { method: 'POST' }).responded;
  assert.equal(await w.caches.match(`${ORIGIN}${at}`), undefined);
});

const asA = {
  '/api/me/next': {},
  '/api/me/day': {},
  '/api/me': {},
  '/api/me/signal': { method: 'POST', body: '{"kind":"skipped","trip":"x"}' },
};
for (const [path, init] of Object.entries(asA))
  for (const isUpdated of [false, true])
    test(`${path} asked by one account, the account changed through ${isUpdated ? 'an updated' : 'the same'} worker, answered after: not kept`, async () => {
      const stores = new Map();
      const late = held();
      const old = worker({ stores, fetch: () => late.promise });
      const now = isUpdated ? worker({ stores, fetch: async () => json({}) }) : old;
      if (!isUpdated) {
        const waiting = [late.promise, Promise.resolve(json({}))];
        old.ctx.fetch = () => waiting.shift();
      }
      const asked = old.dispatch(path, init);
      await new Promise((ok) => setTimeout(ok, 5));
      await now.dispatch('/api/pair/web', { method: 'POST' }).responded;
      late.release(json({ accountTag: 'A', label: 'of A' }));
      assert.equal((await (await within(asked.responded)).json()).label, 'of A');
      await Promise.all(asked.waits);
      const data = await now.caches.open(now.get('DATA'));
      assert.deepEqual(await data.keys(), []);
    });

test('“Not going” on a notification, the account changed through an updated worker before its answer: not kept', async () => {
  const stores = new Map();
  const late = held();
  const old = worker({ stores, fetch: () => late.promise });
  const now = worker({ stores, fetch: async () => json({}) });
  const tapped = (await tapsNotGoing(old))();
  await new Promise((ok) => setTimeout(ok, 5));
  await now.dispatch('/api/pair/web', { method: 'POST' }).responded;
  late.release(json({}));
  await tapped;
  assert.deepEqual(await (await now.caches.open(now.get('DATA'))).keys(), []);
});

const CARD_OF_A = { label: 'GEA1000', card: { glance: 'Leave in 8 min', actions: [{ id: 'skipped', trip: 'gea', label: 'Not going' }] } };
for (const [when, between, isSent] of [
  ['the same account', async () => {}, true],
  ['another account since', (w) => w.dispatch('/api/pair/web', { method: 'POST' }).responded, false],
  ['no account since', (w) => w.dispatch('/api/auth/logout', { method: 'POST' }).responded, false],
  ['shown by an earlier version', (w) => delete w.shown[0].data.whose, false],
  ['shown before notifications kept their day', (w) => delete w.shown[0].data.date, false],
  ['storage full since, and another account', (w) => refuses(w, FULL) && w.dispatch('/api/pair/web', { method: 'POST' }).responded, false],
])
  test(`“Not going” on a notification, ${when}: ${isSent ? 'sent' : 'nothing is sent or kept, and the app opens'}`, async () => {
    const sent = [];
    const opens = [];
    const w = worker({
      fetch: async (req, init) => {
        if (typeof req === 'string' && init.method === 'POST') sent.push(JSON.parse(init.body).trip);
        return json(CARD_OF_A);
      },
    });
    w.ctx.self.clients.openWindow = async (url) => void opens.push(url);
    await w.run('push', { data: null });
    const [{ actions, data }] = w.shown;
    assert.deepEqual([actions[0].title, data.trip], ['Not going', 'gea']);
    await between(w);
    await w.run('notificationclick', { action: 'skipped', notification: { close() {}, data: w.shown[0].data } });
    assert.deepEqual([sent, opens], isSent ? [['gea'], []] : [[], ['/app/']]);
    const kept = await (await w.caches.open(w.get('DATA'))).keys();
    assert.equal(kept.length, isSent ? 1 : 0);
  });

for (const [when, laterMs, isSent] of [
  ['a minute before midnight in Singapore', 58 * 60_000, true],
  ['a minute after it', 60 * 60_000, false],
  ['a week later, on the same weekday', 7 * 86_400_000, false],
])
  test(`“Not going” on a notification from 23:01, pressed ${when}: ${isSent ? 'sent' : 'the app opens instead'}`, async () => {
    let now = Date.parse('2026-08-27T15:01:00Z');
    const clock = class extends Date {
      constructor(...given) {
        super(...(given.length ? given : [now]));
      }
      static now() {
        return now;
      }
    };
    const sent = [];
    const opens = [];
    const w = worker({
      fetch: async (req, init) => {
        if (init?.method === 'POST') sent.push(JSON.parse(init.body).trip);
        return json(CARD_OF_A);
      },
      globals: { Date: clock },
    });
    w.ctx.self.clients.openWindow = async (url) => void opens.push(url);
    await w.run('push', { data: null });
    now += laterMs;
    await w.run('notificationclick', { action: 'skipped', notification: { close() {}, data: w.shown[0].data } });
    assert.deepEqual([sent, opens], isSent ? [['gea'], []] : [[], ['/app/']]);
  });

for (const heading of [null, 'Next class · GEA1000 @ UTown'])
  test(`a notification for a trip that has arrived names the place once: heading ${heading}`, async () => {
    const dest = { label: 'GEA1000 @ UTown' };
    const w = worker({ fetch: async () => json({ label: 'In GEA1000', arrived: true, dest, card: { heading, phase: 'arrived' } }) });
    await w.run('push', { data: null });
    assert.equal(w.shown[0].body, 'GEA1000 @ UTown');
  });

test('a nudge says whose it is: its card is asked for, and “Not going” sent, in that account’s name', async () => {
  const named = [];
  const w = worker({
    fetch: async (req, init) => {
      named.push([init.method ?? 'GET', init.headers['x-terminus-account']]);
      return json(CARD_OF_A);
    },
  });
  await w.run('push', { data: { json: () => ({ kind: 'card', urgent: true, account: 'whose' }) } });
  await w.run('notificationclick', { action: 'skipped', notification: { close() {}, data: w.shown[0].data } });
  assert.deepEqual(named, [
    ['GET', 'whose'],
    ['POST', 'whose'],
  ]);
});

test('a nudge for an account the browser has left shows no card of the one it is on now', async () => {
  const w = worker({ fetch: async () => new Response('{"otherAccount":true}', { status: 412 }) });
  await w.run('push', { data: { json: () => ({ kind: 'card', urgent: true, account: 'left' }) } });
  assert.deepEqual(
    w.shown.map(({ body, actions }) => [body, actions]),
    [['Your trip has changed. Open terminus to see it.', undefined]],
  );
});

for (const [name, language, cookieStore, zh] of [
  ['the language chosen, not the browser’s', 'en-SG', { get: async () => ({ value: 'zh' }) }, true],
  ['English when chosen in a Chinese browser', 'zh-CN', { get: async () => ({ value: 'en' }) }, false],
  ['the browser’s with none chosen', 'zh-CN', { get: async () => null }, true],
  ['the browser’s where cookies cannot be read', 'zh-CN', undefined, true],
])
  test(`the semester reminder and the plain nudge are in ${name}`, async () => {
    const w = worker({ language });
    w.ctx.self.cookieStore = cookieStore;
    const words = { title: 'New semester', body: 'Import it', zhTitle: '新学期', zhBody: '请导入' };
    await w.run('push', { data: { json: () => ({ kind: 'term', ...words }) } });
    await w.run('push', { data: { json: () => ({ kind: 'card' }) } });
    assert.deepEqual(
      w.shown.map(({ body }) => body),
      zh ? ['请导入', '你的行程有变化。打开 terminus 查看。'] : ['Import it', 'Your trip has changed. Open terminus to see it.'],
    );
  });

test('a copy kept under another account’s mark is never an answer, even one written after the change', async () => {
  let isDown = false;
  const w = worker({ fetch: () => (isDown ? Promise.reject(new TypeError('offline')) : Promise.resolve(json({ list: 1 }))) });
  await w.dispatch('/api/me/day').responded;
  isDown = true;
  assert.equal((await (await w.dispatch('/api/me/day').responded).json()).list, 1);
  const state = await w.caches.open('state-v1');
  await state.put(`${ORIGIN}/whose`, new Response('another'));
  await assert.rejects(w.dispatch('/api/me/day').responded);
});

const refuses = (w, cannot) => {
  const quota = async () => {
    throw new DOMException('Quota exceeded.', 'QuotaExceededError');
  };
  const { open, delete: drop } = w.caches;
  w.caches.open = async (name) => {
    const cache = await open(name);
    return { ...cache, put: quota, delete: cannot.has('delete a file') ? quota : cache.delete };
  };
  if (cannot.has('delete a cache')) w.caches.delete = quota;
  return () => Object.assign(w.caches, { open, delete: drop });
};
const FULL = new Set();
const NO_DELETES = new Set(['delete a file', 'delete a cache']);
const LISTS = ['/api/me', '/api/me/day', '/api/me/next'];
const holdsA = async ({ replies, told = [], stores }) => {
  const w = worker({
    stores,
    fetch: async (req) => {
      const reply = replies[new URL(req.url ?? req, ORIGIN).pathname] ?? { of: 'A' };
      return reply instanceof Response ? reply.clone() : json(reply);
    },
    windows: [{ id: 'a', url: `${ORIGIN}/app/`, postMessage: (x) => told.push(structuredClone(x)) }],
  });
  for (const path of LISTS) await w.dispatch(path).responded;
  await (
    await tapsNotGoing(w)
  )();
  assert.equal((await (await w.caches.open(w.get('DATA'))).keys()).length, 4);
  told.length = 0;
  return w;
};
const isKept = async (w, path) => {
  w.ctx.fetch = () => Promise.reject(new TypeError('offline'));
  return w.dispatch(path).responded.then(
    () => true,
    () => false,
  );
};

for (const [method, path] of [
  ['POST', '/api/auth/logout'],
  ['POST', '/api/pair/web'],
  ['POST', '/api/auth/anon/web'],
  ['DELETE', '/api/me'],
])
  for (const [how, cannot] of [
    ['full', FULL],
    ['full, and nothing can be deleted', NO_DELETES],
  ])
    test(`storage is ${how}, ${method} ${path}: its answer arrives, the pages are told and nothing of the earlier account is read`, async () => {
      const told = [];
      const w = await holdsA({ replies: { [path]: { done: path } }, told });
      refuses(w, cannot);
      assert.deepEqual(await (await w.dispatch(path, { method }).responded).json(), { done: path });
      assert.deepEqual(told, [{ kind: 'account' }]);
      if (cannot === FULL) assert.deepEqual([w.stores.has(w.get('DATA')), await mark(w)], [false, undefined]);
      for (const list of LISTS) assert.equal(await isKept(w, list), false, list);
    });

test('a mark that could be neither renewed nor deleted is replaced as soon as storage has room, and its copies stay unread', async () => {
  const w = await holdsA({ replies: {} });
  const before = await mark(w);
  const restore = refuses(w, NO_DELETES);
  await w.dispatch('/api/auth/logout', { method: 'POST' }).responded;
  assert.equal(await mark(w), before);
  restore();
  w.ctx.fetch = async () => json({ of: 'B' });
  await w.dispatch('/api/me/day').responded;
  assert.notEqual(await mark(w), before);
  assert.equal(await isKept(w, '/api/me/day'), true);
  assert.equal(await isKept(w, '/api/me/next'), false);
});

test('storage is full and the session has ended: the 401 is passed on, not hidden by the kept copy', async () => {
  const w = await holdsA({ replies: {} });
  refuses(w, FULL);
  w.ctx.fetch = async () => json({}, { status: 401 });
  for (const path of LISTS) assert.equal((await w.dispatch(path).responded).status, 401, path);
  assert.equal(w.stores.has(w.get('DATA')), false);
});

test('storage is full and /api/campus gives a 401 behind the kept copy: the pages hear of it', async () => {
  const told = [];
  const w = await holdsA({ replies: {}, told });
  await (await w.caches.open(w.get('MAP'))).put('/api/campus', json({}, { headers: { 'x-terminus-cached': '1' } }));
  refuses(w, FULL);
  w.ctx.fetch = async () => json({}, { status: 401 });
  const { responded, waits } = w.dispatch('/api/campus');
  await responded;
  await Promise.all(waits);
  assert.deepEqual(told, [{ kind: 'campus', status: 401 }]);
  assert.equal(w.stores.has(w.get('DATA')), false);
});

const TAGGED = (accountTag) => ({ '/api/me': { accountTag } });
const as = (accountTag) => ({ headers: { 'x-terminus-account': accountTag } });
const REFUSED = json({ otherAccount: true }, { status: 412 });
const ownedBy = async (tag, { told = [] } = {}) => {
  const replies = TAGGED(tag);
  const w = worker({
    fetch: async (req) => {
      const reply = replies[new URL(req.url).pathname] ?? { of: tag };
      return reply instanceof Response ? reply.clone() : json(reply);
    },
    windows: [{ id: 'a', url: `${ORIGIN}/app/`, postMessage: (x) => told.push(structuredClone(x)) }],
  });
  for (const path of LISTS) await w.dispatch(path, path === '/api/me' ? {} : as(tag)).responded;
  told.length = 0;
  return { w, replies, told };
};

for (const isFull of [false, true])
  test(`/api/me names another account${isFull ? ' with storage full' : ''}: that answer is passed on${isFull ? '' : ' and kept'}, and nothing of the earlier account is`, async () => {
    const { w, replies, told } = await ownedBy('A');
    if (isFull) refuses(w, FULL);
    Object.assign(replies, TAGGED('B'));
    assert.equal((await (await w.dispatch('/api/me').responded).json()).accountTag, 'B');
    assert.deepEqual(told, [{ kind: 'account', isHeard: false }]);
    assert.equal(await isKept(w, '/api/me/day'), false);
    assert.equal(await isKept(w, '/api/me'), !isFull);
  });

test('a network’s sign-in page in place of /api/me is passed on, and everything stays kept', async () => {
  const { w, replies, told } = await ownedBy('A');
  replies['/api/me'] = new Response('<html></html>');
  assert.equal(await (await w.dispatch('/api/me').responded).text(), '<html></html>');
  assert.deepEqual(told, []);
  for (const path of ['/api/me/day', '/api/me/next']) assert.equal(await isKept(w, path), true, path);
  assert.equal((await (await w.dispatch('/api/me').responded).json()).accountTag, 'A');
});

test('two tabs find another account at once: the pages are told once, and what is kept is the other account’s', async () => {
  const { w, replies, told } = await ownedBy('A');
  Object.assign(replies, TAGGED('B'));
  await Promise.all([w.dispatch('/api/me').responded, w.dispatch('/api/me').responded]);
  assert.equal(told.length, 1);
  assert.equal(await isKept(w, '/api/me'), true);
  assert.equal(await isKept(w, '/api/me/day'), false);
});

test('/api/me names the same account with something else changed: everything stays kept', async () => {
  const { w, replies, told } = await ownedBy('A');
  const before = await mark(w);
  replies['/api/me'] = { accountTag: 'A', devices: 2 };
  await w.dispatch('/api/me').responded;
  assert.deepEqual([told, await mark(w)], [[], before]);
  assert.equal(await isKept(w, '/api/me/day'), true);
});

for (const [what, path, init] of [
  ['a read', '/api/me/next', {}],
  ['a press', '/api/me/signal', { method: 'POST', body: '{"kind":"skipped","trip":"x"}' }],
])
  test(`${what} refused for the kept account forgets it and tells the pages; one for an account left before does not`, async () => {
    const { w, replies, told } = await ownedBy('A');
    replies[path] = REFUSED;
    assert.equal((await w.dispatch(path, { ...init, ...as('left before') }).responded).status, 412);
    assert.deepEqual(told, []);
    assert.equal((await w.dispatch(path, { ...init, ...as('A') }).responded).status, 412);
    assert.deepEqual(told, [{ kind: 'account', isHeard: false }]);
    for (const list of LISTS) assert.equal(await isKept(w, list), false, list);
  });

test('a kept answer is given to its own account and to a page that names nobody, never to another', async () => {
  const { w } = await ownedBy('A');
  w.ctx.fetch = () => Promise.reject(new TypeError('offline'));
  const copy = await w.dispatch('/api/me/day', as('A')).responded;
  assert.equal(copy.headers.get('x-terminus-account'), 'A');
  assert.equal((await w.dispatch('/api/me/day').responded).status, 200);
  await assert.rejects(w.dispatch('/api/me/day', as('B')).responded);
});

const of = (tag, body = { of: tag }) => json(body, { headers: { 'x-terminus-account': tag } });
const asks = (w, path, asked, headers = {}) => w.dispatch(path, { headers: { 'x-terminus-asked': String(asked), ...headers } }).responded;
const keptOf = async (w) =>
  Object.fromEntries(
    [...(w.stores.get(w.get('DATA'))?.kept ?? [])].map(([url, res]) => [new URL(url).pathname, res.headers.get('x-terminus-account')]),
  );

test('a list that says whose it is, asked for by a page that names nobody, is kept as theirs however long before /api/me', async () => {
  const w = worker({ fetch: async (req) => (req.url.endsWith('/day') ? of('A') : json({ accountTag: 'A' })) });
  await asks(w, '/api/me/day', 1_000);
  await asks(w, '/api/me', 900_000);
  assert.deepEqual(await keptOf(w), { '/api/me/day': 'A', '/api/me': 'A' });
});

test('a list that does not say whose it is goes once /api/me names an account, even one asked for in the same moment', async () => {
  const w = worker({ fetch: async (req) => json(req.url.endsWith('/day') ? { list: 1 } : { accountTag: 'A' }) });
  await asks(w, '/api/me/day', 1_000);
  await asks(w, '/api/me', 1_001);
  assert.deepEqual(await keptOf(w), { '/api/me': 'A' });
  await asks(w, '/api/me/day', 1_002);
  assert.deepEqual(await keptOf(w), { '/api/me': 'A' }, 'nor is it kept beside what is known');
});

for (const [name, order] of [
  ['before', ['/api/me/day', '/api/me']],
  ['after', ['/api/me', '/api/me/day']],
])
  test(`an early list of A that lands ${name} /api/me names B: only what is B’s stays`, async () => {
    const late = { '/api/me/day': held(), '/api/me': held() };
    const told = [];
    const w = worker({
      fetch: (req) => late[new URL(req.url).pathname].promise,
      windows: [{ id: 'a', url: `${ORIGIN}/app/`, postMessage: (x) => told.push(x) }],
    });
    const answers = { '/api/me/day': asks(w, '/api/me/day', 1_000), '/api/me': asks(w, '/api/me', 1_001) };
    for (const path of order) {
      late[path].release(path === '/api/me' ? json({ accountTag: 'B' }) : of('A'));
      await answers[path];
    }
    assert.deepEqual(await keptOf(w), { '/api/me': 'B' });
    assert.equal(told.length, name === 'before' ? 1 : 0);
  });

test('a list of B asked for by a page that names nobody replaces everything kept of A', async () => {
  const { w, replies, told } = await ownedBy('A');
  replies['/api/me/day'] = of('B');
  await w.dispatch('/api/me/day').responded;
  assert.deepEqual(await keptOf(w), { '/api/me/day': 'B' });
  assert.deepEqual(told, [{ kind: 'account', isHeard: false }]);
});

test('a 401 asked for before the account was confirmed leaves what is kept of it', async () => {
  const late = held();
  const w = worker({ fetch: async (req) => (req.url.endsWith('/day') ? late.promise : json({ accountTag: 'B' })) });
  const day = asks(w, '/api/me/day', 1_000);
  await asks(w, '/api/me', 1_001);
  late.release(json({}, { status: 401 }));
  assert.equal((await day).status, 401);
  assert.deepEqual(await keptOf(w), { '/api/me': 'B' });
});

test('a read looks at a fixed number of files, however many cards are kept', async () => {
  const { w } = await ownedBy('A');
  for (let i = 0; i < 20; i++) await w.dispatch(`/api/me/next?place=p${i}`, as('A')).responded;
  const data = w.stores.get(w.get('DATA'));
  let reads = 0;
  const { match } = data;
  data.match = (...args) => (reads++, match(...args));
  await asks(w, '/api/me/day', Date.now() + 60_000, as('A').headers);
  assert.ok(reads <= 2, `${reads} files read`);
});

test('storage is full and there is no mark: every request is sent and answered, and nothing is kept', async () => {
  const w = worker({ fetch: async () => json({ live: 1 }) });
  refuses(w, FULL);
  for (const path of LISTS) assert.equal((await (await w.dispatch(path).responded).json()).live, 1, path);
  const press = { method: 'POST', body: '{"kind":"skipped","trip":"x"}' };
  assert.equal((await (await w.dispatch('/api/me/signal', press).responded).json()).live, 1);
  await (
    await tapsNotGoing(w)
  )();
  assert.deepEqual(await (await w.caches.open(w.get('DATA'))).keys(), []);
});

test('an uncontrolled page that changed the account tells the worker, which forgets and tells the others', async () => {
  const told = [];
  const w = worker({
    fetch: () => Promise.resolve(json({ list: 1 })),
    windows: [{ id: 'a', url: `${ORIGIN}/app/`, postMessage: (x) => told.push(x.kind) }],
  });
  await w.dispatch('/api/me/day').responded;
  const before = await mark(w);
  await w.run('message', { data: { kind: 'account' } });
  assert.deepEqual(await (await w.caches.open(w.get('DATA'))).keys(), []);
  assert.notEqual(await mark(w), before);
  assert.deepEqual(told, ['account']);
});

test('a quick × and Undo are sent in the order they were pressed', async () => {
  const sent = [];
  const w = worker({
    fetch: async (req) => {
      sent.push((await req.clone().json()).kind);
      return json({});
    },
  });
  const slowFirst = w.caches.open;
  let isFirst = true;
  w.caches.open = async (name) => {
    if (isFirst) {
      isFirst = false;
      await new Promise((ok) => setTimeout(ok, 20));
    }
    return slowFirst(name);
  };
  await Promise.all([press(w, '/api/me/signal', { kind: 'skipped', trip: 'a' }), press(w, '/api/me/signal', { kind: 'reset', trip: 'a' })]);
  assert.deepEqual(sent, ['skipped', 'reset']);
});

test('open pages are told when the account changes, and not when that fails', async () => {
  for (const [path, answer, kinds] of [
    ['/api/auth/logout', () => json({}), ['account']],
    ['/api/pair/web', () => json({}, { status: 400 }), []],
  ]) {
    const told = [];
    const windows = [{ id: 'a', url: `${ORIGIN}/app/`, postMessage: (x) => told.push(x.kind) }];
    const w = worker({ fetch: () => Promise.resolve(answer()), windows });
    await w.dispatch(path, { method: 'POST' }).responded;
    assert.deepEqual(told, kinds, path);
  }
});

test('/api/me/next: whether timings are on is told by the live reply alone, never by the kept copy', async () => {
  let up = true;
  const said = { 'content-type': 'application/json', 'x-terminus-timings': 'on' };
  const w = worker({ fetch: () => (up ? Promise.resolve(json({ n: 1 }, { headers: said })) : Promise.reject(new TypeError('offline'))) });
  const live = w.dispatch('/api/me/next');
  assert.equal((await live.responded).headers.get('x-terminus-timings'), 'on');
  await Promise.all(live.waits);
  up = false;
  const kept = await w.dispatch('/api/me/next').responded;
  assert.ok(kept.headers.get('x-terminus-cached'));
  assert.equal(kept.headers.get('x-terminus-timings'), null);
  assert.equal(w.dispatch('/api/timings', { method: 'POST', body: '{}' }).responded, null, 'the worker leaves a batch alone');
});

test('/api/me/next: one copy per place, stop, clock and language, never one for another', async () => {
  let n = 0;
  let online = true;
  const w = worker({
    fetch: (req) => (online ? Promise.resolve(json({ n: ++n, url: req.url })) : Promise.reject(new TypeError('offline'))),
  });
  const en = { headers: { 'accept-language': 'en' } };
  await w.dispatch('/api/me/next?lat=1.3&lon=103.7&acc=10', en).responded;
  await w.dispatch('/api/me/next?to=COM3', en).responded;
  online = false;
  assert.equal((await (await w.dispatch('/api/me/next?lat=1.2&lon=103.8', en).responded).json()).n, 1);
  assert.equal((await (await w.dispatch('/api/me/next?to=COM3&lat=1', en).responded).json()).n, 2);
  await assert.rejects(w.dispatch('/api/me/next?to=UTOWN', en).responded);
  await assert.rejects(w.dispatch('/api/me/next', { headers: { 'accept-language': 'zh-Hans' } }).responded);
  await assert.rejects(w.dispatch('/api/me/next?h12=1', en).responded);
});

test('/api/me/next: a search with its own start or deadline is never kept, nor answered from a kept copy', async () => {
  let online = true;
  const w = worker({ fetch: async (req) => (online ? json({ url: new URL(req.url).search }) : Promise.reject(new TypeError('offline'))) });
  const ends = ['from=PGP', 'fromPlace=dorm', 'arriveBy=1788401700000', 'from=PGP&arriveBy=1788401700000'];
  for (const q of ends) assert.equal((await (await w.dispatch(`/api/me/next?to=COM3&${q}`).responded).json()).url, `?to=COM3&${q}`);
  assert.deepEqual(await keptCards(w), {});
  await w.dispatch('/api/me/next?to=COM3').responded;
  online = false;
  for (const q of ends) await assert.rejects(w.dispatch(`/api/me/next?to=COM3&${q}`).responded);
  assert.equal((await (await w.dispatch('/api/me/next?to=COM3').responded).json()).url, '?to=COM3');
});

test('/api/me/next: a search with its own start for another account forgets the first, and is still not kept', async () => {
  const { w, replies, told } = await ownedBy('A');
  replies['/api/me/next'] = of('B');
  await w.dispatch('/api/me/next?to=COM3&from=PGP').responded;
  assert.deepEqual(told, [{ kind: 'account', isHeard: false }]);
  assert.deepEqual(await keptCards(w), {});
  assert.equal(await isKept(w, '/api/me/day'), false);
});

test('/api/me/next: a server error gives the kept copy; a 401 empties the kept replies', async () => {
  let status = 200;
  const w = worker({ fetch: () => Promise.resolve(status === 200 ? json({ ok: 1 }) : json({ error: 'x' }, { status })) });
  await w.dispatch('/api/me/next').responded;
  status = 503;
  const res = await w.dispatch('/api/me/next').responded;
  assert.equal(res.status, 200);
  assert.ok(res.headers.get('x-terminus-cached'));
  status = 401;
  assert.equal((await w.dispatch('/api/me/next').responded).status, 401);
  assert.equal(await w.caches.has(w.get('DATA')), false);
});

test('/api/me/next: the copies stay apart on a browser whose URLSearchParams has no size (Safari before 17)', async () => {
  class OldParams extends URLSearchParams {
    get size() {
      return undefined;
    }
  }
  let n = 0;
  let online = true;
  const w = worker({
    fetch: () => (online ? Promise.resolve(json({ n: ++n })) : Promise.reject(new TypeError('offline'))),
    globals: { URLSearchParams: OldParams },
  });
  const en = { headers: { 'accept-language': 'en' } };
  await w.dispatch('/api/me/next?lat=1.3&lon=103.7', en).responded;
  await w.dispatch('/api/me/next?to=COM3', en).responded;
  online = false;
  assert.equal((await (await w.dispatch('/api/me/next?lat=1.2&lon=103.8', en).responded).json()).n, 1);
  assert.equal((await (await w.dispatch('/api/me/next?to=COM3', en).responded).json()).n, 2);
  await assert.rejects(w.dispatch('/api/me/next?h12=1', en).responded);
});

test('pairing or unpairing empties the kept replies, and a reply on its way then is not kept', async () => {
  for (const [method, path] of [
    ['POST', '/api/auth/logout'],
    ['POST', '/api/pair/web'],
    ['POST', '/api/auth/anon/web'],
    ['DELETE', '/api/me'],
  ]) {
    let hang = null;
    const w = worker({ fetch: (req) => (hang && req.url.includes('/api/me/next') ? hang.promise : Promise.resolve(json({ who: 'a' }))) });
    await w.dispatch('/api/me/next').responded;
    assert.ok(await w.caches.has(w.get('DATA')));
    hang = held();
    const { responded, waits } = w.dispatch('/api/me/next');
    await new Promise((ok) => setImmediate(ok));
    await w.dispatch(path, { method }).responded;
    assert.equal(await w.caches.has(w.get('DATA')), false, `${method} ${path}`);
    hang.release(json({ who: 'a' }));
    await within(responded);
    await within(Promise.all(waits));
    const kept = await (await w.caches.open(w.get('DATA'))).keys();
    assert.deepEqual(kept, [], `${method} ${path}: nothing kept`);
  }
});

const HTML = { 'content-type': 'text/html' };

function site(name) {
  const paths = shellPaths(SOURCE);
  const files = new Map(paths.map((path) => [path, path.startsWith('/vendor/') ? path : `${name} ${path}`]));
  const shell = { id: name, hashes: paths.map((path) => shellHash(files.get(path))) };
  const asked = [];
  let answer = null;
  const fetch = async (req, init) => {
    const path = new URL(keyOf(req)).pathname;
    asked.push([path, init?.cache]);
    const other = answer?.(path, init, req);
    if (other) return other;
    if (!files.has(path)) return json({ path });
    return new Response(files.get(path), { headers: path === '/app/' ? { ...HTML, 'x-terminus-shell': name } : {} });
  };
  return { files, shell, asked, fetch, answerWith: (f) => (answer = f) };
}

async function launched(name, { stores = new Map(), windows = [], language } = {}) {
  const at = site(name);
  const w = worker({ ...at, stores, windows, language });
  await w.run('install');
  await w.run('activate');
  at.asked.length = 0;
  return { ...at, w, stores, windows };
}

const open = async (w, id, windows, init = {}) => {
  const { responded, waits } = w.dispatch('/app/', { navigate: true, opens: id, ...init });
  const res = await within(responded);
  windows.push({ id, url: `${ORIGIN}/app/` });
  await within(Promise.all(waits));
  return res;
};
const textOf = async (w, path, from) => (await within(w.dispatch(path, { from }).responded)).text();
const NEVER = () => new Promise(() => {});

test("a returning launch's whole shell comes from the kept copy, with no network wait", async () => {
  const { w, windows, files, answerWith, asked } = await launched('one');
  answerWith(NEVER);
  assert.equal(await (await open(w, 'a', windows)).text(), 'one /app/');
  for (const path of w.get('SHELL_FILES')) if (path !== '/app/') assert.equal(await textOf(w, path, 'a'), files.get(path), path);
  assert.deepEqual(asked, []);
});

test('an update reaches the next launch whole, and a page already open keeps the files it started with', async () => {
  const { w: old, stores, windows } = await launched('one');
  await open(old, 'a', windows);
  const { w: next } = await launched('two', { stores, windows });
  assert.equal(await textOf(next, '/app/map.js', 'a'), 'one /app/map.js', 'a lazy module of the open page');
  assert.equal(await (await open(next, 'b', windows)).text(), 'two /app/');
  assert.equal(await textOf(next, '/app/app.js', 'b'), 'two /app/app.js');
  assert.ok(stores.has('shell-one'), 'kept while its page is open');
  windows.splice(0);
  const { w: third } = await launched('three', { stores, windows });
  assert.equal(await (await open(third, 'c', windows)).text(), 'three /app/');
});

test('a page still loading when an update takes over gets the rest of its own files', async () => {
  const { w: old, stores } = await launched('one');
  const { responded, waits } = old.dispatch('/app/', { navigate: true, opens: 'a' });
  assert.equal(await (await responded).text(), 'one /app/');
  await Promise.all(waits);
  const { w: next } = await launched('two', { stores, windows: [] });
  assert.equal(await textOf(next, '/app/app.js', 'a'), 'one /app/app.js');
});

test('a shell nobody has open is dropped by the next update', async () => {
  const { stores } = await launched('one');
  await launched('two', { stores });
  assert.deepEqual(
    [...stores.keys()].filter((n) => n.startsWith('shell-')),
    ['shell-two'],
  );
});

test('the shell 3.12 kept serves the pages it opened, and goes once they close', async () => {
  const stores = new Map();
  const kept = memoryCache();
  await kept.put('/app/map.js', new Response('v26 map'));
  stores.set('shell-v26', kept);
  const windows = [{ id: 'a', url: `${ORIGIN}/app/#map` }];
  const { w } = await launched('one', { stores, windows });
  assert.equal(await textOf(w, '/app/map.js', 'a'), 'v26 map');
  assert.equal(await (await open(w, 'b', windows)).text(), 'one /app/');
});

test('a page 3.12 opened from this deploy gets its lazy tabs from this deploy too', async () => {
  const stores = new Map();
  const kept = memoryCache();
  await kept.put('/app/app.js', new Response('one /app/app.js'));
  await kept.put('/app/buses.js', new Response('v26 buses'));
  stores.set('shell-v26', kept);
  const { w } = await launched('one', { stores, windows: [{ id: 'a', url: `${ORIGIN}/app/` }] });
  assert.equal(await textOf(w, '/app/buses.js', 'a'), 'one /app/buses.js');
});

test('an update with one wrong or missing file is not installed, and the shell before it still opens', async () => {
  const wrong = {
    'a file from another deploy': () => new Response('one /app/app.js'),
    'a server error': () => new Response('no', { status: 503 }),
    'a page in place of a script': () => new Response('<html>', { headers: HTML }),
  };
  for (const [why, answer] of Object.entries(wrong)) {
    const { w: old, stores, windows } = await launched('one');
    const at = site('two');
    at.answerWith((path) => path === '/app/app.js' && answer());
    await assert.rejects(worker({ ...at, stores, windows }).run('install'), /not the one this shell was made with/, why);
    assert.ok(!stores.has('shell-two'), why);
    assert.equal(await (await open(old, 'a', windows)).text(), 'one /app/', why);
  }
  const { stores } = await launched('one');
  const at = site('two');
  at.answerWith((path) => path === '/app/' && new Response('two /app/', { headers: { ...HTML, 'x-terminus-shell': 'one' } }));
  await assert.rejects(worker({ ...at, stores }).run('install'), /^Error: \/app\/ is not/);
});

test('an update downloads only what changed, and asks past a copy the browser kept too long', async () => {
  const { stores } = await launched('one');
  const at = site('one');
  at.files.set('/app/app.js', 'new');
  at.shell.id = 'two';
  at.shell.hashes[shellPaths(SOURCE).indexOf('/app/app.js')] = shellHash('new');
  at.answerWith((path, init) => {
    if (path === '/app/') return new Response('page', { headers: { ...HTML, 'x-terminus-shell': 'two' } });
    return path === '/app/app.js' && init?.cache === 'force-cache' ? new Response('one /app/app.js') : null;
  });
  await worker({ ...at, stores }).run('install');
  assert.deepEqual(at.asked, [
    ['/app/', 'force-cache'],
    ['/app/app.js', 'force-cache'],
    ['/app/app.js', 'reload'],
  ]);
});

test('Chinese is installed only for a browser that reads it, and kept once a page asks', async () => {
  const { w, windows, stores } = await launched('one');
  const kept = async () => Boolean(await stores.get('shell-one').match('/assets/zh.js'));
  assert.equal(await kept(), false);
  await open(w, 'a', windows);
  const { responded, waits } = w.dispatch('/assets/zh.js', { from: 'a' });
  await responded;
  await Promise.all(waits);
  assert.equal(await kept(), true);
  const zh = await launched('one', { language: 'zh-CN' });
  assert.ok(await zh.stores.get('shell-one').match('/assets/zh.js'));
});

test("a page outside /app/ gets the live files, and the kept ones only when they can't be had", async () => {
  const { w, windows, answerWith } = await launched('one');
  windows.push({ id: 'account', url: `${ORIGIN}/account/` });
  answerWith(() => new Response('live'));
  assert.equal(await textOf(w, '/assets/ui.js', 'account'), 'live');
  answerWith(() => new Response('no', { status: 503 }));
  assert.equal(await textOf(w, '/assets/ui.js', 'account'), 'one /assets/ui.js');
  answerWith(() => Promise.reject(new TypeError('offline')));
  assert.equal(await textOf(w, '/assets/ui.js', 'account'), 'one /assets/ui.js');
});

test('a browser whose storage fails still gets the app, from the network', async () => {
  const { w, windows, asked } = await launched('one');
  w.caches.open = w.caches.has = async () => {
    throw new Error('storage is broken');
  };
  const page = await within(w.dispatch('/app/', { navigate: true, opens: 'a' }).responded);
  assert.equal(await page.text(), 'one /app/');
  windows.push({ id: 'a', url: `${ORIGIN}/app/` });
  assert.equal(await textOf(w, '/app/app.js', 'a'), 'one /app/app.js');
  assert.deepEqual(
    asked.map(([path]) => path),
    ['/app/', '/app/app.js'],
  );
});

test('unpaired, a launch asks the server first, so the app never shows before the start page', async () => {
  const { w, windows, answerWith } = await launched('one');
  await w.dispatch('/api/auth/logout', { method: 'POST' }).responded;
  const redirect = Object.defineProperty(new Response(null, { status: 200 }), 'type', { value: 'opaqueredirect' });
  answerWith((path) => path === '/app/' && redirect);
  assert.equal((await open(w, 'a', windows)).type, 'opaqueredirect');
  answerWith((path) => path === '/app/' && NEVER());
  const slow = await within(w.dispatch('/app/', { navigate: true, opens: 'b' }).responded);
  assert.equal(await slow.text(), 'one /app/', 'a slow network does not hold the page up for good');
  answerWith(null);
  await w.dispatch('/api/auth/anon/web', { method: 'POST' }).responded;
  answerWith(NEVER);
  assert.equal(await (await open(w, 'c', windows)).text(), 'one /app/', 'paired again');
});

for (const path of ['/api/pair/web', '/api/auth/anon/web'])
  for (const status of [400, 409, 429, 500])
    test(`${path} refused with ${status}: this browser is where it was, so what is kept stays`, async () => {
      const { w, replies, told } = await ownedBy('A');
      replies[path] = json({ error: 'no' }, { status });
      const before = await mark(w);
      assert.equal((await w.dispatch(path, { method: 'POST', ...as('A') }).responded).status, status);
      assert.deepEqual([told, await mark(w)], [[], before]);
      assert.equal(await isKept(w, '/api/me/day'), true);
    });

for (const [name, headers, stays] of [
  ['naming the kept account', as('A'), false],
  ['naming nobody', {}, true],
])
  test(`a pairing refused for another account, ${name}: what is kept ${stays ? 'stays' : 'goes'}`, async () => {
    const { w, replies } = await ownedBy('A');
    replies['/api/pair/web'] = REFUSED;
    await w.dispatch('/api/pair/web', { method: 'POST', ...headers }).responded;
    assert.equal(await isKept(w, '/api/me/day'), stays);
  });

test('a pairing whose reply is lost empties what is kept', async () => {
  const { w } = await ownedBy('A');
  w.ctx.fetch = () => Promise.reject(new TypeError('offline'));
  await assert.rejects(w.dispatch('/api/pair/web', { method: 'POST', ...as('A') }).responded);
  assert.equal(await isKept(w, '/api/me/day'), false);
});

test('a failed pairing leaves the launch asking first; an answer for an account ends that', async () => {
  const { w, stores, answerWith } = await launched('one');
  answerWith(() => json({ ok: true }));
  await w.dispatch('/api/auth/logout', { method: 'POST' }).responded;
  answerWith(() => json({ error: 'wrong code' }, { status: 400 }));
  await w.dispatch('/api/pair/web', { method: 'POST' }).responded;
  assert.ok(stores.has('signed-out'));
  answerWith(null);
  await w.dispatch('/api/me/next').responded;
  assert.ok(!stores.has('signed-out'));
});

test("the map's versioned files: kept per version, and a retry is the same file", async () => {
  const asked = [];
  const w = worker({ fetch: async (req) => (asked.push(new URL(req.url).pathname + new URL(req.url).search), new Response('glyphs')) });
  const glyphs = '/map/fonts/Noto%20Sans%20Regular/0-255.pbf';
  await w.dispatch(`${glyphs}?v=1`).responded;
  await w.dispatch(`${glyphs}?v=1`).responded;
  await w.dispatch(`${glyphs}?v=2`).responded;
  assert.deepEqual(asked, [`${glyphs}?v=1`, `${glyphs}?v=2`]);
  const lib = '/vendor/maplibre-gl%406.11.2/maplibre-gl.mjs';
  await w.dispatch(lib).responded;
  await w.dispatch(`${lib}?retry=1`).responded;
  assert.equal(asked.filter((p) => p.startsWith(lib)).length, 1);
});

test("the map's pieces are not held up by the offline copy, fetched once the map says it has drawn", async () => {
  const asked = [];
  const fetch = async (req, init) => {
    asked.push([typeof req === 'string' ? 'whole' : req.headers.get('range'), init?.cache]);
    return new Response('0123456789', { headers: { etag: '"t"' } });
  };
  const w = worker({ fetch });
  const tiles = '/map/campus.pmtiles';
  const piece = () => w.dispatch(tiles, { headers: { range: 'bytes=2-4' } });
  const first = piece();
  await Promise.all([first.responded, ...first.waits]);
  assert.deepEqual(asked, [['bytes=2-4', undefined]]);
  const tell = () => w.run('message', { data: { kind: 'keep-map' } });
  await tell();
  await tell();
  assert.deepEqual(asked.slice(1), [['whole', 'no-store']]);
  const res = await piece().responded;
  assert.equal(res.status, 206);
  assert.equal(await res.text(), '234');
  assert.equal(asked.length, 2);
});

test('with Data Saver on, the offline copy of the map is not fetched', async () => {
  const asked = [];
  const w = worker({ fetch: async (req) => (asked.push(req), new Response('x')) });
  w.ctx.self.navigator.connection = { saveData: true };
  await w.run('message', { data: { kind: 'keep-map' } });
  assert.deepEqual(asked, []);
});

const DAY = 86_400_000;
for (const [name, connection, age, whole] of [
  ['on Wi-Fi, a week old: checked', { type: 'wifi' }, 8, 1],
  ['in a browser that does not say, a week old: checked', undefined, 8, 1],
  ['on Wi-Fi, checked this week: left alone', { type: 'wifi' }, 6, 0],
  ['on mobile data, a week old: left for Wi-Fi', { type: 'cellular' }, 8, 0],
  ['with Data Saver on, a week old: left', { type: 'wifi', saveData: true }, 8, 0],
])
  test(`the kept map file, ${name}, whether the map is opened or the page asks ahead`, async () => {
    for (const how of ['map', 'ahead']) {
      const asked = [];
      const w = worker({
        fetch: async (req, init) => (asked.push([req, init?.headers?.['if-none-match']]), new Response(null, { status: 304 })),
      });
      w.ctx.self.navigator.connection = connection;
      const cache = await w.caches.open(w.get('MAP'));
      const headers = { etag: '"t"', 'x-terminus-kept': String(Date.now() - age * DAY) };
      await cache.put('/map/campus.pmtiles', new Response('0123456789', { headers }));
      if (how === 'ahead') await w.run('message', { data: { kind: 'keep-map' } });
      else {
        const { responded, waits } = w.dispatch('/map/campus.pmtiles', { headers: { range: 'bytes=2-4' } });
        assert.equal(await (await responded).text(), '234');
        await Promise.all(waits);
      }
      assert.deepEqual(asked, whole ? [['/map/campus.pmtiles', '"t"']] : [], how);
    }
  });

test('the map opened while its file is being fetched ahead: its pieces come, and the file is fetched once', async () => {
  const asked = [];
  const net = held();
  const w = worker({
    fetch: async (req) => {
      asked.push(typeof req === 'string' ? 'whole' : 'piece');
      return typeof req === 'string' ? net.promise : new Response('234', { status: 206 });
    },
  });
  const ahead = w.run('message', { data: { kind: 'keep-map' } });
  await new Promise((ok) => setImmediate(ok));
  assert.equal(await (await within(w.dispatch('/map/campus.pmtiles', { headers: { range: 'bytes=2-4' } }).responded)).text(), '234');
  const drawn = w.run('message', { data: { kind: 'keep-map' } });
  await new Promise((ok) => setImmediate(ok));
  net.release(new Response('0123456789', { headers: { etag: '"t"' } }));
  await Promise.all([ahead, drawn]);
  assert.deepEqual(asked, ['whole', 'piece']);
});

test('offline, the campus kept in the other language is used rather than no map', async () => {
  let online = true;
  const w = worker({
    fetch: async () =>
      online
        ? json({ stops: [] }, { headers: { 'content-type': 'application/json', vary: 'accept-language' } })
        : Promise.reject(new TypeError('offline')),
  });
  const first = w.dispatch('/api/campus', { headers: { 'accept-language': 'en' } });
  await within(first.responded);
  await Promise.all(first.waits);
  online = false;
  const res = await within(w.dispatch('/api/campus', { headers: { 'accept-language': 'zh' } }).responded);
  assert.ok(res.ok);
  assert.deepEqual(await res.json(), { stops: [] });
});

async function campusKeptFor(age, answer) {
  const asked = [];
  const told = [];
  const w = worker({
    fetch: async (req) => {
      asked.push(req);
      return answer(req);
    },
  });
  w.ctx.self.clients.matchAll = async () => [{ postMessage: (m) => told.push(JSON.parse(JSON.stringify(m))) }];
  const cache = await w.caches.open(w.get('MAP'));
  const headers = { 'content-type': 'application/json', etag: '"v1"', 'x-terminus-cached': String(Date.now() - age) };
  await cache.put(new Request(new URL('/api/campus', ORIGIN)), json({ stops: ['old'] }, { headers }));
  return { w, cache, asked, told };
}
const HOUR = 3_600_000;

test('/api/campus: a kept copy under an hour old answers at once, without asking the network', async () => {
  const { w, asked } = await campusKeptFor(HOUR / 2, () => json({ stops: ['new'] }));
  const { responded, waits } = w.dispatch('/api/campus');
  assert.deepEqual(await (await within(responded)).json(), { stops: ['old'] });
  await Promise.all(waits);
  assert.equal(asked.length, 0);
});

test('/api/campus: an older kept copy answers at once; a changed one found behind it replaces it and the pages are told', async () => {
  const net = held();
  const { w, cache, asked, told } = await campusKeptFor(2 * HOUR, () => net.promise);
  const { responded, waits } = w.dispatch('/api/campus');
  assert.deepEqual(await (await within(responded)).json(), { stops: ['old'] });
  assert.equal(asked.length, 1);
  assert.equal(asked[0].headers.get('if-none-match'), '"v1"');
  net.release(json({ stops: ['new'] }, { headers: { 'content-type': 'application/json', etag: '"v2"' } }));
  await Promise.all(waits);
  assert.deepEqual(told, [{ kind: 'campus' }]);
  const now = await cache.match(new Request(new URL('/api/campus', ORIGIN)));
  assert.deepEqual(await now.json(), { stops: ['new'] });
  const again = w.dispatch('/api/campus');
  assert.deepEqual(await (await within(again.responded)).json(), { stops: ['new'] });
  await Promise.all(again.waits);
  assert.equal(asked.length, 1);
});

test('/api/campus: unchanged (304) keeps the copy for another hour, and tells no one', async () => {
  const { w, cache, told } = await campusKeptFor(2 * HOUR, () => new Response(null, { status: 304 }));
  const { responded, waits } = w.dispatch('/api/campus');
  await within(responded);
  await Promise.all(waits);
  assert.deepEqual(told, []);
  const kept = await cache.match(new Request(new URL('/api/campus', ORIGIN)));
  assert.deepEqual(await kept.json(), { stops: ['old'] });
  assert.ok(Date.now() - Number(kept.headers.get('x-terminus-cached')) < HOUR);
});

test('/api/campus: a 401 behind the kept copy drops what is kept of the account before the pages hear of it', async () => {
  const { w } = await campusKeptFor(2 * HOUR, (req) =>
    /\/api\/campus/.test(req.url) ? json({ error: 'sign in' }, { status: 401 }) : json({ error: 'x' }, { status: 500 }),
  );
  await (await w.caches.open(w.get('DATA'))).put(`${ORIGIN}/api/me`, json({ accountTag: 'A' }));
  const reloaded = [];
  w.ctx.self.clients.matchAll = async () => [{ postMessage: () => reloaded.push(within(w.dispatch('/api/me').responded)) }];
  const { responded, waits } = w.dispatch('/api/campus');
  await within(responded);
  await Promise.all(waits);
  assert.equal((await reloaded[0]).status, 500, 'the page asking again gets the real answer, not the kept account');
});

test('/api/campus: a 401 behind the kept copy is passed on to the pages, not hidden by it', async () => {
  const { w, cache, told } = await campusKeptFor(2 * HOUR, () => json({ error: 'sign in' }, { status: 401 }));
  const { responded, waits } = w.dispatch('/api/campus');
  await within(responded);
  await Promise.all(waits);
  assert.deepEqual(told, [{ kind: 'campus', status: 401 }]);
  assert.deepEqual(await (await cache.match(new Request(new URL('/api/campus', ORIGIN)))).json(), { stops: ['old'] });
});

test('/api/campus: offline, an older kept copy still answers and stays', async () => {
  const { w, told } = await campusKeptFor(2 * HOUR, () => Promise.reject(new TypeError('offline')));
  const { responded, waits } = w.dispatch('/api/campus');
  assert.deepEqual(await (await within(responded)).json(), { stops: ['old'] });
  await Promise.all(waits);
  assert.deepEqual(told, []);
});

test("/api/campus: a 200 that isn't the API's JSON (a captive portal's page) is never kept, nor told", async () => {
  const portal = () => new Response('<html>Sign in to the Wi-Fi</html>', { status: 200, headers: { 'content-type': 'text/html' } });
  const { w, cache, told } = await campusKeptFor(2 * HOUR, portal);
  const { responded, waits } = w.dispatch('/api/campus');
  await within(responded);
  await Promise.all(waits);
  assert.deepEqual(told, []);
  const kept = await cache.match(new Request(new URL('/api/campus', ORIGIN)));
  assert.deepEqual(await kept.json(), { stops: ['old'] });
  assert.ok(Date.now() - Number(kept.headers.get('x-terminus-cached')) >= HOUR);
  const { w: w2, cache: cache2 } = await campusKeptFor(
    2 * HOUR,
    () => new Response('<html>', { headers: { 'content-type': 'application/json' } }),
  );
  const second = w2.dispatch('/api/campus');
  await within(second.responded);
  await Promise.all(second.waits);
  assert.deepEqual(await (await cache2.match(new Request(new URL('/api/campus', ORIGIN)))).json(), { stops: ['old'] });
  const fresh = worker({ fetch: async () => portal() });
  const first = fresh.dispatch('/api/campus');
  assert.equal((await within(first.responded)).headers.get('content-type'), 'text/html');
  await Promise.all(first.waits);
  assert.equal(await (await fresh.caches.open(fresh.get('MAP'))).match(new Request(new URL('/api/campus', ORIGIN))), undefined);
});
