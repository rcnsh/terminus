import test from 'node:test';
import assert from 'node:assert/strict';
import { NINE, drawn, setNow, visit } from './_app.mjs';

test('back on the Stops tab, a board from before is not called live or just updated while its new times load', async () => {
  setNow(NINE);
  const { load } = visit('https://terminus.run/app/#buses/stop/COM3', '<div id="root"></div>');
  globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  globalThis.fetch = () => new Promise(() => {});
  const B = await load('app/buses.js');
  const P = await load('account/profile.js');
  const { html, render } = await load('assets/ui.js');
  P.campus.set({ stops: [{ code: 'COM3', name: 'COM3', services: ['D1'] }], routes: {} });
  const root = document.getElementById('root');
  const show = async (visible) => {
    render(html`<${B.BusesTab} visible=${visible} />`, root);
    await drawn();
  };
  await show(true);
  const row = { svc: 'D1', etaS: 600, eta: '10 min', quality: 'live', running: true, towards: [], later: [] };
  const board = { stop: { code: 'COM3', name: 'COM3' }, board: [row], available: true, asOf: NINE, got: NINE };
  B.boards.set(new Map([['COM3', board]]));
  await drawn();
  assert.ok(root.querySelector('.bt-live'));
  await show(false);
  setNow(NINE + 5 * 60_000);
  await show(true);
  assert.equal(root.querySelector('.bt-live'), null);
  assert.match(root.querySelector('.bt-updated').textContent, /5 min ago/);
  render(null, root);
  setNow(NINE);
});
