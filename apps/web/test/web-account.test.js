import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import fs from 'node:fs';

import { page, settle } from './_dom.mjs';
import { web } from './_web.mjs';

let offline = false;
registerHooks({
  resolve(spec, ctx, next) {
    if (offline && /(^\.\/|\/account\/)settings\.js$/.test(spec)) throw new TypeError('Failed to fetch dynamically imported module');
    return next(spec, ctx);
  },
});

const calls = { next: [], choices: [], pressed: [] };
const deferred = () => {
  const d = {};
  d.promise = new Promise((resolve) => (d.answer = (body, status = 200) => resolve(Response.json(body, { status }))));
  return d;
};
globalThis.fetch = async (input) => {
  const path = String(input).replace(/^https:\/\/terminus\.run/, '');
  if (path === '/api/me') return Response.json({ error: 'Sign in' }, { status: 401 });
  if (path === '/api/auth/config') return Response.json({});
  if (path.startsWith('/api/me/next')) return calls.next[calls.next.push(deferred()) - 1].promise;
  if (path === '/api/me/choices') return calls.choices[calls.choices.push(deferred()) - 1].promise;
  if (/^\/api\/me\/(signal|step|choice)\b/.test(path)) return calls.pressed[calls.pressed.push(deferred()) - 1].promise;
  throw new Error(`unexpected fetch ${path}`);
};

const GOLDEN = JSON.parse(fs.readFileSync(new URL('../../../fixtures/answers/class-bus.json', import.meta.url), 'utf8'));
const answer = (title) => ({ ...GOLDEN, card: { ...GOLDEN.card, title } });
const choices = (label) => ({ choices: [{ trip: 1, pref: 'earlier', label }], history: 0 });

page({ html: '<div id="root"></div><div id="who"></div>' });
Object.defineProperty(document, 'readyState', { value: 'complete', configurable: true });
const rejections = [];
process.on('unhandledRejection', (err) => rejections.push(err));
offline = true;
const app = await web('account/app.js');
await settle(20);
offline = false;
const { html, render } = await web('assets/ui.js');
const { lists, saves, toastText } = await web('account/profile.js');
const { Choices } = await web('account/settings-pages.js');

function draw(t, vnode) {
  const box = document.createElement('div');
  document.body.append(box);
  render(vnode, box);
  t.after(() => {
    render(null, box);
    box.remove();
  });
  return box;
}

test('signed out, a warm-up of Settings that fails is left for the sign-in to try again', () => {
  assert.ok(document.querySelector('.signin'), 'the sign-in card is up');
  assert.deepEqual(
    rejections.map((e) => String(e)),
    [],
    'nothing is left unhandled',
  );
});

test('the preview shows the newest answer asked for, not the last to arrive', async (t) => {
  const box = draw(t, html`<${app.Preview} me=${{ anonymous: false, email: 'a@u.nus.edu' }} />`);
  await settle();
  assert.equal(calls.next.length, 1, 'asked once on opening');
  saves.set((n) => n + 1);
  await settle();
  assert.equal(calls.next.length, 2, 'asked again after a save');
  calls.next[1].answer(answer('After the save'));
  await settle();
  assert.equal(box.querySelector('.big')?.textContent, 'After the save');
  calls.next[0].answer(answer('Before the save'));
  await settle();
  assert.equal(box.querySelector('.big')?.textContent, 'After the save', 'the older answer does not take its place');
});

test('a failure arriving late does not take a newer answer off the preview', async (t) => {
  const was = calls.next.length;
  const box = draw(t, html`<${app.Preview} me=${{ anonymous: false, email: 'a@u.nus.edu' }} />`);
  await settle();
  saves.set((n) => n + 1);
  await settle();
  assert.equal(calls.next.length, was + 2);
  calls.next[was + 1].answer(answer('Latest'));
  await settle();
  calls.next[was].answer({ error: 'down' }, 503);
  await settle();
  assert.equal(box.querySelector('.big')?.textContent, 'Latest');
  assert.equal(box.textContent.includes('Preview unavailable'), false);
});

test('Your classes shows the newest list asked for, not the last to arrive', async (t) => {
  const box = draw(t, html`<${Choices} />`);
  await settle();
  assert.equal(calls.choices.length, 1, 'asked once on opening');
  lists.set((n) => n + 1);
  await settle();
  assert.equal(calls.choices.length, 2, 'asked again after the change');
  calls.choices[1].answer(choices('After the undo'));
  await settle();
  assert.equal(box.querySelector('#trip-choices li span span')?.textContent, 'After the undo');
  calls.choices[0].answer(choices('Before the undo'));
  await settle();
  assert.equal(box.querySelector('#trip-choices li span span')?.textContent, 'After the undo', 'the older list does not take its place');
});

const ME = { anonymous: false, email: 'a@u.nus.edu' };
const big = (box) => box.querySelector('.big')?.textContent;
const pressIn = (box, text) => [...box.querySelectorAll('button')].find((x) => x.textContent.includes(text)).click();
const plain = (title) => ({ ...answer(title), card: { ...answer(title).card, journey: null, kind: 'bus' } });
const WITH_ALL = {
  ...plain('Before the press'),
  card: {
    ...plain('Before the press').card,
    actions: [{ id: 'skipped', label: 'Not going', trip: 'a' }],
    step: { trip: 'a', earlier: null, later: 'b', earlierLabel: 'Earlier', laterLabel: 'Later', moved: false },
    suggestion: { id: 'one', text: 'Always?', accept: 'Yes please', dismiss: 'No thanks' },
  },
};

async function previewed(t, Part = app.Preview) {
  const now = Date.now;
  Date.now = () => Date.parse(GOLDEN.asOf);
  t.after(() => {
    Date.now = now;
    toastText.set(null);
  });
  const preview = draw(t, html`<${app.Preview} me=${ME} />`);
  await settle();
  calls.next.at(-1).answer(WITH_ALL);
  await settle();
  if (Part === app.Preview) return preview;
  const box = draw(t, html`<${Part} />`);
  box.querySelector('.peek-bar').click();
  await settle();
  return box;
}

for (const name of ['Preview', 'Peek'])
  for (const button of ['Not going', 'Later'])
    test(`${name}: an answer asked for before ${button} was pressed does not take the place of the reply`, async (t) => {
      const box = await previewed(t, app[name]);
      saves.set((n) => n + 1);
      await settle();
      const before = calls.next.at(-1);
      pressIn(box, button);
      await settle();
      calls.pressed.at(-1).answer(plain('After the press'));
      await settle();
      assert.equal(big(box), 'After the press');
      before.answer(plain('Before the press'));
      await settle();
      assert.equal(big(box), 'After the press');
    });

test('a reply to a press that something newer was asked after is asked for again, not shown', async (t) => {
  const box = await previewed(t);
  pressIn(box, 'Later');
  await settle();
  saves.set((n) => n + 1);
  await settle();
  calls.next.at(-1).answer(plain('After the save'));
  await settle();
  const asked = calls.next.length;
  calls.pressed.at(-1).answer(plain('Before the save'));
  await settle();
  assert.equal(big(box), 'After the save');
  assert.equal(calls.next.length, asked + 1);
  calls.next.at(-1).answer(plain('After both'));
  await settle();
  assert.equal(big(box), 'After both');
});

for (const button of ['Not going', 'Later', 'Yes please'])
  test(`${button} that fails says so and leaves the card as it was`, async (t) => {
    const box = await previewed(t);
    pressIn(box, button);
    await settle();
    calls.pressed.at(-1).answer({ error: 'It did not work' }, 500);
    await settle();
    assert.deepEqual(toastText.get(), { text: 'It did not work.', error: true });
    assert.equal(big(box), 'Before the press');
    assert.ok([...box.querySelectorAll('button')].every((x) => !x.textContent.includes(button) || !x.disabled));
  });
