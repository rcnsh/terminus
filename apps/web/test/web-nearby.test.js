import test from 'node:test';
import assert from 'node:assert/strict';
import { $, CARD, DAY, NINE, drawn, everyHalfMinute, fakePlace, fixAt, minutes, openApp, setNow } from './_app.mjs';
import { pass } from './_clock.mjs';
import { useLang, web } from './_web.mjs';

const { t } = await web('account/dom.js');
const HERE = 1.29;
const FAR = 1.292;
const ASK = 'Allow location for this site to see the buses near you.';
const FINDING = 'Finding where you are…';
const stopNamed = (name) => ({ stops: [{ stop: { code: name, name }, board: [] }] });
const lats = (app) => app.nearby().map((x) => (x.query.lat ? Number(x.query.lat) : null));
const signs = () => [...document.querySelectorAll('#tab-nearby .plate-name')].map((n) => n.textContent.trim());
const text = () => $('#tab-nearby .nb-tab').textContent;
const skeleton = () => Boolean($('#tab-nearby [aria-busy]'));
const open = async (options) => {
  const place = fakePlace(options);
  const app = await openApp({ place, hash: '#nearby' });
  return { place, app };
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
    assert.doesNotMatch(text(), /Allow location/);
  }
});

test('allowed, no fix and no home stop: the server’s own words, not a request for location', async () => {
  const { app } = await open();
  await pass(1_700);
  await drawn();
  await app.nearby()[0].answer({ error: 'turn on location, or add a home stop in Settings' }, { status: 400 });
  assert.match(text(), /Turn on location, or add a home stop in Settings\./);
  assert.doesNotMatch(text(), /Allow location|needs a connection/);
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
    assert.doesNotMatch(text(), /Allow location/);

    const no = await open({ state });
    if (state) no.place.state = 'denied';
    await no.place.fails(1);
    assert.deepEqual(lats(no.app), [null]);
    await no.app.nearby()[0].answer(stopNamed('PGP'));
    assert.match(text(), new RegExp(ASK));
    assert.match(signs().join(), /PGP/);
  });

  test(`the question put aside (${state ?? 'not reported'}): no poll asks again, and opening the tab does`, async () => {
    const { place, app } = await open({ state });
    await startPolls(app);
    await place.fails(3);
    await app.nearby()[0].answer(stopNamed('PGP'));
    const asked = place.asked.length;
    for (let i = 1; i < 4; i++) {
      await everyHalfMinute();
      assert.equal(app.nearby().length, i + 1);
      await app.nearby()[i].answer(stopNamed('PGP'));
    }
    assert.equal(place.asked.length, asked);
    assert.deepEqual(lats(app), [null, null, null, null]);
    await app.go('now');
    await app.go('nearby');
    assert.equal(place.waiting.length, 1);
  });
}

test('refused: the boards with none, under the words that ask; with no home stop, those words alone', async () => {
  const { place, app } = await open({ state: 'denied' });
  assert.deepEqual(lats(app), [null]);
  assert.equal(place.asked.length, 0);
  await app.nearby()[0].answer(stopNamed('PGP'));
  const order = [...$('#tab-nearby .nb-tab').querySelectorAll('.nb-ask, .stop-sign')].map((n) => n.className);
  assert.equal(order[0], 'hint nb-ask');
  const none = await open({ state: 'denied' });
  await none.app.nearby()[0].answer({ error: 'turn on location, or add a home stop in Settings' }, { status: 400 });
  assert.equal($('#tab-nearby .nb-none').textContent, ASK);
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
  setNow(NINE);
});

test('the wait for the tab ends on boards when the fix failed, and is dropped only while the question may be up', async () => {
  for (const [state, timed] of [
    ['granted', true],
    ['prompt', false],
  ]) {
    const place = fakePlace({ state });
    const app = await openApp({ place });
    await app.go('nearby');
    if (state === 'prompt') await place.fails();
    else await pass(1_700);
    await drawn();
    await app.nearby()[0].answer(stopNamed('PGP'));
    await drawn();
    assert.equal(app.marks().includes('tab_switch'), timed, state);
  }
});

test('the words are in Chinese', () => {
  useLang('zh');
  for (const en of [ASK, FINDING]) assert.notEqual(t(en), en);
  useLang('en');
});
