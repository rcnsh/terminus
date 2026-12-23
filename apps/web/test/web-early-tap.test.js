import test from 'node:test';
import assert from 'node:assert/strict';
import NEW_PROFILE from '../../../fixtures/setup/profile.json' with { type: 'json' };
import { $, CARD, DAY, PROFILE, cardText, drawn, fakePlace, fixAt, openApp, passWait } from './_app.mjs';
import { pass } from './_clock.mjs';

const ME = { email: 'a@u.nus.edu', onboarding: null };
const SIGN_IN = '/account/?next=/app/';
const SHARE = 'https://nusmods.com/timetable/sem-1/share?CS2030S=LAB:14';
const STOP = { stop: { code: 'COM3', name: 'COM3' }, walkS: 60, available: true, board: [] };
const here = () => fakePlace({ kept: fixAt(1.29) });
const shownTabs = () => [...document.querySelectorAll('main')].filter((x) => !x.hidden).map((x) => x.id);
const paths = (app) => app.asked.map(({ path }) => path);
const count = (app, path) => paths(app).filter((x) => x === path).length;
const meOf = (app) => app.asked.find(({ path }) => path === '/api/me');

const openHeld = (options = {}) => openApp({ place: here(), held: ['/api/me'], ...options });
const refuse = (one) => one.answer({ error: 'sign in first' }, { status: 401 });

function watchLeaving(t, { forgetting = false } = {}) {
  const went = [];
  t.mock.method(location, 'replace', (to) => went.push(to));
  if (forgetting) navigator.serviceWorker.getRegistration = () => new Promise(() => {});
  return went;
}

for (const tab of ['nearby', 'buses', 'map', 'settings'])
  test(`${tab} tapped before /api/me answers is shown at once, and stays when it does`, async () => {
    const app = await openHeld();
    assert.equal(meOf(app).done, false);
    await app.go(tab);
    assert.deepEqual(shownTabs(), [`tab-${tab}`]);
    assert.equal(document.body.classList.contains(`on-${tab}`), true);
    await meOf(app).answer(ME);
    assert.deepEqual(shownTabs(), [`tab-${tab}`]);
    assert.equal(count(app, '/api/me'), 1);
  });

test('the bar works while the kept card is still being read', async () => {
  const opened = openHeld({ keptNext: CARD, keptDay: DAY, keptAfterMs: 400 });
  await pass(60);
  assert.deepEqual(shownTabs(), ['tab-now']);
  location.hash = '#nearby';
  dispatchEvent(new Event('hashchange'));
  await pass(90);
  assert.deepEqual(shownTabs(), ['tab-nearby']);
  await opened;
});

test('a tab tapped early and left for Now again: the card is asked for once more, as on any return', async () => {
  const app = await openHeld();
  assert.equal(app.next().length, 1);
  await app.go('settings');
  await app.go('now');
  assert.deepEqual(shownTabs(), ['tab-now']);
  assert.equal(app.next().length, 2);
  await app.next()[1].answer(CARD);
  assert.ok(cardText());
});

for (const hash of ['', '#nearby', '#buses', '#map', '#settings'])
  test(`opened at ${hash || 'Now'} with no tap, nothing but the card, the day and /api/me is asked for before /api/me answers`, async () => {
    const app = await openHeld({ hash });
    await pass(1_000);
    assert.deepEqual(paths(app).sort(), ['/api/me', '/api/me/day', '/api/me/next']);
    await meOf(app).answer(ME);
    assert.deepEqual(shownTabs(), [`tab-${hash.slice(1) || 'now'}`]);
    if (hash === '#nearby') assert.equal(app.nearby().length, 1);
  });

for (const tab of ['nearby', 'buses', 'map', 'settings'])
  test(`signed out after ${tab} was tapped: off to sign in, and no request or drawing for the tab after that`, async (t) => {
    const app = await openHeld({ held: ['/api/me', '/api/me/profile'] });
    const went = watchLeaving(t, { forgetting: true });
    await app.go(tab);
    const before = app.asked.length;
    assert.equal(count(app, '/api/me/profile'), tab === 'buses' ? 1 : 0);
    await refuse(meOf(app));
    const drawnThen = $('#root').innerHTML;
    for (const one of app.nearby()) await one.answer({ stops: [STOP] });
    await app.go(tab === 'nearby' ? 'buses' : 'nearby');
    await pass(1_500);
    assert.equal(app.asked.length, before);
    assert.equal($('#root').innerHTML, drawnThen);
    assert.deepEqual(went, []);
    await pass(500);
    assert.deepEqual(went, [SIGN_IN]);
  });

test('signed out while a tapped Nearby still looks for the place: it never asks', async (t) => {
  const place = fakePlace();
  const app = await openHeld({ place });
  watchLeaving(t, { forgetting: true });
  location.hash = '#nearby';
  dispatchEvent(new Event('hashchange'));
  await pass(100);
  await refuse(meOf(app));
  await place.arrives(fixAt(1.29));
  await pass(1_500);
  assert.equal(app.nearby().length, 0);
});

test('signed out with a tab half way through its fade: the tab does not open', async (t) => {
  const app = await openHeld();
  watchLeaving(t, { forgetting: true });
  location.hash = '#nearby';
  dispatchEvent(new Event('hashchange'));
  await refuse(meOf(app));
  await pass(200);
  assert.deepEqual(shownTabs(), ['tab-now']);
  assert.equal(app.nearby().length, 0);
});

test('Settings tapped before /api/me answers shares its one request, and asks for the profile only once it knows who it is', async () => {
  const app = await openHeld({ held: ['/api/me', '/api/me/profile'] });
  await app.go('settings');
  assert.ok($('#tab-settings .settings.skeleton'));
  assert.equal(count(app, '/api/me/profile'), 0);
  await meOf(app).answer(ME);
  assert.deepEqual([count(app, '/api/me'), count(app, '/api/me/profile')], [1, 1]);
});

test('a shared timetable link opens Settings, and is offered there, whenever /api/me answers', async () => {
  const app = await openHeld({ search: `?text=${encodeURIComponent(SHARE)}`, profile: { version: 1, ...NEW_PROFILE } });
  assert.equal(location.hash, '#settings');
  assert.equal(location.search, '');
  assert.deepEqual(shownTabs(), ['tab-settings']);
  await meOf(app).answer(ME);
  await app.asked.find(({ path }) => path === '/api/campus').answer({ stops: [], residences: [], destinations: [] });
  await drawn();
  assert.ok($('#tab-settings .settings:not(.skeleton)'));
  assert.ok([...document.querySelectorAll('#tab-settings input')].some((x) => x.value === SHARE));
});

test('a shared link with nobody signed in: off to sign in, as ever', async (t) => {
  const app = await openHeld({ search: `?url=${encodeURIComponent(SHARE)}` });
  const went = watchLeaving(t);
  await refuse(meOf(app));
  await pass(2_000);
  assert.deepEqual(went, [SIGN_IN]);
  assert.equal(count(app, '/api/me/profile'), 0);
});

test('Stops tapped early still keeps how many stops are pinned, for the next opening', async () => {
  const app = await openHeld({ profile: { ...PROFILE, pinnedStops: ['COM3', 'YIH'] } });
  await app.go('buses');
  await meOf(app).answer(ME);
  assert.deepEqual(JSON.parse(localStorage.getItem('pinned-count')), { account: ME.email, n: 2 });
});

test('/api/me answering long after the card: the map is still fetched ahead, ten seconds later', async () => {
  const app = await openHeld({ place: fakePlace({ state: 'denied' }), controlled: true, connection: { type: 'wifi' } });
  await app.day()[0].answer(DAY);
  await app.next()[0].answer(CARD);
  await passWait(10_000);
  assert.deepEqual(app.told, []);
  await meOf(app).answer(ME);
  await passWait(10_000);
  assert.deepEqual(app.told, ['keep-map']);
});
