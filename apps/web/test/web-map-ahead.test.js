import test from 'node:test';
import assert from 'node:assert/strict';
import { CARD, DAY, fakePlace, minutes, openApp, passWait } from './_app.mjs';
import { settle } from './_dom.mjs';

const WIFI = { type: 'wifi', saveData: false };
const styles = (app) => app.asked.filter((x) => x.path === '/map/style.json');
const code = () => [...document.head.querySelectorAll('link[rel="modulepreload"]')].filter((x) => /maplibre/.test(x.href)).length;
const open = async (options = {}) => {
  document.head?.replaceChildren?.();
  const app = await openApp({ place: fakePlace({ state: 'denied' }), controlled: true, connection: WIFI, ...options });
  await app.day()[0].answer(DAY);
  await app.next()[0].answer(CARD);
  return app;
};
const nothing = (app) => {
  assert.deepEqual(app.told, []);
  assert.equal(styles(app).length, 0);
  assert.equal(code(), 0);
};

for (const type of ['wifi', 'ethernet'])
  test(`on ${type}, a launch's card in front for ten seconds: the map's file, style and code are fetched, once`, async () => {
    const app = await open({ connection: { type } });
    nothing(app);
    assert.equal(await passWait(10_000), 1);
    assert.deepEqual(app.told, ['keep-map']);
    assert.equal(styles(app).length, 1);
    assert.deepEqual(styles(app)[0].query, { theme: 'light', lang: 'en' });
    assert.ok(code() > 0);
    assert.equal(app.asked.filter((x) => x.path.endsWith('/maplibre-gl-worker.mjs')).length, 1);
    await app.go('settings');
    await app.go('now');
    assert.equal(await passWait(10_000), 0, 'once per page load');
  });

for (const [name, options] of [
  ['mobile data', { connection: { type: 'cellular' } }],
  ['a browser that does not say what it is on', { connection: undefined }],
  ['a connection of no known type', { connection: { type: 'unknown' } }],
  ['Data Saver', { connection: { type: 'wifi', saveData: true } }],
  ['no service worker in control', { controlled: false }],
  ['setup not finished', { me: { email: null, onboarding: 'full' } }],
  ['a map file checked this week', { keptMapAt: Date.now() - minutes(60 * 24 * 6) }],
])
  test(`${name}: nothing is fetched ahead`, async () => {
    const app = await open(options);
    await passWait(10_000);
    nothing(app);
  });

test('a map file due its weekly check is checked', async () => {
  const app = await open({ keptMapAt: Date.now() - minutes(60 * 24 * 8) });
  await passWait(10_000);
  assert.deepEqual(app.told, ['keep-map']);
});

test('no card of this launch yet: nothing', async () => {
  const app = await openApp({ place: fakePlace({ state: 'denied' }), controlled: true, connection: WIFI, keptNext: CARD });
  assert.equal(await passWait(10_000), 0);
  nothing(app);
});

test('another tab in front stops the wait, and coming back starts it again', async () => {
  const app = await open();
  await app.go('settings');
  assert.equal(await passWait(10_000), 0);
  nothing(app);
  await app.go('now');
  assert.equal(await passWait(10_000), 1);
});

test('a page out of sight stops it too', async (t) => {
  await open();
  const hidden = t.mock.getter(document, 'visibilityState', () => 'hidden');
  document.dispatchEvent(new Event('visibilitychange'));
  await settle();
  assert.equal(await passWait(10_000), 0);
  hidden.mock.restore();
});

test('an API request on its way is let through first', async () => {
  const app = await open();
  const { send } = await app.load('account/dom.js');
  const busy = send('/api/campus');
  await passWait(10_000);
  nothing(app);
  await app.asked.at(-1).answer({});
  await busy;
  assert.equal(await passWait(1_000), 1);
  assert.deepEqual(app.told, ['keep-map']);
});
