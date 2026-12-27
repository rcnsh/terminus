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
  render(html`<${Account} me=${{ email: 'you@u.nus.edu', anonymous: false }} />`, root);
  await settle();
  await press('Delete account');
  assert.ok(root.querySelector('dialog').open);
  await press('Cancel');
  assert.equal(root.querySelector('dialog'), null);
  assert.deepEqual(deletes, []);

  await press('Delete account');
  dispatchEvent(new Event('hashchange'));
  await settle();
  assert.equal(root.querySelector('dialog'), null, 'leaving the page closes the question');
  assert.deepEqual(deletes, []);

  await press('Delete account');
  await press('Delete');
  assert.equal(root.querySelector('dialog'), null);
  assert.equal(deletes.length, 1);
  assert.match(deletes[0], /\/api\/me$/);
  assert.match(root.textContent, /Try again later/);

  await press('Delete account');
  await press('Delete');
  assert.equal(deletes.length, 2, 'a failed delete can be tried again');
  render(null, root);
});

test('a question asked on one account goes when the page moves to another, and Delete names the account shown', async () => {
  const draw = async (accountTag) => {
    showAccountOf({ accountTag });
    render(html`<${Account} me=${{ email: `${accountTag}@u.nus.edu`, anonymous: false, accountTag }} />`, root);
    await settle();
  };
  await draw('first');
  await press('Delete account');
  const sent = deletes.length;
  await draw('second');
  assert.equal(root.querySelector('dialog'), null);
  assert.equal(deletes.length, sent);
  await press('Delete account');
  await press('Delete');
  assert.equal(tags.at(-1), 'second');
  render(null, root);
});

test('the link to download the data names the account in its address', async () => {
  render(html`<${Account} me=${{ email: 'you@u.nus.edu', anonymous: false, accountTag: 'shown' }} />`, root);
  await settle();
  assert.equal(root.querySelector('a[download]').getAttribute('href'), '/api/me/export?account=shown');
  render(null, root);
});

test('Sign out everywhere names the account the page shows', async () => {
  globalThis.confirm = () => true;
  showAccountOf({ accountTag: 'shown' });
  render(html`<${Account} me=${{ email: 'you@u.nus.edu', anonymous: false, accountTag: 'shown' }} />`, root);
  await settle();
  await press('Sign out everywhere');
  assert.match(deletes.at(-1), /\/api\/me\/sessions$/);
  assert.equal(tags.at(-1), 'shown');
  render(null, root);
});

test('Sign out everywhere is offered only to an account with an email to come back with', async () => {
  for (const [me, offered] of [
    [{ email: null, anonymous: true }, false],
    [{ email: 'you@u.nus.edu', anonymous: false }, true],
    [{ email: 'you@u.nus.edu' }, true],
  ]) {
    render(html`<${Account} me=${me} />`, root);
    await settle();
    const rows = [...root.querySelectorAll('button')].map((b) => b.textContent);
    assert.deepEqual([rows.includes('Sign out everywhere'), rows.includes('Delete account')], [offered, true]);
    render(null, root);
  }
});

test('a pairing code and an API key are asked for on the account the page shows', async () => {
  const me = { email: 'you@u.nus.edu', anonymous: false, accountTag: 'shown' };
  render(html`<${Devices} me=${me} />`, root);
  await settle();
  await press('Add a device');
  await settle(20);
  render(html`<${Account} me=${me} />`, root);
  await settle();
  root.querySelector('.keys-name').form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await settle();
  assert.deepEqual(asks, [
    ['/api/me/pair-code', 'shown'],
    ['/api/me/keys', 'shown'],
  ]);
  render(null, root);
});
