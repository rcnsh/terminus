import test from 'node:test';
import assert from 'node:assert/strict';
import { CARD, DAY, NINE, minutes, setNow } from './_app.mjs';
import { dropTimers, pass, timersOf, turns } from './_clock.mjs';
import { web } from './_web.mjs';

const { LIST_MS, PLAN, keepNow } = await web('app/now.js');
const { forgetPressed, press, stamp } = await web('app/pressed.js');
const { setClockPref } = await web('account/dom.js');
setClockPref('24');

const HERE = 1.29;
const NEAR = 1.2902;
const FAR = 1.292;
const OWNER = 'tag-a';
const KR = { kind: 'place', key: 'kr' };
const TRIP = CARD.steps.trip;
const COULD_NOT = "Couldn't update. Trying again soon.";

const fix = (lat, { ageMs = 0, accuracy = 10 } = {}) => ({ lat, lon: 103.78, accuracy, at: Date.now() - ageMs });
const latOf = (x) => (x.params.lat ? Number(x.params.lat) : null);
const lats = (list) => list.map(latOf);
const titled = (title) => ({ ...CARD, card: { ...CARD.card, title } });
const planOf = (title) => ({ ...DAY, items: [{ ...DAY.items[0], title, label: title }] });
const copyOf = (data, at = NINE) => ({ data: structuredClone(data), cached: at, asked: at, owner: OWNER });
const kept = (at = NINE) => ({ cached: at, asked: at });

function held() {
  let release;
  const promise = new Promise((resolve) => (release = resolve));
  return { promise, release };
}

function open({ known = null, coming = false, wide = false, launch = true, early = null } = {}) {
  dropTimers();
  setNow(NINE);
  forgetPressed();
  const at = { asked: [], told: [], placed: [], known, coming, wide, online: true, shown: true, wanted: true };
  const fixes = [];
  const gates = [];
  const keptCards = new Map();
  let keptGate = null;
  const ask = (what, params, handle) =>
    new Promise((ok, fail) => {
      const one = { what, params, early: handle, at: Date.now(), stamp: stamp(), done: false };
      const finish = async (settle, x) => {
        one.done = true;
        settle(x);
        await turns(20);
      };
      one.answer = (data, more = {}) => finish(ok, { data: structuredClone(data), cached: null, asked: one.stamp, owner: OWNER, ...more });
      one.fails = (err = new TypeError('offline')) => finish(fail, err);
      at.asked.push(one);
    });
  const place = {
    async now(from) {
      at.placed.push(from);
      await gates.shift()?.promise;
      return { sent: at.known, fresh: at.coming ? new Promise((found) => fixes.push(found)) : null };
    },
    soon: () => at.soon?.promise ?? Promise.resolve(at.known),
  };
  const clock = {
    now: () => Date.now(),
    serverNow: () => Date.now(),
    later(run, ms) {
      const timer = setTimeout(run, ms);
      return () => clearTimeout(timer);
    },
  };
  const page = {
    isShown: () => at.shown,
    isWanted: () => at.wanted,
    isWide: () => at.wide,
    isOnline: () => at.online,
    async keptCard(to) {
      await keptGate?.promise;
      return keptCards.get(JSON.stringify(to)) ?? null;
    },
  };
  const on = new Proxy({}, { get: (_, what) => () => void at.told.push(what) });
  at.now = keepNow({ ask, place, clock, page, on });
  at.next = () => at.asked.filter((x) => x.what === 'next');
  at.day = () => at.asked.filter((x) => x.what === 'day');
  at.arrives = async (found) => {
    at.known = found;
    for (const settle of fixes.splice(0)) settle(found);
    await turns(20);
  };
  at.noFix = async () => {
    for (const settle of fixes.splice(0)) settle(null);
    await turns(20);
  };
  at.holdPlace = () => gates[gates.push(held()) - 1];
  at.holdKept = () => (keptGate = held());
  at.keep = (to, copy) => void keptCards.set(JSON.stringify(to), copy);
  at.card = () => at.now.card.get();
  at.title = () => at.card().a?.card.title ?? null;
  at.today = () => at.now.day.get()?.items[0]?.title ?? null;
  at.count = (what) => at.told.filter((x) => x === what).length;
  at.asks = () => [at.next().length, at.day().length];
  if (launch) at.now.opened(early);
  return at;
}

test.beforeEach(() => {
  dropTimers();
  setNow(NINE);
});

const opened = async (options) => {
  const at = open(options);
  await turns(20);
  return at;
};

async function settled(at) {
  await at.day()[0]?.answer(DAY);
  await at.next()[0].answer(CARD);
}

async function poll(at, found = undefined) {
  const before = at.next().length;
  if (found !== undefined) at.known = found;
  at.now.tick();
  await turns(20);
  assert.equal(at.next().length, before + 1, 'the half minute asks for the card once');
  await at.next().at(-1).answer(CARD);
}

async function everyHalfMinute(at, polls, answerDay) {
  const asked = [];
  for (let half = 1; half <= polls; half++) {
    setNow(NINE + half * 30_000);
    const before = at.day().length;
    await poll(at);
    if (at.day().length === before) continue;
    asked.push(half * 30);
    await answerDay(at.day().at(-1));
  }
  return asked;
}

test('opened with the place known, the card and the list go at once with it, and both are drawn', async () => {
  const at = await opened({ known: fix(HERE) });
  assert.deepEqual(
    at.asked.map((x) => [x.what, x.params]),
    [
      ['day', { lat: '1.2900', lon: '103.7800', acc: '10' }],
      ['next', { lat: '1.2900', lon: '103.7800', acc: '10' }],
    ],
  );
  assert.deepEqual([at.card().loading, at.now.side.get(), at.now.updated.get()], [true, 'awaited', '']);
  await settled(at);
  assert.equal(at.title(), CARD.card.title);
  assert.equal(at.card().failed, false);
  assert.equal(at.today(), DAY.items[0].title);
  assert.deepEqual(
    [at.now.side.get(), at.now.updated.get(), at.now.banner.get(), at.now.finding.get(), at.now.dayAt.get()],
    [null, 'Updated 09:00', null, false, NINE],
  );
  assert.deepEqual(at.asks(), [1, 1]);
});

test('the page is told what it times and keeps: a fresh card, whose it is, its places, and a settled launch', async () => {
  const at = await opened({ known: fix(HERE) });
  assert.equal(at.count('asking'), 0, 'the launch is not a later refresh');
  await settled(at);
  assert.deepEqual(
    ['fresh', 'old', 'settled', 'answer', 'places', 'list'].map((what) => at.count(what)),
    [1, 0, 1, 1, 1, 1],
  );
  assert.equal(at.count('drew'), 2, 'the card and the list');
  at.now.refresh();
  await turns(20);
  assert.equal(at.count('asking'), 1);
});

for (const [name, known, then, sent, days] of [
  ['usable, and no new fix is looked for: once, with it', () => fix(HERE), null, [HERE], [HERE]],
  ['usable, the new fix under 50 m away: once', () => fix(HERE, { ageMs: minutes(2) }), () => fix(NEAR), [HERE], [HERE]],
  ['usable, the new fix over 50 m away: both again', () => fix(HERE, { ageMs: minutes(2) }), () => fix(FAR), [HERE, FAR], [HERE, FAR]],
  ['none: the card at once, the list held for the fix', () => null, () => fix(FAR), [null, FAR], [FAR]],
  ['none, and the new fix never comes: the list goes without one', () => null, () => null, [null], [null]],
  ['none, and the new fix is vague: the list goes without one', () => null, () => fix(FAR, { accuracy: 500 }), [null], [null]],
  ['too vague to plan from: the list held for a better one', () => fix(HERE, { accuracy: 250 }), () => fix(HERE), [HERE, HERE], [HERE]],
])
  test(`someone is waiting, and the place known is ${name}`, async () => {
    const at = await opened({ known: known(), coming: then !== null });
    assert.deepEqual(lats(at.next()), sent.slice(0, 1), 'the first goes without waiting for a new fix');
    if (then) await at.arrives(then());
    assert.deepEqual([lats(at.next()), lats(at.day())], [sent, days]);
    assert.deepEqual(at.day().at(-1).params, at.next().at(-1).params, 'the list is asked for with the place the card was');
    await at.arrives(fix(1.3));
    assert.deepEqual(at.asks(), [sent.length, days.length], 'never a third');
  });

test('a list held for the fix comes with its card, and the first list never lands on the second', async () => {
  const at = await opened({ known: fix(HERE, { ageMs: minutes(2) }), coming: true });
  await at.arrives(fix(FAR));
  await at.next()[1].answer(titled('From where you are'));
  await at.day()[1].answer(planOf('FAR101'));
  assert.deepEqual([at.title(), at.today()], ['From where you are', 'FAR101']);
  await at.next()[0].answer(titled('From your home'));
  await at.day()[0].answer(planOf('HERE101'));
  assert.deepEqual([at.title(), at.today()], ['From where you are', 'FAR101']);
});

test('a list that went with the fix is drawn once its own card has come, not under the first', async () => {
  const at = await opened({ coming: true });
  await at.arrives(fix(FAR));
  await at.next()[0].answer(CARD);
  await at.day()[0].answer(planOf('FAR101'));
  assert.equal(at.today(), null);
  await at.next()[1].answer(CARD);
  assert.equal(at.today(), 'FAR101');
});

test('a second answer that comes before the first is not replaced by it, and the held list is drawn under it', async () => {
  const at = await opened({ coming: true });
  await at.arrives(fix(FAR));
  await at.next()[1].answer(titled('From where you are'));
  await at.next()[0].answer(titled('From your home'));
  assert.equal(at.title(), 'From where you are');
  await at.day()[0].answer(DAY);
  assert.equal(at.today(), DAY.items[0].title);
});

test('a first request that fails after the second answered puts no warning up', async () => {
  const at = await opened({ known: fix(HERE, { ageMs: minutes(2) }), coming: true });
  await at.arrives(fix(FAR));
  await at.next()[1].answer(CARD);
  await at.day()[0].fails();
  await at.next()[0].fails();
  assert.equal(at.now.banner.get(), null);
  assert.equal(at.title(), CARD.card.title);
});

for (const [name, answer] of [
  ['fails', (one) => one.fails()],
  ['comes from a kept copy', (one) => one.answer(titled('Kept from before'), kept())],
])
  test(`a second card that ${name} leaves the first, and its list is not drawn over the first list`, async () => {
    const at = await opened({ known: fix(HERE, { ageMs: minutes(2) }), coming: true });
    await at.day()[0].answer(planOf('HERE101'));
    await at.next()[0].answer(titled('From your home'));
    await at.arrives(fix(FAR));
    await at.day()[1].answer(planOf('FAR101'));
    await answer(at.next()[1]);
    assert.deepEqual([at.title(), at.today(), at.now.banner.get()], ['From your home', 'HERE101', null]);
  });

test('asking again drops the second request of the time before', async () => {
  const at = await opened({ coming: true });
  await at.next()[0].answer(CARD);
  at.coming = false;
  at.now.refresh();
  await turns(20);
  await at.arrives(fix(FAR));
  assert.deepEqual(lats(at.next()), [null, null]);
});

for (const wide of [false, true])
  test(`in ${wide ? 'two panes' : 'one column'} a list with rows is drawn ${wide ? 'when it comes' : 'with its card'}, and an empty one with its card`, async () => {
    const at = await opened({ known: fix(HERE), wide });
    await at.day()[0].answer(DAY);
    assert.equal(at.today(), wide ? DAY.items[0].title : null);
    await at.next()[0].answer(CARD);
    assert.equal(at.today(), DAY.items[0].title);
    const empty = await opened({ known: fix(HERE), wide });
    await empty.day()[0].answer({ ...DAY, items: [] });
    assert.equal(empty.now.day.get(), null);
    await empty.next()[0].answer(CARD);
    assert.deepEqual(empty.now.day.get().items, []);
  });

test('a first request that fails sends for the held list at once, so what is kept can answer', async () => {
  const at = await opened({ coming: true });
  assert.deepEqual(at.asks(), [1, 0]);
  await at.next()[0].fails();
  assert.deepEqual(lats(at.day()), [null]);
  await at.day()[0].answer(DAY, kept());
  assert.equal(at.card().offline.step, 'leaveBy');
  assert.equal(at.card().plan.items[0].key, TRIP);
});

test('the place is said to be still being found from the first request without one until the second answer', async () => {
  const at = await opened({ coming: true });
  assert.equal(at.now.finding.get(), true);
  await at.next()[0].answer(CARD);
  assert.deepEqual([at.now.finding.get(), at.count('settled')], [true, 0]);
  await at.arrives(fix(FAR));
  assert.equal(at.now.finding.get(), true, 'still, while the second answer is on its way');
  await at.next()[1].answer(titled('From where you are'));
  assert.deepEqual([at.now.finding.get(), at.title(), at.count('settled')], [false, 'From where you are', 1]);
});

test('it stops being said when the fix fails, with no error, and never for a place good enough to plan from', async () => {
  const at = await opened({ coming: true });
  await at.next()[0].answer(CARD);
  await at.noFix();
  assert.deepEqual([at.now.finding.get(), at.now.banner.get(), at.count('settled')], [false, null, 1]);
  const placed = await opened({ known: fix(HERE, { ageMs: minutes(2) }), coming: true });
  assert.equal(placed.now.finding.get(), false);
});

test('the second request is dropped once another place is chosen, and only the newest is followed', async () => {
  const at = await opened({ coming: true });
  await at.next()[0].answer(CARD);
  at.now.choose(KR);
  await turns(20);
  await at.arrives(fix(FAR));
  assert.deepEqual(
    at.next().map((x) => x.params.place ?? null),
    [null, 'kr', 'kr'],
  );
});

for (const [name, act] of [
  ['a button on the card is pressed', (at) => at.now.pressing()],
  ['Now is no longer wanted', (at) => void (at.wanted = false)],
])
  test(`the second request is dropped once ${name}`, async () => {
    const at = await opened({ coming: true });
    await at.next()[0].answer(CARD);
    act(at);
    await at.arrives(fix(FAR));
    assert.deepEqual(at.asks(), [1, 0]);
    assert.equal(at.now.finding.get(), false);
  });

test('coming back within two minutes asks for no list, unless the place moved', async () => {
  const at = await opened({ known: fix(HERE) });
  await settled(at);
  setNow(NINE + 90_000);
  at.coming = true;
  at.now.cameBack();
  await turns(20);
  assert.deepEqual([lats(at.next()), lats(at.day())], [[HERE, HERE], [HERE]]);
  await at.arrives(fix(FAR));
  assert.deepEqual(
    [lats(at.next()), lats(at.day())],
    [
      [HERE, HERE, FAR],
      [HERE, FAR],
    ],
  );
});

test('coming back within two minutes, a fix that is no better asks for nothing', async () => {
  const at = await opened({ known: fix(HERE) });
  await settled(at);
  setNow(NINE + 90_000);
  at.coming = true;
  at.now.cameBack();
  await turns(20);
  await at.noFix();
  await at.next()[1].answer(CARD);
  assert.deepEqual(at.asks(), [2, 1]);
});

test('coming back asks even while an earlier request is out', async () => {
  const at = await opened({ known: fix(HERE) });
  at.now.cameBack();
  await turns(20);
  assert.equal(at.next().length, 2);
});

for (const [name, act] of [
  ['the half minute', (at) => at.now.tick()],
  ['coming back to the page', (at) => at.now.cameBack()],
])
  test(`${name} asks for nothing while Now is not on screen`, async () => {
    const at = await opened({ known: fix(HERE) });
    await settled(at);
    at.shown = false;
    act(at);
    await turns(20);
    assert.equal(at.next().length, 1);
    at.shown = true;
    act(at);
    await turns(20);
    assert.equal(at.next().length, 2);
  });

test('nobody is waiting: the half minute waits for the fix, then sends one request, wherever it lands', async () => {
  const at = await opened({ known: fix(HERE) });
  await settled(at);
  setNow(NINE + minutes(2));
  at.soon = held();
  at.coming = true;
  at.now.tick();
  await turns(20);
  assert.equal(at.next().length, 1, 'held for the fix');
  at.soon.release(fix(FAR));
  await turns(20);
  assert.deepEqual(lats(at.next()), [HERE, FAR]);
  await at.next()[1].answer(CARD);
  await at.arrives(fix(1.3));
  assert.deepEqual([at.next().length, at.placed.length], [2, 1], 'and no new fix is followed');
});

test('the half minute is passed over while a request or a second answer is awaited', async () => {
  const at = await opened({ coming: true });
  at.now.tick();
  await at.next()[0].answer(CARD);
  at.now.tick();
  await turns(20);
  assert.equal(at.next().length, 1);
  await at.arrives(fix(FAR));
  at.now.tick();
  await turns(20);
  assert.deepEqual(lats(at.next()), [null, FAR]);
});

test('the half minute brings the list along every two minutes', async () => {
  const at = await opened({ known: fix(HERE) });
  await settled(at);
  assert.equal(LIST_MS, 120_000);
  assert.deepEqual(await everyHalfMinute(at, 10, (one) => one.answer(DAY)), [120, 240]);
  assert.equal(at.next().length, 11);
});

test('a fix after the limit: the next half minute that has a place takes the list with it, once', async () => {
  const at = await opened({ coming: true });
  await at.next()[0].answer(CARD);
  await at.noFix();
  await at.day()[0].answer(planOf('HOME101'));
  assert.deepEqual([lats(at.next()), lats(at.day())], [[null], [null]]);
  await poll(at);
  assert.deepEqual(lats(at.day()), [null], 'none while there is no place');
  await poll(at, fix(FAR));
  assert.deepEqual(lats(at.day()), [null, FAR]);
  await at.day()[1].answer(planOf('FAR101'));
  assert.equal(at.today(), 'FAR101');
  await poll(at, fix(FAR));
  assert.equal(at.day().length, 2);
});

test('a vague place takes no list with it: the API would drop it', async () => {
  const at = await opened({ coming: true });
  await at.next()[0].answer(CARD);
  await at.noFix();
  await at.day()[0].answer(DAY);
  await poll(at, fix(FAR, { accuracy: 500 }));
  assert.equal(at.day().length, 1);
});

const LIST_FAILURES = [
  ['fails', (one) => one.fails()],
  ['comes from a kept copy', (one) => one.answer(planOf('KEPT101'), kept())],
];

for (const [name, answer] of LIST_FAILURES)
  test(`a second list that ${name} leaves the first, and is asked for with the next half minute, then two minutes on, until one is fresh`, async () => {
    const at = await opened({ known: fix(HERE, { ageMs: minutes(2) }), coming: true });
    await at.day()[0].answer(planOf('HERE101'));
    await at.next()[0].answer(CARD);
    await at.arrives(fix(FAR));
    await at.next()[1].answer(CARD);
    await answer(at.day()[1]);
    assert.equal(at.today(), 'HERE101');
    await poll(at);
    assert.deepEqual(lats(at.day()), [HERE, FAR, FAR]);
    await answer(at.day()[2]);
    await poll(at);
    assert.equal(at.day().length, 3);
    setNow(NINE + minutes(3));
    await poll(at, fix(FAR));
    assert.deepEqual(lats(at.day()), [HERE, FAR, FAR, FAR]);
    await at.day()[3].answer(planOf('FAR101'));
    assert.equal(at.today(), 'FAR101');
    await poll(at);
    assert.equal(at.day().length, 4);
  });

test('a first list that comes after the second failed is drawn, and is still not fresh', async () => {
  const at = await opened({ known: fix(HERE, { ageMs: minutes(2) }), coming: true });
  await at.next()[0].answer(CARD);
  await at.arrives(fix(FAR));
  await at.next()[1].answer(CARD);
  await at.day()[1].fails();
  await at.day()[0].answer(planOf('HERE101'));
  assert.equal(at.today(), 'HERE101');
  await poll(at);
  assert.deepEqual(lats(at.day()), [HERE, FAR, FAR]);
});

test('a second card that fails leaves its list to go with the next half minute', async () => {
  const at = await opened({ known: fix(HERE, { ageMs: minutes(2) }), coming: true });
  await at.day()[0].answer(planOf('HERE101'));
  await at.next()[0].answer(CARD);
  await at.arrives(fix(FAR));
  await at.day()[1].answer(planOf('FAR101'));
  await at.next()[1].fails();
  await poll(at);
  assert.deepEqual(lats(at.day()), [HERE, FAR, FAR]);
});

test('the only list a second request gets from a kept copy is drawn, and asked for again', async () => {
  const at = await opened({ coming: true });
  await at.arrives(fix(FAR));
  await at.next()[1].answer(CARD);
  await at.day()[0].answer(planOf('KEPT101'), kept());
  assert.equal(at.today(), 'KEPT101');
  await at.next()[0].answer(CARD);
  await poll(at);
  assert.deepEqual(lats(at.day()), [FAR, FAR]);
});

for (const [name, answer] of LIST_FAILURES)
  test(`a list that ${name} for ten minutes goes again once at the next half minute, then every two minutes`, async () => {
    const at = await opened({ known: fix(HERE) });
    await at.next()[0].answer(CARD);
    await answer(at.day()[0]);
    assert.deepEqual(await everyHalfMinute(at, 20, answer), [30, 150, 270, 390, 510]);
  });

test('a fresh list ends the back-off: two minutes on, and the next failure goes again with the next half minute', async () => {
  const at = await opened({ known: fix(HERE) });
  await at.next()[0].answer(CARD);
  await at.day()[0].fails();
  const answers = [(x) => x.fails(), (x) => x.answer(DAY), (x) => x.fails(), (x) => x.answer(DAY)];
  assert.deepEqual(await everyHalfMinute(at, 12, (one) => answers.shift()(one)), [30, 150, 270, 300]);
});

test('a first and a second list that both fail in one refresh are one failure', async () => {
  const at = await opened({ known: fix(HERE, { ageMs: minutes(2) }), coming: true });
  await at.day()[0].fails();
  await at.next()[0].answer(CARD);
  await at.arrives(fix(FAR));
  await at.next()[1].answer(CARD);
  await at.day()[1].fails();
  await poll(at);
  assert.equal(at.day().length, 3);
});

test('someone waiting asks for the list whatever has failed', async () => {
  const at = await opened({ known: fix(HERE) });
  await at.next()[0].answer(CARD);
  await at.day()[0].fails();
  await poll(at);
  await at.day()[1].fails();
  await poll(at);
  assert.equal(at.day().length, 2);
  at.now.refresh();
  await turns(20);
  assert.equal(at.day().length, 3);
});

const marksDue = () => timersOf((ms) => ms >= 5_000 && ms < 30_000).length;

for (const shown of [true, false])
  test(`the card is asked for again at its own mark, with nobody waiting${shown ? '' : ': never while Now is out of sight'}`, async () => {
    const at = await opened({ known: fix(HERE) });
    await at.day()[0].answer(DAY);
    await at.next()[0].answer({ ...CARD, refreshAt: new Date(NINE + 10_000).toISOString() });
    await pass(9_000);
    assert.equal(at.next().length, 1);
    at.shown = shown;
    await pass(1_000);
    assert.deepEqual([at.next().length, at.placed.length, at.day().length], [shown ? 2 : 1, 1, 1]);
  });

test('a mark that fell due while a fix was awaited still brings the card again once the fix fails', async () => {
  const at = await opened({ coming: true });
  await at.next()[0].answer({ ...CARD, refreshAt: new Date(NINE + 1_000).toISOString() });
  await pass(5_000);
  assert.deepEqual([at.next().length, marksDue()], [1, 0], 'passed over while the second answer may still come');
  await at.noFix();
  assert.equal(marksDue(), 1);
});

test('after a kept copy it tries again in 8 s, then 16 s, then leaves it to the half minute, until a fresh answer', async () => {
  const at = await opened({ known: fix(HERE) });
  const again = async (ms) => {
    await at.day().at(-1).answer(DAY, kept());
    await at.next().at(-1).answer(CARD, kept());
    await pass(ms);
  };
  await again(7_000);
  assert.equal(at.now.banner.get(), 'Slow connection. Showing the update from 09:00.');
  assert.deepEqual([at.card().failed, at.card().a.refreshFailed, at.count('old')], [true, true, 1]);
  assert.equal(at.next().length, 1);
  await pass(1_000);
  assert.deepEqual(at.asks(), [2, 2]);
  await again(16_000);
  assert.deepEqual(at.asks(), [3, 2], 'the list has failed twice, and waits its two minutes');
  await at.next()[2].answer(CARD, kept());
  await pass(60_000);
  assert.equal(at.next().length, 3);
  await poll(at);
  assert.equal(at.now.banner.get(), null);
  at.now.refresh();
  await turns(20);
  await again(8_000);
  assert.equal(at.next().length, 6, 'the count began again');
});

for (const drop of [false, true])
  test(`a ${drop ? 'change of account' : 'fresh card'} cancels the retry for an old copy`, async () => {
    const at = await opened({ known: fix(HERE) });
    await at.next()[0].answer(CARD, kept());
    await at.day()[0].answer(DAY);
    if (drop) at.now.dropped();
    else {
      at.now.refresh();
      await turns(20);
      await at.next()[1].answer(CARD);
      await at.day()[1].answer(DAY);
    }
    const before = at.asks();
    await pass(8_000);
    assert.deepEqual(at.asks(), before);
  });

test('offline, a kept copy says so and is not tried again early', async () => {
  const at = await opened({ known: fix(HERE) });
  at.online = false;
  await at.day()[0].answer(DAY, kept());
  await at.next()[0].answer(CARD, kept());
  assert.equal(at.now.banner.get(), "You're offline. Showing the update from 09:00.");
  await pass(29_000);
  assert.equal(at.next().length, 1);
});

test('a reply that lost the race to a newer request draws nothing', async () => {
  const at = await opened({ known: fix(HERE) });
  at.now.choose(KR);
  await turns(20);
  await at.next()[0].answer(titled('For the plan'));
  await at.day()[0].answer(planOf('OLD101'));
  assert.deepEqual([at.title(), at.today(), at.card().loading], [null, null, true]);
  await at.next()[1].answer(titled('To KR MRT'));
  await at.day()[1].answer(planOf('NEW101'));
  assert.deepEqual([at.title(), at.today()], ['To KR MRT', 'NEW101']);
});

test('a request overtaken while the place was being read is never sent', async () => {
  const at = open({ known: fix(HERE), launch: false });
  const gate = at.holdPlace();
  at.now.refresh();
  await turns(20);
  at.now.refresh();
  await turns(20);
  assert.deepEqual(at.asks(), [1, 1]);
  gate.release();
  await turns(20);
  assert.deepEqual(at.asks(), [1, 1]);
});

test('a refresh that fails keeps the card, stops it sounding live, and says when it is from', async () => {
  const at = open({ known: fix(HERE), launch: false });
  setNow(NINE + minutes(1));
  at.now.kept(at.now.to.get(), copyOf(CARD), null);
  assert.equal(at.now.updated.get(), 'Updating…');
  at.now.opened();
  await turns(20);
  await at.day()[0].fails();
  await at.next()[0].fails();
  assert.deepEqual([at.title(), at.card().failed, at.card().a.refreshFailed], [CARD.card.title, true, true]);
  assert.deepEqual([at.now.updated.get(), at.now.banner.get(), at.now.side.get()], ['Updated 09:00', COULD_NOT, 'failed']);
  assert.equal(at.count('old'), 1);
});

test('offline with nothing kept, it says nothing has been saved', async () => {
  const at = await opened();
  at.online = false;
  await at.day()[0].fails();
  await at.next()[0].fails();
  assert.match(at.now.banner.get(), /nothing has been saved yet/);
  assert.deepEqual([at.card().loading, at.card().text], [undefined, 'No answer yet']);
});

for (const online of [true, false])
  test(`the plan stands in for a card that fails, and goes the next day when nothing newer comes: ${online ? 'online' : 'offline'}`, async () => {
    const at = await opened();
    await at.day()[0].answer(DAY);
    await at.next()[0].fails();
    assert.deepEqual([at.card().offline.step, at.card().plan.date, at.now.updated.get()], ['leaveBy', DAY.date, '']);
    assert.equal(at.now.banner.get(), "Couldn't update. Showing the update from 09:00.");
    at.online = online;
    setNow(NINE + minutes(24 * 60));
    for (let i = 0; i < 2; i++) {
      at.now.refresh();
      await turns(20);
      await at.day().at(-1).fails();
      await at.next().at(-1).fails();
      assert.deepEqual([at.card().isFromAnotherDay, at.card().offline], [true, undefined]);
      assert.equal(at.now.banner.get(), online ? COULD_NOT : "You're offline. This will update when you're back online.");
    }
  });

for (const online of [true, false])
  test(`a kept answer from yesterday is never shown, even when nothing else comes: ${online ? 'online' : 'offline'}`, async () => {
    const at = open({ launch: false });
    setNow(NINE + minutes(24 * 60));
    at.online = online;
    at.now.kept(at.now.to.get(), copyOf(CARD), copyOf(DAY));
    assert.deepEqual([at.card().loading, at.now.day.get(), at.now.side.get()], [true, null, 'awaited']);
    at.now.opened();
    await turns(20);
    await at.day()[0].answer(DAY, kept());
    await at.next()[0].answer(CARD, kept());
    assert.deepEqual([at.title(), at.now.day.get()], [null, null]);
    assert.equal(at.card().loading, undefined);
    assert.equal(at.card().text, online ? 'No answer yet' : 'The last update saved here is from another day.');
    assert.equal(at.card().isFromAnotherDay, online ? undefined : true);
    assert.equal(at.now.banner.get(), online ? COULD_NOT : "You're offline. This will update when you're back online.");
    await pass(8_000);
    assert.equal(at.next().length, 2, 'and it is tried again soon');
  });

test('signed out, it goes quiet: no warning, and nothing still being found', async () => {
  const at = await opened({ coming: true });
  await at.next()[0].fails(new Error('signed out'));
  assert.deepEqual([at.now.banner.get(), at.now.finding.get(), at.card().loading, at.count('old')], [null, false, true, 0]);
});

for (const [name, after, shows] of [
  ['not old: as it was', minutes(1), { title: CARD.card.title, updated: 'Updating…', list: DAY.items[0].title, side: null }],
  ['old, from today', minutes(20), { title: CARD.card.title, updated: 'Updated 09:00', list: DAY.items[0].title, side: null }],
  ['from yesterday: nothing of it', minutes(24 * 60), { title: null, updated: '', list: null, side: 'awaited' }],
])
  test(`what was kept from last time is drawn before anything is asked, ${name}`, async () => {
    const at = open({ launch: false });
    setNow(NINE + after);
    at.now.kept(at.now.to.get(), copyOf(CARD), copyOf(DAY));
    assert.deepEqual({ title: at.title(), updated: at.now.updated.get(), list: at.today(), side: at.now.side.get() }, shows);
    assert.equal(at.asked.length, 0);
  });

test('a kept list with no rows leaves no room waiting for one, and a kept card for another destination is not drawn', () => {
  const at = open({ launch: false });
  at.now.kept(KR, copyOf(CARD), copyOf({ ...DAY, date: '2026-08-26', items: [] }));
  assert.deepEqual([at.title(), at.now.side.get()], [null, null]);
});

test('a late cache read leaves the live card and list in place', async () => {
  const at = await opened({ known: fix(HERE) });
  await at.day()[0].answer(planOf('FRESH101'));
  await at.next()[0].answer(CARD);
  at.now.kept(at.now.to.get(), null, copyOf(planOf('KEPT101')));
  assert.equal(at.today(), 'FRESH101');
  assert.equal(at.title(), CARD.card.title);
});

for (const copy of [null, copyOf(titled('Old KR MRT'))])
  test(`a late cache ${copy ? 'hit' : 'miss'} cannot replace the live card for a new destination`, async () => {
    const at = await opened({ known: fix(HERE) });
    await settled(at);
    at.keep(KR, copy);
    const gate = at.holdKept();
    at.now.choose(KR);
    await turns(20);
    await at.next()[1].answer(titled('Live KR MRT'));
    await at.day()[1].answer(DAY);
    gate.release();
    await turns(20);
    assert.deepEqual([at.title(), at.now.updated.get()], ['Live KR MRT', 'Updated 09:00']);
  });

test('another destination shows what is known for it at once, and asks for it', async () => {
  const at = await opened({ known: fix(HERE) });
  await settled(at);
  at.keep(KR, copyOf(titled('Kept for KR MRT')));
  at.now.choose(KR);
  assert.equal(at.now.to.get(), KR);
  await turns(20);
  assert.deepEqual([at.title(), at.now.updated.get()], ['Kept for KR MRT', 'Updating…']);
  assert.equal(at.next()[1].params.place, 'kr');
  await at.next()[1].answer(titled('To KR MRT'));
  at.now.choose(PLAN);
  assert.equal(at.title(), CARD.card.title, 'the answer seen for the plan, with no wait');
  at.now.choose({ kind: 'stop', to: 'COM3', label: 'COM3' });
  await turns(20);
  assert.deepEqual([at.card().loading, at.next().at(-1).params.to], [true, 'COM3']);
  at.now.choose(KR);
  assert.equal(at.title(), 'To KR MRT');
});

test('a destination picked from another tab is drawn and not asked for until Now is shown', async () => {
  const at = await opened({ known: fix(HERE) });
  await settled(at);
  at.keep(KR, copyOf(titled('Kept for KR MRT')));
  at.now.aim(KR);
  await turns(20);
  assert.deepEqual([at.title(), at.next().length], ['Kept for KR MRT', 1]);
});

test('a pull asks only when the card for this destination is over 15 s old, and says how it went', async () => {
  const at = await opened({ known: fix(HERE) });
  await settled(at);
  assert.equal(await at.now.pulled(), 'fresh');
  assert.equal(at.next().length, 1);
  setNow(NINE + 20_000);
  const updated = at.now.pulled();
  await turns(20);
  assert.deepEqual(at.asks(), [2, 2], 'someone is waiting: the list too');
  await at.next()[1].answer(CARD);
  await at.day()[1].answer(DAY);
  assert.equal(await updated, 'updated');
  setNow(NINE + 40_000);
  const failed = at.now.pulled();
  await turns(20);
  await at.next()[2].fails();
  await at.day()[2].fails();
  assert.equal(await failed, 'failed');
});

test('a pull on a destination whose request failed asks for it, however new the card before it was', async () => {
  const at = await opened({ known: fix(HERE) });
  await settled(at);
  at.now.choose(KR);
  await turns(20);
  await at.next()[1].fails();
  await at.day()[1].fails();
  const pulled = at.now.pulled();
  await turns(20);
  assert.equal(at.next().length, 3);
  assert.equal(at.next()[2].params.place, 'kr');
  await at.next()[2].answer(CARD);
  await at.day()[2].answer(DAY);
  assert.equal(await pulled, 'updated');
});

test('the answer to a press is shown at once, and a kept copy from before the press does not replace it', async () => {
  const at = await opened({ known: fix(HERE) });
  await settled(at);
  at.now.took(PLAN, { data: titled('After the press'), from: 2, owner: OWNER });
  assert.equal(at.title(), 'After the press');
  at.now.took(PLAN, { data: titled('An earlier press'), from: 1, owner: OWNER });
  assert.equal(at.title(), 'After the press', 'nor does the answer to an earlier press');
  at.now.took(KR, { data: titled('For somewhere else'), from: 3, owner: OWNER });
  assert.equal(at.title(), 'After the press');
  at.now.refresh();
  await turns(20);
  await at.day()[1].answer(DAY);
  await at.next()[1].answer(titled('Kept before the press'), kept(NINE - 1_000));
  assert.equal(at.title(), 'After the press');
  at.now.refresh();
  await turns(20);
  await at.next()[2].answer(titled('Fresh'));
  assert.equal(at.title(), 'Fresh');
});

const confirmed = (title) => ({ ...titled(title), asOf: new Date(NINE).toISOString() });

test('a kept copy from before a choice was read back leaves the confirmed card up, as saved times', async () => {
  const at = await opened({ known: fix(HERE) });
  await settled(at);
  const read = at.now.readBack(PLAN);
  await turns(20);
  await at.next()[1].answer(confirmed('Confirmed'));
  assert.equal((await read).card.title, 'Confirmed');
  setNow(NINE + minutes(1));
  at.now.refresh();
  await turns(20);
  await at.next()[2].answer(titled('Before the choice'), kept(NINE - 1_000));
  await at.day()[1].answer(DAY);
  assert.equal(at.title(), 'Confirmed');
  assert.deepEqual([at.card().failed, at.card().a.refreshFailed], [true, true]);
  assert.equal(at.now.banner.get(), 'Slow connection. Showing the update from 09:00.');
  assert.equal(at.now.updated.get(), 'Updated 09:00');
});

test('a refresh that fails after a newer read-back leaves its card fresh', async () => {
  const at = await opened({ known: fix(HERE) });
  await settled(at);
  at.now.refresh();
  await turns(20);
  const read = at.now.readBack(PLAN);
  await turns(20);
  await at.next()[2].answer(confirmed('Confirmed'));
  await read;
  await at.next()[1].fails();
  await at.day()[1].fails();
  assert.deepEqual([at.title(), at.card().failed, at.now.banner.get()], ['Confirmed', false, null]);
});

for (const ends of ['answers', 'fails'])
  test(`checking a choice for the destination before leaves the refresh of the one on screen alone, and it ${ends}`, async () => {
    const at = await opened({ known: fix(HERE) });
    await settled(at);
    Object.assign(at, { known: null, coming: true });
    at.now.choose(KR);
    await turns(20);
    const read = at.now.readBack(PLAN);
    await turns(20);
    assert.equal(at.now.finding.get(), true, 'the place is still being found');
    await at.next()[2].answer(confirmed('Confirmed'));
    assert.equal((await read).card.title, 'Confirmed');
    assert.deepEqual([at.title(), at.card().loading], [null, true]);
    if (ends === 'answers') {
      await at.next()[1].answer(titled('KR'));
      assert.equal(at.title(), 'KR');
      await at.arrives(fix(HERE));
      assert.equal(latOf(at.next()[3]), HERE, 'and the new place is asked from');
      await at.next()[3].answer(titled('KR from here'));
      assert.equal(at.title(), 'KR from here');
    } else {
      await at.noFix();
      await at.next()[1].fails();
      await at.day()[1].fails();
      assert.deepEqual([at.card().loading, at.card().text, at.now.banner.get()], [undefined, 'No answer yet', COULD_NOT]);
    }
    at.now.choose(PLAN);
    assert.equal(at.title(), 'Confirmed', 'what was read back is there on return');
  });

test('a check that fails for the destination before marks that one only', async () => {
  const at = await opened({ known: fix(HERE) });
  await settled(at);
  at.now.choose(KR);
  await turns(20);
  await at.next()[1].answer(titled('KR'));
  const read = at.now.readBack(PLAN).catch((err) => err.message);
  await turns(20);
  await at.next()[2].fails();
  assert.equal(await read, 'offline');
  assert.deepEqual([at.title(), at.card().failed, at.now.banner.get()], ['KR', false, null]);
  at.now.choose(PLAN);
  assert.equal(at.card().a.refreshFailed, true);
});

test('leaving a destination that failed takes its warning along, and the next one never waits for good', async () => {
  const at = await opened({ known: fix(HERE) });
  await settled(at);
  at.now.refresh();
  await turns(20);
  await at.next()[1].fails();
  await at.day()[1].fails();
  assert.equal(at.now.banner.get(), COULD_NOT);
  const gate = at.holdKept();
  at.now.choose(KR);
  assert.equal(at.now.banner.get(), null);
  await turns(20);
  await at.next()[2].fails();
  await at.day()[2].fails();
  gate.release();
  await turns(20);
  assert.deepEqual([at.title(), at.card().loading, at.card().text], [null, undefined, 'No answer yet'], 'the saved copy was read last');
});

test('a choice made before leaving asks for the list at once and for no card elsewhere', async () => {
  const at = await opened({ known: fix(HERE) });
  await settled(at);
  at.now.choose(KR);
  await turns(20);
  await at.next()[1].answer(titled('KR'));
  await at.day()[1].answer(DAY);
  const before = at.asks();
  at.now.chose(PLAN);
  await turns(20);
  assert.deepEqual(at.asks(), [before[0], before[1] + 1]);
  await at.day().at(-1).answer(planOf('new'));
  assert.equal(at.today(), 'new');
  at.now.tick();
  await turns(20);
  assert.deepEqual(at.asks(), [before[0] + 1, before[1] + 1]);
});

for (const lands of ['before', 'after'])
  test(`a list asked for before a choice was saved and landing ${lands} the new one never stays up`, async () => {
    const at = await opened({ known: fix(HERE) });
    await settled(at);
    at.now.choose(KR);
    await turns(20);
    const old = at.day().at(-1);
    at.now.chose(PLAN);
    await turns(20);
    const fresh = at.day().at(-1);
    assert.notEqual(fresh, old);
    for (const one of lands === 'before' ? [old, fresh] : [fresh, old]) await one.answer(planOf(one === old ? 'old' : 'new'));
    await at.next()[1].answer(titled('KR'));
    assert.equal(at.today(), 'new');
  });

test('a list asked for before a choice does not stand for the new one when that fails', async () => {
  const at = await opened({ known: fix(HERE) });
  await settled(at);
  at.now.choose(KR);
  await turns(20);
  const old = at.day().at(-1);
  at.now.chose(PLAN);
  await turns(20);
  await at.day().at(-1).fails();
  await old.answer(planOf('old'));
  await at.next()[1].answer(titled('KR'));
  const [, days] = at.asks();
  at.now.tick();
  await turns(20);
  assert.equal(at.asks()[1], days + 1);
});

test('a card whose deadline passes while the server is out of reach stops sounding live', async () => {
  const at = await opened({ known: fix(HERE) });
  await settled(at);
  at.now.choose({ ...KR, arriveBy: NINE + minutes(1) });
  await turns(20);
  await at.next().at(-1).answer(titled('KR'));
  await at.day().at(-1).answer(DAY);
  assert.deepEqual([at.title(), at.card().failed], ['KR', false]);
  setNow(NINE + minutes(2));
  at.now.tick();
  await turns(20);
  await at.next().at(-1).fails();
  await at.day().at(-1)?.fails();
  assert.deepEqual([at.title(), at.card().failed, at.now.banner.get()], ['KR', true, COULD_NOT]);
});

test('a failure for a destination chosen while the card of the last one is still up marks neither', async () => {
  const at = await opened({ known: fix(HERE) });
  await settled(at);
  at.holdKept();
  at.now.choose(KR);
  await turns(20);
  await at.next().at(-1).fails();
  await at.day().at(-1).fails();
  assert.equal(at.now.banner.get(), COULD_NOT);
  assert.deepEqual([at.card().a.refreshFailed, at.card().failed], [undefined, false]);
});

test('a kept card for a trip taken off today is not put back: the list, or a line saying so, stands in', async () => {
  const at = await opened({ known: fix(HERE) });
  await settled(at);
  press({ keys: [TRIP], rows: [DAY.items[0]] });
  at.now.refresh();
  await turns(20);
  await at.next()[1].answer(CARD, kept(NINE - 1_000));
  await at.day()[1].answer(DAY);
  assert.deepEqual([at.card().a, at.card().offline.step, at.card().plan.items[0].key], [undefined, 'home', DAY.items[1].key]);
  at.now.refresh();
  await turns(20);
  await at.next()[2].answer(CARD, kept(NINE - 1_000));
  await at.day()[2].fails();
  assert.deepEqual(at.card().offline, { step: 'removed', label: CARD.dest.label });
  assert.deepEqual([at.now.updated.get(), at.now.banner.get()], ['', COULD_NOT]);
});

test('a trip taken off in another window puts the kept card for it away, and asks again', async () => {
  const at = await opened({ known: fix(HERE) });
  await at.day()[0].answer(DAY);
  await at.next()[0].answer(CARD, kept(NINE - 1_000));
  assert.equal(at.title(), CARD.card.title);
  press({ keys: [TRIP], rows: [DAY.items[0]] });
  at.now.pressedElsewhere();
  await turns(20);
  assert.deepEqual([at.title(), at.card().loading, at.next().length], [null, true, 2]);
});

const DORM = { kind: 'place', key: 'dorm', label: 'Dorm' };
const PGP = { kind: 'stop', to: 'PGP', label: 'PGP' };
const BY = NINE + minutes(45);

for (const [name, dest, params] of [
  ['a stop', { ...KR, from: PGP }, { place: 'kr', from: 'PGP' }],
  ['a favourite', { kind: 'stop', to: 'COM3', label: 'COM 3', from: DORM }, { to: 'COM3', fromPlace: 'dorm' }],
  ['a stop, with a deadline', { ...KR, from: PGP, arriveBy: BY }, { place: 'kr', from: 'PGP', arriveBy: BY }],
])
  test(`a search from ${name} sends no location, and a new fix does not ask again`, async () => {
    const at = await opened({ known: fix(HERE, { ageMs: minutes(2) }), coming: true });
    await settled(at);
    at.now.choose(dest);
    await turns(20);
    assert.deepEqual(at.next().at(-1).params, params);
    assert.equal(at.now.finding.get(), false);
    const before = at.next().length;
    await at.arrives(fix(FAR));
    assert.equal(at.next().length, before);
  });

test('a deadline alone keeps the location, and an ordinary search says neither', async () => {
  const at = await opened({ known: fix(HERE) });
  await settled(at);
  at.now.choose({ ...KR, arriveBy: BY });
  await turns(20);
  assert.deepEqual([latOf(at.next().at(-1)), at.next().at(-1).params.arriveBy], [HERE, BY]);
  at.now.choose(KR);
  await turns(20);
  assert.deepEqual(Object.keys(at.next().at(-1).params).sort(), ['acc', 'lat', 'lon', 'place']);
});

test('an answer for one start or deadline is never drawn for another, however late it lands', async () => {
  const at = await opened({ known: fix(HERE) });
  await settled(at);
  at.now.choose({ ...KR, from: PGP });
  await turns(20);
  const manual = at.next().at(-1);
  at.now.choose(KR);
  await turns(20);
  const automatic = at.next().at(-1);
  await manual.answer(titled('From PGP'));
  assert.equal(at.title(), null);
  await automatic.answer(titled('Automatic'));
  at.now.choose({ ...KR, from: DORM });
  await turns(20);
  assert.equal(at.card().loading, true);
  at.now.choose(KR);
  await turns(20);
  assert.equal(at.title(), 'Automatic');
  at.now.choose(PLAN);
  await turns(20);
  assert.equal(at.title(), CARD.card.title);
});

test('a deadline that has passed is dropped at the next refresh, and the start stays', async () => {
  const at = await opened({ known: fix(HERE) });
  await settled(at);
  at.now.choose({ ...KR, from: PGP, arriveBy: BY });
  await turns(20);
  await at.next().at(-1).answer(CARD);
  await at.day().at(-1).answer(DAY);
  setNow(BY);
  at.now.tick();
  await turns(20);
  assert.deepEqual(at.now.to.get(), { ...KR, from: PGP });
  assert.deepEqual(at.next().at(-1).params, { place: 'kr', from: 'PGP' });
});

test('a search the server refuses says why, and the plan is untouched', async () => {
  const at = await opened({ known: fix(HERE) });
  await settled(at);
  at.now.choose({ ...KR, from: PGP });
  await turns(20);
  await at
    .next()
    .at(-1)
    .fails(Object.assign(new Error('Choose one starting point.'), { status: 400 }));
  await at.day().at(-1).answer(DAY);
  assert.deepEqual([at.card(), at.now.banner.get()], [{ text: 'Choose one starting point.' }, null]);
  at.now.choose(PLAN);
  await turns(20);
  assert.equal(at.title(), CARD.card.title);
});

test('the automatic start is the answer’s own, else the plan’s, and never from an old answer', async () => {
  const at = await opened({ known: fix(HERE) });
  assert.equal(at.now.searchFrom(), null);
  await at.day()[0].answer(DAY);
  await at.next()[0].answer({ ...CARD, searchFrom: 'PGP' });
  assert.equal(at.now.searchFrom(), 'PGP');
  at.now.choose(KR);
  await turns(20);
  assert.equal(at.now.searchFrom(), 'PGP');
  await at
    .next()
    .at(-1)
    .answer({ ...CARD, searchFrom: 'Current location' });
  assert.equal(at.now.searchFrom(), 'Current location');
  at.now.choose({ ...KR, from: DORM });
  await turns(20);
  await at
    .next()
    .at(-1)
    .answer({ ...CARD, searchFrom: 'COM 3' });
  assert.equal(at.now.searchFrom(), 'PGP');
  setNow(NINE + minutes(24 * 60));
  assert.equal(at.now.searchFrom(), null);
});

test('when the account is dropped everything shown goes, and nothing asked for it is drawn afterwards', async () => {
  const at = await opened({ known: fix(HERE) });
  await settled(at);
  at.now.choose(KR);
  await turns(20);
  at.now.dropped();
  assert.deepEqual(
    [at.now.to.get(), at.card(), at.now.day.get(), at.now.dayAt.get(), at.now.side.get(), at.now.updated.get(), at.now.banner.get()],
    [PLAN, { text: 'Checking…', loading: true }, null, null, 'awaited', '', null],
  );
  await at.next()[1].answer(titled('For the last account'));
  await at.day()[1].answer(planOf('THEIRS101'));
  assert.deepEqual([at.title(), at.today()], [null, null]);
  at.now.choose(PLAN);
  assert.equal(at.card().loading, true, 'what was seen for the last account is forgotten');
});

test('dropping the account cancels the scheduled change of card', async () => {
  const at = await opened({ known: fix(HERE) });
  await at.next()[0].answer({ ...CARD, refreshAt: new Date(NINE + 10_000).toISOString() });
  await at.day()[0].answer(DAY);
  assert.equal(marksDue(), 1);
  at.now.dropped();
  assert.equal(marksDue(), 0);
});

test('a kept card read for the last account is not drawn for the next', async () => {
  const at = await opened({ known: fix(HERE) });
  at.keep(PLAN, copyOf(titled('For the last account')));
  const gate = at.holdKept();
  at.now.choose(PLAN);
  at.now.dropped();
  gate.release();
  await turns(20);
  assert.equal(at.title(), null);
});

test('a read-back for the last account that fails does not mark the kept card of the next', async () => {
  const at = await opened({ known: fix(HERE) });
  await settled(at);
  const readBack = at.now.readBack(PLAN).catch(() => null);
  await turns(20);
  const old = at.next().at(-1);
  at.now.dropped();
  at.keep(PLAN, copyOf(titled('Kept for the next account')));
  at.now.choose(PLAN);
  await turns(20);
  assert.equal(at.title(), 'Kept for the next account');
  await old.fails();
  await readBack;
  assert.equal(Boolean(at.card().failed), false);
});

test('the next account is asked for its own list at the first half minute', async () => {
  const at = await opened({ known: fix(HERE) });
  await settled(at);
  setNow(NINE + 30_000);
  await poll(at);
  assert.equal(at.day().length, 1);
  at.now.dropped();
  setNow(NINE + 60_000);
  await poll(at);
  assert.equal(at.day().length, 2);
});

test('the next account’s pull is never taken for fresh', async () => {
  const at = await opened({ known: fix(HERE) });
  await settled(at);
  at.now.dropped();
  setNow(NINE + 5_000);
  const pulled = at.now.pulled();
  await turns(20);
  assert.deepEqual(at.asks(), [2, 2]);
  await at.next()[1].fails();
  await at.day()[1].fails();
  assert.equal(await pulled, 'failed');
});

test('the requests a first launch sent before the app loaded are taken over once, with the place they went with', async () => {
  const early = { place: 'the browser’s own', sentAt: NINE - 2_000, next: 'early next', day: 'early day' };
  const at = await opened({ known: fix(HERE, { ageMs: 2_000 }), early: Promise.resolve(early) });
  assert.deepEqual(at.placed, [early]);
  assert.deepEqual(
    at.asked.map((x) => [x.what, x.early, x.params.acc]),
    [
      ['day', 'early day', '10'],
      ['next', 'early next', '10'],
    ],
  );
  await settled(at);
  at.now.refresh();
  await turns(20);
  assert.deepEqual([at.placed[1], at.next()[1].early, at.day()[1].early], [null, undefined, undefined]);
});

test('an early card sent without a place leaves its list to go with the fix, and an early list is never held back', async () => {
  const alone = await opened({ coming: true, early: Promise.resolve({ place: null, sentAt: NINE, next: 'early next' }) });
  assert.deepEqual(alone.asks(), [1, 0]);
  await alone.arrives(fix(FAR));
  assert.deepEqual([lats(alone.day()), alone.day()[0].early], [[FAR], undefined]);
  const both = await opened({ coming: true, early: Promise.resolve({ place: null, sentAt: NINE, next: 'early next', day: 'early day' }) });
  assert.deepEqual([both.asks(), both.day()[0].early], [[1, 1], 'early day']);
});

test('a pull just after the deadline asks again even if the timed answer is fresh', async () => {
  const at = await opened({ known: fix(HERE) });
  await settled(at);
  at.now.choose({ ...KR, from: PGP, arriveBy: NINE + 5_000 });
  await turns(20);
  await at.next().at(-1).answer(CARD);
  await at.day().at(-1).answer(DAY);
  setNow(NINE + 6_000);
  const pulled = at.now.pulled();
  await turns(20);
  assert.deepEqual(at.next().at(-1).params, { place: 'kr', from: 'PGP' });
  await at.next().at(-1).answer(CARD);
  await at.day().at(-1).answer(DAY);
  assert.equal(await pulled, 'updated');
});

test('a fresh search still knows the automatic start after Next goes stale', async () => {
  const at = await opened();
  await at.day()[0].answer(DAY);
  await at.next()[0].answer({ ...CARD, searchFrom: 'COM 3' });
  setNow(NINE + minutes(12));
  at.now.choose({ ...KR, from: PGP });
  await turns(20);
  const later = {
    ...CARD,
    asOf: new Date(Date.now()).toISOString(),
    card: { ...CARD.card, staleAt: new Date(Date.now() + minutes(5)).toISOString() },
  };
  await at
    .next()
    .at(-1)
    .answer({ ...later, searchFrom: 'COM 3' });
  assert.equal(at.now.searchFrom(), 'COM 3');
});

for (const missing of ['dorm', 'kr']) {
  test(`a missing ${missing} favourite removes just the affected search endpoint`, async () => {
    const at = await opened({ known: fix(HERE) });
    await settled(at);
    at.now.choose({ ...KR, from: DORM, arriveBy: BY });
    await turns(20);
    await at
      .next()
      .at(-1)
      .fails(Object.assign(new Error('Invalid search'), { status: 400, missingPlaces: [missing] }));
    await at.day().at(-1).answer(DAY);
    await turns(20);
    assert.deepEqual(at.now.to.get(), missing === 'kr' ? PLAN : { ...KR, arriveBy: BY });
    assert.equal(latOf(at.next().at(-1)), HERE);
  });
}

for (const [name, asks] of [
  ['a refresh', (at) => at.now.refresh()],
  ['a read-back', (at) => at.now.readBack(PLAN)],
])
  for (const ends of ['answers', 'fails'])
    test(`${name} for the last account that ${ends} after the next one opens the same page leaves its card alone`, async () => {
      const at = await opened({ known: fix(HERE) });
      await settled(at);
      const asked = asks(at)?.catch(() => null);
      await turns(20);
      const old = at.next().at(-1);
      assert.equal(old.done, false);
      at.now.dropped();
      if (ends === 'answers') await old.answer(titled('For the last account'));
      assert.equal(at.title(), null);
      at.now.refresh();
      await turns(20);
      await at.next().at(-1).answer(titled('For the next account'));
      if (ends === 'fails') await old.fails();
      await asked;
      assert.equal(at.title(), 'For the next account');
      assert.equal(Boolean(at.card().failed), false);
    });
