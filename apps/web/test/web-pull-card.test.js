import test from 'node:test';
import assert from 'node:assert/strict';
import { $, CARD, DAY, drawFrame, drawn, fakePlace, openApp } from './_app.mjs';

const touch = (type, y) => {
  const e = new Event(type, { bubbles: true, cancelable: true });
  e.touches = y === undefined ? [] : [{ clientX: 100, clientY: y }];
  document.body.dispatchEvent(e);
};
async function pull() {
  drawFrame();
  touch('touchstart', 100);
  touch('touchmove', 120);
  touch('touchmove', 400);
  drawFrame();
  touch('touchend');
  await drawn();
}

const profile = { version: 1, places: [{ key: 'gym', label: 'Gym', to: 'UTOWN' }], trips: [], pinnedStops: [], seen: [], clock: '24' };
const places = [{ key: 'gym', label: 'Gym' }];

async function opened() {
  const app = await openApp({ place: fakePlace({ state: 'denied' }), profile });
  await app.day()[0].answer(DAY);
  await app.next()[0].answer({ ...CARD, places });
  return app;
}

test('pulling down on a card that has just come asks for nothing', async () => {
  const app = await opened();
  await pull();
  assert.equal(app.next().length, 1);
});

test('pulling down on a favourite whose request failed asks for it, however new the card before it was', async () => {
  const app = await opened();
  [...document.querySelectorAll('.app-chips button')].find((x) => x.textContent === 'Gym').click();
  await drawn();
  for (const one of [...app.next(), ...app.day()]) if (!one.done) await one.fails();
  assert.match($('#tab-now .offline').textContent, /Couldn't update/);
  const before = app.next().length;
  await pull();
  assert.equal(app.next().length, before + 1);
  assert.equal(app.next().at(-1).query.place, 'gym');
});
