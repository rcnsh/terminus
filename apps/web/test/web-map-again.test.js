import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { $, drawn, openApp } from './_app.mjs';

const MAP_STAND_IN = `export const MapTab = () => 'the map is drawn';
export const home = () => void globalThis.mapWentHome++;`;
const net = { up: false, asked: [] };
registerHooks({
  resolve(spec, ctx, next) {
    if (!spec.startsWith('/app/map.js')) return next(spec, ctx);
    net.asked.push(spec);
    if (!net.up) throw new Error('offline');
    return { url: `data:text/javascript,${encodeURIComponent(MAP_STAND_IN)}`, shortCircuit: true };
  },
});

test('Map tapped again after the map could not be loaded tries to load it again, and goes home once it has', async () => {
  globalThis.mapWentHome = 0;
  await openApp({ hash: '#map' });
  const thrown = [];
  window.addEventListener('error', (e) => thrown.push(e.error?.message ?? e.message));
  const shown = () =>
    [...$('#tab-map').childNodes]
      .filter((x) => !x.classList?.contains('map-wait'))
      .map((x) => x.textContent)
      .join('');
  const tapMap = async () => {
    const tap = new Event('click', { bubbles: true, cancelable: true });
    $('.tabbar a[data-tab="map"]').dispatchEvent(tap);
    await drawn();
    return tap.defaultPrevented;
  };
  assert.deepEqual([net.asked, shown()], [['/app/map.js'], 'MapThe map needs a connection the first time.']);

  assert.equal(await tapMap(), true);
  assert.deepEqual(thrown, []);
  assert.deepEqual([net.asked, shown()], [['/app/map.js', '/app/map.js?retry=1'], 'MapThe map needs a connection the first time.']);

  net.up = true;
  await tapMap();
  assert.deepEqual([net.asked.at(-1), shown(), globalThis.mapWentHome], ['/app/map.js?retry=2', 'Mapthe map is drawn', 0]);

  await tapMap();
  assert.deepEqual([net.asked.length, thrown, globalThis.mapWentHome], [3, [], 1]);
});
