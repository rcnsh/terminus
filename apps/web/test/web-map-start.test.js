import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { NINE, PROFILE, drawn, fakePlace, fixAt, openApp, setNow, visit } from './_app.mjs';
import { pass } from './_clock.mjs';

const FAKE_MAP = `export class Map {
  constructor({ container }) { this.getContainer = () => container; this.heard = {}; this.jumps = []; this.flights = []; this.eases = []; this.touchZoomRotate = this.keyboard = { disableRotation() {} }; globalThis.fakeMap = this; }
  on(type, layer, f = layer) { (this.heard[type] ??= []).push(f); return this; }
  off() {}
  fire(type, event = {}) { for (const f of [...(this.heard[type] ?? [])]) f(event); }
  addControl(control) { if (control.onAdd) this.getContainer().append(control.onAdd(this)); }
  jumpTo(to) { this.jumps.push(to); }
  flyTo(to) { this.flights.push(to); }
  easeTo(to) { this.eases.push(to); }
  cameraForBounds() { return this.camera; }
  getCanvas() { return { style: {}, focus() {} }; }
  getSource() { return { setData() {} }; }
  queryRenderedFeatures() { return this.under ?? []; }
  project() { return { x: 0, y: 0 }; }
  getZoom() { return 15; }
  resize() { for (const type of ['movestart', 'move', 'resize', 'moveend']) this.fire(type); }
  setStyle(style) { this.style = style; }
  setFilter() {} setPaintProperty() {}
  getLayer() {} hasImage() {} addImage() {} getPadding() { return {}; } loaded() { return false; } once() {} setMaxBounds() {} isSourceLoaded() { return false; }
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
const ANSWERS = { '/api/campus': CAMPUS, '/api/me/profile': PROFILE };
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
async function openMap() {
  const { load } = visit('https://terminus.run/app/#map', '<div id="root" class="map-tab"></div>');
  globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  globalThis.fetch = async (path) =>
    Response.json(ANSWERS[new URL(path, location.href).pathname] ?? { available: true, buses: [], board: [] });
  const place = fakePlace();
  place.install();
  Object.assign(navigator.geolocation, { watchPosition: (ok) => watched.push(ok), clearWatch() {} });
  const { MapTab } = await load('app/map.js');
  const { html, render } = await load('assets/ui.js');
  globalThis.fakeMap = null;
  const pen = new Proxy({}, { get: () => () => ({}) });
  Object.getPrototypeOf(document.createElement('canvas')).getContext = () => pen;
  const root = document.getElementById('root');
  const show = (visible) => render(html`<${MapTab} visible=${visible} />`, root);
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
    map.camera = { center: [PGP.lon, PGP.lat], zoom: 15 };
    document.querySelector('.map-pills button').click();
    await drawn();
    assert.equal(map.eases.length, 1, 'the line is fitted when picked');
    map.resize();
    assert.equal(map.eases.length, 2);
    act(map);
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
  await pass(90);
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
