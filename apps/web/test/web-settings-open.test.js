import test from 'node:test';
import assert from 'node:assert/strict';
import SETUP from '../../../fixtures/setup/profile.json' with { type: 'json' };
import { GRAPH } from '../../api/src/answer/graph.ts';
import { residenceList } from '../../api/src/answer/residences.ts';
import { buildCampusMap, buildDestinations } from '../../api/src/map/campus.ts';
import { $, fakePlace, openApp } from './_app.mjs';

const HELD = { version: 1, ...SETUP, lang: 'en', places: [{ key: 'gym', label: 'Gym', to: 'UTOWN' }] };
const ELSEWHERE = { ...HELD, version: 2, places: [{ key: 'lab', label: 'Lab', to: 'COM3' }] };
const map = buildCampusMap(GRAPH);
const CAMPUS = { stops: map.stops, routes: map.routes, destinations: buildDestinations(GRAPH), residences: residenceList() };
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
