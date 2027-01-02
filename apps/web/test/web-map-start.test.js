import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { NINE, PROFILE, drawn, fakePlace, fixAt, minutes, openApp, setNow, visit } from './_app.mjs';
import { pass } from './_clock.mjs';
import { useLang } from './_web.mjs';

const FAKE_MAP = `export class Map {
  constructor({ container }) { this.getContainer = () => container; this.heard = {}; this.jumps = []; this.flights = []; this.eases = []; this.touchZoomRotate = this.keyboard = { disableRotation() {} }; globalThis.fakeMap = this; }
  on(type, layer, f = layer) { (this.heard[type] ??= []).push(f); return this; }
  off() {}
  fire(type, event = {}) { for (const f of [...(this.heard[type] ?? [])]) f(event); }
  addControl(control) { if (control.onAdd) this.getContainer().append(control.onAdd(this)); }
  jumpTo(to) { this.jumps.push(to); }
  flyTo(to) { this.flights.push(to); }
  easeTo(to) { this.eases.push(to); this.centre = to.center; this.zoom = to.zoom; }
  stop() { this.stops = (this.stops ?? 0) + 1; }
  getCenter() { return { lng: this.centre?.[0] ?? 103.7745, lat: this.centre?.[1] ?? 1.3036 }; }
  getCanvas() { return { style: {}, focus() {} }; }
  getSource() { return { setData() {} }; }
  queryRenderedFeatures() { return this.under ?? []; }
  isMoving() { return this.moving ?? false; }
  project([lon, lat]) {
    const world = 512 * 2 ** this.getZoom();
    const y = (v) => (1 - Math.log(Math.tan(Math.PI / 4 + (v * Math.PI) / 360)) / Math.PI) / 2;
    const { width, height } = this.getContainer().getBoundingClientRect();
    const { lng, lat: middle } = this.getCenter();
    return { x: width / 2 + ((lon - lng) / 360) * world, y: height / 2 + (y(lat) - y(middle)) * world };
  }
  getZoom() { return this.zoom ?? 15; }
  resize() { for (const type of ['movestart', 'move', 'resize', 'moveend']) this.fire(type); }
  setStyle(style) { this.style = style; }
  addSource() {} setPaintProperty() {} setLayoutProperty() {}
  addLayer(layer) { (this.layers ??= []).push(layer); }
  setFilter(id, filter) { const layer = this.getLayer(id); if (layer) layer.filter = filter; }
  getLayer(id) { return this.layers?.find((l) => l.id === id); }
  hasImage() {} addImage() {} getPadding() { return {}; } loaded() { return false; } once() {} setMaxBounds() {} isSourceLoaded() { return false; }
}
export class NavigationControl {}
export class Protocol {}
export const addProtocol = () => {};`;
registerHooks({
  resolve: (spec, ctx, next) =>
    /vendor\/(maplibre-gl|pmtiles)/.test(spec)
      ? { url: `data:text/javascript,${encodeURIComponent(FAKE_MAP)}`, shortCircuit: true }
      : next(spec, ctx),
});

const read = (path) => readFileSync(new URL(`../public/${path}`, import.meta.url), 'utf8');

const PGP = { code: 'PGP', name: 'PGP', lat: 1.29, lon: 103.78, services: ['D2'] };
const UTOWN = { code: 'UTOWN', name: 'University Town', lat: 1.3036, lon: 103.7745, services: ['D2'] };
const CAMPUS = {
  stops: [PGP, UTOWN],
  routes: {
    D2: {
      color: '#123456',
      line: [
        [PGP.lon, PGP.lat],
        [UTOWN.lon, UTOWN.lat],
      ],
    },
  },
};
const ANSWERS = {
  '/api/campus': CAMPUS,
  '/api/me/profile': PROFILE,
  '/api/arrivals': { available: true, board: [] },
  '/api/buses': undefined,
};
const AT_PGP = [{ center: [PGP.lon, PGP.lat], zoom: 17 }];
const BUS = { id: 'b1', lat: PGP.lat, lon: PGP.lon, moving: true, heading: 0, nextStop: { code: 'PGP', name: 'PGP' }, upcoming: [] };
const BUS_UNDER_TAP = {
  layer: { id: 'buses' },
  geometry: { coordinates: [PGP.lon, PGP.lat] },
  properties: { id: 'b1', svc: 'D2', heading: 0, offset: [0, 0] },
};
const STOP_UNDER_TAP = { layer: { id: 'stops' }, geometry: { coordinates: [PGP.lon, PGP.lat] }, properties: { code: 'PGP' } };

test.beforeEach(() => setNow(NINE));

const watched = [];
const PHONE = { width: 390, height: 784 };
const laid = { map: PHONE, sheet: 0, top: 54, count: null, isAway: false };
const watchers = new Map();
const boxOf = (el) => {
  if (laid.isAway) return [0, 0, 0, 0];
  const { width, height } = laid.map;
  if (el.id === 'map' || el.classList.contains('map-tab')) return [0, 0, width, height];
  if (el.classList.contains('map-sheet')) return [0, height - laid.sheet, width, height];
  if (el.classList.contains('map-status')) return laid.count ?? [0, 0, 0, 0];
  if (el.classList.contains('map-note')) return [0, laid.top, width, laid.top + 41];
  if (el.parentElement?.classList.contains('map-top')) return [0, 10, width, laid.top];
  return [0, 0, 0, 0];
};

function layOut() {
  Object.assign(laid, { map: PHONE, sheet: 0, top: 54, count: null, isAway: false });
  watchers.clear();
  const at = HTMLElement.prototype;
  at.getBoundingClientRect = function () {
    const [left, top, right, bottom] = boxOf(this);
    return { left, top, right, bottom, width: right - left, height: bottom - top };
  };
  for (const [name, of] of [
    ['offsetLeft', (b) => b[0]],
    ['offsetTop', (b) => b[1]],
    ['offsetWidth', (b) => b[2] - b[0]],
    ['offsetHeight', (b) => b[3] - b[1]],
  ])
    Object.defineProperty(at, name, {
      configurable: true,
      get() {
        return of(boxOf(this));
      },
    });
  Object.defineProperty(at, 'offsetParent', {
    configurable: true,
    get() {
      return laid.isAway ? null : this.closest('.map-tab');
    },
  });
  globalThis.ResizeObserver = class {
    constructor(f) {
      this.f = f;
    }
    observe(el) {
      watchers.set(this.f, el);
      this.f();
    }
    disconnect() {
      watchers.delete(this.f);
    }
  };
}

function sheetIs(height) {
  laid.sheet = height;
  const sheet = document.querySelector('.map-sheet');
  for (const [f, el] of watchers) if (el === sheet) f();
}

async function openMap() {
  const { load } = visit('https://terminus.run/app/#map', '<div id="root" class="map-tab"></div>');
  globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  globalThis.fetch = async (path) =>
    Response.json(ANSWERS[new URL(path, location.href).pathname] ?? { available: true, buses: [], board: [] });
  const place = fakePlace();
  place.install();
  Object.assign(navigator.geolocation, { watchPosition: (ok) => watched.push(ok), clearWatch() {} });
  const { MapTab } = await load('app/map.js');
  const { MapWait } = await load('app/map-files.js');
  const { html, render } = await load('assets/ui.js');
  globalThis.fakeMap = null;
  layOut();
  const pen = new Proxy({}, { get: () => () => ({}) });
  Object.getPrototypeOf(document.createElement('canvas')).getContext = () => pen;
  const root = document.getElementById('root');
  const show = (visible) => render(html`<${MapTab} visible=${visible} /><${MapWait} visible=${visible} />`, root);
  show(true);
  for (let i = 0; i < 200 && !(globalThis.fakeMap && place.waiting.length); i++) await drawn();
  assert.equal(place.waiting.length, 1, 'the map asks where you are');
  return { place, map: globalThis.fakeMap, show, close: () => render(null, root) };
}

const byHand = (type) => ({ originalEvent: new Event(type) });
const WHEEL_NOTCH = [
  'turned the mouse wheel one notch',
  (map) => {
    map.fire('wheel', byHand('wheel'));
    map.fire('movestart');
  },
];
const BOX_ZOOM = [
  'drew a box to zoom into',
  (map) => {
    map.fire('boxzoomstart', byHand('mousemove'));
    map.fire('boxzoomend', byHand('mouseup'));
    map.fire('movestart');
  },
];

for (const [after, act] of [
  ['with nothing touched', () => {}],
  ['after the window changed size', (map) => map.resize()],
  [
    'after the theme changed',
    (map) => {
      window.theme = { dark: () => true };
      document.dispatchEvent(new Event('themechange'));
      delete window.theme;
      assert.match(map.style, /theme=dark/);
    },
  ],
  ['after a tap on empty map', (map) => map.fire('click', { point: { x: 0, y: 0 } })],
  [
    'after you left the tab and came back',
    async (map, show) => {
      show(false);
      await drawn();
      show(true);
    },
  ],
]) {
  test(`the map opens on your nearest stop when the fix arrives ${after}`, async () => {
    const { place, map, show, close } = await openMap();
    await act(map, show);
    await drawn();
    await place.arrives(fixAt(PGP.lat));
    assert.deepEqual(map.jumps, AT_PGP);
    close();
  });
}

for (const [did, act] of [
  ['picked a service', () => document.querySelector('.map-pills button').click()],
  [
    'opened a stop',
    (map) => {
      map.under = [STOP_UNDER_TAP];
      map.fire('click', { point: { x: 0, y: 0 } });
    },
  ],
  ['dragged the map', (map) => map.fire('movestart', byHand('mousedown'))],
  WHEEL_NOTCH,
  BOX_ZOOM,
  ['pressed “Back to campus”', () => document.querySelector('.map-recentre').click()],
]) {
  test(`a fix that arrives after you ${did} leaves the map where you put it`, async () => {
    const { place, map, close } = await openMap();
    act(map);
    await drawn();
    assert.equal(Boolean(document.querySelector('.map-sheet')), did === 'opened a stop');
    await place.arrives(fixAt(PGP.lat));
    assert.deepEqual(map.jumps, []);
    close();
  });
}

for (const [did, act] of [WHEEL_NOTCH, BOX_ZOOM]) {
  test(`a service’s line is fitted again when the window changes size, until you ${did}`, async () => {
    const { map, close } = await openMap();
    document.querySelector('.map-pills button').click();
    await drawn();
    assert.equal(map.eases.length, 1, 'the line is fitted when picked');
    laid.map = { width: 700, height: 390 };
    map.resize();
    assert.equal(map.eases.length, 2);
    act(map);
    laid.map = PHONE;
    map.resize();
    assert.equal(map.eases.length, 2);
    close();
  });
}

test('the Map tab pressed again while the map is still loading: the map still opens on your nearest stop', async () => {
  globalThis.fakeMap = null;
  const place = fakePlace();
  const app = await openApp({ hash: '#now', place });
  Object.assign(navigator.geolocation, { watchPosition: () => 1, clearWatch() {} });
  await drawn();
  const pen = new Proxy({}, { get: () => () => ({}) });
  Object.getPrototypeOf(document.createElement('canvas')).getContext = () => pen;
  location.hash = '#map';
  await pass(120);
  for (let i = 0; i < 50 && !document.getElementById('map'); i++) await drawn();
  assert.ok(document.getElementById('map'), 'the Map tab is drawn');
  assert.equal(globalThis.fakeMap, null, 'its map is not built yet');
  const before = place.asked.length;
  document.querySelector('.tabbar a[data-tab="map"]').click();
  await drawn();
  for (let i = 0; i < 200 && !globalThis.fakeMap; i++) {
    for (const x of app.asked.filter((y) => y.path === '/api/campus' && !y.done)) await x.answer(CAMPUS);
    await drawn();
  }
  const map = globalThis.fakeMap;
  assert.ok(map, 'the map is built');
  for (let i = 0; i < 20; i++) await drawn();
  assert.equal(place.asked.slice(before).filter((o) => o.timeout === 8_000).length, 1, 'the map asks where you are');
  await place.arrives(fixAt(PGP.lat));
  assert.deepEqual(map.flights, []);
  assert.deepEqual(map.jumps, AT_PGP);
});

const sheets = () => [...document.querySelectorAll('.map-sheet')].map((el) => (el.classList.contains('leaving') ? 'leaving' : 'open'));

function tapOn(map, feature) {
  map.under = feature ? [feature] : [];
  map.fire('click', { point: { x: 0, y: 0 } });
  return drawn();
}

function watchSlides() {
  const slides = [];
  const plain = Element.prototype.animate;
  Element.prototype.animate = function (frames, options) {
    if (this.classList.contains('map-sheet')) slides.push(this.classList.contains('leaving') ? 'out' : 'in');
    return { ...plain.call(this, frames, options), finish() {} };
  };
  return slides;
}

test('a stop’s sheet slides in, and slides out as a copy nobody can press that is then gone', async () => {
  const { map, close } = await openMap();
  const slides = watchSlides();
  await tapOn(map, STOP_UNDER_TAP);
  assert.deepEqual([sheets(), slides], [['open'], ['in']]);
  await tapOn(map, null);
  assert.deepEqual([sheets(), slides], [['leaving'], ['in', 'out']]);
  const copy = document.querySelector('.map-sheet.leaving');
  assert.deepEqual([copy.inert, copy.getAttribute('aria-hidden'), copy.querySelectorAll('[id]').length], [true, 'true', 0]);
  await pass(200);
  assert.deepEqual(sheets(), []);
  close();
});

test('a stop opened while the last sheet is still leaving takes its place', async () => {
  const { map, close } = await openMap();
  const slides = watchSlides();
  await tapOn(map, STOP_UNDER_TAP);
  await tapOn(map, null);
  await pass(50);
  await tapOn(map, STOP_UNDER_TAP);
  assert.deepEqual([sheets(), slides], [['open'], ['in', 'out', 'in']]);
  close();
});

test('a bus’s sheet turns into its stop’s in place, with nothing sliding', async () => {
  ANSWERS['/api/buses'] = { svc: 'D2', color: '#123456', buses: [BUS] };
  const { map, close } = await openMap();
  map.getBearing = () => 0;
  document.querySelector('.map-pills button').click();
  await drawn();
  const slides = watchSlides();
  await tapOn(map, BUS_UNDER_TAP);
  assert.deepEqual([sheets(), slides], [['open'], ['in']]);
  await tapOn(map, STOP_UNDER_TAP);
  assert.equal(document.querySelector('.map-sheet h2').textContent, 'PGP');
  assert.deepEqual(sheets(), ['open']);
  assert.deepEqual(
    slides.filter((way) => way === 'in'),
    ['in'],
  );
  close();
  delete ANSWERS['/api/buses'];
});

test('the dot that says where you are is still there after the map changes theme', async () => {
  const { map, close } = await openMap();
  const data = new Map();
  map.addSource = (id, source) => data.set(id, source.data);
  map.getSource = (id) => (data.has(id) ? { setData: (next) => data.set(id, next) } : undefined);
  map.addLayer = map.updateImage = () => {};
  map.fire('style.load');
  assert.deepEqual(data.get('me').features, []);
  watched.at(-1)(fixAt(PGP.lat));
  const dot = [103.78, PGP.lat];
  assert.deepEqual(data.get('me').geometry.coordinates, dot);
  data.clear();
  map.fire('style.load');
  assert.deepEqual(data.get('me').geometry?.coordinates, dot);
  close();
});

test('a star on a stop past the limit of favourites says they are full and sends nothing', async (t) => {
  const places = Array.from({ length: 12 }, (_, i) => ({ key: `p${i}`, label: `P${i}`, to: `S${i}` }));
  t.mock.property(ANSWERS, '/api/me/profile', { ...PROFILE, places });
  const { map, close } = await openMap();
  const puts = [];
  const plain = globalThis.fetch;
  globalThis.fetch = (path, init) => {
    if (init?.method === 'PUT') puts.push(path);
    return plain(path, init);
  };
  map.under = [STOP_UNDER_TAP];
  map.fire('click', { point: { x: 0, y: 0 } });
  await drawn();
  await drawn();
  document.querySelector('[aria-label="Add to favourites"]').click();
  await drawn();
  assert.equal(document.querySelector('[role="alert"]').textContent, "You can't add more favourites. Remove one in Settings first.");
  assert.deepEqual(puts, []);
  close();
});

const pxOf = (map, { lon, lat }) => {
  const world = 512 * 2 ** map.getZoom();
  const y = (v) => (1 - Math.log(Math.tan(Math.PI / 4 + (v * Math.PI) / 360)) / Math.PI) / 2;
  const c = map.getCenter();
  return {
    x: laid.map.width / 2 + ((lon - c.lng) / 360) * world,
    y: laid.map.height / 2 + (y(lat) - y(c.lat)) * world,
  };
};
const isClear = (map, at) => {
  const { x, y } = pxOf(map, at);
  return x >= 0 && x <= laid.map.width && y >= laid.top && y <= laid.map.height - laid.sheet;
};
const tapStop = (map, stop = PGP) =>
  tapOn(map, { ...STOP_UNDER_TAP, geometry: { coordinates: [stop.lon, stop.lat] }, properties: { code: stop.code } });
const BOARD = {
  available: true,
  board: ['D2', 'A1', 'K'].map((svc, i) => ({
    svc,
    etaS: 60 * (i + 5),
    quality: 'live',
    towards: ['COM 3'],
    later: [],
    ...(i === 0 && { next: true }),
  })),
};
const pill = () => document.querySelector('.map-pills button');
const unfold = () => document.querySelector('.map-sheet [aria-expanded]');
const words = (el) => el.textContent.replace(/\s+/g, ' ').trim();

test('a stop the sheet would cover moves just clear of it, and one in view leaves the map alone', async () => {
  const { map, close } = await openMap();
  map.centre = [PGP.lon, 1.296];
  await tapStop(map);
  sheetIs(200);
  await drawn();
  assert.ok(isClear(map, PGP), JSON.stringify(pxOf(map, PGP)));
  assert.equal(map.eases.length, 1);
  assert.equal(map.eases[0].zoom, 15, 'the zoom is the rider’s');
  map.eases = [];
  await tapOn(map, null);
  map.centre = [UTOWN.lon, UTOWN.lat];
  await tapStop(map, UTOWN);
  await drawn();
  assert.deepEqual(map.eases, []);
  close();
});

test('the sheet growing over the stop moves the map, unless the rider has moved it since', async () => {
  const { map, close } = await openMap();
  map.centre = [PGP.lon, PGP.lat];
  await tapStop(map);
  sheetIs(200);
  await drawn();
  assert.equal(map.eases.length, 0);
  sheetIs(480);
  assert.equal(map.eases.length, 1);
  assert.ok(isClear(map, PGP));
  map.fire('movestart', byHand('mousedown'));
  map.centre = [PGP.lon, 1.31];
  sheetIs(200);
  sheetIs(500);
  assert.equal(map.eases.length, 1);
  close();
});

test('arrivals that come later move nothing the rider has moved', async (t) => {
  t.mock.property(ANSWERS, '/api/arrivals', BOARD);
  const { map, close } = await openMap();
  await tapStop(map);
  sheetIs(200);
  await drawn();
  map.fire('movestart', byHand('mousedown'));
  map.eases = [];
  for (const height of [210, 230, 260]) {
    await pass(15_000);
    await drawn();
    sheetIs(height);
  }
  assert.deepEqual(map.eases, []);
  close();
});

test('a new selection stops the move the last one began', async () => {
  const { map, close } = await openMap();
  await tapStop(map);
  sheetIs(200);
  await drawn();
  const before = map.stops;
  pill().click();
  assert.equal(map.stops, before + 1);
  pill().click();
  assert.equal(map.stops, before + 2);
  close();
});

test('a compact sheet says the next bus, opens on every service, and folds again with the stop kept', async (t) => {
  t.mock.property(ANSWERS, '/api/arrivals', BOARD);
  const { map, close } = await openMap();
  await tapStop(map);
  for (let i = 0; i < 5; i++) await drawn();
  assert.equal(words(unfold()), 'D2COM 3 · 5 minAll 3 services');
  assert.equal(unfold().getAttribute('aria-expanded'), 'false');
  assert.equal(document.querySelectorAll('.sheet-board .bt-row').length, 0);
  assert.ok(document.querySelector('.sheet-foot'), 'its actions are at hand');
  const button = unfold();
  button.focus();
  button.click();
  await drawn();
  assert.equal(unfold(), button, 'the same button, so focus stays');
  assert.equal(button.getAttribute('aria-expanded'), 'true');
  assert.equal(document.querySelectorAll('.sheet-board .bt-row').length, 3);
  button.click();
  await drawn();
  assert.equal(document.querySelectorAll('.sheet-board .bt-row').length, 0);
  assert.equal(document.querySelector('.map-sheet h2').textContent, 'PGP');
  close();
});

test('a service chosen with a stop open leaves its summary, and the arrivals one tap away', async (t) => {
  t.mock.property(ANSWERS, '/api/arrivals', BOARD);
  const { map, close } = await openMap();
  await tapStop(map);
  for (let i = 0; i < 5; i++) await drawn();
  unfold().click();
  await drawn();
  pill().click();
  await drawn();
  assert.equal(words(unfold()), 'D2COM 3 · 5 minShow arrivals');
  assert.equal(document.querySelector('.sheet-foot'), null);
  sheetIs(150);
  await drawn();
  assert.ok(isClear(map, PGP) && isClear(map, UTOWN), 'the whole line');
  unfold().click();
  await drawn();
  assert.equal(document.querySelectorAll('.sheet-board .bt-row').length, 3);
  sheetIs(480);
  assert.ok(isClear(map, PGP) && isClear(map, UTOWN), 'still the whole line');
  close();
});

for (const [when, available, quality, said] of [
  ['its live data was read', true, 'ended', 'Stopped for today'],
  ['the feed is down', false, 'unknown', 'No live times'],
  ['only its own feed is down', true, 'unknown', 'No live times'],
])
  test(`a stopped service chosen on the map, folded, when ${when}: ${said}`, async (t) => {
    const d2 = { svc: 'D2', etaS: null, quality, running: false, stopped: 'ended', resumesAt: null, towards: ['COM 3'], later: [] };
    const starts = { heading: 'Service starts', words: [] };
    t.mock.property(ANSWERS, '/api/arrivals', { available, starts, board: [d2, ...BOARD.board.slice(1)] });
    const { map, close } = await openMap();
    t.after(close);
    await tapStop(map);
    for (let i = 0; i < 5; i++) await drawn();
    unfold().click();
    await drawn();
    pill().click();
    await drawn();
    assert.equal(words(unfold()), `D2COM 3 · ${said}Show arrivals`);
  });

test('a stop’s sheet counts every service, lists one whose start has passed, marks the one chosen, and closes its list at the next stop', async (t) => {
  const stopped = { etaS: null, quality: 'ended', running: false, stopped: 'ended', towards: ['COM 3'], later: [] };
  const late = { ...stopped, svc: 'D2', resumesAt: new Date(NINE + minutes(60)).toISOString() };
  const due = { ...stopped, svc: 'R1', resumesAt: new Date(NINE - 1_000).toISOString() };
  const from = new Date(NINE - minutes(5)).toISOString();
  const starts = { heading: 'Service starts', words: [{ from, title: '1 service starts later', days: [{ label: 'Today', until: null }] }] };
  t.mock.property(ANSWERS, '/api/arrivals', { available: true, starts, board: [...BOARD.board.slice(1), due, late] });
  const { map, close } = await openMap();
  t.after(close);
  await tapStop(map);
  for (let i = 0; i < 5; i++) await drawn();
  assert.match(words(unfold()), /All 4 services$/);
  unfold().click();
  await drawn();
  assert.equal(document.querySelectorAll('.sheet-board .bt-row').length, 3);
  const more = () => document.querySelector('.sheet-board .st-more');
  more().click();
  await drawn();
  const row = () => document.querySelector('.sheet-board .st-row');
  assert.equal(row().getAttribute('aria-pressed'), 'false');
  row().click();
  await drawn();
  if (!more()) unfold().click();
  await drawn();
  if (!row()) more().click();
  await drawn();
  assert.equal(row().getAttribute('aria-pressed'), 'true');
  await tapStop(map, UTOWN);
  for (let i = 0; i < 5; i++) await drawn();
  if (!more()) unfold().click();
  await drawn();
  assert.equal(more().getAttribute('aria-expanded'), 'false');
});

for (const [lang, short, offline, failed] of [
  ['en', "Couldn't update", 'Live times need a connection.', "Couldn't load the times. Trying again."],
  ['zh', '无法更新', '实时时间需要联网。', '无法加载时间，正在重试。'],
])
  test(`times that could not be refreshed go, small sheet and open, until they can be (${lang})`, async (t) => {
    t.after(() => {
      useLang('en');
      delete navigator.onLine;
    });
    t.mock.property(ANSWERS, '/api/arrivals', BOARD);
    const { map, close } = await openMap();
    useLang(lang);
    await tapStop(map);
    for (let i = 0; i < 5; i++) await drawn();
    const works = globalThis.fetch;
    const answer = async (how) => {
      globalThis.fetch = async (path) => (path.startsWith('/api/arrivals') ? how() : works(path));
      await pass(15_000);
      for (let i = 0; i < 5; i++) await drawn();
    };
    const seen = () => words(unfold());
    const usual = seen();
    assert.match(usual, /5/);
    for (const [how, isOnline, says] of [
      [() => Promise.reject(new TypeError('Failed to fetch')), false, offline],
      [() => Promise.reject(new TypeError('Failed to fetch')), true, failed],
      [() => new Response('', { status: 503 }), true, failed],
    ]) {
      Object.defineProperty(navigator, 'onLine', { configurable: true, value: isOnline });
      await answer(how);
      assert.ok(seen().startsWith(short), seen());
      unfold().click();
      await drawn();
      assert.equal(document.querySelector('.sheet-note .hint').textContent, says);
      assert.equal(document.querySelectorAll('.sheet-board .bt-row').length, 0);
      unfold().click();
      await answer(() => Response.json(BOARD));
      assert.equal(seen(), usual, 'an answer brings them back');
    }
    close();
  });

test('with no connection, a stop’s open list keeps when its closed services start, and their chips go', async (t) => {
  t.after(() => delete navigator.onLine);
  const until = new Date(NINE + minutes(60)).toISOString();
  const off = [{ from: new Date(NINE + 20_000).toISOString(), until }];
  const days = [{ label: 'Later today', until: null }];
  const starts = { heading: 'Service starts', words: [{ from: new Date(NINE).toISOString(), title: '1 service starts later', days }] };
  const board = BOARD.board.map((r, i) => ({ ...r, running: true, offHours: i === 1 ? off : [] }));
  t.mock.property(PGP, 'services', ['D2', 'A1']);
  t.mock.property(ANSWERS, '/api/arrivals', { available: true, starts, board });
  const { map, close } = await openMap();
  t.after(close);
  await tapStop(map);
  for (let i = 0; i < 5; i++) await drawn();
  const works = globalThis.fetch;
  const asked = [];
  globalThis.fetch = async (path) => {
    if (!path.startsWith('/api/arrivals')) return works(path);
    asked.push(path);
    throw new TypeError('Failed to fetch');
  };
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
  for (let n = 0; n < 3; n++) {
    await pass(15_000);
    for (let i = 0; i < 5; i++) await drawn();
  }
  assert.equal(asked.length, 3, 'asked as often as before');
  unfold().click();
  await drawn();
  document.querySelector('.sheet-board .st-more').click();
  await drawn();
  const all = (selector) => [...document.querySelectorAll(selector)].map(words);
  assert.deepEqual(all('.sheet-note .hint'), ['Live times need a connection.']);
  assert.deepEqual(all('.sheet-note .svc-tag'), ['D2']);
  assert.deepEqual(all('.sheet-board .st-row .svc-tag'), ['A1']);
  assert.match(all('.sheet-board .st-time')[0], /10:00/);
  assert.equal(document.querySelectorAll('.sheet-board .bt-row').length, 0);

  let reply;
  globalThis.fetch = (path) => (path.startsWith('/api/arrivals') ? new Promise((_, fail) => (reply = fail)) : works(path));
  setNow(NINE + minutes(2));
  await pass(15_000);
  assert.ok(reply, 'the next try is out');
  assert.deepEqual(all('.sheet-board .st-row .svc-tag'), ['A1'], 'still listed and open');
  reply(new TypeError('Failed to fetch'));
  for (let i = 0; i < 5; i++) await drawn();
  assert.deepEqual(all('.sheet-board .st-row .svc-tag'), ['A1']);
  await tapStop(map, UTOWN);
  for (let i = 0; i < 5; i++) await drawn();
  reply(new TypeError('Failed to fetch'));
  for (let i = 0; i < 5; i++) await drawn();
  if (unfold().getAttribute('aria-expanded') === 'false') unfold().click();
  await drawn();
  assert.equal(document.querySelector('.map-sheet h2').textContent, 'University Town');
  assert.deepEqual([all('.sheet-note .hint'), all('.sheet-board')], [['Live times need a connection.'], []], 'never the last stop’s');
});

test('with the feed down and no service stopped, a stop’s sheet says so and offers its services, with no rows', async (t) => {
  const board = BOARD.board.map((r) => ({ ...r, etaS: null, quality: 'unknown', running: true, offHours: [] }));
  const starts = { heading: 'Service starts', words: [{ from: new Date(NINE).toISOString(), title: '', days: [] }] };
  t.mock.property(ANSWERS, '/api/arrivals', { available: false, starts, board });
  const { map, close } = await openMap();
  t.after(close);
  await tapStop(map);
  for (let i = 0; i < 5; i++) await drawn();
  unfold().click();
  await drawn();
  const all = (selector) => [...document.querySelectorAll(selector)].map(words);
  assert.deepEqual([all('.sheet-note .hint'), all('.sheet-note .svc-tag')], [['No times right now'], ['D2']]);
  assert.equal(document.querySelectorAll('.sheet-board .bt-row').length, 0);
});

test('with no connection, the folded line of a stopped service follows the day, its start and its next closing', async (t) => {
  t.after(() => delete navigator.onLine);
  const at = (hours, mins) => NINE + minutes((hours - 9) * 60 + mins);
  const iso = (hours, mins) => new Date(at(hours, mins)).toISOString();
  const offHours = [
    { from: iso(23, 0), until: iso(31, 15) },
    { from: iso(47, 0), until: iso(55, 15) },
  ];
  const ended = { etaS: null, quality: 'ended', running: false, stopped: 'ended', towards: ['COM 3'], later: [] };
  const d2 = { ...ended, svc: 'D2', resumesAt: offHours[0].until, offHours };
  const starts = { heading: 'Service starts', words: [] };
  t.mock.property(ANSWERS, '/api/arrivals', { available: true, starts, board: [d2] });
  setNow(at(23, 50));
  const { map, close } = await openMap();
  t.after(close);
  await tapStop(map);
  for (let i = 0; i < 5; i++) await drawn();
  unfold().click();
  await drawn();
  pill().click();
  await drawn();
  const line = () => words(unfold()).replace('Show arrivals', '');
  assert.equal(line(), 'D2COM 3 · Stopped for today');
  const works = globalThis.fetch;
  globalThis.fetch = async (path) => {
    if (path.startsWith('/api/arrivals')) throw new TypeError('Failed to fetch');
    return works(path);
  };
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
  for (const [hours, mins, said] of [
    [23, 55, 'D2COM 3 · Stopped for today'],
    [24, 11, 'D2COM 3 · Not running yet'],
    [31, 16, "D2Couldn't update"],
    [47, 1, 'D2COM 3 · No live times'],
  ]) {
    setNow(at(hours, mins));
    await pass(15_000);
    for (let i = 0; i < 5; i++) await drawn();
    assert.equal(line(), said, `${hours}:${mins}`);
  }
});

test('an answer that fails or comes after another stop was opened says nothing about that one', async (t) => {
  t.mock.property(ANSWERS, '/api/arrivals', BOARD);
  const { map, close } = await openMap();
  const works = globalThis.fetch;
  for (const late of [() => new Response('', { status: 503 }), () => Response.json({ available: true, board: [] })]) {
    let reply;
    globalThis.fetch = (path) => (path === '/api/arrivals?stop=PGP&stopped=1' ? new Promise((r) => (reply = r)) : works(path));
    await tapStop(map, PGP);
    await drawn();
    await tapStop(map, UTOWN);
    for (let i = 0; i < 5; i++) await drawn();
    const usual = words(unfold());
    assert.match(usual, /5 min/);
    reply(late());
    for (let i = 0; i < 5; i++) await drawn();
    assert.equal(words(unfold()), usual);
  }
  close();
});

test('a tab come back to after a while shows no old times while it asks again', async (t) => {
  t.mock.property(ANSWERS, '/api/arrivals', BOARD);
  const { map, close } = await openMap();
  await tapStop(map);
  for (let i = 0; i < 5; i++) await drawn();
  assert.match(words(unfold()), /5 min/);
  const isHidden = (value) => Object.defineProperty(document, 'hidden', { configurable: true, value });
  t.after(() => delete document.hidden);
  isHidden(true);
  document.dispatchEvent(new Event('visibilitychange'));
  await pass(60_000);
  const works = globalThis.fetch;
  globalThis.fetch = (path) => (path.startsWith('/api/arrivals') ? new Promise(() => {}) : works(path));
  isHidden(false);
  document.dispatchEvent(new Event('visibilitychange'));
  await drawn();
  assert.doesNotMatch(words(unfold()), /5 min/);
  close();
});

test('a service that does not stop here says so', async (t) => {
  t.mock.property(ANSWERS, '/api/arrivals', { available: true, board: [BOARD.board[1]] });
  t.mock.property(ANSWERS, '/api/campus', { ...CAMPUS, stops: [{ ...PGP, services: ['A1'] }, UTOWN] });
  const { map, close } = await openMap();
  await tapStop(map);
  pill().click();
  for (let i = 0; i < 5; i++) await drawn();
  assert.equal(words(unfold()), 'D2Doesn’t stop hereShow arrivals');
  close();
});

test('selecting, opening and folding a stop asks for its arrivals once', async (t) => {
  t.mock.property(ANSWERS, '/api/arrivals', BOARD);
  const { map, close } = await openMap();
  const asked = [];
  const plain = globalThis.fetch;
  globalThis.fetch = (path, init) => {
    asked.push(new URL(path, location.href).pathname);
    return plain(path, init);
  };
  await tapStop(map);
  for (let i = 0; i < 5; i++) await drawn();
  unfold().click();
  await drawn();
  unfold().click();
  await drawn();
  assert.equal(asked.filter((p) => p === '/api/arrivals').length, 1);
  assert.equal(asked.filter((p) => p === '/api/buses').length, 0);
  close();
});

test('a window that changes size part way through a move still ends with the stop in view', async () => {
  const { map, close } = await openMap();
  map.centre = [PGP.lon, 1.296];
  await tapStop(map);
  sheetIs(200);
  await drawn();
  map.centre = [PGP.lon, 1.296];
  map.resize();
  assert.ok(isClear(map, PGP), JSON.stringify(pxOf(map, PGP)));
  close();
});

test('the summary is the row the Worker calls next, wherever it is in the list', async (t) => {
  const [D2, A1, K] = BOARD.board;
  const paid = { ...K, svc: '151', paid: true, next: true };
  t.mock.property(ANSWERS, '/api/arrivals', { available: true, board: [{ ...D2, next: undefined, towards: [] }, A1, paid] });
  const { map, close } = await openMap();
  await tapStop(map);
  for (let i = 0; i < 5; i++) await drawn();
  assert.match(words(unfold()), /^151\$COM 3 · 7 min/);
  unfold().click();
  await drawn();
  const order = [...document.querySelectorAll('.sheet-board .bt-row .svc-tag')].map(words);
  assert.deepEqual(order, ['D2', 'A1', '151$'], 'the open list keeps its order');
  close();
});

test('a stop with buses but none to board points at its list, and one with none says none is due', async (t) => {
  t.mock.property(ANSWERS, '/api/arrivals', { available: true, board: [{ ...BOARD.board[0], next: undefined, towards: [] }] });
  const { map, close } = await openMap();
  await tapStop(map);
  for (let i = 0; i < 5; i++) await drawn();
  assert.equal(words(unfold()), 'Buses hereShow arrivals');
  ANSWERS['/api/arrivals'].board = [];
  await pass(15_000);
  await drawn();
  assert.match(words(unfold()), /^No buses due/);
  close();
});

test('a chosen service that ends at the stop says so', async (t) => {
  t.mock.property(ANSWERS, '/api/arrivals', { available: true, board: [{ ...BOARD.board[0], next: undefined, towards: [] }] });
  const { map, close } = await openMap();
  await tapStop(map);
  pill().click();
  for (let i = 0; i < 5; i++) await drawn();
  assert.equal(words(unfold()), 'D2Ends here · 5 minShow arrivals');
  close();
});

test('a chosen service whose only bus ends here says so, and is not the next one when none is chosen', async (t) => {
  const [D2, A1] = BOARD.board;
  const ending = { ...D2, next: undefined, ends: true };
  t.mock.property(ANSWERS, '/api/arrivals', { available: true, board: [ending, { ...A1, next: true }] });
  const { map, close } = await openMap();
  await tapStop(map);
  for (let i = 0; i < 5; i++) await drawn();
  assert.match(words(unfold()), /^A1COM 3 · 6 min/);
  pill().click();
  for (let i = 0; i < 5; i++) await drawn();
  assert.equal(words(unfold()), 'D2Ends here · 5 minShow arrivals');
  close();
});

const nameBox = (map, stop) => {
  const { x, y } = pxOf(map, stop);
  const half = Math.max(16, (stop.name.length * 0.66 * 14) / 2);
  return { left: x - half, top: y - 19 - 14, right: x + half, bottom: y + 16 };
};

test('a line chosen with a stop open leaves room for the name of that stop', async () => {
  const { map, close } = await openMap();
  await tapStop(map, UTOWN);
  sheetIs(200);
  pill().click();
  await drawn();
  const box = nameBox(map, UTOWN);
  assert.ok(box.top >= laid.top + 41 && box.left >= 0, JSON.stringify(box));
  close();
});

const busCount = () => document.querySelector('.map-tab [role="status"]');
const countIs = (box) => {
  laid.count = box;
  for (const [f, el] of watchers) if (el === busCount()) f();
};
const countAt = (width) => [(laid.map.width - width) / 2, laid.top + 8, (laid.map.width + width) / 2, laid.top + 41];
const buses = (n) => ({ available: true, buses: Array.from({ length: n }, (_, i) => ({ ...BUS, id: `b${i}` })) });

test('a change in the bus count never moves the map', async (t) => {
  t.after(() => {
    ANSWERS['/api/buses'] = undefined;
    useLang('en');
  });
  const says = {
    en: { 0: 'No D2 buses running right now.', 1: '1 bus on D2', 3: '3 buses on D2', 12: '12 buses on D2' },
    zh: { 0: 'D2 现在没有巴士在运行。', 1: 'D2 有 1 辆巴士', 3: 'D2 有 3 辆巴士', 12: 'D2 有 12 辆巴士' },
  };
  const cameras = [];
  for (const lang of ['en', 'zh']) {
    ANSWERS['/api/buses'] = buses(3);
    const { map, close } = await openMap();
    useLang(lang);
    await tapStop(map, UTOWN);
    sheetIs(500);
    pill().click();
    await drawn();
    map.fire('moveend');
    const [eases, stops] = [map.eases.length, map.stops];
    assert.ok(eases, 'the line was framed');
    cameras.push(map.eases.at(-1));
    for (const n of [0, 1, 3, 12]) {
      ANSWERS['/api/buses'] = buses(n);
      await pass(5_000);
      await drawn();
      const words = says[lang][n];
      assert.equal(busCount().textContent, words);
      for (const box of [countAt(24 + words.length * (lang === 'zh' ? 11 : 7)), [0, laid.top + 8, 390, laid.top + 63], null]) {
        countIs(box);
        sheetIs(500);
        await drawn();
      }
    }
    assert.deepEqual([map.eases.length, map.stops], [eases, stops], lang);
    close();
  }
  assert.deepEqual(cameras[0], cameras[1]);
});

const seenAt = (map, stop, x, y) => {
  const now = map.project([stop.lon, stop.lat]);
  const world = 512 * 2 ** map.getZoom();
  const { lng, lat } = map.getCenter();
  const at = (1 - Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / Math.PI) / 2 + (now.y - y) / world;
  map.centre = [lng + ((now.x - x) / world) * 360, (Math.atan(Math.sinh(Math.PI * (1 - 2 * at))) * 180) / Math.PI];
};

test('the bus count hides while the name of the open stop is under it, and only once the map is still', async (t) => {
  t.mock.property(ANSWERS, '/api/buses', buses(3));
  const { map, close } = await openMap();
  await tapStop(map, UTOWN);
  pill().click();
  await drawn();
  countIs(countAt(116));
  const isHidden = async () => {
    await drawn();
    assert.ok(busCount().textContent, 'a screen reader still hears it');
    return busCount().classList.contains('hides');
  };
  map.fire('moveend');
  assert.equal(await isHidden(), false, 'the camera made room');

  seenAt(map, UTOWN, 195, 111);
  assert.equal(await isHidden(), false, 'nothing changes until the map says it has stopped');
  map.moving = true;
  countIs(countAt(120));
  assert.equal(await isHidden(), false, 'nor when the count changes on the way');
  map.moving = false;
  map.fire('moveend');
  assert.equal(await isHidden(), true, 'where the map ended up counts, not where it was sent');
  assert.ok(!busCount().style.transform, 'a count has nowhere to go');

  seenAt(map, UTOWN, 60, 111);
  map.fire('movestart', byHand('mousedown'));
  assert.equal(await isHidden(), true);
  map.fire('moveend');
  assert.equal(await isHidden(), false, 'back once there is room');
  countIs([20, laid.top + 8, 370, laid.top + 41]);
  assert.equal(await isHidden(), true, 'a wider count reaches the name');
  close();
});

test('another stop opened where the map need not move brings the bus count back', async (t) => {
  t.mock.property(ANSWERS, '/api/buses', buses(3));
  const { map, close } = await openMap();
  await tapStop(map, UTOWN);
  pill().click();
  await drawn();
  countIs(countAt(116));
  map.fire('movestart', byHand('mousedown'));
  map.zoom = 14;
  seenAt(map, UTOWN, 195, 111);
  map.fire('moveend');
  await drawn();
  assert.ok(busCount().classList.contains('hides'));
  const eases = map.eases.length;
  await tapStop(map, PGP);
  await drawn();
  assert.equal(map.eases.length, eases, 'the map had no need to move');
  assert.ok(!busCount().classList.contains('hides'));
  close();
});

test('a message that is not a count never fades: it steps aside from the name', async (t) => {
  const { map, close } = await openMap();
  t.after(() => (ANSWERS['/api/buses'] = undefined));
  for (const [answer, words] of [
    [buses(0), 'No D2 buses running right now.'],
    [{ available: false, buses: [] }, 'Live buses aren’t available right now.'],
    [{ available: true, stale: true, buses: [BUS] }, 'Bus positions may be out of date'],
  ]) {
    ANSWERS['/api/buses'] = answer;
    await tapStop(map, UTOWN);
    pill().click();
    await drawn();
    map.fire('movestart', byHand('mousedown'));
    seenAt(map, UTOWN, 60, 111);
    countIs(countAt(230));
    map.fire('moveend');
    await drawn();
    assert.equal(busCount().textContent, words);
    assert.ok(!busCount().classList.contains('hides'), words);
    assert.equal(busCount().style.transform, 'translate(72px, 0px)', `${words} at the free edge`);
    seenAt(map, UTOWN, 195, 111);
    map.fire('moveend');
    await drawn();
    assert.equal(busCount().style.transform, 'translate(0px, 69px)', `${words} under the marker`);
    seenAt(map, UTOWN, 195, 300);
    map.fire('moveend');
    await drawn();
    assert.ok(!busCount().style.transform, `${words} back in its place`);
    pill().click();
    await drawn();
  }
  close();
});

test('a tab switched away from leaves the message alone, and it is placed again on the way back', async (t) => {
  t.mock.property(ANSWERS, '/api/buses', buses(0));
  const { map, show, close } = await openMap();
  await tapStop(map, UTOWN);
  pill().click();
  await drawn();
  map.fire('movestart', byHand('mousedown'));
  seenAt(map, UTOWN, 60, 111);
  countIs(countAt(230));
  map.fire('moveend');
  await drawn();
  const placed = 'translate(72px, 0px)';
  assert.equal(busCount().style.transform, placed);
  show(false);
  laid.isAway = true;
  for (const f of watchers.keys()) assert.doesNotThrow(f);
  assert.doesNotThrow(() => map.fire('moveend'));
  await drawn();
  assert.equal(busCount().style.transform, placed, 'nothing is measured while it is out of sight');
  laid.isAway = false;
  laid.count = countAt(200);
  show(true);
  await drawn();
  assert.equal(busCount().style.transform, 'translate(87px, 0px)');
  close();
});

test('new words are never drawn where the last ones were moved to', async (t) => {
  t.mock.property(ANSWERS, '/api/buses', buses(0));
  const { map, close } = await openMap();
  await tapStop(map, UTOWN);
  pill().click();
  await drawn();
  map.fire('movestart', byHand('mousedown'));
  seenAt(map, UTOWN, 60, 111);
  countIs(countAt(230));
  map.fire('moveend');
  await drawn();
  const seen = [];
  const changed = new MutationObserver(async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
    seen.push([busCount().textContent, busCount().style.transform]);
  });
  changed.observe(busCount(), { childList: true, characterData: true, subtree: true });
  ANSWERS['/api/buses'] = { available: false, buses: [] };
  laid.count = countAt(260);
  await pass(5_000);
  for (let i = 0; i < 5; i++) await Promise.resolve();
  changed.disconnect();
  assert.deepEqual(seen[0], ['Live buses aren’t available right now.', 'translate(0px, 69px)']);
  close();
});

test('the styles fade a hidden count, and keep one line for it whatever it says', () => {
  const css = read('app/app.css');
  const rule = (name) => new RegExp(`\\n${name} \\{([^}]*)\\}`).exec(css)?.[1] ?? '';
  assert.match(rule('\\.map-status\\.hides'), /opacity: 0;/);
  const [, down] = /padding: (\d+)px/.exec(rule('\\.map-status'));
  assert.match(rule('\\.map-top > \\.map-note'), new RegExp(`[^-]height: calc\\(1lh \\+ ${2 * down}px\\)`));
});

const marked = (map) => {
  const [on, dot, name] = ['stop-on', 'stop-on-dot', 'stop-on-name'].map((id) => map.getLayer(id).filter);
  assert.deepEqual([dot, name], [on, on], 'the marker and its name go together');
  assert.equal(on[0], '==');
  assert.deepEqual(map.getLayer('stop-names').filter, ['!=', ...on.slice(1)], 'its everyday name gives way');
  return on[2];
};

test('the open stop is marked until another is chosen or its sheet closes, a line shown or not', async (t) => {
  t.mock.property(ANSWERS, '/api/arrivals', BOARD);
  const { map, close } = await openMap();
  map.fire('style.load');
  assert.equal(marked(map), '');
  await tapStop(map);
  assert.equal(marked(map), 'PGP');
  pill().click();
  await drawn();
  assert.equal(marked(map), 'PGP', 'with a line shown');
  await tapStop(map, UTOWN);
  assert.equal(marked(map), 'UTOWN');
  map.layers = [];
  map.fire('style.load');
  assert.equal(marked(map), 'UTOWN', 'after the theme changes');
  await tapOn(map, null);
  assert.equal(marked(map), '');
  close();
});

test('the marker stands above the other stops, and its name above every label and bus', async () => {
  const { map, close } = await openMap();
  map.fire('style.load');
  const order = map.layers.map((l) => l.id);
  assert.equal(order.at(-1), 'stop-on-name');
  assert.ok(order.indexOf('stop-on') > order.indexOf('stops'));
  assert.ok(order.indexOf('stop-on-dot') > order.indexOf('stop-on'));
  const name = map.getLayer('stop-on-name');
  assert.equal(name.minzoom, undefined, 'at every zoom');
  assert.equal(name.layout['text-allow-overlap'], true);
  close();
});

test('a stop whose name the sheet would cut moves clear with its name', async () => {
  const { map, close } = await openMap();
  sheetIs(200);
  await tapStop(map);
  sheetIs(200);
  await drawn();
  map.eases = [];
  map.fire('movestart', byHand('mousedown'));
  await tapOn(map, null);
  const left = laid.map.width / 2 - 25;
  map.centre = [UTOWN.lon + (left / (512 * 2 ** 15)) * 360, UTOWN.lat];
  await tapStop(map, UTOWN);
  await drawn();
  assert.equal(map.eases.length, 1, 'the dot was clear but its name was not');
  assert.ok(pxOf(map, UTOWN).x >= ('University Town'.length * 0.6 * 14) / 2, JSON.stringify(pxOf(map, UTOWN)));
  close();
});

function drawing(map) {
  const loaded = new Set();
  map.getSource = (id) => ({ setData() {}, id });
  map.isSourceLoaded = (id) => loaded.has(id);
  map.off = (type, f) => void (map.heard[type] = (map.heard[type] ?? []).filter((x) => x !== f));
  map.triggerRepaint = () => map.fire('render');
  return {
    loads: async (id) => {
      loaded.add(id);
      map.fire('render');
      await drawn();
    },
    fails: async (id) => {
      loaded.add(id);
      map.fire('error', { error: new Error(id), sourceId: id });
      await drawn();
    },
  };
}
const waitWords = () => document.querySelector('.map-wait')?.textContent ?? null;
const NO_MAP = 'The map needs a connection the first time.';

test('the map says it is loading until its streets are on screen, whenever the routes come', async () => {
  for (const order of [
    ['routes', 'protomaps'],
    ['protomaps', 'routes'],
  ]) {
    const { map, close } = await openMap();
    const draw = drawing(map);
    assert.equal(waitWords(), 'Loading…');
    for (const id of order) {
      await draw.loads(id);
      assert.equal(waitWords(), id === 'protomaps' || order[0] === 'protomaps' ? null : 'Loading…', `${order}: after ${id}`);
    }
    close();
  }
});

test('streets that fail leave the map with its routes, and nothing said before the routes are there', async (t) => {
  t.mock.method(console, 'error', () => {});
  const { map, close } = await openMap();
  const draw = drawing(map);
  await draw.fails('protomaps');
  assert.equal(waitWords(), 'Loading…');
  await draw.loads('routes');
  assert.equal(waitWords(), null);
  close();
});

test('a map still waiting after 15 seconds of being open says so, unless its routes are there to use', async () => {
  const { map, show, close } = await openMap();
  const draw = drawing(map);
  await pass(14_000);
  show(false);
  await drawn();
  await pass(60_000);
  show(true);
  await drawn();
  await pass(14_900);
  await drawn();
  assert.equal(waitWords(), 'Loading…', 'time on another tab does not count');
  await pass(200);
  await drawn();
  assert.equal(waitWords(), NO_MAP);
  await draw.loads('routes');
  assert.equal(waitWords(), null);
  close();
});

async function openMapInApp() {
  globalThis.fakeMap = null;
  const app = await openApp({ hash: '#now', place: fakePlace() });
  Object.assign(navigator.geolocation, { watchPosition: () => 1, clearWatch() {} });
  await drawn();
  const pen = new Proxy({}, { get: () => () => ({}) });
  Object.getPrototypeOf(document.createElement('canvas')).getContext = () => pen;
  return app;
}

test('a map that fails says so once, with no “Loading…” beside it', async (t) => {
  t.mock.method(console, 'error', () => {});
  const app = await openMapInApp();
  await app.go('map');
  for (let i = 0; i < 200 && !document.querySelector('#map .hint'); i++) {
    for (const x of app.asked.filter((y) => y.path === '/api/campus' && !y.done)) await x.fails();
    await drawn();
  }
  const said = [...document.querySelectorAll('#tab-map .hint')].map((x) => x.textContent);
  assert.deepEqual(said, [NO_MAP]);
});

test('the real map takes the place of the last tab as soon as its streets are drawn', async () => {
  const app = await openMapInApp();
  const shown = () => [...document.querySelectorAll('main')].filter((x) => !x.hidden && !x.classList.contains('coming')).map((x) => x.id);
  await app.go('map');
  for (let i = 0; i < 200 && !globalThis.fakeMap; i++) {
    for (const x of app.asked.filter((y) => y.path === '/api/campus' && !y.done)) await x.answer(CAMPUS);
    await drawn();
  }
  const draw = drawing(globalThis.fakeMap);
  await draw.loads('routes');
  assert.deepEqual(shown(), ['tab-now'], 'routes alone are not the map');
  await draw.loads('protomaps');
  assert.deepEqual(shown(), ['tab-map']);
  assert.equal(waitWords(), null);
});
