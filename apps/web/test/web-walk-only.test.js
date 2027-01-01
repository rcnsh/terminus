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

const { html, render } = await web('assets/ui.js');
const { Card } = await web('account/preview.js');
const { PIN, WALKER, spokenJourney, walkingTo } = await web('account/journey.js');
const root = document.getElementById('root');
const button = () => root.querySelector('.walk-go');
const drawing = () =>
  button()
    .querySelector('svg')
    .innerHTML.replace(/><\/(circle|path)>/g, '/>');

after(() => render(null, root));

async function draw(a, now = Date.parse(a.asOf)) {
  Date.now = () => now;
  render(null, root);
  render(html`<${Card} a=${a} onSend=${async () => {}} />`, root);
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

test('a trip with a bus has no walking button', async () => {
  useLang('en');
  await draw(BUS);
  assert.equal(button(), null);
});
