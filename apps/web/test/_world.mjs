import vm from 'node:vm';
import free from '../../../fixtures/answers/skipped-undo.json' with { type: 'json' };
import { shellHashes } from '../../api/scripts/deploy/shell.mjs';
import { CARD, DAY, NINE, PROFILE, drawn, setNow, visit } from './_app.mjs';
import { pass, turns as settle } from './_clock.mjs';
import { read, useLang } from './_web.mjs';

globalThis.CSS ??= { escape: (s) => s };
export const ORIGIN = 'https://terminus.run';
export const KEYS = DAY.items.map((x) => x.key);
export const sgt = (ms) => new Date(ms + 8 * 3_600_000).toISOString().slice(0, 10);

const keyOf = (r) => (typeof r === 'string' ? new URL(r, ORIGIN).href : r.url);
function memoryCache() {
  const kept = new Map();
  return {
    kept,
    match: async (r, { ignoreSearch = false } = {}) => {
      const url = keyOf(r);
      const at = ignoreSearch ? [...kept.keys()].find((x) => x.split('?')[0] === url.split('?')[0]) : url;
      return kept.get(at)?.clone();
    },
    put: async (r, res) => {
      const body = await res.arrayBuffer();
      kept.set(keyOf(r), new Response(body, { status: res.status, headers: res.headers }));
    },
    delete: async (r) => kept.delete(keyOf(r)),
    keys: async () => [...kept.keys()].map((u) => new Request(u)),
  };
}

function memoryCaches(stores) {
  return {
    open: async (n) => {
      if (!stores.has(n)) stores.set(n, memoryCache());
      return stores.get(n);
    },
    delete: async (n) => stores.delete(n),
    has: async (n) => stores.has(n),
    keys: async () => [...stores.keys()],
    match: async (r, options) => {
      for (const c of stores.values()) {
        const hit = await c.match(r, options);
        if (hit) return hit;
      }
    },
  };
}

export function world() {
  const stores = new Map();
  const caches = memoryCaches(stores);
  const net = [];
  const W = { stores, caches, net, hears: [], who: 'A', offline: false, storage: {}, left: [], skew: 0, profile: PROFILE };
  W.serverNow = () => Date.now() + W.skew;
  W.snapshot = () => null;

  const request = (path, init) =>
    new Promise((ok, fail) => {
      const url = new URL(path, ORIGIN);
      if (W.offline) return fail(new TypeError('offline'));
      const account = new Headers(init.headers).get('x-terminus-account');
      const one = { path: url.pathname, method: init.method ?? 'GET', body: init.body, account, at: Date.now(), done: false };
      const finish = (f, x) => {
        one.done = true;
        f(x);
        return drawn();
      };
      const { accountTag } = W.me();
      const isTagged = !W.isOldServer && one.method === 'GET' && ['/api/me/next', '/api/me/day'].includes(url.pathname);
      const headers = () => ({
        'content-type': 'application/json',
        date: new Date(W.serverNow()).toUTCString(),
        ...(isTagged && { 'x-terminus-account': accountTag }),
      });
      one.reply = (body) => finish(ok, body instanceof Response ? body : new Response(JSON.stringify(body), { headers: headers() }));
      one.fails = () => finish(fail, new TypeError('offline'));
      if (url.pathname === '/api/me' && one.method === 'GET' && !W.holdsMe) return void one.reply(W.me());
      if (url.pathname === '/api/me/profile' && !W.holdsProfile) return void one.reply(W.profile);
      if (one.method === 'GET') one.snap = W.snapshot(url.pathname);
      if (url.pathname === '/api/me/signal') W.onSignal?.(one);
      net.push(one);
    });
  W.me = () =>
    W.who === null ? new Response('{}', { status: 401 }) : { kind: 'web', devices: 1, accountTag: `of ${W.who}`, onboarding: null };

  const listeners = {};
  const self = {
    location: new URL(`${ORIGIN}/sw.js`),
    navigator: { language: 'en-SG', onLine: true },
    terminusShell: { id: 'one', hashes: shellHashes().split(' ') },
    addEventListener: (type, f) => (listeners[type] = f),
    skipWaiting: async () => {},
    registration: { showNotification: async () => {} },
    clients: {
      claim: async () => {},
      get: async () => ({ url: `${ORIGIN}/app/` }),
      openWindow: async () => null,
      matchAll: async () => [
        { id: 'p', url: `${ORIGIN}/app/`, focus: async () => {}, postMessage: (data) => W.hears.forEach((f) => f({ data })) },
      ],
    },
  };
  const bodyOf = (req) =>
    req.method === 'GET'
      ? null
      : req
          .clone()
          .json()
          .catch(() => null);
  const ctx = {
    self,
    caches,
    navigator: self.navigator,
    Request,
    Response,
    Headers,
    URL,
    URLSearchParams,
    AbortSignal,
    crypto,
    Date,
    Intl,
    setTimeout: (...a) => globalThis.setTimeout(...a),
    clearTimeout: (x) => globalThis.clearTimeout(x),
    fetch: async (req, init = {}) =>
      typeof req === 'string'
        ? request(req, { ...init, body: init.body && JSON.parse(init.body) })
        : request(req.url, { method: req.method, headers: req.headers, body: await bodyOf(req) }),
  };
  vm.createContext(ctx);
  vm.runInContext(read('sw.js'), ctx);

  W.fetch = (path, init = {}) => {
    let responded = null;
    listeners.fetch({
      request: new Request(new URL(path, ORIGIN), { method: init.method, headers: init.headers, body: init.body }),
      clientId: 'p',
      resultingClientId: '',
      respondWith: (p) => (responded = Promise.resolve(p)),
      waitUntil: (p) => Promise.resolve(p).catch(() => {}),
    });
    return responded ?? request(path, { method: init.method, headers: init.headers, body: init.body && JSON.parse(init.body) });
  };
  W.run = async (type, more) => {
    const waits = [];
    const shown = more.notification && {
      ...more.notification,
      data: { whose: W.notifiedUnder, date: sgt(Date.now()), ...more.notification.data },
    };
    listeners[type]({ ...more, notification: shown, waitUntil: (p) => waits.push(p) });
    await Promise.all(waits);
  };

  W.close = () => {
    W.storage = Object.fromEntries(
      Array.from({ length: localStorage.length }, (_, i) => [localStorage.key(i), localStorage.getItem(localStorage.key(i))]),
    );
    W.hears = [];
    visit(`${ORIGIN}/blank`);
    for (const x of net) x.done = true;
  };
  W.open = async ({ wide = false, lang = 'en' } = {}) => {
    const { load } = visit(`${ORIGIN}/app/`, '<div id="rail"></div><div id="root"></div>');
    for (const [k, v] of Object.entries(W.storage)) localStorage.setItem(k, v);
    globalThis.matchMedia = (q) => ({ matches: wide && /min-width/.test(q), addEventListener() {}, removeEventListener() {} });
    globalThis.caches = caches;
    const page = { load };
    W.page = page;
    globalThis.fetch = (path, init) => (W.page === page ? W.fetch(path, init) : new Promise(() => {}));
    useLang(lang);
    localStorage.setItem('terminus.clock', '24');
    Object.defineProperty(navigator, 'connection', { value: undefined, configurable: true });
    Object.defineProperty(navigator, 'onLine', { get: () => !W.offline, configurable: true });
    Object.defineProperty(location, 'replace', { value: (to) => W.left.push(to), configurable: true });
    W.hears = [];
    Object.defineProperty(navigator, 'serviceWorker', {
      value: {
        controller: { postMessage() {} },
        register: async () => {},
        getRegistration: async () => null,
        addEventListener: (type, f) => type === 'message' && W.hears.push(f),
      },
      configurable: true,
    });
    globalThis.terminusAsked = undefined;
    page.dom = await load('account/dom.js');
    await load('app/app.js');
    await settle(20);
    await drawn();
    W.notifiedUnder = await (await caches.match(`${ORIGIN}/whose`))?.text();
  };

  W.waiting = (path) => net.filter((x) => !x.done && x.path === path);
  W.signals = () => net.filter((x) => x.path === '/api/me/signal');
  W.kept = async (at) => (await caches.match(`${ORIGIN}${at}?lang=en`))?.json();
  W.pressedFiles = async () => {
    const files = [...(stores.get('data-v3')?.kept ?? [])].filter(([url]) => url.includes('/app/pressed/'));
    return Promise.all(files.map(([, res]) => res.clone().json()));
  };
  W.lands = async (state, date = sgt(W.serverNow())) => {
    setNow(Date.now() + 50);
    await W.waiting('/api/me/next').at(-1).reply(cardOf(state, W.serverNow()));
    await W.waiting('/api/me/day').at(-1).reply(listOf(state, date));
    setNow(Date.now() + 50);
  };
  W.listsFail = async () => {
    for (const x of net.filter((y) => !y.done && y.path !== '/api/me/signal')) await x.fails();
  };
  W.changesAccount = async (who, path = '/api/pair/web', { isHeard = true } = {}) => {
    const { hears } = W;
    if (!isHeard) W.hears = [];
    const asked = W.fetch(path, { method: 'POST', body: '{}' });
    await drawn();
    W.who = who;
    await W.waiting(path).at(-1).reply({ ok: true });
    await asked;
    await drawn();
    W.hears = hears;
  };
  W.fillsStorage = () => {
    const { open } = caches;
    const put = async () => {
      throw new DOMException('Quota exceeded.', 'QuotaExceededError');
    };
    caches.open = async (name) => ({ ...(await open(name)), put });
  };
  W.opensSettings = async (campus) => {
    location.hash = '#settings';
    dispatchEvent(new Event('hashchange'));
    await pass(120);
    await drawn();
    await W.waiting('/api/campus').at(-1)?.reply(campus);
    for (let i = 0; i < 50 && document.querySelector('#tab-settings .skeleton'); i++) await settle(20);
  };
  return W;
}

export const off = (...pairs) => new Map(pairs);
const UNDO_MS = 10 * 60_000;
export const removedRow = (x, until = Date.now() + UNDO_MS) => ({
  ...x,
  line: null,
  status: 'later',
  removable: true,
  until: new Date(until).toISOString(),
});
export const listOf = (state, date, until) => ({
  ...DAY,
  date,
  items: DAY.items.filter((x) => !state.has(x.key)),
  removed: DAY.items.filter((x) => state.get(x.key) === 'skipped').map((x) => removedRow(x, until)),
});
export const cardOf = (state, ms = Date.now()) => {
  const last = [...state].findLast(([, v]) => v === 'skipped')?.[0];
  const isFirstOn = !state.has(KEYS[0]);
  const actions = [
    ...(isFirstOn ? CARD.card.actions.filter((x) => x.id === 'skipped' || x.id === 'away') : []),
    ...([...state.values()].includes('away') ? [{ id: 'back', label: 'Back on campus', trip: 'day' }] : []),
    ...(last ? [{ id: 'reset', label: `Undo ${last}`, trip: last, until: new Date(ms + UNDO_MS).toISOString() }] : []),
  ];
  const base = isFirstOn ? CARD : free;
  return { ...base, asOf: new Date(ms).toISOString(), card: { ...base.card, staleAt: new Date(ms + 3_600_000).toISOString(), actions } };
};
export const applyPress = (state, { kind, trip }) => {
  if (kind === 'skipped') state.set(trip, 'skipped');
  if (kind === 'reset') state.delete(trip);
  if (kind === 'away') for (const k of KEYS) if (!state.has(k)) state.set(k, 'away');
  if (kind === 'back') for (const [k, v] of state) if (v === 'away') state.delete(k);
};

export const opened = async ({ who = 'A', ...options } = {}) => {
  setNow(NINE);
  const W = world();
  W.who = who;
  await W.open(options);
  await W.lands(off());
  return W;
};
export const reopen = async (W, options) => {
  W.close();
  setNow(Date.now() + 50);
  await W.open(options);
};

export const rows = () => [...document.querySelectorAll('#tab-now .remove-today')].map((x) => x.dataset.key);
export const note = () => document.querySelector('#tab-now .today-item.removed .title')?.textContent ?? null;
export const toastText = () => document.querySelector('.toast p[role="status"]')?.textContent ?? '';
export const said = () => `${note() ?? ''}|${toastText()}`;
export const nowText = () => document.getElementById('tab-now').textContent.replace(/\s+/g, ' ');
export const buttons = () => [...document.querySelectorAll('#tab-now .app-card button')].filter((x) => !x.disabled);
const clicked = async (el) => {
  el.click();
  await drawn();
};
export const remove = (key) => clicked(document.querySelector(`.remove-today[data-key="${key}"]`));
export const undo = () => clicked(document.querySelector('.undo-today'));
export const press = (label) => clicked(buttons().find((x) => x.textContent === label));
export const refreshed = async () => {
  dispatchEvent(new Event('online'));
  await drawn();
};
