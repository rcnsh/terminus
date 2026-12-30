import test from 'node:test';
import assert from 'node:assert/strict';
import { $, CARD, DAY, NINE, drawn, everyHalfMinute, fakePlace, fixAt, minutes, openApp, setNow } from './_app.mjs';
import { pass } from './_clock.mjs';
import { useLang, web } from './_web.mjs';
import { MAX_FIX_ACC_M } from '../../api/src/config.ts';

const { t } = await web('account/dom.js');
test.beforeEach(() => setNow(NINE));

const HERE = 1.29;
const FAR = 1.292;
const ASK = 'Use your location to see stops near you.';
const CONTINUE = 'Continue';
const FINDING = 'Finding where you are…';
const stopNamed = (name) => ({ stops: [{ stop: { code: name, name }, board: [] }] });
const lats = (app) => app.nearby().map((x) => (x.query.lat ? Number(x.query.lat) : null));
const signs = () => [...document.querySelectorAll('#tab-nearby .plate-name')].map((n) => n.textContent.trim());
const text = () => $('#tab-nearby .nb-tab').textContent;
const continueButton = () => [...document.querySelectorAll('#tab-nearby button')].find((b) => b.textContent === CONTINUE);
const skeleton = () => Boolean($('#tab-nearby [aria-busy]'));
const open = async (options) => {
  const place = fakePlace(options);
  const app = await openApp({ place, hash: '#nearby' });
  return { place, app };
};

const NO_HOME = 'turn on location, or add a home stop in Settings';
const answerAll = async (app, answered = 0) => {
  const asked = app.nearby();
  for (const x of asked.slice(answered)) {
    if (Number(x.query.acc) > MAX_FIX_ACC_M) await x.answer({ error: NO_HOME }, { status: 400 });
    else await x.answer(stopNamed('PGP'));
  }
  return asked.length;
};
const comeBack = async () => {
  document.dispatchEvent(new Event('visibilitychange'));
  await drawn();
};

const quietFor = async (app) => {
  for (let i = 0; i < 3; i++) {
    await drawn();
    assert.deepEqual(lats(app), []);
    assert.equal($('#tab-nearby .nb-none').textContent, ASK);
    assert.deepEqual(signs(), []);
    await everyHalfMinute();
    await pass(30_000);
  }
};

const startPolls = async (app) => {
  await app.day()[0].answer(DAY);
  await app.next()[0].answer(CARD);
};

test('allowed, with a place known: asked for at once, and once more when the new fix is far from it', async () => {
  const { place, app } = await open({ kept: fixAt(HERE, { ageMs: minutes(2) }) });
  assert.deepEqual(lats(app), [HERE]);
  assert.equal(skeleton(), true);
  assert.doesNotMatch(text(), /Finding/);
  await app.nearby()[0].answer(stopNamed('PGP'));
  await place.arrives(fixAt(FAR));
  assert.deepEqual(lats(app), [HERE, FAR]);
  await app.nearby()[1].answer(stopNamed('COM3'));
  assert.match(signs().join(), /COM3/);
  await place.arrives(fixAt(1.3));
  assert.equal(app.nearby().length, 2);
});

test('allowed, with none known: the skeleton says the place is being found, and the fix is what is asked with', async () => {
  const { place, app } = await open();
  await pass(150);
  await drawn();
  assert.deepEqual(lats(app), []);
  assert.equal(skeleton(), true);
  assert.match(text(), new RegExp(FINDING));
  await place.arrives(fixAt(HERE));
  assert.deepEqual(lats(app), [HERE]);
  assert.doesNotMatch(text(), /Finding/);
});

test('allowed, and no fix in 1.5 s: asked for with none; a later fix brings one more, and a failed one never asks for location', async () => {
  for (const later of [FAR, null]) {
    const { place, app } = await open();
    await pass(1_700);
    await drawn();
    assert.deepEqual(lats(app), [null]);
    await app.nearby()[0].answer(stopNamed('PGP'));
    assert.match(signs().join(), /PGP/);
    assert.match(text(), /Updated 09:00/);
    if (later) await place.arrives(fixAt(later));
    else await place.fails();
    await drawn();
    assert.deepEqual(lats(app), later ? [null, FAR] : [null]);
    assert.doesNotMatch(text(), /Continue/);
  }
});

test('allowed, no fix and no home stop: the server’s own words, not a request for location', async () => {
  const { app } = await open();
  await pass(1_700);
  await drawn();
  await app.nearby()[0].answer({ error: 'turn on location, or add a home stop in Settings' }, { status: 400 });
  assert.match(text(), /Turn on location, or add a home stop in Settings\./);
  assert.doesNotMatch(text(), /Continue|needs a connection/);
});

for (const state of ['prompt', null]) {
  test(`not decided (${state ?? 'not reported'}): opening the tab asks, and the answer decides what is sent`, async () => {
    const yes = await open({ state });
    assert.equal(yes.place.waiting.length, 1);
    assert.deepEqual([lats(yes.app), skeleton()], [[], true]);
    if (state) yes.place.state = 'granted';
    await yes.place.arrives(fixAt(HERE));
    assert.deepEqual(lats(yes.app), [HERE]);
    await yes.app.nearby()[0].answer(stopNamed('PGP'));
    assert.doesNotMatch(text(), /Continue/);

    const no = await open({ state });
    if (state) no.place.state = 'denied';
    await no.place.fails(1);
    assert.equal(continueButton(), undefined, 'the browser will not ask again');
    await quietFor(no.app);
  });

  test(`the question put aside (${state ?? 'not reported'}): nothing is sent, no poll asks again, and opening the tab does`, async () => {
    const { place, app } = await open({ state });
    await startPolls(app);
    await place.fails(3);
    assert.ok(continueButton());
    const asked = place.asked.length;
    await quietFor(app);
    assert.equal(place.asked.length, asked);
    await app.go('now');
    await app.go('nearby');
    assert.equal(place.waiting.length, 1);
  });

  test(`the question left unanswered (${state ?? 'not reported'}): nothing is sent while it is up`, async () => {
    const { app } = await open({ state });
    await startPolls(app);
    for (let i = 0; i < 3; i++) {
      await everyHalfMinute();
      await pass(30_000);
    }
    assert.deepEqual([lats(app), skeleton()], [[], true]);
  });
}

test('allowed once, and still reported as not decided: polls ask with the last fix until it is too old, and the boards go 2 min later', async () => {
  const { place, app } = await open({ state: 'prompt' });
  await startPolls(app);
  await place.arrives(fixAt(HERE));
  let answered = await answerAll(app);
  const asked = place.asked.length;
  let updatedAt = Date.now();
  while (Date.now() - updatedAt < minutes(2)) {
    assert.match(signs().join(), /PGP/);
    assert.doesNotMatch(text(), /Continue|Turn on location/);
    await pass(30_000);
    const before = answered;
    await everyHalfMinute();
    answered = await answerAll(app, answered);
    if (answered > before) updatedAt = Date.now();
    else if (Date.now() - updatedAt < minutes(2)) await comeBack();
  }
  assert.ok(Date.now() - NINE < minutes(6));
  assert.deepEqual(signs(), []);
  assert.equal($('#tab-nearby .nb-none').textContent, ASK);
  assert.doesNotMatch(text(), /Updated/);
  assert.deepEqual(new Set(lats(app)), new Set([HERE]));
  const accs = app.nearby().map((x) => Number(x.query.acc));
  assert.ok(accs.length > 3 && Math.max(...accs) > 100, 'as uncertain as it is old');
  assert.ok(Math.max(...accs) <= MAX_FIX_ACC_M, `never past what the server takes: ${accs}`);
  assert.equal(place.asked.length, asked);

  const sent = app.nearby().length;
  continueButton().click();
  await drawn();
  assert.equal(place.waiting.length, 1);
  await place.arrives(fixAt(FAR));
  assert.equal(app.nearby().length, sent + 1);
  assert.equal(lats(app).at(-1), FAR);
  await app.nearby().at(-1).answer(stopNamed('COM3'));
  assert.match(signs().join(), /COM3/);

  await app.go('now');
  await app.go('nearby');
  await place.fails(1);
  assert.equal($('#tab-nearby .nb-none').textContent, ASK);
  assert.equal(app.nearby().length, sent + 1);
});

test('allowed once, with a fix too rough from the start: polls keep the home stop’s boards up to date', async () => {
  const { place, app } = await open({ state: 'prompt' });
  await startPolls(app);
  const rough = fixAt(HERE);
  await place.arrives({ ...rough, coords: { ...rough.coords, accuracy: 900 } });
  await app.nearby()[0].answer(stopNamed('PGP'));
  await everyHalfMinute();
  assert.equal(app.nearby().length, 2);
  await app.nearby()[1].answer(stopNamed('COM3'));
  assert.match(signs().join(), /COM3/);
});

test('allowed once, and back after the boards are too old to trust: they go at once, and nothing asks for location', async () => {
  const { place, app } = await open({ state: 'prompt' });
  await startPolls(app);
  await place.arrives(fixAt(HERE));
  await answerAll(app);
  const asked = place.asked.length;
  setNow(NINE + minutes(10));
  await comeBack();
  assert.deepEqual(signs(), []);
  assert.equal($('#tab-nearby .nb-none').textContent, ASK);
  assert.ok(continueButton());
  assert.equal(place.asked.length, asked);
});

test('refused: only the words that ask, and nothing is sent, on opening, on a refresh or on coming back', async () => {
  const { place, app } = await open({ state: 'denied' });
  await startPolls(app);
  await quietFor(app);
  assert.equal(place.asked.length, 0);
  assert.equal(continueButton(), undefined, 'the browser would not ask');
  document.dispatchEvent(new Event('visibilitychange'));
  dispatchEvent(new Event('online'));
  await drawn();
  await quietFor(app);
});

test('allowed after all, in the browser’s own settings: the next refresh brings the boards', async () => {
  const { place, app } = await open({ state: 'denied' });
  await startPolls(app);
  place.state = 'granted';
  place.kept = fixAt(HERE);
  await everyHalfMinute();
  await pass(1_500);
  assert.deepEqual(lats(app), [HERE]);
  await app.nearby()[0].answer(stopNamed('PGP'));
  assert.match(signs().join(), /PGP/);
  assert.doesNotMatch(text(), /Continue/);
});

test('a poll waits for the fix, sends one request, and says nothing about the place', async () => {
  const { place, app } = await open({ kept: fixAt(HERE) });
  await startPolls(app);
  await app.nearby()[0].answer(stopNamed('PGP'));
  setNow(NINE + minutes(2));
  const poll = everyHalfMinute();
  await pass(1_400);
  assert.equal(app.nearby().length, 1);
  assert.doesNotMatch(text(), /Finding/);
  await place.arrives(fixAt(FAR));
  await poll;
  await drawn();
  assert.deepEqual(lats(app), [HERE, FAR]);
});

test('the wait for the tab ends on the boards when the fix failed', async () => {
  const app = await openApp({ place: fakePlace() });
  await app.go('nearby');
  await pass(1_700);
  await drawn();
  await app.nearby()[0].answer(stopNamed('PGP'));
  await drawn();
  assert.ok(app.marks().includes('tab_switch'));
});

test('the words are in Chinese', () => {
  useLang('zh');
  for (const en of [ASK, CONTINUE, FINDING]) assert.notEqual(t(en), en);
  useLang('en');
});
