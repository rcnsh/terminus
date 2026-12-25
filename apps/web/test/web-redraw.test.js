import test from 'node:test';
import assert from 'node:assert/strict';
import { NINE, drawn, minutes, setNow, visit } from './_app.mjs';
import { pass } from './_clock.mjs';
import { web } from './_web.mjs';

const { html, render } = await web('assets/ui.js');
const { useRedrawAt } = await web('account/preview.js');
const DAY = 86_400_000;

let draws = 0;
let asked = [];
const held = globalThis.setTimeout;
const Waits = ({ at }) => {
  draws++;
  useRedrawAt(at);
  return null;
};
const root = () => document.getElementById('root');

async function show(at) {
  visit('https://terminus.run/app/', '<div id="root"></div>');
  draws = 0;
  asked = [];
  render(html`<${Waits} at=${at} />`, root());
  await drawn();
  globalThis.setTimeout = (f, ms, ...args) => {
    asked.push(ms);
    return held(f, ms, ...args);
  };
}
test.afterEach(async () => {
  globalThis.setTimeout = held;
  render(null, root());
  await drawn();
  setNow(NINE);
});

test('with the clock 30 days back, no timer is set again and again, and the redraw still comes on time', async () => {
  setNow(NINE - 30 * DAY);
  await show(NINE);
  await pass(5_000);
  assert.deepEqual([asked.length, draws], [0, 1]);
  await pass(30 * DAY - 6_000);
  assert.ok(asked.length <= 1, `${asked.length} timers in 30 days`);
  assert.equal(draws, 1);
  await pass(1_100);
  assert.equal(draws, 2);
});

test('a clock that jumps past the moment and back between two looks never brings a wait of no time', async () => {
  setNow(NINE);
  await show(NINE + 10_000);
  const steady = Date.now;
  let looks = 0;
  Date.now = () => NINE + (looks++ % 2 ? minutes(5) : 0);
  await pass(20_000);
  Date.now = steady;
  assert.ok(asked.length > 0);
  assert.ok(Math.min(...asked) >= 50, `the shortest wait was ${Math.min(...asked)} ms`);
});

test('a moment that can’t be read is never waited for', async () => {
  setNow(NINE);
  await show(NaN);
  await pass(5_000);
  assert.deepEqual([asked.length, draws], [0, 1]);
});
