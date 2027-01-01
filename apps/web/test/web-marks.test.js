import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import vm from 'node:vm';
import classBus from '../../../fixtures/answers/class-bus.json' with { type: 'json' };
import { dropTimers, pass } from './_clock.mjs';
import { page, settle } from './_dom.mjs';
import { memoryStorage, read, useLang } from './_web.mjs';

const PROFILE = { version: 1, places: [], trips: [], manual: [], pinnedStops: [], seen: [], clock: 'auto' };
const LIVE = { ...classBus, asOf: new Date().toISOString(), card: { ...classBus.card, staleAt: null } };

let frames = [];
let copies = 0;
globalThis.sessionStorage = memoryStorage();
globalThis.setInterval = () => 0;
globalThis.ResizeObserver ??= class {
  observe() {}
  disconnect() {}
};
const FAKE_MAP = `export class Map {
  constructor({ container }) { this.getContainer = () => container; this.heard = {}; this.sources = {}; this.touchZoomRotate = this.keyboard = { disableRotation() {} }; globalThis.fakeMap = this; }
  on(type, layer, f = layer) { (this.heard[type] ??= []).push(f); return this; }
  off(type, f) { this.heard[type] = (this.heard[type] ?? []).filter((g) => g !== f); }
  fire(type, event = {}) { for (const f of [...(this.heard[type] ?? [])]) f(event); }
  getSource(id) { return id === 'routes' ? this.sources.routes : { setData() {} }; }
  isSourceLoaded(id) { return id in this.sources; }
  getLayer() {} hasImage() {} addImage() {} addControl() {} resize() {} once() {} stop() {} setMaxBounds() {}
}
export class NavigationControl {}
export class Protocol {}
export const addProtocol = () => {};`;
registerHooks({
  resolve(spec, ctx, next) {
    if (/vendor\/(maplibre-gl|pmtiles)/.test(spec))
      return { url: `data:text/javascript,${encodeURIComponent(FAKE_MAP)}`, shortCircuit: true };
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
  dropTimers();
  Element.prototype.animate = (_, { duration }) => ({ finished: new Promise((done) => setTimeout(done, duration)), cancel() {} });
  globalThis.requestAnimationFrame = (f) => frames.push(f);
  globalThis.terminusOpenedHidden = false;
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

test('cold or warm is decided as the wait starts: one given up counts, one begun again before its end does not', async () => {
  const D = await visit('https://terminus.run/app/').load('account/dom.js');
  D.startTiming('tab_switch', 'buses');
  D.dropTiming('tab_switch');
  D.startTiming('tab_switch', 'buses');
  D.endTiming('tab_switch', 'buses');
  drawFrame();
  D.startTiming('profile_save');
  D.startTiming('profile_save');
  D.endTiming('profile_save');
  drawFrame();
  assert.deepEqual(metrics(D), ['tab_switch warm', 'profile_save cold']);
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

const seenHidden = (t, states) => {
  const real = performance.getEntriesByType.bind(performance);
  t.mock.method(performance, 'getEntriesByType', (type) => (type === 'visibility-state' ? states.map((name) => ({ name })) : real(type)));
};

for (const [name, states, flag, kept] of [
  ['the browser saw it hidden', ['hidden', 'visible'], false, []],
  ['the browser saw it always on screen', ['visible'], undefined, ['launch_first_frame cold']],
  ['the first script saw it hidden and the browser did not', ['visible'], true, []],
  ['only the first script saw it hidden', [], true, []],
  ['nothing can tell', [], undefined, []],
  ['the first script saw it always on screen', [], false, ['launch_first_frame cold']],
])
  test(`a page opened out of sight keeps no wait from before it was looked at: ${name}`, async (t) => {
    sessionStorage.setItem('terminus.carried', JSON.stringify(['onboarding_first_card', performance.timeOrigin + performance.now()]));
    const { load } = visit('https://terminus.run/app/');
    seenHidden(t, states);
    globalThis.terminusOpenedHidden = flag;
    const D = await load('account/dom.js');
    D.startTiming('launch_first_frame', 'launch_first_frame', 0);
    D.endTiming('launch_first_frame');
    D.endTiming('onboarding_first_card');
    drawFrame();
    assert.deepEqual(metrics(D), kept.length ? [...kept, 'onboarding_first_card cold'] : []);
    D.timings.length = 0;
    await settle(2);
    D.startTiming('profile_save');
    D.endTiming('profile_save');
    drawFrame();
    assert.deepEqual(metrics(D), ['profile_save cold'], 'a wait begun since then counts');
  });

test('the first script notes a page that was ever out of sight', () => {
  for (const [first, then, said] of [
    ['visible', 'visible', false],
    ['hidden', 'visible', true],
    ['visible', 'hidden', true],
  ]) {
    const heard = {};
    const doc = { visibilityState: first, addEventListener: (type, f) => (heard[type] = f) };
    const box = vm.createContext({ document: doc, addEventListener() {} });
    vm.runInContext(read('assets/errors.js'), box);
    doc.visibilityState = then;
    heard.visibilitychange();
    assert.equal(box.terminusOpenedHidden, said, `${first}, ${then}`);
  }
});

let located = null;

function forA(res) {
  res.headers.set('x-terminus-account', 'A');
  return res;
}

async function openApp({
  hash = '',
  kept = null,
  carried = null,
  added = [],
  signal = null,
  nearby = null,
  plan = Response.json({ items: [] }),
} = {}) {
  sessionStorage.clear();
  localStorage.setItem('added-places', JSON.stringify(added));
  if (carried) sessionStorage.setItem('terminus.carried', JSON.stringify([carried, performance.timeOrigin + performance.now()]));
  const answers = [];
  const asked = [];
  const state = { match: async () => new Response('one') };
  globalThis.caches = {
    open: async () => state,
    match: async () => (kept ? Response.json(kept, { headers: { 'x-terminus-whose': 'one' } }) : undefined),
  };
  globalThis.fetch = (path) => {
    asked.push(path);
    if (String(path).startsWith('/api/me/next')) return new Promise((answer) => answers.push(answer)).then(forA);
    if (String(path).startsWith('/api/me/day')) return Promise.resolve(plan).then(forA);
    if (String(path).startsWith('/api/me/profile')) return Promise.resolve(Response.json(PROFILE));
    if (nearby && String(path).startsWith('/api/me/nearby')) return Promise.resolve(Response.json(nearby));
    if (signal && String(path).startsWith('/api/me/signal')) return Promise.resolve(Response.json(signal));
    if (path === '/api/me') return Promise.resolve(Response.json({ accountTag: 'A' }));
    return Promise.reject(new TypeError('offline'));
  };
  const { load } = visit(`https://terminus.run/app/${hash}`, '<div id="rail"></div><div id="root"></div>');
  if (located) {
    const { state, getCurrentPosition } = located;
    Object.defineProperty(navigator, 'geolocation', { value: { getCurrentPosition }, configurable: true });
    Object.defineProperty(navigator, 'permissions', { value: state ? { query: async () => ({ state }) } : undefined, configurable: true });
  }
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
  assert.deepEqual(metrics(D), ['launch_first_card cold', 'launch_first_frame cold']);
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

const again = async () => {
  dispatchEvent(new Event('online'));
  await settle(20);
};

test('a launch whose answer fails times no card, however soon the next try brings one', async () => {
  const { D, answers } = await openApp({ carried: 'onboarding_first_card' });
  await drawn();
  answers[0](Response.json({ error: 'x' }, { status: 500 }));
  await settle(20);
  for (const metric of ['launch_first_card', 'launch_fresh_card', 'onboarding_first_card']) D.endTiming(metric);
  await drawn();
  assert.deepEqual(metrics(D), ['launch_first_frame cold'], 'dropped as it fails, not only at the next try');
  await again();
  assert.equal(answers.length, 2);
  answers[1](Response.json(LIVE));
  await drawn();
  assert.ok(document.querySelector('.app-card .widget'));
  assert.deepEqual(metrics(D), ['launch_first_frame cold']);
});

test("the service worker's copy in place of the answer ends the wait for a fresh card", async () => {
  const { D, answers } = await openApp({ carried: 'onboarding_first_card' });
  await drawn();
  answers[0](Response.json(LIVE, { headers: { 'x-terminus-cached': String(Date.now()) } }));
  await drawn();
  for (const metric of ['launch_fresh_card', 'onboarding_first_card']) D.endTiming(metric);
  await drawn();
  await again();
  answers[1](Response.json(LIVE));
  await drawn();
  assert.deepEqual(metrics(D), ['launch_first_frame cold', 'launch_first_card cold']);
});

const buttonSaying = (text) => [...document.querySelectorAll('#tab-now button')].find((b) => b.textContent.includes(text));
const SKIPPABLE = {
  ...LIVE,
  card: { ...LIVE.card, actions: [{ id: 'skipped', trip: 't', label: 'Not going' }] },
};

for (const [name, kept, act] of [
  ['another place chosen', null, () => buttonSaying('UTown stop').click()],
  ['another place chosen over a kept card', LIVE, () => buttonSaying('UTown stop').click()],
  ['a button on the kept card', SKIPPABLE, () => buttonSaying('Not going').click()],
])
  test(`a card that came of something done since is not the launch's: ${name}`, async () => {
    const { D, answers } = await openApp({
      kept,
      carried: 'onboarding_first_card',
      added: [{ to: 'UTOWN', label: 'UTown stop' }],
      signal: SKIPPABLE,
    });
    await drawn();
    act();
    await settle(20);
    assert.equal(answers.length, 2, 'asked again');
    answers[1](Response.json(LIVE));
    await drawn();
    answers[0](Response.json(LIVE));
    await drawn();
    assert.ok(document.querySelector('.app-card .widget'));
    assert.deepEqual(metrics(D), [...(kept ? ['launch_first_card cold'] : []), 'launch_first_frame cold']);
  });

test('back on Now with no card yet, another place chosen is no longer the wait for the tab', async () => {
  const { D, answers } = await openApp({ hash: '#nearby', added: [{ to: 'UTOWN', label: 'UTown stop' }] });
  location.hash = '#now';
  dispatchEvent(new Event('hashchange'));
  await pass(120);
  assert.equal(document.getElementById('tab-now').hidden, false);
  buttonSaying('UTown stop').click();
  await settle(20);
  answers.at(-1)(Response.json(LIVE));
  await drawn();
  assert.ok(document.querySelector('.app-card .widget'));
  assert.deepEqual(metrics(D), ['launch_first_frame cold']);
});

test('a better location found during the launch asks again, and that is still the launch', async () => {
  let found;
  const at = (latitude) => ({ coords: { latitude, longitude: 103.78, accuracy: 10 }, timestamp: Date.now() });
  located = {
    state: 'granted',
    getCurrentPosition: (ok, fail, { timeout }) => (timeout > 100 ? (found = ok) : setTimeout(fail, timeout, { code: 3 })),
  };
  const { D, answers } = await openApp({ carried: 'onboarding_first_card' });
  await pass(120);
  await settle(20);
  assert.equal(answers.length, 1, 'asked with no location at once');
  found(at(1.29));
  await settle(20);
  assert.equal(answers.length, 2);
  answers[1](Response.json(LIVE));
  await drawn();
  located = null;
  assert.deepEqual(metrics(D).slice(1).sort(), ['launch_first_card cold', 'launch_fresh_card cold', 'onboarding_first_card cold']);
});

for (const [state, kept] of [
  ['granted', ['launch_first_frame cold', 'tab_switch cold']],
  ['prompt', ['launch_first_frame cold']],
  [null, ['launch_first_frame cold']],
])
  test(`Nearby is timed only when no prompt can be in the way: ${state ?? 'the browser does not say'}`, async () => {
    const fix = { coords: { latitude: 1.29, longitude: 103.78, accuracy: 10 }, timestamp: Date.now() };
    located = { state, getCurrentPosition: (ok) => setTimeout(ok, 20, fix) };
    const { D, asked } = await openApp({ nearby: { stops: [{ stop: { code: 'PGP', name: 'PGP' }, board: [] }] } });
    await drawn();
    location.hash = '#nearby';
    dispatchEvent(new Event('hashchange'));
    await pass(140);
    await settle(20);
    await drawn();
    located = null;
    assert.ok(asked.some((path) => String(path).startsWith('/api/me/nearby')));
    assert.ok(document.querySelector('.nb-updated'));
    assert.deepEqual(metrics(D), kept);
  });

for (const [name, bad] of [
  ['counts', '/api/lines'],
  ['stops', '/api/campus'],
])
  test(`Stops whose ${name} failed time nothing, nor when opened again before the next try`, async () => {
    const { load } = visit('https://terminus.run/app/#buses/services', '<div id="root"></div>');
    const good = { '/api/lines': { lines: { D2: 1 } }, '/api/campus': { stops: [], routes: {} }, '/api/me/profile': PROFILE };
    globalThis.fetch = async (path) => Response.json(good[path] ?? {}, { status: path === bad ? 500 : 200 });
    const D = await load('account/dom.js');
    const B = await load('app/buses.js');
    const P = await load('account/profile.js');
    const { html, render } = await load('assets/ui.js');
    const root = document.getElementById('root');
    for (const time of ['first', 'again']) {
      D.startTiming('tab_switch', 'buses');
      render(html`<${B.BusesTab} visible=${true} />`, root);
      for (let i = 0; i < 5; i++) await drawn();
      P.campus.set(good['/api/campus']);
      B.outs.set(good['/api/lines'].lines);
      drawFrame();
      assert.deepEqual(D.timings, [], time);
      render(null, root);
      (bad === '/api/lines' ? B.outs : P.campus).set(null);
    }
  });

const CAMPUS = {
  stops: [{ code: 'PGP', name: 'PGP', lat: 1.29, lon: 103.78, services: ['D2'] }],
  routes: { D2: { color: '#123456', line: [] } },
};

async function openMap(answer) {
  const { load } = visit('https://terminus.run/app/#map', '<div id="root"></div>');
  globalThis.fetch = async (path) => answer(String(path));
  const D = await load('account/dom.js');
  const { MapTab } = await load('app/map.js');
  const { html, render } = await load('assets/ui.js');
  D.startTiming('map_first_frame');
  globalThis.fakeMap = null;
  const pen = new Proxy({}, { get: () => () => ({}) });
  Object.getPrototypeOf(document.createElement('canvas')).getContext = () => pen;
  render(html`<${MapTab} visible=${true} />`, document.getElementById('root'));
  for (let i = 0; i < 200 && !globalThis.fakeMap && !document.querySelector('.map-empty'); i++) await drawn();
  await settle();
  return { D, close: () => render(null, document.getElementById('root')) };
}

test('live buses that fail, are not available or are out of date time no first bus', async () => {
  const buses = [{ id: 'a', lat: 1.29, lon: 103.78 }];
  const good = { available: true, buses };
  for (const [name, bad] of [
    ['failed', () => Response.json({}, { status: 500 })],
    ['not available', () => Response.json({ available: false, buses: [] })],
    ['out of date', () => Response.json({ ...good, stale: true })],
    ['none', null],
  ]) {
    let failing = Boolean(bad);
    const { D, close } = await openMap((path) => (path === '/api/campus' ? Response.json(CAMPUS) : failing ? bad() : Response.json(good)));
    const pill = document.querySelector('.map-pills button');
    pill.click();
    await drawn();
    failing = false;
    document.dispatchEvent(new Event('visibilitychange'));
    await settle(20);
    drawFrame();
    assert.match(document.querySelector('.map-status')?.textContent ?? '', /1 bus on D2/, name);
    assert.deepEqual(metrics(D), bad ? [] : ['map_first_bus cold'], name);
    close();
  }
});

test('a map that could not be built, or whose style failed, times no first frame', async (t) => {
  const lines = async (D) => {
    fakeMap.sources.routes = {};
    fakeMap.fire('render');
    drawFrame();
    return metrics(D);
  };
  const whole = await openMap(() => Response.json(CAMPUS));
  assert.deepEqual(await lines(whole.D), ['map_first_frame cold']);
  whole.close();

  const logged = t.mock.method(console, 'error', () => {});
  const styleless = await openMap(() => Response.json(CAMPUS));
  const err = new Error('style.json: 500');
  fakeMap.fire('error', { error: err });
  assert.deepEqual(await lines(styleless.D), []);
  assert.deepEqual(logged.mock.calls.at(-1)?.arguments, [err], 'still in the console, as when nobody listens');
  styleless.close();

  const tileless = await openMap(() => Response.json(CAMPUS));
  fakeMap.sources.routes = {};
  fakeMap.fire('error', { error: new Error('a tile') });
  assert.deepEqual(await lines(tileless.D), ['map_first_frame cold'], 'a tile is not the route lines');
  tileless.close();

  const { D, close } = await openMap(() => Response.json({}, { status: 500 }));
  D.endTiming('map_first_frame');
  drawFrame();
  assert.deepEqual(D.timings, []);
  close();
});

test('setup whose last save fails times no first card', async () => {
  sessionStorage.clear();
  const { load } = visit('https://terminus.run/account/?next=/app/', '<div id="root"></div>');
  const D = await load('account/dom.js');
  const { Onboarding } = await load('account/onboarding.js');
  const pages = await load('account/settings-pages.js');
  const P = await load('account/profile.js');
  const { html, render } = await load('assets/ui.js');
  P.campus.set(CAMPUS);
  for (const status of [500, 200]) {
    globalThis.fetch = async () => Response.json(PROFILE, { status });
    P.profile.set(PROFILE);
    render(html`<${Onboarding} pages=${pages} onDone=${() => {}} />`, document.getElementById('root'));
    await settle();
    document.querySelector('.ob-top .link-btn').click();
    await settle(20);
    D.endTiming('onboarding_first_card');
    drawFrame();
    assert.equal(D.timings.length, status === 200 ? 1 : 0, String(status));
    render(null, document.getElementById('root'));
  }
});

async function endSetup() {
  sessionStorage.clear();
  const { load } = visit('https://terminus.run/account/?next=/app/', '<div id="root"></div>');
  const { Onboarding } = await load('account/onboarding.js');
  const pages = await load('account/settings-pages.js');
  const P = await load('account/profile.js');
  const { html, render } = await load('assets/ui.js');
  P.campus.set(CAMPUS);
  P.profile.set(PROFILE);
  const saves = [];
  let left = 0;
  globalThis.fetch = (path, init) =>
    init?.method === 'PUT' ? new Promise((answer) => saves.push(answer)) : Promise.resolve(Response.json(PROFILE));
  let said = null;
  render(html`<${Onboarding} pages=${pages} onDone=${(failed) => (left++, (said = failed))} />`, document.getElementById('root'));
  await settle();
  const skip = () => document.querySelector('.ob-top .link-btn').click();
  skip();
  await settle(20);
  skip();
  return {
    saves,
    left: () => left,
    said: () => said,
    leaving: () => Boolean(document.querySelector('.onboard.leaving')),
    close: () => render(null, document.getElementById('root')),
  };
}

test('setup leaves the screen while its last save is on its way, and goes on once both are done', async () => {
  const s = await endSetup();
  assert.equal(s.leaving(), true);
  assert.equal(s.saves.length, 1, 'a second tap saves nothing more');
  await pass(240);
  assert.equal(s.left(), 0, 'not before the save has landed');
  s.saves[0](Response.json(PROFILE));
  await settle(20);
  assert.equal(s.left(), 1);
  s.close();
});

test('setup goes on when its last save fails, saying so, and comes back while one takes long enough to leave the page empty', async () => {
  const failed = await endSetup();
  failed.saves[0](Response.json({ error: 'x' }, { status: 500 }));
  await pass(240);
  assert.deepEqual([failed.left(), failed.said()], [1, 'Not saved. X.']);
  failed.close();
  const slow = await endSetup();
  await pass(1_000);
  assert.deepEqual([slow.leaving(), slow.left()], [false, 0]);
  slow.saves[0](Response.json(PROFILE));
  await settle(20);
  assert.equal(slow.leaving(), true);
  await pass(240);
  assert.equal(slow.left(), 1);
  slow.close();
});

async function openWithPush({ key = 'AAAA', madeWith = null, answer = null } = {}) {
  const posted = [];
  const remade = [];
  let ended = 0;
  const sub = { toJSON: () => ({ endpoint: 'https://push.example/1' }) };
  const made = { ...sub, options: { applicationServerKey: madeWith?.buffer }, unsubscribe: async () => ++ended };
  const subscribe = async ({ applicationServerKey }) => (remade.push([...applicationServerKey]), sub);
  const pushManager = { getSubscription: async () => made, subscribe };
  const { w, load } = visit('https://terminus.run/app/', '<div id="rail"></div><div id="root"></div>');
  const worker = { register: async () => {}, addEventListener() {}, ready: Promise.resolve({ pushManager }) };
  Object.defineProperty(navigator, 'serviceWorker', { value: worker, configurable: true });
  globalThis.PushManager = window.PushManager = class {};
  globalThis.Notification = window.Notification = { permission: 'granted', requestPermission: async () => 'granted' };
  globalThis.caches = window.caches = { match: async () => undefined };
  localStorage.setItem('terminus.push-account', 'A');
  const asked = [];
  const of = { headers: { 'x-terminus-account': 'A' } };
  globalThis.fetch = async (path, init) => {
    if (init?.method === 'POST') posted.push(path);
    else asked.push(String(path).split('?')[0]);
    if (path === '/api/me/push/key') return Response.json({ key });
    if (path === '/api/me/push' && answer) return answer();
    if (String(path).startsWith('/api/me/next')) return Response.json(LIVE, of);
    if (path === '/api/me/profile') return Response.json(PROFILE);
    if (path === '/api/campus') return Response.json(CAMPUS);
    return Response.json({ items: [], choices: [], keys: [], devices: [], accountTag: 'A' }, of);
  };
  await load('app/app.js');
  await settle(30);
  const close = () => {
    delete globalThis.PushManager;
    delete globalThis.Notification;
    w.close?.();
  };
  return { asked, posted, remade, ended: () => ended, close };
}

test('a launch with notifications on sends its subscription again, and asks for the card and the day once', async () => {
  const { asked, posted, close } = await openWithPush();
  assert.deepEqual(posted, ['/api/me/push']);
  assert.deepEqual(asked.sort(), ['/api/me', '/api/me/day', '/api/me/next', '/api/me/push/key']);
  close();
});

test('a browser whose subscription is refused is told to try another, not what the server wanted', async () => {
  const answer = () => Response.json({ error: 'send subscription: an https endpoint' }, { status: 400 });
  const { close } = await openWithPush({ answer });
  location.hash = '#settings/notifications';
  window.dispatchEvent(new window.Event('hashchange'));
  await pass(300);
  await settle(50);
  await drawn();
  document.querySelector('#notify-on').click();
  await settle(30);
  await drawn();
  assert.equal(
    document.querySelector('label[for="notify-on"] .field-sub').textContent,
    "This browser can't get reminders. Try another browser.",
  );
  assert.equal(document.querySelector('#notify-on').checked, false);
  close();
});

test("notifications made with the server's key are kept, and ones made with any other key are made again with it", async () => {
  const bytes = Uint8Array.from({ length: 65 }, (_, i) => (i ? (i * 37 + 214) % 256 : 4));
  const key = Buffer.from(bytes).toString('base64url');
  assert.ok(key.includes('-') && key.includes('_'));
  const same = await openWithPush({ key, madeWith: bytes });
  assert.deepEqual([same.ended(), same.remade, same.posted], [0, [], ['/api/me/push']]);
  same.close();
  for (const madeWith of [bytes.with(64, bytes[64] ^ 1), bytes.with(0, 5), bytes.slice(0, 64), Uint8Array.of(...bytes, 0)]) {
    const other = await openWithPush({ key, madeWith });
    assert.deepEqual([other.ended(), other.remade, other.posted], [1, [[...bytes]], ['/api/me/push']]);
    other.close();
  }
});

const defer = () => {
  let done;
  const answer = new Promise((resolve) => (done = resolve));
  return { answer, done };
};

async function openTagged({
  isOn = false,
  owner = isOn ? 'A' : null,
  hash = '#settings/notifications',
  holdAtLaunch = null,
  after = null,
  failures = 0,
} = {}) {
  const held = new Map();
  const reached = [];
  const hold = (step) => held.set(step, defer());
  const at = async (step, value) => {
    reached.push(step);
    await held.get(step)?.answer;
    return typeof value === 'function' ? value() : value;
  };
  const writes = [];
  const ended = [];
  const browser = after ?? { who: 'A', sub: null, permission: isOn ? 'granted' : 'default' };
  const makeSub = () => ({
    toJSON: () => ({ endpoint: 'https://push.example/1' }),
    unsubscribe: () => at('end', () => (ended.push(browser.who), (browser.sub = null), true)),
  });
  if (isOn) browser.sub = makeSub();
  const pushManager = {
    getSubscription: () => at('find', () => browser.sub),
    subscribe: () => at('make', () => (browser.cannotMake ? Promise.reject(new Error('push service')) : (browser.sub = makeSub()))),
  };
  if (holdAtLaunch) hold(holdAtLaunch);
  const { load } = visit(`https://terminus.run/app/${hash}`, '<div id="rail"></div><div id="root"></div>');
  if (!after) localStorage.clear();
  if (owner) localStorage.setItem('terminus.push-account', owner);
  localStorage.setItem('added-places', JSON.stringify([{ to: 'UTOWN', label: 'UTown stop' }]));
  const worker = {
    register: async () => {},
    addEventListener() {},
    getRegistration: async () => ({ pushManager }),
    get ready() {
      return at('ready', { pushManager });
    },
  };
  Object.defineProperty(navigator, 'serviceWorker', { value: worker, configurable: true });
  const getCurrentPosition = (_, fail) => at('place').then(() => fail({ code: 3 }));
  Object.defineProperty(navigator, 'geolocation', { value: { getCurrentPosition }, configurable: true });
  let permissionChanged;
  const placeStatus = { state: 'granted', addEventListener() {} };
  const permissionStatus = { state: 'granted', addEventListener: (_, listener) => (permissionChanged = listener) };
  const query = async ({ name }) => (name === 'geolocation' ? placeStatus : permissionStatus);
  Object.defineProperty(navigator, 'permissions', { value: { query }, configurable: true });
  globalThis.PushManager = window.PushManager = class {};
  globalThis.Notification = window.Notification = {
    permission: browser.permission,
    requestPermission: () => at('permission', () => (browser.permission === 'denied' ? 'denied' : (browser.permission = 'granted'))),
  };
  globalThis.caches = window.caches = { match: async () => undefined };
  const refused = new Set();
  globalThis.fetch = async (path, init = {}) => {
    const url = String(path).split('?')[0];
    const method = init.method ?? 'GET';
    if (url === '/api/me' && failures > 0) {
      failures--;
      throw new TypeError('offline');
    }
    if (method !== 'GET' && url !== '/api/me/profile') {
      writes.push(`${method} ${url} ${init.headers['x-terminus-account']}`);
      return at(`${method} ${url}`, () => (refused.has(url) ? Response.json({ error: 'try later' }, { status: 503 }) : Response.json({})));
    }
    if (url === '/api/me') {
      const { who } = browser;
      return at('me', () => Response.json({ accountTag: who }));
    }
    if (url === '/api/me/push/key') return at('key', () => Response.json({ key: 'AAAA' }));
    if (url === '/api/me/next') return Response.json(LIVE);
    if (url === '/api/me/profile') return Response.json(PROFILE);
    if (url === '/api/campus') return Response.json(CAMPUS);
    return Response.json({ items: [], choices: [], keys: [], devices: [], accountTag: browser.who });
  };
  await load('app/app.js');
  const shown = async () => {
    await pass(300);
    await settle(50);
    await drawn();
  };
  await shown();
  return {
    browser,
    writes,
    ended,
    reached,
    hold,
    shown,
    refuse: (url) => refused.add(url),
    allow: (url) => refused.delete(url),
    failsToSayWho: () => void (failures = 1),
    failuresLeft: () => failures,
    changesTo: async (permission, { told = false } = {}) => {
      Notification.permission = browser.permission = permission;
      if (permission === 'denied') browser.sub = null;
      if (told) permissionChanged();
      else document.dispatchEvent(new window.Event('visibilitychange'));
      await shown();
    },
    answersPrompt: (permission) => {
      Notification.requestPermission = async () => (Notification.permission = browser.permission = permission);
    },
    release: async (step) => {
      held.get(step).done();
      held.delete(step);
      await shown();
    },
    holdsOnlyThose: (step) => {
      const { done } = held.get(step);
      held.delete(step);
      return async () => {
        done();
        await shown();
      };
    },
    becomes: async (next) => {
      browser.who = next;
      window.dispatchEvent(Object.assign(new Event('storage'), { key: 'terminus.account', newValue: `${next}` }));
      await shown();
      assert.equal(localStorage.getItem('terminus.account'), `${next}`);
    },
    signsOut: async () => {
      const { forgetAccountHere } = await load('account/dom.js');
      await forgetAccountHere();
    },
    close: () => {
      delete globalThis.PushManager;
      delete globalThis.Notification;
      delete navigator.geolocation;
      delete navigator.permissions;
    },
  };
}

const reminders = () => document.querySelector('#notify-on');
const remindersSay = () => document.querySelector('label[for="notify-on"] .field-sub').textContent;
const REMINDER = '5 min before you leave';
const BLOCKED = 'Allow notifications for this site in your browser settings.';
const switchShows = () => ({ true: 'on', false: 'off' })[reminders()?.checked] ?? 'none';
const summarySays = () =>
  [...document.querySelectorAll('.row-sum')].find((sum) => sum.parentElement.textContent.startsWith('Notifications'))?.textContent;
const toastSays = () => document.querySelector('.toast.show')?.textContent.trim() ?? '';

for (const told of [false, true])
  test(`allowing a blocked site clears the warning ${told ? 'as the browser says so' : 'on coming back'}, and turns nothing on`, async () => {
    const W = await openTagged();
    await W.changesTo('denied', { told });
    assert.deepEqual([switchShows(), remindersSay()], ['off', REMINDER], 'nothing is warned about until it is tapped');
    reminders().click();
    await W.shown();
    assert.deepEqual([switchShows(), remindersSay()], ['off', BLOCKED]);
    await W.changesTo('granted', { told });
    assert.deepEqual([switchShows(), remindersSay(), toastSays()], ['off', REMINDER, 'Notifications allowed']);
    assert.deepEqual(W.writes, []);
    W.close();
  });

test('a browser that would ask again says nothing was allowed', async () => {
  const W = await openTagged();
  await W.changesTo('denied');
  reminders().click();
  await W.shown();
  assert.equal(remindersSay(), BLOCKED);
  await W.changesTo('default');
  assert.deepEqual([switchShows(), remindersSay()], ['off', REMINDER]);
  assert.notEqual(toastSays(), 'Notifications allowed');
  W.close();
});

test('a browser set back to asking forgets that reminders were on', async () => {
  let W = await openTagged({ isOn: true });
  W.writes.length = 0;
  W.browser.sub = null;
  await W.changesTo('default');
  assert.deepEqual([switchShows(), remindersSay(), pushOwner()], ['off', REMINDER, 'A']);
  await W.changesTo('granted');
  assert.deepEqual([switchShows(), W.writes], ['off', []], 'allowed some other way');
  W = await relaunch(W, 'A');
  assert.deepEqual([switchShows(), W.writes], ['off', []], 'after a reload too');
  W.close();
});

test('reminders that were on stay on with the warning while the site is blocked, and work again once it is allowed', async () => {
  let W = await openTagged({ isOn: true });
  assert.equal(reminders().checked, true);
  W.writes.length = 0;
  await W.changesTo('denied');
  assert.deepEqual([switchShows(), remindersSay(), summarySays()], ['on', BLOCKED, 'Off']);
  assert.deepEqual(W.writes, []);

  W = await relaunch(W, 'A');
  assert.deepEqual([switchShows(), remindersSay(), W.writes], ['on', BLOCKED, []], 'after a reload too');
  await W.changesTo('granted');
  assert.deepEqual([switchShows(), remindersSay()], ['on', REMINDER]);
  assert.ok(W.browser.sub, 'the browser dropped the last one');
  assert.deepEqual(W.writes, ['POST /api/me/push A']);
  W.close();
});

test('reminders the browser could not bring back when the site was allowed again are still chosen', async () => {
  let W = await openTagged({ isOn: true });
  await W.changesTo('denied');
  W.browser.cannotMake = true;
  await W.changesTo('granted');
  assert.equal(switchShows(), 'off');
  W.browser.cannotMake = false;
  W = await relaunch(W, 'A');
  assert.deepEqual([switchShows(), W.writes], ['on', ['POST /api/me/push A']]);
  W.close();
});

test('reminders turned off while the site is blocked lose the warning and stay off', async () => {
  let W = await openTagged({ isOn: true });
  W.writes.length = 0;
  await W.changesTo('denied');
  reminders().click();
  await W.shown();
  assert.deepEqual([switchShows(), remindersSay()], ['off', REMINDER]);
  assert.deepEqual(W.writes, ['DELETE /api/me/push A']);
  await W.changesTo('granted');
  assert.deepEqual([switchShows(), W.browser.sub], ['off', null]);
  W = await relaunch(W, 'A');
  assert.deepEqual([switchShows(), W.writes], ['off', []]);
  W.close();
});

for (const next of ['A', 'B'])
  test(`signing out keeps the code of the timetable that had reminders, and ${next === 'A' ? 'the same one paired again' : 'the next one'} starts with them off`, async () => {
    let W = await openTagged({ isOn: true });
    assert.equal(pushOwner(), 'A+');
    await W.signsOut();
    assert.equal(pushOwner(), 'A');
    W = await relaunch(W, next);
    assert.deepEqual([switchShows(), W.writes, pushOwner()], ['off', [], 'A']);
    await W.changesTo('denied');
    assert.deepEqual([switchShows(), remindersSay()], ['off', REMINDER]);
    await W.changesTo('granted');
    assert.deepEqual([switchShows(), W.writes], ['off', []]);
    W.close();
  });

test('reminders turned off before this was kept are not turned on by allowing the site', async () => {
  const W = await openTagged({ owner: 'A' });
  await W.changesTo('denied');
  assert.deepEqual([switchShows(), remindersSay()], ['off', REMINDER]);
  await W.changesTo('granted');
  assert.deepEqual([switchShows(), W.writes], ['off', []]);
  W.close();
});

test('one account’s choice is not the next one’s while the site is blocked', async () => {
  const W = await openTagged({ isOn: true });
  await W.changesTo('denied');
  await W.becomes('B');
  assert.deepEqual([switchShows(), remindersSay()], ['off', REMINDER]);
  W.close();
});

for (const [answer, says] of [
  ['default', REMINDER],
  ['denied', BLOCKED],
])
  test(`a prompt answered ${answer} ${answer === 'denied' ? 'sends the rider to browser settings' : 'can be asked again'}`, async () => {
    const W = await openTagged();
    W.answersPrompt(answer);
    reminders().click();
    await W.shown();
    assert.deepEqual([switchShows(), remindersSay()], ['off', says]);
    W.close();
  });

test('coming back with nothing changed asks for nothing', async () => {
  const W = await openTagged({ isOn: true });
  const before = W.writes.length;
  await W.changesTo('granted');
  assert.equal(W.writes.length, before);
  assert.equal(reminders().checked, true);
  W.close();
});

for (const step of ['permission', 'ready', 'key', 'find', 'make'])
  test(`reminders being turned on stop when the page becomes another account: ${step}`, async () => {
    const W = await openTagged();
    W.hold(step);
    reminders().click();
    await W.shown();
    assert.ok(W.reached.includes(step), 'waiting on it');
    await W.becomes('B');
    await W.release(step);
    assert.deepEqual(W.writes, []);
    assert.deepEqual([reminders().checked, reminders().disabled, remindersSay()], [false, false, REMINDER]);
    reminders().click();
    await W.shown();
    assert.deepEqual(W.writes, ['POST /api/me/push B'], 'its own press still works');
    assert.equal(reminders().checked, true);
    W.close();
  });

for (const isRefused of [false, true])
  test(`a late answer to turning reminders on says nothing to the next account: ${isRefused ? 'refused' : 'taken'}`, async () => {
    const W = await openTagged();
    if (isRefused) W.refuse('/api/me/push');
    W.hold('POST /api/me/push');
    reminders().click();
    await W.shown();
    await W.becomes('B');
    await W.release('POST /api/me/push');
    assert.deepEqual(W.writes, ['POST /api/me/push A']);
    assert.deepEqual([reminders().checked, remindersSay()], [false, REMINDER]);
    W.close();
  });

for (const [step, ended] of [
  ['ready', []],
  ['find', []],
  ['end', ['B']],
])
  test(`reminders being turned off stop when the page becomes another account: ${step}`, async () => {
    const W = await openTagged({ isOn: true });
    assert.equal(reminders().checked, true);
    W.writes.length = W.reached.length = 0;
    W.hold(step);
    reminders().click();
    await W.shown();
    assert.ok(W.reached.includes(step), 'waiting on it');
    await W.becomes('B');
    await W.release(step);
    assert.deepEqual(W.writes, []);
    assert.deepEqual(W.ended, ended, 'only what was already being ended');
    assert.deepEqual([reminders().checked, remindersSay()], [false, REMINDER]);
    W.close();
  });

test('a late answer to turning reminders off leaves the next account with what it chose', async () => {
  const W = await openTagged({ isOn: true });
  W.writes.length = 0;
  W.hold('DELETE /api/me/push');
  reminders().click();
  await W.shown();
  await W.becomes('B');
  reminders().click();
  await W.shown();
  assert.equal(reminders().checked, true);
  await W.release('DELETE /api/me/push');
  assert.deepEqual(W.writes, ['DELETE /api/me/push A', 'POST /api/me/push B']);
  assert.equal(reminders().checked, true);
  W.close();
});

for (const step of ['ready', 'find', 'key', 'POST /api/me/push'])
  test(`the subscription sent again at launch stops when the page becomes another account: ${step}`, async () => {
    const W = await openTagged({ isOn: true, holdAtLaunch: step });
    assert.ok(W.reached.includes(step), 'waiting on it');
    await W.becomes('B');
    await W.release(step);
    assert.deepEqual(W.writes, step.startsWith('POST') ? ['POST /api/me/push A'] : []);
    assert.equal(reminders().checked, false);
    W.close();
  });

const relaunch = (W, who) => {
  W.close();
  return openTagged({ after: { ...W.browser, who } });
};

test('a subscription one account asked for is not sent for the next one until it asks too', async () => {
  let W = await openTagged();
  W.hold('make');
  reminders().click();
  await W.shown();
  await W.becomes('B');
  await W.release('make');
  assert.deepEqual(W.writes, []);

  W = await relaunch(W, 'B');
  assert.deepEqual([W.writes, W.ended, reminders().checked], [[], [], false]);
  assert.ok(W.browser.sub, 'left for a tab that may be using it');
  reminders().click();
  await W.shown();
  assert.deepEqual([W.writes, reminders().checked], [['POST /api/me/push B'], true]);

  W = await relaunch(W, 'B');
  assert.deepEqual([W.writes, reminders().checked], [['POST /api/me/push B'], true]);
  W = await relaunch(W, 'A');
  assert.deepEqual([W.writes, reminders().checked], [[], false]);
  W.close();
});

test('a new subscription is not taken for one the last account asked for', async () => {
  let W = await openTagged({ isOn: true });
  reminders().click();
  await W.shown();
  assert.equal(W.browser.sub, null);
  await W.becomes('B');
  W.hold('make');
  reminders().click();
  await W.shown();
  await W.becomes('A');
  await W.release('make');
  W = await relaunch(W, 'A');
  assert.deepEqual([W.writes, reminders().checked], [[], false]);
  W = await relaunch(W, 'B');
  assert.deepEqual([W.writes, reminders().checked], [['POST /api/me/push B'], true]);
  W.close();
});

test('a subscription made as the page closes is sent when the same account opens it again', async () => {
  let W = await openTagged();
  W.hold('POST /api/me/push');
  reminders().click();
  await W.shown();
  W = await relaunch(W, 'A');
  assert.deepEqual([W.writes, reminders().checked], [['POST /api/me/push A'], true]);
  W.close();
});

const pushOwner = () => localStorage.getItem('terminus.push-account');

test('a subscription with no noted owner is sent only once an account asks, and is its own only once taken', async () => {
  let W = await openTagged({ isOn: true, owner: null });
  assert.deepEqual([W.writes, W.ended, reminders().checked, pushOwner()], [[], [], false, null]);
  W = await relaunch(W, 'B');
  assert.deepEqual([W.writes, reminders().checked, pushOwner()], [[], false, null]);
  W.refuse('/api/me/push');
  reminders().click();
  await W.shown();
  assert.deepEqual([W.writes, reminders().checked, pushOwner()], [['POST /api/me/push B'], false, null]);
  W.allow('/api/me/push');
  reminders().click();
  await W.shown();
  assert.deepEqual([reminders().checked, pushOwner()], [true, 'B+']);
  W = await relaunch(W, 'B');
  assert.deepEqual([W.writes, reminders().checked], [['POST /api/me/push B'], true]);
  W.close();
});

test('a subscription is not sent at launch when the browser keeps nothing', async (t) => {
  const kept = globalThis.localStorage;
  t.after(() => Object.defineProperty(globalThis, 'localStorage', { value: kept, configurable: true, writable: true }));
  let W = await openTagged({ isOn: true });
  W.close();
  const refuse = () => {
    throw new Error('SecurityError');
  };
  const blocked = { getItem: refuse, setItem: () => {}, removeItem: refuse, clear() {} };
  Object.defineProperty(globalThis, 'localStorage', { value: blocked, configurable: true, writable: true });
  W = await relaunch(W, 'A');
  assert.deepEqual([W.writes, reminders().checked], [[], false]);
  W.close();
});

for (const owner of [null, 'A'])
  test(`a subscription is not sent at launch before the account is known: ${owner ?? 'no'} owner noted`, async () => {
    const W = await openTagged({ isOn: true, owner, failures: Infinity });
    assert.deepEqual([W.writes, reminders()?.checked ?? false, pushOwner()], [[], false, owner]);
    W.close();
  });

test('a refused press in a tab left on another account does not take the subscription over', async () => {
  let W = await openTagged();
  await W.becomes('B');
  reminders().click();
  await W.shown();
  W = await relaunch(W, 'A');
  W.refuse('/api/me/push');
  reminders().click();
  await W.shown();
  assert.deepEqual([W.writes, reminders().checked], [['POST /api/me/push A'], false]);
  W = await relaunch(W, 'B');
  assert.deepEqual([W.writes, reminders().checked], [['POST /api/me/push B'], true]);
  W.close();
});

test('two accounts turning reminders on at once leave them with the one the server took', async () => {
  let W = await openTagged();
  W.hold('make');
  reminders().click();
  await W.shown();
  localStorage.setItem('terminus.push-account', 'B');
  await W.release('make');
  W = await relaunch(W, 'A');
  assert.deepEqual([W.writes, reminders().checked], [['POST /api/me/push A'], true]);
  W.close();
});

test('reminders stay as they were when the page loses its account for a moment, and are off for another one', async () => {
  const W = await openTagged({ isOn: true });
  W.failsToSayWho();
  window.dispatchEvent(Object.assign(new Event('storage'), { key: 'terminus.account', newValue: 'B' }));
  await W.shown();
  assert.equal(W.failuresLeft(), 0);
  assert.equal(reminders().checked, true);
  await W.becomes('B');
  assert.equal(reminders().checked, false);
  assert.deepEqual(W.writes, ['POST /api/me/push A']);
  W.close();
});

test('reminders an account left on are on again when the page comes back to it', async () => {
  const W = await openTagged({ isOn: true });
  await W.becomes('B');
  assert.equal(reminders().checked, false);
  await W.becomes('A');
  assert.deepEqual([reminders().checked, pushOwner()], [true, 'A+']);
  assert.deepEqual(W.writes, ['POST /api/me/push A', 'POST /api/me/push A']);
  W.close();
});

test('reminders are on once a launch that could not say who is signed in finds out', async () => {
  const W = await openTagged({ isOn: true, failures: 1, hash: '#now' });
  assert.deepEqual(W.writes, []);
  window.dispatchEvent(new Event('online'));
  await W.shown();
  location.hash = '#settings/notifications';
  window.dispatchEvent(new Event('hashchange'));
  await W.shown();
  assert.deepEqual([W.writes, reminders().checked], [['POST /api/me/push A'], true]);
  W.close();
});

test('a refused resend from the launch does not turn off reminders the person has turned on since', async () => {
  const W = await openTagged({ isOn: true, holdAtLaunch: 'POST /api/me/push' });
  const resend = W.holdsOnlyThose('POST /api/me/push');
  reminders().click();
  await W.shown();
  assert.equal(reminders().checked, true);
  W.refuse('/api/me/push');
  await resend();
  assert.equal(reminders().checked, true);
  W.close();
});

test('an account another tab names while the page is still checking is asked for again', async () => {
  const W = await openTagged();
  const says = async (who) => {
    W.browser.who = who;
    localStorage.setItem('terminus.account', `${who}`);
    window.dispatchEvent(Object.assign(new Event('storage'), { key: 'terminus.account', newValue: `${who}` }));
    await W.shown();
  };
  W.hold('me');
  await says('B');
  await says('C');
  await W.release('me');
  assert.equal(localStorage.getItem('terminus.account'), 'C');
  W.close();
});

test('a live card is drawn as soon as it comes, and today when its own answer does', async () => {
  let answerDay;
  const { D, answers } = await openApp({ plan: new Promise((answer) => (answerDay = answer)) });
  answers[0](Response.json(LIVE));
  await drawn();
  assert.ok(document.querySelector('.app-card .widget:not([aria-busy])'));
  assert.ok(metrics(D).includes('launch_fresh_card cold'));
  assert.equal(document.querySelector('.today'), null);
  const item = { key: 'k', kind: 'class', title: 'GEA1000', label: 'GEA1000', status: 'next', startsAt: '2026-10-07T10:50:00+08:00' };
  answerDay(Response.json({ items: [item] }));
  await drawn();
  assert.match(document.querySelector('.today').textContent, /GEA1000/);
});
