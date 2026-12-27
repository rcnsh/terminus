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
const { api, nameKeptAccount, onOtherAccount, onSessionEnded, send, showAccountOf, showNobody } = await web('account/dom.js');
const named = () => sent.splice(0).map(({ method, path, account }) => [method, path, account]);
const REFUSED = { error: 'nothing was changed', otherAccount: true };
let moves = 0;
onOtherAccount.run = () => moves++;
let ends = 0;
onSessionEnded.run = () => ends++;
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

test('an account known only from what was kept names the requests, and tells the other tabs nothing', async () => {
  showAccountOf(null);
  localStorage.setItem('terminus.account', 'live+');
  nameKeptAccount({ accountTag: 'kept', email: null });
  await api('/api/me/signal', { method: 'POST', body: {} });
  assert.deepEqual(named(), [['POST', '/api/me/signal', 'kept']]);
  assert.equal(localStorage.getItem('terminus.account'), 'live+');
  document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(await moved(), 0);
  showAccountOf({ accountTag: 'live', email: 'you@u.nus.edu' });
  nameKeptAccount({ accountTag: 'kept' });
  await send('/api/me/next');
  assert.deepEqual(named(), [['GET', '/api/me/next', 'live']], 'what the server said since is not replaced');
});

test('a change waiting for the account is not sent once the page has dropped what it showed', async () => {
  showAccountOf(null);
  let tell;
  answer = ({ path }) => (path === '/api/me' ? new Promise((done) => (tell = done)) : Response.json({}));
  const asked = send('/api/me');
  const change = api('/api/me/signal', { method: 'POST', body: {} }).catch((err) => err);
  await settle();
  tell(Response.json({}));
  await asked;
  showAccountOf(null);
  showAccountOf({ accountTag: 'another' });
  assert.equal((await change).isOtherAccount, true);
  assert.deepEqual(named(), [['GET', '/api/me', undefined]]);
  answer = () => Response.json({});
});

test('a page on a kept account hears another tab say someone else is signed in, and not the same account', async () => {
  const says = (newValue) => window.dispatchEvent(Object.assign(new Event('storage'), { key: 'terminus.account', newValue }));
  showAccountOf(null);
  nameKeptAccount({ accountTag: 'kept' });
  says('kept+');
  says(null);
  assert.equal(await moved(), 0);
  says('other');
  assert.equal(await moved(), 1);
});

test('a request in an account’s name that finds nobody signed in says the session is over', async () => {
  showAccountOf({ accountTag: 'shown' });
  answer = () => Response.json({ error: 'sign in' }, { status: 401 });
  await assert.rejects(api('/api/me/profile', { method: 'PUT', body: {} }), (err) => err.status === 401);
  assert.equal(ends, 1);
  showNobody();
  await assert.rejects(api('/api/auth/code', { method: 'POST', body: {} }));
  await send('/api/me');
  assert.equal(ends, 1, 'a page that shows nobody had no session to lose');
  answer = () => Response.json({});
  sent.length = 0;
});

test('a 401 is handed on only while the account that asked is still the one here', async () => {
  const askedAs = async (before, after, path = '/api/campus') => {
    before();
    let tell;
    answer = () => new Promise((done) => (tell = done));
    const asked = send(path).then(
      (res) => res.status,
      (err) => (err.isOtherAccount ? 'left' : err),
    );
    await settle();
    after();
    tell(Response.json({ error: 'sign in' }, { status: 401 }));
    return asked;
  };
  const shows = (accountTag, email) => () => showAccountOf({ accountTag, email });
  const unknown = () => showAccountOf(null);
  ends = 0;
  assert.equal(await askedAs(shows('a'), shows('b')), 'left');
  assert.equal(await askedAs(shows('a'), shows('b'), '/api/me/next'), 'left');
  assert.equal(await askedAs(shows('a'), unknown), 'left', 'the next account is not known yet');
  assert.equal(await askedAs(shows('a'), () => localStorage.setItem('terminus.account', 'b+')), 'left', 'only another tab has said so');
  assert.equal(await askedAs(unknown, () => [shows('a')(), unknown(), shows('b')()]), 'left', 'asked before anyone was known');
  assert.equal(ends, 0);

  assert.equal(await askedAs(shows('a'), () => {}), 401);
  assert.equal(await askedAs(shows('a'), shows('a', 'you@u.nus.edu')), 401, 'the same account with an email added');
  assert.equal(await askedAs(shows('a'), showNobody), 401);
  assert.equal(await askedAs(unknown, shows('a')), 401, 'an early request is the caller’s to ask again');
  assert.equal(ends, 0, 'none of these named an account');
  assert.equal(await askedAs(shows('a'), () => {}, '/api/me/next'), 401);
  assert.equal(ends, 1);
  answer = () => Response.json({});
  sent.length = 0;
});
