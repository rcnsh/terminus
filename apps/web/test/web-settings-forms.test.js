import test from 'node:test';
import assert from 'node:assert/strict';
import { page, settle } from './_dom.mjs';
import { useLang, web } from './_web.mjs';

page({ url: 'https://terminus.run/account/', html: '<div id="root"></div>' });
useLang('en');
Element.prototype.scrollIntoView = () => {};

const { html, render } = await web('assets/ui.js');
const { Settings } = await web('account/settings.js');
const { Devices, LinkField, Timetable, nusmodsLink } = await web('account/settings-pages.js');
const { campus, forgetProfile, importTimetable, profile, startProfile } = await web('account/profile.js');

const LINK = 'https://nusmods.com/timetable/sem-2/share?CS2030=LEC:1';
const LESSON = { day: 1, arriveByMin: 600, endMin: 720, label: 'CS2030 @ COM3', to: 'COM3', venue: 'COM3' };
const UNPLACED = { day: 3, arriveByMin: 540, endMin: 660, module: 'CS2030', venue: 'DUKENUS-01', offCampus: true };
const PROFILE = { version: 1, places: [], trips: [], manual: [], share: '', clock: '24' };
const root = document.getElementById('root');
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];
const click = async (el) => {
  el.click();
  await settle(10);
};
const reply = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', etag: '"1"' } });

let sent = [];
function answers(routes) {
  sent = [];
  globalThis.fetch = async (path, init = {}) => {
    const method = init.method ?? 'GET';
    sent.push(`${method} ${path}`);
    return routes[`${method} ${path}`]?.(init) ?? reply({});
  };
}
const imports = () => sent.filter((x) => x === 'POST /api/me/import').length;
const clipboard = (readText) => Object.defineProperty(navigator, 'clipboard', { value: readText && { readText }, configurable: true });

async function draw(node) {
  render(null, root);
  render(node, root);
  await settle(10);
}
async function timetable(doc, unresolved = [], { me = { term: 'Sem 1' }, ...more } = {}) {
  campus.set({ stops: [{ code: 'COM3', name: 'COM 3' }], destinations: [], residences: [] });
  render(null, root);
  forgetProfile();
  answers({
    'PUT /api/me/profile': ({ body }) => reply(JSON.parse(body)),
    'GET /api/me/choices': () => reply({ choices: [], history: 0 }),
    'GET /api/me/devices': () => reply({ devices: [] }),
    'GET /api/me/keys': () => reply({ keys: [] }),
    'POST /api/me/import': () =>
      reply({ profile: { ...PROFILE, ...doc, trips: [LESSON], share: LINK }, term: 'Sem 2', unresolved, ...more }),
  });
  startProfile({ ...PROFILE, ...doc }, '"1"');
  await draw(html`<${Timetable} me=${me} />`);
}
const button = () => $('.link-field button');
const status = () => $('.from-nusmods [role="status"]').textContent;

test('Paste imports at once when there are no classes to lose', async () => {
  clipboard(async () => `see ${LINK} ok`);
  await timetable({});
  assert.equal(button().textContent, 'Paste');
  await click(button());
  assert.equal(imports(), 1);
  assert.equal(status(), 'Imported 1 class for Sem 2.');
  assert.equal(button().textContent, 'Paste');
});

test('Paste from the keyboard keeps the focus in the field, then moves it to the result', async () => {
  clipboard(async () => LINK);
  await timetable({});
  const answer = globalThis.fetch;
  let land;
  globalThis.fetch = async (...asked) => {
    if (asked[0] === '/api/me/import') await new Promise((done) => (land = done));
    return answer(...asked);
  };
  button().focus();
  await click(button());
  assert.equal(button().textContent, 'Importing…');
  await click(button());
  assert.ok($('.link-field').contains(document.activeElement));
  land();
  await settle(10);
  assert.equal(document.activeElement, $('.from-nusmods [role="status"]'));
  assert.equal(imports(), 1, 'a second press imports nothing more');
});

test('a double press of Paste imports once', async () => {
  clipboard(async () => LINK);
  await timetable({});
  const paste = button();
  paste.click();
  paste.click();
  await settle(10);
  assert.equal(imports(), 1);
});

test('where the browser cannot paste, a saved link can still be imported again', async () => {
  clipboard(undefined);
  await timetable({ trips: [LESSON], share: LINK });
  assert.equal(button().textContent, 'Import');
  await click(button());
  assert.equal(imports(), 1);
});

test('Paste over a timetable waits for Import', async () => {
  clipboard(async () => LINK);
  await timetable({ trips: [LESSON], share: LINK });
  await click(button());
  assert.equal(imports(), 0);
  assert.equal(status(), 'Press Import to replace your timetable with this one.');
  assert.equal(button().textContent, 'Import');
  await click(button());
  assert.equal(imports(), 1, 'the same link again too');
});

test('where the browser cannot paste, the field has no button until something is typed', async () => {
  clipboard(undefined);
  await draw(html`<${LinkField} id="x" value="" box=${{ current: null }} canImport=${false} />`);
  assert.equal(button(), null);
});

const ENDED = { term: 'Sem 1', email: 'you@u.nus.edu', needsReimport: true };
const banner = () => $('.banner')?.textContent ?? '';

test('importing a semester that has ended still asks for a re-import, and names that semester', async () => {
  clipboard(undefined);
  await timetable({ trips: [LESSON], share: LINK }, [], { me: ENDED, needsReimport: true });
  assert.match(banner(), /This link is for Sem 1/);
  await click(button());
  assert.match(status(), /Imported 1 class for Sem 2\./);
  assert.match(banner(), /This link is for Sem 2, which has ended/);
  await draw(html`<${Settings} me=${ENDED} />`);
  assert.equal($('[data-page="timetable"] .row-sum.todo')?.textContent, 'Re-import needed');
});

for (const [server, more] of [
  ['says so', { needsReimport: false }],
  ['does not say', {}],
])
  test(`importing this semester ends the re-import notice when the server ${server}`, async () => {
    clipboard(undefined);
    await timetable({ trips: [LESSON], share: LINK }, [], { me: ENDED, ...more });
    assert.notEqual(banner(), '');
    await click(button());
    assert.equal(banner(), '');
    await draw(html`<${Settings} me=${ENDED} />`);
    assert.equal($('[data-page="timetable"] .row-sum').textContent, '1 class');
    assert.equal($('[data-page="timetable"] .row-sum.todo'), null);
  });

test('a class placed by hand is not asked about again by the next import', async () => {
  const placed = { ...LESSON, day: 3, arriveByMin: 540, endMin: 660, label: 'CS2030 @ DUKENUS', venue: 'DUKENUS-01' };
  const other = { ...UNPLACED, day: 4 };
  await timetable({ manual: [placed] }, [UNPLACED, other]);
  assert.deepEqual((await importTimetable(LINK)).unresolved, [other]);
});

test('a class placed by hand keeps its stop when the next import ends it at another time', async () => {
  const placed = { ...LESSON, day: 3, arriveByMin: 540, endMin: 600, label: 'CS2030 @ DUKENUS', venue: 'DUKENUS-01' };
  await timetable({ manual: [placed] }, [UNPLACED]);
  assert.deepEqual((await importTimetable(LINK)).unresolved, []);
  await settle(10);
  assert.deepEqual(profile.get().manual, [{ ...placed, endMin: 660 }]);
  assert.equal(sent.filter((x) => x === 'PUT /api/me/profile').length, 1, 'and it is saved');
});

test('two classes in one slot with different ends are two: a stop for one is not taken from the other', async () => {
  const placed = { ...LESSON, day: 3, arriveByMin: 540, endMin: 660, label: 'CS2030 @ DUKENUS', venue: 'DUKENUS-01' };
  const longer = { ...UNPLACED, endMin: 720 };
  await timetable({ manual: [placed] }, [longer, UNPLACED]);
  assert.deepEqual((await importTimetable(LINK)).unresolved, [longer]);
  assert.deepEqual(profile.get().manual, [placed]);
});

test('Enter on the saved link imports nothing until it is changed', async () => {
  clipboard(async () => LINK);
  await timetable({ trips: [LESSON], share: LINK });
  const enter = async () => {
    $('#share').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await settle(10);
  };
  await enter();
  assert.equal(imports(), 0);
  $('#share').value = `${LINK}&MA1521=LEC:1`;
  $('#share').dispatchEvent(new Event('input', { bubbles: true }));
  await settle(3);
  await enter();
  assert.equal(imports(), 1);
});

test('a link is taken out of the words and marks around it', () => {
  for (const text of [LINK, `(${LINK})`, `[mine](${LINK}).`, `[${LINK}](${LINK})`, `<${LINK}>`, `“see” ${LINK}, ok`, `**${LINK}**`])
    assert.equal(nusmodsLink(text), LINK, text);
  const teaching = `${LINK}&ta=CS2100(TUT:2)`;
  assert.equal(nusmodsLink(teaching), teaching);
  assert.equal(nusmodsLink(`(${teaching})`), teaching);
  assert.equal(nusmodsLink('hello'), null);
});

test('a class with no stop has a card of its own until it has one', async () => {
  clipboard(async () => LINK);
  await timetable({}, [UNPLACED]);
  await click(button());
  assert.equal($('.unplaced h3').textContent, '1 class needs a stop');
  assert.equal($('.unplaced .what').textContent, 'CS2030 @ DUKENUS-01Wed 09:00 (off campus)');
  const stop = $('.unplaced select');
  stop.value = 'COM3';
  stop.dispatchEvent(new Event('change', { bubbles: true }));
  await settle(10);
  assert.equal($('.unplaced'), null);
  assert.equal(profile.get().manual[0].to, 'COM3');
});

test('a class added by hand has the day that was tapped', async () => {
  await timetable({});
  await click($('.add-row'));
  const type = async (name, value) => {
    const el = $(`.add-grid [name="${name}"]`);
    el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    await settle(3);
  };
  assert.equal($('.days input:checked').value, '1');
  const friday = $('.days input[value="5"]');
  assert.equal(friday.getAttribute('aria-label'), 'Friday');
  friday.checked = true;
  friday.dispatchEvent(new Event('change', { bubbles: true }));
  await type('start', '18:00');
  await type('label', 'Gym');
  await type('where', 'COM3');
  $('.add-grid').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await settle(10);
  const [{ day, arriveByMin, label, to }] = profile.get().manual;
  assert.deepEqual({ day, arriveByMin, label, to }, { day: 5, arriveByMin: 1080, label: 'Gym', to: 'COM3' });
});

test('the code card takes the place of “Add a device”, and an expired one offers a new code', async () => {
  let made = 0;
  let expires = Date.now() + 600_000;
  answers({
    'GET /api/me/devices': () => reply({ devices: [] }),
    'POST /api/me/pair-code': () => reply({ code: `ABC12${++made}`, expires }),
  });
  window.qrcode = () => ({ addData() {}, make() {}, createSvgTag: () => '<svg></svg>' });
  await draw(html`<${Devices} me=${{ email: 'you@u.nus.edu' }} />`);
  expires = 0;
  await click($('.add-device'));
  assert.equal($('.add-device'), null);
  assert.equal($('.pair-end').textContent, 'Expired');
  assert.equal($('.qr'), null);
  expires = Date.now() + 600_000;
  await click($$('.pairing button').find((x) => x.textContent === 'New code'));
  assert.equal(
    $$('.pairing .flap')
      .map((x) => x.textContent)
      .join(''),
    'ABC122',
  );
  assert.equal(document.activeElement, $('.pair-head h3'));
  await click($('.pair-head button'));
  assert.equal($('.pairing'), null);
  assert.ok($('.add-device'));
  render(null, root);
});

test('a class named with only spaces is refused, keeps what was typed and saves nothing', async () => {
  await timetable({});
  await click($('.add-row'));
  const type = async (name, value) => {
    const el = $(`.add-grid [name="${name}"]`);
    el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    await settle(3);
  };
  const add = async () => {
    $('.add-grid').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await settle(10);
  };
  await type('start', '18:00');
  await type('label', '   ');
  await type('where', 'COM3');
  await add();
  const name = $('.add-grid [name="label"]');
  assert.deepEqual(profile.get().manual, []);
  assert.equal(name.validationMessage, 'Enter a name');
  assert.equal($('.add-grid [name="start"]').value, '18:00');
  await type('label', ' Gym ');
  assert.equal(name.validationMessage, '');
  await add();
  assert.equal(profile.get().manual[0].label, 'Gym');
});

test('a favourite or class at a food court is suggested with the stops that serve it, and one at a stop with that stop', async () => {
  const at = { day: 1, arriveByMin: 600, venue: '' };
  await timetable({
    places: [
      { key: 'lunch', label: 'Lunch', to: 'THE-DECK' },
      { key: 'com', label: 'Lab', to: 'COM3' },
    ],
    manual: [{ ...at, label: 'Study', to: 'THE-DECK' }],
  });
  const deck = { code: 'THE-DECK', label: 'The Deck', stopCode: 'LT13', kind: 'landmark', stops: ['LT13', 'AS5'], detail: 'Food court' };
  campus.set({
    stops: [
      { code: 'COM3', name: 'COM 3' },
      { code: 'LT13', name: 'LT13' },
      { code: 'AS5', name: 'AS 5' },
    ],
    destinations: [deck],
    residences: [],
  });
  await click($('.add-row'));
  $('.add-grid [name="where"]').dispatchEvent(new Event('focus'));
  await settle(5);
  const rows = $$('.add-grid [role="option"]').map((x) => [...x.children].map((y) => y.textContent));
  assert.deepEqual(rows, [
    ['Lunch', 'Food court · LT13 or AS 5 stop'],
    ['Lab', 'COM 3 stop'],
    ['Study', 'Food court · LT13 or AS 5 stop'],
  ]);
  render(null, root);
});
