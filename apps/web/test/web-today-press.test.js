import test from 'node:test';
import assert from 'node:assert/strict';
import { $, CARD, DAY, NINE, cardText, fakePlace, fixAt, minutes, openApp, setNow } from './_app.mjs';
import { pass } from './_clock.mjs';
import { settle } from './_dom.mjs';
import { useLang, web } from './_web.mjs';
import { KEYS, note, press, refreshed, remove, rows, undo } from './_world.mjs';
import free from '../../../fixtures/answers/skipped-undo.json' with { type: 'json' };
import away from '../../../fixtures/answers/away.json' with { type: 'json' };

const [GEA, GAP, CS, HOME] = KEYS;
const LAYOUTS = [
  [false, 'one column'],
  [true, 'two panes'],
];
const without = (...keys) => ({ ...DAY, items: DAY.items.filter((x) => !keys.includes(x.key)) });
const reply = (label) => ({ ...free, label });
const waiting = (list) => list.filter((x) => !x.done);
const answerAll = async (list, body) => {
  for (const x of waiting(list)) await x.answer(body);
};
const failAll = async (list) => {
  for (const x of waiting(list)) await x.fails();
};
const listsFail = async (app) => {
  await failAll(app.day());
  await failAll(app.next());
};
const opened = async (options) => {
  const app = await openApp(options);
  await app.day()[0].answer(DAY);
  await app.next()[0].answer(CARD);
  return app;
};
test.afterEach(() => setNow(NINE));

for (const [wide, layout] of LAYOUTS)
  test(`1. lists asked for before a removal was taken never bring the class back, in ${layout}`, async () => {
    const app = await opened({ wide });
    await refreshed();
    await remove(CS);
    assert.deepEqual(rows(), [GEA, GAP, HOME]);
    await app.next().at(-1).answer(CARD);
    await app.day().at(-1).answer(DAY);
    assert.deepEqual(rows(), [GEA, GAP, HOME], 'asked for before the press');
    for (const n of [1, 2, 3]) {
      await refreshed();
      await app.next().at(-1).answer(CARD);
      await app.day().at(-1).answer(DAY);
      assert.deepEqual(rows(), [GEA, GAP, HOME], `list ${n} asked for while it is sent`);
    }
    await refreshed();
    const late = app.day().at(-1);
    await app.signals()[0].answer(reply('Taken'));
    await late.answer(DAY);
    await listsFail(app);
    assert.deepEqual(rows(), [GEA, GAP, HOME], 'and the list after it failed');
    await refreshed();
    await app.next().at(-1).answer(CARD);
    await app.day().at(-1).answer(DAY);
    assert.deepEqual(rows(), KEYS, 'a list asked for after the reply is believed');
  });

const ORDERS = [
  [0, 1, 2],
  [0, 2, 1],
  [1, 0, 2],
  [1, 2, 0],
  [2, 0, 1],
  [2, 1, 0],
];
for (const order of ORDERS)
  for (const first of ['taken', 'fails'])
    test(`2. remove, undo, remove again, answered in the order ${order.map((i) => i + 1).join(', ')}, the first ${first}`, async () => {
      const app = await opened();
      await refreshed();
      await remove(CS);
      await undo();
      assert.deepEqual(rows(), KEYS);
      await remove(CS);
      assert.deepEqual(
        app.signals().map((x) => [x.body.kind, x.body.trip]),
        [
          ['skipped', CS],
          ['reset', CS],
          ['skipped', CS],
        ],
      );
      const sent = app.signals();
      for (const i of order) {
        if (i === 0 && first === 'fails') await sent[0].fails();
        else await sent[i].answer(reply(`Reply ${i + 1}`));
        assert.deepEqual(rows(), [GEA, GAP, HOME], `after reply ${i + 1}`);
        assert.equal(note(), 'CS2030 removed from today');
        for (const x of waiting(app.day()).slice(0, -1)) await x.answer(DAY);
      }
      assert.match(cardText(), /Reply 3/, 'the card is the last press’s');
      await listsFail(app);
      assert.deepEqual(rows(), [GEA, GAP, HOME]);
      assert.equal(note(), 'CS2030 removed from today');
    });

for (const order of ORDERS)
  test(`2. the same when the last removal fails: in the order ${order.map((i) => i + 1).join(', ')}, the class ends back in its place`, async () => {
    const app = await opened();
    await remove(CS);
    await undo();
    await remove(CS);
    const sent = app.signals();
    for (const i of order) await (i === 2 ? sent[2].fails() : sent[i].answer(reply(`Reply ${i + 1}`)));
    await listsFail(app);
    assert.deepEqual(rows(), KEYS);
    assert.equal(note(), "Couldn't remove that. Check your connection.");
  });

for (const order of [
  [0, 1, 2],
  [2, 1, 0],
  [1, 0, 2],
])
  test(`3. removals that fail, in the order ${order.join(', ')}, each come back to their own place and bring no other`, async () => {
    const app = await opened();
    const gone = [GEA, CS, GAP];
    for (const key of gone) await remove(key);
    assert.deepEqual(rows(), [HOME]);
    const back = new Set([HOME]);
    for (const i of order) {
      await app.signals()[i].fails();
      back.add(gone[i]);
      assert.deepEqual(
        rows(),
        KEYS.filter((k) => back.has(k)),
      );
      await answerAll(app.next(), CARD);
      await answerAll(app.day(), DAY);
      assert.deepEqual(
        rows(),
        KEYS.filter((k) => back.has(k)),
        'and after a new list',
      );
    }
  });

test('3. an undo puts the class back in its own place though the list on screen no longer has it', async () => {
  const app = await opened();
  await remove(GAP);
  await app.signals()[0].answer(CARD);
  await app.next().at(-1).answer(CARD);
  await app.day().at(-1).answer(without(GAP));
  assert.deepEqual(rows(), [GEA, CS, HOME]);
  await undo();
  assert.deepEqual(rows(), KEYS);
  await refreshed();
  await app.next().at(-1).answer(CARD);
  await app.day().at(-1).answer(without(GAP));
  assert.deepEqual(rows(), KEYS, 'a list asked for before the undo was taken');
  await app.signals()[1].answer(CARD);
  await listsFail(app);
  assert.deepEqual(rows(), KEYS);
});

for (const [wide, layout] of LAYOUTS)
  test(`4. “Not on campus today”: a list asked for before it brings no trip back, in ${layout}`, async () => {
    const app = await opened({ wide });
    await refreshed();
    await press('Not on campus today');
    assert.deepEqual(rows(), []);
    await app.next().at(-1).answer(CARD);
    await app.day().at(-1).answer(DAY);
    assert.deepEqual(rows(), []);
    await app.signals()[0].answer(away);
    await listsFail(app);
    assert.deepEqual(rows(), []);
    await press('Back on campus');
    assert.deepEqual(rows(), KEYS, 'and back brings them all');
    await app.signals()[1].answer(CARD);
    await listsFail(app);
    assert.deepEqual(rows(), KEYS);
  });

test('4. when it fails the trips come back, the one removed before it does not, and it is said', async () => {
  const app = await opened();
  await remove(CS);
  await press('Not on campus today');
  await app.signals()[1].fails();
  await app.signals()[0].answer(CARD);
  await listsFail(app);
  assert.deepEqual(rows(), [GEA, GAP, HOME]);
  assert.match(document.body.textContent, /Couldn't remove that\. Check your connection\./);
});

for (const isListNew of [false, true])
  test(`5. an undo that fails after its removal was taken leaves the class off, the list ${isListNew ? 'from after' : 'from before'} it`, async () => {
    const app = await opened();
    await remove(CS);
    await app.signals()[0].answer(CARD);
    if (isListNew) {
      await app.next().at(-1).answer(CARD);
      await app.day().at(-1).answer(without(CS));
    } else await listsFail(app);
    await undo();
    assert.deepEqual(rows(), KEYS);
    await app.signals()[1].fails();
    await listsFail(app);
    await refreshed();
    await listsFail(app);
    assert.deepEqual(rows(), [GEA, GAP, HOME]);
    assert.equal(note(), "Couldn't put that back. Check your connection.");
  });

const reopen = (app, options = {}) => openApp({ keptDay: DAY, keptNext: null, keptAt: NINE, files: app.files, ...options });
const shut = async () => settle(20);

test('6. closed while a removal is sent, or after it was taken: the kept list does not show the class', async () => {
  for (const isTaken of [false, true]) {
    setNow(NINE + minutes(1));
    const app = await opened();
    await remove(CS);
    if (isTaken) await app.signals()[0].answer(CARD);
    await shut();
    const again = await reopen(app);
    assert.deepEqual(rows(), [GEA, GAP, HOME], `taken: ${isTaken}`);
    await listsFail(again);
    assert.deepEqual(rows(), [GEA, GAP, HOME]);
    const cached = { headers: { 'x-terminus-cached': String(NINE), 'x-terminus-asked': String(NINE) } };
    await refreshed();
    await again.next().at(-1).answer(CARD, cached);
    await again.day().at(-1).answer(DAY, cached);
    assert.deepEqual(rows(), [GEA, GAP, HOME], 'the kept copy, from the worker');
    await refreshed();
    await again.next().at(-1).answer(CARD);
    await again.day().at(-1).answer(DAY);
    assert.deepEqual(rows(), KEYS, 'a live list is believed');
  }
});

test('6. closed after an undo, a second removal or a failure: the kept list shows what was pressed last', async () => {
  setNow(NINE + minutes(1));
  let app = await opened();
  await remove(CS);
  await app.signals()[0].answer(CARD);
  await undo();
  await shut();
  await reopen(app, { keptDay: without(CS), keptAt: NINE + minutes(1) });
  assert.deepEqual(rows(), KEYS, 'the undo');
  app = await opened();
  await remove(CS);
  await undo();
  await remove(CS);
  await shut();
  await reopen(app);
  assert.deepEqual(rows(), [GEA, GAP, HOME], 'removed again');
  app = await opened();
  await remove(CS);
  await app.signals()[0].fails();
  await shut();
  await reopen(app);
  assert.deepEqual(rows(), KEYS, 'a removal that failed');
});

test('6. a list kept after the removal was taken is believed, and one more removal keeps the first out', async () => {
  setNow(NINE + minutes(1));
  const app = await opened();
  await remove(CS);
  await app.signals()[0].answer(CARD);
  await shut();
  await reopen(app, { keptAt: NINE + minutes(5) });
  assert.deepEqual(rows(), KEYS);
  const again = await reopen(app);
  await remove(GEA);
  await again.signals()[0].answer(CARD);
  await listsFail(again);
  await shut();
  await reopen(again);
  assert.deepEqual(rows(), [GAP, HOME]);
});

test('6. the kept card is not for the class that was removed', async () => {
  setNow(NINE + minutes(1));
  const app = await opened();
  await remove(GEA);
  await app.signals()[0].answer(reply('Taken'));
  await shut();
  const again = await reopen(app, { keptNext: CARD });
  assert.doesNotMatch(document.getElementById('tab-now').textContent, /GEA1000/);
  const cached = { headers: { 'x-terminus-cached': String(NINE), 'x-terminus-asked': String(NINE) } };
  await again.day()[0].answer(DAY, cached);
  await again.next()[0].answer(CARD, cached);
  assert.doesNotMatch(document.getElementById('tab-now').textContent, /GEA1000/);
  assert.ok($('#tab-now .offline-plan'), 'the kept plan answers with what is left');
});

test('6. on the open page, the kept card of the class just removed does not replace the server’s answer to the press', async () => {
  setNow(NINE + minutes(1));
  const app = await opened();
  await remove(GEA);
  const answer = { ...reply('Taken'), asOf: new Date(Date.now()).toISOString() };
  await app.signals()[0].answer(answer);
  const cached = { headers: { 'x-terminus-cached': String(NINE), 'x-terminus-asked': String(NINE) } };
  await app.day().at(-1).answer(DAY, cached);
  await app.next().at(-1).answer(CARD, cached);
  assert.match(cardText(), /Taken/);
  assert.match($('#tab-now .offline').textContent, /09:01/, 'the time the answer is from');
  assert.deepEqual(rows(), [GAP, CS, HOME]);
});

test('6. places kept with the card of a removed class still have their chips', async () => {
  setNow(NINE + minutes(1));
  const app = await opened();
  await remove(GEA);
  await app.signals()[0].answer(reply('Taken'));
  await shut();
  const again = await reopen(app, { keptNext: CARD });
  const cached = { headers: { 'x-terminus-cached': String(NINE), 'x-terminus-asked': String(NINE) } };
  await again.day()[0].answer(DAY, cached);
  await again.next()[0].answer({ ...CARD, places: [{ key: 'gym', label: 'Gym', to: 'KV' }] }, cached);
  assert.match($('#tab-now .app-chips').textContent, /Gym/);
});

for (const [wide, layout] of LAYOUTS)
  test(`7. “Not going” on the card before the first list has come, in ${layout}`, async () => {
    const app = await openApp({ wide });
    await app.next()[0].answer(CARD);
    await press('Not going');
    await app.day()[0].answer(DAY);
    assert.deepEqual(rows(), [GAP, CS, HOME]);
    await app.signals()[0].answer(reply('Taken'));
    await listsFail(app);
    assert.deepEqual(rows(), [GAP, CS, HOME]);
    assert.equal(note(), null);
  });

test('7. when that fails the class is there, and it is said', async () => {
  const app = await openApp();
  await app.next()[0].answer(CARD);
  await press('Not going');
  await app.day()[0].answer(DAY);
  await app.signals()[0].fails();
  await listsFail(app);
  assert.deepEqual(rows(), KEYS);
  assert.match(document.body.textContent, /Couldn't remove that\. Check your connection\./);
});

test('7. “Undo” on the card brings the class back, whatever list comes before the reply', async () => {
  const app = await opened();
  await press('Not going');
  await app.signals()[0].answer(free);
  await app.next().at(-1).answer(free);
  await app.day().at(-1).answer(without(GEA));
  await press('Undo: going to GEA1000 @ UTown');
  assert.deepEqual(rows(), KEYS);
  await refreshed();
  await app.next().at(-1).answer(free);
  await app.day().at(-1).answer(without(GEA));
  assert.deepEqual(rows(), KEYS);
});

const MIDNIGHT = Date.parse('2026-08-27T16:00:00Z');
const TOMORROW = { ...DAY, date: '2026-08-28' };
test('8. once the day has changed in Singapore, a failure puts nothing back and says nothing', async () => {
  setNow(MIDNIGHT - minutes(1));
  const app = await opened();
  await remove(CS);
  await remove(GEA);
  await pass(minutes(2));
  await refreshed();
  await app.next().at(-1).answer(free);
  await app.day().at(-1).answer(TOMORROW);
  assert.deepEqual(rows(), KEYS, 'the new day’s list is whole');
  assert.equal(note(), null, 'and says nothing of yesterday');
  await app.signals()[0].fails();
  assert.equal(note(), null);
  await app.signals()[1].answer(free);
  await listsFail(app);
  assert.deepEqual(rows(), KEYS);
  assert.doesNotMatch(document.body.textContent, /Couldn't remove/);
});

test('8. a removal that fails after midnight, before the new list: nothing is said', async () => {
  setNow(MIDNIGHT - minutes(1));
  const app = await opened();
  await remove(CS);
  await pass(minutes(2));
  await app.signals()[0].fails();
  assert.equal(note(), null);
  await shut();
  await reopen(app, { keptDay: TOMORROW, keptAt: MIDNIGHT + 1 });
  assert.deepEqual(rows(), KEYS);
});

test('a reply that came but cannot be read counts as taken', async () => {
  const app = await opened();
  await remove(CS);
  await app.signals()[0].garbled();
  await listsFail(app);
  assert.deepEqual(rows(), [GEA, GAP, HOME]);
  assert.equal(note(), 'CS2030 removed from today');
});

test('what is said is in Chinese too', async () => {
  const app = await openApp({ lang: 'zh' });
  await app.day()[0].answer(DAY);
  await app.next()[0].answer(CARD);
  await remove(CS);
  assert.equal(note(), '已从今天移除 CS2030');
  await app.signals()[0].fails();
  assert.equal(note(), '无法移除。请检查网络。');
  useLang('en');
});

const { asShown, press: pressRow, pressed, settle: answeredPress, stamp, forgetPressed } = await web('app/pressed.js');

test('walks of removals, undos, replies and lists in any order: each class is as it was last pressed until a newer list, in its own place', () => {
  let seed = 7;
  const random = (n) => (seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648) % n;
  const shownKeys = (list) => asShown(list).items.map((x) => x.key);
  for (let walk = 0; walk < 400; walk++) {
    forgetPressed();
    const off = new Set();
    const sent = [];
    const asked = [];
    let list = { ...DAY, asked: stamp() };
    for (let step = 0; step < 24; step++) {
      const what = random(5);
      if (what < 2) {
        const it = DAY.items[random(KEYS.length)];
        const isBack = !shownKeys(list).includes(it.key);
        sent.push({ it, isBack, one: pressRow({ isBack, rows: [it], order: shownKeys(list), date: DAY.date }) });
      } else if (what === 2 && sent.length) {
        const [{ it, isBack, one }] = sent.splice(random(sent.length), 1);
        const isTaken = random(3) > 0;
        if (isTaken) off[isBack ? 'delete' : 'add'](it.key);
        answeredPress(one, isTaken);
      } else if (what === 3) asked.push({ ...without(...off), asked: stamp() });
      else if (asked.length) {
        const landed = asked.splice(random(asked.length), 1)[0];
        if (landed.asked > list.asked) list = landed;
      }
      const seen = shownKeys(list);
      assert.deepEqual(
        seen,
        KEYS.filter((k) => seen.includes(k)),
        `walk ${walk}, step ${step}: the order`,
      );
      for (const key of KEYS) {
        const newest = pressed
          .get()
          .filter((x) => x.keys.includes(key))
          .at(-1);
        const isKnown = !newest || (newest.known !== null && list.asked > newest.known);
        const wanted = isKnown ? list.items.some((x) => x.key === key) : newest.isBack;
        assert.equal(seen.includes(key), wanted, `walk ${walk}, step ${step}: ${key}`);
      }
    }
  }
  forgetPressed();
});

const LIST = CARD.card.compare;
const FIRST = LIST.rows.findIndex((r) => r.selected);
const listing = (rows, more = {}) => ({ ...CARD, card: { ...CARD.card, compare: { ...LIST, rows, ...more } } });
const opener = () => $('.app-card .compare button');
const buses = () => [...document.querySelectorAll('.app-card .bus-row')];
const LOST = "Couldn't reach terminus. Check your connection.";
const REFUSED = 'too many bus choices today, reset another trip first';
const REFUSED_SAID = 'Too many bus choices today, reset another trip first.';
const saidOnce = () => document.querySelector('.toast.show [role="status"]')?.textContent ?? null;

for (const [wide, layout] of LAYOUTS) {
  test(`a failed refresh still retires each uncatchable bus while the plan stays current: ${layout}`, async () => {
    const app = await openApp({ wide });
    const others = LIST.rows.filter((r) => !r.selected).slice(0, 2);
    const leaving = others.map((r, i) => ({ ...r, label: `Bus ${i}`, leaveAt: new Date(NINE + 40_000 + i * 60_000).toISOString() }));
    await app.day()[0].answer(DAY);
    await app.next()[0].answer(listing([LIST.rows[FIRST], ...leaving], { backup: null }));
    opener().click();
    await settle(20);
    assert.equal(buses().length, 3);
    await refreshed();
    await app.next().at(-1).fails();
    const requests = app.asked.length;
    await pass(41_000);
    assert.doesNotMatch(cardText(), /Bus 0/);
    assert.match(cardText(), /Bus 1/);
    assert.equal(app.asked.length, requests);
    await pass(60_000);
    assert.equal(opener(), null);
    assert.match(cardText(), /09:36/);
  });

  for (const when of ['before the fix', 'before the reply'])
    test(`Compare buses still accepts a fresh location ${when}: ${layout}`, async () => {
      const place = fakePlace();
      const app = await openApp({ wide, place });
      await pass(130);
      await app.next()[0].answer(CARD);
      if (when === 'before the fix') opener().click();
      await place.arrives(fixAt(1.295));
      assert.equal(app.next().length, 2);
      if (when === 'before the reply') opener().click();
      await app.next()[1].answer(listing(LIST.rows.map((r) => ({ ...r, onward: 'From COM 3' }))));
      assert.equal($('.app-card .buses').hidden, false);
      assert.match($('.app-card .buses').textContent, /From COM 3/);
      assert.equal(app.signals().length, 0);
      await answerAll(app.day(), DAY);
    });

  test(`pressing the bus already shown leaves the search for a place alone: ${layout}`, async () => {
    const place = fakePlace();
    const app = await openApp({ wide, place });
    await pass(130);
    await app.next()[0].answer(CARD);
    opener().click();
    await settle(20);
    buses()[FIRST].click();
    await place.arrives(fixAt(1.295));
    assert.equal(app.next().length, 2);
    await answerAll(app.day(), DAY);
  });

  test(`looking at the buses asks for nothing and leaves Today alone: ${layout}`, async () => {
    const app = await openApp({ wide });
    await app.day()[0].answer(DAY);
    await app.next()[0].answer(CARD);
    const before = rows();
    const requests = app.asked.length;
    opener().click();
    await settle(20);
    assert.equal($('.app-card .buses').hidden, false);
    assert.equal(buses().length, LIST.rows.length);
    for (const [i, r] of LIST.rows.entries()) assert.ok(buses()[i].textContent.includes(r.journey.arrive));
    assert.equal(buses().filter((b) => b.getAttribute('aria-pressed') === 'true').length, 1);
    buses()[FIRST].click();
    await settle(20);
    assert.deepEqual(rows(), before);
    assert.equal(app.asked.length, requests);
    opener().click();
    await settle(20);
    assert.equal($('.app-card .buses').hidden, true);
  });
}

const stepAsked = (app) => app.asked.filter((x) => x.path.startsWith('/api/me/step'));

test('choosing a bus sends what its row came with, and the way back sends null', async () => {
  const app = await openApp();
  await app.day()[0].answer(DAY);
  await app.next()[0].answer(CARD);
  opener().click();
  await settle(20);
  const at = FIRST + 1;
  buses()[at].click();
  await settle(20);
  assert.ok(buses().every((b) => b.disabled));
  assert.deepEqual(stepAsked(app)[0].body, { trip: LIST.trip, to: LIST.rows[at].to });
  const chosen = LIST.rows.map((r, i) => ({ ...r, selected: i === at, label: i === at ? 'Selected' : r.label }));
  await stepAsked(app)[0].answer(
    listing(
      chosen.filter((r) => !r.recommended),
      { choice: 'Your choice', reset: 'Use recommendation' },
    ),
  );
  const back = [...document.querySelectorAll('.app-card .buses button')].find((b) => b.textContent === 'Use recommendation');
  assert.match(opener().textContent, /Your choice/);
  assert.equal(back.disabled, false);
  back.click();
  await settle(20);
  assert.deepEqual(stepAsked(app)[1].body, { trip: LIST.trip, to: null });
  await stepAsked(app)[1].answer(CARD);
  assert.doesNotMatch(cardText(), /Use recommendation|Your choice/);
});

test('choosing a bus and going back both say where you are', async () => {
  const app = await openApp({ place: fakePlace({ kept: fixAt(1.29) }) });
  await app.day()[0].answer(DAY);
  await app.next()[0].answer(listing(LIST.rows, { choice: 'Your choice', reset: 'Use recommendation' }));
  opener().click();
  await settle(20);
  const back = [...document.querySelectorAll('.app-card .buses button')].find((b) => b.textContent === 'Use recommendation');
  for (const [i, button] of [buses()[FIRST + 1], back].entries()) {
    button.click();
    await settle(20);
    const { lat, lon, acc } = stepAsked(app)[i].query;
    assert.deepEqual([lat, lon, Number(acc) >= 10], ['1.2900', '103.7800', true]);
    await stepAsked(app)[i].answer(listing(LIST.rows, { choice: 'Your choice', reset: 'Use recommendation' }));
  }
});

test('a choice that has become the recommended bus still shows as one and can be undone', async () => {
  const app = await openApp();
  await app.day()[0].answer(DAY);
  await app.next()[0].answer(listing(LIST.rows, { choice: 'Your choice', reset: 'Use recommendation' }));
  assert.match(opener().textContent, /Your choice/);
  opener().click();
  await settle(20);
  const back = [...document.querySelectorAll('.app-card .buses button')].find((b) => b.textContent === 'Use recommendation');
  back.click();
  await settle(20);
  assert.deepEqual(stepAsked(app)[0].body, { trip: LIST.trip, to: null });
  await stepAsked(app)[0].answer(CARD);
});

test('a choice that fails or is refused is said, and one whose reply cannot be read is not', async () => {
  for (const [end, said] of [
    [(x) => x.fails(), LOST],
    [(x) => x.answer({ error: REFUSED }, { status: 409 }), REFUSED_SAID],
    [(x) => x.garbled(), null],
  ]) {
    const app = await openApp();
    await app.day()[0].answer(DAY);
    await app.next()[0].answer(CARD);
    opener().click();
    await settle(20);
    buses()[FIRST + 1].click();
    await settle(20);
    await end(stepAsked(app)[0]);
    assert.equal(saidOnce(), said);
    assert.equal(buses()[FIRST + 1].disabled, false);
  }
});
