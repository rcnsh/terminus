import test from 'node:test';
import assert from 'node:assert/strict';
import { CARD, moves, openApp } from './_app.mjs';
import { pass } from './_clock.mjs';
import { page } from './_dom.mjs';
import { web } from './_web.mjs';

const KEY = 'terminus.arriving';
const skyComesDown = () => moves.filter((m) => m.el.id === 'tab-now' && m.pseudoElement === '::before');
const barComesUp = () => moves.filter((m) => m.el.classList.contains('tabbar'));

test('the first look at Now after setup or a sign-in moves: the sky comes down and the tab bar up, once', async () => {
  await openApp({ keptNext: CARD, tab: { [KEY]: String(Date.now()) } });
  const [sky] = skyComesDown();
  assert.deepEqual([skyComesDown().length, sky.duration, sky.delay], [1, 560, 0]);
  assert.deepEqual(sky.frames.transform, ['translateY(-100%)', 'none']);
  const [bar] = barComesUp();
  assert.deepEqual([barComesUp().length, bar.duration, bar.delay], [1, 420, 320]);
  assert.deepEqual(bar.frames.transform, ['translateY(100%)', 'none']);
  assert.equal(sessionStorage.getItem(KEY), null, 'the word is used up, so a reload moves nothing');
});

test('on a wide window the bar is a rail, and comes in from its own side', async () => {
  await openApp({ keptNext: CARD, wide: true, tab: { [KEY]: String(Date.now()) } });
  assert.deepEqual(barComesUp()[0].frames.transform, ['translateX(-100%)', 'none']);
});

for (const [name, opened] of [
  ['opening the app', {}],
  ['word of an arrival more than ten seconds old', { tab: { [KEY]: String(Date.now() - 10_001) } }],
  ['arriving on another tab', { hash: '#nearby', tab: { [KEY]: String(Date.now()) } }],
])
  test(`${name} moves nothing`, async () => {
    await openApp({ keptNext: CARD, ...opened });
    assert.deepEqual([skyComesDown().length, barComesUp().length], [0, 0]);
    assert.equal(sessionStorage.getItem(KEY), null);
  });

const headSettles = () => moves.filter((m) => m.el.classList.contains('horizon') && m.frames.marginTop);

for (const [name, waits, tab, settles] of [
  ['bars on screen', 200, {}, 1],
  ['a card that beats the bars', 50, {}, 0],
  ['a card that beats the bars while Now moves in', 50, { [KEY]: String(Date.now()) }, 1],
])
  test(`the sky eases from the skeleton's height to the first card's: ${name}`, async () => {
    const app = await openApp({ tab });
    await pass(waits);
    const next = app.asked.find((x) => x.path === '/api/me/next');
    await next.answer(CARD);
    assert.equal(headSettles().length, settles);
    if (settles) assert.equal(headSettles()[0].duration, 280);
    await pass(200);
    assert.equal(headSettles().length, settles, 'once');
  });

test('a move is asked of the browser as it is written, and not at all with reduced motion asked for', async () => {
  page({ url: 'https://terminus.run/app/', html: '<p id="a"></p><p id="b"></p>' });
  const { OUT, arriving, move, moveEach } = await web('assets/motion.js');
  const asked = [];
  const played = { startTime: null };
  Element.prototype.animate = function (frames, timing) {
    asked.push({ id: this.id, frames, ...timing });
    return played;
  };
  let reduced = false;
  globalThis.matchMedia = window.matchMedia = () => ({ matches: reduced });
  const [a, b] = document.querySelectorAll('p');
  assert.equal(move(a, arriving(56), { lasts: 420, starts: 270, at: 1_000 }), played);
  assert.deepEqual(asked, [
    {
      id: 'a',
      frames: { opacity: [0, 1], transform: ['translate(56px, 0px) scale(1)', 'none'] },
      duration: 420,
      delay: 270,
      easing: OUT,
      fill: 'backwards',
      pseudoElement: undefined,
    },
  ]);
  assert.equal(played.startTime, 1_000, 'started on the clock given, so a piece drawn late joins the others');
  moveEach([a, b], arriving(), { lasts: 400, starts: 50, gap: 45 });
  assert.deepEqual(
    asked.slice(1).map((m) => [m.id, m.delay]),
    [
      ['a', 50],
      ['b', 95],
    ],
  );
  reduced = true;
  assert.equal(move(a, arriving(56), { lasts: 420 }), null);
  assert.equal(move(null, arriving(56), { lasts: 420 }), null);
  assert.equal(asked.length, 3);
});

test('a picture of what leaves keeps what was typed, and nothing a label or a script could find', async () => {
  page({ url: 'https://terminus.run/account/', html: '<form id="f"><input id="email" value="a"><input type="checkbox" id="c"></form>' });
  const { ghostOf } = await web('assets/motion.js');
  const form = document.getElementById('f');
  form.querySelector('#email').value = 'me@u.nus.edu';
  form.querySelector('#c').checked = true;
  const picture = ghostOf(form);
  assert.deepEqual([...picture.querySelectorAll('input')].map((el) => [el.value, el.checked]).flat(), ['me@u.nus.edu', false, 'on', true]);
  assert.deepEqual(
    [picture.id, picture.querySelectorAll('[id]').length, picture.inert, picture.getAttribute('aria-hidden')],
    ['', 0, true, 'true'],
  );
  assert.equal(form.querySelector('#email').id, 'email', 'the form itself is as it was');
});
