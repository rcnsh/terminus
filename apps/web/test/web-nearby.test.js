import test from 'node:test';
import assert from 'node:assert/strict';
import {
  $,
  CARD,
  DAY,
  NINE,
  PROFILE,
  drawn,
  everyFiveSeconds,
  everyHalfMinute,
  fakePlace,
  fixAt,
  minutes,
  openApp,
  setNow,
} from './_app.mjs';
import { CAMPUS } from './_campus.mjs';
import { pass } from './_clock.mjs';
import { useLang, web } from './_web.mjs';
import { MAX_FIX_ACC_M } from '../../api/src/config.ts';

const { t } = await web('account/dom.js');
const { aged } = await web('app/board.js');
test.beforeEach(() => setNow(NINE));

const HERE = 1.29;
const FAR = 1.292;
const ASK = 'Use your location to see stops near you.';
const CONTINUE = 'Continue';
const FINDING = 'Finding where you are…';
const stopNamed = (name) => ({ stops: [{ stop: { code: name, name }, board: [] }] });
const lats = (app) => app.nearby().map((x) => (x.query.lat ? Number(x.query.lat) : null));
const signs = () => [...document.querySelectorAll('#tab-buses .plate-name')].map((n) => n.textContent.trim());
const text = () => $('#tab-buses .nb-tab').textContent;
const continueButton = () => [...document.querySelectorAll('#tab-buses button')].find((b) => b.textContent === CONTINUE);
const skeleton = () => Boolean($('#tab-buses .nb-tab [aria-busy]'));
const open = async (options) => {
  const place = fakePlace(options);
  const app = await openApp({ place, hash: '#nearby' });
  return { place, app };
};

test('Buses keeps hidden boards quiet, including across search and legacy links', async () => {
  const place = fakePlace({ kept: fixAt(HERE) });
  const app = await openApp({ hash: '#buses', profile: { ...PROFILE, pinnedStops: ['PGP'] }, place });
  const calls = (path) => app.asked.filter((x) => x.path === path).length;
  await app.nearby()[0].answer(stopNamed('PGP'));
  const search = $('.bt-search input');
  search.focus();
  await drawn();
  await everyHalfMinute();
  search.blur();
  await drawn();
  assert.equal(app.nearby().length, 1);
  assert.equal(calls('/api/me/stops'), 0);
  assert.equal(calls('/api/lines'), 0);
  await app.go('buses/pinned');
  await everyHalfMinute();
  assert.equal(calls('/api/lines'), 0);
  assert.equal(app.nearby().length, 1);
  await app.go('buses/services');
  await everyHalfMinute();
  assert.equal(app.nearby().length, 1);
  await app.go('nearby');
  assert.ok($('#tab-buses .nb-tab'));
});

test('removing a focused search without focusout still lets Nearby refresh after Back', async () => {
  const { app } = await open({ kept: fixAt(HERE) });
  await app.nearby()[0].answer(stopNamed('PGP'));
  const search = $('.bt-search input');
  search.addEventListener('focusout', (e) => e.stopPropagation());
  search.focus();
  await drawn();
  await app.go('buses/stop/PGP');
  await app.go('buses');
  await startPolls(app);
  await everyHalfMinute();
  await pass(1_500);
  assert.equal(app.nearby().length, 2);
});

test('the wide Buses rail keeps Services and its detail without waking Nearby', async () => {
  const app = await openApp({ hash: '#buses/services', wide: true, place: fakePlace({ kept: fixAt(HERE) }) });
  const rail = async () => {
    $('.tabbar [data-tab=buses]').click();
    await pass(120);
    await drawn();
    assert.ok($('.bt-sections label:last-child input').checked);
    assert.equal(app.nearby().length, 0);
  };
  await rail();
  await app.go('now');
  await rail();
  assert.equal(location.hash, '#buses/services');
  await app.go('buses/line/D2/COM3');
  await app.go('now');
  await rail();
  assert.equal(location.hash, '#buses/line/D2/COM3');
  await app.go('nearby');
  assert.ok($('.bt-sections label:first-child input').checked);
});

test('a phone Buses tap clears the active search and returns to the top', async () => {
  const app = await openApp({ hash: '#buses', place: fakePlace({ kept: fixAt(HERE) }) });
  await app.nearby()[0].answer(stopNamed('PGP'));
  const search = $('.bt-search input');
  search.focus();
  search.value = 'PGP';
  search.dispatchEvent(new Event('input', { bubbles: true }));
  await drawn();
  const scrolls = [];
  window.scrollTo = (x, y) => scrolls.push(y);
  $('.tabbar [data-tab=buses]').click();
  await drawn();
  assert.equal($('.bt-search input').value, '');
  assert.equal(scrolls.at(-1), 0);
  assert.equal(app.nearby().length, 1);
});

test('Services announces one load only until the services are visible', async () => {
  const app = await openApp({ hash: '#buses/services', held: ['/api/me/profile'] });
  const checking = () => [...document.querySelectorAll('#tab-buses [role=status]')].filter((p) => p.textContent === 'Checking…');
  assert.equal(checking().length, 1);
  await app.asked.find((x) => x.path === '/api/campus').answer(CAMPUS);
  assert.ok($('.bt-service'));
  assert.equal(checking().length, 0);
});

test('leaving search does not ask again after the location question was dismissed', async () => {
  const { place } = await open({ state: 'prompt' });
  await place.fails(3);
  const search = $('.bt-search input');
  const asked = place.asked.length;
  search.focus();
  await drawn();
  search.blur();
  await drawn();
  assert.equal(place.asked.length, asked);
  assert.ok(continueButton());
});

test('a service link into a visited Buses tab loads the chosen direction once', async () => {
  const place = fakePlace({ state: 'denied' });
  const app = await openApp({ hash: '#buses', place });
  await app.go('now');
  await app.go('buses/line/D2/COM3');
  const lines = app.asked.filter((x) => x.path === '/api/line');
  assert.equal(lines.length, 1);
  assert.deepEqual(lines[0].query, { svc: 'D2', stop: 'COM3' });
  assert.equal(app.nearby().length, 0);
});

test('accepting a pending location question after search loads Nearby once', async () => {
  const { place, app } = await open({ state: 'prompt' });
  const search = $('.bt-search input');
  search.focus();
  await drawn();
  search.blur();
  await drawn();
  assert.equal(place.waiting.length, 1);
  place.state = 'granted';
  await place.arrives(fixAt(HERE));
  assert.deepEqual(lats(app), [HERE]);
});

test('switching sections while Nearby loads abandons the tab timer', async () => {
  const { app } = await open({ kept: fixAt(HERE) });
  app.D.startTiming('tab_switch', 'buses');
  await app.go('buses/services');
  app.D.endTiming('tab_switch', 'buses');
  await drawn();
  assert.ok(!app.D.timings.some((t) => t.metric === 'tab_switch'));
});

test('returning from Pinned reuses fresh Nearby boards and respects a dismissed prompt', async () => {
  const allowed = await open({ kept: fixAt(HERE) });
  await allowed.app.nearby()[0].answer(stopNamed('PGP'));
  await allowed.app.go('buses/pinned');
  await allowed.app.go('buses');
  assert.equal(allowed.app.nearby().length, 1);
  const { app, place } = await open({ state: 'prompt' });
  await place.fails(3);
  await app.go('buses/pinned');
  await app.go('buses');
  assert.equal(place.waiting.length, 0);
  assert.ok(continueButton());
});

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
    assert.equal($('#tab-buses .nb-none').textContent, ASK);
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
  assert.equal(app.nearby()[0].query.stopped, '1', 'with the services that have stopped');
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

const FROM_HOME = {
  origin: { kind: 'home', label: 'Near home', text: 'Near home · PGP', why: 'Location unavailable' },
  stops: [{ stop: { code: 'PGP', name: 'PGP' }, walkS: null, board: [] }],
};
const FROM_HERE = { origin: { kind: 'here' }, stops: [{ stop: { code: 'UTOWN', name: 'UTown' }, walkS: 240, board: [] }] };
const homeLabel = () => $('#tab-buses .nb-home');
const walks = () => [...document.querySelectorAll('#tab-buses .plate-walk')].map((n) => n.textContent);

test('boards from home say so and why, until the boards for the place arrive', async () => {
  const { place, app } = await open();
  await pass(1_700);
  await app.nearby()[0].answer(FROM_HOME);
  assert.equal(homeLabel().querySelector('h2').textContent, 'Near home · PGP');
  assert.equal(homeLabel().querySelector('p').textContent, 'Location unavailable');
  assert.ok(homeLabel().querySelector('svg path'), 'the pin is drawn');
  assert.deepEqual([signs(), walks()], [['PGP'], []]);
  await place.arrives(fixAt(FAR));
  assert.deepEqual(lats(app), [null, FAR]);
  assert.ok(homeLabel(), 'a fix alone does not clear the label');
  await app.nearby()[1].answer(FROM_HERE);
  assert.equal(homeLabel(), null);
  assert.deepEqual([signs(), walks()], [['UTown'], ['4 min walk']]);
});

test('a reply that names no origin claims no walk', async () => {
  const { app } = await open({ kept: fixAt(HERE) });
  await app.nearby()[0].answer({ stops: FROM_HERE.stops });
  assert.deepEqual([homeLabel(), signs(), walks()], [null, ['UTown'], []]);
});

test('a late reply from home never replaces the boards for the place', async () => {
  const { place, app } = await open();
  await pass(1_700);
  await place.arrives(fixAt(FAR));
  await app.nearby()[1].answer(FROM_HERE);
  await app.nearby()[0].answer(FROM_HOME);
  assert.deepEqual([homeLabel(), signs(), walks()], [null, ['UTown'], ['4 min walk']]);
});

test('a failed reply for the place leaves the boards from home under their label', async () => {
  const { place, app } = await open();
  await pass(1_700);
  await app.nearby()[0].answer(FROM_HOME);
  await place.arrives(fixAt(FAR));
  await app.nearby()[1].answer({ error: 'down' }, { status: 503 });
  assert.ok(homeLabel());
  assert.deepEqual([signs(), walks()], [['PGP'], []]);
});

test('Nearby gives a recent but unusable location a chance to improve before loading home stops', async () => {
  const { app, place } = await open({ kept: fixAt(HERE, { ageMs: 5_000, accuracy: 800 }) });
  assert.deepEqual(lats(app), []);
  assert.equal(place.asked.at(-1).maximumAge, 0);
  assert.equal(place.asked.at(-1).enableHighAccuracy, true);
  await place.arrives(fixAt(FAR));
  assert.deepEqual(lats(app), [FAR]);
  await app.nearby()[0].answer(stopNamed('COM3'));
  assert.deepEqual(signs(), ['COM3']);
});

test('a late location replaces home stops after a detour without asking while hidden', async () => {
  for (const detour of ['stop', 'search', 'back before fix']) {
    const { app, place } = await open();
    await pass(1_700);
    await app.nearby()[0].answer(stopNamed('PGP'));
    if (detour === 'stop') await app.go('buses/stop/PGP');
    else $('.bt-search input').focus();
    await drawn();
    if (detour !== 'back before fix') await place.arrives(fixAt(FAR));
    assert.deepEqual(lats(app), [null]);
    if (detour === 'stop') await app.go('buses');
    else $('.bt-search input').blur();
    await drawn();
    if (detour === 'back before fix') await place.arrives(fixAt(FAR));
    assert.deepEqual(lats(app), [null, FAR], detour);
    await app.nearby()[1].answer(stopNamed('COM3'));
    assert.deepEqual(signs(), ['COM3']);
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

test('allowed, and the last fix only grows old: polls send no place, never an approximate one', async () => {
  const { app } = await open({ kept: fixAt(HERE) });
  await startPolls(app);
  let answered = await answerAll(app);
  while (Date.now() - NINE < minutes(5)) {
    await everyHalfMinute();
    await pass(30_000);
    answered = await answerAll(app, answered);
  }
  const accs = app.nearby().map((x) => x.query.acc);
  assert.ok(
    accs.filter(Boolean).every((acc) => Number(acc) <= MAX_FIX_ACC_M),
    `a precise fix never becomes an approximate one: ${accs}`,
  );
  assert.ok(accs.includes(undefined), 'the old fix is left out');
});

const coarse = (at, ageMs = 0) => fixAt(at, { accuracy: 2_000, ageMs });

test('allowed, and only a coarse fix known: it is sent when the wait for a better one runs out, and a better one still asks again', async () => {
  const { place, app } = await open({ kept: coarse(HERE, 5_000) });
  await pass(1_400);
  assert.deepEqual(lats(app), [], 'a better one may still come');
  await pass(200);
  await drawn();
  assert.deepEqual(lats(app), [HERE]);
  assert.ok(Number(app.nearby()[0].query.acc) > MAX_FIX_ACC_M);
  await place.arrives(fixAt(FAR));
  assert.deepEqual(lats(app), [HERE, FAR]);
});

test('location refused during the wait: the coarse fix known before is not sent', async () => {
  const { place, app } = await open({ kept: coarse(HERE, 5_000) });
  place.state = 'denied';
  await pass(1_700);
  await drawn();
  assert.deepEqual(lats(app), []);
});

test('allowed, and the first fix comes late and coarse: nothing asks again for it, and the next refresh sends it', async () => {
  const { place, app } = await open();
  await pass(1_700);
  await app.nearby()[0].answer(FROM_HOME);
  await place.arrives(coarse(HERE));
  await drawn();
  assert.deepEqual(lats(app), [null]);
  await app.next()[0].answer(CARD);
  await drawn();
  await everyHalfMinute();
  await pass(1_700);
  await drawn();
  assert.deepEqual(lats(app), [null, HERE]);
});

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
  assert.equal($('#tab-buses .nb-none').textContent, ASK);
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
  assert.equal($('#tab-buses .nb-none').textContent, ASK);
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
  assert.equal($('#tab-buses .nb-none').textContent, ASK);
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

test('a live bus that leaves before the answer is old gives way to the next, or to none', () => {
  const bus = (etaS, later = []) => ({ svc: 'D2', etaS, eta: '1 min', quality: 'live', running: true, later });
  const at = (r, s, oldS) => {
    const { etaS, quality } = aged(r, NINE, NINE + s * 1_000, oldS * 1_000);
    return [etaS, quality];
  };
  const seconds = [29, 31, 59, 61, 74, 76];
  const said = (r, oldS) => seconds.map((s) => at(r, s, oldS).join(' '));
  assert.deepEqual(said(bus(80), 60), ['80 live', '49 live', '21 live', '19 stale', '6 stale', '4 stale']);
  assert.deepEqual(said(bus(50), 60), ['50 live', '19 live', ' scheduled', ' unknown', ' unknown', ' unknown']);
  const later = [{ etaS: 400, quality: 'live', eta: '7 min' }];
  assert.deepEqual(said(bus(50, later), 60), ['50 live', '19 live', '341 live', '339 stale', '326 stale', '324 stale']);
  assert.deepEqual(at(bus(20), 31, 30), [0, 'stale'], 'a board that is old from 30 s keeps its last bus for a minute');
});

test('with no answer since, Nearby counts its times down, marks them as guesses and then has none', async () => {
  const { app } = await open({ kept: fixAt(HERE) });
  const bus = (etaS, quality) => ({ etaS, eta: `${etaS / 60} min`, quality });
  const row = (svc, more) => ({ svc, dest: 'to PGP', destPlace: 'PGP', towards: ['PGP'], running: true, later: [], ...more });
  const board = [
    row('D2', { ...bus(60, 'live'), later: [bus(240, 'live')] }),
    row('A1', bus(120, 'live')),
    row('K', { etaS: null, quality: 'scheduled' }),
  ];
  await startPolls(app);
  await app.nearby()[0].answer({ origin: { kind: 'here' }, stops: [{ stop: { code: 'YIH', name: 'YIH' }, available: true, board }] });
  const said = () =>
    [...document.querySelectorAll('#tab-buses .nearby-row .sr-only')].map((x) => x.textContent.replace(/^Bus (\w+), to PGP, /, '$1: '));
  const shown = () => [...document.querySelectorAll('#tab-buses .nearby-row .nb-time.pick')].map((x) => x.textContent);
  const at = async (s) => {
    setNow(NINE + s * 1_000);
    await everyFiveSeconds();
    await drawn();
    return said();
  };
  const fresh = ['D2: 1 minute, live, then 4 minutes', 'A1: 2 minutes, live', 'K: No time yet'];
  assert.deepEqual(await at(0), fresh);
  assert.deepEqual(await at(25), fresh);
  assert.deepEqual(
    await at(55),
    ['D2: Arriving, then 3 minutes', 'A1: 1 minute, live', 'K: No time yet'],
    'counted down, and old only after two refreshes',
  );
  assert.deepEqual(await at(65), ['D2: about 3 minutes', 'A1: about 1 minute', 'K: No live times']);
  assert.deepEqual(shown(), ['~3 min', '~1 min']);
  assert.match(text(), /~ is an estimate, not a live time/);
  setNow(NINE + 125_000);
  await comeBack();
  assert.equal(said()[1], 'A1: about 1 minute', 'back from another app, before the next tick');
  setNow(NINE + 190_000);
  await comeBack();
  assert.deepEqual(said(), ['D2: about 1 minute', 'A1: No live times', 'K: No live times']);
  await everyHalfMinute();
  await pass(1_500);
  await app.nearby().at(-1).fails();
  assert.deepEqual(signs(), ['YIH'], 'the stops stay after two minutes');
  assert.match(text(), /Nearby needs a connection\./);
  await comeBack();
  await pass(1_500);
  await app.nearby().at(-1).answer(stopNamed('PGP'));
  assert.deepEqual([signs(), /needs a connection/.test(text())], [['PGP'], false]);
});

test('a refresh that fails says nothing for two minutes, and the server’s refusal takes the place of old stops', async () => {
  const { app } = await open({ kept: fixAt(HERE) });
  await startPolls(app);
  await app.nearby()[0].answer(stopNamed('YIH'));
  const poll = async (ms, answer) => {
    setNow(NINE + ms);
    const polling = everyHalfMinute();
    await pass(1_500);
    await polling;
    await answer(app.nearby().at(-1));
    await drawn();
    return [signs(), /Nearby needs a connection\./.test(text())];
  };
  const fails = (one) => one.fails();
  assert.deepEqual(await poll(minutes(1), fails), [['YIH'], false]);
  assert.deepEqual(await poll(minutes(2) - 5_000, fails), [['YIH'], false]);
  assert.deepEqual(await poll(minutes(2) + 5_000, fails), [['YIH'], true]);
  const refuses = (one) => one.answer({ error: 'No stops on this campus.' }, { status: 400 });
  assert.deepEqual(await poll(minutes(3), refuses), [[], false]);
  assert.match(text(), /No stops on this campus\./);
});

test('left open with no connection, Nearby lists a service with its next start once its hours end', async () => {
  const { app } = await open({ kept: fixAt(HERE) });
  const iso = (ms) => new Date(ms).toISOString();
  const closes = NINE + minutes(1) + 30_000;
  const offHours = [{ from: iso(closes), until: iso(NINE + minutes(60)) }];
  const d1 = { svc: 'D1', dest: 'to PGP', towards: ['PGP'], running: true, etaS: 60, eta: '1 min', quality: 'live', later: [], offHours };
  const words = [
    { from: iso(NINE), title: '', days: [] },
    { from: iso(closes), title: '1 service starts later', days: [{ label: 'Today', until: null }] },
  ];
  await startPolls(app);
  const stop = { stop: { code: 'YIH', name: 'YIH' }, available: true, board: [d1], starts: { heading: 'Service starts', words } };
  await app.nearby()[0].answer({ origin: { kind: 'here' }, stops: [stop] });
  const at = async (ms) => {
    setNow(ms);
    await everyFiveSeconds();
    await drawn();
    return ['nearby-row', 'st-row'].map((x) => document.querySelectorAll(`#tab-buses .${x}`).length);
  };
  assert.deepEqual(await at(closes - 1_000), [1, 0]);
  assert.deepEqual(await at(closes + 1_000), [0, 1]);
  setNow(NINE + minutes(30));
  await everyHalfMinute();
  await pass(1_500);
  const asked = app.nearby().length;
  await app.nearby().at(-1).fails();
  assert.deepEqual(await at(NINE + minutes(31)), [0, 1]);
  assert.match($('#tab-buses .st-row').textContent, /Today.*10:00/);
  assert.equal(app.nearby().length, asked, 'its ageing asks for nothing');
  assert.deepEqual(await at(NINE + minutes(61)), [1, 0]);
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
