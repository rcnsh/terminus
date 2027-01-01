import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import LOST from '../../../fixtures/answers/walk-no-position.json' with { type: 'json' };
import { $, drawn, openApp, setNow } from './_app.mjs';
import { pass } from './_clock.mjs';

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

function refuseFocusOutOfUse(t) {
  const { focus } = HTMLElement.prototype;
  t.after(() => (HTMLElement.prototype.focus = focus));
  HTMLElement.prototype.focus = function (...given) {
    if (!this.closest('[inert], [hidden]')) Reflect.apply(focus, this, given);
  };
}

async function linkedWhileMapWaits(t, beforeSheet = () => {}) {
  const app = await openApp({ hash: '#now' });
  refuseFocusOutOfUse(t);
  await drawn();
  await app.go('map/stop/RAFFLES');
  assert.equal($('.map-sheet'), null);
  beforeSheet();
  await answerCampus(app);
  const title = $('.map-sheet h2');
  assert.equal(title.textContent, 'Raffles Hall');
  assert.deepEqual([$('#tab-now').hidden, $('#tab-map').inert], [false, true]);
  assert.notEqual(document.activeElement, title);
  return { app, title };
}

test('a linked stop has focus once the map it waited for is shown', async (t) => {
  const { title } = await linkedWhileMapWaits(t);
  await pass(600);
  assert.deepEqual([$('#tab-now').hidden, $('#tab-map').inert], [true, false]);
  assert.equal(document.activeElement, title);
});

test('a linked stop leaves focus where it was moved to while the map was waited for', async (t) => {
  const settings = () => $('.tabbar a[data-tab="settings"]');
  const move = () => settings().focus();
  for (const [beforeSheet, afterSheet] of [
    [move, () => {}],
    [() => {}, move],
  ]) {
    await linkedWhileMapWaits(t, beforeSheet);
    afterSheet();
    await pass(600);
    assert.equal($('#tab-map').inert, false);
    assert.equal(document.activeElement, settings());
  }
});

test('a linked stop does not take focus on a later visit after another tab was opened', async (t) => {
  for (const wait of [0, 120]) {
    const { app, title } = await linkedWhileMapWaits(t);
    location.hash = '#buses';
    dispatchEvent(new Event('hashchange'));
    await pass(wait);
    await app.go('map');
    await pass(600);
    assert.equal($('#tab-map').inert, false);
    assert.ok(title.isConnected);
    assert.notEqual(document.activeElement, title);
  }
});
