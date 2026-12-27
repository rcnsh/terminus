import test from 'node:test';
import assert from 'node:assert/strict';
import SETUP from '../../../fixtures/setup/profile.json' with { type: 'json' };
import { CAMPUS } from './_campus.mjs';
import { NINE, drawn, setNow } from './_app.mjs';
import { settle } from './_dom.mjs';
import { KEYS, ORIGIN, cardOf, listOf, nowText, off, opened, refreshed, remove, reopen, rows, said, sgt, world } from './_world.mjs';

const [GEA, GAP, CS, HOME] = KEYS;
const none = off();
const A = 'A@u.nus.edu';
const B = 'B@u.nus.edu';
test.afterEach(() => setNow(NINE));

const answerAll = async (W, state = none) => {
  for (let i = 0; i < 3; i++)
    for (const x of W.net.filter((y) => !y.done && y.method === 'GET' && y.path !== '/api/me'))
      await x.reply(x.path === '/api/me/day' ? listOf(state, sgt(W.serverNow())) : cardOf(state, W.serverNow()));
};
const whoFails = async (W) => {
  for (let i = 0; i < 4; i++) for (const x of W.waiting('/api/me')) await x.fails();
};
const markIn = async (W) => (await W.caches.match(`${ORIGIN}/whose`)).text();

test('two failed looks at who is signed in: a press of the account between is not carried to the first one', async () => {
  const W = await opened();
  W.holdsMe = true;
  await W.changesAccount(B);
  await whoFails(W);
  await answerAll(W);
  assert.deepEqual(rows(), KEYS, 'the list of the account between');
  await remove(CS);
  assert.deepEqual(await W.pressedFiles(), [], 'nothing is kept until the page knows');
  W.holdsMe = false;
  await W.changesAccount(A);
  await answerAll(W);
  assert.deepEqual(await W.pressedFiles(), []);
  assert.deepEqual(rows(), KEYS);
});

test('a refresh while the page works out a second change: a press of the account between, and its answer, are not the last one’s', async () => {
  const W = await opened();
  W.holdsMe = true;
  await W.changesAccount(B);
  await whoFails(W);
  await answerAll(W);
  await remove(CS);
  await W.changesAccount('C@u.nus.edu');
  await refreshed();
  await W.waiting('/api/me').at(-1).reply(W.me());
  for (const x of W.waiting('/api/me')) await x.reply(W.me());
  await answerAll(W);
  assert.deepEqual(await W.pressedFiles(), []);
  assert.deepEqual(rows(), KEYS);
  await W.signals()[0].reply(cardOf(off([GEA, 'skipped'])));
  await W.listsFail();
  assert.match(nowText(), /To GEA1000/);
});

test('Settings opened while the page works out a second change: it is the last account’s', async () => {
  const W = await opened();
  W.holdsMe = true;
  await W.changesAccount(B);
  await whoFails(W);
  await answerAll(W);
  await W.changesAccount('C@u.nus.edu');
  W.profile = profileOf('Pool of C');
  await W.opensSettings(CAMPUS);
  await W.waiting('/api/me').at(-1).reply(W.me());
  await settle(40);
  assert.match(settingsText(), /Pool of C/);
  assert.match(settingsText(), /C@u\.nus\.edu/);
});

test('a press made before the page knows who is signed in is kept once it does', async () => {
  const W = await opened();
  W.holdsMe = true;
  await W.changesAccount(B);
  await W.waiting('/api/me')[0].fails();
  await answerAll(W);
  await remove(CS);
  assert.deepEqual(await W.pressedFiles(), []);
  await W.waiting('/api/me')[0].reply(W.me());
  const [one, ...more] = await W.pressedFiles();
  assert.deepEqual([one.keys, one.whose, more.length], [[CS], await markIn(W), 0]);
  W.offline = true;
  await reopen(W);
  assert.deepEqual(rows(), [GEA, GAP, HOME]);
});

test('the account changes and changes back before the page knows: a press made between is dropped, one from before stands', async () => {
  const W = await opened();
  await remove(HOME);
  W.holdsMe = true;
  await W.changesAccount(B);
  await remove(CS);
  await W.changesAccount(A);
  for (const x of W.waiting('/api/me')) await x.reply({ email: A, onboarding: null });
  assert.deepEqual(rows(), [GEA, GAP, CS]);
  assert.deepEqual(
    (await W.pressedFiles()).map((x) => x.keys),
    [[HOME]],
  );
});

test('a page that never heard of the change keeps no press for the new account, and looks again', async () => {
  const W = await opened();
  await W.changesAccount(B, '/api/auth/code', { isHeard: false });
  assert.deepEqual(rows(), KEYS);
  await remove(CS);
  await drawn();
  assert.deepEqual(await W.pressedFiles(), []);
  assert.doesNotMatch(nowText(), /GEA1000|CS2030|Home/, 'the earlier account’s list goes');
  await W.lands(none);
  assert.deepEqual(rows(), KEYS);
});

test('a page of an account without an email that missed the change does not take an email for the same person', async () => {
  const W = await opened({ who: '' });
  await W.changesAccount(B, '/api/auth/code', { isHeard: false });
  await remove(CS);
  await drawn();
  assert.deepEqual(await W.pressedFiles(), []);
  assert.doesNotMatch(nowText(), /GEA1000|CS2030|Home/);
});

for (const [before, after] of [
  [A, B],
  ['', B],
  [A, ''],
])
  test(`the server names someone else and no change was seen (${before || 'no email'}, then ${after || 'no email'}): nothing kept is used`, async () => {
    const W = await opened({ who: before });
    await remove(CS);
    W.close();
    W.who = after;
    await W.open();
    assert.deepEqual(await W.pressedFiles(), []);
    await W.listsFail();
    assert.doesNotMatch(nowText(), /GEA1000|CS2030|Home/);
    await refreshed();
    await W.lands(none);
    assert.deepEqual(rows(), KEYS);
  });

test('answers and presses kept under another account’s mark are not read when the page opens', async () => {
  const W = await opened();
  await remove(CS);
  W.close();
  await W.stores.get('state-v1').put(`${ORIGIN}/whose`, new Response('another'));
  W.offline = true;
  await W.open();
  assert.doesNotMatch(nowText(), /GEA1000|CS2030|Home/);
  assert.deepEqual(rows(), []);
  assert.deepEqual(await W.pressedFiles(), []);
});

const A_CLASS = /GEA1000|CS2030|Home/;
for (const [what, path, who] of [
  ['signed out', '/api/auth/logout', null],
  ['another account signed in', '/api/auth/code', B],
])
  test(`storage is full and ${what}: the app opened again shows nothing of the earlier account`, async () => {
    const W = await opened();
    await remove(CS);
    await refreshed();
    await answerAll(W);
    W.fillsStorage();
    await W.changesAccount(who, path, { isHeard: false });
    assert.deepEqual(await W.pressedFiles(), []);
    await reopen(W);
    assert.doesNotMatch(nowText(), A_CLASS);
    assert.deepEqual(W.left, who ? [] : ['/account/?next=/app/']);
    await W.listsFail();
    assert.doesNotMatch(nowText(), A_CLASS);
  });

test('storage is full and another account signs in with the app open: its list and presses are its own', async () => {
  const W = await opened();
  await remove(CS);
  W.fillsStorage();
  await W.changesAccount(B);
  assert.doesNotMatch(nowText(), A_CLASS);
  await W.lands(none);
  assert.deepEqual(rows(), KEYS);
  await remove(HOME);
  await W.signals()
    .at(-1)
    .reply(cardOf(off([HOME, 'skipped'])));
  await W.listsFail();
  assert.deepEqual(rows(), [GEA, GAP, CS]);
  assert.deepEqual(await W.pressedFiles(), []);
});

test('storage is full before the first opening: the list, the card and a press all work', async () => {
  setNow(NINE);
  const W = world();
  W.fillsStorage();
  await W.open();
  await W.lands(none);
  assert.deepEqual(rows(), KEYS);
  await remove(CS);
  await W.signals()[0].reply(cardOf(off([CS, 'skipped'])));
  await W.lands(off([CS, 'skipped']));
  assert.deepEqual(rows(), [GEA, GAP, HOME]);
});

test('the same person, slow to be known, a removal on its way that fails: it is said', async () => {
  const W = await opened();
  await remove(CS);
  W.holdsMe = true;
  await W.changesAccount(A);
  await W.waiting('/api/me').at(-1).fails();
  await W.lands(none);
  await W.signals()[0].fails();
  assert.ok(rows().includes(CS));
  assert.match(said(), /Couldn't remove that/);
  await W.waiting('/api/me').at(-1).reply(W.me());
  assert.match(said(), /Couldn't remove that/, 'and stays, for the same person');
});

test('the same person, slow to be known, a removal on its way that is taken: the page asks for a list without the class', async () => {
  const W = await opened();
  await remove(CS);
  W.holdsMe = true;
  await W.changesAccount(A);
  await W.waiting('/api/me').at(-1).fails();
  await W.lands(none);
  assert.ok(rows().includes(CS));
  await W.signals()[0].reply(cardOf(off([CS, 'skipped'])));
  await W.lands(off([CS, 'skipped']));
  assert.deepEqual(rows(), [GEA, GAP, HOME]);
});

test('a failure said before the page knew who is signed in goes when it is someone else', async () => {
  const W = await opened();
  await remove(CS);
  W.holdsMe = true;
  await W.changesAccount(B);
  await W.waiting('/api/me').at(-1).fails();
  await W.lands(none);
  await W.signals()[0].fails();
  assert.match(said(), /Couldn't remove that/);
  await W.waiting('/api/me').at(-1).reply(W.me());
  assert.doesNotMatch(said(), /Couldn't/);
});

const profileOf = (label) => ({ version: 1, ...SETUP, lang: 'en', places: [{ key: 'one', label, to: 'UTOWN' }] });
const withSettings = async () => {
  setNow(NINE);
  const W = world();
  W.profile = profileOf('Gym of A');
  await W.open();
  await W.lands(none);
  await W.opensSettings(CAMPUS);
  assert.match(settingsText(), /Gym of A/);
  assert.match(settingsText(), /A@u\.nus\.edu/);
  return W;
};
const settingsText = () => document.getElementById('tab-settings').textContent;
test('another account signs in elsewhere with Settings open: the earlier one’s timetable and favourites go, also when its profile fails', async () => {
  const W = await withSettings();
  W.holdsProfile = true;
  await W.changesAccount(B);
  assert.doesNotMatch(settingsText(), /Gym of A|A@u\.nus\.edu/);
  for (const x of W.waiting('/api/me/profile')) await x.fails();
  await settle(40);
  assert.doesNotMatch(settingsText(), /Gym of A|A@u\.nus\.edu/);
  assert.match(settingsText(), /Settings need a connection/);
});

test('an account that cannot be told with Settings open: nothing of the earlier one stays', async () => {
  const W = await withSettings();
  W.holdsMe = true;
  await W.changesAccount(B);
  await whoFails(W);
  await settle(40);
  assert.doesNotMatch(settingsText(), /Gym of A|A@u\.nus\.edu/);
});

test('another account signs in elsewhere with Settings open: its own favourites are shown, and a late answer about the earlier one is not', async () => {
  const W = await withSettings();
  W.holdsProfile = true;
  document.dispatchEvent(new Event('visibilitychange'));
  await settle(20);
  const [late] = W.waiting('/api/me/profile');
  await W.changesAccount(B);
  for (const x of W.waiting('/api/me/profile').filter((y) => y !== late)) await x.reply(profileOf('Pool of B'));
  await settle(40);
  await late.reply(profileOf('Gym of A'));
  await settle(20);
  assert.match(settingsText(), /Pool of B/);
  assert.match(settingsText(), /B@u\.nus\.edu/);
  assert.doesNotMatch(settingsText(), /Gym of A|A@u\.nus\.edu/);
});

const saves = (W) => W.net.filter((x) => x.path === '/api/me/profile' && x.method === 'PUT');
const dropsPlaces = async (W) => {
  const { edit } = await W.page.load('account/profile.js');
  edit((p) => void (p.places = []));
  await drawn();
};
const profileFails = async (W) => {
  for (let i = 0; i < 4; i++) for (const x of W.waiting('/api/me/profile')) await x.fails();
  await drawn();
};

for (const [name, who] of [
  ['the same person', A],
  ['someone else', B],
])
  test(`a Settings save that fails while the page asks who is signed in is said, and ${who === A ? 'stays' : 'goes'} when it is ${name}`, async () => {
    const W = await withSettings();
    W.holdsProfile = true;
    await dropsPlaces(W);
    W.holdsMe = true;
    await W.changesAccount(who);
    await W.waiting('/api/me').at(-1).fails();
    await profileFails(W);
    assert.match(said(), /Not saved\. Check your connection/);
    await W.waiting('/api/me').at(-1).reply(W.me());
    if (who === A) assert.match(said(), /Not saved/);
    else assert.doesNotMatch(said(), /Not saved/);
  });

test('a Settings save of the earlier account that fails once another is known is not said', async () => {
  const W = await withSettings();
  W.holdsProfile = true;
  await dropsPlaces(W);
  await W.changesAccount(B);
  await profileFails(W);
  assert.doesNotMatch(said(), /Not saved/);
});

for (const [name, who] of [
  ['the same person', A],
  ['someone else', B],
])
  test(`a change in Settings while the page asks who is signed in: ${who === A ? 'sent once it is' : 'never sent, nor said, when it is'} ${name}`, async () => {
    const W = await withSettings();
    W.holdsProfile = true;
    W.holdsMe = true;
    await W.changesAccount(who);
    await dropsPlaces(W);
    assert.equal(saves(W).length, 0);
    await W.waiting('/api/me').at(-1).reply(W.me());
    await drawn();
    assert.equal(saves(W).length, who === A ? 1 : 0);
    assert.doesNotMatch(said(), /Not saved/);
  });

test('a language chosen by the earlier account that fails to save once another is known is not said', async () => {
  const W = await withSettings();
  W.holdsProfile = true;
  document.querySelector('#tab-settings input[name="lang"][value="zh"]').click();
  await drawn();
  assert.equal(saves(W).length, 1);
  await W.changesAccount(B);
  await profileFails(W);
  assert.doesNotMatch(said(), /Not saved/);
});

const REFUSED = new Response(JSON.stringify({ error: 'nothing was changed', otherAccount: true }), { status: 412 });
const openedTagged = async () => {
  setNow(NINE);
  const W = world();
  W.isTagged = true;
  await W.open();
  await W.lands(off());
  return W;
};

test('a press on a page the browser has left without it hearing: refused, and the page becomes the account the browser is on', async () => {
  const W = await openedTagged();
  W.who = B;
  await remove(CS);
  const [press] = W.signals();
  assert.equal(press.account, `of ${A}`);
  await press.reply(REFUSED.clone());
  await answerAll(W);
  assert.deepEqual(rows(), KEYS, 'the list of the account it is on now');
  assert.deepEqual(await W.pressedFiles(), []);
  await remove(GEA);
  assert.equal(W.signals().at(-1).account, `of ${B}`);
});

test('another tab shows the browser on another account: the page asks who is signed in and becomes that account', async () => {
  const W = await openedTagged();
  assert.equal(localStorage.getItem('terminus.account'), `of ${A}+`);
  const asks = () => W.net.filter((x) => x.path === '/api/me/next').length;
  const before = asks();
  window.dispatchEvent(Object.assign(new Event('storage'), { key: 'terminus.account', newValue: `of ${A}+` }));
  await drawn();
  assert.equal(asks(), before, 'the same account asks nothing');
  W.who = B;
  window.dispatchEvent(Object.assign(new Event('storage'), { key: 'terminus.account', newValue: `of ${B}+` }));
  await drawn();
  await answerAll(W);
  await remove(GEA);
  assert.equal(W.signals().at(-1).account, `of ${B}`);
  assert.equal(localStorage.getItem('terminus.account'), `of ${B}+`);
});

test('a press on the kept card before the page has heard who is signed in goes at once, in the name of the account the card was kept for', async () => {
  const W = await openedTagged();
  W.holdsMe = true;
  await reopen(W);
  assert.deepEqual(rows(), KEYS);
  await remove(CS);
  assert.deepEqual(
    W.signals().map((x) => x.account),
    [`of ${A}`],
  );
});
