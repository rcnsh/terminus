import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { NINE, PROFILE, drawn, fakePlace, fixAt, setNow, visit } from './_app.mjs';

const FAKE_MAP = `export class Map {
  constructor({ container }) { this.getContainer = () => container; this.heard = {}; this.jumps = []; this.touchZoomRotate = this.keyboard = { disableRotation() {} }; globalThis.fakeMap = this; }
  on(type, layer, f = layer) { (this.heard[type] ??= []).push(f); return this; }
  off() {}
  fire(type, event = {}) { for (const f of [...(this.heard[type] ?? [])]) f(event); }
  addControl(control) { if (control.onAdd) this.getContainer().append(control.onAdd(this)); }
  jumpTo(to) { this.jumps.push(to); }
  getSource() { return { setData() {} }; }
  queryRenderedFeatures() { return this.under ?? []; }
  project() { return { x: 0, y: 0 }; }
  getZoom() { return 15; }
  cameraForBounds() {} getLayer() {} hasImage() {} addImage() {} resize() {} getPadding() { return {}; } loaded() { return false; } once() {} setMaxBounds() {} isSourceLoaded() { return false; }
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
const CAMPUS = {
  stops: [PGP, { code: 'UTOWN', name: 'University Town', lat: 1.3036, lon: 103.7745, services: ['D2'] }],
  routes: { D2: { color: '#123456', line: [] } },
};
const ANSWERS = { '/api/campus': CAMPUS, '/api/me/profile': PROFILE };
const AT_PGP = [{ center: [PGP.lon, PGP.lat], zoom: 17 }];
const STOP_UNDER_TAP = { layer: { id: 'stops' }, geometry: { coordinates: [PGP.lon, PGP.lat] }, properties: { code: 'PGP' } };

test.beforeEach(() => setNow(NINE));

async function openMap() {
  const { load } = visit('https://terminus.run/app/#map', '<div id="root"></div>');
  globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  globalThis.fetch = async (path) =>
    Response.json(ANSWERS[new URL(path, location.href).pathname] ?? { available: true, buses: [], board: [] });
  const place = fakePlace();
  place.install();
  Object.assign(navigator.geolocation, { watchPosition: () => 1, clearWatch() {} });
  const { MapTab } = await load('app/map.js');
  const { html, render } = await load('assets/ui.js');
  globalThis.fakeMap = null;
  const pen = new Proxy({}, { get: () => () => ({}) });
  Object.getPrototypeOf(document.createElement('canvas')).getContext = () => pen;
  const root = document.getElementById('root');
  render(html`<${MapTab} visible=${true} />`, root);
  for (let i = 0; i < 200 && !(globalThis.fakeMap && place.waiting.length); i++) await drawn();
  assert.equal(place.waiting.length, 1, 'the map asks where you are');
  return { place, map: globalThis.fakeMap, close: () => render(null, root) };
}

test('the map opens on your nearest stop when the fix arrives with nothing touched, a resize included', async () => {
  const { place, map, close } = await openMap();
  map.fire('movestart', {});
  await place.arrives(fixAt(PGP.lat));
  assert.deepEqual(map.jumps, AT_PGP);
  close();
});

for (const [did, act] of [
  ['picked a service', () => document.querySelector('.map-pills button').click()],
  ['opened a stop', (map) => map.fire('click', { point: { x: 0, y: 0 } })],
  ['moved the map by hand', (map) => map.fire('movestart', { originalEvent: new Event('mousedown') })],
  ['pressed “Back to campus”', () => document.querySelector('.map-recentre').click()],
]) {
  test(`a fix that arrives after you ${did} leaves the map where you put it`, async () => {
    const { place, map, close } = await openMap();
    map.under = [STOP_UNDER_TAP];
    act(map);
    await drawn();
    assert.equal(Boolean(document.querySelector('.map-sheet')), did === 'opened a stop');
    await place.arrives(fixAt(PGP.lat));
    assert.deepEqual(map.jumps, []);
    close();
  });
}
