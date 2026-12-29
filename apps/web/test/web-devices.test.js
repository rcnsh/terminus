import test from 'node:test';
import assert from 'node:assert/strict';
import { page, settle } from './_dom.mjs';
import { useLang, web } from './_web.mjs';

useLang('en');
page({ html: '<div id="root"></div>' });
const DAY = Date.parse('2026-10-22T02:00:00Z');
const device = (id, name, platform, more = {}) => ({
  id,
  name,
  platform,
  watch: false,
  phone: null,
  created: DAY,
  lastSeen: DAY,
  current: false,
  ...more,
});
const HERE = device('here', 'Safari on Mac', 'web', { current: true });
const PHONE = device('phone', 'Sam’s iPhone', 'ios');
const WATCH = device('watch', 'Sam’s Apple Watch', 'ios', { watch: true, phone: 'phone' });
const LAPTOP = device('laptop', 'Chrome on Windows', 'web');

let held = [];
let sent = [];
let refusal = null;
globalThis.fetch = async (path, init = {}) => {
  const method = init.method ?? 'GET';
  const url = String(path);
  if (method !== 'GET') sent.push([method, url, init.body && JSON.parse(init.body)]);
  if (refusal && method !== 'GET') return refusal.clone();
  if (method === 'DELETE') held = held.filter((d) => !url.endsWith(`/${d.id}`));
  if (url === '/api/me/devices') return Response.json({ devices: held });
  return Response.json(url === '/api/me/pair-code' ? { code: 'ABC234', issuedAt: DAY, expires: Date.now() + 600_000 } : { ok: true });
};
const { html, render } = await web('assets/ui.js');
const { showAccountOf } = await web('account/dom.js');
const { Devices, Feedback, withWatches } = await web('account/settings-pages.js');
const root = document.getElementById('root');
const me = { accountTag: 'shown', devices: 2 };
showAccountOf(me);
const button = (text) => [...root.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent) === text);
const press = async (text) => {
  button(text).click();
  await settle(10);
};
const draw = async (devices) => {
  [held, sent, refusal] = [devices, [], null];
  render(html`<${Devices} me=${me} />`, root);
  await settle(10);
};
const names = () => [...root.querySelectorAll('.device strong')].map((x) => x.textContent);
test.afterEach(() => render(null, root));

test('each Watch comes under its phone, and one whose phone is not listed is left out', () => {
  const lost = device('lost', 'A Watch', 'ios', { watch: true, phone: 'gone' });
  assert.deepEqual(
    withWatches([WATCH, HERE, lost, PHONE, LAPTOP]).map((d) => d.id),
    ['here', 'phone', 'watch', 'laptop'],
  );
});

test('the list names this browser, other browsers, phones and Watches, and removes any but this one', async () => {
  await draw([WATCH, HERE, PHONE, LAPTOP]);
  assert.deepEqual(names(), ['Safari on Mac', 'Sam’s iPhone', 'Sam’s Apple Watch', 'Chrome on Windows']);
  assert.match(root.querySelector('.device').textContent, /This browser$/);
  assert.equal(button('Remove Safari on Mac'), undefined);
  for (const { name } of [PHONE, WATCH, LAPTOP]) assert.ok(button(`Remove ${name}`), name);
});

test('removing a device asks first, then takes it off the list', async () => {
  await draw([HERE, PHONE, WATCH, LAPTOP]);
  await press('Remove Chrome on Windows');
  assert.equal(root.querySelector('#confirm-title').textContent, 'Remove Chrome on Windows?');
  await press('Cancel');
  assert.deepEqual(sent, []);
  await press('Remove Chrome on Windows');
  await press('Remove');
  assert.deepEqual(sent, [['DELETE', '/api/me/devices/laptop', undefined]]);
  assert.deepEqual(names(), ['Safari on Mac', 'Sam’s iPhone', 'Sam’s Apple Watch']);
});

test('a device removed elsewhere in the meantime just goes from the list', async () => {
  await draw([HERE, LAPTOP]);
  await press('Remove Chrome on Windows');
  held = [HERE];
  refusal = Response.json({ error: 'no such device' }, { status: 404 });
  await press('Remove');
  assert.deepEqual(names(), ['Safari on Mac']);
});

test('five devices are the most: a Watch does not count, and a full list says what to do', async () => {
  const four = [HERE, PHONE, LAPTOP, device('d', 'Pixel', 'android')];
  await draw([...four, WATCH]);
  assert.ok(button('Add a device'));
  render(null, root);
  await draw([...four, WATCH, device('e', 'MacBook', 'macos')]);
  assert.equal(button('Add a device'), undefined);
  assert.match(root.textContent, /5 devices is the most there can be\. Remove one to add another\./);
});

test('Add a device shows a code from a browser, and says who took it', async () => {
  await draw([HERE]);
  await press('Add a device');
  await settle(20);
  assert.deepEqual(sent, [['POST', '/api/me/pair-code', undefined]]);
  assert.equal(root.querySelector('.flaps').getAttribute('aria-label'), 'ABC 234');
  held = [HERE, { ...PHONE, created: DAY - 30_000 }];
  document.dispatchEvent(new Event('visibilitychange'));
  await settle(20);
  assert.ok(root.querySelector('.flaps'), 'a late installation from an earlier code does not count');
  held = [HERE, { ...LAPTOP, installing: true }];
  document.dispatchEvent(new Event('visibilitychange'));
  await settle(20);
  assert.ok(root.querySelector('.flaps'));
  assert.doesNotMatch(root.querySelector('.pairing').textContent, /now has your timetable/);
  held = [HERE, LAPTOP];
  document.dispatchEvent(new Event('visibilitychange'));
  await settle(20);
  assert.match(root.querySelector('.pairing').textContent, /Chrome on Windows now has your timetable\./);
  assert.equal(root.querySelector('.flaps'), null, 'the spent code goes');
  assert.ok(names().includes('Chrome on Windows'));
});

test('feedback goes with a contact line only when one is given', async () => {
  [sent, refusal] = [[], null];
  render(html`<${Feedback} />`, root);
  const type = (id, value) => {
    const box = root.querySelector(id);
    box.value = value;
    box.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const send = async () => {
    await settle();
    root.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await settle(10);
  };
  type('#feedback-note', 'More buses');
  type('#feedback-contact', '   ');
  await send();
  type('#feedback-note', 'And fewer hills');
  type('#feedback-contact', ' @sam on Telegram ');
  await send();
  assert.deepEqual(
    sent.map(([, , body]) => body),
    [
      { kind: 'other', note: 'More buses', platform: 'web' },
      { kind: 'other', note: 'And fewer hills', contact: '@sam on Telegram', platform: 'web' },
    ],
  );
  assert.equal(root.querySelector('#feedback-contact').getAttribute('maxlength'), '100');
});
