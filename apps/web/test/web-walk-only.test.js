import { readFileSync } from 'node:fs';
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import BUS from '../../../fixtures/answers/class-bus.json' with { type: 'json' };
import CLASS from '../../../fixtures/answers/class-walk.json' with { type: 'json' };
import HOME from '../../../fixtures/answers/after-last-bus.json' with { type: 'json' };
import HOME_ZH from '../../../fixtures/answers/zh/after-last-bus.json' with { type: 'json' };
import LOST from '../../../fixtures/answers/walk-no-position.json' with { type: 'json' };
import { page, settle } from './_dom.mjs';
import { useLang, web } from './_web.mjs';

page({ url: 'https://terminus.run/app/', html: '<div id="root"></div>' });

const { html, render, store } = await web('assets/ui.js');
const { Card } = await web('account/preview.js');
const { PIN, WALKER, spokenJourney, walkingTo } = await web('account/journey.js');
const root = document.getElementById('root');
const button = () => root.querySelector('.walk-go');
const drawing = () =>
  button()
    .querySelector('svg')
    .innerHTML.replace(/><\/(circle|path)>/g, '/>');

after(() => render(null, root));

async function draw(a, now = Date.parse(a.asOf), failed = false, picks = undefined) {
  Date.now = () => now;
  if (!picks) render(null, root);
  render(html`<${Card} a=${a} failed=${failed} onSend=${async () => {}} picks=${picks} />`, root);
  await settle();
}

test('a trip that is all walking leads with the walk and opens walking directions to the end the server sent', async () => {
  for (const [lang, a] of [
    ['en', HOME],
    ['zh', HOME_ZH],
  ]) {
    useLang(lang);
    await draw(a);
    assert.equal(root.querySelector('h2').textContent, a.card.onFoot.headline);
    assert.equal(root.querySelector('h2').className, 'lead');
    assert.equal(button().textContent, a.card.onFoot.button);
    const { lat, lon } = a.card.walkTo;
    assert.equal(button().href, `https://www.google.com/maps/dir/?api=1&destination=${lat},${lon}&travelmode=walking`);
    assert.equal(button().target, '_blank');
    assert.equal(drawing(), WALKER);
    assert.ok(root.textContent.includes(a.card.journey.backupText));
    assert.ok(root.textContent.includes(a.card.journey.arrive));
  }
  useLang('en');
  assert.equal(
    spokenJourney(HOME, Date.parse(HOME.asOf)),
    `${HOME.card.journey.title}. Walk 27 min. Services ended for the night. ${HOME.card.journey.arriveText}`,
  );
});

test('an iPhone or a Mac gets Apple Maps, walking', () => {
  const was = Object.getOwnPropertyDescriptor(navigator, 'userAgent');
  Object.defineProperty(navigator, 'userAgent', { value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0)', configurable: true });
  assert.equal(walkingTo({ lat: 1.5, lon: 103.5 }), 'https://maps.apple.com/?daddr=1.5,103.5&dirflg=w');
  if (was) Object.defineProperty(navigator, 'userAgent', was);
  else delete navigator.userAgent;
});

test('an end with no position opens the map at the stop near it, under a pin', async () => {
  useLang('en');
  await draw(LOST);
  assert.equal(root.querySelector('h2').textContent, 'Walk 8 min');
  assert.equal(button().textContent, 'Find a stop near E3-06-12');
  assert.equal(button().getAttribute('href'), '/app/#map/stop/RAFFLES');
  assert.equal(drawing(), PIN);
  assert.equal(button().target, '');
});

test('a walk to a class still counts down, then says to leave now', async () => {
  useLang('en');
  const leaveAt = Date.parse(CLASS.leave.at);
  const fresh = { ...CLASS, card: { ...CLASS.card, staleAt: new Date(leaveAt + 60_000).toISOString() } };
  await draw(fresh, leaveAt - 10 * 60_000);
  assert.equal(root.querySelector('h2').textContent, 'Leave in 10 min');
  assert.equal(button().textContent, 'Walking directions to COM1');
  await draw(fresh, leaveAt + 1_000);
  assert.equal(root.querySelector('h2').textContent, 'Leave now');
  assert.ok(button());
});

const text = (selector) => root.querySelector(selector).textContent.trim();

test('an old card keeps the walk and drops every time that has gone', async () => {
  for (const [lang, a, href] of [
    ['en', HOME, 'destination=1.291765,103.780419&travelmode=walking'],
    ['zh', HOME_ZH, 'destination=1.291765,103.780419&travelmode=walking'],
    ['en', LOST, '/app/#map/stop/RAFFLES'],
    ['en', CLASS, 'destination=1.29487,103.77396&travelmode=walking'],
  ]) {
    useLang(lang);
    for (const failed of [true, false]) {
      await draw(a, Date.parse(a.card.staleAt), failed);
      assert.ok(root.querySelector('.widget.old'));
      assert.equal(text('.where'), '');
      assert.equal(text('h2'), a.card.heading);
      assert.equal(button().textContent, a.card.onFoot.button);
      assert.ok(button().getAttribute('href').endsWith(href), button().href);
      assert.doesNotMatch(root.textContent, /\d+ (min|分钟)|\d:\d\d|Leave|出发/);
    }
  }
});

test('a walk that could not be refreshed but is not old yet stays as it was', async () => {
  useLang('en');
  await draw({ ...HOME, refreshFailed: true }, Date.parse(HOME.card.staleAt) - 1_000, true);
  assert.equal(text('h2'), 'Walk 27 min');
  assert.equal(button().textContent, 'Walking directions to PGP');
});

test('the walk goes once its class is well under way, or the day is over', async () => {
  useLang('en');
  const over = Date.parse(CLASS.timing.classAt) + 15 * 60_000;
  await draw(CLASS, over - 1_000, true);
  assert.ok(button());
  await draw(CLASS, over, true);
  assert.equal(button(), null);
  assert.equal(text('h2'), CLASS.card.heading);
  const midnight = Date.parse('2026-08-27T16:00:00Z');
  await draw(HOME, midnight - 1_000, true);
  assert.ok(button());
  await draw(HOME, midnight, true);
  assert.equal(button(), null);
});

test('a walk keeps its button, fresh or old, under a bus list that is up for a choice', async () => {
  useLang('en');
  const list = BUS.card.compare;
  const { to } = list.rows.find((r) => !r.selected);
  const one = { trip: list.trip, to, was: null, bus: to, before: [] };
  const walk = { ...CLASS, dest: BUS.dest };
  const offered = { ...walk, card: { ...CLASS.card, compare: list } };
  const old = Date.parse(CLASS.card.staleAt);
  for (const now of [Date.parse(BUS.asOf), old])
    for (const [a, choice, said] of [
      [walk, { ...one, state: 'saving' }, /Saving…/],
      [walk, { ...one, state: 'checking' }, /Checking…/],
      [offered, { ...one, state: 'failed', why: null }, /Couldn't change buses\. R2 at ~09:42 is selected\./],
      [offered, { ...one, state: 'unsure' }, /Not confirmed yet/],
    ]) {
      const picks = { tried: store(null), link: store('offline'), choose: () => {}, forget: () => {} };
      render(null, root);
      await draw(BUS, Date.parse(BUS.asOf), false, picks);
      root.querySelector('.compare button').click();
      await settle();
      picks.tried.set(choice);
      await draw(a, now, true, picks);
      assert.match(root.querySelector('.buses').textContent, said);
      assert.equal(root.querySelectorAll('.walk-go').length, 1);
      assert.equal(button().textContent, CLASS.card.onFoot.button);
      assert.equal(root.querySelector('.widget.old') !== null, now === old);
    }
  render(null, root);
});

test('a trip with a bus has no walking button', async () => {
  useLang('en');
  await draw(BUS);
  assert.equal(button(), null);
  await draw(BUS, Date.parse(BUS.card.staleAt), true);
  assert.equal(button(), null);
  assert.equal(text('h2'), BUS.card.title);
});

test('offline, the walk button keeps its full strength while the card around it fades', () => {
  const css = readFileSync(new URL('../public/app/app.css', import.meta.url), 'utf8');
  const rule = (selector) => css.split('\n').find((line) => line.startsWith(`body.is-offline .app-card ${selector} {`));
  assert.match(rule('.widget'), /opacity: 0\.6;/);
  assert.match(rule('.widget:is(.offline-plan, :has(.walk-go))'), /opacity: 1;/);
  const around = ':is(.widget:has(.walk-go), .journey:has(> .walk-go)) > :not(.walk-go, :has(> .walk-go))';
  assert.match(rule(around), /opacity: 0\.6;/);
});
