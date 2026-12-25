import test from 'node:test';
import assert from 'node:assert/strict';
import { page as phonePage } from '../../android/store/frame.mjs';
import { SETS, page as largePage } from '../../android/store/frame-large.mjs';

function painted(html) {
  const stars = [];
  const buses = [];
  let movedTo = 0;
  const calls = {
    translate: (x) => (movedTo = x),
    scale: (k) => k < 1 && buses.push([movedTo, movedTo + 300 * k]),
    arc: (x, y, r) => r < 3 && stars.push([x, y]),
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
  };
  const canvas = new Proxy({}, { get: (_, name) => calls[name] ?? (() => {}), set: () => true });
  new Function('document', /<script>([\s\S]*)<\/script>/.exec(html)[1])({ getElementById: () => ({ getContext: () => canvas }) });
  return { stars, buses };
}

function laidOut(html) {
  const px = (pattern) => pattern.exec(html).slice(1).map(Number);
  const [left] = px(/class="(?:phone|device)" style="left:(\d+)px"/);
  const [top, width, bezel] = px(/\.(?:phone|device) \{ position: absolute; top: (\d+)px; width: (\d+)px; padding: (\d+)px/);
  const [wordsTop, margin] = px(/\.words \{ position: absolute; top: (\d+)px; left: (\d+)px/);
  const [headline] = px(/h1 \{ [^}]*font-size: (\d+)px; line-height: 1\.08/);
  const [slide] = px(/html, body \{ margin: 0; width: (\d+)px/);
  const lines = /<h1>[^]*<br>[^]*<\/h1>/.test(html) ? 2 : 1;
  return {
    slide,
    device: { left, right: left + width + 2 * bezel, top },
    words: { top: wordsTop, bottom: wordsTop + lines * headline * 1.08, margin },
  };
}

function check(html, joins) {
  const { stars, buses } = painted(html);
  const { slide, device, words } = laidOut(html);
  assert.ok(stars.length > 0, 'the night slides have stars');
  const within = (x) => x % slide;
  assert.deepEqual(
    stars.filter(([x, y]) => y > device.top && within(x) > device.left && within(x) < device.right),
    [],
    'no star over the device',
  );
  assert.deepEqual(
    stars.filter(([x, y]) => y > words.top && y < words.bottom && within(x) > words.margin && within(x) < slide - words.margin),
    [],
    'no star behind the headline',
  );
  assert.deepEqual(
    buses.map(([back, front]) => [Math.floor(back / slide) + 1, Math.floor(front / slide)]),
    joins.map((join) => [join, join]),
    'each shuttle is half on one slide and half on the next',
  );
}

test('the phone slides: the stars keep clear of the headline and the phone, and a shuttle crosses the second join and the fourth', () => {
  check(phonePage(0, 'en'), [2, 4]);
  check(phonePage(4, 'zh'), [2, 4]);
});

for (const [name, set] of Object.entries(SETS)) {
  test(`the ${name} slides: the stars keep clear of the headline and the device, and a shuttle crosses the first join and the third`, () => {
    check(largePage(set, name, 0, 'en'), [1, 3]);
    check(largePage(set, name, 3, 'zh'), [1, 3]);
  });
}
