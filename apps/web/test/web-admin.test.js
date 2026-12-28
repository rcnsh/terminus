import test from 'node:test';
import assert from 'node:assert/strict';
import { page, settle } from './_dom.mjs';
import { memoryStorage, web } from './_web.mjs';

const { Accounts, Answers, Arrivals, Crashes, Devices, Feed, Overview, Reports, attention, derive, keyRows } = await web('admin/views.js');
const { Model } = await web('admin/model.js');
const { html, render } = await web('assets/ui.js');
const { Chart, ticks } = await web('admin/charts.js');
const { Table } = await web('admin/parts.js');

globalThis.ResizeObserver ??= class {
  observe() {}
  disconnect() {}
};

test("the dashboard's days are Singapore days, and the week leaves today's few hours out", () => {
  const now = '2026-10-23T22:00:00Z';
  const days = Array.from({ length: 15 }, (_, i) => new Date(Date.UTC(2026, 9, 10 + i)).toISOString().slice(0, 10));
  const daily = days.map((day, i) => ({ day, kind: 'answer', n: i === 14 ? 10 : 100 }));
  const d = derive({ now, accounts: { total: 0 }, analytics: { daily } });
  assert.equal(d.d14.at(-1), '2026-10-24');
  assert.equal(d.d14.length, 14);
  assert.equal(d.answers.at(-1), 10, "today's bar holds this morning's answers");
  assert.equal(d.answers.at(-2), 100);
  assert.equal(d.answers7, 700);
  assert.equal(d.answersChange, 0);
});

test("the error rate counts only requests' errors, not the feed's and the cron's", () => {
  const now = '2026-10-23T22:00:00Z';
  const days = Array.from({ length: 15 }, (_, i) => new Date(Date.UTC(2026, 9, 10 + i)).toISOString().slice(0, 10));
  const daily = days.flatMap((day) => [
    { day, kind: 'answer', n: 10 },
    { day, kind: 'error', n: 1 },
    { day, kind: 'background', n: 40 },
  ]);
  const d = derive({ now, accounts: { total: 0 }, analytics: { daily } });
  assert.equal(d.rate7, 0.1);
  assert.equal(d.rate.at(-2), 0.1);
  assert.equal(d.errors.at(-2), 41, 'the errors chart still shows every error');
  assert.equal(d.failed.at(-2), 1);
  assert.equal(d.background.at(-2), 40);
});

test('the Overview warns of a cron step failing run after run, which the error rate leaves out', () => {
  const errors = [
    { route: 'feed buses', n: '103' },
    { route: 'cron token', n: '15' },
    { route: 'cron eta', n: '1' },
  ];
  const d = derive({ now: '2026-10-23T22:00:00Z', accounts: { total: 0 }, analytics: { daily: [], errors } });
  const said = attention({ analytics: d.an, collect: {} }, d).map(([, text]) => text);
  assert.ok(said.includes('The cron’s token step failed 15 times this week.'), said.join(' | '));
  assert.ok(!said.some((t) => /eta step|feed/.test(t)), 'not a one-off failure, nor the feed’s (the Feed page has those)');
});

test('the Overview puts the clean-up’s failing parts in one line, each named, and every other step in its own', () => {
  const errors = [
    { route: 'cron clean-up: old reports', n: '96' },
    { route: 'cron clean-up: idle devices', n: '12' },
    { route: 'cron clean-up: idle accounts', n: '9' },
    { route: 'cron trips', n: '72' },
    { route: 'cron database size', n: '96' },
  ];
  const d = derive({ now: '2026-10-23T22:00:00Z', accounts: { total: 0 }, analytics: { daily: [], errors } });
  const said = attention({ analytics: d.an, collect: {} }, d)
    .map(([, text]) => text)
    .filter((text) => text.includes('cron'));
  assert.deepEqual(said, [
    'The cron’s trips step failed 72 times this week.',
    'The cron’s database size step failed 96 times this week.',
    'Parts of the cron’s clean-up failed this week: old reports 96 times, idle devices 12 times.',
  ]);
});

test('the database: the Overview warns once its size passes the alert, and Accounts shows it either way', () => {
  page({ html: '<div id="root"></div>' });
  const at = (size) => {
    const s = { now: '2026-10-23T22:00:00Z', accounts: { total: 3 }, database: size, analytics: null, collect: {} };
    const root = document.getElementById('root');
    render(null, root);
    render(html`<${Accounts} s=${s} d=${derive(s)} />`, root);
    const tile = [...root.querySelectorAll('.tile')].find((x) => x.querySelector('.k').textContent === 'Database');
    return {
      warned: attention(s, derive(s)).filter(([, text]) => text.includes('database')),
      tile: [
        tile.querySelector('.n').textContent,
        tile.querySelector('.n').classList.contains('bad'),
        tile.querySelector('.sub')?.textContent.trim(),
      ],
    };
  };
  const size = (bytes) => ({ bytes, alertBytes: 2e9, maxBytes: 1e10 });
  assert.deepEqual(at(size(294_912)), { warned: [], tile: ['0.3 MB', false, 'of 10 GB at most'] });
  assert.deepEqual(at(size(1_999_999_999)).warned, []);
  assert.deepEqual(at(size(2_345_000_000)), {
    warned: [['bad', 'The database is 23% full: 2.3 GB of 10 GB.', '#/accounts']],
    tile: ['2.3 GB', true, 'of 10 GB at most'],
  });
  for (const unknown of [size(null), undefined]) assert.deepEqual(at(unknown), { warned: [], tile: ['—', false, undefined] });
});

test("each API key's requests: today and the 7 full days before it, what was turned away, its commonest route, and unlisted keys counted apart", () => {
  const d14 = Array.from({ length: 14 }, (_, i) => new Date(Date.UTC(2026, 9, 11 + i)).toISOString().slice(0, 10));
  const s = {
    apiKeys: {
      list: [
        { id: 'k1', name: 'Bot', hint: 'abcd', email: 'a@u.nus.edu', userId: 'u1' },
        { id: 'k2', name: 'Idle', hint: 'efgh', email: null, userId: 'u2' },
      ],
    },
    analytics: {
      keys: [
        { keyId: 'k1', day: '2026-10-16', outcome: 'ok', n: '500' },
        { keyId: 'k1', day: '2026-10-17', outcome: 'ok', n: '30' },
        { keyId: 'k1', day: '2026-10-23', outcome: 'limited', n: '4' },
        { keyId: 'k1', day: '2026-10-24', outcome: 'ok', n: '10' },
        { keyId: 'k1', day: '2026-10-24', outcome: 'limited', n: '25' },
        { keyId: 'gone', day: '2026-10-20', outcome: 'ok', n: '7' },
      ],
      keyRoutes: [
        { keyId: 'k1', route: '/api/buses', n: '40' },
        { keyId: 'k1', route: '/api/next', n: '29' },
      ],
    },
  };
  const { rows, unlisted, counted } = keyRows(s, d14);
  assert.deepEqual(
    rows.map((r) => [r.id, r.today, r.n7, r.limited7, r.route]),
    [
      ['k1', 35, 34, 4, '/api/buses'],
      ['k2', 0, 0, 0, ''],
    ],
    'the 16th is before the week; today is apart from it',
  );
  assert.equal(unlisted, 7);
  assert.equal(counted, true);
  assert.equal(keyRows({ apiKeys: s.apiKeys, analytics: { error: 'x' } }, d14).rows[0].n7, 0, 'Analytics Engine failing: no counts');
});

const asked = [];
const deferred = () => {
  const d = {};
  d.promise = new Promise((resolve) => (d.answer = (status, body = {}) => resolve(Response.json(body, { status }))));
  return d;
};
const STATS = { now: '2026-10-23T02:00:00Z', accounts: { total: 3 } };

test('the dashboard: a failed first load can be tried again, and Lock wins over a reply still on its way', async (t) => {
  page({ url: 'https://terminus.run/admin/#/reports', html: '<div id="admin"></div>' });
  globalThis.sessionStorage = memoryStorage({ 'terminus-operator-token': 'session' });
  globalThis.fetch = async (url, init) => {
    assert.equal(String(url), '/api/admin/stats');
    asked.push({ token: init.headers['x-health-token'], ...deferred() });
    return asked.at(-1).promise;
  };
  await web('admin/admin.js');
  const root = document.getElementById('admin');
  t.after(() => render(null, root));
  const button = (text) => [...root.querySelectorAll('button')].find((b) => b.textContent.trim() === text);

  asked[0].answer(500);
  await settle();
  assert.match(root.textContent, /The stats answered 500\./);
  assert.ok(button('Try again'), 'a way out of the error besides reloading');
  button('Try again').click();
  await settle();
  assert.equal(asked.length, 2);
  asked[1].answer(200, STATS);
  await settle();
  assert.ok(button('Lock'), 'the dashboard is up');

  button('Refresh').click();
  await settle();
  assert.equal(asked.length, 3);
  button('Lock').click();
  await settle();
  asked[2].answer(200, STATS);
  await settle();
  assert.equal(Boolean(button('Lock')), false, 'still locked');
  assert.equal(sessionStorage.getItem('terminus-operator-token'), null);
});

test('the timelapse token opens the Timelapse alone: no stats asked for, no other section', async (t) => {
  const w = page({ url: 'https://terminus.run/admin/#/timelapse', html: '<div id="admin"></div>' });
  globalThis.Image = w.Image;
  globalThis.sessionStorage = memoryStorage();
  const calls = [];
  let days = 404;
  globalThis.fetch = async (url, init) => {
    calls.push([String(url), init?.headers?.['x-health-token']]);
    if (String(url) === '/api/timelapse/days') return Response.json({ days: [], recording: null }, { status: days });
    return Response.json({}, { status: 404 });
  };
  await web('admin/admin.js?timelapse');
  const root = document.getElementById('admin');
  t.after(() => render(null, root));
  await settle();
  const box = () => root.querySelector('#timelapse-token');
  assert.equal(Boolean(box()), true, "the timelapse token's form, on the timelapse's address");
  assert.equal(Boolean(box().closest('details')?.open), true, 'and open there');
  const submit = async (token) => {
    box().value = token;
    box()
      .closest('form')
      .dispatchEvent(new Event('submit', { cancelable: true }));
    await settle(10);
  };

  await submit('wrong');
  assert.match(root.querySelector('.gate-msg')?.textContent ?? '', /timelapse token was not accepted/);
  assert.equal(sessionStorage.getItem('terminus-operator-token'), null);

  days = 200;
  await submit('tl-token');
  for (let i = 0; i < 100 && !/No days recorded yet/.test(root.textContent); i++) await settle();
  assert.match(root.textContent.slice(-200), /No days recorded yet/);
  assert.deepEqual(
    calls.map(([url, token]) => `${url} ${token}`),
    ['/api/timelapse/days wrong', '/api/timelapse/days tl-token', '/api/timelapse/days tl-token'],
  );
  assert.deepEqual(
    [...root.querySelectorAll('.side nav a')].map((a) => a.textContent.trim()),
    ['Timelapse'],
  );
  assert.equal(sessionStorage.getItem('terminus-timelapse-only'), '1');

  location.hash = '#/reports';
  await settle(10);
  assert.equal(root.querySelector('.dash-h h1')?.textContent, 'Timelapse');
  assert.equal(calls.length, 3, 'no stats asked for');

  root.querySelector('.side-foot button')?.click();
  await settle();
  assert.equal(Boolean(root.querySelector('.side')), false, 'locked');
  assert.equal(sessionStorage.getItem('terminus-timelapse-only'), null);
});

test('the operator reaches the Timelapse when the stats fail: it needs none of them', async (t) => {
  const w = page({ url: 'https://terminus.run/admin/#/timelapse', html: '<div id="admin"></div>' });
  globalThis.Image = w.Image;
  globalThis.sessionStorage = memoryStorage({ 'terminus-operator-token': 'op' });
  globalThis.fetch = async (url) =>
    String(url) === '/api/timelapse/days' ? Response.json({ days: [], recording: null }) : Response.json({}, { status: 500 });
  await web('admin/admin.js?stats-down');
  const root = document.getElementById('admin');
  t.after(() => render(null, root));
  for (let i = 0; i < 100 && !/No days recorded yet/.test(root.textContent); i++) await settle();
  assert.match(root.textContent.slice(-200), /No days recorded yet/);
  location.hash = '#/reports';
  await settle(10);
  assert.match(root.textContent, /The stats answered 500\./);
});

test('a refused timelapse token leaves the address as it was', async (t) => {
  page({ url: 'https://terminus.run/admin/#/reports', html: '<div id="admin"></div>' });
  globalThis.sessionStorage = memoryStorage();
  globalThis.fetch = async () => Response.json({}, { status: 404 });
  await web('admin/admin.js?refused');
  const root = document.getElementById('admin');
  t.after(() => render(null, root));
  await settle();
  const box = root.querySelector('#timelapse-token');
  box.value = 'wrong';
  box.closest('form').dispatchEvent(new Event('submit', { cancelable: true }));
  await settle(10);
  assert.match(root.querySelector('.gate-msg')?.textContent ?? '', /timelapse token was not accepted/);
  assert.equal(location.hash, '#/reports');
});

test('the Overview warns of sign-in emails refused today, and says nothing when none were', () => {
  const d = derive({ now: '2026-10-23T22:00:00Z', accounts: { total: 0 } });
  const said = (signInMail) => attention({ signInMail, collect: {} }, d).filter(([, text]) => /sign-in email/.test(text));
  const row = (share, refused, lastRefused) => ({ share, sent: 3, refused, lastRefused, failed: 0, lastFailed: null });
  assert.deepEqual(said(undefined), []);
  assert.deepEqual(said([row('known', 0, null)]), []);
  const [[level, text, to]] = said([row('new', 30, '2026-10-23T21:00:00Z'), row('app', 4, '2026-10-23T21:40:00Z'), row('known', 0, null)]);
  assert.equal(level, 'warn');
  assert.match(text, /^At least 34 sign-in emails refused today, the last /);
  assert.equal(to, '#/accounts');
  const unsent = said([{ ...row('known', 0, null), failed: 2, lastFailed: '2026-10-23T21:40:00Z' }]);
  assert.equal(unsent.length, 1);
  assert.match(unsent[0][1], /^2 sign-in emails could not be sent today, the last /);
});

test('Accounts shows today’s sign-in emails by who asked, where the Overview’s warning leads', () => {
  page({ html: '<div id="root"></div>' });
  const root = document.getElementById('root');
  const cells = (signInMail) => {
    const s = { now: '2026-10-23T22:00:00Z', accounts: { total: 3 }, analytics: null, collect: {}, signInMail };
    render(null, root);
    render(html`<${Accounts} s=${s} d=${derive(s)} />`, root);
    const card = [...root.querySelectorAll('.card')].find((x) => x.textContent.includes('Sign-in emails today'));
    return [...card.querySelectorAll('tbody tr')].map((tr) => [...tr.querySelectorAll('td')].map((td) => td.textContent.trim()));
  };
  const row = (share, sent, refused = 0, lastRefused = null) => ({ share, sent, refused, lastRefused, failed: 0, lastFailed: null });
  const shown = cells([
    { ...row('app', 1), failed: 4, lastFailed: '2026-10-23T21:50:00Z' },
    row('app-known', 2),
    row('known', 3),
    row('new', 300, 34, '2026-10-23T21:40:00Z'),
  ]);
  assert.deepEqual(
    shown.map((r) => r.slice(0, 4)),
    [
      ['Website, new', '300', '34', '0'],
      ['Website, with an account', '3', '0', '0'],
      ['Apps, with an account', '2', '0', '0'],
      ['Apps, new', '1', '0', '4'],
    ],
  );
  assert.deepEqual(
    shown.map((r) => r[4] === '—'),
    [false, true, true, false],
  );
  for (const none of [[], undefined]) assert.deepEqual(cells(none), [['None asked for yet.']]);
});

test('a chart of whole counts labels its axis in whole numbers, whatever its highest bar', () => {
  page({ html: '<div id="root"></div>' });
  const root = document.getElementById('root');
  const axis = (top) => {
    render(null, root);
    render(
      html`<${Chart} rows=${[{ label: '23 Oct', short: '23', values: [top] }]} series=${[{ name: 'Sign-ups', color: '#000' }]} />`,
      root,
    );
    return [...root.querySelectorAll('g > text.tick')].map((x) => x.textContent);
  };
  assert.deepEqual(axis(8), ['0', '2', '4', '6', '8']);
  assert.deepEqual(axis(9), ['0', '5', '10']);
  assert.deepEqual(axis(10), ['0', '5', '10']);
  for (let top = 1; top <= 1_000; top++) {
    const ys = ticks(top);
    assert.ok(ys.every(Number.isInteger), `${top}: ${ys}`);
    assert.ok(ys[0] === 0 && ys.at(-1) >= top, `${top}: ${ys}`);
  }
  assert.deepEqual(ticks(10, 4, false), [0, 2.5, 5, 7.5, 10], 'a chart of seconds or shares may still step by 2.5');
});

test('sorting a table keeps the rows with no value last, upwards and downwards', async () => {
  page({ html: '<div id="root"></div>' });
  const root = document.getElementById('root');
  const cols = [
    { key: 'date', label: 'Day' },
    { key: 'feed', label: 'Feed', num: true, fmt: (v) => v ?? '—' },
    { key: 'unsent', label: 'Last one not sent' },
  ];
  const rows = [
    { date: '20 Oct', feed: 5, unsent: 'b' },
    { date: '21 Oct', feed: null, unsent: null },
    { date: '22 Oct', feed: 9, unsent: 'c' },
    { date: '23 Oct', feed: undefined, unsent: undefined },
    { date: '24 Oct', feed: 7, unsent: 'a' },
  ];
  render(html`<${Table} cols=${cols} rows=${rows} />`, root);
  const column = (i) => [...root.querySelectorAll('tbody tr')].map((tr) => tr.querySelectorAll('td')[i].textContent.trim());
  const click = async (label) => {
    [...root.querySelectorAll('th button')].find((b) => b.textContent.includes(label)).click();
    await settle();
    return root.querySelector('th[aria-sort]:not([aria-sort="none"])').getAttribute('aria-sort');
  };
  assert.equal(await click('Feed'), 'descending');
  assert.deepEqual(column(1), ['9', '7', '5', '—', '—']);
  assert.equal(await click('Feed'), 'ascending');
  assert.deepEqual(column(1), ['5', '7', '9', '—', '—']);
  assert.equal(await click('Last one not sent'), 'ascending');
  assert.deepEqual(column(2), ['a', 'b', 'c', '—', '—']);
  assert.equal(await click('Last one not sent'), 'descending');
  assert.deepEqual(column(2), ['c', 'b', 'a', '—', '—']);
  assert.deepEqual(column(0), ['22 Oct', '20 Oct', '24 Oct', '21 Oct', '23 Oct'], 'and in the order they came in');
});

test('the Timelapse: a day that fails to load after another was picked, or after Lock, says nothing', async (t) => {
  const w = page({ url: 'https://terminus.run/admin/#/timelapse', html: '<div id="root"></div>' });
  globalThis.Image = w.Image;
  const [NEWEST, OLDER] = ['2026-11-06', '2026-11-05'];
  const asked = [];
  globalThis.fetch = async (url) => {
    if (String(url) === '/api/timelapse/days')
      return Response.json({ days: [NEWEST, OLDER].map((date) => ({ date, closed: true, bytes: 1_000 })), recording: null });
    return new Promise((_, fail) => asked.push({ date: String(url).split('/').at(-1), fail: () => fail(new Error('offline')) }));
  };
  const { Timelapse, connect, forget } = await web('admin/timelapse/timelapse.js?stale');
  connect({ token: () => 'token', signedOut() {} });
  const root = document.getElementById('root');
  t.after(() => render(null, root));
  render(html`<${Timelapse} />`, root);
  const day = () => root.querySelector('select[aria-label="Day"]');
  for (let i = 0; i < 100 && !(day() && asked.length); i++) await settle();
  const pick = async (date) => {
    day().value = date;
    day().dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
  };
  const shown = () => ({
    loading: /Loading the day…/.test(root.textContent),
    said: root.querySelector('.timelapse > p.bad')?.textContent ?? null,
  });
  assert.deepEqual(shown(), { loading: true, said: null }, 'the newest day loads first');

  await pick(OLDER);
  assert.deepEqual(
    asked.map((a) => a.date),
    [NEWEST, OLDER],
    'the day picked is asked for while the first still loads',
  );
  asked[0].fail();
  await settle();
  assert.deepEqual(shown(), { loading: true, said: null }, 'the day picked is still loading');

  await pick(NEWEST);
  asked[1].fail();
  await settle();
  assert.deepEqual(shown(), { loading: true, said: null }, 'and so is the newest, picked again');

  await pick(OLDER);
  await pick(NEWEST);
  asked[2].fail();
  await settle();
  assert.deepEqual(shown(), { loading: true, said: null }, 'an earlier try at the same day is not this one');
  asked[4].fail();
  await settle();
  assert.deepEqual(shown(), { loading: false, said: `Couldn't load ${NEWEST}: Couldn't reach terminus.` });

  await pick(OLDER);
  assert.deepEqual(shown(), { loading: true, said: null });
  forget();
  asked[5].fail();
  await settle();
  assert.equal(root.querySelector('.timelapse > p.bad'), null, 'locked: nothing of the day is left');
});

test('the Collection switch, Dismiss and Delete each send one signed POST, and say when it was not sent or was refused', async (t) => {
  page({ url: 'https://terminus.run/admin/#/collection', html: '<div id="admin"></div>' });
  globalThis.sessionStorage = memoryStorage({ 'terminus-operator-token': 'op' });
  globalThis.confirm = () => true;
  const report = (id, note) => ({
    id,
    created: '2026-10-22T02:00:00Z',
    platform: 'web',
    reason: 'Wrong stop',
    note,
    answer: 'D2',
    kind: 'wrong',
  });
  const crash = { fingerprint: 'f1', platform: 'android', type: 'Boom', message: 'went', stack: '', n: 2, fatal: 0, versions: [] };
  const stats = {
    now: '2026-10-23T02:00:00Z',
    accounts: { total: 3 },
    collect: { active: false },
    feedback: { last7d: 3, latest: [report('r1', 'first'), report('r2', 'second'), report('r3', 'third')] },
    analytics: { daily: [], appErrors: [{ ...crash, last: '2026-10-22 02:00:00' }] },
  };
  const posts = [];
  let answer = null;
  globalThis.fetch = async (url, init) => {
    if (String(url) === '/api/admin/stats') return Response.json(stats);
    posts.push([String(url), init]);
    return answer();
  };
  const offline = () => Promise.reject(new TypeError('offline'));
  const status =
    (code, body = {}) =>
    () =>
      Response.json(body, { status: code });
  const sent = (path, body) => {
    assert.deepEqual(posts.splice(0), [
      [path, { method: 'POST', headers: { 'x-health-token': 'op', 'content-type': 'application/json' }, body: JSON.stringify(body) }],
    ]);
  };
  await web('admin/admin.js?actions');
  const root = document.getElementById('admin');
  t.after(() => render(null, root));
  for (let i = 0; i < 100 && !root.querySelector('.switches'); i++) await settle();
  const go = async (hash) => {
    location.hash = hash;
    await settle(10);
  };
  const press = async (button, how) => {
    answer = how;
    button().click();
    await settle(10);
  };
  const button = (text) => () => [...root.querySelectorAll('.page button')].find((b) => b.textContent.trim() === text);

  const active = () => root.querySelector('button[aria-label="Active accounts"]');
  const said = () => root.querySelector('.switches ~ p[role="status"]').textContent;
  await press(active, offline);
  sent('/api/admin/collect', { name: 'active', on: true });
  assert.equal(said(), "Couldn't reach terminus.");
  await press(active, status(503));
  sent('/api/admin/collect', { name: 'active', on: true });
  assert.equal(said(), 'The switch answered 503.');
  assert.equal(active().getAttribute('aria-checked'), 'false');
  await press(active, status(200, { active: true }));
  sent('/api/admin/collect', { name: 'active', on: true });
  assert.equal(active().getAttribute('aria-checked'), 'true');
  assert.equal(said(), 'The cron counts and scores once a day, after midnight.');
  await press(active, status(200, { active: false }));
  sent('/api/admin/collect', { name: 'active', on: false });
  assert.equal(active().getAttribute('aria-checked'), 'false');

  await go('#/crashes?open=f1');
  const refused = () => root.querySelector('.page p.bad[role="status"]')?.textContent;
  await press(button('Dismiss'), offline);
  sent('/api/admin/crashes/dismiss', { fingerprint: 'f1' });
  assert.equal(refused(), "Couldn't reach terminus.");
  await press(button('Dismiss'), status(500));
  sent('/api/admin/crashes/dismiss', { fingerprint: 'f1' });
  assert.equal(refused(), 'Dismissing answered 500.');
  await press(button('Dismiss'), status(200, { ok: true }));
  sent('/api/admin/crashes/dismiss', { fingerprint: 'f1' });
  assert.match(root.querySelector('.page').textContent, /No reports this week\./);

  await go('#/reports?open=r1');
  const notes = () => [...root.querySelectorAll('.page .items .note')].map((n) => n.textContent);
  const first = () => root.querySelector('.page .items .btn');
  await press(first, offline);
  sent('/api/admin/reports/delete', { id: 'r1' });
  assert.equal(refused(), "Couldn't reach terminus.");
  await press(first, status(500));
  sent('/api/admin/reports/delete', { id: 'r1' });
  assert.equal(refused(), 'Deleting answered 500.');
  assert.deepEqual(notes(), ['first', 'second', 'third']);
  await press(first, status(200, { ok: true }));
  sent('/api/admin/reports/delete', { id: 'r1' });
  assert.deepEqual(notes(), ['second', 'third']);

  const late = deferred();
  await press(first, () => late.promise);
  sent('/api/admin/reports/delete', { id: 'r2' });
  [...root.querySelectorAll('.side-foot button')].find((b) => b.textContent.trim() === 'Lock').click();
  await settle();
  late.answer(404);
  await settle(10);
  assert.equal(root.querySelector('.gate-msg').textContent, '', 'a refusal that arrives after Lock is not a second sign-out');
});

test('a Delete refused as signed out locks the dashboard and says so', async (t) => {
  page({ url: 'https://terminus.run/admin/#/reports?open=r1', html: '<div id="admin"></div>' });
  globalThis.sessionStorage = memoryStorage({ 'terminus-operator-token': 'op' });
  globalThis.confirm = () => true;
  const latest = [
    { id: 'r1', created: '2026-10-22T02:00:00Z', platform: 'web', reason: 'Wrong stop', note: 'first', answer: 'D2', kind: 'wrong' },
  ];
  globalThis.fetch = async (url) =>
    String(url) === '/api/admin/stats'
      ? Response.json({ now: '2026-10-23T02:00:00Z', accounts: { total: 3 }, feedback: { last7d: 1, latest } })
      : Response.json({}, { status: 404 });
  await web('admin/admin.js?delete-signed-out');
  const root = document.getElementById('admin');
  t.after(() => render(null, root));
  for (let i = 0; i < 100 && !root.querySelector('.page .items .btn'); i++) await settle();
  root.querySelector('.page .items .btn').click();
  await settle(10);
  assert.equal(root.querySelector('.gate-msg').textContent, 'Signed out. Sign in again.');
  assert.equal(sessionStorage.getItem('terminus-operator-token'), null);
});

test('the Active accounts tile draws only the days counted, never a fall to zero for today', () => {
  page({ html: '<div id="root"></div>' });
  const root = document.getElementById('root');
  const strokes = (active) => {
    const s = {
      now: '2026-10-23T22:00:00Z',
      accounts: { total: 3, active1d: 2, active7d: 3 },
      analytics: { daily: [], active },
      collect: {},
    };
    render(null, root);
    render(html`<${Overview} s=${s} d=${derive(s)} />`, root);
    const tile = [...root.querySelectorAll('.tile')].find((x) => x.querySelector('.k').textContent.startsWith('Active'));
    return [...tile.querySelectorAll('.spark .stroke')].map((x) => x.getAttribute('d'));
  };
  const on = (day, d1) => ({ scope: 'all', name: 'all', day, d1, d7: d1, d30: d1 });
  assert.deepEqual(strokes([on('2026-10-21', 5), on('2026-10-22', 5), on('2026-10-23', 5)]), ['M0.00,2.00L50.00,2.00L100.00,2.00']);
  assert.deepEqual(strokes([on('2026-10-23', 5)]), [], 'one day counted is no line');
  assert.deepEqual(
    strokes([on('2026-10-18', 5), on('2026-10-19', 5), on('2026-10-21', 5), on('2026-10-23', 0)]),
    ['M0.00,2.00L20.00,2.00M60.00,2.00h0M100.00,30.00h0'],
    'a day not counted is a gap, in its place',
  );
});

test('a series hidden in a legend does not hide the one shown after the view changes', async (t) => {
  page({ html: '<div id="root"></div>' });
  const root = document.getElementById('root');
  t.after(() => render(null, root));
  const hour = { hour: 8, n: 40, medianS: 20, within1: 0.6, late2: 0.2, early1: 0.1 };
  const eta = {
    overall: hour,
    days: [{ date: '2026-10-22', matched: 40, predictions: 50, n: 40 }],
    horizons: [],
    services: [],
    hours: [hour, { ...hour, hour: 9 }],
  };
  render(html`<${Arrivals} s=${{ eta, collect: { eta: true } }} />`, root);
  const button = (text) => [...root.querySelectorAll('button')].find((b) => b.textContent.trim() === text);
  const press = async (text) => {
    button(text).click();
    await settle();
  };
  const lines = () => root.querySelectorAll('.chart .lines .stroke').length;
  assert.equal(lines(), 3);
  await press('Within 1 min');
  assert.equal(lines(), 2);
  await press('Scored');
  assert.equal(root.querySelector('.chart').querySelectorAll('.bars .col').length, 2, 'the hours scored are drawn');
  await press('Shares');
  assert.equal(lines(), 2, 'and the choice made in the legend is kept');
  await press('Over 2 min late');
  await press('Over 1 min early');
  assert.equal(lines(), 1, 'the last one shown cannot be hidden');
  assert.equal(button('Over 1 min early').getAttribute('aria-pressed'), 'true');
});

test('the Arrival model says what its table, weights and measures are, and how days are answered', () => {
  page({ html: '<div id="root"></div>' });
  const root = document.getElementById('root');
  const text = (days) => {
    render(null, root);
    render(html`<${Model} s=${{ model: { on: true, historyDays: 28, days }, collect: { eta: true } }} />`, root);
    return root.textContent.replace(/\s+/g, ' ');
  };
  assert.match(text([]), /answers the recorded days of the last 28, oldest first, one every 15 minutes/);
  const stats = Object.fromEntries(
    ['feed', 'corrected', 'checked', 'history', 'gated', 'recent', 'blend'].map((k) => [k, { n: 9, mae: 60, p90: 120, bias: 5, miss: 0 }]),
  );
  const said = text([
    {
      date: '2026-10-22',
      predictions: 20,
      cases: 10,
      coverage: 0.9,
      built: { days: 3, pairs: 40 },
      weights: [0.5],
      overall: stats,
      horizons: [{ label: '0 to 2 min', stats }],
    },
  ]);
  assert.match(said, /A rough guide: it does not count buses that come earlier than said/);
  assert.match(said, /“Is it better than the feed\?” in docs\/internals\/eta-model\.md/);
  assert.doesNotMatch(said, /The test before it answers anyone: the blend/);
  assert.match(said, /0 is the corrected feed alone/);
  assert.match(said, /Lower is better, except Signed, where closer to zero is better/);
});

test('cancelling a new passkey says none was added and keeps the token form open; cancelling a sign-in says none was used', async (t) => {
  page({ url: 'https://terminus.run/admin/', html: '<div id="admin"></div>' });
  globalThis.sessionStorage = memoryStorage();
  const cancelled = async () => {
    throw new DOMException('cancelled', 'NotAllowedError');
  };
  globalThis.PublicKeyCredential = class {};
  t.after(() => delete globalThis.PublicKeyCredential);
  Object.defineProperty(navigator, 'credentials', { value: { get: cancelled, create: cancelled }, configurable: true });
  globalThis.fetch = async () => Response.json({ challenge: 'YWJj', rpId: 'terminus.run', algs: [-7], exclude: [] });
  await web('admin/admin.js?passkey');
  const root = document.getElementById('admin');
  t.after(() => render(null, root));
  await settle();
  const said = () => root.querySelector('.gate-msg').textContent;
  const box = () => root.querySelector('#token');

  root.querySelector('.unlock > button').click();
  await settle(10);
  assert.equal(said(), 'No passkey was used. If this device has none, add one below.');

  box().value = 'operator';
  box()
    .closest('form')
    .dispatchEvent(new Event('submit', { cancelable: true }));
  await settle(10);
  assert.equal(said(), 'No passkey was added. Enter the operator token to try again.');
  assert.equal(Boolean(box().closest('details').open), true);
});

test('a resting recorder is not said to be waiting for the first bus, which may have run hours ago', async (t) => {
  const w = page({ url: 'https://terminus.run/admin/#/timelapse', html: '<div id="root"></div>' });
  globalThis.Image = w.Image;
  globalThis.fetch = async () =>
    Response.json({ days: [], recording: { date: '2026-11-06', enabled: true, state: 'resting', samples: 1520 } });
  const { Timelapse, connect } = await web('admin/timelapse/timelapse.js?resting');
  connect({ token: () => 'token', signedOut() {} });
  const root = document.getElementById('root');
  t.after(() => render(null, root));
  render(html`<${Timelapse} />`, root);
  for (let i = 0; i < 100 && !root.querySelector('.rec'); i++) await settle();
  assert.equal(root.querySelector('.rec').textContent, 'Today: resting, no buses just now · 1,520 readings so far');
});

const NOW = '2026-10-23T22:00:00Z';

function drawn(View, stats, props = {}) {
  page({ html: '<div id="root"></div>' });
  const root = document.getElementById('root');
  const s = { now: NOW, accounts: { total: 3, active1d: 2, active7d: 3 }, analytics: { daily: [] }, collect: {}, ...stats };
  render(html`<${View} s=${s} d=${derive(s)} query=${{}} ...${props} />`, root);
  return {
    root,
    tiles: () =>
      Object.fromEntries(
        [...root.querySelectorAll('.tile')].map((x) => [
          x.querySelector('.k').textContent,
          [x.querySelector('.n').textContent, x.querySelector('.sub')?.textContent.trim()],
        ]),
      ),
    card: (title) => [...root.querySelectorAll('.card')].find((c) => c.querySelector('h2, h3')?.textContent === title),
  };
}

test('crash totals cover the errors past the 25 listed, and an older server’s stats still add up', () => {
  const crash = (fingerprint, n, fatal) => ({
    fingerprint,
    platform: 'android',
    type: 'E',
    message: '',
    stack: '',
    n,
    fatal,
    versions: [],
    last: NOW,
  });
  const appErrors = [crash('a', 9, 0), crash('b', 8, 1)];
  const appErrorsUnlisted = [
    { platform: 'android', errors: 3, n: 6, fatal: 2 },
    { platform: 'ios', errors: 1, n: 2, fatal: 2 },
  ];
  const analytics = { daily: [], appErrors, appErrorsUnlisted };
  const tiles = drawn(Crashes, { analytics }).tiles();
  assert.equal(tiles['Reports this week'][0], '25');
  assert.equal(tiles['Closed the app'][0], '5');
  assert.deepEqual(tiles['Different errors'], ['6', 'the 25 most reported are listed']);
  assert.equal(tiles.Android[0], '23');
  assert.equal(tiles.iPhone[0], '2');
  assert.deepEqual(drawn(Overview, { analytics }).tiles()['Crash reports this week'], ['25', '5 closed the app · 6 different errors']);
  const s = { now: NOW, analytics, collect: {} };
  assert.ok(attention(s, derive(s)).some(([, text]) => text === '5 crashes closed an app this week.'));

  const old = derive({ now: NOW, analytics: { daily: [], appErrors } });
  assert.deepEqual([old.crashErrors, old.crashReports, old.crashFatal], [2, 17, 1]);

  const allDismissed = drawn(Crashes, { analytics: { daily: [], appErrors: [], appErrorsUnlisted } });
  assert.match(allDismissed.root.textContent, /Refresh to list the rest\./);
  const top = (appErrorsUnlisted) => drawn(Overview, { analytics: { daily: [], appErrors: [], appErrorsUnlisted } }).root.textContent;
  assert.match(top(appErrorsUnlisted), /Top crashes this week.*Refresh to list the rest\./s);
  assert.match(top([]), /Top crashes this week.*No reports this week\./s);
});

test('each app with crashes this week has its chip, and an empty list says why', async () => {
  const crash = (i) => ({
    fingerprint: `f${i}`,
    platform: 'android',
    type: 'E',
    message: '',
    stack: '',
    n: 9,
    fatal: 0,
    versions: [],
    last: NOW,
  });
  const appErrorsUnlisted = [{ platform: 'ios', errors: 4, n: 5, fatal: 0 }];
  const analytics = { daily: [], appErrors: Array.from({ length: 25 }, (_, i) => crash(i)), appErrorsUnlisted, crashTextsFailed: true };
  const { root } = drawn(Crashes, { analytics });
  const chips = () => [...root.querySelectorAll('[aria-label="App"] button')];
  assert.deepEqual(
    chips().map((c) =>
      c.textContent
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/ ?(\d+)$/, ' $1'),
    ),
    ['All 29', 'Android 25', 'iPhone 4'],
  );
  assert.match(root.textContent, /The messages and stacks could not be read\./);
  chips()[2].click();
  await settle();
  assert.match(root.textContent, /None of the 25 most reported errors is on iPhone\./);
  const read = drawn(Crashes, { analytics: { ...analytics, crashTextsFailed: false } });
  assert.doesNotMatch(read.root.textContent, /could not be read/);
});

test('the Overview says the NUS feed was down, not that a cron step failed', () => {
  const errors = [
    { route: 'cron feed down', n: '12' },
    { route: 'cron token', n: '15' },
  ];
  const s = { now: NOW, analytics: { daily: [], errors }, collect: {} };
  const said = attention(s, derive(s)).filter(([, text]) => /cron/.test(text));
  assert.deepEqual(said, [
    ['warn', 'The NUS feed was down at 12 cron runs this week.', '#/feed'],
    ['warn', 'The cron’s token step failed 15 times this week.', '#/answers'],
  ]);
});

test('the dashboard’s labels say what their figures cover', () => {
  const latest = Array.from({ length: 25 }, (_, i) => ({
    id: `r${i}`,
    created: NOW,
    platform: 'web',
    note: 'n',
    kind: 'wrong',
    answer: 'D2',
  }));
  const overview = drawn(Overview, { feedback: { last7d: 40, latest } }).tiles();
  assert.deepEqual(overview['Reports this week'], ['40', 'latest 25 listed']);
  const reports = drawn(Reports, { feedback: { last7d: 40, latest } });
  assert.deepEqual(reports.tiles()['Listed here'], ['25', 'the latest 25']);
  assert.match(reports.card('Reports per day').textContent, /Of the ones listed here, from the oldest\./);
  assert.equal(overview['Active, last 24 h'][0], '2');
  assert.equal(drawn(Accounts, {}).tiles()['Active, last 24 h'][0], '2');
  const errors = drawn(Answers, { analytics: { daily: [], errors: [{ route: '/api/me/next', n: '3' }] } }).card(
    'Errors by route, this week',
  );
  assert.match(errors.textContent, /Of those listed/);
  assert.match(drawn(Feed, {}).card('Outages').textContent, /The latest five\. The status page lists up to 20\./);
  const settings = [{ day: '2026-10-23', setting: 'pinnedStops', value: 'yes', n: '1', of: '3' }];
  const pinned = drawn(Accounts, { analytics: { daily: [], settings } }).card('Settings').textContent;
  assert.match(pinned, /Pinned stops/);
  assert.doesNotMatch(pinned, /Stops pinned to Buses/);
});

test('a retry is a request inside a poll, not another poll, in the share answered from the cache', () => {
  const at = (outcome, n) => ({ day: '2026-10-23', outcome, n: String(n) });
  const timelapse = [at('upstream', 40), at('error', 10), at('retry', 50), at('hit', 50)];
  const tiles = drawn(Feed, { analytics: { daily: [], timelapse } }).tiles();
  assert.deepEqual(tiles['From the cache'], ['50', '50% of polls']);
  assert.equal(tiles['Requests to NUS, 14 days'][0], '100');
  assert.equal(tiles.Failed[1], '10.0% of requests');
});

test('a stop suggestion is called one, and an answer is still called an answer', () => {
  const report = (id, answer, context) => ({ id, created: NOW, platform: 'web', reason: null, note: id, kind: 'other', answer, context });
  const latest = [
    report('stop', 'LT21: use X', { venue: 'LT21', stop: 'X', stopName: 'X', now: [] }),
    report('wrong', 'D2 at UTown', { label: 'D2', stop: { name: 'UTown' } }),
  ];
  const { root } = drawn(Reports, { feedback: { last7d: 2, latest } });
  assert.deepEqual(
    [...root.querySelectorAll('.items .item-body')].map((x) => [
      x.querySelector('dt').textContent,
      x.querySelector('.pre-h .hint').textContent,
    ]),
    [
      ['Suggestion', 'The suggestion'],
      ['Answer', 'The answer they saw'],
    ],
  );
});

test('the old ways in: a kind past the 100 rows listed still shows, with its requests', () => {
  const legacy = [{ what: 'path', client: 'android/3.1', route: '/next', n: '90', last: '2026-10-23 02:00:00' }];
  const legacyUnlisted = [
    { what: 'path', n: 7, last: null },
    { what: 'address', n: 2, last: '2026-10-22 02:00:00' },
  ];
  const shown = (analytics) =>
    drawn(Devices, { analytics: { daily: [], ...analytics }, collect: { legacy: true } }).card('Still using the old ways in');
  const rows = (card) =>
    [...card.querySelectorAll('tbody tr')].map((tr) => [...tr.querySelectorAll('td')].slice(0, 4).map((x) => x.textContent.trim()));
  const cut = shown({ legacy, legacyUnlisted });
  assert.deepEqual(rows(cut), [
    ['The API’s paths from before 3.0', 'android/3.1', '/next', '90'],
    ['The API’s paths from before 3.0', 'Not listed', '—', '7'],
    ['The old address (terminus.rcn.sh)', 'Not listed', '—', '2'],
  ]);
  assert.match(cut.textContent, /Only the 100 rows with the most requests are listed/);
  const whole = shown({ legacy });
  assert.equal(rows(whole).length, 1);
  assert.doesNotMatch(whole.textContent, /Only the 100/);
});
