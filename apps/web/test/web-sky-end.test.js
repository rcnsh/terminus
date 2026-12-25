import test from 'node:test';
import assert from 'node:assert/strict';
import { $, CARD, DAY, drawn, openApp, visit } from './_app.mjs';

visit('https://terminus.run/app/');

const BANNER = 42;
const SEARCH = 47;
const GAP = 16;
const HEADER = 60;
const HORIZON = 64;
const height = (el) => {
  if (el === document.body) return 860;
  if (el.matches('.banner-slot')) return el.childElementCount ? BANNER : 0;
  if (el.matches('.where-box')) return SEARCH;
  return el.matches('.horizon') ? HORIZON : 40;
};
const pushed = () => ($('.offline') ? BANNER + GAP : 0) + ($('.where-box') ? SEARCH + GAP : 0);
const top = (el) => {
  if (el.matches('main')) return HEADER;
  return el.matches('.app-card .horizon') ? 297 + pushed() : 0;
};

const layOut = (t) => {
  const observers = new Set();
  t.mock.getter(HTMLElement.prototype, 'offsetHeight', function () {
    return this.isConnected ? height(this) : 0;
  });
  t.mock.getter(HTMLElement.prototype, 'offsetTop', function () {
    return top(this);
  });
  t.mock.property(
    globalThis,
    'ResizeObserver',
    class {
      constructor(f) {
        Object.assign(this, { f, sizes: new Map() });
        observers.add(this);
      }
      observe(el) {
        this.sizes.set(el, null);
      }
      disconnect() {
        observers.delete(this);
      }
    },
  );
  return async () => {
    await drawn();
    for (const o of observers) {
      const resized = [...o.sizes].filter(([el, was]) => was !== el.offsetHeight);
      for (const [el] of resized) o.sizes.set(el, el.offsetHeight);
      if (resized.length) o.f(resized.map(([target]) => ({ target, contentRect: { width: 0, height: target.offsetHeight } })));
    }
  };
};
const skyEnd = () => document.body.style.getPropertyValue('--sky-end');

for (const wide of [true, false])
  test(`the sky ends at the horizon while "Couldn’t update" is up and once it goes, ${wide ? 'at 1,024' : 'on a phone'}, in a page no taller than the window`, async (t) => {
    const frame = layOut(t);
    const app = await openApp({ wide });
    await app.next()[0].answer(CARD);
    await app.day()[0].answer(DAY);
    await frame();
    assert.equal(skyEnd(), '361px');

    for (let i = 0; i < 2; i++) {
      dispatchEvent(new Event('online'));
      await drawn();
      await app.day().at(-1).fails();
      await app.next().at(-1).fails();
      await frame();
      assert.ok($('.offline'), 'the line is up');
      assert.equal(skyEnd(), '419px');

      dispatchEvent(new Event('online'));
      await drawn();
      await app.next().at(-1).answer(CARD);
      await frame();
      assert.equal($('.offline'), null);
      assert.equal(skyEnd(), '361px');
    }
  });

test('and while the search box is open above the card', async (t) => {
  const frame = layOut(t);
  const app = await openApp({ wide: true });
  await app.next()[0].answer(CARD);
  await app.day()[0].answer(DAY);
  await frame();
  $('.chip-search').click();
  await frame();
  assert.ok($('.where-box'));
  assert.equal(skyEnd(), '424px');
  $('.chip-search').click();
  await frame();
  assert.equal($('.where-box'), null);
  assert.equal(skyEnd(), '361px');
});
