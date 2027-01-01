import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import LOST from '../../../fixtures/answers/walk-no-position.json' with { type: 'json' };
import { $, drawn, openApp, setNow } from './_app.mjs';

const FAKE_MAP = `export class Map {
  constructor({ container }) { this.getContainer = () => container; this.touchZoomRotate = this.keyboard = { disableRotation() {} }; }
  easeTo() {} on() { return this; } off() {} once() {} addControl() {} jumpTo() {} flyTo() {} cameraForBounds() {} resize() {} setStyle() {}
  setFilter() {} setPaintProperty() {} setMaxBounds() {} getLayer() {} hasImage() {} addImage() {}
  getCanvas() { return { style: {}, focus() {} }; } getSource() { return { setData() {} }; } getPadding() { return {}; }
  queryRenderedFeatures() { return []; } project() { return { x: 0, y: 0 }; } getZoom() { return 15; }
  stop() {} isMoving() { return false; } getCenter() { return { lng: 103.7745, lat: 1.3036 }; } addSource() {} addLayer() {} setLayoutProperty() {}
  loaded() { return true; } isSourceLoaded() { return false; }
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

const RAFFLES = { code: 'RAFFLES', name: 'Raffles Hall', lat: 1.300946, lon: 103.772703, services: ['R2'] };

const boardsAsked = (app) => app.asked.filter((x) => x.path === '/api/arrivals').map((x) => x.query.stop);

async function answerCampus(app) {
  for (let i = 0; i < 200 && !$('.map-sheet'); i++) {
    app.asked.filter((x) => x.path === '/api/campus' && !x.done).forEach((x) => x.answer({ stops: [RAFFLES], routes: {} }));
    await drawn();
  }
  for (let i = 0; i < 5; i++) await drawn();
}

test('Find a stop opens the map at the stop the server sent, with its walking directions', async () => {
  const at = Date.parse(LOST.asOf);
  setNow(at);
  const app = await openApp({ keptNext: LOST, keptAt: at });
  const href = $('#tab-now .walk-go').getAttribute('href');
  assert.ok(href.startsWith('/app/#'), href);
  await app.go(href.split('#')[1]);
  await answerCampus(app);
  assert.equal($('.map-sheet h2')?.textContent, 'Raffles Hall');
  assert.equal(location.hash, '#map');
  assert.equal($('#tab-map').hidden, false);
  const { lat, lon } = LOST.card.onFoot.stop;
  assert.ok($('.map-sheet a[aria-label="Walking directions"]').href.includes(`${lat},${lon}`));
});

for (const [hash, why] of [
  ['#map/stop/NOPE', 'a stop there is not'],
  ['#map/stop/%', 'an address cut short'],
])
  test(`the map opens as usual for ${why}`, async () => {
    const app = await openApp({ hash });
    await answerCampus(app);
    assert.equal(location.hash, '#map');
    assert.equal($('#tab-map').hidden, false);
    assert.equal($('.map-sheet'), null);
    assert.deepEqual(boardsAsked(app), []);
  });

test('a stop closed on the map stays closed on coming back to it', async () => {
  const app = await openApp({ hash: '#map/stop/RAFFLES' });
  await answerCampus(app);
  assert.equal($('.map-sheet h2')?.textContent, 'Raffles Hall');
  assert.deepEqual(boardsAsked(app), ['RAFFLES']);
  $('.map-sheet button[aria-label="Close"]').click();
  await drawn();
  assert.equal($('.map-sheet:not(.leaving)'), null);
  await app.go('now');
  await app.go('map');
  assert.equal($('#tab-map').hidden, false);
  assert.equal($('.map-sheet:not(.leaving)'), null);
  assert.deepEqual(boardsAsked(app), ['RAFFLES']);
});
