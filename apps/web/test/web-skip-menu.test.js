import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import ALONE from '../../../fixtures/answers/class-late.json' with { type: 'json' };
import BOTH from '../../../fixtures/answers/class-bus.json' with { type: 'json' };
import NO_BUS from '../../../fixtures/answers/class-walk.json' with { type: 'json' };
import { page, settle } from './_dom.mjs';
import { useLang, web } from './_web.mjs';

page({ url: 'https://terminus.run/app/', html: '<div id="root"></div>' });
useLang('en');

const { html, render } = await web('assets/ui.js');
const { Card } = await web('account/preview.js');
const { toastText } = await web('account/profile.js');
const root = document.getElementById('root');
const $$ = (sel) => [...root.querySelectorAll(sel)];
const texts = (sel) => $$(sel).map((x) => x.textContent);

after(() => render(null, root));

async function draw(a, { hasPopovers }) {
  const hidden = [];
  HTMLElement.prototype.showPopover = hasPopovers ? () => {} : undefined;
  HTMLElement.prototype.hidePopover = function () {
    hidden.push(this.id);
  };
  const sent = [];
  globalThis.fetch = async (_, init) => {
    sent.push(JSON.parse(init.body).kind);
    return new Response(JSON.stringify(a), { headers: { 'content-type': 'application/json' } });
  };
  Date.now = () => Date.parse(a.asOf);
  render(null, root);
  render(html`<${Card} a=${a} onSend=${async (asked) => void (await asked)} />`, root);
  await settle();
  return { sent, hidden };
}

test('a card is named by its heading, whatever its mode says', async () => {
  const { journey: _, ...card } = BOTH.card;
  await draw({ ...BOTH, mode: 'nearby', card: { ...card, kind: 'nearby', heading: 'Going to UTown' } }, { hasPopovers: true });
  assert.deepEqual(texts('.where'), ['Going to UTown']);
});

test('both ways to skip share one button beside the buses, and a choice closes the menu and is sent', async () => {
  const { sent, hidden } = await draw(BOTH, { hasPopovers: true });
  assert.deepEqual(texts('.step-row > button'), ['Not going']);
  const menu = $$('.skip-menu')[0];
  assert.equal($$('.step-row > button')[0].getAttribute('popovertarget'), menu.id);
  assert.deepEqual(texts('.skip-menu button'), ['Not going', 'Not on campus today']);
  assert.equal($$('.actions').length, 0);
  $$('.skip-menu button')[1].click();
  await settle();
  assert.deepEqual(hidden, [menu.id]);
  assert.deepEqual(sent, ['away']);
});

test('the button waits for a choice to be answered', async () => {
  await draw(BOTH, { hasPopovers: true });
  let answer;
  globalThis.fetch = () =>
    new Promise((done) => (answer = () => done(new Response(JSON.stringify(BOTH), { headers: { 'content-type': 'application/json' } }))));
  $$('.skip-menu button')[0].click();
  await settle();
  assert.ok($$('.skip')[0].disabled);
  answer();
  await settle();
  assert.ok(!$$('.skip')[0].disabled);
});

test('one way to skip, or a browser without popovers, gets plain buttons', async () => {
  await draw(ALONE, { hasPopovers: true });
  assert.deepEqual(texts('.step-row > button'), ['Not going']);
  assert.equal($$('.skip-menu').length, 0);
  await draw(BOTH, { hasPopovers: false });
  assert.deepEqual(texts('.step-row > button'), ['Not going', 'Not on campus today']);
});

test('with no other bus to step to, the menu is under the card', async () => {
  await draw(NO_BUS, { hasPopovers: true });
  assert.equal($$('.step-row').length, 0);
  assert.deepEqual(texts('.actions > button'), ['Not going']);
});

test('a choice from the menu that fails says so', async () => {
  await draw(BOTH, { hasPopovers: true });
  globalThis.fetch = async () => Response.json({ error: 'It did not work' }, { status: 500 });
  toastText.set(null);
  $$('.skip-menu button')[0].click();
  await settle();
  assert.deepEqual(toastText.get(), { text: 'It did not work.', error: true });
  assert.ok(!$$('.skip')[0].disabled);
});

test('a step whose failure the page keeps to itself is still said, and one that was taken is not', async () => {
  toastText.set(null);
  for (const [body, said] of [
    [() => Response.json({ error: 'It did not work' }, { status: 500 }), 'It did not work.'],
    [() => new Response('{"card":', { headers: { 'content-type': 'application/json' } }), undefined],
  ]) {
    await draw(BOTH, { hasPopovers: true });
    globalThis.fetch = async () => body();
    render(html`<${Card} a=${BOTH} onSend=${(asked) => asked.catch(() => {})} />`, root);
    await settle();
    $$('.step-bus button')
      .find((x) => !x.disabled)
      .click();
    await settle(10);
    assert.equal(toastText.get()?.text, said);
    toastText.set(null);
  }
});
