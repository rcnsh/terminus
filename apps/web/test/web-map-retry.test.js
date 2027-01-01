import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { drawn, openApp } from './_app.mjs';
import { pass } from './_clock.mjs';

const FAKE_MAP = `export class Map {
  constructor() { this.heard = {}; this.touchZoomRotate = this.keyboard = { disableRotation() {} }; globalThis.fakeMap = this; }
  on(type, layer, f = layer) { (this.heard[type] ??= []).push(f); }
  off(type, f) { this.heard[type] = this.heard[type]?.filter((x) => x !== f); }
  once() {}
  addControl() {}
  resize() {}
  getSource() { return { setData() {} }; }
  isSourceLoaded() { return true; }
  getCanvas() { return { style: {}, focus() {} }; }
  draws() { for (const f of this.heard.render ?? []) f(); }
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

const CAMPUS = { stops: [{ code: 'PGP', name: 'PGP', lat: 1.29, lon: 103.78, services: ['D2'] }], routes: {} };
const shown = () => [...document.querySelectorAll('main')].filter((x) => !x.hidden && !x.classList.contains('coming')).map((x) => x.id);
const said = () => [...document.querySelectorAll('#tab-map .hint')].map((x) => x.textContent);
const NO_MAP = 'The map needs a connection the first time.';

async function failed() {
  const app = await openApp({ hash: '#now' });
  await drawn();
  const campus = () => app.asked.filter((x) => x.path === '/api/campus' && !x.done);
  for (const one of campus()) await one.fails();
  await app.go('map');
  await pass(600);
  for (const one of campus()) await one.fails();
  await drawn();
  return { app, campus };
}

test('a map that failed is waited for again when it is opened again', async () => {
  globalThis.fakeMap = null;
  const { app, campus } = await failed();
  assert.deepEqual([shown(), said()], [['tab-map'], [NO_MAP]]);

  await app.go('now');
  await drawn();
  await app.go('map');
  assert.equal(campus().length, 1, 'it is asked for again');
  assert.deepEqual(shown(), ['tab-now'], 'the map has not drawn, so the last tab stays');

  await campus()[0].answer(CAMPUS);
  await drawn();
  assert.ok(globalThis.fakeMap);
  assert.deepEqual(shown(), ['tab-now'], 'built is not drawn');
  globalThis.fakeMap.draws();
  await drawn();
  assert.deepEqual([shown(), said()], [['tab-map'], []]);
});

test('a map opened again that fails again says so at once', async () => {
  const { app, campus } = await failed();
  await app.go('now');
  await drawn();
  await app.go('map');
  await campus()[0].fails();
  await drawn();
  assert.deepEqual([shown(), said()], [['tab-map'], [NO_MAP]]);
});

test('a map that fails while another tab is open is waited for when it is opened again', async () => {
  const app = await openApp({ hash: '#now' });
  await drawn();
  const campus = () => app.asked.filter((x) => x.path === '/api/campus' && !x.done);
  for (const one of campus()) await one.fails();
  await app.go('map');
  await app.go('now');
  await campus()[0].fails();
  await app.go('map');
  assert.equal(campus().length, 1);
  assert.deepEqual([shown(), said()], [['tab-now'], ['Loading…']]);
  await pass(600);
  assert.deepEqual([shown(), said()], [['tab-map'], ['Loading…']]);
});
