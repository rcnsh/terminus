import test from 'node:test';
import assert from 'node:assert/strict';
import classBus from '../../../fixtures/answers/class-bus.json' with { type: 'json' };
import rest from '../../../fixtures/answers/rest.json' with { type: 'json' };
import riding from '../../../fixtures/answers/riding.json' with { type: 'json' };
import { page, settle } from './_dom.mjs';
import { useLang, web } from './_web.mjs';

useLang('en');
page({ url: 'https://terminus.run/app/', html: '<div id="root"></div>' });
const sent = [];
globalThis.fetch = async (_url, init) => {
  sent.push(JSON.parse(init.body));
  return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
};
const { html, render } = await web('assets/ui.js');
const P = await web('account/preview.js');
const keys = (card) => P.reasonsFor(card).map(([key]) => key);
const ALL = P.REPORT_REASONS.map(([key]) => key);

test('a card with a bus to catch offers every reason', () => {
  assert.deepEqual(keys(classBus.card), ALL);
});

test('on the bus, "Bus never came" is not offered', () => {
  assert.deepEqual(keys(riding.card), ['times-off', 'wrong-stop', 'walk-longer', 'wrong-class']);
});

test('a day that is done offers no reasons, only the note', async () => {
  assert.deepEqual(keys(rest.card), []);
  const root = document.getElementById('root');
  sent.length = 0;
  render(html`<${P.Report} answer=${rest} />`, root);
  await settle();
  root.querySelector('.report-open').click();
  await settle();
  assert.equal(root.querySelector('.report-chips').childNodes.length, 0, 'an empty row, which the CSS hides');
  assert.ok(root.querySelector('.report-send').disabled, 'nothing to send yet');
  const note = root.querySelector('.report-note');
  note.value = 'I still have a class';
  note.dispatchEvent(new Event('input', { bubbles: true }));
  await settle();
  const send = root.querySelector('.report-send');
  assert.ok(!send.disabled, 'a note alone is enough');
  send.click();
  await settle(10);
  assert.deepEqual(
    sent.map((body) => [body.reason, body.note]),
    [[undefined, 'I still have a class']],
  );
  render(null, root);
  sent.length = 0;
});

test('with no card, every reason is offered', () => {
  assert.deepEqual(keys(undefined), ALL);
});

test('a reason picked on an earlier opening is not sent once the answer no longer offers it', async () => {
  const root = document.getElementById('root');
  const draw = async (a) => {
    render(html`<${P.Report} answer=${a} />`, root);
    await settle();
  };
  const click = async (sel, text) => {
    [...root.querySelectorAll(sel)].find((b) => text === undefined || b.textContent === text).click();
    await settle();
  };
  await draw(classBus);
  await click('.report-open');
  await click('.report-chip', 'Bus never came');
  await click('.report-cancel');
  await draw(riding);
  await click('.report-open');
  assert.ok(![...root.querySelectorAll('.report-chip')].some((b) => b.textContent === 'Bus never came'));
  assert.equal(root.querySelector('.report-chip[aria-pressed="true"]'), null, 'nothing shows as picked');
  assert.ok(root.querySelector('.report-send').disabled, 'nothing to send');
  root.querySelector('form').dispatchEvent(new Event('submit', { cancelable: true }));
  await settle();
  assert.deepEqual(sent, []);
  render(null, root);
});

test('a wrong answer is sent by anyone, with how to reach them only when they say', async () => {
  const root = document.getElementById('root');
  sent.length = 0;
  const report = async (contact) => {
    render(html`<${P.Report} answer=${classBus} />`, root);
    await settle();
    root.querySelector('.report-open').click();
    await settle();
    root.querySelector('.report-chip').click();
    const box = root.querySelector('#report-contact');
    assert.equal(box.getAttribute('maxlength'), '100');
    box.value = contact;
    box.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    root.querySelector('form').dispatchEvent(new Event('submit', { cancelable: true }));
    await settle(10);
    render(null, root);
  };
  await report('  ');
  await report(' @sam on Telegram ');
  assert.deepEqual(
    sent.map((body) => body.contact),
    [undefined, '@sam on Telegram'],
  );
});
