import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { $, drawn, moves, openApp } from './_app.mjs';
import { pass } from './_clock.mjs';
import { PUBLIC, read } from './_web.mjs';

const mapStandIn = (copy) => `import { isDrawn } from '${new URL(`app/map-files.js?copy=${copy}`, PUBLIC)}';
await globalThis.mapCode;
globalThis.mapDraws = () => isDrawn.set(true);
export const home = () => {};
export const MapTab = () => 'the map';`;
registerHooks({
  resolve(spec, ctx, next) {
    if (!spec.startsWith('/app/map.js')) return next(spec, ctx);
    const copy = /copy=(\d+)/.exec(ctx.parentURL ?? '')?.[1];
    return { url: `data:text/javascript,${encodeURIComponent(mapStandIn(copy))}`, shortCircuit: true };
  },
});

const views = () => [...document.querySelectorAll('main')].filter((x) => !x.hidden && !x.classList.contains('coming'));
const shown = () => views().map((x) => x.id);
const tappable = () =>
  views()
    .filter((x) => !x.inert)
    .map((x) => x.id);
const lit = () => $('.tabbar a[aria-current="page"]').dataset.tab;
const navigates = (navigationType) => window.navigation?.heard?.({ navigationType });
function hearNavigation(t) {
  window.navigation = {
    addEventListener(_, f) {
      this.heard = f;
    },
  };
  t.after(() => delete window.navigation);
}
const to = (tab) => {
  navigates('push');
  location.hash = `#${tab}`;
  dispatchEvent(new Event('hashchange'));
};
const onTab = () => ['map', 'settings', 'buses', 'nearby'].find((n) => document.body.classList.contains(`on-${n}`)) ?? 'now';
const open = async (hash = '#now') => {
  const app = await openApp({ hash });
  await drawn();
  return app;
};

test('the tab being left stays on screen, out of use, until the next one takes its place', async () => {
  await open();
  moves.length = 0;
  to('settings');
  await drawn();
  assert.deepEqual([shown(), tappable(), lit()], [['tab-now'], [], 'settings']);
  await pass(119);
  assert.deepEqual(shown(), ['tab-now']);
  await pass(1);
  assert.deepEqual([shown(), tappable(), onTab()], [['tab-settings'], ['tab-settings'], 'settings']);
  assert.deepEqual(
    moves.filter((x) => x.el.matches('main')),
    [],
    'no tab fades',
  );
});

test('back to the tab being left, before it has gone: the screen stays on it, as the address says', async () => {
  const app = await open();
  const before = app.asked.length;
  to('nearby');
  await pass(40);
  to('now');
  await drawn();
  assert.deepEqual([shown(), tappable(), lit()], [['tab-now'], ['tab-now'], 'now']);
  await pass(300);
  assert.equal(location.hash, '#now');
  assert.deepEqual(shown(), ['tab-now']);
  assert.equal(onTab(), 'now');
  assert.match(document.title, /^Now · /);
  assert.equal(app.asked.length, before, 'neither tab asks for anything');
});

test('tabs tapped faster than they open: only the last one opens, and the screen is never empty', async () => {
  const app = await open();
  const seen = [];
  for (const tab of ['buses', 'map', 'settings', 'now', 'map', 'buses', 'settings']) {
    to(tab);
    for (let ms = 0; ms < 80; ms += 20) {
      await pass(20);
      seen.push(shown().join());
    }
  }
  assert.deepEqual([...new Set(seen)], ['tab-now']);
  assert.equal(app.nearby().length, 0);
  await pass(120);
  assert.deepEqual([shown(), tappable(), lit()], [['tab-settings'], ['tab-settings'], 'settings']);
});

test('the first time, the map takes the place of the last tab once it has drawn', async () => {
  await open();
  to('map');
  await pass(120);
  await drawn();
  assert.deepEqual([shown(), tappable(), lit(), onTab()], [['tab-now'], [], 'map', 'now']);
  assert.equal($('#tab-map').hidden, false, 'the map has its size');
  assert.equal($('#tab-map').inert, true, 'nothing in it takes a tap');
  assert.match(
    read('app/app.css'),
    /\.map-tab\.coming, \.map-tab\.coming \* \{ visibility: hidden !important; \}/,
    'nothing in it can be drawn, whatever its own styles say',
  );
  globalThis.mapDraws();
  await drawn();
  assert.deepEqual([shown(), tappable(), onTab()], [['tab-map'], ['tab-map'], 'map']);

  to('now');
  await pass(120);
  to('map');
  await pass(120);
  assert.deepEqual(shown(), ['tab-map'], 'a map already drawn comes at once');
});

test('a map that is slow to draw is shown loading', async () => {
  await open();
  to('map');
  await pass(719);
  assert.deepEqual(shown(), ['tab-now']);
  await pass(1);
  assert.deepEqual([shown(), tappable()], [['tab-map'], ['tab-map']]);
});

test('“Loading…” stays the same one message when the map’s code arrives late', async (t) => {
  await open();
  let arrives;
  globalThis.mapCode = new Promise((done) => (arrives = done));
  t.after(() => delete globalThis.mapCode);
  to('map');
  await pass(720);
  const said = () => [...document.querySelectorAll('#tab-map [role="status"]')];
  const [first] = said();
  assert.deepEqual([$('#tab-map').textContent, first.textContent], ['MapLoading…', 'Loading…']);
  arrives();
  for (let i = 0; i < 20; i++) await drawn();
  assert.match($('#tab-map').textContent, /the map/);
  assert.equal(said().length, 1);
  assert.equal(said()[0], first);
});

test('another tab tapped while the map gets ready: the map never comes', async () => {
  await open();
  to('map');
  await pass(200);
  to('now');
  await pass(120);
  assert.deepEqual([shown(), tappable(), lit()], [['tab-now'], ['tab-now'], 'now']);
  globalThis.mapDraws();
  await pass(700);
  assert.deepEqual([shown(), onTab()], [['tab-now'], 'now']);
});

test('each tab comes back scrolled to where you left it, by tab or by Back', async (t) => {
  await open();
  const ROOM = { 'tab-now': 259, 'tab-buses': 700, 'tab-settings': 182, 'tab-map': 0 };
  let y = 0;
  const clamp = () => (y = Math.min(y, Math.max(...shown().map((id) => ROOM[id]))));
  const was = Object.getOwnPropertyDescriptor(window, 'scrollY');
  t.after(() => (was ? Object.defineProperty(window, 'scrollY', was) : delete window.scrollY));
  Object.defineProperty(window, 'scrollY', { configurable: true, get: clamp });
  window.scrollTo = (_, top) => {
    y = top;
    clamp();
    dispatchEvent(new Event('scroll'));
  };
  const visit = async (tab) => {
    to(tab);
    await pass(120);
    if (tab === 'map') globalThis.mapDraws();
    await drawn();
  };
  for (const [tab, left] of [
    ['now', 259],
    ['buses', 400],
    ['settings', 150],
  ])
    for (const via of ['map', 'now', 'buses', 'settings'].filter((x) => x !== tab)) {
      await visit(tab);
      window.scrollTo(0, left);
      await visit(via);
      await visit(tab);
      assert.equal(window.scrollY, left, `${tab}, by way of ${via}`);
    }
});

test('a tab tapped in the same frame as the page moved keeps the place the page moved to', async (t) => {
  hearNavigation(t);
  await open();
  let y = 0;
  const was = Object.getOwnPropertyDescriptor(window, 'scrollY');
  t.after(() => (was ? Object.defineProperty(window, 'scrollY', was) : delete window.scrollY));
  Object.defineProperty(window, 'scrollY', { configurable: true, get: () => y });
  window.scrollTo = (_, top) => (y = top);
  to('settings');
  await pass(120);
  navigates('push');
  y = 150;
  location.hash = '#now';
  dispatchEvent(new Event('hashchange'));
  await pass(120);
  assert.deepEqual([shown(), y], [['tab-now'], 0]);
  to('settings');
  await pass(120);
  assert.deepEqual([shown(), y], [['tab-settings'], 150]);
});

test('the page being left by Back stays where it was until the next one takes its place', async (t) => {
  hearNavigation(t);
  await open();
  let y = 0;
  const was = Object.getOwnPropertyDescriptor(window, 'scrollY');
  t.after(() => (was ? Object.defineProperty(window, 'scrollY', was) : delete window.scrollY));
  Object.defineProperty(window, 'scrollY', { configurable: true, get: () => y });
  window.scrollTo = (_, top) => {
    y = top;
    dispatchEvent(new Event('scroll'));
  };
  window.scrollTo(0, 40);
  to('settings');
  await pass(120);
  window.scrollTo(0, 226);
  navigates('traverse');
  history.replaceState(null, '', '#now');
  window.scrollTo(0, 40);
  dispatchEvent(new Event('hashchange'));
  assert.equal(y, 226, 'the browser had moved it');
  await pass(119);
  assert.deepEqual([shown(), y], [['tab-settings'], 226]);
  await pass(1);
  assert.deepEqual([shown(), y], [['tab-now'], 40]);
  to('settings');
  await pass(120);
  assert.equal(y, 226);
});
