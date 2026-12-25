import test from 'node:test';
import assert from 'node:assert/strict';
import { NINE, drawn, openApp, setNow } from './_app.mjs';
import { pass } from './_clock.mjs';

test.beforeEach(() => setNow(NINE));

const FADE_OUT_MS = 90;
const to = (tab) => void (location.hash = `#${tab}`);
const shown = () => [...document.querySelectorAll('main')].filter((x) => !x.hidden).map((x) => x.id);
const watchFades = () => {
  const fades = [];
  Element.prototype.animate = function (_, { duration }) {
    const fade = { of: this.id, duration, isCancelled: false };
    fades.push(fade);
    return { finished: new Promise((done) => setTimeout(done, duration)), cancel: () => void (fade.isCancelled = true) };
  };
  return fades;
};

test('back to the tab being left, before it has faded: the screen stays on it, as the address says', async () => {
  await openApp({ hash: '#now' });
  await drawn();
  const fades = watchFades();
  to('nearby');
  await pass(40);
  to('now');
  await drawn();
  assert.deepEqual(
    fades.map((x) => [x.of, x.duration, x.isCancelled]),
    [['tab-now', FADE_OUT_MS, true]],
    'the fade stops at once',
  );
  await pass(300);
  assert.equal(location.hash, '#now');
  assert.deepEqual(shown(), ['tab-now']);
  assert.equal(document.body.classList.contains('on-nearby'), false);
  assert.match(document.title, /^Now · /);
  assert.equal(fades.length, 1, 'nothing fades in');
});

test('away, back and away again inside one fade ends on the last tab asked for', async () => {
  await openApp({ hash: '#now' });
  await drawn();
  watchFades();
  to('nearby');
  await pass(30);
  to('now');
  await pass(30);
  to('nearby');
  await pass(300);
  assert.equal(location.hash, '#nearby');
  assert.deepEqual(shown(), ['tab-nearby']);
  assert.equal(document.body.classList.contains('on-nearby'), true);
});
