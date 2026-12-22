import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import classBus from '../../../fixtures/answers/class-bus.json' with { type: 'json' };
import { page, settle } from './_dom.mjs';
import { memoryStorage, useLang } from './_web.mjs';

const PROFILE = { version: 1, places: [], trips: [], pinnedStops: [], seen: [], clock: 'auto' };
const LIVE = { ...classBus, card: { ...classBus.card, staleAt: null } };

let frames = [];
let copies = 0;
globalThis.sessionStorage = memoryStorage();
globalThis.setInterval = () => 0;
const realTimeout = globalThis.setTimeout;
globalThis.setTimeout = (f, ms, ...args) => {
  const timer = realTimeout(f, ms, ...args);
  return ms > 1_000 ? timer.unref() : timer;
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

function drawFrame() {
  const due = frames;
  frames = [];
  for (const f of due) f(performance.now());
}

function visit(url, html = '') {
  const w = page({ url, html });
  frames = [];
  globalThis.requestAnimationFrame = (f) => frames.push(f);
  useLang('en');
  const copy = ++copies;
  return { w, load: (path) => import(new URL(`../public/${path}?copy=${copy}`, import.meta.url).href) };
}

const hide = (hidden) => {
  Object.defineProperty(document, 'visibilityState', { value: hidden ? 'hidden' : 'visible', configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
};

const metrics = (D) => D.timings.map(({ metric, start }) => `${metric} ${start}`);

test('a wait ends on the frame after its end is noted, and once', async () => {
  const D = await visit('https://terminus.run/app/').load('account/dom.js');
  D.startTiming('map_first_bus');
  D.endTiming('map_first_bus');
  assert.deepEqual(D.timings, [], 'not before a frame is drawn');
  drawFrame();
  D.endTiming('map_first_bus');
  drawFrame();
  assert.deepEqual(metrics(D), ['map_first_bus cold']);
  assert.ok(D.timings[0].ms >= 0);
});

test('an end with no start, a dropped wait and a wait begun again count for nothing', async () => {
  const D = await visit('https://terminus.run/app/').load('account/dom.js');
  D.endTiming('profile_save');
  drawFrame();
  D.startTiming('profile_save');
  D.dropTiming('profile_save');
  D.endTiming('profile_save');
  drawFrame();
  D.startTiming('profile_save');
  D.endTiming('profile_save');
  D.startTiming('profile_save');
  drawFrame();
  assert.deepEqual(D.timings, []);
});

test('each tab is cold the first time and warm after, and one tab never ends the wait for another', async () => {
  const D = await visit('https://terminus.run/app/').load('account/dom.js');
  const open = (tab) => {
    D.startTiming('tab_switch', tab);
    D.endTiming('tab_switch', tab);
    drawFrame();
  };
  open('nearby');
  open('settings');
  open('nearby');
  D.startTiming('tab_switch', 'buses');
  D.endTiming('tab_switch', 'nearby');
  D.dropTiming('tab_switch', 'nearby');
  drawFrame();
  assert.deepEqual(metrics(D), ['tab_switch cold', 'tab_switch cold', 'tab_switch warm']);
  D.endTiming('tab_switch', 'buses');
  drawFrame();
  assert.equal(D.timings.length, 4);
});

test('a page put away forgets its waits, and one that is hidden starts none', async () => {
  const D = await visit('https://terminus.run/app/').load('account/dom.js');
  D.startTiming('launch_first_card');
  hide(true);
  D.startTiming('map_first_bus');
  hide(false);
  D.endTiming('launch_first_card');
  D.endTiming('map_first_bus');
  drawFrame();
  assert.deepEqual(D.timings, []);
});

test('a wait longer than the server takes is left out, and the list never grows past its limit', async () => {
  const D = await visit('https://terminus.run/app/').load('account/dom.js');
  D.startTiming('profile_save', 'profile_save', performance.now() - 120_001);
  D.endTiming('profile_save');
  drawFrame();
  assert.deepEqual(D.timings, []);
  for (let i = 0; i < 230; i++) {
    D.startTiming('profile_save');
    D.endTiming('profile_save');
    drawFrame();
  }
  assert.equal(D.timings.length, 200);
});

test('a carried wait goes on in the next page of the tab, once, and holds only its name and time', async () => {
  sessionStorage.clear();
  const first = await visit('https://terminus.run/account/').load('account/dom.js');
  first.startTiming('start_tap_next_screen', 'start_tap_next_screen', performance.now() - 500);
  first.carryTiming('start_tap_next_screen');
  const kept = JSON.parse(sessionStorage.getItem('terminus.carried'));
  assert.deepEqual([kept.length, kept[0], typeof kept[1]], [2, 'start_tap_next_screen', 'number']);
  const second = await visit('https://terminus.run/account/').load('account/dom.js');
  assert.equal(sessionStorage.getItem('terminus.carried'), null);
  second.endTiming('start_tap_next_screen');
  drawFrame();
  assert.deepEqual(metrics(second), ['start_tap_next_screen cold']);
  assert.ok(second.timings[0].ms >= 500);
  const third = await visit('https://terminus.run/account/').load('account/dom.js');
  third.endTiming('start_tap_next_screen');
  drawFrame();
  assert.deepEqual(third.timings, []);
});

test('developer tools read the same number as the app keeps', async () => {
  performance.clearMeasures();
  const D = await visit('https://terminus.run/app/').load('account/dom.js');
  D.startTiming('map_first_frame');
  D.endTiming('map_first_frame');
  drawFrame();
  const [entry] = performance.getEntriesByName('map_first_frame', 'measure');
  assert.deepEqual(entry.detail, { ms: D.timings[0].ms, start: 'cold' });
});

async function openApp({ hash = '', kept = null, carried = null } = {}) {
  sessionStorage.clear();
  if (carried) sessionStorage.setItem('terminus.carried', JSON.stringify([carried, performance.timeOrigin + performance.now()]));
  const answers = [];
  const asked = [];
  globalThis.caches = { match: async () => (kept ? Response.json(kept) : undefined) };
  window.caches = globalThis.caches;
  globalThis.fetch = (path) => {
    asked.push(path);
    if (String(path).startsWith('/api/me/next')) return new Promise((answer) => answers.push(answer));
    if (String(path).startsWith('/api/me/day')) return Promise.resolve(Response.json({ items: [] }));
    if (String(path).startsWith('/api/me/profile')) return Promise.resolve(Response.json(PROFILE));
    if (path === '/api/me') return Promise.resolve(Response.json({ email: 'a@u.nus.edu' }));
    return Promise.reject(new TypeError('offline'));
  };
  const { load } = visit(`https://terminus.run/app/${hash}`, '<div id="rail"></div><div id="root"></div>');
  Element.prototype.animate ??= () => ({ finished: Promise.resolve(), cancel() {} });
  globalThis.ResizeObserver ??= class {
    observe() {}
    disconnect() {}
  };
  const D = await load('account/dom.js');
  await load('app/app.js');
  await settle(20);
  return { D, answers, asked };
}

const drawn = async () => {
  await settle(5);
  drawFrame();
  await settle(5);
};

test('a kept card is the first card and never the fresh one, nor the first after setup', async () => {
  const { D, answers } = await openApp({ kept: LIVE, carried: 'onboarding_first_card' });
  await drawn();
  assert.deepEqual(metrics(D), ['launch_first_frame cold', 'launch_first_card cold']);
  answers[0](Response.json(LIVE, { headers: { 'x-terminus-cached': String(Date.now()) } }));
  await drawn();
  assert.equal(D.timings.length, 2, "the service worker's copy is not this launch's answer");
});

test("this launch's own answer ends all three waits for a card", async () => {
  const { D, answers } = await openApp({ carried: 'onboarding_first_card' });
  await drawn();
  assert.deepEqual(metrics(D), ['launch_first_frame cold']);
  answers[0](Response.json(LIVE));
  await drawn();
  assert.deepEqual(metrics(D).slice(1).sort(), ['launch_first_card cold', 'launch_fresh_card cold', 'onboarding_first_card cold']);
});

test('opened on another tab, the app times no card', async () => {
  const { D, answers } = await openApp({ hash: '#nearby', kept: LIVE });
  answers[0]?.(Response.json(LIVE));
  await drawn();
  assert.deepEqual(metrics(D), ['launch_first_frame cold']);
});
