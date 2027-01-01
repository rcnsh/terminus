import { registerHooks } from 'node:module';
import vm from 'node:vm';
import classBus from '../../../fixtures/answers/class-bus.json' with { type: 'json' };
import dayPlan from '../../../fixtures/kept-3.12/day.json' with { type: 'json' };
import { dropTimers, elapsed, pass, runTimers, turns as settle } from './_clock.mjs';
import { page } from './_dom.mjs';
import { memoryStorage, read, useLang, web } from './_web.mjs';

const { render } = await web('assets/ui.js');

export const CARD = classBus;
export const DAY = dayPlan;
export const NINE = Date.parse('2026-08-27T01:00:00Z');
export const PROFILE = { version: 1, places: [], trips: [], pinnedStops: [], seen: [], clock: '24' };
export const minutes = (n) => n * 60_000;

let shift = NINE;
Date.now = () => elapsed() + shift;
export const setNow = (ms) => void (shift = ms - elapsed());

export const passWait = (ms) => runTimers((x) => x === ms);

const intervals = [];
globalThis.setInterval = (f, ms) => intervals.push({ f, ms });
globalThis.clearInterval = (n) => void (intervals[n - 1] = null);
export const everyHalfMinute = async () => {
  for (const x of intervals) if (x?.ms === 30_000) x.f();
  await settle(20);
};

registerHooks({
  resolve(spec, ctx, next) {
    const copy = /[?&]copy=(\d+)/.exec(ctx.parentURL ?? '')?.[1];
    const found = next(spec, ctx);
    return copy && found.url.includes('/web/public/') && !found.url.includes('/vendor/')
      ? { ...found, url: `${found.url}?copy=${copy}` }
      : found;
  },
});

let frames = [];
let copies = 0;
export function drawFrame() {
  const due = frames;
  frames = [];
  for (const f of due) f(performance.now());
}
export const drawn = async () => {
  await settle(10);
  drawFrame();
  await settle(10);
};

function leavePage() {
  for (const el of globalThis.document?.querySelectorAll?.('[id]') ?? []) if ('__k' in el) render(null, el);
  drawFrame();
}

export let moves = [];

export function visit(url, html = '') {
  leavePage();
  const w = page({ url, html });
  const locks = new Map();
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: {
      request(name, options, work) {
        const held = locks.get(name);
        if (options.ifAvailable && held) return Promise.resolve(work(null));
        const result = (held ?? Promise.resolve()).then(() => work({ name }));
        const done = result
          .catch(() => {})
          .finally(() => {
            if (locks.get(name) === done) locks.delete(name);
          });
        locks.set(name, done);
        return result;
      },
    },
  });
  frames = [];
  intervals.length = 0;
  dropTimers();
  performance.clearMeasures();
  globalThis.requestAnimationFrame = (f) => frames.push(f);
  globalThis.sessionStorage = memoryStorage();
  localStorage.clear();
  localStorage.setItem('terminus.clock', '24');
  globalThis.terminusOpenedHidden = false;
  moves = [];
  Element.prototype.animate = function (frames, timing) {
    moves.push({ el: this, frames, ...timing });
    return { finished: new Promise((done) => setTimeout(done, timing.duration)), cancel() {} };
  };
  globalThis.ResizeObserver ??= class {
    observe() {}
    disconnect() {}
  };
  useLang('en');
  const copy = ++copies;
  return { w, load: (path) => import(new URL(`../public/${path}?copy=${copy}`, import.meta.url).href) };
}

export const fixAt = (lat, { ageMs = 0, accuracy = 10 } = {}) => ({
  coords: { latitude: lat, longitude: 103.78, accuracy },
  timestamp: Date.now() - ageMs,
});

export function fakePlace({ state = 'granted', kept = null } = {}) {
  const place = { state, kept, waiting: [], asked: [], told: [] };
  const getCurrentPosition = (ok, fail, options) => {
    place.asked.push(options);
    if (place.state === 'denied') return void queueMicrotask(() => fail({ code: 1 }));
    if (place.state === 'granted' && place.kept && Date.now() - place.kept.timestamp < options.maximumAge)
      return void queueMicrotask(() => ok(place.kept));
    if (options.timeout <= 100) return void setTimeout(fail, options.timeout, { code: 3 });
    place.waiting.push({ ok, fail });
  };
  place.arrives = async (fix) => {
    place.kept = fix;
    for (const { ok } of place.waiting.splice(0)) ok(fix);
    await settle(20);
  };
  place.fails = async (code = 3) => {
    for (const { fail } of place.waiting.splice(0)) fail({ code });
    await settle(20);
  };
  place.changes = async (next) => {
    place.state = next;
    for (const listener of place.told) listener();
    await settle(20);
  };
  place.install = () => {
    Object.defineProperty(navigator, 'geolocation', { value: { getCurrentPosition }, configurable: true });
    const status = () => ({ state: place.state, addEventListener: (_, listener) => place.told.push(listener) });
    const permissions = place.state === null ? undefined : { query: async () => status() };
    Object.defineProperty(navigator, 'permissions', { value: permissions, configurable: true });
  };
  return place;
}

export const ME = { kind: 'web', devices: 1, accountTag: 'tag-a', onboarding: null };
const ACCOUNT_HEADER = 'x-terminus-account';
export const WHOSE = 'the first account';
const kept = (data, at, fastMs) =>
  data &&
  Response.json(data, {
    headers: {
      'x-terminus-whose': WHOSE,
      [ACCOUNT_HEADER]: ME.accountTag,
      'x-terminus-cached': String(at),
      'x-terminus-asked': String(at),
      date: new Date(at - fastMs).toUTCString(),
    },
  });

function keptData(files) {
  const urlOf = (x) => new URL(x.url ?? x, 'https://terminus.run').href;
  return {
    keys: async () => [...files.keys()].map((url) => ({ url })),
    match: async (x) =>
      urlOf(x).endsWith('/whose') ? new Response(WHOSE) : files.has(urlOf(x)) ? new Response(files.get(urlOf(x))) : undefined,
    put: async (x, res) => void files.set(urlOf(x), await res.text()),
    delete: async (x) => files.delete(urlOf(x)),
  };
}

export async function openApp({
  hash = '',
  keptNext = null,
  keptDay = null,
  keptAt = Date.now(),
  phoneFastMs = 0,
  wide = false,
  place = null,
  profile = PROFILE,
  early = false,
  controlled = false,
  lang = 'en',
  clock = '24',
  me = ME,
  connection,
  keptMapAt = null,
  keptAfterMs = 0,
  search = '',
  held = [],
  files = new Map(),
  onFirstFrame = () => {},
  tab = {},
  stored = {},
} = {}) {
  const { load } = visit(`https://terminus.run/app/${search}${hash}`, '<div id="rail"></div><div id="root"></div>');
  for (const [key, value] of Object.entries(tab)) sessionStorage.setItem(key, value);
  globalThis.matchMedia = (q) => ({ matches: wide && /min-width/.test(q), addEventListener() {}, removeEventListener() {} });
  const asked = [];
  globalThis.caches = {
    keys: async () => ['data-v3'],
    open: async () => keptData(files),
    match: async (url) => {
      if (keptAfterMs) await new Promise((done) => setTimeout(done, keptAfterMs));
      return url === '/map/campus.pmtiles'
        ? keptMapAt && new Response('', { headers: { 'x-terminus-kept': String(keptMapAt) } })
        : ((/\/api\/me\/next\?/.test(url) ? kept(keptNext, keptAt, phoneFastMs) : kept(keptDay, keptAt, phoneFastMs)) ?? undefined);
    },
  };
  globalThis.fetch = (path, init = {}) => {
    const url = new URL(path, 'https://terminus.run');
    const isHeld = held.includes(url.pathname);
    if (url.pathname === '/api/me' && !isHeld) return Promise.resolve(Response.json(me));
    if (url.pathname === '/api/me/profile' && !isHeld) return Promise.resolve(Response.json(profile));
    return new Promise((ok, fail) => {
      const one = {
        path: url.pathname,
        query: Object.fromEntries(url.searchParams),
        headers: init.headers,
        method: init.method ?? 'GET',
        body: init.body && JSON.parse(init.body),
        at: Date.now(),
        done: false,
      };
      const finish = async (f, x) => {
        one.done = true;
        f(x);
        await drawn();
      };
      const says = me.accountTag && one.method === 'GET' && /^\/api\/me\/(next|day)$/.test(one.path) && { [ACCOUNT_HEADER]: me.accountTag };
      one.answer = (body, more) => finish(ok, Response.json(body, { ...more, headers: { ...says, ...more?.headers } }));
      one.garbled = () => finish(ok, new Response('{"card":', { headers: { 'content-type': 'application/json' } }));
      one.fails = () => finish(fail, new TypeError('offline'));
      asked.push(one);
    });
  };
  place?.install();
  useLang(lang);
  localStorage.setItem('terminus.clock', clock);
  for (const [key, value] of Object.entries(stored)) localStorage.setItem(key, value);
  Object.defineProperty(navigator, 'connection', { value: connection, configurable: true });
  const told = [];
  const hears = [];
  const worker = {
    controller: controlled ? { postMessage: (x) => told.push(x.kind) } : null,
    register: async () => {},
    addEventListener: (type, f) => type === 'message' && hears.push(f),
  };
  Object.defineProperty(navigator, 'serviceWorker', { value: worker, configurable: true });
  globalThis.terminusAsked = undefined;
  if (early) {
    vm.runInThisContext(read('app/early.js'));
    await settle(20);
    if (place) await pass(130);
  }
  const askedEarly = asked.length;
  const D = await load('account/dom.js');
  const root = document.getElementById('root');
  const drawing = new MutationObserver(() => {
    drawing.disconnect();
    onFirstFrame();
  });
  drawing.observe(root, { childList: true });
  await load('app/app.js');
  await settle(20);
  if (keptAfterMs) await pass(keptAfterMs);
  const of = (path) => asked.filter((x) => x.path === `/api/me/${path}`);
  return {
    D,
    load,
    asked,
    told,
    askedEarly,
    next: () => of('next'),
    day: () => of('day'),
    nearby: () => of('nearby'),
    signals: () => of('signal'),
    files,
    hear: async (data) => {
      for (const f of hears) f({ data });
      await drawn();
    },
    marks: () => performance.getEntriesByType('measure').map(({ name }) => name),
    go: async (tab) => {
      location.hash = `#${tab}`;
      dispatchEvent(new Event('hashchange'));
      await pass(120);
      await drawn();
    },
  };
}

export const $ = (selector) => document.querySelector(selector);
export const foot = () => $('#tab-now .updated').textContent;
export const cardText = () => $('#tab-now .app-card .widget')?.textContent ?? null;
