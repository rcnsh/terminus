import test from 'node:test';
import assert from 'node:assert/strict';
import { $, CARD, ME, NINE, PROFILE, cardText, drawn, openApp, setNow } from './_app.mjs';
import { CAMPUS } from './_campus.mjs';
import { settle } from './_dom.mjs';
import { refreshed } from './_world.mjs';
import NEEDS from '../../../fixtures/answers/needs-stop.json' with { type: 'json' };
import NEEDS_ZH from '../../../fixtures/answers/zh/needs-stop.json' with { type: 'json' };
import LIST from '../../../fixtures/answers/day-needs-stop.json' with { type: 'json' };

const [FIRST, LESSON] = LIST.items;
const ALONE = { ...LIST, items: [LESSON] };
const PLACED = { ...LIST, items: [{ ...FIRST, key: '4:660:CLB', title: 'HSI1000 @ E-Hybrid_B', to: 'CLB', startsAt: LESSON.startsAt }] };
const HYBRID = { ...LESSON.choose.lesson, weeks: [3, 4, 5] };
const OTHER = { ...HYBRID, venue: 'E-Hybrid_A', arriveByMin: 840, endMin: 900 };
const doc = (unresolved = [OTHER, HYBRID]) => ({ ...PROFILE, manual: [], usual: [], once: [], home: null, unresolved });

const dialog = () => $('dialog.confirm-dialog');
const titles = () => [...document.querySelectorAll('#tab-now .today-item .title')].map((x) => x.textContent);
const click = async (button) => {
  button.click();
  await settle(30);
  await drawn();
};
const profileAsks = (app, method) => app.asked.filter((x) => x.path === '/api/me/profile' && x.method === method);

async function opened({ next = NEEDS, list = ALONE, saved = doc(), lang = 'en', me = ME } = {}) {
  setNow(NINE);
  const app = await openApp({ held: ['/api/me/profile'], lang, me });
  await app.day()[0].answer(list);
  await app.next()[0].answer(next);
  const pressing = async (button) => {
    await click(button);
    for (const x of app.asked) {
      if (x.done) continue;
      if (x.path === '/api/campus') await x.answer(CAMPUS);
      if (x.path === '/api/me/profile' && x.method === 'GET') await x.answer(saved, { headers: { etag: '"1"' } });
    }
    await settle(30);
    await drawn();
  };
  return { app, pressing };
}

async function moveTo(me, accountTag) {
  me.accountTag = accountTag;
  dispatchEvent(Object.assign(new Event('storage'), { key: 'terminus.account', newValue: 'other' }));
  await settle(30);
  await drawn();
}

async function pick(code) {
  choose(code);
  await drawn();
  submit();
  await settle(30);
  await drawn();
}

function choose(code) {
  const select = dialog().querySelector('select');
  select.value = code;
  select.dispatchEvent(new Event('change', { bubbles: true }));
}

const submit = () =>
  dialog()
    .querySelector('form')
    .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));

test('the card says which class needs a stop and when, in either language, and Today has its row', async () => {
  await opened();
  assert.match(cardText(), /Thu · 11:00.*HSI1000 needs a stop.*Choose where to get off for your hybrid class\./);
  assert.equal($('#tab-now .choose-stop').textContent, 'Choose a stop');
  assert.deepEqual(titles(), ['HSI1000']);
  assert.equal($('#tab-now .choose-today').getAttribute('aria-label'), 'Choose a stop, HSI1000');
  assert.equal($('#tab-now .remove-today'), null);
  await opened({ next: NEEDS_ZH, lang: 'zh' });
  assert.match(cardText(), /周四 · 11:00.*HSI1000 需要选择车站/);
  assert.equal($('#tab-now .choose-stop').textContent, '选择车站');
});

for (const [from, selector, next, list] of [
  ['the card', '.choose-stop', NEEDS, ALONE],
  ['its row under a trip', '.choose-today', CARD, LIST],
])
  test(`${from} opens that very lesson, and the choice brings the new journey back to Now`, async () => {
    const { app, pressing } = await opened({ next, list });
    const button = $(`#tab-now ${selector}`);
    button.focus();
    await pressing(button);
    dialog().querySelector('.confirm-actions .ghost').click();
    await drawn();
    assert.equal(document.activeElement, button, 'Cancel goes back to the button');
    await pressing(button);
    assert.match(dialog().textContent, /HSI1000 @ E-Hybrid_B.*Thursday 11:00–13:00/);
    await refreshed();
    const [lateNext, lateDay] = [app.next().at(-1), app.day().at(-1)];
    await pick('CLB');
    const [put] = profileAsks(app, 'PUT');
    assert.deepEqual(put.body.unresolved, [OTHER]);
    assert.deepEqual(put.body.trips, [
      { day: 4, arriveByMin: 660, endMin: 780, weeks: [3, 4, 5], to: 'CLB', label: 'HSI1000 @ E-Hybrid_B', venue: 'E-Hybrid_B' },
    ]);
    const asked = app.next().length;
    await put.answer(put.body, { headers: { etag: '"2"' } });
    await settle(30);
    assert.equal(dialog(), null);
    await drawn();
    assert.equal(document.activeElement.id, 'today-title');
    assert.equal(app.next().length, asked + 1, 'one new card');
    await app.day().at(-1).answer(PLACED);
    await app.next().at(-1).answer(CARD);
    assert.deepEqual(titles(), ['HSI1000 @ E-Hybrid_B']);
    await lateDay.answer(list);
    await lateNext.answer(NEEDS);
    assert.deepEqual(titles(), ['HSI1000 @ E-Hybrid_B'], 'a list asked for before the choice changes nothing');
    assert.doesNotMatch(cardText(), /needs a stop/);
  });

test('a choice that could not be saved says so in the dialog and keeps it open', async () => {
  const { app, pressing } = await opened();
  await pressing($('#tab-now .choose-stop'));
  await pick('CLB');
  await profileAsks(app, 'PUT')[0].answer({ error: 'busy' }, { status: 503 });
  for (const x of profileAsks(app, 'GET')) if (!x.done) await x.answer(doc());
  await settle(30);
  assert.equal(dialog().querySelector('[role="alert"]').textContent, 'Not saved. Busy.');
  assert.equal(dialog().querySelector('select').value, 'CLB');
  const done = dialog().querySelector('[type="submit"]');
  assert.equal(done.disabled, false);
  assert.equal(document.activeElement, done, 'ready to try again');
  assert.equal(document.getElementById(done.getAttribute('aria-describedby')).textContent, 'Not saved. Busy.');
  assert.match(cardText(), /needs a stop/);
});

for (const [how, close] of [
  ['its button', () => dialog().querySelector('.confirm-actions .ghost').click()],
  ['a click outside', () => dialog().dispatchEvent(new Event('click'))],
  ['another tab', () => dispatchEvent(new Event('hashchange'))],
])
  test(`a dialog closed by ${how} while it saves still says that the choice was not saved`, async () => {
    const { app, pressing } = await opened();
    await pressing($('#tab-now .choose-stop'));
    await pick('CLB');
    assert.equal(dialog().querySelector('.confirm-actions .ghost').textContent, 'Close');
    close();
    await drawn();
    assert.equal(dialog(), null);
    await pressing($('#tab-now .choose-stop'));
    assert.equal(dialog(), null);
    assert.equal($('.toast').textContent, 'Saving…', 'still on its way');
    await profileAsks(app, 'PUT')[0].answer({ error: 'busy' }, { status: 503 });
    for (const x of profileAsks(app, 'GET')) if (!x.done) await x.answer(doc());
    await settle(30);
    assert.match($('.toast').textContent, /^Not saved\. Busy\./);
    assert.match(cardText(), /needs a stop/);
    await pressing($('#tab-now .choose-stop'));
    assert.ok(dialog(), 'it can be chosen again');
  });

for (const isClosed of [true, false])
  test(`a stop saved as the page moves to another account is not called unsaved${isClosed ? '' : ', and its dialog goes'}`, async () => {
    const me = { ...ME };
    const { app, pressing } = await opened({ me });
    await pressing($('#tab-now .choose-stop'));
    await pick('CLB');
    if (isClosed) dialog().querySelector('.confirm-actions .ghost').click();
    const [put] = profileAsks(app, 'PUT');
    await moveTo(me, 'tag-b');
    assert.notEqual(app.next().at(-1).done, true, 'the other account is asked about');
    await put.answer(put.body, { headers: { etag: '"2"' } });
    await settle(30);
    await drawn();
    assert.equal(dialog(), null);
    assert.doesNotMatch(document.body.textContent, /Not saved/);
  });

test('a dialog left open goes when the page moves to another account, and Done as it moves sets no stop there', async () => {
  const me = { ...ME };
  const { app, pressing } = await opened({ me });
  await pressing($('#tab-now .choose-stop'));
  choose('CLB');
  await drawn();
  const { onAccountDropped } = await app.load('account/active-account.js');
  const { startProfile } = await app.load('account/profile.js');
  let wasOpen = false;
  onAccountDropped(() => {
    if (wasOpen) return;
    wasOpen = Boolean(dialog());
    startProfile(doc(), '"1"');
    submit();
  });
  await moveTo(me, 'tag-b');
  assert.ok(wasOpen, 'Done was pressed before the page was drawn again');
  assert.equal(dialog(), null);
  assert.deepEqual(profileAsks(app, 'PUT'), []);
  assert.doesNotMatch(document.body.textContent, /Not saved|another device/);
});

test('a stop still being saved for one account can be chosen on the next, and stays on its way there', async () => {
  const me = { ...ME };
  const { app, pressing } = await opened({ me });
  await pressing($('#tab-now .choose-stop'));
  await pick('CLB');
  const [first] = profileAsks(app, 'PUT');
  await moveTo(me, 'tag-b');
  await app.day().at(-1).answer(ALONE);
  await app.next().at(-1).answer(NEEDS);
  await pressing($('#tab-now .choose-stop'));
  assert.ok(dialog());
  await pick('CLB');
  assert.equal(profileAsks(app, 'PUT').length, 2);
  dialog().querySelector('.confirm-actions .ghost').click();
  await drawn();
  await first.answer(first.body, { headers: { etag: '"2"' } });
  await settle(30);
  await pressing($('#tab-now .choose-stop'));
  assert.equal(dialog(), null);
  assert.equal($('.toast').textContent, 'Saving…');
});

test('each of two stops being saved is still on its way when pressed again', async () => {
  const second = {
    ...LESSON,
    key: 'second',
    title: 'GEA1000',
    choose: { ...LESSON.choose, lesson: { ...LESSON.choose.lesson, module: 'GEA1000' } },
  };
  const { app, pressing } = await opened({
    list: { ...LIST, items: [LESSON, second] },
    saved: doc([HYBRID, { ...HYBRID, module: 'GEA1000' }]),
  });
  const press = async (title) => {
    await pressing($(`#tab-now .choose-today[aria-label="Choose a stop, ${title}"]`));
    return [dialog(), $('.toast')?.textContent];
  };
  const place = async (title) => {
    await press(title);
    await pick('CLB');
    dialog().querySelector('.confirm-actions .ghost').click();
    await drawn();
  };
  await place('HSI1000');
  await place('GEA1000');
  assert.deepEqual(await press('HSI1000'), [null, 'Saving…']);
  const [put] = profileAsks(app, 'PUT');
  await put.answer(put.body, { headers: { etag: '"2"' } });
  await settle(30);
  await drawn();
  assert.equal(profileAsks(app, 'PUT').length, 2);
  assert.deepEqual(await press('GEA1000'), [null, 'Saving…']);
});

test('a class placed on another device meanwhile opens nothing and asks for the new day', async () => {
  const { app, pressing } = await opened({ saved: doc([OTHER]) });
  const asked = app.day().length;
  await pressing($('#tab-now .choose-stop'));
  assert.equal(dialog(), null);
  assert.equal(app.day().length, asked + 1);
  assert.match($('.toast').textContent, /changed on another device/);
});

for (const moment of ['that failed', 'being saved', 'whose reply is then lost', 'being read back'])
  test(`a bus choice ${moment} and the open dialog both go when the page moves to another account`, async () => {
    const me = { ...ME };
    const { app, pressing } = await opened({ next: CARD, me });
    await click($('.app-card .compare button'));
    const [bus] = document.querySelectorAll('.app-card .bus-row[aria-pressed="true"] ~ .bus-row');
    await click(bus);
    const step = app.asked.find((x) => x.path === '/api/me/step');
    if (moment === 'that failed') await step.answer({ error: 'That bus has gone' }, { status: 409 });
    if (moment === 'being read back') await step.fails();
    const said = { 'that failed': /That bus has gone\./, 'being read back': /Checking…/ }[moment] ?? /Saving…/;
    assert.match($('.app-card .buses').textContent, said);
    const back = moment === 'being read back' ? app.next().at(-1) : null;
    await pressing($('#tab-now .choose-today'));
    assert.ok(dialog());
    await moveTo(me, 'tag-b');
    assert.equal(dialog(), null);
    for (const x of app.next()) if (!x.done && x !== back) await x.answer(CARD);
    await back?.answer(CARD);
    if (moment === 'being saved') await step.answer(CARD);
    if (moment === 'whose reply is then lost') await step.fails();
    await settle(30);
    await drawn();
    if (!$('.app-card .buses')) await click($('.app-card .compare button'));
    assert.ok($('.app-card .bus-row'));
    assert.equal($('.app-card .choice-note'), null);
    assert.doesNotMatch($('.app-card').textContent, /Saving…|Checking…/);
    assert.equal($('.app-card .bus-row:not([aria-pressed="true"])').getAttribute('aria-disabled'), 'false');
  });
