import { registerHooks } from 'node:module';
import vm from 'node:vm';
import classBus from '../../../fixtures/answers/class-bus.json' with { type: 'json' };
import dayPlan from '../../../fixtures/answers/day.json' with { type: 'json' };
import { page, settle } from './_dom.mjs';
import { memoryStorage, read, useLang } from './_web.mjs';

export const CARD = classBus;
export const DAY = dayPlan;
export const NINE = Date.parse('2026-08-27T01:00:00Z');
export const PROFILE = { version: 1, places: [], trips: [], pinnedStops: [], seen: [], clock: '24' };
export const minutes = (n) => n * 60_000;

const realNow = Date.now.bind(Date);
let shift = NINE - realNow();
Date.now = () => realNow() + shift;
export const setNow = (ms) => void (shift = ms - realNow());

export const realTimeout = globalThis.setTimeout;
const later = new Map();
const waits = new Map();
const realClear = globalThis.clearTimeout;
globalThis.setTimeout = (f, ms, ...args) => {
  const timer = realTimeout(f, ms, ...args);
  if (ms >= 5_000 && ms < 8_000) later.set(timer, f);
  if (ms === 10_000 || ms === 1_000) waits.set(timer, { f, ms });
  return ms >= 1_000 ? timer.unref() : timer;
};
globalThis.clearTimeout = (timer) => {
  later.delete(timer);
  waits.delete(timer);
  realClear(timer);
};
export const marksDue = () => later.size;
export const passMarks = async () => {
  for (const [timer, f] of later) {
    clearTimeout(timer);
    f();
  }
  await settle(20);
};
export const passWait = async (ms) => {
  const due = [...waits].filter(([, x]) => x.ms === ms);
  for (const [timer, { f }] of due) {
    clearTimeout(timer);
    f();
  }
  await settle(20);
  return due.length;
};
export const wait = (ms) => new Promise((done) => realTimeout(done, ms));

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

export function visit(url, html = '') {
  const w = page({ url, html });
  frames = [];
  intervals.length = 0;
  later.clear();
  waits.clear();
  performance.clearMeasures();
  globalThis.requestAnimationFrame = (f) => frames.push(f);
  globalThis.sessionStorage = memoryStorage();
  localStorage.clear();
  localStorage.setItem('terminus.clock', '24');
  globalThis.terminusOpenedHidden = false;
  Element.prototype.animate ??= () => ({ finished: Promise.resolve(), cancel() {} });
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
  const place = { state, kept, waiting: [], asked: [] };
  const getCurrentPosition = (ok, fail, options) => {
    place.asked.push(options);
    if (place.state === 'denied') return void queueMicrotask(() => fail({ code: 1 }));
    if (place.state === 'granted' && place.kept && Date.now() - place.kept.timestamp < options.maximumAge)
      return void queueMicrotask(() => ok(place.kept));
    if (options.timeout <= 100) return void realTimeout(fail, options.timeout, { code: 3 });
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
  place.install = () => {
    Object.defineProperty(navigator, 'geolocation', { value: { getCurrentPosition }, configurable: true });
    const permissions = place.state === null ? undefined : { query: async () => ({ state: place.state }) };
    Object.defineProperty(navigator, 'permissions', { value: permissions, configurable: true });
  };
  return place;
}

const kept = (data, at) => data && Response.json(data, { headers: { 'x-terminus-cached': String(at), date: new Date(at).toUTCString() } });

export async function openApp({
  hash = '',
  keptNext = null,
  keptDay = null,
  keptAt = Date.now(),
  wide = false,
  place = null,
  profile = PROFILE,
  early = false,
  controlled = false,
  lang = 'en',
  clock = '24',
  me = { email: 'a@u.nus.edu', onboarding: null },
  connection,
  keptMapAt = null,
  keptAfterMs = 0,
  onFirstFrame = () => {},
} = {}) {
  const { load } = visit(`https://terminus.run/app/${hash}`, '<div id="rail"></div><div id="root"></div>');
  globalThis.matchMedia = (q) => ({ matches: wide && /min-width/.test(q), addEventListener() {}, removeEventListener() {} });
  const asked = [];
  globalThis.caches = {
    match: async (url) => {
      if (keptAfterMs) await wait(keptAfterMs);
      return url === '/map/campus.pmtiles'
        ? keptMapAt && new Response('', { headers: { 'x-terminus-kept': String(keptMapAt) } })
        : ((/\/api\/me\/next\?/.test(url) ? kept(keptNext, keptAt) : kept(keptDay, keptAt)) ?? undefined);
    },
  };
  globalThis.fetch = (path, init = {}) => {
    const url = new URL(path, 'https://terminus.run');
    if (url.pathname === '/api/me') return Promise.resolve(Response.json(me));
    if (url.pathname === '/api/me/profile') return Promise.resolve(Response.json(profile));
    return new Promise((ok, fail) => {
      const one = {
        path: url.pathname,
        query: Object.fromEntries(url.searchParams),
        headers: init.headers,
        method: init.method ?? 'GET',
        done: false,
      };
      const finish = async (f, x) => {
        one.done = true;
        f(x);
        await drawn();
      };
      one.answer = (body, more) => finish(ok, Response.json(body, more));
      one.fails = () => finish(fail, new TypeError('offline'));
      asked.push(one);
    });
  };
  place?.install();
  useLang(lang);
  localStorage.setItem('terminus.clock', clock);
  Object.defineProperty(navigator, 'connection', { value: connection, configurable: true });
  const told = [];
  const worker = {
    controller: controlled ? { postMessage: (x) => told.push(x.kind) } : null,
    register: async () => {},
    addEventListener() {},
  };
  Object.defineProperty(navigator, 'serviceWorker', { value: worker, configurable: true });
  globalThis.terminusAsked = undefined;
  if (early) {
    vm.runInThisContext(read('app/early.js'));
    await settle(20);
    await wait(place ? 130 : 0);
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
  if (keptAfterMs) await wait(keptAfterMs + 20);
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
    marks: () => performance.getEntriesByType('measure').map(({ name }) => name),
    go: async (tab) => {
      location.hash = `#${tab}`;
      dispatchEvent(new Event('hashchange'));
      await wait(150);
      await drawn();
    },
  };
}

export const $ = (selector) => document.querySelector(selector);
export const foot = () => $('#tab-now .updated').textContent;
export const cardText = () => $('#tab-now .app-card .widget')?.textContent ?? null;
