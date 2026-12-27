import test from 'node:test';
import assert from 'node:assert/strict';
import { page, settle } from './_dom.mjs';
import { useLang, web } from './_web.mjs';

useLang('en');
page({ url: 'https://terminus.run/app/', html: '<div id="root"></div>' });

let frames = [];
globalThis.requestAnimationFrame = (fn) => frames.push(fn);
const draw = (now) => {
  const due = frames;
  frames = [];
  for (const fn of due) fn(now);
};

const { PullToRefresh } = await web('app/pull.js');
const { html, render } = await web('assets/ui.js');

const touch = (type, y) => {
  const e = new Event(type, { bubbles: true, cancelable: true });
  e.touches = y == null ? [] : [{ clientX: 100, clientY: y }];
  document.body.dispatchEvent(e);
};

test('the header and sky slide home a little on every frame, not a whole pixel at a time', async () => {
  render(html`<${PullToRefresh} enabled=${() => true} refresh=${async () => 'fresh'} />`, document.getElementById('root'));
  await settle();
  draw(performance.now());
  await settle();
  touch('touchstart', 100);
  touch('touchmove', 120);
  touch('touchmove', 180);
  let now = performance.now();
  draw(now);
  const at = (name) => document.body.style.getPropertyValue(name);
  assert.ok(parseFloat(at('--lead')) > 0, 'the pull is under way');
  touch('touchend');
  for (let i = 0; i < 8; i++) {
    const before = [at('--lead'), at('--stretch')];
    draw((now += 1000 / 60));
    assert.notEqual(at('--lead'), before[0], `the header moves on frame ${i}`);
    assert.notEqual(at('--stretch'), before[1], `the sky moves on frame ${i}`);
  }
});
