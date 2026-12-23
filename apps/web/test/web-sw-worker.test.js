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
      const res = kept.get(keyOf(req));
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
    async add(req) {
      const res = await scope.fetch(new Request(new URL(req, ORIGIN)));
      if (!res.ok) throw new TypeError('not ok');
      kept.set(keyOf(req), res);
    },
    async addAll(list) {
      for (const r of list) await this.add(r);
    },
  };
}

let scope;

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
  const self = {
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
  scope = ctx;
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
  return { ctx, caches, stores, listeners, dispatch, run, get: (name) => vm.runInContext(name, ctx) };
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
  let release;
  const p = new Promise((ok) => {
    release = ok;
  });
  return { promise: p, release: (res) => release(res) };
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
    ['/vendor/mediabunny@1.61.3/mediabunny.min.mjs', null],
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
  const late = (res, ms) => new Promise((ok) => setTimeout(ok, ms, res));
  const copy = async () => new Response('kept');
  const none = async () => undefined;
  const text = async (p) => (await p).text();

  assert.equal(await text(ctx.soonest(Promise.resolve(new Response('net')), copy, event(), wait)), 'net');
  const e = event();
  assert.equal(await text(ctx.soonest(late(new Response('net'), 200), copy, e, wait)), 'kept');
  assert.equal(e.waits.length, 1);
  assert.equal(await text(ctx.soonest(late(new Response('net'), 60), none, event(), wait)), 'net');
  const started = Date.now();
  assert.equal(await text(ctx.soonest(Promise.reject(new TypeError('offline')), copy, event(), 5_000)), 'kept');
  assert.ok(Date.now() - started < 1_000);
  await assert.rejects(ctx.soonest(Promise.reject(new TypeError('offline')), none, event(), wait), { message: 'offline' });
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

test('signing in or out empties the kept replies, and a reply on its way then is not kept', async () => {
  for (const [method, path] of [
    ['POST', '/api/auth/logout'],
    ['POST', '/api/auth/code'],
    ['POST', '/auth/verify'],
    ['POST', '/api/auth/anon/web'],
    ['DELETE', '/api/me/sessions'],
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

test("the timelapse's video encoder is never kept, nor answered by the worker", async () => {
  let fetched = 0;
  const w = worker({
    fetch: () => {
      fetched++;
      return Promise.resolve(new Response('x'));
    },
  });
  const { responded } = w.dispatch('/vendor/mediabunny@1.61.3/mediabunny.min.mjs');
  assert.equal(responded, null);
  assert.equal(fetched, 0);
  assert.deepEqual(await w.caches.keys(), []);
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

test('signed out, a launch asks the server first, so the app never shows before the sign-in page', async () => {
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
  assert.equal(await (await open(w, 'c', windows)).text(), 'one /app/', 'signed in again');
});

test('a failed sign-in leaves the launch asking first; an answer for an account ends that', async () => {
  const { w, stores, answerWith } = await launched('one');
  answerWith(() => json({ error: 'wrong code' }, { status: 401 }));
  await w.dispatch('/api/auth/code', { method: 'POST' }).responded;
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
  await (await w.caches.open(w.get('DATA'))).put(`${ORIGIN}/api/me`, json({ email: 'a@u.nus.edu' }));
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
