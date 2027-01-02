import test from 'node:test';
import assert from 'node:assert/strict';
import { page, settle } from './_dom.mjs';
import { APPLY, PREVIEW, adds, group } from './_import.mjs';
import { read, useLang, web } from './_web.mjs';

page({ url: 'https://terminus.run/account/', html: '<div id="root"></div>' });
useLang('en');
Element.prototype.scrollIntoView = () => {};

const { html, render } = await web('assets/ui.js');
const { Settings } = await web('account/settings.js');
const settingsPages = await web('account/settings-pages.js');
const { Devices, Favourites, LinkField, Timetable, nusmodsLink, placeNamed, suggestedEnd } = settingsPages;
const { accountNow, dropAccount } = await web('account/active-account.js');
const { applyImport, campus, profile, startProfile, toastText } = await web('account/profile.js');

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
const imports = () => sent.filter((x) => x === `POST ${APPLY}`).length;
const importTimetable = (link) => applyImport(accountNow(), link, 'a.b.c');
const clipboard = (readText) => Object.defineProperty(navigator, 'clipboard', { value: readText && { readText }, configurable: true });

async function draw(node) {
  render(null, root);
  render(node, root);
  await settle(10);
}
async function timetable(doc, unresolved = [], { me = { term: 'Sem 1' }, left = [], ...more } = {}) {
  campus.set({ stops: [{ code: 'COM3', name: 'COM 3' }], destinations: [], residences: [] });
  render(null, root);
  dropAccount();
  answers({
    'PUT /api/me/profile': ({ body }) => reply(JSON.parse(body)),
    'GET /api/me/devices': () => reply({ devices: [] }),
    'GET /api/me/keys': () => reply({ keys: [] }),
    [`POST ${PREVIEW}`]: () => reply(adds(1, left)),
    [`POST ${APPLY}`]: () =>
      reply({ profile: { ...PROFILE, ...doc, unresolved, trips: [LESSON], share: LINK }, term: 'Sem 2', unresolved, ...more }),
  });
  startProfile({ ...PROFILE, ...doc }, '"1"');
  await draw(html`<${Timetable} me=${me} />`);
}
const button = () => $('.link-field button');
const change = () => $('.tt-head .link-btn');
const status = () => $('.from-nusmods [role="status"]').textContent;

test('Paste imports at once when there are no classes to lose', async () => {
  clipboard(async () => `see ${LINK} ok`);
  await timetable({});
  assert.equal(button().textContent, 'Paste');
  await click(button());
  assert.equal(imports(), 1);
  assert.equal(status(), 'Imported 1 class for Sem 2.');
  assert.deepEqual([$('.tt-head h3').textContent, button(), $('.how-to-copy')], ['Sem 2', null, null]);
});

test('Paste from the keyboard keeps the focus in the field, then moves it to the result', async () => {
  clipboard(async () => LINK);
  await timetable({});
  const answer = globalThis.fetch;
  let land;
  globalThis.fetch = async (...asked) => {
    if (asked[0] === APPLY) await new Promise((done) => (land = done));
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
  await click(change());
  assert.equal(button().textContent, 'Import');
  await click(button());
  assert.equal(imports(), 1);
});

test('Paste over a timetable waits for Import', async () => {
  clipboard(async () => LINK);
  await timetable({ trips: [LESSON], share: LINK });
  await click(change());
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

const ENDED = { term: 'Sem 1', needsReimport: true };
const banner = () => $('.banner')?.textContent ?? '';

test('importing a semester that has ended still asks for a re-import, and names that semester', async () => {
  clipboard(undefined);
  await timetable({ trips: [LESSON], share: LINK }, [], { me: ENDED, needsReimport: true });
  assert.match(banner(), /This link is for Sem 1/);
  await click(button());
  assert.match(status(), /Imported 1 class for Sem 2\./);
  assert.match(banner(), /This link is for Sem 2, which has ended/);
  await draw(html`<${Settings} me=${ENDED} pages=${settingsPages} />`);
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
    await draw(html`<${Settings} me=${ENDED} pages=${settingsPages} />`);
    assert.equal($('[data-page="timetable"] .row-sum').textContent, '1 class');
    assert.equal($('[data-page="timetable"] .row-sum.todo'), null);
  });

test('an import made in setup counts in Settings until a newer answer about the account', async () => {
  await timetable({ trips: [LESSON] }, [], { me: ENDED });
  render(null, root);
  await importTimetable(LINK);
  const settings = (me) => draw(html`<${Settings} me=${me} pages=${settingsPages} />`);
  await settings(ENDED);
  assert.equal(banner(), '');
  assert.equal($('[data-page="timetable"] .row-sum.todo'), null);
  await settings({ ...ENDED, term: 'Sem 3' });
  assert.match(banner(), /This link is for Sem 3/);
  assert.ok($('[data-page="timetable"] .row-sum.todo'));
});

test('a class placed by hand is not asked about again by the next import', async () => {
  const placed = { ...LESSON, day: 3, arriveByMin: 540, endMin: 660, label: 'CS2030 @ DUKENUS', venue: 'DUKENUS-01' };
  const longer = { ...UNPLACED, endMin: 720 };
  await timetable({ manual: [placed] }, [longer]);
  assert.deepEqual((await importTimetable(LINK)).unresolved, [longer]);
  await settle(10);
  assert.deepEqual(profile.get().manual, [placed]);
  assert.ok(!sent.includes('PUT /api/me/profile'), 'nothing is saved over it');
});

test('Enter on the saved link imports nothing until it is changed', async () => {
  clipboard(async () => LINK);
  await timetable({ trips: [LESSON], share: LINK });
  await click(change());
  const enter = async (init = {}) => {
    $('#share').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, ...init }));
    await settle(10);
  };
  await enter();
  assert.equal(imports(), 0);
  $('#share').value = `${LINK}&MA1521=LEC:1`;
  $('#share').dispatchEvent(new Event('input', { bubbles: true }));
  await settle(3);
  await enter({ isComposing: true });
  await enter({ keyCode: 229 });
  assert.equal(imports(), 0, 'Enter still belongs to a Chinese keyboard');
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

test('reopening Timetable shows deferred classes, and Skip saves a decision without adding a class', async () => {
  const doc = { trips: [LESSON], share: LINK, unresolved: [UNPLACED] };
  await timetable(doc);
  await draw(html`<${Settings} me=${{}} pages=${settingsPages} />`);
  assert.equal($('[data-page="timetable"] .row-sum.todo').textContent, '1 class needs a stop');
  await draw(html`<${Timetable} me=${{}} />`);
  await click($('.unplaced button'));
  await settle(30);
  assert.equal(document.activeElement, $('#tt-classes'), 'the focus is not lost with the row');
  assert.equal(imports(), 0);
  assert.deepEqual(profile.get().unresolved, [{ ...UNPLACED, skipped: true }]);
  assert.deepEqual(profile.get().manual, []);
  assert.deepEqual(profile.get().trips, [LESSON]);
  await timetable(profile.get());
  assert.equal($('.unplaced'), null);
});

test('Paste waits for confirmation when only skipped lessons remain', async () => {
  clipboard(async () => LINK);
  const unresolved = [{ ...UNPLACED, skipped: true }];
  await timetable({ trips: [], share: LINK, unresolved });
  await click(change());
  await click(button());
  assert.equal(imports(), 0);
  assert.deepEqual(profile.get().unresolved, unresolved);
  assert.equal(button().textContent, 'Import');
  await click(button());
  assert.equal(imports(), 1);
});

test('a timetable with only deliberate skips needs no action', async () => {
  await timetable({ trips: [], share: LINK, unresolved: [{ ...UNPLACED, skipped: true }] });
  await draw(html`<${Settings} me=${{}} pages=${settingsPages} />`);
  assert.equal($('[data-page="timetable"] .row-sum').textContent, 'No classes yet');
  assert.equal($('[data-page="timetable"] .row-sum.todo'), null);
});

test('a saved timetable keeps its link away until it is to be changed, and Cancel puts it back', async () => {
  clipboard(async () => LINK);
  await timetable({ trips: [{ ...LESSON, day: 0 }, LESSON], share: LINK, unresolved: [UNPLACED] });
  assert.equal($('#share'), null);
  assert.deepEqual([$('.unplaced').open, $('#tt-classes').textContent], [false, 'Scheduled']);
  assert.deepEqual(
    $$('.cls .where').map((el) => el.textContent),
    ['Monday 10:00–12:00 · COM 3', 'Sunday 10:00–12:00 · COM 3'],
  );
  await click(change());
  assert.equal(change().textContent, 'Cancel');
  $('#share').value = 'hello';
  $('#share').dispatchEvent(new Event('input', { bubbles: true }));
  await settle(3);
  await click(change());
  assert.equal($('#share'), null);
  await click(change());
  assert.equal($('#share').value, LINK);
});

test('a link sent to the app opens over a saved timetable and waits', async () => {
  await timetable({ trips: [LESSON], share: LINK });
  settingsPages.importOffer.set(`${LINK}&MA1521=LEC:1`);
  await settle(10);
  assert.deepEqual([$('#share').value, imports()], [`${LINK}&MA1521=LEC:1`, 0]);
  await click(button());
  assert.deepEqual([imports(), $('#share')], [1, null]);
});

test('a failed change stays open to try again', async () => {
  clipboard(undefined);
  await timetable({ trips: [LESSON], share: LINK });
  const answer = globalThis.fetch;
  globalThis.fetch = async (...asked) =>
    asked[0] === PREVIEW ? reply({ error: 'not a valid NUSMods share link' }, 400) : answer(...asked);
  await click(change());
  await click(button());
  assert.deepEqual([status(), button().textContent], ['Not a valid NUSMods share link.', 'Import']);
});

for (const [n, words] of [
  [2, 'Imported 1 class for Sem 2. 2 classes outside the shuttle network. Not added to your timetable.'],
  [0, 'Imported 1 class for Sem 2.'],
])
  test(`an import says how many lessons are outside the shuttle network (${n})`, async () => {
    clipboard(async () => LINK);
    const left = n ? [group('outsideNetwork', n, `${n} classes outside the shuttle network`, 'Not added to your timetable')] : [];
    await timetable({}, [], { left });
    await click(button());
    assert.equal(status(), words);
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
  assert.equal(profile.get().trips.at(-1).to, 'COM3');
  assert.deepEqual(profile.get().manual, []);
  assert.deepEqual(profile.get().unresolved, []);
});

const HYBRID = { module: 'FE5214', venue: 'E-Hybrid_B', day: 4, arriveByMin: 1080, endMin: 1260 };
const placed = ({ module, ...lesson }, code) => ({ ...lesson, to: code, label: `${module} @ ${lesson.venue}` });
const choose = async (code) => {
  const select = $('.unplaced select');
  select.value = code;
  select.dispatchEvent(new Event('change', { bubbles: true }));
  await settle(20);
};
const timetableOn = (here, there) => changedElsewhere(here, there, html`<${Timetable} me=${{ term: 'Sem 1' }} />`);

for (const [name, weeks] of [
  ['a list of weeks', { weeks: [1, 3, 5] }],
  ['a range of dates', { weeks: { start: '2027-01-14', end: '2027-04-15', weekInterval: 2 } }],
  ['no weeks', {}],
])
  test(`a stop for an imported class makes it one of the imported classes, with ${name}`, async () => {
    const lesson = { ...HYBRID, ...weeks };
    const doc = { trips: [LESSON], manual: [GYM], unresolved: [lesson, UNPLACED] };
    const saved = await timetableOn(doc, doc);
    await choose('KR-MRT');
    assert.deepEqual(saved().trips, [LESSON, placed(lesson, 'KR-MRT')]);
    assert.deepEqual(saved().manual, [GYM]);
    assert.deepEqual(saved().unresolved, [UNPLACED]);
    assert.equal(said(), null);
  });

test('a stop for a class whose weeks changed on another device keeps the new weeks', async () => {
  const now = { ...HYBRID, weeks: [2, 4] };
  const saved = await timetableOn({ unresolved: [{ ...HYBRID, weeks: [1, 3] }] }, { unresolved: [now] });
  await choose('KR-MRT');
  assert.deepEqual([saved().trips, saved().unresolved, said()], [[placed(now, 'KR-MRT')], [], null]);
});

for (const [name, unresolved] of [
  ['skipped', [{ ...HYBRID, skipped: true }]],
  ['taken off', []],
])
  test(`a stop for a class ${name} on another device adds nothing`, async () => {
    const saved = await timetableOn({ unresolved: [HYBRID] }, { unresolved });
    await choose('KR-MRT');
    assert.deepEqual([saved().trips, saved().manual, saved().unresolved, said()], [[], [], unresolved, CHANGED]);
  });

test('Restore puts a skipped class back among those that need a stop', async () => {
  const lesson = { ...HYBRID, weeks: [1, 3, 5] };
  const other = { ...UNPLACED, skipped: true };
  const doc = { trips: [LESSON], manual: [GYM], unresolved: [{ ...lesson, skipped: true }, other] };
  const saved = await timetableOn(doc, doc);
  const box = $('details.skipped');
  assert.deepEqual([box.open, box.querySelector('summary').textContent, $('.unplaced')], [false, 'Skipped classes', null]);
  assert.ok($('#tt-classes').compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING);
  assert.deepEqual(
    $$('.skipped li .what strong').map((el) => el.textContent),
    ['FE5214 @ E-Hybrid_B', 'CS2030 @ DUKENUS-01'],
  );
  assert.deepEqual([$('.skipped button').textContent, $('.skipped button').getAttribute('aria-label')], ['Restore', 'Restore FE5214']);
  await click($('.skipped button'));
  await settle(20);
  assert.deepEqual(saved(), { ...PROFILE, ...doc, unresolved: [lesson, other] });
  assert.equal($('.unplaced h3').textContent, '1 class needs a stop');
  assert.equal($$('.skipped li').length, 1);
  await click($('.skipped button'));
  await settle(30);
  assert.equal($('.skipped'), null);
  assert.equal(document.activeElement, $('#tt-classes'), 'the focus is not lost with the last row');
  assert.equal($('.unplaced h3').textContent, '2 classes need a stop');
});

test('there is no list of skipped classes until one is skipped', async () => {
  await timetable({ trips: [LESSON], unresolved: [HYBRID] });
  assert.equal($('.skipped'), null);
  await click($('.unplaced button'));
  assert.equal($$('.skipped li').length, 1);
});

test('restoring a class taken off on another device does not bring it back', async () => {
  const saved = await timetableOn({ unresolved: [{ ...HYBRID, skipped: true }] }, { unresolved: [] });
  await click($('.skipped button'));
  await settle(20);
  assert.deepEqual([saved().unresolved, said()], [[], CHANGED]);
});

test('the list of skipped classes is in Chinese', async () => {
  useLang('zh');
  try {
    await timetable({ unresolved: [{ ...HYBRID, skipped: true }] });
    const words = ['.skipped h3', '.skipped button'].map((sel) => $(sel).textContent);
    assert.deepEqual([...words, $('.skipped button').getAttribute('aria-label')], ['已跳过的课程', '恢复', '恢复 FE5214']);
  } finally {
    useLang('en');
  }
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

async function changedElsewhere(here, there, node) {
  render(null, root);
  dropAccount();
  toastText.set(null);
  campus.set({ stops: ['COM3', 'KR-MRT', 'UTOWN'].map((code) => ({ code, name: code })), destinations: [], residences: [] });
  let doc = { ...PROFILE, ...there };
  answers({
    'GET /api/me/profile': () => new Response(JSON.stringify(doc), { headers: { 'content-type': 'application/json', etag: '"2"' } }),
    'PUT /api/me/profile': ({ body, headers }) => {
      if (headers['if-match'] === '"1"') return reply({ error: 'changed' }, 412);
      doc = JSON.parse(body);
      return reply(doc);
    },
  });
  startProfile({ ...PROFILE, ...here }, '"1"');
  await draw(node);
  return () => doc;
}
const CHANGED = 'A class was changed on another device. Check it and try again.';
const GYM = { day: 2, arriveByMin: 1080, label: 'Gym', to: 'COM3', venue: '' };
const at = (to) => ({ ...GYM, to });
const classes = (here, there) => changedElsewhere({ manual: here }, { manual: there }, html`<${Timetable} me=${{ term: 'Sem 1' }} />`);
const said = () => toastText.get()?.text ?? null;
const stopsOf = (saved) => saved().manual.map((c) => c.to);
const moveTo = async (n, code) => {
  const select = $$('.cls-edit select')[n];
  select.value = code;
  select.dispatchEvent(new Event('change', { bubbles: true }));
  await settle(20);
};

test('removing an automatic class twice leaves its explicitly placed twin', async () => {
  const picked = { ...LESSON, chosenStop: true };
  const saved = await timetableOn({ trips: [LESSON, picked] }, { trips: [picked] });
  await click($('.cls .remove'));
  await settle(10);
  assert.deepEqual(saved().trips, [picked]);
});

test('an imported stop picked after a conflicting save is explicit', async () => {
  const doc = { trips: [LESSON] };
  const saved = await timetableOn(doc, doc);
  await moveTo(0, 'UTOWN');
  assert.deepEqual(saved().trips, [{ ...LESSON, to: 'UTOWN', chosenStop: true }]);
});

for (const [name, here, there, n, kept, words] of [
  ['moved', ['COM3'], ['KR-MRT'], 0, ['UTOWN'], null],
  ['taken off', ['COM3'], [], 0, [], CHANGED],
  ['one of two in the slot, moved', ['COM3', 'KR-MRT'], ['COM3', 'COM3'], 1, ['COM3', 'UTOWN'], null],
  ['one of two in the slot, taken off', ['COM3', 'KR-MRT'], ['KR-MRT'], 0, ['KR-MRT'], CHANGED],
])
  test(`a new stop for a class changed on another device (${name})`, async () => {
    const saved = await classes(here.map(at), there.map(at));
    await moveTo(n, 'UTOWN');
    assert.deepEqual([stopsOf(saved), said()], [kept, words]);
  });

for (const [name, here, there, kept, words] of [
  ['moved', ['COM3'], ['KR-MRT'], ['KR-MRT'], CHANGED],
  ['already taken off', ['COM3'], [], [], null],
  ['unchanged', ['COM3'], ['COM3'], [], null],
  ['one of two in the slot, already taken off', ['COM3', 'KR-MRT'], ['KR-MRT'], ['KR-MRT'], null],
])
  test(`removing a class changed on another device (${name})`, async () => {
    const saved = await classes(here.map(at), there.map(at));
    await click($('.cls .remove'));
    await settle(10);
    assert.deepEqual([stopsOf(saved), said()], [kept, words]);
  });

for (const there of [
  ['KR-MRT', 'COM3'],
  ['COM3', 'KR-MRT'],
])
  for (const n of [0, 1])
    test(`two classes alike, one moved on another device (${there}): removing row ${n + 1} takes off the one left as it was`, async () => {
      const saved = await classes([at('COM3'), at('COM3')], there.map(at));
      await click($$('.cls .remove')[n]);
      await settle(10);
      assert.deepEqual([stopsOf(saved), said()], [['KR-MRT'], null]);
    });

const EARLY = { ...at('COM3'), endMin: 1140, weeks: [1, 2, 3] };
const LATE = { ...at('COM3'), endMin: 1140, weeks: [4, 5, 6] };
const LONG = { ...LATE, endMin: 1200 };
const to = (c, code) => ({ ...c, to: code });
const REST = to(LATE, 'KR-MRT');

for (const [name, here, there, kept, words] of [
  ['the second moved', [EARLY, LATE], [EARLY, REST], [EARLY, to(LATE, 'UTOWN')], null],
  ['the second moved and first in the list', [EARLY, LATE], [REST, EARLY], [to(LATE, 'UTOWN'), EARLY], null],
  ['alike but for the end, the second moved', [LATE, LONG], [LATE, to(LONG, 'KR-MRT')], [LATE, to(LONG, 'UTOWN')], null],
  ['the second taken off', [EARLY, LATE], [EARLY], [EARLY], CHANGED],
  [
    'both given other weeks',
    [EARLY, LATE],
    [
      { ...EARLY, weeks: [7] },
      { ...LATE, weeks: [8] },
    ],
    null,
    CHANGED,
  ],
  ['two alike, both moved', [LATE, LATE], [REST, to(LATE, 'PGP')], null, CHANGED],
])
  test(`a new stop for the second of two classes at one time (${name}) never changes the other`, async () => {
    const saved = await classes(here, there);
    await moveTo(1, 'UTOWN');
    assert.deepEqual([saved().manual, said()], [kept ?? there, words]);
  });

for (const [name, there, kept, words] of [
  ['unchanged', [EARLY, LATE], [EARLY], null],
  ['moved', [EARLY, REST], [EARLY, REST], CHANGED],
  ['already taken off', [EARLY], [EARLY], null],
])
  test(`removing the second of two classes at one time, which differ in weeks (${name}), leaves the other`, async () => {
    const saved = await classes([EARLY, LATE], there);
    await click($$('.cls .remove')[1]);
    await settle(10);
    assert.deepEqual([saved().manual, said()], [kept, words]);
  });

test('a full list of favourites takes no more, here or once the save meets a list filled on another device', async () => {
  const places = Array.from({ length: 12 }, (_, i) => ({ key: `p${i}`, label: `P${i}`, to: `S${i}` }));
  const FULL = 'You can have up to 12 favourites.';
  const add = async () => {
    const box = $('#place-form input');
    box.value = 'COM3';
    box.dispatchEvent(new Event('input', { bubbles: true }));
    await settle(3);
    $('#place-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await settle(20);
  };
  await changedElsewhere({ places }, { places }, html`<${Favourites} />`);
  assert.equal($('#place-form'), null);

  const saved = await changedElsewhere({ places: places.slice(1) }, { places }, html`<${Favourites} />`);
  await add();
  assert.deepEqual([said(), saved().places.length, profile.get().places.length], [FULL, 12, 12]);

  const room = await changedElsewhere({ places: places.slice(2) }, { places: places.slice(1) }, html`<${Favourites} />`);
  await add();
  assert.deepEqual([said(), room().places.at(-1).to], [null, 'COM3']);
});

test('the words for a change made elsewhere are in Chinese', async () => {
  const { t } = await web('account/dom.js');
  useLang('zh');
  for (const en of [CHANGED, 'You can have up to {0} favourites.']) assert.notEqual(t(en), en);
  useLang('en');
});

test('the code card takes the place of “Add a device”, and an expired one offers a new code', async () => {
  let made = 0;
  let expires = Date.now() + 600_000;
  answers({
    'GET /api/me/devices': () => reply({ devices: [] }),
    'POST /api/me/pair-code': () => reply({ code: `ABC12${++made}`, expires }),
  });
  window.qrcode = () => ({ addData() {}, make() {}, createSvgTag: () => '<svg></svg>' });
  await draw(html`<${Devices} me=${{ accountTag: 'A' }} />`);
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

async function addForm(start) {
  await timetable({});
  await click($('.add-row'));
  const type = async (name, value) => {
    const el = $(`.add-grid [name="${name}"]`);
    el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    await settle(3);
  };
  const add = async () => {
    await type('label', 'Gym');
    await type('where', 'COM3');
    $('.add-grid').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await settle(10);
    return profile.get().manual.map((x) => [x.arriveByMin, x.endMin]);
  };
  if (start) await type('start', start);
  const note = () => $('.add-grid > [role="status"]');
  return { type, add, note, ends: () => $('.ends input'), end: () => $('.add-grid [name="end"]') };
}

test('the end suggested is an hour after the start, or the last minute of the day', () => {
  const cases = [
    [null, null],
    [0, 60],
    [720, 780],
    [1350, 1410],
    [1380, 1439],
    [1410, 1439],
    [1435, 1439],
    [1438, 1439],
    [1439, null],
  ];
  for (const [start, end] of cases) assert.equal(suggestedEnd(start), end, `from ${start}`);
});

test('a class has no end until Ends is turned on, and then ends an hour after it starts', async () => {
  const plain = await addForm('12:00');
  assert.equal(plain.end(), null);
  assert.deepEqual(await plain.add(), [[720, undefined]]);
  const timed = await addForm('12:00');
  await click(timed.ends());
  assert.equal(timed.end().value, '13:00');
  assert.deepEqual(await timed.add(), [[720, 780]]);
  assert.deepEqual([timed.ends().checked, timed.ends().disabled, timed.end()], [false, true, null]);
});

test('an end already set stays when the start moves, and is refused until one of them is changed', async () => {
  const form = await addForm('12:00');
  await click(form.ends());
  await form.type('end', '13:30');
  await form.type('start', '14:00');
  assert.equal(form.end().value, '13:30');
  assert.deepEqual(await form.add(), []);
  await form.type('start', '13:00');
  assert.deepEqual(await form.add(), [[780, 810]]);
});

test('turning Ends off takes the end away, and on again suggests one for the start now', async () => {
  const form = await addForm('12:00');
  await click(form.ends());
  await form.type('start', '15:00');
  await click(form.ends());
  assert.equal(form.end(), null);
  await click(form.ends());
  assert.equal(form.end().value, '16:00');
});

for (const [lang, words] of [
  ['en', 'It has to end after it starts.'],
  ['zh', '结束时间必须晚于开始时间。'],
])
  test(`a start moved past the end is said at once, in one place, until it is put right (${lang})`, async () => {
    useLang(lang);
    try {
      const form = await addForm('12:00');
      const note = form.note();
      await click(form.ends());
      assert.equal(note?.textContent, '');
      await form.type('start', '13:00');
      assert.equal(note.textContent, words);
      const said = note.firstChild;
      await form.type('start', '14:00');
      assert.deepEqual(await form.add(), []);
      assert.ok(form.note() === note && note.firstChild === said, 'a screen reader has nothing new to read');
      assert.equal(note.textContent, words);
      await form.type('start', '12:59');
      assert.equal(note.textContent, '');
      await form.type('end', '12:30');
      assert.equal(note.textContent, words);
      await click(form.ends());
      assert.equal(note.textContent, '');
    } finally {
      useLang('en');
    }
  });

test('the end box is marked wrong and points to the words only while they show', async () => {
  const form = await addForm('12:00');
  await click(form.ends());
  const marks = () => ['aria-invalid', 'aria-describedby'].map((name) => form.end().getAttribute(name));
  assert.deepEqual(marks(), [null, null]);
  await form.type('start', '14:00');
  assert.deepEqual(marks(), ['true', form.note().id]);
  assert.equal(document.getElementById(form.note().id), form.note());
  await form.type('end', '14:01');
  assert.deepEqual(marks(), [null, null]);
});

test('Add goes to an end that is too early without a bubble, and every other refusal has one', async () => {
  const form = await addForm('12:00');
  await click(form.ends());
  const bubbles = [];
  for (const el of $$('.add-grid [name]')) el.reportValidity = () => bubbles.push([el.name, el.validationMessage]);
  await form.type('start', '14:00');
  assert.deepEqual(await form.add(), []);
  assert.equal(document.activeElement, form.end());
  assert.deepEqual([bubbles, form.end().validationMessage], [[], '']);
  await form.type('start', '12:00');
  const submit = () => $('.add-grid').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await form.type('label', ' ');
  submit();
  await form.type('where', 'nowhere');
  submit();
  assert.deepEqual(bubbles, [
    ['label', 'Enter a name'],
    ['where', 'Pick a stop, building or room from the list'],
  ]);
  assert.deepEqual(profile.get().manual, []);
});

for (const [name, bar, [top, bottom], moved] of [
  ['under the widget bar', { cls: 'peek', top: 290 }, [200, 400], 155],
  ['under the tab bar', { cls: 'tabbar', top: 500 }, [301, 501], 151],
  ['above the window', { cls: 'peek', top: 290 }, [-300, -100], -345],
  ['taller than the space above the bar', { cls: 'peek', top: 90 }, [0, 200], 110],
  ['just above the bar', { cls: 'peek', top: 290 }, [90, 290], null],
  ['cut by less than a pixel', { cls: 'peek', top: 290 }, [-0.4, 290.4], null],
  ['beside the tabs of a wide window', { cls: 'tabbar', top: 0 }, [200, 400], null],
  ['below a wide window', { cls: 'peek', top: 0 }, [400, 600], 216],
  ['below a window with no bar', null, [400, 600], 216],
])
  test(`Add brings an early end and the words about it into view, and moves nothing when they are (${name})`, async () => {
    const form = await addForm('12:00');
    await click(form.ends());
    await form.type('start', '14:00');
    form.end().parentElement.getBoundingClientRect = () => ({ top });
    form.note().getBoundingClientRect = () => ({ bottom });
    const moves = [];
    form.end().focus = (options) => moves.push(options);
    const el = bar && Object.assign(document.createElement('div'), { className: bar.cls, getBoundingClientRect: () => ({ top: bar.top }) });
    if (el) root.before(el);
    const { scrollBy, innerHeight } = window;
    Object.assign(window, { innerHeight: 568, scrollBy: (_, y) => moves.push(y) });
    try {
      await form.add();
      assert.deepEqual(moves, [{ preventScroll: true }, ...(moved === null ? [] : [moved])]);
    } finally {
      Object.assign(window, { innerHeight, scrollBy });
      el?.replaceWith();
    }
  });

test('a class at the last minute of the day can have no end, and the form says why', async () => {
  const form = await addForm();
  assert.deepEqual([form.ends().disabled, form.note().textContent], [true, '']);
  await form.type('start', '23:58');
  assert.deepEqual([form.ends().disabled, form.note().textContent], [false, '']);
  await form.type('start', '23:59');
  assert.deepEqual([form.ends().disabled, form.note().textContent], [true, "There's no later time that day."]);
  assert.deepEqual(await form.add(), [[1439, undefined]]);
  useLang('zh');
  try {
    assert.equal((await addForm('23:59')).note().textContent, '当天没有更晚的时间了。');
  } finally {
    useLang('en');
  }
});

const formRules = [...read('account/account.css').matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, on]) => !on.trim().endsWith('%'));
const rulesSetting = (el, declaration) => formRules.filter(([, on, set]) => set.includes(declaration) && el.matches(on.trim()));

test('a wide row of the class form can be narrower than its words, so it stays inside the card', async () => {
  await addForm();
  const rows = $$('.add-grid > .wide');
  assert.ok(rows.length >= 3);
  for (const row of rows) assert.equal(rulesSetting(row, 'min-width: 0').length, 1, row.className);
});

test('only the switch of the class form fades while it is off limits', async () => {
  const form = await addForm();
  assert.ok(form.ends().disabled);
  assert.equal(rulesSetting(form.ends(), 'opacity').length, 1);
  const other = Object.assign(document.createElement('input'), { type: 'checkbox', className: 'switch', disabled: true });
  assert.equal(rulesSetting(other, 'opacity').length, 0);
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

test('a class or favourite takes the exact name a place had before, typed without picking it, but not a name two places share', async () => {
  const lt19 = { code: 'LT19', label: 'Lecture Theatre 19', stopCode: 'S17', kind: 'building', aliases: ['lecture theater 19', 'science'] };
  const s17 = { code: 'S17', label: 'S17', stopCode: 'S17', kind: 'building', aliases: ['science'] };
  const index = { stops: [{ code: 'S17', name: 'S17' }], destinations: [s17, lt19], residences: [] };
  const type = async (el, value) => {
    el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    await settle(3);
  };
  const submit = async (form) => {
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await settle(10);
  };
  await timetable({});
  campus.set(index);
  await click($('.add-row'));
  const field = (name) => $(`.add-grid [name="${name}"]`);
  await type(field('start'), '18:00');
  await type(field('label'), 'Study');
  await type(field('where'), 'science');
  await submit($('.add-grid'));
  assert.deepEqual(profile.get().manual, []);
  assert.equal(field('where').validationMessage, 'Pick a stop, building or room from the list');
  await type(field('where'), ' Lecture Theater 19 ');
  await submit($('.add-grid'));
  assert.deepEqual(
    profile.get().manual.map((x) => [x.label, x.to]),
    [['Study', 'S17']],
  );
  await draw(html`<${Favourites} />`);
  await type($('#place-form input'), 'Lecture Theater 19');
  await submit($('#place-form'));
  assert.deepEqual(
    profile.get().places.map((x) => x.to),
    ['S17'],
  );
  render(null, root);
});

test('an exact name is a code or a label first, then another code, then an alias that only one place has', () => {
  const index = [
    { code: 'FOOD', label: 'Frontier', stopCode: 'FOOD', kind: 'landmark', aliases: ['canteen'] },
    { code: 'Frontier', label: 'Frontier Room', stopCode: 'BIZ2', kind: 'room', aliases: ['lt50', 'canteen'] },
    { code: 'LT19', label: 'Lecture Theatre 19', stopCode: 'S17', kind: 'building', aliases: ['lecture theater 19', 'old-50'] },
    { code: 'LT50', label: 'Lecture Theatre 50', stopCode: 'UTOWN', kind: 'building', aliases: ['utsrc-lt50'], codes: ['OLD-50'] },
  ];
  const found = (name) => placeNamed(index, name)?.code;
  for (const [name, code] of [
    ['frontier', 'FOOD'],
    ['Lecture Theater 19', 'LT19'],
    [' lt50 ', 'LT50'],
    ['old-50', 'LT50'],
    ['UTSRC-LT50', 'LT50'],
    ['canteen', undefined],
    ['lecture', undefined],
    ['', undefined],
  ])
    assert.equal(found(name), code, name);
});
