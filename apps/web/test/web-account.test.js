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

const calls = { next: [], pressed: [] };
const deferred = () => {
  const d = {};
  d.promise = new Promise((resolve, reject) => {
    d.answer = (body, status = 200, headers = {}) => resolve(Response.json(body, { status, headers }));
    d.fails = () => reject(new TypeError('offline'));
  });
  return d;
};
globalThis.fetch = async (input) => {
  const path = String(input).replace(/^https:\/\/terminus\.run/, '');
  if (path === '/api/me') return Response.json({ error: 'Sign in' }, { status: 401 });
  if (path.startsWith('/api/me/next')) return calls.next[calls.next.push(deferred()) - 1].promise;
  if (/^\/api\/me\/(signal|step)\b/.test(path)) return calls.pressed[calls.pressed.push(deferred()) - 1].promise;
  throw new Error(`unexpected fetch ${path}`);
};

const GOLDEN = JSON.parse(fs.readFileSync(new URL('../../../fixtures/answers/class-bus.json', import.meta.url), 'utf8'));
const answer = (title) => ({ ...GOLDEN, card: { ...GOLDEN.card, title } });

page({ html: '<div id="root"></div><div id="who"></div>' });
Object.defineProperty(document, 'readyState', { value: 'complete', configurable: true });
const rejections = [];
process.on('unhandledRejection', (err) => rejections.push(err));
offline = true;
const app = await web('account/app.js');
await settle(20);
offline = false;
const { html, render } = await web('assets/ui.js');
const { saves, toastText } = await web('account/profile.js');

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

test('with nobody here, a warm-up of Settings that fails is left for Start to try again', () => {
  assert.ok(document.querySelector('.welcome'), 'the start page is up');
  assert.deepEqual(
    rejections.map((e) => String(e)),
    [],
    'nothing is left unhandled',
  );
});

test('the preview shows the newest answer asked for, not the last to arrive', async (t) => {
  const box = draw(t, html`<${app.Preview} />`);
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
  const box = draw(t, html`<${app.Preview} />`);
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

const big = (box) => box.querySelector('.big')?.textContent;
const pressIn = (box, text) => [...box.querySelectorAll('button')].find((x) => x.textContent.includes(text)).click();
const plain = (title) => ({ ...answer(title), card: { ...answer(title).card, journey: null, kind: 'bus' } });
const WITH_ALL = {
  ...plain('Before the press'),
  card: {
    ...plain('Before the press').card,
    actions: [
      { id: 'skipped', label: 'Not going', trip: 'a' },
      { id: 'reset', label: 'Undo', trip: 'b' },
    ],
    step: { trip: 'a', earlier: null, later: 'b', earlierLabel: 'Earlier', laterLabel: 'Later', moved: false },
  },
};

async function previewed(t, Part = app.Preview) {
  const now = Date.now;
  Date.now = () => Date.parse(GOLDEN.asOf);
  t.after(() => {
    Date.now = now;
    toastText.set(null);
  });
  const preview = draw(t, html`<${app.Preview} />`);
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
  for (const button of ['Not going', 'Undo'])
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

test('a reply to a press that something newer was asked after is shown, then asked for again', async (t) => {
  const box = await previewed(t);
  pressIn(box, 'Not going');
  await settle();
  saves.set((n) => n + 1);
  await settle();
  calls.next.at(-1).answer(plain('After the save'));
  await settle();
  const asked = calls.next.length;
  calls.pressed.at(-1).answer(plain('Before the save'));
  await settle();
  assert.equal(big(box), 'Before the save');
  assert.equal(calls.next.length, asked + 1);
  calls.next.at(-1).answer(plain('After both'));
  await settle();
  assert.equal(big(box), 'After both');
});

for (const button of ['Not going', 'Undo'])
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

const LIST = GOLDEN.card.compare;
const AT = LIST.rows.findIndex((r) => r.selected);
const TAPPED = LIST.rows[AT + 1];
const CHOSEN = {
  ...GOLDEN,
  card: { ...GOLDEN.card, compare: { ...LIST, chosen: TAPPED.to, rows: LIST.rows.map((r) => ({ ...r, selected: r === TAPPED })) } },
};
const KEPT = { 'x-terminus-cached': '1' };

async function comparing(t, Part = app.Preview) {
  const box = await previewed(t, Part);
  saves.set((n) => n + 1);
  await settle();
  calls.next.at(-1).answer(GOLDEN);
  await settle();
  box.querySelector('.compare button').click();
  await settle();
  const again = async (body, headers) => {
    saves.set((n) => n + 1);
    await settle();
    calls.next.at(-1).answer(body, 200, headers);
    await settle();
  };
  const rows = () => [...box.querySelectorAll('.bus-row')];
  return {
    box,
    again,
    tap: async () => {
      rows()
        .find((x) => x.textContent.includes(TAPPED.journey.bus.board))
        .click();
      await settle();
    },
    note: () => box.querySelector('.choice-note')?.textContent ?? null,
    saved: () => box.querySelector('.saved-times')?.textContent ?? null,
    isLocked: () => rows().every((x) => x.getAttribute('aria-disabled') === 'true'),
  };
}

test('the account page takes no kept card for a read-back, nor opens the choice for one', async (t) => {
  const page = await comparing(t);
  await page.tap();
  calls.pressed.at(-1).fails();
  await settle();
  calls.next.at(-1).answer(GOLDEN, 200, KEPT);
  await settle();
  assert.match(page.note(), /^Not confirmed yet/);
  assert.ok(page.isLocked());
  await page.again(GOLDEN, KEPT);
  assert.match(page.note(), /^Not confirmed yet/);
  assert.ok(page.isLocked());
  await page.again(CHOSEN);
  assert.equal(page.note(), null);
  assert.equal(page.isLocked(), false);
});

test('the account page judges a lost choice by a newer card, not by a read-back that lands after it', async (t) => {
  for (const [card, said] of [
    [CHOSEN, null],
    [GOLDEN, /^Couldn't change buses\./],
  ]) {
    const page = await comparing(t);
    await page.tap();
    calls.pressed.at(-1).fails();
    await settle();
    const back = calls.next.at(-1);
    await page.again(card);
    back.answer(GOLDEN);
    await settle();
    if (said) assert.match(page.note(), said);
    else assert.equal(page.note(), null);
    assert.equal(page.isLocked(), false);
  }
});

test('a failure shown in the open preview bar is not said again for the card laid out nowhere', async (t) => {
  const real = Element.prototype.getClientRects;
  Element.prototype.getClientRects = function () {
    return this.closest('.peek') ? [{}] : [];
  };
  t.after(() => (Element.prototype.getClientRects = real));
  const page = await comparing(t, app.Peek);
  await page.tap();
  calls.pressed.at(-1).fails();
  await settle();
  calls.next.at(-1).answer(GOLDEN);
  await settle();
  await new Promise((done) => setTimeout(done, 150));
  assert.match(page.note(), /^Couldn't change buses\./);
  assert.equal(document.querySelectorAll('.choice-note').length, 2);
  assert.equal(toastText.get(), null);
});

test('the reply to another button settles a choice that was not confirmed', async (t) => {
  const page = await comparing(t);
  await page.tap();
  calls.pressed.at(-1).fails();
  await settle();
  calls.next.at(-1).fails();
  await settle();
  assert.match(page.note(), /^Not confirmed yet/);
  pressIn(page.box, 'Not going');
  await settle();
  calls.pressed.at(-1).answer(CHOSEN);
  await settle();
  assert.equal(page.note(), null);
  assert.equal(page.isLocked(), false);
});

test('the account page marks a kept card as saved times', async (t) => {
  const page = await comparing(t);
  await page.again(GOLDEN, KEPT);
  assert.match(page.saved(), /^Saved times/);
  assert.ok(page.isLocked());
  await page.again(GOLDEN);
  assert.equal(page.saved(), null);
  assert.equal(page.isLocked(), false);
});

const ORDERS = JSON.parse(fs.readFileSync(new URL('../../../fixtures/card-orders.json', import.meta.url), 'utf8'));
const named = (name, isChosen) => {
  const a = isChosen ? CHOSEN : GOLDEN;
  const actions = [{ id: 'skipped', label: 'Not going', trip: 'a' }];
  return JSON.parse(JSON.stringify({ ...a, card: { ...a.card, actions } }).replaceAll('GEA1000', `[${name}]`));
};
const said = (page) => {
  const buses = page.box.querySelector('.buses')?.textContent ?? '';
  const note = page.note() ?? '';
  if (buses.includes('Saving…')) return 'saving';
  if (buses.includes('Checking…')) return 'checking';
  if (note.startsWith("Couldn't change")) return 'failed';
  if (note.startsWith('Not confirmed')) return 'unsure';
  if (note) return 'refused';
  const [bus] = [...page.box.querySelectorAll('.bus-row')].filter((r) => r.getAttribute('aria-pressed') === 'true');
  return page.isLocked() && bus.textContent.includes(TAPPED.journey.bus.board) ? null : 'saved';
};
const isBlank = (line) => /^(refresh|newer) fails/.test(line);

for (const order of ORDERS.filter((o) => !o.some(isBlank)))
  test(`account cards in order: ${order.map((x) => x.split(':')[0]).join(', ')}`, async (t) => {
    const page = await comparing(t);
    await page.again(named('first', false));
    const out = {};
    const asks = {
      save: () => page.tap(),
      button: async () => {
        pressIn(page.box, 'Not going');
        await settle();
      },
      read: async () => {
        saves.set((n) => n + 1);
        await settle();
      },
    };
    for (const line of order) {
      const [event, then] = line.split(': ');
      const [name, how] = event.split(' ');
      if (how === 'asked') {
        await (asks[name] ?? asks.read)();
        out[name] = (asks[name] ? calls.pressed : calls.next).at(-1);
        continue;
      }
      const one = name === 'again' ? calls.next.at(-1) : out[name];
      if (how === 'chosen' || how === 'old') one.answer(named(name, how === 'chosen'));
      else if (how === 'refused') one.answer({ error: 'That bus has gone' }, 409);
      else one.fails();
      await settle();
      if (how === 'lost') out.check = calls.next.at(-1);
      const [shown, state, lock] = then.split(', ');
      assert.deepEqual(
        [/\[(\w+)\]/.exec(page.box.textContent)?.[1], said(page) ?? state, page.isLocked() ? 'shut' : 'open'],
        [shown, state, lock],
        line,
      );
    }
  });
