import test from 'node:test';
import assert from 'node:assert/strict';
import { page, settle } from './_dom.mjs';
import { useLang, web } from './_web.mjs';

useLang('en');
page();
const sent = [];
let answer = () => Response.json({});
globalThis.fetch = (path, init = {}) => {
  const one = { path: String(path), method: init.method ?? 'GET', account: init.headers?.['x-terminus-account'] };
  sent.push(one);
  return Promise.resolve().then(() => answer(one));
};
const { api, onOtherAccount, send, showAccountOf, showNobody } = await web('account/dom.js');
const named = () => sent.splice(0).map(({ method, path, account }) => [method, path, account]);
const REFUSED = { error: 'nothing was changed', otherAccount: true };
let moves = 0;
onOtherAccount.run = () => moves++;
const moved = async () => {
  await settle();
  const n = moves;
  moves = 0;
  return n;
};

test('every request about the account says which one the page shows, but the one that asks who is signed in', async () => {
  showAccountOf({ accountTag: 'shown', email: 'you@u.nus.edu' });
  await send('/api/me');
  await send('/api/me/next?h12=1');
  await send('/api/campus');
  await api('/api/me', { method: 'DELETE' });
  await api('/api/me/profile', { method: 'PUT', body: {} });
  await api('/api/auth/logout', { method: 'POST' });
  await api('/api/auth/code', { method: 'POST', body: {} });
  assert.deepEqual(named(), [
    ['GET', '/api/me', undefined],
    ['GET', '/api/me/next?h12=1', 'shown'],
    ['GET', '/api/campus', undefined],
    ['DELETE', '/api/me', 'shown'],
    ['PUT', '/api/me/profile', 'shown'],
    ['POST', '/api/auth/logout', 'shown'],
    ['POST', '/api/auth/code', 'shown'],
  ]);
  assert.equal(localStorage.getItem('terminus.account'), 'shown+');
});

test('a page that shows nobody names nobody, and says so to the other tabs', async () => {
  showNobody();
  await api('/api/auth/anon/web', { method: 'POST', body: {} });
  assert.deepEqual(named(), [['POST', '/api/auth/anon/web', undefined]]);
  assert.equal(localStorage.getItem('terminus.account'), '');
});

test('a change made while the page still asks who is signed in waits for the answer, and a read does not', async () => {
  showAccountOf(null);
  let tell;
  answer = ({ path }) => (path === '/api/me' ? new Promise((done) => (tell = done)) : Response.json({}));
  const asked = send('/api/me');
  const change = api('/api/me/signal', { method: 'POST', body: {} });
  await send('/api/me/day');
  await settle();
  assert.deepEqual(named(), [
    ['GET', '/api/me', undefined],
    ['GET', '/api/me/day', undefined],
  ]);
  tell(Response.json({}));
  await asked;
  showAccountOf({ accountTag: 'late' });
  await change;
  assert.deepEqual(named(), [['POST', '/api/me/signal', 'late']]);
  assert.equal(localStorage.getItem('terminus.account'), 'late');

  showAccountOf(null);
  answer = ({ path }) => (path === '/api/me' ? Promise.reject(new TypeError('offline')) : Response.json({}));
  const failing = send('/api/me').catch(() => {});
  const unnamed = api('/api/me/signal', { method: 'POST', body: {} });
  await Promise.all([failing, unnamed]);
  assert.deepEqual(named(), [
    ['GET', '/api/me', undefined],
    ['POST', '/api/me/signal', undefined],
  ]);
  answer = () => Response.json({});
});

test('a refusal for the account the page shows is acted on once, and one for an account it has left since is not', async () => {
  showAccountOf({ accountTag: 'shown' });
  answer = () => Response.json(REFUSED, { status: 412 });
  await assert.rejects(api('/api/me/keys', { method: 'POST', body: {} }), (err) => err.isOtherAccount && err.status === 412);
  assert.equal(await moved(), 1);
  assert.equal((await send('/api/me/next')).status, 412);
  assert.equal(await moved(), 1, 'a read too');

  let tell;
  answer = () => new Promise((done) => (tell = done));
  const late = api('/api/me/profile', { method: 'PUT', body: {} }).catch((err) => err);
  await settle();
  showAccountOf({ accountTag: 'next' });
  tell(Response.json(REFUSED, { status: 412 }));
  assert.equal((await late).isOtherAccount, true);
  assert.equal(await moved(), 0);

  answer = () => Response.json({ error: 'someone else saved first' }, { status: 412 });
  await assert.rejects(api('/api/me/profile', { method: 'PUT', body: {}, ifMatch: '"1"' }), (err) => !err.isOtherAccount);
  assert.equal(await moved(), 0, 'an outdated save is not a refusal');
  answer = () => Response.json({});
  sent.length = 0;
});

test('another tab that shows a different account, or the same one with an email added, is heard; the same one is not', async () => {
  const says = (key, newValue) => window.dispatchEvent(Object.assign(new Event('storage'), { key, newValue }));
  showAccountOf({ accountTag: 'shown' });
  says('terminus.account', 'shown');
  says('terminus.clock', 'other');
  assert.equal(await moved(), 0);
  says('terminus.account', 'shown+');
  says('terminus.account', 'other');
  says('terminus.account', '');
  assert.equal(await moved(), 3);
  says('terminus.account', null);
  assert.equal(await moved(), 0, 'storage that was cleared says nothing about who is signed in');
  showAccountOf(null);
  says('terminus.account', 'other');
  assert.equal(await moved(), 0, 'a page that does not know yet finds out for itself');
});

test('a page that missed what another tab said sees it when it is shown again, and a browser that keeps nothing is not asked', async () => {
  const shownAgain = () => document.dispatchEvent(new Event('visibilitychange'));
  showAccountOf({ accountTag: 'shown' });
  shownAgain();
  assert.equal(await moved(), 0);
  localStorage.setItem('terminus.account', 'other+');
  shownAgain();
  assert.equal(await moved(), 1);

  const { setItem } = localStorage;
  localStorage.setItem = () => {
    throw new DOMException('Quota exceeded.', 'QuotaExceededError');
  };
  showAccountOf({ accountTag: 'unsaid' });
  shownAgain();
  window.dispatchEvent(Object.assign(new Event('storage'), { key: 'terminus.account', newValue: 'other+' }));
  assert.equal(await moved(), 0, 'what is kept there is not what this page said');
  localStorage.setItem = setItem;
});
