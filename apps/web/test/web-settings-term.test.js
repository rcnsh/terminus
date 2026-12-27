import test from 'node:test';
import assert from 'node:assert/strict';
import SETUP from '../../../fixtures/setup/profile.json' with { type: 'json' };
import { CAMPUS } from './_campus.mjs';
import { $, CARD, DAY, drawn, fakePlace, openApp, visit } from './_app.mjs';

const LESSON = { day: 1, arriveByMin: 600, endMin: 720, label: 'CS2030 @ COM3', to: 'COM3', venue: 'COM3' };
const LINK = 'https://nusmods.com/timetable/sem-2/share?CS2030=LEC:1';
const PROFILE = { version: 1, ...SETUP, lang: 'en', places: [], trips: [LESSON], share: LINK };
const OLD = { email: 'a@u.nus.edu', accountTag: 'A', onboarding: null, term: 'Sem 1', needsReimport: true };
const NEW = { ...OLD, term: 'Sem 2', needsReimport: false };
const ME = '/api/me';
const OF_A = { headers: { 'x-terminus-account': 'A' } };

const sum = () => $('.set-item[data-page="timetable"] .row-sum');
const shows = () => ({
  isAsked: Boolean($('.settings-pages').textContent.includes('Re-import your timetable.')),
  isTodo: sum().classList.contains('todo'),
  term: /Sem \d/.exec(
    [...document.querySelectorAll('.settings-pages h3')].map((x) => x.textContent).find((x) => x.startsWith('1 class')),
  )?.[0],
});
const STALE = { isAsked: true, isTodo: true, term: 'Sem 1' };
const FRESH = { isAsked: false, isTodo: false, term: 'Sem 2' };
const back = async () => {
  document.dispatchEvent(new Event('visibilitychange'));
  await drawn();
};
const importHere = async () => {
  $('#share').value = `${LINK}&MA1521=LEC:1`;
  $('#share').dispatchEvent(new Event('input', { bubbles: true }));
  await drawn();
  $('.link-field button').click();
  await drawn();
};
const IMPORTED = { profile: { ...PROFILE, trips: [LESSON] }, term: 'Sem 2', unresolved: [] };

async function openSettings() {
  const app = await openApp({ place: fakePlace({ state: 'denied' }), me: OLD, profile: PROFILE });
  await app.day()[0].answer(DAY, OF_A);
  await app.next()[0].answer(CARD, OF_A);
  const mes = [];
  const plain = globalThis.fetch;
  const later = () =>
    new Promise((ok) => {
      mes.push(async (body, more) => {
        ok(Response.json(body, more));
        await drawn();
      });
    });
  globalThis.fetch = (path, init) => (String(path) === ME ? later() : plain(path, init));
  await app.go('settings');
  await app.asked.find((x) => x.path === '/api/campus').answer(CAMPUS);
  return { app, mes };
}

test('the first opening of Settings asks who this is again, behind what is known', async () => {
  const { mes } = await openSettings();
  assert.deepEqual(shows(), STALE);
  assert.equal(mes.length, 1);
  await mes[0](NEW);
  assert.deepEqual(shows(), FRESH);
});

for (const [name, comeBack] of [
  ['the page', back],
  [
    'the tab',
    async (app) => {
      await app.go('nearby');
      await app.go('settings');
    },
  ],
])
  test(`a timetable imported on another device reaches Settings on coming back to ${name}`, async () => {
    const { app, mes } = await openSettings();
    await mes[0](OLD);
    assert.deepEqual(shows(), STALE);
    await comeBack(app);
    assert.equal(mes.length, 2);
    await mes[1](NEW);
    assert.deepEqual(shows(), FRESH);
  });

test('a kept answer about who this is changes nothing', async () => {
  const { mes } = await openSettings();
  await mes[0](NEW, { headers: { 'x-terminus-cached': '1' } });
  assert.deepEqual(shows(), STALE);
});

test('an import here shows at once, and an answer asked for before it does not undo it', async () => {
  const { app, mes } = await openSettings();
  await importHere();
  await app.asked.find((x) => x.path === '/api/me/import').answer(IMPORTED);
  assert.deepEqual(shows(), FRESH);
  assert.equal(mes.length, 2, 'asked again after the import');
  await mes[0](OLD);
  assert.deepEqual(shows(), FRESH);
  await mes[1](NEW);
  assert.deepEqual(shows(), FRESH);
  await back();
  await mes[2]({ ...NEW, term: 'Sem 3', needsReimport: true });
  assert.deepEqual(shows(), { isAsked: true, isTodo: true, term: 'Sem 3' }, 'and a later one is believed');
});

test('an import here of a semester that has ended still asks, and a newer answer ends that', async () => {
  const { app, mes } = await openSettings();
  await importHere();
  await app.asked.find((x) => x.path === '/api/me/import').answer({ ...IMPORTED, needsReimport: true });
  assert.deepEqual(shows(), { isAsked: true, isTodo: true, term: 'Sem 2' });
  await mes[1]({ ...NEW, term: 'Sem 3' });
  assert.deepEqual(shows(), { isAsked: false, isTodo: false, term: 'Sem 3' });
});

test('the account page asks again too', async () => {
  const { load } = visit('https://terminus.run/account/', '<main id="root"></main><nav id="who"></nav>');
  globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  Object.defineProperty(navigator, 'serviceWorker', { value: { addEventListener() {} }, configurable: true });
  let me = OLD;
  const answers = { '/api/me/profile': PROFILE, '/api/campus': CAMPUS };
  globalThis.fetch = (path) =>
    String(path) === ME
      ? Promise.resolve(Response.json(me))
      : new Promise((ok) => answers[String(path)] && ok(Response.json(answers[String(path)])));
  await load('account/app.js');
  await drawn();
  await drawn();
  assert.deepEqual(shows(), STALE);
  me = NEW;
  await back();
  assert.deepEqual(shows(), FRESH);
});
