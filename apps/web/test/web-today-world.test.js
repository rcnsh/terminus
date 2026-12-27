import test from 'node:test';
import assert from 'node:assert/strict';
import { NINE, drawn, fakePlace, setNow } from './_app.mjs';
import { pass } from './_clock.mjs';
import { useLang } from './_web.mjs';
import {
  KEYS,
  buttons,
  cardOf,
  nowText,
  off,
  opened,
  press,
  refreshed,
  remove,
  reopen,
  rows,
  said,
  toastText,
  undo,
  world,
} from './_world.mjs';

const [GEA, GAP, CS, HOME] = KEYS;
const none = off();
const allAway = off(...KEYS.map((k) => [k, 'away']));
const step = () => setNow(Date.now() + 50);
const opening = async (options) => {
  setNow(NINE);
  const W = world();
  await W.open(options);
  return W;
};
const reopenOffline = async (W, options) => {
  W.offline = true;
  await reopen(W, options);
  await pass(5_000);
};
test.afterEach(() => setNow(NINE));

const csOff = off([CS, 'skipped']);
const daysOff = off([CS, 'skipped'], [GEA, 'away'], [GAP, 'away'], [HOME, 'away']);

for (const lists of ['failing', 'on their way'])
  test(`“Back on campus” does not bring back a class removed on its own before the day off, the lists ${lists}`, async () => {
    const W = await opened();
    const settled = () => lists === 'failing' && W.listsFail();
    await remove(CS);
    await W.signals()[0].reply(cardOf(csOff));
    await settled();
    await press('Not on campus today');
    await W.signals()[1].reply(cardOf(daysOff));
    await settled();
    assert.deepEqual(rows(), []);
    await press('Back on campus');
    assert.deepEqual(rows(), [GEA, GAP, HOME], 'as pressed');
    await W.signals()[2].reply(cardOf(csOff));
    await settled();
    assert.deepEqual(rows(), [GEA, GAP, HOME], 'after the reply');
    await reopenOffline(W);
    assert.deepEqual(rows(), [GEA, GAP, HOME], 'reopened offline');
  });

test('“Back on campus” after a list without the day’s trips brings back all but the class removed on its own', async () => {
  const W = await opened();
  await remove(CS);
  await W.signals()[0].reply(cardOf(csOff));
  await W.lands(csOff);
  await press('Not on campus today');
  await W.signals()[1].reply(cardOf(daysOff));
  await W.lands(daysOff);
  assert.deepEqual(rows(), []);
  await press('Back on campus');
  assert.deepEqual(rows(), [GEA, GAP, HOME]);
});

test('a class removed and put back before the day off comes back with it, whatever the lists say meanwhile', async () => {
  const W = await opened();
  await remove(CS);
  await W.signals()[0].reply(cardOf(csOff));
  await undo();
  await W.signals()[1].reply(cardOf(none));
  await press('Not on campus today');
  await W.signals()[2].reply(cardOf(allAway));
  await W.lands(allAway);
  await press('Back on campus');
  assert.deepEqual(rows(), KEYS);
});

test('a class whose own removal failed is part of the day off, and comes back with it', async () => {
  const W = await opened();
  await remove(CS);
  await press('Not on campus today');
  await W.signals()[1].reply(cardOf(allAway));
  await W.lands(allAway);
  await W.signals()[0].fails();
  await press('Back on campus');
  assert.deepEqual(rows(), KEYS);
});

test('a removal lost with the page, then tried again and failing: it is said', async () => {
  const W = await opened();
  await remove(CS);
  await reopen(W);
  await W.lands(none);
  assert.deepEqual(rows(), KEYS, 'the first live list has it');
  assert.deepEqual(await W.pressedFiles(), [], 'and ends the removal');
  await remove(CS);
  await W.signals()[1].fails();
  assert.deepEqual(rows(), KEYS);
  assert.match(said(), /Couldn't remove that/);
});

test('removed here, put back on the phone, removed here again and failing: it is said', async () => {
  const W = await opened();
  await remove(CS);
  await W.signals()[0].reply(cardOf(csOff));
  await W.lands(csOff);
  await refreshed();
  await W.lands(none);
  assert.deepEqual(rows(), KEYS);
  await remove(CS);
  await W.signals()[1].fails();
  assert.deepEqual(rows(), KEYS);
  assert.match(said(), /Couldn't remove that/);
});

test('an Undo lost with the page can be pressed again on the card: the page still knows the class', async () => {
  const W = await opened();
  await remove(GAP);
  await W.signals()[0].reply(cardOf(off([GAP, 'skipped'])));
  await undo();
  await reopen(W);
  await W.lands(off([GAP, 'skipped']));
  assert.deepEqual(rows(), [GEA, CS, HOME]);
  await press(`Undo ${GAP}`);
  assert.deepEqual(rows(), KEYS);
});

test('× and “Not going” for one class, both failing, the later first: it is said once the class is back', async () => {
  const W = await opened();
  await remove(GEA);
  await press('Not going');
  await W.signals()[1].fails();
  assert.doesNotMatch(said(), /Couldn't/, 'the first may still be taken');
  await W.signals()[0].fails();
  assert.deepEqual(rows(), KEYS);
  assert.match(said(), /Couldn't remove that/);
});

test('× and its Undo both failing: the class is there, as last pressed, and nothing is said', async () => {
  const W = await opened();
  await remove(GEA);
  await undo();
  await W.signals()[1].fails();
  await W.signals()[0].fails();
  assert.deepEqual(rows(), KEYS);
  assert.doesNotMatch(said(), /Couldn't/);
});

test('“Back on campus” that fails is said, also when this page has no note of the day off', async () => {
  const W = await opening();
  await W.lands(allAway);
  await press('Back on campus');
  await W.signals()[0].fails();
  assert.match(said(), /Couldn't put that back/);
});

test('“Back on campus” that fails is said though one class was put back on its own', async () => {
  const W = await opened();
  await remove(HOME);
  await press('Not on campus today');
  await W.signals()[1].reply(cardOf(allAway));
  await undo();
  await W.signals()[2].reply(cardOf(allAway));
  assert.deepEqual(rows(), [HOME]);
  await press('Back on campus');
  await W.signals()[3].fails();
  assert.deepEqual(rows(), [HOME]);
  assert.match(said(), /Couldn't put that back/);
});

test('“Not on campus today” that fails is said, also when no list has had a trip yet', async () => {
  const W = await opening();
  await W.lands(allAway);
  await press('Back on campus');
  await W.signals()[0].reply(cardOf(none));
  await press('Not on campus today');
  await W.signals()[1].fails();
  assert.match(said(), /Couldn't remove that/);
});

test('a removal that fails once the day is off says nothing: the class is off the list', async () => {
  const W = await opened();
  await remove(CS);
  await press('Not on campus today');
  await W.signals()[1].reply(cardOf(allAway));
  await W.signals()[0].fails();
  assert.deepEqual(rows(), []);
  assert.doesNotMatch(said(), /Couldn't/);
});

test('“Not going” before the first list, then Undo on the card: the class is on the list, with its time and its bus', async () => {
  const W = await opening();
  await W.waiting('/api/me/next')[0].reply(cardOf(none));
  step();
  await press('Not going');
  await W.signals()[0].reply(cardOf(off([GEA, 'skipped'])));
  await W.lands(off([GEA, 'skipped']));
  await press(`Undo ${GEA}`);
  await W.signals()[1].reply(cardOf(none));
  await W.listsFail();
  assert.deepEqual(rows(), KEYS);
  const [first] = document.querySelectorAll('#tab-now .today-item');
  assert.match(first.textContent, /10:00.*GEA1000 @ UTown.*Leave by ~09:36 · R2 from PGP/);
});

test('“Not going” on a notification, then Undo on the card: the page knew the class', async () => {
  const W = await opened();
  const clicking = W.run('notificationclick', { action: 'skipped', notification: { close() {}, data: { trip: CS } } });
  await drawn();
  await W.signals()[0].reply(cardOf(csOff));
  await clicking;
  await drawn();
  await W.lands(csOff);
  assert.deepEqual(rows(), [GEA, GAP, HOME]);
  await press(`Undo ${CS}`);
  await W.signals()[1].reply(cardOf(none));
  await W.listsFail();
  assert.deepEqual(rows(), KEYS);
});

for (const [lang, words] of [
  [
    'en',
    { away: 'Not on campus today', each: 'No more classes today', one: 'GEA1000 removed from today', banner: /You're offline\. Showing/ },
  ],
  ['zh', { away: '今天不在学校', each: '今天没有更多课了', one: '已从今天移除 GEA1000', banner: /你已离线。显示的是/ }],
])
  for (const how of ['away', 'each'])
    test(`closed before the answer to the day’s trips coming off, and reopened offline (${how}, ${lang}): the page says what it knows`, async () => {
      const W = await opened({ lang });
      if (how === 'away') await press('Not on campus today');
      else for (const k of KEYS) await remove(k);
      await reopenOffline(W, { lang });
      assert.equal(document.querySelector('#tab-now .offline-plan .big').textContent, words[how]);
      assert.match(document.querySelector('#tab-now .offline').textContent, words.banner);
      assert.deepEqual(rows(), []);
      W.offline = false;
      await refreshed();
      await W.lands(off([GEA, 'skipped'], [GAP, 'skipped'], [CS, 'skipped'], [HOME, 'skipped']));
      assert.equal(document.querySelector('#tab-now .offline-plan'), null, 'a live card replaces it');
      useLang('en');
    });

test('closed before the answer to a removal, and reopened offline with no list: the page says that class is off', async () => {
  const W = await opened();
  await remove(GEA);
  await W.stores.get('data-v3').delete('https://terminus.run/api/me/day?lang=en');
  await reopenOffline(W);
  assert.match(nowText(), /GEA1000 removed from today/);
  assert.doesNotMatch(nowText(), /Checking…|nothing has been saved/);
});

for (const kind of ['row', 'card'])
  test(`a removal whose reply is lost but which the server took: the words go when the list shows it (${kind})`, async () => {
    const W = await opened();
    if (kind === 'row') await remove(GEA);
    else await press('Not going');
    await W.signals()[0].fails();
    assert.match(said(), /Couldn't remove that/);
    assert.deepEqual(rows(), KEYS);
    await W.lands(off([GEA, 'skipped']));
    assert.deepEqual(rows(), [GAP, CS, HOME]);
    assert.doesNotMatch(said(), /Couldn't/);
  });

test('a removal that failed: the words stay while the lists still have the class', async () => {
  const W = await opened();
  await press('Not going');
  await W.signals()[0].fails();
  await W.lands(none);
  assert.match(toastText(), /Couldn't remove that/);
});

test('a removal that failed: the words go with the day', async () => {
  const W = await opened();
  await press('Not going');
  await W.signals()[0].fails();
  assert.match(toastText(), /Couldn't remove that/);
  setNow(Date.parse('2026-08-27T16:01:00Z'));
  await refreshed();
  await W.lands(none);
  assert.deepEqual(rows(), KEYS);
  assert.equal(toastText(), '');
});

test('the same person adds or signs in with their email elsewhere: a removal stands and is kept again', async () => {
  for (const [before, after] of [
    ['', 'A@u.nus.edu'],
    ['A@u.nus.edu', 'A@u.nus.edu'],
  ]) {
    const W = await opened({ who: before });
    await remove(CS);
    await W.changesAccount(after);
    assert.deepEqual(rows(), [GEA, GAP, HOME]);
    await W.lands(none);
    assert.deepEqual(rows(), [GEA, GAP, HOME], 'and a list asked for while it is sent');
    assert.equal((await W.pressedFiles()).length, 1);
    await W.signals()[0].fails();
    assert.match(said(), /Couldn't remove that/, 'its failure is still said');
  }
});

for (const [what, before, after] of [
  ['another email', 'A@u.nus.edu', 'B@u.nus.edu'],
  ['a new account without an email', 'A@u.nus.edu', ''],
  ['one account without an email after another', '', ''],
])
  test(`${what} signs in elsewhere: the earlier list and card go at once and the page asks again`, async () => {
    const W = await opened({ who: before });
    await remove(CS);
    await W.signals()[0].reply(cardOf(csOff));
    await remove(HOME);
    const asked = W.waiting('/api/me/day').length;
    await W.changesAccount(after);
    assert.doesNotMatch(nowText(), /GEA1000|CS2030|Home|KR MRT/);
    assert.equal(W.waiting('/api/me/day').length, asked + 1);
    await W.signals()[1].fails();
    assert.equal(said(), '|', 'a late reply says nothing');
    assert.deepEqual(await W.pressedFiles(), []);
    await W.lands(none);
    assert.deepEqual(rows(), KEYS, 'what is shown is the new account’s own list');
  });

test('signed out elsewhere: the list and the card go at once and the page leaves', async () => {
  const W = await opened();
  await remove(CS);
  await W.changesAccount(null, '/api/auth/logout');
  assert.doesNotMatch(nowText(), /GEA1000|CS2030|Home/);
  assert.deepEqual(W.left, ['/account/?next=/app/']);
});

test('a page that is itself signing out is not sent elsewhere', async () => {
  const W = await opened();
  W.page.dom.forgetAccountHere();
  await W.changesAccount(null, '/api/auth/logout');
  assert.deepEqual(W.left, []);
});

test('when the page cannot find out who is signed in, it shows nothing of the earlier account', async () => {
  const W = await opened();
  W.holdsMe = true;
  await W.changesAccount('B@u.nus.edu');
  assert.deepEqual(rows(), KEYS, 'still asking');
  await W.waiting('/api/me')[0].fails();
  assert.doesNotMatch(nowText(), /GEA1000|CS2030|Home/);
});

test('an email after two changes at once is not taken for the same person', async () => {
  const W = await opened({ who: '' });
  W.holdsMe = true;
  await W.changesAccount(null, '/api/auth/logout');
  await W.changesAccount('B@u.nus.edu');
  for (const x of W.waiting('/api/me')) await x.reply({ email: 'B@u.nus.edu', onboarding: null });
  assert.doesNotMatch(nowText(), /GEA1000|CS2030|Home/);
});

test('what a page kept in browser storage is there when it opens again, until the browser forgets it', async () => {
  const W = await opened();
  localStorage.setItem('probe', 'kept');
  await reopen(W);
  assert.equal(localStorage.getItem('probe'), 'kept');
  assert.equal(W.storage.probe, 'kept');
  W.close();
  W.storage = {};
  await W.open();
  assert.equal(localStorage.getItem('probe'), null);
});

for (const isStorageKept of [true, false]) {
  const forget = (W) => void (isStorageKept || (W.storage = {}));
  const where = isStorageKept ? '' : ', browser storage empty';
  test(`the clock 1 h fast when the list was kept, then put right: a removed class stays off offline${where}`, async () => {
    setNow(NINE + 3_600_000);
    const W = world();
    W.skew = -3_600_000;
    await W.open();
    await W.lands(none);
    W.close();
    forget(W);
    setNow(NINE + 60_000);
    W.skew = 0;
    await W.open();
    await W.listsFail();
    assert.deepEqual(rows(), KEYS);
    await remove(CS);
    await W.signals()[0].reply(cardOf(csOff));
    await reopenOffline(W);
    assert.deepEqual(rows(), [GEA, GAP, HOME]);
  });

  test(`a removal lost with the page, the clock then put back 1 h: the kept list agrees with the live one${where}`, async () => {
    const W = await opened();
    await remove(CS);
    W.close();
    forget(W);
    setNow(NINE - 3_600_000);
    W.skew = 3_600_000;
    await W.open();
    await W.lands(none);
    assert.deepEqual(rows(), KEYS, 'the live list has it');
    await reopenOffline(W);
    assert.deepEqual(rows(), KEYS, 'and so does the kept one');
  });
}

test('“Not going” on a notification after the clock was put back still counts as the last press', async () => {
  const W = await opened();
  await remove(CS);
  await W.signals()[0].reply(cardOf(csOff));
  await undo();
  await W.signals()[1].reply(cardOf(none));
  await W.listsFail();
  setNow(NINE - 3_600_000);
  W.skew = 3_600_000;
  const clicking = W.run('notificationclick', { action: 'skipped', notification: { close() {}, data: { trip: CS } } });
  await drawn();
  await W.signals()[2].reply(cardOf(csOff));
  await clicking;
  await drawn();
  await W.listsFail();
  assert.deepEqual(rows(), [GEA, GAP, HOME]);
});

const isDayOffShown = () => /Back on campus/.test(nowText());
const backOnCampus = async (options) => {
  const W = await opened(options);
  await press('Not on campus today');
  await W.signals()[0].reply(cardOf(allAway));
  await W.lands(allAway);
  assert.equal(isDayOffShown(), true);
  await press('Back on campus');
  return W;
};

for (const [how, next] of [
  ['the requests after it fail', (W) => W.listsFail()],
  ['the requests after it are slow', () => pass(5_000)],
  ['the page is reopened offline', (W) => reopenOffline(W)],
])
  test(`“Back on campus” answered, then ${how}: the card is the server's answer, not the one kept from before`, async () => {
    const W = await backOnCampus();
    step();
    await W.signals()[1].reply(cardOf(none));
    assert.equal(isDayOffShown(), false, 'after the reply');
    await next(W);
    assert.equal(isDayOffShown(), false);
    assert.match(nowText(), /Not going/);
    assert.deepEqual(rows(), KEYS);
  });

test('a card asked for before the answer to a press and landing after it is not kept over that answer', async () => {
  const W = await opened();
  await press('Not on campus today');
  await W.signals()[0].reply(cardOf(allAway));
  await W.lands(allAway);
  await refreshed();
  const early = W.waiting('/api/me/next').at(-1);
  await press('Back on campus');
  step();
  await W.signals()[1].reply(cardOf(none));
  step();
  await early.reply(cardOf(allAway));
  await W.listsFail();
  assert.equal(isDayOffShown(), false, 'on screen');
  await reopenOffline(W);
  assert.equal(isDayOffShown(), false, 'reopened offline');
});

test('two presses whose replies cross: the later press\u2019s card stays, on screen and kept', async () => {
  const W = await opened();
  await remove(GEA);
  await remove(CS);
  const both = { ...cardOf(off([GEA, 'skipped'], [CS, 'skipped'])), label: 'Both off' };
  const [first, second] = W.signals();
  step();
  await second.reply(both);
  step();
  await first.reply({ ...cardOf(off([GEA, 'skipped'])), label: 'One off' });
  assert.match(nowText(), /Both off/, 'after both replies');
  await W.listsFail();
  assert.match(nowText(), /Both off/, 'after the lists fail');
  assert.doesNotMatch(nowText(), /One off/);
  await reopenOffline(W);
  assert.match(nowText(), /Both off/, 'reopened offline');
  assert.deepEqual(rows(), [GAP, HOME]);
});

test('a press answered with the clock put back since the card was asked for: its answer is the one kept', async () => {
  const W = await backOnCampus();
  setNow(Date.now() - 10_000);
  await W.signals()[1].reply(cardOf(none));
  await W.listsFail();
  await reopenOffline(W);
  assert.equal(isDayOffShown(), false);
});

test('an answer to a press that lands after the account changed is not kept', async () => {
  const W = await backOnCampus();
  await W.changesAccount('B@u.nus.edu');
  await W.signals()[1].reply({ ...cardOf(none), label: 'of A' });
  assert.equal(await W.kept('/api/me/next'), undefined);
  assert.doesNotMatch(nowText(), /of A/);
});

test('a trip planned for later stays on the card when the requests after it fail, and when reopened offline', async () => {
  const W = await opened();
  const { places } = cardOf(none);
  const chip = [...document.querySelectorAll('.app-chips button')].find((x) => x.textContent === places[0].label);
  chip.click();
  await drawn();
  await W.waiting('/api/me/next')
    .at(-1)
    .reply({ ...cardOf(none), label: 'Go home' });
  document.getElementById('go-later').click();
  await drawn();
  document.querySelector('.go-later-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await drawn();
  step();
  await W.waiting('/api/me/once')[0].reply({ ...cardOf(allAway), label: 'Planned for later' });
  assert.match(nowText(), /Planned for later/);
  await W.listsFail();
  assert.match(nowText(), /Planned for later/, 'after the requests fail');
  await reopenOffline(W);
  assert.match(nowText(), /Planned for later/, 'reopened offline');
});

test('a trip planned for later while the place is still being found is not sent for the account the page has moved to since', async () => {
  const W = await opened();
  const chip = [...document.querySelectorAll('.app-chips button')].find((x) => x.textContent === cardOf(none).places[0].label);
  chip.click();
  await drawn();
  await W.waiting('/api/me/next').at(-1).reply(cardOf(none));
  const place = fakePlace();
  place.install();
  document.getElementById('go-later').click();
  await drawn();
  document.querySelector('.go-later-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await drawn();
  assert.deepEqual([place.asked.length, W.waiting('/api/me/once').length], [1, 0], 'the place is being found');
  await W.changesAccount('B@u.nus.edu');
  await pass(200);
  await drawn();
  assert.deepEqual(W.waiting('/api/me/once'), []);
});

async function putBackThenDayOffAndBack() {
  const W = await opened();
  await remove(CS);
  await W.signals()[0].reply(cardOf(csOff));
  await W.listsFail();
  await undo();
  await W.signals()[1].reply(cardOf(none));
  await W.listsFail();
  assert.deepEqual(rows(), KEYS);
  await press('Not on campus today');
  await W.signals()[2].reply(cardOf(allAway));
  step();
  await press('Back on campus');
  assert.deepEqual(rows(), KEYS, 'as pressed');
  return W;
}

test('a class put back, then a day off and back: the empty list of the day off takes no class away', async () => {
  const W = await putBackThenDayOffAndBack();
  await W.lands(allAway);
  assert.deepEqual(rows(), KEYS);
  await W.signals()[3].reply(cardOf(none));
  await W.listsFail();
  assert.deepEqual(rows(), KEYS, 'with the lists after it failing');
  await reopenOffline(W);
  assert.deepEqual(rows(), KEYS, 'reopened offline');
});

test('a class put back and then taken off on the phone, after a day off here was over, goes with the next list', async () => {
  const W = await putBackThenDayOffAndBack();
  await W.signals()[3].reply(cardOf(none));
  await W.lands(csOff);
  assert.deepEqual(rows(), [GEA, GAP, HOME]);
});

test('an Undo that fails after “Not going” on a notification took the class off again: nothing is said', async () => {
  const W = await opened();
  await remove(CS);
  await W.signals()[0].reply(cardOf(csOff));
  await W.lands(csOff);
  await undo();
  const tapped = W.run('notificationclick', { action: 'skipped', notification: { close() {}, data: { trip: CS } } });
  await drawn();
  await W.signals()[2].reply(cardOf(csOff));
  await tapped;
  await drawn();
  await W.signals()[1].fails();
  assert.deepEqual(rows(), [GEA, GAP, HOME]);
  assert.doesNotMatch(said(), /Couldn't/);
});

for (const isOnFavourite of [true, false])
  test(`“Not going” on a notification ${isOnFavourite ? 'with a favourite on screen, then back to the plan' : 'with the plan on screen'}: its card goes at once`, async () => {
    const W = await opened();
    const chips = () => [...document.querySelectorAll('.app-chips button')];
    const choose = async (i) => {
      chips()[i].click();
      await drawn();
    };
    if (isOnFavourite) await choose(1);
    const tapped = W.run('notificationclick', { action: 'skipped', notification: { close() {}, data: { trip: GEA } } });
    await drawn();
    await W.signals()[0].reply(cardOf(off([GEA, 'skipped'])));
    await tapped;
    await drawn();
    if (isOnFavourite) await choose(0);
    assert.ok(!buttons().some((x) => x.textContent === 'Not going'));
    assert.deepEqual(rows(), [GAP, CS, HOME]);
  });

for (const lang of ['en', 'zh'])
  test(`a removal lost with the page yesterday, opened offline today: nothing is said of today (${lang})`, async () => {
    const W = await opened({ lang });
    await remove(GEA);
    W.close();
    setNow(Date.now() + 23 * 3_600_000);
    W.offline = true;
    await W.open({ lang });
    await pass(5_000);
    assert.doesNotMatch(nowText(), /removed from today|已从今天移除/);
    assert.match(nowText(), lang === 'zh' ? /这里保存的上次更新不是今天的/ : /The last update saved here is from another day/);
    useLang('en');
  });

for (const [lang, words] of [
  ['en', 'No more classes today'],
  ['zh', '今天没有更多课了'],
])
  test(`a day off here, back on the phone, then each class taken off here: “${words}”, not a day off`, async () => {
    const W = await opened({ lang });
    await press('Not on campus today');
    await W.signals()[0].reply(cardOf(allAway));
    await W.lands(allAway);
    await refreshed();
    await W.lands(none);
    for (const k of KEYS) await remove(k);
    await reopenOffline(W, { lang });
    assert.equal(document.querySelector('#tab-now .offline-plan .big').textContent, words);
    useLang('en');
  });

test('the clock put back 10 s: an answer the account page asked for is still kept', async () => {
  const W = await opened();
  await refreshed();
  await W.lands(none);
  setNow(Date.now() - 10_000);
  const asked = W.fetch('/api/me/day', { method: 'GET', headers: { 'accept-language': 'en' } });
  await drawn();
  await W.waiting('/api/me/day').at(-1).reply({ list: 'newest' });
  await asked;
  assert.equal((await W.kept('/api/me/day')).list, 'newest');
});

const lateEvening = async (state = none) => {
  setNow(Date.parse('2026-08-27T16:00:00Z') - 60_000);
  const W = world();
  await W.open();
  await W.lands(state);
  return W;
};

test('a page left open past midnight: yesterday’s list and card take no presses, and the next list does', async () => {
  const W = await lateEvening();
  assert.deepEqual(rows(), KEYS);
  await pass(65_000);
  assert.match(nowText(), /Home/, 'the list is still there to read');
  assert.deepEqual(rows(), [], 'with no ×');
  assert.deepEqual(
    buttons().filter((x) => /Not going|Not on campus|Back on campus|^Undo /.test(x.textContent)),
    [],
  );
  await refreshed();
  await W.lands(none);
  assert.deepEqual(rows(), KEYS);
  await remove(HOME);
  assert.deepEqual(
    W.signals().map((x) => x.body),
    [{ kind: 'skipped', trip: HOME }],
  );
});

test('an × or a card’s button pressed just past midnight, before the page is drawn again, sends nothing', async () => {
  for (const pressed of [() => remove(HOME), () => press('Not on campus today')]) {
    const W = await lateEvening();
    setNow(Date.now() + 61_000);
    await pressed();
    assert.deepEqual(W.signals(), []);
    assert.doesNotMatch(said(), /removed|Couldn't/);
    assert.ok(W.waiting('/api/me/day').length, 'it asks for the new day instead');
    W.close();
  }
});

test('Undo is not offered past midnight, and pressed just past it sends nothing', async () => {
  const W = await lateEvening();
  await remove(HOME);
  await W.signals()[0].reply(cardOf(off([HOME, 'skipped'])));
  const button = document.querySelector('.undo-today');
  setNow(Date.now() + 61_000);
  button.click();
  await drawn();
  assert.equal(W.signals().length, 1);
  assert.equal(document.querySelector('.undo-today'), null);
});

test('Undo goes at midnight by itself', async () => {
  const W = await lateEvening();
  await pass(50_000);
  await remove(HOME);
  await W.signals()[0].reply(cardOf(off([HOME, 'skipped'])));
  assert.ok(document.querySelector('.undo-today'));
  await pass(12_000);
  assert.equal(document.querySelector('.undo-today'), null);
});

test('yesterday’s card on a list that is already old also loses its buttons at midnight', async () => {
  const W = await lateEvening();
  const card = cardOf(none, W.serverNow());
  await refreshed();
  await W.waiting('/api/me/next')
    .at(-1)
    .reply({ ...card, card: { ...card.card, staleAt: new Date(W.serverNow() + 1_000).toISOString() } });
  await W.waiting('/api/me/day').at(-1).fails();
  await pass(5_000);
  assert.ok(buttons().some((x) => x.textContent === 'Not going'));
  await pass(65_000);
  assert.ok(!buttons().some((x) => x.textContent === 'Not going'));
});

test('two answers for one path landing together: the one kept is the one asked for last', async () => {
  const W = world();
  const ask = () => W.fetch('/api/me/day', { headers: { 'accept-language': 'en' } });
  const asked = [ask()];
  await drawn();
  step();
  asked.push(ask());
  await drawn();
  const [first, second] = W.waiting('/api/me/day');
  second.reply({ list: 'newer' });
  first.reply({ list: 'older' });
  await Promise.all(asked);
  await drawn();
  assert.equal((await W.kept('/api/me/day')).list, 'newer');
});

const FORGETS = [
  ['signing out', 'POST', '/api/auth/logout', () => new Response('{}')],
  ['signing out with no connection', 'POST', '/api/auth/logout', null],
  ['signing in with a code', 'POST', '/api/auth/code', () => new Response('{}')],
  ['a wrong code', 'POST', '/api/auth/code', () => new Response('{}', { status: 400 })],
  ['starting without an email', 'POST', '/api/auth/anon/web', () => new Response('{}', { status: 201 })],
  [
    'the emailed link',
    'POST',
    '/auth/verify',
    () => Object.defineProperties(new Response('{}'), { type: { value: 'opaqueredirect' }, ok: { value: false } }),
  ],
  ['signing out everywhere', 'DELETE', '/api/me/sessions', () => new Response('{}')],
  ['deleting the account', 'DELETE', '/api/me', () => new Response('{}')],
];
const REFUSED = () => new Response('{"otherAccount":true}', { status: 412 });
for (const [what, named, answer, isKept] of [
  ['refused from a page the browser has left', 'of someone else', REFUSED, true],
  ['taken from a page that names another account than the one kept here', 'of someone else', () => new Response('{}'), false],
  ['refused from a page of the account kept here', 'of A@u.nus.edu', REFUSED, false],
])
  test(`signing out, ${what}: what is kept ${isKept ? 'stays' : 'goes'}`, async () => {
    setNow(NINE);
    const W = world();
    W.isTagged = true;
    await W.open();
    await W.lands(off());
    await remove(CS);
    await W.signals()[0].reply(cardOf(csOff));
    await W.lands(csOff);
    W.holdsMe = true;
    const res = W.fetch('/api/auth/logout', { method: 'POST', body: '{}', headers: { 'x-terminus-account': named } });
    await drawn();
    await W.waiting('/api/auth/logout')[0].reply(answer());
    await res;
    await drawn();
    assert.equal((await W.pressedFiles()).length, isKept ? 1 : 0);
    assert.equal(Boolean(await W.kept('/api/me/day')), isKept);
  });

test('while a sign-out that names another account than the one kept here is on its way, nothing kept answers a read', async () => {
  setNow(NINE);
  const W = world();
  W.isTagged = true;
  await W.open();
  await W.lands(off());
  W.holdsMe = true;
  const offline = async () => {
    const read = W.fetch('/api/me/day', { headers: { 'accept-language': 'en' } }).then(
      (res) => res.json(),
      () => null,
    );
    await drawn();
    await W.waiting('/api/me/day').at(-1).fails();
    return read;
  };
  assert.ok(await offline(), 'kept');
  const out = W.fetch('/api/auth/logout', { method: 'POST', body: '{}', headers: { 'x-terminus-account': 'of someone else' } });
  await drawn();
  assert.equal(await offline(), null);
  await W.waiting('/api/auth/logout')[0].reply(REFUSED());
  await out;
  assert.ok(await offline(), 'kept again once it was refused');
});

for (const [what, method, path, answer] of FORGETS)
  test(`${what}: no answer or press stays kept, nor does a late reply keep one`, async () => {
    const W = await opened();
    await remove(CS);
    await W.signals()[0].reply(cardOf(csOff));
    await W.lands(csOff);
    await remove(GEA);
    assert.equal((await W.pressedFiles()).length, 2);
    W.holdsMe = true;
    W.offline = answer === null;
    const res = W.fetch(path, { method, body: method === 'POST' ? '{}' : undefined }).catch(() => {});
    await drawn();
    await W.waiting(path)[0]?.reply(answer());
    await res;
    await drawn();
    assert.equal(W.stores.get('data-v3')?.kept.size ?? 0, 0);
    await W.signals()[1].reply(cardOf(off([GEA, 'skipped'])));
    await pass(200);
    assert.deepEqual(await W.pressedFiles(), []);
  });
