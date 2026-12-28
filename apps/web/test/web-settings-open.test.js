import test from 'node:test';
import assert from 'node:assert/strict';
import SETUP from '../../../fixtures/setup/profile.json' with { type: 'json' };
import { CAMPUS } from './_campus.mjs';
import { $, drawn, fakePlace, openApp } from './_app.mjs';
import { pass } from './_clock.mjs';

const HELD = { version: 1, ...SETUP, lang: 'en', places: [{ key: 'gym', label: 'Gym', to: 'UTOWN' }] };
const ELSEWHERE = { ...HELD, version: 2, places: [{ key: 'lab', label: 'Lab', to: 'COM3' }] };
const PROFILE_PATH = '/api/me/profile';
const asks = (app, path) => app.asked.filter((x) => x.path === path && x.method === 'GET');
const rows = () => $('#tab-settings .settings:not(.skeleton)');
const favourites = () => $('#tab-settings .set-item[data-page="favourites"]').textContent;

async function open(tab) {
  const app = await openApp({ place: fakePlace({ state: 'denied' }), held: [PROFILE_PATH] });
  if (tab) await app.go(tab);
  return app;
}

async function campusKnown(app) {
  for (const one of asks(app, '/api/campus')) if (!one.done) await one.answer(CAMPUS);
}

async function openAfterStops() {
  const app = await open('buses');
  await campusKnown(app);
  await asks(app, PROFILE_PATH)[0].answer(HELD);
  const before = asks(app, PROFILE_PATH).length;
  await app.go('settings');
  return { app, asked: asks(app, PROFILE_PATH).slice(before) };
}

test('the first opening of Settings shows a profile already held, and asks for a fresh one behind it, once', async () => {
  const { asked } = await openAfterStops();
  assert.equal(asked.length, 1);
  assert.equal(asked[0].done, false);
  assert.ok(rows(), 'drawn with the request unanswered');
  assert.match(favourites(), /Gym/);
});

test('a profile changed elsewhere reaches the page opened on the held one', async () => {
  const { asked } = await openAfterStops();
  await asked[0].answer(ELSEWHERE);
  assert.match(favourites(), /Lab/);
  assert.doesNotMatch(favourites(), /Gym/);
});

test('the fresh one failing leaves the page on the held one, as on a later opening', async () => {
  const { asked } = await openAfterStops();
  await asked[0].fails();
  assert.match(favourites(), /Gym/);
});

test('with none held, the first opening loads it, once, and waits', async () => {
  const app = await open('settings');
  await campusKnown(app);
  assert.equal(asks(app, PROFILE_PATH).length, 1);
  assert.equal(rows(), null);
  await asks(app, PROFILE_PATH)[0].answer(HELD);
  assert.match(favourites(), /Gym/);
  assert.equal(asks(app, PROFILE_PATH).length, 1);
});

test('Data sources opens over About, and Back returns to About, then to the list', async (t) => {
  const app = await open('settings');
  const moved = [];
  t.mock.method(Element.prototype, 'animate', function () {
    moved.push(this.className);
    return { finished: Promise.resolve(), finish() {} };
  });
  await campusKnown(app);
  await asks(app, PROFILE_PATH)[0].answer(HELD);
  const shown = () =>
    [...document.querySelectorAll('#tab-settings .settings-page:not(.leaving)')].find((n) => !n.hidden)?.dataset.page ?? null;
  const press = async (node) => {
    node.click();
    dispatchEvent(new Event('hashchange'));
    await pass(400);
    await drawn();
  };
  await press($('#tab-settings .settings-foot a[href="#settings/about"]'));
  assert.equal(shown(), 'about');
  await press($('#tab-settings [data-page="about"] a[href="#settings/sources"]'));
  assert.equal(shown(), 'sources');
  history.replaceState(null, '');
  moved.length = 0;
  await press($('#tab-settings [data-page="sources"] .page-back'));
  assert.equal(shown(), 'about');
  assert.deepEqual(moved, ['settings-page leaving back', 'settings-page']);
  history.replaceState(null, '');
  await press($('#tab-settings [data-page="about"] .page-back'));
  assert.equal(shown(), null);
});

test('About gives the address to write to', async () => {
  const app = await open('settings');
  await campusKnown(app);
  await asks(app, PROFILE_PATH)[0].answer(HELD);
  location.hash = '#settings/about';
  dispatchEvent(new Event('hashchange'));
  await pass(400);
  await drawn();
  const contact = $('#tab-settings [data-page="about"] a[href="mailto:support@terminus.run"]');
  assert.equal(contact.querySelector('.row-title').textContent, 'Contact');
  assert.equal(contact.querySelector('.row-sum').textContent, 'support@terminus.run');
});

test('leaving Data sources for the list puts the focus on About', async (t) => {
  const app = await open('settings');
  t.mock.method(Element.prototype, 'animate', () => ({ finished: Promise.resolve(), finish() {} }));
  await campusKnown(app);
  await asks(app, PROFILE_PATH)[0].answer(HELD);
  for (const hash of ['#settings/sources', '#settings']) {
    location.hash = hash;
    dispatchEvent(new Event('hashchange'));
    await pass(400);
    await drawn();
  }
  assert.equal(document.activeElement?.getAttribute('href'), '#settings/about');
});

test('Back from a page opened beside others goes to the list, not through them', async (t) => {
  const app = await open('settings');
  t.mock.method(Element.prototype, 'animate', () => ({ finished: Promise.resolve(), finish() {} }));
  await campusKnown(app);
  await asks(app, PROFILE_PATH)[0].answer(HELD);
  const settle = async () => {
    dispatchEvent(new Event('hashchange'));
    await pass(400);
    await drawn();
  };
  for (const page of ['timetable', 'language']) {
    $(`#tab-settings .settings-side button[data-page="${page}"]`).click();
    await settle();
  }
  const back = t.mock.method(history, 'back', () => {});
  $('#tab-settings [data-page="language"] .page-back').click();
  await settle();
  assert.equal(back.mock.callCount(), 0);
  assert.equal(location.hash, '#settings');
});
