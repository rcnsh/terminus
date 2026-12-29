import test from 'node:test';
import assert from 'node:assert/strict';
import { page, settle } from './_dom.mjs';
import { useLang, web } from './_web.mjs';

useLang('en');
page({ html: '<div id="root"></div>' });
const deletes = [];
const tags = [];
const asks = [];
globalThis.fetch = async (path, init) => {
  if (init?.method === 'POST') asks.push([String(path), init.headers['x-terminus-account']]);
  if (init?.method !== 'DELETE') return Response.json({ keys: [], devices: [] });
  deletes.push(String(path));
  tags.push(init.headers['x-terminus-account']);
  return Response.json({ error: 'Try again later' }, { status: 503 });
};
const { html, render } = await web('assets/ui.js');
const { showAccountOf } = await web('account/dom.js');
const { Account, Devices } = await web('account/settings-pages.js');
const root = document.getElementById('root');
const press = async (text) => {
  [...root.querySelectorAll('button')].find((b) => b.textContent === text).click();
  await settle();
};

test('deleting an account asks in a dialog, and only Delete goes ahead', async () => {
  render(html`<${Account} me=${{}} devices=${1} />`, root);
  await settle();
  await press('Delete my data');
  assert.ok(root.querySelector('dialog').open);
  await press('Cancel');
  assert.equal(root.querySelector('dialog'), null);
  assert.deepEqual(deletes, []);

  await press('Delete my data');
  dispatchEvent(new Event('hashchange'));
  await settle();
  assert.equal(root.querySelector('dialog'), null, 'leaving the page closes the question');
  assert.deepEqual(deletes, []);

  await press('Delete my data');
  await press('Delete');
  assert.equal(root.querySelector('dialog'), null);
  assert.equal(deletes.length, 1);
  assert.match(deletes[0], /\/api\/me$/);
  assert.match(root.textContent, /Try again later/);

  await press('Delete my data');
  await press('Delete');
  assert.equal(deletes.length, 2, 'a failed delete can be tried again');
  render(null, root);
});

test('a question asked on one account goes when the page moves to another, and Delete names the account shown', async () => {
  const draw = async (accountTag) => {
    showAccountOf({ accountTag });
    render(html`<${Account} me=${{ accountTag }} devices=${1} />`, root);
    await settle();
  };
  await draw('first');
  await press('Delete my data');
  const sent = deletes.length;
  await draw('second');
  assert.equal(root.querySelector('dialog'), null);
  assert.equal(deletes.length, sent);
  await press('Delete my data');
  await press('Delete');
  assert.equal(tags.at(-1), 'second');
  render(null, root);
});

test('the link to download the data names the account in its address', async () => {
  render(html`<${Account} me=${{ accountTag: 'shown' }} devices=${1} />`, root);
  await settle();
  assert.equal(root.querySelector('a[download]').getAttribute('href'), '/api/me/export?account=shown');
  render(null, root);
});

for (const [devices, unpairs, warning] of [
  [1, false, 'This deletes your timetable, favourites and settings. Any API keys will stop working. This cannot be undone.'],
  [
    2,
    true,
    'This deletes your timetable, favourites and settings on all your devices. Any API keys will stop working. This cannot be undone.',
  ],
])
  test(`on ${devices === 1 ? 'the only device, Delete my data is the one way to leave' : 'one of two devices, Unpair is offered too, and Delete my data says it covers them all'}`, async () => {
    render(html`<${Account} me=${{ accountTag: 'shown' }} devices=${devices} />`, root);
    await settle();
    const rows = [...root.querySelectorAll('button')].map((b) => b.textContent);
    assert.deepEqual([rows.includes('Unpair this browser'), rows.includes('Delete my data')], [unpairs, true]);
    await press('Delete my data');
    assert.equal(root.querySelector('#confirm-text').textContent, warning);
    render(null, root);
  });

for (const devices of [1, 2])
  test(`deleting with API keys warns that the keys will stop working (devices: ${devices})`, async (t) => {
    t.mock.method(globalThis, 'fetch', async () =>
      Response.json({ keys: [{ id: 'active', created: 1, name: 'script', hint: 'hint' }], devices: [] }),
    );
    render(html`<${Account} me=${{ accountTag: 'shown' }} devices=${devices} />`, root);
    await settle();
    await press('Delete my data');
    const warning = root.querySelector('#confirm-text').textContent;
    assert.match(warning, /API keys will stop working/);
    assert.equal(warning.includes('on all your devices'), devices > 1);
    render(null, root);
  });

test('Unpair says what stays and how to come back', async () => {
  render(html`<${Account} me=${{ accountTag: 'shown' }} devices=${2} />`, root);
  await settle();
  await press('Unpair this browser');
  assert.equal(
    root.querySelector('#confirm-text').textContent,
    'Your timetable stays on your other devices. Pair again with a code from one of them.',
  );
  render(null, root);
});

test('a pairing code and an API key are asked for on the account the page shows', async () => {
  const me = { accountTag: 'shown' };
  showAccountOf(me);
  render(html`<${Devices} me=${me} />`, root);
  await settle();
  await press('Add a device');
  await settle(20);
  render(html`<${Account} me=${me} devices=${1} />`, root);
  await settle();
  root.querySelector('.keys-name').form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await settle();
  assert.deepEqual(asks, [
    ['/api/me/pair-code', 'shown'],
    ['/api/me/keys', 'shown'],
  ]);
  render(null, root);
});

test('a key created while Delete is open is covered by the confirmation', async (t) => {
  let keys = [];
  const creation = Promise.withResolvers();
  t.mock.method(globalThis, 'fetch', async (path, { method }) => {
    if (path === '/api/me/devices') return Response.json({ devices: [] });
    if (method === 'POST') {
      await creation.promise;
      keys = [{ id: 'id', name: 'script', created: 1, hint: 'hint' }];
      return Response.json({ key: 'test' });
    }
    return Response.json({ keys });
  });
  render(html`<${Account} me=${{ accountTag: 'shown' }} devices=${1} />`, root);
  await settle();
  root.querySelector('.keys-name').form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await press('Delete my data');
  creation.resolve();
  await settle(20);
  assert.match(root.textContent, /Revoke/);
  assert.match(root.querySelector('#confirm-text').textContent, /API keys will stop working/);
  render(null, root);
});
