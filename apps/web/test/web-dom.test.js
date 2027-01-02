import test from 'node:test';
import assert from 'node:assert/strict';

import { api, quietMs, send, sentences, showNobody } from '../public/account/dom.js';

globalThis.window ??= {};
const realFetch = globalThis.fetch;
test.afterEach(() => {
  globalThis.fetch = realFetch;
});

const reply =
  (body, init = {}) =>
  () =>
    Promise.resolve(new Response(body, { status: 200, ...init }));

test('a request that gets no reply gives up at its time limit', { timeout: 2_000 }, async () => {
  globalThis.fetch = (_, init) => new Promise((_, fail) => init.signal.addEventListener('abort', () => fail(init.signal.reason)));
  const started = Date.now();
  await assert.rejects(send('/api/me/next', { timeoutMs: 50 }), { message: "Couldn't reach terminus. Check your connection." });
  assert.ok(Date.now() - started < 2_000);
});

test('a 200 that is not JSON (a captive portal) is a failure, not an empty answer', async () => {
  globalThis.fetch = reply('<html><body>Sign in to the Wi-Fi</body></html>', { headers: { 'content-type': 'text/html' } });
  await assert.rejects(api('/api/me'), { message: "Couldn't reach terminus. Check your connection." });
});

test('JSON and an empty success still come through; an error keeps the server words', async () => {
  globalThis.fetch = reply('{"ok":true}');
  assert.deepEqual(await api('/api/me'), { ok: true });
  showNobody();
  globalThis.fetch = reply(null, { status: 204 });
  assert.deepEqual(await api('/api/me/push', { method: 'DELETE' }), {});
  globalThis.fetch = reply('{"error":"not a valid NUSMods share link"}', { status: 400 });
  await assert.rejects(api('/api/me/import/preview', { method: 'POST', body: {} }), {
    message: 'Not a valid NUSMods share link.',
    status: 400,
  });
});

test('a 200 whose body stops part way is a failure, not an empty answer', async () => {
  globalThis.fetch = (_, init) => {
    const body = new ReadableStream({
      start(c) {
        c.enqueue(new TextEncoder().encode('{"home":'));
        init.signal.addEventListener('abort', () => c.error(init.signal.reason));
      },
    });
    return Promise.resolve(new Response(body, { status: 200 }));
  };
  await assert.rejects(api('/api/me/profile', { timeoutMs: 50 }), { message: "Couldn't reach terminus. Check your connection." });
});

test('a write waits longer than a read before giving up', async () => {
  const asked = [];
  const real = AbortSignal.timeout;
  AbortSignal.timeout = (ms) => (asked.push(ms), new AbortController().signal);
  globalThis.fetch = () => Promise.resolve(new Response('{}', { status: 200 }));
  try {
    await api('/api/me/import/preview', { method: 'POST', body: {} });
    await api('/api/me/profile', { method: 'PUT', body: {} });
    await api('/api/me/profile');
  } finally {
    AbortSignal.timeout = real;
  }
  assert.equal(asked.length, 3);
  assert.ok(asked[0] > 25_000 && asked[1] > 25_000, `writes get ${asked[0]} ms and ${asked[1]} ms`);
  assert.equal(asked[2], 20_000, 'a read gives up at 20 s');
});

test('no connection at all reads as a sentence, not the browser words', async () => {
  globalThis.fetch = () => Promise.reject(new TypeError('Failed to fetch'));
  await assert.rejects(api('/api/me/profile', { method: 'PUT', body: {} }), { message: "Couldn't reach terminus. Check your connection." });
});

test('what a screen reader says is stopped as the page writes it: ". " in English, "。" in Chinese', () => {
  const parts = ['To COM3', null, 'Leave by 09:03', '', 'D2 from PGP 09:08'];
  assert.equal(sentences(parts), 'To COM3. Leave by 09:03. D2 from PGP 09:08');
  const was = globalThis.window.i18n;
  globalThis.window.i18n = { lang: 'zh', t: (en) => en };
  try {
    assert.equal(sentences(['去 COM3', '约 09:03 前出发']), '去 COM3。约 09:03 前出发');
  } finally {
    globalThis.window.i18n = was;
  }
});

test("signed out elsewhere: the account's things go, the browser's look stays, and it's off to sign in", async () => {
  const { memoryStorage } = await import('./_web.mjs');
  const realStorage = globalThis.localStorage;
  const realLocation = globalThis.location;
  const kept = { 'terminus-lang': 'zh', 'terminus-theme': 'dark', 'terminus.clock': '24' };
  const store = memoryStorage({ ...kept, 'added-places': '[{"to":"COM3"}]', 'terminus-lang-applied': 'zh', 'terminus.push-account': 'A+' });
  const went = [];
  Object.defineProperty(globalThis, 'localStorage', { value: store, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'location', { value: { replace: (u) => went.push(u) }, configurable: true, writable: true });
  try {
    const { signedOut } = await import('../public/account/dom.js');
    await assert.rejects(signedOut(), { message: 'signed out' });
    assert.equal(store.getItem('added-places'), null);
    assert.equal(store.getItem('terminus-lang-applied'), null);
    assert.equal(
      store.getItem('terminus.push-account'),
      'A',
      'the code stays, as the privacy policy says, and the choice of reminders goes',
    );
    for (const [k, v] of Object.entries(kept)) assert.equal(store.getItem(k), v, k);
    assert.deepEqual(went, ['/account/?next=/app/']);
  } finally {
    Object.defineProperty(globalThis, 'localStorage', { value: realStorage, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'location', { value: realLocation, configurable: true, writable: true });
  }
});

test('signed out, a language that came from the account goes with it, and one chosen on this device stays for the next account', async () => {
  const { loadI18n } = await import('./_web.mjs');
  const { forgetAccountHere } = await import('../public/account/dom.js');
  const realStorage = globalThis.localStorage;
  const nextAccount = async (use, stored = null) => {
    const { i18n, storage } = loadI18n({ stored });
    Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true, writable: true });
    use(i18n);
    await forgetAccountHere();
    await forgetAccountHere();
    return [i18n.followAccount('auto'), i18n.pref()];
  };
  try {
    const copied = (i18n) => assert.equal(i18n.followAccount('auto'), 'zh');
    assert.deepEqual(await nextAccount(copied, 'zh'), ['zh', 'zh'], 'copied into the account');
    assert.deepEqual(await nextAccount((i18n) => i18n.followAccount('zh'), 'zh'), ['zh', 'zh'], 'the account had the same');
    const picked = (i18n) => {
      i18n.followAccount('auto');
      i18n.noteAccount('zh');
      i18n.setLang('zh');
      i18n.followAccount('zh');
    };
    assert.deepEqual(await nextAccount(picked), ['zh', 'zh'], 'picked in Settings here');
    assert.deepEqual(await nextAccount((i18n) => i18n.followAccount('zh')), [null, 'auto'], 'only the account had it');
  } finally {
    Object.defineProperty(globalThis, 'localStorage', { value: realStorage, configurable: true, writable: true });
  }
});

test('every 401 in the web app goes through signedOut, so none skips forgetting the account', async () => {
  const fs = await import('node:fs');
  for (const f of ['app/app.js', 'app/buses.js', 'app/map.js']) {
    const src = fs.readFileSync(new URL(`../public/${f}`, import.meta.url), 'utf8');
    assert.match(src, /status === 401\) await signedOut\(\);/, f);
    assert.doesNotMatch(src, /location\.replace\('\/account\//, f);
  }
});

test('a 503 with a Retry-After quiets its scope for that long, as a 429 does; one without does not', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 0 });
  const sent = [];
  globalThis.fetch = async (path) => {
    sent.push(path);
    return new Response('{}', { status: 503, headers: path === '/api/me/day' ? {} : { 'retry-after': '30' } });
  };
  await send('/api/me/day');
  assert.equal(quietMs('/api/me/next'), 0);
  await send('/api/buses?svc=D1');
  assert.equal(quietMs('/api/me/next'), 30_000);
  assert.equal(quietMs('/api/auth/logout'), 0);
  await assert.rejects(send('/api/me/next'), { status: 429 });
  t.mock.timers.tick(30_000);
  assert.equal(quietMs('/api/me/next'), 0);
  assert.deepEqual(sent, ['/api/me/day', '/api/buses?svc=D1']);
});

test('the wait after a busy reply is never over 5 minutes, even when the device’s clock moves back a month', async (t) => {
  const DAY = 86_400_000;
  t.mock.timers.enable({ apis: ['Date'], now: 60 * DAY });
  globalThis.fetch = async () => new Response('{}', { status: 429, headers: { 'retry-after': '30' } });
  await send('/api/buses?svc=D1');
  assert.equal(quietMs('/api/buses'), 30_000);
  t.mock.timers.setTime(30 * DAY);
  assert.equal(quietMs('/api/buses'), 300_000);
  t.mock.timers.setTime(61 * DAY);
  assert.equal(quietMs('/api/buses'), 0);
});

test('a 429 from the app quiets the app, never a sign-out', async () => {
  const sent = [];
  globalThis.fetch = async (path) => {
    sent.push(path);
    return new Response('{}', {
      status: path === '/api/me/next' ? 429 : 200,
      headers: { 'retry-after': '60', 'content-type': 'application/json' },
    });
  };
  await send('/api/me/next');
  await assert.rejects(send('/api/me/day'), { status: 429 });
  assert.equal((await send('/api/auth/logout', { method: 'POST' })).status, 200);
  assert.deepEqual(sent, ['/api/me/next', '/api/auth/logout']);
});
