import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import SETUP from '../../../fixtures/setup/profile.json' with { type: 'json' };
import { CAMPUS } from './_campus.mjs';
import { $, CARD, DAY, drawn, fakePlace, openApp } from './_app.mjs';

const down = new Set();
let asked = [];
registerHooks({
  resolve(spec, ctx, next) {
    if (!spec.startsWith('/account/settings')) return next(spec, ctx);
    asked.push(spec);
    if (down.has(spec.split('?')[0])) throw new TypeError('Failed to fetch dynamically imported module');
    return next(spec, ctx);
  },
});

const HELD = { version: 1, ...SETUP, lang: 'en' };
async function open() {
  asked = [];
  const app = await openApp({ place: fakePlace({ state: 'denied' }), profile: HELD });
  await app.day()[0].answer(DAY);
  await app.next()[0].answer(CARD);
  await app.go('settings');
  return app;
}
const rows = () => $('#tab-settings .settings:not(.skeleton)');
const online = async () => {
  dispatchEvent(new Event('online'));
  await drawn();
};

for (const file of ['/account/settings.js', '/account/settings-pages.js'])
  test(`back online, Settings is tried again, and only the file that failed (${file}) at a new address`, async () => {
    down.add(file);
    const app = await open();
    await app.asked.find((x) => x.path === '/api/campus').answer(CAMPUS);
    assert.equal($('#tab-settings').textContent, 'Settings need a connection.');
    await online();
    assert.equal($('#tab-settings').textContent, 'Settings need a connection.');
    down.clear();
    await online();
    assert.ok(rows());
    const other = file === '/account/settings.js' ? '/account/settings-pages.js' : '/account/settings.js';
    assert.deepEqual(
      asked.filter((x) => x.startsWith(file)),
      [file, `${file}?retry=1`, `${file}?retry=2`],
    );
    assert.deepEqual([...new Set(asked.filter((x) => x.startsWith(other)))], [other]);
  });

test('a Settings that failed for want of its answers is asked for at the same address', async () => {
  const app = await open();
  await app.asked.find((x) => x.path === '/api/campus').fails();
  assert.equal($('#tab-settings').textContent, 'Settings need a connection.');
  await online();
  await app.asked.findLast((x) => x.path === '/api/campus').answer(CAMPUS);
  assert.ok(rows());
  assert.deepEqual([...new Set(asked)].sort(), ['/account/settings-pages.js', '/account/settings.js']);
});
