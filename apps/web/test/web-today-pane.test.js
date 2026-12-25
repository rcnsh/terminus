import test from 'node:test';
import assert from 'node:assert/strict';
import { $, CARD, DAY, NINE, drawn, minutes, openApp } from './_app.mjs';
import { read } from './_web.mjs';

const EMPTY = { ...DAY, items: [] };
const YESTERDAY = { ...DAY, date: '2026-08-26' };
const pane = () => {
  if (!$('.app-main.split .now-side')) return 'one column';
  if (!$('.now-side').childElementCount) return 'nothing';
  return $('.now-side [aria-busy="true"]') ? 'skeleton' : `${document.querySelectorAll('.now-side li.today-item').length} rows`;
};
const ROWS = `${DAY.items.length} rows`;
const open = (options) => openApp({ wide: true, ...options });

for (const [kept, keptDay, first] of [
  ["today's, with rows", DAY, ROWS],
  ["today's, with none", EMPTY, 'one column'],
  ["an earlier day's, with rows", YESTERDAY, 'skeleton'],
  ["an earlier day's, with none", { ...YESTERDAY, items: [] }, 'one column'],
  ['none at all', null, 'skeleton'],
])
  test(`the day plan kept is ${kept}: the first frame at 1,024 wide has ${first}`, async () => {
    const frames = [];
    const app = await open({ keptDay, keptAt: NINE - minutes(1), onFirstFrame: () => frames.push(pane()) });
    assert.equal(frames[0], first);
    assert.equal(pane(), first);
    assert.equal(document.body.classList.contains('now-split'), first !== 'one column');
    await app.day()[0].answer(DAY);
    assert.equal(pane(), ROWS, 'the answer takes its place, before the card if it is first');
  });

test('the skeleton is three rows under a real heading, and says nothing of its own', async () => {
  await open({});
  assert.equal($('.now-side h2').textContent, 'Today');
  assert.equal(document.querySelectorAll('.now-side .today-item').length, 3);
  assert.equal($('.now-side .today-list').getAttribute('aria-hidden'), 'true');
});

test('a day with nothing in it becomes one column with the card, not before it', async () => {
  const app = await open({});
  await app.day()[0].answer(EMPTY);
  assert.equal(pane(), 'skeleton');
  await app.next()[0].answer(CARD);
  assert.equal(pane(), 'one column');
  assert.equal(document.body.classList.contains('now-split'), false);
});

test('and at once when the card is already here', async () => {
  const app = await open({});
  await app.next()[0].answer(CARD);
  assert.equal(pane(), 'skeleton');
  await app.day()[0].answer(EMPTY);
  assert.equal(pane(), 'one column');
});

const room = () => ['--side-h', '--side-gap'].map((name) => $('.app-main').style.getPropertyValue(name));

test('a day that fails takes the skeleton and its room away and leaves the panes, until one comes', async (t) => {
  t.mock.getter(HTMLElement.prototype, 'offsetHeight', function () {
    return this.childElementCount ? 90 : 0;
  });
  const placed = [];
  t.mock.property(
    globalThis,
    'ResizeObserver',
    class {
      constructor(f) {
        placed.push(f);
      }
      observe() {}
      disconnect() {}
    },
  );
  const app = await open({});
  assert.deepEqual(room(), ['90px', '12px']);
  await app.next()[0].answer(CARD);
  await app.day()[0].fails();
  for (const place of placed) place();
  assert.equal(pane(), 'nothing');
  assert.ok($('.app-main.split'));
  assert.equal($('.today'), null, 'not even hidden');
  assert.deepEqual(room(), ['0px', '0px']);
  dispatchEvent(new Event('online'));
  await drawn();
  await app.day().at(-1).answer(DAY);
  for (const place of placed) place();
  assert.equal(pane(), ROWS);
  assert.deepEqual(room(), ['90px', '12px']);
});

test('the line under Today and the page’s least height leave the same room for the list', () => {
  const used = [...read('app/app.css').matchAll(/8px \+ var\(--side-h, 0px\) \+ ([^+)]+\))/g)].map((m) => m[1]);
  assert.deepEqual(used, ['var(--side-gap, 0px)', 'var(--side-gap, 0px)']);
});

test('under 800 there is no skeleton, and the day still comes with the card', async () => {
  const app = await openApp({});
  assert.equal(pane(), 'one column');
  assert.equal($('.today'), null);
  await app.day()[0].answer(DAY);
  assert.equal($('.today'), null);
  await app.next()[0].answer(CARD);
  assert.equal(document.querySelectorAll('.today li').length, DAY.items.length);
});

test('a kept copy too slow to read holds the first frame 50 ms at most', async () => {
  const frames = [];
  await open({ keptDay: DAY, keptAfterMs: 90, onFirstFrame: () => frames.push(pane()) });
  assert.equal(frames[0], 'skeleton');
});
