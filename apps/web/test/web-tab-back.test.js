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
    let stop;
    const finished = new Promise((done, cancelled) => {
      stop = cancelled;
      setTimeout(done, duration);
    });
    finished.catch(() => {});
    return {
      finished,
      cancel() {
        fade.isCancelled = true;
        stop(new DOMException('The fade was cancelled', 'AbortError'));
      },
    };
  };
  return fades;
};
const onTab = () => ['map', 'settings', 'buses', 'nearby'].find((n) => document.body.classList.contains(`on-${n}`)) ?? 'now';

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
  assert.equal(onTab(), 'now');
  assert.match(document.title, /^Now · /);
  assert.equal(fades.length, 1, 'nothing fades in');
});

test('away, on to a third tab and back inside one fade: every fade stops at once and the screen stays where it began', async () => {
  await openApp({ hash: '#now' });
  await drawn();
  const fades = watchFades();
  to('nearby');
  await pass(30);
  to('buses');
  await pass(30);
  to('now');
  await drawn();
  assert.deepEqual(
    fades.map((x) => [x.of, x.isCancelled]),
    [
      ['tab-now', true],
      ['tab-now', true],
    ],
  );
  await pass(300);
  assert.equal(location.hash, '#now');
  assert.deepEqual(shown(), ['tab-now']);
  assert.equal(onTab(), 'now');
  assert.equal(fades.length, 2, 'nothing fades in');
});
