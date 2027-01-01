import test from 'node:test';
import assert from 'node:assert/strict';
import { $, CARD, DAY, NINE, minutes, openApp, setNow } from './_app.mjs';
import { dropTimers, turns } from './_clock.mjs';
import { LIST_ORDERS, nameOf } from './_orders.mjs';
import { refreshed } from './_world.mjs';
import { web } from './_web.mjs';

const { keepNow } = await web('app/now.js');
const { asShown, forgetPressed, stamp } = await web('app/pressed.js');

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

async function open() {
  dropTimers();
  setNow(NINE);
  forgetPressed();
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
  const clock = { now: () => Date.now(), serverNow: () => Date.now(), later: () => () => {} };
  const page = { isShown: () => true, isWanted: () => true, isWide: () => true, isOnline: () => true, keptCard: async () => null };
  const place = { now: async () => ({ sent: null, fresh: null }), soon: async () => null };
  const now = keepNow({ ask, place, clock, page, on: new Proxy({}, { get: () => () => {} }) });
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

const isListHeld = (order) => order.indexOf('today list asked') < order.findLastIndex((x) => x.endsWith('card asked')) - 1;
const isSearchAfterList = (order) => order[0] === 'today list asked' && order.some((x) => x.startsWith('card search'));
const played = LIST_ORDERS.filter((o) => !isSearchAfterList(o) && !(isListHeld(o) && o.some((x) => x.startsWith('next card'))));

for (const order of played)
  test(`a list and a card in order: ${nameOf(order)}`, async () => {
    const { now, sent, row } = await open();
    const out = {};
    const replies = order.filter((x) => x.includes(': '));
    const isSearch = replies.some((x) => x.startsWith('card search'));
    const asks = order.filter((x) => x.endsWith(' asked')).map((x) => x.slice(0, -' asked'.length));
    for (let i = 0; i < asks.length; i++) {
      if (asks[i] === 'today list' && asks[i + 1]?.endsWith('card')) {
        const both = await sent(() => now.refresh());
        out['today list'] = both.day;
        out[asks[++i]] = both.next;
      } else if (asks[i] === 'today list') {
        out['today list'] = (await sent(() => now.chose(SEARCH))).day;
      } else {
        const both = await sent(() => (isSearch ? now.choose(SEARCH) : now.refresh()));
        out[asks[i]] = both.next;
        await both.day.fails();
      }
    }
    for (const reply of replies) {
      const [said, wanted] = reply.split(': ');
      const name = Object.keys(out).find((x) => said.startsWith(`${x} `));
      const how = said.slice(name.length + 1);
      if (how === 'fails') await out[name].fails();
      else await out[name].answer((name === 'today list' ? LISTS : CARDS)[how]);
      assert.equal(row().line, LINE_OF[wanted], reply);
      assert.equal(row().arrived ?? false, wanted === 'arrived', reply);
    }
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
