import test from 'node:test';
import assert from 'node:assert/strict';
import { $, CARD, DAY, NINE, minutes, openApp, setNow } from './_app.mjs';
import { dropTimers, turns } from './_clock.mjs';
import { LIST_ORDERS, nameOf } from './_orders.mjs';
import { refreshed } from './_world.mjs';
import { web } from './_web.mjs';

const { keepNow } = await web('app/now.js');
const { offlineNext } = await web('app/offline.js');
const { asShown, forgetPressed, hearCard, stamp } = await web('app/pressed.js');

const SEARCH = { kind: 'stop', to: 'UTOWN' };
const TEXT = 'Arrived at UTown';
const KEY = '4:600:UTOWN';
const LEAVES = { ...DAY.items[0], key: KEY };
const ARRIVED = { ...LEAVES, line: TEXT, arrived: true, leave: null };
const ID = `${DAY.date}/${KEY}`;
const cardAs = (tripId, more = {}) => ({ ...CARD, card: { ...CARD.card, tripId, ...more } });
const arrivedAs = (tripId) => cardAs(tripId, { kind: 'arrived', leaveBy: null, arrivedText: TEXT });

const LISTS = {
  leaves: { ...DAY, items: [LEAVES] },
  arrived: { ...DAY, items: [ARRIVED] },
  tomorrow: { ...DAY, date: '2026-08-28', items: [LEAVES] },
};
const CARDS = {
  arrived: arrivedAs(ID),
  left: cardAs(ID),
  'later class': cardAs(`${DAY.date}/4:720:COM3`),
  twin: arrivedAs(`${DAY.date}/4:720:UTOWN`),
  yesterday: arrivedAs(`2026-08-20/${KEY}`),
  search: { ...arrivedAs(null), arrived: true },
};
const LINE_OF = { arrived: TEXT, leaves: LEAVES.line };

const clock = { now: () => Date.now(), serverNow: () => Date.now(), later: () => () => {} };
const page = { isShown: () => true, isWanted: () => true, isWide: () => true, isOnline: () => true, keptCard: async () => null };
const place = { now: async () => ({ sent: null, fresh: null }), soon: async () => null };
const startNow = (ask, more = {}) => keepNow({ ask, place, clock, page: { ...page, ...more }, on: new Proxy({}, { get: () => () => {} }) });

function clear() {
  dropTimers();
  setNow(NINE);
  forgetPressed();
}

async function open() {
  clear();
  const asked = [];
  const ask = (what) =>
    new Promise((ok, fail) => {
      const one = { what, asked: stamp() };
      const finish = async (settle, x) => {
        settle(x);
        await turns(20);
      };
      one.answer = (data) => finish(ok, { data: structuredClone(data), cached: null, asked: one.asked, owner: 'a' });
      one.fails = () => finish(fail, new TypeError('offline'));
      asked.push(one);
    });
  const now = startNow(ask);
  const sent = async (act) => {
    const from = asked.length;
    act();
    await turns(20);
    return Object.fromEntries(asked.slice(from).map((one) => [one.what, one]));
  };
  const first = await sent(() => now.refresh());
  await first.day.answer(LISTS.leaves);
  await first.next.answer(CARDS['later class']);
  return { now, sent, row: () => asShown(now.day.get()).items[0] };
}

const isAsk = (x) => x?.endsWith(' asked') ?? false;
const isCardAsk = (x) => isAsk(x) && x !== 'today list asked';
const isListHeld = (order) => {
  const at = order.indexOf('today list asked');
  return order.slice(at + 2).some(isCardAsk);
};
const isSearchAfterList = (order) =>
  isCardAsk(order[order.indexOf('today list asked') + 1]) && order.some((x) => x.startsWith('card search'));
const played = LIST_ORDERS.filter((o) => !isSearchAfterList(o) && !(isListHeld(o) && o.some((x) => x.startsWith('next card'))));

for (const order of played)
  test(`a list and a card in order: ${nameOf(order)}`, async () => {
    const { now, sent, row } = await open();
    const out = {};
    const isSearch = order.some((x) => x.startsWith('card search'));
    for (const [i, step] of order.entries()) {
      if (isAsk(step)) {
        const name = step.slice(0, -' asked'.length);
        if (out[name]) continue;
        if (name !== 'today list') {
          const both = await sent(() => (isSearch ? now.choose(SEARCH) : now.refresh()));
          out[name] = both.next;
          await both.day.fails();
        } else if (isCardAsk(order[i + 1])) {
          const both = await sent(() => now.refresh());
          out[name] = both.day;
          out[order[i + 1].slice(0, -' asked'.length)] = both.next;
        } else out[name] = (await sent(() => now.chose(SEARCH))).day;
        continue;
      }
      const [said, wanted] = step.split(': ');
      const name = Object.keys(out).find((x) => said.startsWith(`${x} `));
      const how = said.slice(name.length + 1);
      if (how === 'fails') await out[name].fails();
      else await out[name].answer((name === 'today list' ? LISTS : CARDS)[how]);
      assert.equal(row().line, LINE_OF[wanted], step);
      assert.equal(row().arrived ?? false, wanted === 'arrived', step);
    }
  });

function keptCopies(isCardLast, list = 'leaves') {
  const asked = [stamp(), stamp()];
  if (isCardLast) asked.reverse();
  const landed = asked.map((at) => at + 2);
  const copy = (data, i) => ({ data: structuredClone(data), asked: asked[i], cached: landed[i] + (i ? 0 : 1), owner: 'a' });
  return [copy(CARDS.arrived, 0), copy(LISTS[list], 1)];
}

for (const isCardLast of [true, false])
  for (const isOnline of [true, false])
    test(`opened from kept copies ${isOnline ? 'before the first reply' : 'offline'}, the card asked ${isCardLast ? 'last' : 'first and landed last'}`, async () => {
      clear();
      const now = startNow(() => (isOnline ? new Promise(() => {}) : Promise.reject(new TypeError('offline'))), {
        isOnline: () => isOnline,
      });
      now.kept(now.to.get(), ...keptCopies(isCardLast));
      await turns(20);
      assert.equal(now.card.get().a.card.arrivedText, TEXT);
      const row = asShown(now.day.get()).items[0];
      assert.deepEqual([row.line, row.arrived], [TEXT, true]);
    });

test('a refresh answered from kept copies says the same', async () => {
  clear();
  const [card, list] = keptCopies(false);
  const now = startNow(async (what) => structuredClone(what === 'next' ? card : list), { isOnline: () => false });
  await now.refresh();
  await turns(20);
  assert.equal(asShown(now.day.get()).items[0].line, TEXT);
});

test('a kept list asked for after the card landed keeps its own line', async () => {
  clear();
  const now = startNow(() => new Promise(() => {}));
  const [card, list] = keptCopies(false);
  now.kept(now.to.get(), card, { ...list, asked: card.cached + 1, cached: card.cached + 2 });
  await turns(20);
  assert.equal(asShown(now.day.get()).items[0].line, LEAVES.line);
});

test('what one account’s card said is not on the next account’s row for the same class', () => {
  clear();
  const list = { ...LISTS.leaves, asked: stamp() };
  hearCard(CARDS.arrived, stamp());
  assert.equal(asShown(list).items[0].line, TEXT);
  forgetPressed();
  const { line, arrived } = asShown(list).items[0];
  assert.deepEqual([line, arrived ?? false], [LEAVES.line, false]);
});

test('the offline card does not say to leave for a class already reached', () => {
  clear();
  const list = { ...LISTS.leaves, asked: stamp() };
  assert.match(offlineNext(asShown(list), NINE).step, /^leave/);
  hearCard(CARDS.arrived, stamp());
  assert.deepEqual([offlineNext(asShown(list), NINE).step, offlineNext(asShown(list), NINE).item.line], ['noLeave', TEXT]);
});

const PLAN = { kind: 'plan' };
for (const [name, lands] of [
  ['the card after a press', async ({ now }) => void now.took(PLAN, { data: structuredClone(CARDS.arrived), from: stamp(), owner: 'a' })],
  [
    'the card after a press, with a search on screen',
    async ({ now, sent }) => {
      await sent(() => now.choose(SEARCH));
      now.took(PLAN, { data: structuredClone(CARDS.arrived), from: stamp(), owner: 'a' });
    },
  ],
  ['a card read back', async ({ now, sent }) => (await sent(() => now.readBack(PLAN))).next.answer(CARDS.arrived)],
  [
    'a card read back with a search on screen',
    async ({ now, sent }) => {
      await sent(() => now.choose(SEARCH));
      await (await sent(() => now.readBack(PLAN))).next.answer(CARDS.arrived);
    },
  ],
])
  test(`${name} says arrived in Today before the next list`, async () => {
    const at = await open();
    assert.equal(at.row().line, LEAVES.line);
    await lands(at);
    assert.deepEqual([at.row().line, at.row().arrived], [TEXT, true]);
  });

const shownRow = () => $('#tab-now .today-item');

test('Today says Arrived with a tick and no departure, and a screen reader hears only the words', async () => {
  setNow(NINE);
  const app = await openApp();
  await app.day()[0].answer(LISTS.leaves);
  await app.next()[0].answer(CARDS.arrived);
  const line = shownRow().querySelector('.sub.arrived');
  assert.equal(line.textContent, TEXT);
  assert.equal(line.querySelector('svg').getAttribute('aria-hidden'), 'true');
  assert.equal(shownRow().querySelector('.title').textContent, LEAVES.title);
  assert.ok(!shownRow().textContent.includes('Leave by'));
});

test('a reply that fails after an arrival leaves the row as it was', async () => {
  setNow(NINE);
  const app = await openApp();
  await app.day()[0].answer(LISTS.leaves);
  await app.next()[0].answer(CARDS.arrived);
  setNow(NINE + minutes(3));
  await refreshed();
  await app.next().at(-1).fails();
  await app.day().at(-1).fails();
  assert.equal(shownRow().querySelector('.sub').textContent, TEXT);
});

for (const [fast, ms] of [
  ['10 minutes', minutes(10)],
  ['a day', minutes(1440)],
])
  for (const [what, card] of [
    ['a card for a later class', CARDS['later class']],
    ['a card that fails', null],
  ])
    test(`a clock ${fast} fast, then corrected: a new list with ${what} replaces a kept arrival`, async () => {
      clear();
      setNow(NINE + ms);
      const [listAsked, cardAsked] = [stamp(), stamp()];
      setNow(NINE);
      const now = startNow(async (name) => {
        const asked = stamp();
        if (name === 'next' && !card) throw new TypeError('offline');
        return { data: structuredClone(name === 'next' ? card : LISTS.leaves), asked, cached: null, owner: 'a' };
      });
      const kept = (data, asked) => ({ data: structuredClone(data), asked, cached: asked + 900, owner: 'a' });
      now.kept(now.to.get(), kept(CARDS.arrived, cardAsked), kept(LISTS.leaves, listAsked));
      await turns(20);
      assert.equal(asShown(now.day.get()).items[0].line, TEXT);
      setNow(NINE + minutes(1));
      await now.refresh();
      await turns(20);
      const row = asShown(now.day.get()).items[0];
      assert.deepEqual([row.line, row.arrived ?? false], [LEAVES.line, false]);
    });
