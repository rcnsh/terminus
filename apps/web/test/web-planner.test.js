import test from 'node:test';
import assert from 'node:assert/strict';
import { $, CARD, DAY, ME, NINE, cardText, drawn, fakePlace, fixAt, minutes, openApp, setNow } from './_app.mjs';
import { pass } from './_clock.mjs';
import { web } from './_web.mjs';

const { LAST_MINUTE, minuteOf, minuteToday, suggestedMinute } = await web('app/timing.js');
const PLACES = [
  { key: 'gym', label: 'Gym' },
  { key: 'dorm', label: 'Dorm' },
];
const CAMPUS = {
  stops: [],
  residences: [],
  destinations: [
    { kind: 'stop', code: 'COM3', label: 'COM 3', stopCode: 'COM3' },
    { kind: 'stop', code: 'KRMRT', label: 'Kent Ridge MRT', stopCode: 'KRMRT' },
    { kind: 'room', code: 'COM1-0212', label: 'Seminar Room 1', stopCode: 'COM3' },
  ],
};
const answerOf = (title, more = {}) => ({
  ...CARD,
  places: PLACES,
  searchFrom: 'PGP',
  ...more,
  card: { ...CARD.card, journey: null, kind: null, step: null, actions: [], title },
});

const tap = async (el) => {
  el.click();
  await drawn();
};
const box = (label) => $(`.where-box input[aria-label="${label}"]`);
const chip = (label) => [...document.querySelectorAll('.app-chips button')].find((x) => x.textContent === label);
const from = () => $('#trip-from')?.textContent;
const by = () => $('#trip-arrive')?.textContent;
const clearOf = (id) => $(`#${id}`).parentElement.querySelector('.trip-x');
const type = async (input, value) => {
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await drawn();
};
const pick = async (label, value) => {
  await type(box(label), value);
  box(label).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await drawn();
};
const setTime = async (value) => {
  await type($('#trip-by'), value);
  $('.trip-by').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await drawn();
};

const COMPOSING = [{ isComposing: true }, { keyCode: 229 }];

async function opened(options = {}) {
  setNow(NINE);
  const app = await openApp(options);
  await app.day()[0].answer(DAY);
  await app.next()[0].answer(answerOf('The plan', options.first));
  const search = async () => {
    await tap($('.chip-search'));
    await app.asked.find((x) => x.path === '/api/campus' && !x.done)?.answer(CAMPUS);
  };
  const query = () => app.next().at(-1).query;
  return { app, search, query, answers: (title, more) => app.next().at(-1).answer(answerOf(title, more)) };
}

test('Elsewhere puts the cursor in To, with the automatic start above it, and picking To asks at once with nothing else', async () => {
  const { app, search, query, answers } = await opened();
  assert.equal($('.where-box'), null);
  await search();
  assert.equal(document.activeElement, box('To'));
  assert.equal(from(), 'From PGP');
  assert.equal($('.trip-start .trip-k').textContent, 'To');
  assert.equal(app.next().length, 1);
  await pick('To', 'COM 3');
  assert.deepEqual([app.next().length, query()], [2, { to: 'COM3' }]);
  await answers('To COM 3', { searchFrom: 'Current location' });
  assert.match(cardText(), /To COM 3/);
  assert.deepEqual([box('To'), from(), by()], [null, 'From Current location', 'Arrive by']);
});

test('with no automatic start, From says to choose one', async () => {
  const { search } = await opened({ first: { searchFrom: null } });
  await search();
  assert.equal(from(), 'From Choose start');
});

test('a start chosen before To goes with it, by favourite or by code, without the location, and × goes back to automatic', async () => {
  const { app, search, query, answers } = await opened({ place: fakePlace({ kept: fixAt(1.29) }) });
  await search();
  await tap($('#trip-from'));
  assert.equal(document.activeElement, box('From'));
  assert.equal($('.trip-start .trip-k').textContent, 'From');
  assert.deepEqual(
    [...document.querySelectorAll('.trip-start [role="option"]')].map((x) => x.textContent),
    ['Gym', 'Dorm'],
  );
  await pick('From', 'Dorm');
  assert.deepEqual([from(), document.activeElement, app.next().length], ['From Dorm', box('To'), 1]);
  await pick('To', 'Gym');
  assert.deepEqual(query(), { place: 'gym', fromPlace: 'dorm' });
  await answers('From Dorm');
  await tap($('#trip-from'));
  await pick('From', 'COM1-0212');
  assert.deepEqual([from(), query()], ['From COM1-0212', { place: 'gym', from: 'COM1-0212' }]);
  await tap(clearOf('trip-from'));
  assert.deepEqual([from(), query().from, query().lat], ['From PGP', undefined, '1.2900']);
});

for (const [name, leave, place] of [
  ['Next', () => chip('Next'), undefined],
  ['a favourite', () => chip('Dorm'), 'dorm'],
  ['the same favourite', () => chip('Gym'), 'gym'],
])
  test(`${name} drops the start and the deadline`, async () => {
    const { search, query, answers } = await opened();
    await tap(chip('Gym'));
    await answers('To Gym');
    await tap($('#trip-from'));
    await pick('From', 'Dorm');
    await tap($('#trip-arrive'));
    await setTime('10:30');
    assert.deepEqual(query(), { place: 'gym', fromPlace: 'dorm', arriveBy: String(Date.parse('2026-08-27T10:30:00+08:00')) });
    await answers('Planned');
    await tap(leave());
    assert.deepEqual(query(), place ? { place } : {});
    await answers('Automatic');
    if (!place) await search();
    assert.deepEqual([from(), by()], ['From PGP', 'Arrive by']);
  });

test('Arrive by takes a later time today with no write, refuses one that has passed, and can be cleared', async () => {
  const { app, query, answers } = await opened();
  await tap(chip('Gym'));
  await answers('To Gym');
  await tap($('#trip-arrive'));
  assert.equal($('#trip-by').value, '09:30');
  const before = app.next().length;
  await setTime('08:59');
  assert.equal($('.trip-error').textContent, 'Choose a later time today.');
  assert.equal(app.next().length, before);
  await setTime('14:00');
  assert.deepEqual(query(), { place: 'gym', arriveBy: String(Date.parse('2026-08-27T14:00:00+08:00')) });
  assert.equal(by(), 'Arrive by 14:00');
  await tap(clearOf('trip-arrive'));
  assert.deepEqual([query(), by()], [{ place: 'gym' }, 'Arrive by']);
  assert.deepEqual(
    app.asked.filter((x) => x.method !== 'GET'),
    [],
  );
});

test('the card kept for a place is not shown for a search from somewhere else', async () => {
  const { answers } = await opened({ keptNext: answerOf('Kept') });
  await tap(chip('Gym'));
  await answers('To Gym');
  await tap($('#trip-from'));
  await pick('From', 'Dorm');
  assert.equal($('.app-card').classList.contains('loading'), true);
  assert.doesNotMatch($('.app-card').textContent, /Kept|To Gym/);
});

test('a refused start says why in the card', async () => {
  const { app } = await opened();
  await tap(chip('Gym'));
  await tap($('#trip-from'));
  await pick('From', 'Dorm');
  await app.next().at(-1).answer({ error: 'choose one starting point' }, { status: 400 });
  await app.day().at(-1).answer(DAY);
  assert.match(cardText(), /Choose one starting point\./);
});

test('Escape leaves From as it was, and closing Elsewhere forgets what was chosen in it', async () => {
  const { search } = await opened();
  await search();
  await tap($('#trip-from'));
  box('From').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await drawn();
  assert.deepEqual([from(), document.activeElement], ['From PGP', box('To')]);
  await tap($('#trip-from'));
  await pick('From', 'Dorm');
  await tap($('.chip-search'));
  assert.equal($('.where-box'), null);
  await search();
  assert.equal(from(), 'From PGP');
});

for (const init of COMPOSING)
  test(`keys that belong to a Chinese keyboard pick and close nothing in From: ${Object.keys(init)[0]}`, async () => {
    const { search } = await opened();
    await search();
    await tap($('#trip-from'));
    await type(box('From'), 'Dorm');
    for (const key of ['ArrowDown', 'Enter', 'Escape']) {
      const isLeft = box('From').dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
      await drawn();
      assert.deepEqual([isLeft, box('From')?.value], [true, 'Dorm'], key);
    }
    await pick('From', 'Dorm');
    assert.equal(from(), 'From Dorm');
  });

test('another account starts with no destination, start or deadline from the one before', async () => {
  const me = { ...ME };
  const { app, query, answers } = await opened({ me });
  await tap(chip('Gym'));
  await answers('To Gym');
  await tap($('#trip-from'));
  await pick('From', 'Dorm');
  const late = app.next().at(-1);
  me.accountTag = 'tag-b';
  await app.hear({ kind: 'account' });
  await pass(120);
  await drawn();
  assert.deepEqual([$('.where-box'), query()], [null, {}]);
  await late.answer(answerOf('Of the first account'));
  assert.doesNotMatch($('#tab-now').textContent, /Of the first account|Dorm/);
});

test('a start chosen before To goes when the account changes', async () => {
  const me = { ...ME };
  const { app, search } = await opened({ me });
  await search();
  await tap($('#trip-from'));
  await pick('From', 'Dorm');
  me.accountTag = 'tag-b';
  await app.hear({ kind: 'account' });
  await pass(120);
  await drawn();
  assert.equal($('.where-box'), null);
});

test('the planner is in Chinese too', async () => {
  const { search } = await opened({ lang: 'zh', first: { searchFrom: '当前位置' } });
  await search();
  assert.deepEqual([from(), by(), Boolean(box('目的地'))], ['出发地 当前位置', '最晚到达', true]);
  await tap($('#trip-arrive'));
  await setTime('14:00');
  assert.equal(by(), '14:00 前到达');
});

test('a time is a whole minute of today in Singapore, wherever the phone is', () => {
  const at = (clock) => Date.parse(`2026-08-27T${clock}+08:00`);
  assert.equal(minuteOf(at('00:00:30')), 0);
  assert.equal(minuteToday(30, at('00:10:20')), at('00:30:00'));
  assert.equal(minuteToday(LAST_MINUTE, at('23:58:00')), at('23:59:00'));
  assert.equal(suggestedMinute(NINE), 9 * 60 + 30);
  assert.equal(suggestedMinute(NINE + minutes(1)), 9 * 60 + 35);
  assert.equal(suggestedMinute(at('23:50:00')), LAST_MINUTE);
});

test('editing From in a new search leaves the previous favourite alone until To is chosen', async () => {
  const { app, search, answers, query } = await opened();
  await tap(chip('Gym'));
  await answers('To Gym');
  const count = app.next().length;
  await search();
  await tap($('#trip-from'));
  await pick('From', 'Dorm');
  assert.equal(app.next().length, count);
  assert.equal(document.activeElement, box('To'));
  await pick('To', 'COM1-0212');
  assert.deepEqual(query(), { to: 'COM1-0212', fromPlace: 'dorm' });
});
