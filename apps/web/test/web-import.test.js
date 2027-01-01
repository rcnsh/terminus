import test from 'node:test';
import assert from 'node:assert/strict';
import { page, settle } from './_dom.mjs';
import { APPLY, PREVIEW, REVIEW, adds, group, replaces } from './_import.mjs';
import { useLang, web } from './_web.mjs';

page({ url: 'https://terminus.run/account/', html: '<div id="root"></div>' });
useLang('en');
Element.prototype.scrollIntoView = () => {};
Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });

const { html, render } = await web('assets/ui.js');
const { Timetable } = await web('account/settings-pages.js');
const { dropAccount } = await web('account/active-account.js');
const { campus, profile, startProfile, toastText } = await web('account/profile.js');

const LINK = 'https://nusmods.com/timetable/sem-2/share?CS2030=LEC:1';
const OTHER = `${LINK}&XX9999=LEC:1`;
const NEXT = 'd.e.f';
const lesson = (label) => ({ day: 1, arriveByMin: 600, endMin: 720, label, to: 'COM3', venue: 'COM3' });
const SAVED = { version: 1, places: [], trips: [lesson('CS2030'), lesson('MA2001')], manual: [], unresolved: [], share: LINK, clock: '24' };
const AFTER = { ...SAVED, trips: [lesson('CS2030')], share: OTHER };
const APPLIED = { alreadyApplied: false, profile: AFTER, unresolved: [], term: 'Sem 2', needsReimport: false, reimportReason: null };
const root = document.getElementById('root');
const $ = (sel) => document.querySelector(sel);
const click = async (el) => {
  el.click();
  await settle(10);
};

let asked = [];
globalThis.fetch = (path, init = {}) =>
  new Promise((ok, fail) => {
    const land = async () => settle(15);
    asked.push({
      path: String(path),
      method: init.method ?? 'GET',
      body: init.body && JSON.parse(init.body),
      answer: (data, status = 200) => (ok(Response.json(data, { status, headers: { etag: '"2"' } })), land()),
      lost: () => (fail(new TypeError('Failed to fetch')), land()),
    });
  });
const of = (path) => asked.filter((x) => x.path === path);
const sent = () => [of(PREVIEW).length, of(APPLY).length];
const dialog = () => $('.import-review');
const button = (kind) => $(`.import-review .confirm-actions .${kind}`);
const importButton = () => $('.link-field button');
const field = () => $('#share');
const says = () => $('.from-nusmods [role="status"]').textContent;
const error = () => $('.import-review [role="alert"]').textContent;
const labels = () => profile.get().trips.map((x) => x.label);

async function type(link) {
  field().value = link;
  field().dispatchEvent(new Event('input', { bubbles: true }));
  await settle(5);
}

async function open(doc = SAVED) {
  render(null, root);
  dropAccount();
  await settle(5);
  toastText.set(null);
  asked = [];
  campus.set({ stops: [{ code: 'COM3', name: 'COM 3' }], destinations: [], residences: [] });
  startProfile(structuredClone(doc), '"1"');
  render(html`<${Timetable} me=${{ term: 'Sem 1' }} />`, root);
  await settle(10);
  if (!field()) await click($('.tt-head .link-btn'));
}
async function read(link = OTHER) {
  await type(link);
  await click(importButton());
  return of(PREVIEW).at(-1);
}
async function asks(preview = replaces()) {
  await open();
  await (await read()).answer(preview);
}

test('a link that only adds is saved at once, and says what was added and what was left out', async () => {
  await open();
  await (await read()).answer(adds(1, [group('online', 2, '2 classes online or with no venue yet', 'Not added to your timetable')]));
  assert.equal(dialog(), null);
  assert.deepEqual(of(APPLY)[0].body, { share: OTHER, review: REVIEW });
  await of(APPLY)[0].answer({ ...APPLIED, profile: { ...SAVED, trips: [...SAVED.trips, lesson('XX9999')] } });
  assert.equal(says(), 'Imported 1 class for Sem 2. 2 classes online or with no venue yet. Not added to your timetable.');
  assert.deepEqual(sent(), [1, 1]);
});

test('a link that removes a class shows the server’s words in its order, and saves nothing until it is pressed', async () => {
  await asks();
  assert.ok(dialog().open);
  assert.equal($(`#${dialog().getAttribute('aria-labelledby')}`).textContent, 'Replace imported classes?');
  assert.equal(document.activeElement, $('#import-title'));
  assert.deepEqual(
    [...document.querySelectorAll('.import-groups section')].map((el) => [
      $(`#${el.getAttribute('aria-labelledby')}`).textContent,
      ...[...el.querySelectorAll('p, li > *')].map((x) => x.textContent),
    ]),
    [
      ['1 module not found', 'XX9999 has no classes in Sem 2'],
      ['Remove 1 class', 'MA2001', 'Wed 09:00–11:00 · LT19'],
      ['Keep 1 class', 'CS2030', 'Mon 10:00–12:00 · COM3-0120', 'Skipped'],
    ],
  );
  assert.equal(button('accent').textContent, 'Replace');
  assert.deepEqual(
    [sent(), labels()],
    [
      [1, 0],
      ['CS2030', 'MA2001'],
    ],
  );
  await click(button('accent'));
  assert.deepEqual(of(APPLY)[0].body, { share: OTHER, review: REVIEW });
  await of(APPLY)[0].answer(APPLIED);
  assert.deepEqual([dialog(), labels()], [null, ['CS2030']]);
  assert.equal(says(), 'Imported 1 class for Sem 2. 1 module not found. XX9999 has no classes in Sem 2.');
  assert.equal(document.activeElement, $('.from-nusmods [role="status"]'));
});

const CANCELS = {
  Cancel: () => click(button('ghost')),
  Escape: () => dialog().dispatchEvent(new Event('cancel', { cancelable: true })),
  'a press outside': () => click(dialog()),
  'leaving the page': () => render(null, root),
  'another tab of the app': () => window.dispatchEvent(new Event('hashchange')),
  'signing out': () => {
    render(null, root);
    dropAccount();
  },
};
for (const [name, cancel] of Object.entries(CANCELS))
  test(`${name} closes the question, sends nothing more and keeps the timetable`, async () => {
    await asks();
    const press = button('accent');
    await cancel();
    await settle(10);
    assert.equal(dialog(), null);
    await click(press);
    assert.deepEqual([sent(), asked.length], [[1, 0], 1]);
    if (profile.get()) assert.deepEqual(labels(), ['CS2030', 'MA2001']);
    if (field()) assert.equal(field().value, OTHER, 'the link is still there');
  });

const LEAVES = {
  'changing the link': () => type(LINK),
  Cancel: () => click($('.tt-head .link-btn')),
  'leaving the page': () => render(null, root),
  'another tab of the app': () => window.dispatchEvent(new Event('hashchange')),
  'an account switch': () => {
    dropAccount();
    startProfile(structuredClone(SAVED), '"9"');
  },
};
for (const [name, leave] of Object.entries(LEAVES))
  for (const [kind, answer] of Object.entries({ adds: adds(), replaces: replaces() }))
    test(`${name} while the link is read: an answer that ${kind} classes changes nothing`, async () => {
      await open();
      const reading = await read();
      await leave();
      await reading.answer(answer);
      assert.deepEqual([dialog(), sent()], [null, [1, 0]]);
      assert.deepEqual(labels(), ['CS2030', 'MA2001']);
    });

test('a question still open for an account that has gone sends nothing', async () => {
  await asks();
  dropAccount();
  startProfile({ ...SAVED, trips: [] }, '"9"');
  await settle(10);
  if (button('accent')) await click(button('accent'));
  assert.deepEqual([dialog(), sent(), labels()], [null, [1, 0], []]);
});

test('two quick presses send one apply', async () => {
  await asks();
  const press = button('accent');
  press.click();
  press.click();
  await settle(10);
  await click(press);
  assert.deepEqual(sent(), [1, 1]);
  assert.equal(button('ghost').disabled, true, 'nothing to cancel once it is being saved');
  await dialog().dispatchEvent(new Event('cancel', { cancelable: true }));
  await settle(5);
  assert.ok(dialog(), 'and Escape does not hide it');
});

test('a timetable changed meanwhile shows the reason and the new preview, and asks again with it', async () => {
  await asks();
  await click(button('accent'));
  const preview = replaces({ review: NEXT, title: 'Update your timetable?', action: 'Update' });
  await of(APPLY)[0].answer({ error: 'your timetable changed after you checked this import', preview }, 409);
  assert.equal(error(), 'Your timetable changed after you checked this import.');
  assert.deepEqual([$('#import-title').textContent, button('accent').textContent], ['Update your timetable?', 'Update']);
  assert.deepEqual(labels(), ['CS2030', 'MA2001']);
  await click(button('accent'));
  assert.equal(of(APPLY)[1].body.review, NEXT);
});

test('an import that only adds asks when the timetable changed meanwhile, even if the new preview would not', async () => {
  await open();
  await (await read()).answer(adds());
  await of(APPLY)[0].answer({ error: 'what this link imports changed', preview: { ...adds(), review: NEXT } }, 409);
  assert.equal(error(), 'What this link imports changed.');
  await click(button('accent'));
  assert.equal(of(APPLY)[1].body.review, NEXT);
});

for (const [name, fail, words] of [
  ['a lost reply', (x) => x.lost(), "Couldn't reach terminus. Check your connection."],
  ['other devices saving', (x) => x.answer({ error: 'other devices kept saving' }, 409), 'Other devices kept saving.'],
  ['NUSMods being down', (x) => x.answer({ error: 'NUSMods did not answer' }, 502), 'NUSMods did not answer.'],
]) {
  test(`after ${name} the same request goes again from the question`, async () => {
    await asks();
    await click(button('accent'));
    await fail(of(APPLY)[0]);
    assert.equal(error(), words);
    await click(button('accent'));
    assert.deepEqual(of(APPLY)[1].body, of(APPLY)[0].body);
    await of(APPLY)[1].answer({ ...APPLIED, alreadyApplied: true });
    assert.deepEqual([dialog(), labels(), sent()], [null, ['CS2030'], [1, 2]]);
  });

  test(`after ${name} Import sends the same request again when nothing was asked`, async () => {
    await open();
    await (await read()).answer(adds());
    await fail(of(APPLY)[0]);
    assert.deepEqual([says(), field().value], [words, OTHER]);
    await click(importButton());
    assert.deepEqual(of(APPLY)[1].body, of(APPLY)[0].body);
    await of(APPLY)[1].answer({ ...APPLIED, alreadyApplied: true });
    assert.deepEqual([labels(), sent()], [['CS2030'], [1, 2]]);
  });
}

test('Cancel after a lost reply reads the timetable, because it may have been saved', async () => {
  await asks();
  await click(button('accent'));
  await of(APPLY)[0].lost();
  await click(button('ghost'));
  assert.deepEqual([sent(), of('/api/me/profile').map((x) => x.method)], [[1, 1], ['GET']]);
  await of('/api/me/profile')[0].answer(AFTER);
  assert.deepEqual(labels(), ['CS2030']);
});

const REFUSED = { error: 'your timetable changed after you checked this import', preview: replaces({ review: NEXT }) };
const ENDS = {
  'a lost reply': [(x) => x.lost(), "Couldn't reach terminus. Check your connection."],
  'a 409': [(x) => x.answer(REFUSED, 409), 'Your timetable changed after you checked this import.'],
};
const goTo = async (hash) => {
  history.replaceState(null, '', hash);
  window.dispatchEvent(new Event('hashchange'));
  await settle(10);
};
const reads = () => of('/api/me/profile').length;

for (const [name, [end, words]] of Object.entries(ENDS)) {
  test(`${name} while the question is open: Cancel reads the timetable once`, async () => {
    await asks();
    await click(button('accent'));
    await end(of(APPLY)[0]);
    assert.equal(reads(), 0);
    await click(button('ghost'));
    assert.equal(reads(), 1);
    await of('/api/me/profile')[0].answer(AFTER);
    assert.deepEqual([labels(), dialog()], [['CS2030'], null]);
  });

  for (const [kind, preview] of Object.entries({ asked: replaces(), 'not asked': adds() }))
    test(`${name} on another page, ${kind}: said once there, kept on the form, and no question comes back`, async () => {
      await goTo('#timetable');
      await open();
      await (await read()).answer(preview);
      if (kind === 'asked') await click(button('accent'));
      await goTo('#stops');
      assert.equal(dialog(), null, 'the question goes with its page');
      await end(of(APPLY)[0]);
      assert.deepEqual([dialog(), toastText.get()?.text, reads()], [null, words, 1]);
      await goTo('#timetable');
      assert.deepEqual([dialog(), says(), field().value], [null, words, OTHER]);
      await click(importButton());
      assert.deepEqual(sent(), [2, 1], 'the link is checked again');
    });

  test(`${name} after coming back to the page is said in the question`, async () => {
    await goTo('#timetable');
    await asks();
    await click(button('accent'));
    await goTo('#stops');
    await goTo('#timetable');
    assert.equal(button('accent').textContent, 'Saving…');
    await end(of(APPLY)[0]);
    assert.deepEqual([error(), toastText.get()], [words, null]);
  });

  test(`${name} still shows when the browser closed the question while it was being saved`, async () => {
    await asks();
    await click(button('accent'));
    dialog().close();
    await settle(10);
    assert.ok(dialog().open);
    assert.equal(document.activeElement, $('#import-title'));
    dialog().close();
    dialog().scrollTop = 50;
    await end(of(APPLY)[0]);
    assert.deepEqual([dialog().open, error(), button('ghost').disabled], [true, words, false]);
    assert.equal(dialog().scrollTop, 0, 'the reason is in view');
  });
}

test('an import that is saved after its page was left updates the timetable and says nothing elsewhere', async () => {
  await goTo('#timetable');
  await asks();
  await click(button('accent'));
  await goTo('#stops');
  assert.equal(dialog(), null);
  await of(APPLY)[0].answer(APPLIED);
  assert.deepEqual([labels(), dialog(), toastText.get(), reads()], [['CS2030'], null, null, 0]);
});

test('a question the browser closed while it was being saved goes once the save lands', async () => {
  await asks();
  await click(button('accent'));
  assert.equal(dialog().getAttribute('closedby'), 'none');
  dialog().close();
  await settle(10);
  await of(APPLY)[0].answer(APPLIED);
  assert.deepEqual([dialog(), labels(), sent()], [null, ['CS2030'], [1, 1]]);
});

test('the reason an import was refused scrolls with the classes, away from the buttons', async () => {
  await asks();
  await click(button('accent'));
  await of(APPLY)[0].answer(REFUSED, 409);
  assert.ok($('.import-groups [role="alert"]').textContent);
  assert.equal($('.confirm-actions [role="alert"]'), null);
});

test('a reply that lands after the page was left updates the timetable, and a failure is still said', async () => {
  await asks();
  await click(button('accent'));
  render(null, root);
  await of(APPLY)[0].answer(APPLIED);
  assert.deepEqual(labels(), ['CS2030']);
  await asks();
  await click(button('accent'));
  render(null, root);
  await of(APPLY)[0].answer({ error: 'NUSMods did not answer' }, 502);
  assert.deepEqual([toastText.get()?.text, sent()], ['NUSMods did not answer.', [1, 1]]);
});

for (const status of [400, 413, 422, 502, 429])
  test(`a ${status} says the server’s words and keeps the link, for the preview and for saving`, async () => {
    await open();
    await (await read()).answer(replaces());
    await click(button('accent'));
    await of(APPLY)[0].answer({ error: `refused with ${status}` }, status);
    assert.equal(error(), `Refused with ${status}.`);
    await click(button('ghost'));
    assert.equal(field().value, OTHER);
    if (status === 429) return;
    await click(importButton());
    await of(PREVIEW)[1].answer({ error: `refused with ${status}` }, status);
    assert.deepEqual([says(), field().value, dialog()], [`Refused with ${status}.`, OTHER, null]);
  });
