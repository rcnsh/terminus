import test from 'node:test';
import assert from 'node:assert/strict';
import { page, settle } from './_dom.mjs';
import { read, useLang, web } from './_web.mjs';

function wideRule(css, sel) {
  for (const block of css.split('@media (min-width: 800px) {').slice(1)) {
    const at = block.indexOf(`\n  ${sel} {`);
    if (at >= 0) return block.slice(block.indexOf('{', at) + 1, block.indexOf('}', at));
  }
  return null;
}

test('the bar along the bottom is a rail down the left edge from 800 wide, and the page starts after it', () => {
  const css = read('assets/tabbar.css');
  assert.match(wideRule(css, '.tabbar'), /flex-direction: column/);
  assert.match(wideRule(css, '.tabbar'), /width: var\(--rail-w\)/);
  assert.match(wideRule(css, 'body.app'), /padding-left: var\(--rail-w\)/);
  assert.match(wideRule(css, ':root'), /--tabbar-h: 0px/);
});

test("Now's sky, the horizon and Settings' bands reach the page's edges beside the rail, not the window's", () => {
  const css = read('app/app.css');
  const half = ':root { --half: calc((100vw - var(--rail-w, 0px)) / 2); }';
  assert.ok(css.includes(half));
  assert.deepEqual(css.replace(half, '').match(/\b(50|100)vw\b/g), null);
  assert.match(css, /\.map-tab \{[^}]*inset: 0 0 calc\(var\(--tabbar-h\) \+ env\(safe-area-inset-bottom\)\) var\(--rail-w\)/);
});

test("Now's Today column ends where the card's does, not at the page's padding", () => {
  assert.match(wideRule(read('app/app.css'), '.app-main.split > .now-side'), /grid-column: 2 \/ 3;/);
});

test('Settings keeps to the 560 column under 800, as Now and Stops do, and takes the window from 800', () => {
  const css = read('app/app.css');
  assert.match(css, /\n\.settings-tab \{ max-width: 560px; padding-bottom: 32px; \}/);
  assert.match(wideRule(css, '.settings-tab'), /max-width: none;/);
});

test('every part of the app switches to two panes at the same width', () => {
  const queries = (src) => [...src.matchAll(/min-width: (\d+)px/g)].map((m) => Number(m[1]));
  for (const file of ['app/app.js', 'app/buses.js']) assert.deepEqual([...new Set(queries(read(file)))], [800], file);
  assert.deepEqual([...new Set(queries(read('account/settings.js')))].sort(), [1100, 800]);
  const account = read('account/account.css');
  assert.match(account, /@media \(max-width: 799\.98px\) \{\n {2}\.settings\.page-open/);
  assert.match(account, /@media \(min-width: 800px\) \{\n {2}\.settings \{ display: grid;/);
});

test('dialogs are centred from 600 wide and at most 560 wide; the start page and setup stay in the 560 column', () => {
  const account = read('account/account.css');
  assert.match(account, /@media \(min-width: 600px\) \{\n {2}\.report-sheet \{ inset: 0; margin: auto;/);
  const max = Number(/\.report-sheet \{[^}]*max-width: (\d+)px/.exec(account)[1]);
  assert.ok(max <= 560, `report sheet ${max} wide`);
  assert.match(account, /\.welcome-step \{ max-width: 528px;/);
  assert.match(account, /\.onboard \{ max-width: 528px;/);
  assert.doesNotMatch(account, /\.welcome-step \{[^}]*grid-template-columns/);
  assert.match(read('pair/index.html'), /main \{ padding-top: 12px; max-width: 560px; \}/);
});

test('chosen is a rounded fill of the accent and nothing else, and only the trailing pane has a moon', () => {
  const css = read('app/app.css');
  const account = read('account/account.css');
  assert.match(read('assets/site.css'), /--chosen: color-mix\(in srgb, var\(--accent\) 12%, transparent\);/);
  const stops = /\n {2}\.bt-split :is\(\.bt-service, \.bt-result\)\[aria-current\][^{]*\{([^}]*)\}/.exec(css)[1];
  assert.match(stops, /border-radius: 12px; background: var\(--chosen\);/);
  assert.match(css, /\.bt-pager-page\.open \.stop-sign \.plate \{ border-color: transparent; background: var\(--chosen\); \}/);
  assert.match(account, /\.settings-row\[aria-current\] \{ background: var\(--chosen\); \}/);
  assert.doesNotMatch(css + account, /aria-current\][^{]*\{[^}]*(box-shadow|border-color|outline)/);
  assert.doesNotMatch(css + account, /aria-current\] \.chev/);
  assert.match(css, /\.bt-list \.celestial, \.settings-tab \.settings-side \.celestial \{ display: none; \}/);
});

test("Elsewhere sits at the trailing end of the chips' row, and the report's foot is placed beside, never moved", () => {
  const css = read('app/app.css');
  assert.match(css, /\.app-chips \.chip-search \{[^}]*margin: 4px 2px 4px auto;/);
  assert.match(wideRule(css, '.app-main.split .app-card > .card-foot'), /position: absolute;/);
  const app = read('app/app.js');
  assert.equal(app.match(/<\$\{CardFoot\} \/>/g).length, 1);
});

useLang('en');
page({ url: 'https://terminus.run/app/#buses/pinned', html: '<div id="root"></div>' });
globalThis.ResizeObserver ??= class {
  observe() {}
  disconnect() {}
};
globalThis.matchMedia = (q) => {
  const min = /min-width: (\d+)px/.exec(q);
  return { matches: Boolean(min) && Number(min[1]) <= 1280, addEventListener() {}, removeEventListener() {} };
};
const B = await web('app/buses.js');
const P = await web('account/profile.js');
const { html, render } = await web('assets/ui.js');

P.campus.set({
  stops: ['KTR', 'LT13', 'AS5'].map((code) => ({ code, name: code, longName: code, services: ['A1'] })),
  routes: { A1: { seq: ['KTR', 'LT13', 'AS5'], loop: true, color: '#d32f2f', name: 'Loop from KR Bus Ter' } },
});
P.profile.set({ pinnedStops: [] });
globalThis.fetch = () => new Promise(() => {});

const root = document.getElementById('root');
const detail = () => root.querySelector('.bt-detail');
const go = async (hash) => {
  location.hash = hash;
  dispatchEvent(new Event('hashchange'));
  await settle();
};

test('Stops in a wide window: the home beside the page opened from it, Back only for a page opened from a page', async (t) => {
  B.section.set('services');
  t.after(() => B.section.set('pinned'));
  B.route.set({ kind: 'home' });
  render(html`<${B.BusesTab} visible=${false} />`, root);
  await settle();
  assert.ok(root.querySelector('.bt-split .bt-list .bt-services'), 'the home on the left');
  assert.equal(detail().querySelector('.bt-choose').textContent, 'Choose a stop or a service.');

  root.querySelector('.bt-list .bt-service').click();
  await go(location.hash);
  assert.equal(location.hash, '#buses/line/A1');
  assert.equal(detail().querySelector('.bt-head').textContent, 'A1');
  assert.equal(detail().querySelector('.bt-back'), null);
  assert.equal(root.querySelector('.bt-list .bt-service').getAttribute('aria-current'), 'true');
  assert.ok(root.querySelector('.bt-list .bt-services'), 'the home still there');

  detail().querySelector('.bt-stop button').click();
  await go(location.hash);
  assert.equal(location.hash, '#buses/stop/KTR');
  assert.equal(detail().querySelector('.bt-back').getAttribute('aria-label'), 'Back to A1');
  assert.equal(root.querySelector('.bt-list .bt-service').getAttribute('aria-current'), null);

  root.querySelector('.bt-list .bt-service').click();
  await go(location.hash);
  assert.equal(location.hash, '#buses/line/A1');
  assert.equal(detail().querySelector('.bt-back'), null);
  render(null, root);
  await settle();
});

test('Stops search in a wide window: its results take the home pane, as rows with the code and services', async () => {
  B.route.set({ kind: 'home' });
  render(html`<${B.BusesTab} visible=${false} />`, root);
  await settle();
  B.findText.set('lt');
  await settle();
  assert.equal(root.querySelector('.bt-list .bt-no-pins, .bt-list .bt-pins'), null, 'the home gone');
  const hit = root.querySelector('.bt-list #bt-results .bt-result-stop');
  assert.equal(hit.querySelector('.bt-result-name').textContent, 'LT13');
  assert.equal(hit.querySelector('.bt-result-code').textContent, 'LT13');
  assert.deepEqual(
    [...hit.querySelectorAll('.svc-tag')].map((x) => x.textContent.trim()),
    ['A1'],
  );
  hit.click();
  await go(location.hash);
  assert.equal(location.hash, '#buses/stop/LT13');
  assert.equal(root.querySelector('.bt-list #bt-results .bt-result-stop').getAttribute('aria-current'), 'true');
  B.findText.set('');
  await settle();
  assert.equal(root.querySelector('#bt-results'), null);
  render(null, root);
  await settle();
});

test('beside the home, the open pinned stop is asked for by its page alone once its card has times', async () => {
  P.profile.set({ pinnedStops: ['KTR', 'LT13'] });
  B.chosen.set('KTR');
  B.route.set({ kind: 'stop', code: 'KTR' });
  render(html`<${B.BusesTab} visible=${false} />`, root);
  await settle();
  B.signs.set(new Map());
  assert.deepEqual(B.signsToAsk(), ['KTR', 'LT13'], 'no times yet: asked once');
  B.signs.set(new Map([['KTR', { s: { stop: { code: 'KTR', name: 'KTR' }, board: [] }, at: Date.now(), got: Date.now() }]]));
  assert.deepEqual(B.signsToAsk(), ['LT13']);
  render(null, root);
  await settle();
  P.profile.set({ pinnedStops: [] });
});

test('the open pinned card shows the times its page has', async () => {
  const now = Date.now();
  const card = {
    stop: { code: 'KTR', name: 'KTR', longName: 'KTR' },
    walkS: null,
    available: true,
    board: [
      {
        svc: 'A1',
        dest: 'to LT13',
        destPlace: 'LT13',
        etaS: 900,
        quality: 'scheduled',
        later: [
          { etaS: 1500, quality: 'scheduled' },
          { etaS: 2100, quality: 'scheduled' },
        ],
      },
    ],
  };
  P.profile.set({ pinnedStops: ['KTR', 'LT13'] });
  B.chosen.set('KTR');
  B.route.set({ kind: 'stop', code: 'KTR' });
  B.signs.set(new Map([['KTR', { s: card, at: now - 1000, got: now - 1000 }]]));
  B.boards.set(
    new Map([
      [
        'KTR',
        {
          stop: { code: 'KTR', name: 'KTR' },
          board: [
            {
              svc: 'A1',
              towards: ['LT13'],
              etaS: 120,
              eta: '2 min',
              quality: 'live',
              later: [{ etaS: 720, quality: 'live', eta: '12 min' }],
            },
          ],
          available: true,
          at: now,
          got: now,
        },
      ],
    ]),
  );
  render(html`<${B.BusesTab} visible=${false} />`, root);
  await settle();
  const row = root.querySelector('.bt-list .bt-pager-page.open .nearby-row');
  const times = [...row.querySelectorAll('.nb-time')].map((x) => x.textContent.replace(/\s+/g, ''));
  assert.deepEqual(times, ['2min', '12', '~35']);
  assert.match(row.textContent, /LT13/);
  render(null, root);
  await settle();
  B.boards.set(new Map());
  B.signs.set(new Map());
  P.profile.set({ pinnedStops: [] });
});

test("wide Settings keeps the phone's grouped cards and chevrons, and Now's foot lines up with Today", () => {
  const account = read('account/account.css');
  assert.equal(wideRule(account, '.set-group'), null);
  assert.equal(wideRule(account, '.set-item .chev'), null);
  assert.match(wideRule(account, '.set-item .row-text'), /display: grid;/);
  assert.match(account, /\n\.set-item:is\(\[data-page="feedback"\], \[data-page="account"\]\) \.row-sum \{ display: none; \}/);
  assert.match(wideRule(read('app/app.css'), '.app-main.split .app-card > .card-foot'), /left: calc\(50% \+ 24px\);/);
});

test('the message with Undo covers neither the end of the page, the preview bar nor its open card', () => {
  const css = read('account/account.css');
  const calcOf = (rule) => css.slice(css.indexOf(`  ${rule} {`)).match(/calc\((.*)\);/)[1];
  const [undo, safe] = ['.toast.has-action.show)', ' + env(safe-area-inset-bottom)'];
  assert.match(css, /\nbody:has\(\.toast\.has-action\.show\) > \.foot \{ padding-bottom: calc\(var\(--toast-h\) \+ 28px\); \}/);
  assert.equal(calcOf('body:has(.peek) .toast.has-action'), `var(--peek-h) + 24px${safe}`);
  assert.equal(calcOf(`body:has(.peek):has(${undo} > .foot`), `var(--toast-h) + var(--peek-h) + 34px${safe}`);
  assert.equal(calcOf(`body:has(${undo} .peek-card`), 'var(--toast-h) + 16px');
});

test('a settings value that does not fit beside its name goes under it, and only a list of favourites is cut', () => {
  const account = read('account/account.css');
  const rule = (sel) => account.split('\n').find((l) => l.startsWith(`${sel} {`));
  assert.match(rule('.set-item .row-text'), /display: flex; flex-wrap: wrap;/);
  for (const sel of ['.row-sum', '.row-title', '.residence-pick', '.ob-class', '.ob-chip'])
    assert.doesNotMatch(rule(sel), /nowrap|ellipsis|overflow: hidden|line-clamp/, sel);
  assert.match(rule('.set-item[data-page="favourites"] .row-sum'), /-webkit-line-clamp: 2;/);
  assert.match(rule('.ob-what'), /flex-wrap: wrap;/);
});

test('the open card counts its own guesses on to the board, and never fills in with an old live time', () => {
  const card = {
    stop: { code: 'KTR' },
    board: [
      {
        svc: 'A1',
        etaS: 180,
        quality: 'live',
        later: [
          { etaS: 600, quality: 'live' },
          { etaS: 2700, quality: 'scheduled' },
          { etaS: 3300, quality: 'scheduled' },
        ],
      },
      { svc: 'D2', etaS: 240, eta: '4 min', quality: 'live', later: [{ etaS: 1500, quality: 'scheduled' }] },
    ],
  };
  const board = { board: [{ svc: 'A1', etaS: 720, eta: '12 min', quality: 'live', later: [] }], available: true, got: 180_000 };
  const [a1, d2] = B.withBoard(card, 0, board).board;
  assert.equal(a1.etaS, 720);
  assert.deepEqual(
    a1.later.map((x) => [x.etaS, x.quality, x.eta]),
    [
      [2520, 'scheduled', null],
      [3120, 'scheduled', null],
    ],
  );
  assert.deepEqual([d2.etaS, d2.quality, d2.eta], [60, 'stale', null]);
  assert.deepEqual(
    d2.later.map((x) => x.etaS),
    [1320],
  );
  const soon = B.withBoard(card, 0, {
    ...board,
    board: [{ svc: 'A1', etaS: 120, quality: 'live', later: [{ etaS: 2600, quality: 'live' }] }],
  });
  assert.deepEqual(
    soon.board[0].later.map((x) => x.etaS),
    [2600, 3120],
  );
});

test("the open card counts the board's buses off its own, so a bus running ahead of its guess isn't shown twice", () => {
  const card = {
    stop: { code: 'KTR' },
    board: [
      {
        svc: 'D1',
        etaS: 100,
        quality: 'live',
        later: [
          { etaS: 700, quality: 'live' },
          { etaS: 1300, quality: 'scheduled' },
        ],
      },
    ],
  };
  const board = {
    board: [{ svc: 'D1', etaS: 600, quality: 'live', later: [{ etaS: 1150, quality: 'live' }] }],
    available: true,
    got: 100_000,
  };
  const [d1] = B.withBoard(card, 0, board).board;
  assert.equal(d1.etaS, 600);
  assert.deepEqual(
    d1.later.map((x) => [x.etaS, x.quality]),
    [[1150, 'live']],
  );
});

test("a board row with no next bus (ended) takes none of the card's off, so all its guesses stay", () => {
  const card = {
    stop: { code: 'KTR' },
    board: [
      {
        svc: 'D2',
        etaS: 120,
        quality: 'scheduled',
        later: [
          { etaS: 600, quality: 'scheduled' },
          { etaS: 1200, quality: 'scheduled' },
        ],
      },
    ],
  };
  const board = {
    board: [{ svc: 'D2', etaS: null, quality: 'ended', running: false, stopped: 'ended', later: [] }],
    available: true,
    got: 60_000,
  };
  const [d2] = B.withBoard(card, 0, board).board;
  assert.equal(d2.etaS, null);
  assert.deepEqual(
    d2.later.map((x) => [x.etaS, x.quality]),
    [
      [60, 'scheduled'],
      [540, 'scheduled'],
      [1140, 'scheduled'],
    ],
  );
});

test("the open card matches the board's buses by way first, so a way the board lacks doesn't take another's bus", () => {
  const card = {
    stop: { code: 'KTR' },
    board: [
      { svc: 'D1', towards: ['B'], etaS: 200, quality: 'live', later: [{ etaS: 1000, quality: 'scheduled' }] },
      { svc: 'D1', towards: ['A'], etaS: 100, quality: 'live', later: [{ etaS: 700, quality: 'scheduled' }] },
    ],
  };
  const board = { board: [{ svc: 'D1', towards: ['A'], etaS: 30, quality: 'live', later: [] }], available: true, got: 60_000 };
  assert.deepEqual(
    B.withBoard(card, 0, board).board.map((r) => [r.towards[0], r.etaS, r.quality, r.later.map((x) => x.etaS)]),
    [
      ['B', 140, 'stale', [940]],
      ['A', 30, 'live', [640]],
    ],
  );
});

test('the open card counts whole seconds since its answer, as the apps do: a board under a second later leaves a missing service live', () => {
  const card = {
    stop: { code: 'KTR' },
    board: [
      { svc: 'D1', etaS: 100, quality: 'live', later: [] },
      { svc: 'D2', etaS: 200, quality: 'live', later: [] },
    ],
  };
  const board = { board: [{ svc: 'D1', etaS: 99, quality: 'live', later: [] }], available: true, got: 500 };
  const d2 = B.withBoard(card, 0, board).board[1];
  assert.deepEqual([d2.etaS, d2.quality], [200, 'live']);
});

test('a board stamped a moment before the card (the clock estimate moved) counts toward zero, as the apps do', () => {
  const card = {
    stop: { code: 'KTR' },
    board: [
      { svc: 'D1', etaS: 100, quality: 'live', later: [{ etaS: 700, quality: 'scheduled' }] },
      { svc: 'D2', etaS: 200, quality: 'live', later: [{ etaS: 800, quality: 'scheduled' }] },
    ],
  };
  const early = (ms) => ({ board: [{ svc: 'D1', etaS: 99, quality: 'live', later: [] }], available: true, got: 10_000 - ms });
  const half = B.withBoard(card, 10_000, early(500)).board;
  assert.deepEqual([half[1].etaS, half[1].quality, half[1].later.map((x) => x.etaS)], [200, 'live', [800]]);
  const more = B.withBoard(card, 10_000, early(3200)).board;
  assert.deepEqual(
    more[0].later.map((x) => x.etaS),
    [703],
  );
  assert.deepEqual([more[1].etaS, more[1].quality], [200, 'live']);
});

test('a pinned stop closing beside the home keeps the live times its page had, with nothing fetched', async () => {
  const now = Date.now();
  const card = {
    stop: { code: 'KTR', name: 'KTR' },
    walkS: null,
    available: true,
    board: [{ svc: 'A1', dest: 'to LT13', etaS: 900, quality: 'scheduled' }],
  };
  P.profile.set({ pinnedStops: ['KTR', 'LT13'] });
  B.chosen.set('KTR');
  B.route.set({ kind: 'stop', code: 'KTR' });
  B.signs.set(new Map([['KTR', { s: card, at: now - 5000, got: now - 5000 }]]));
  B.boards.set(
    new Map([
      [
        'KTR',
        {
          stop: { code: 'KTR', name: 'KTR' },
          board: [{ svc: 'A1', towards: ['LT13'], etaS: 120, eta: '2 min', quality: 'live' }],
          available: true,
          at: now,
          got: now,
        },
      ],
    ]),
  );
  render(html`<${B.BusesTab} visible=${false} />`, root);
  await settle();
  await go('#buses/pinned');
  const kept = B.signs.get().get('KTR');
  assert.equal(kept.at, now, 'as fresh as the page, so not asked for again yet');
  assert.deepEqual([kept.s.board[0].etaS, kept.s.board[0].quality, kept.s.board[0].dest], [120, 'live', 'to LT13']);
  const first = root.querySelector('.bt-pager-page[aria-label="KTR"] .nearby-row .nb-time');
  assert.equal(first.textContent.replace(/\s+/g, ''), '2min');
  render(null, root);
  await settle();
  B.boards.set(new Map());
  B.signs.set(new Map());
  P.profile.set({ pinnedStops: [] });
});

test('beside the home, a pinned stop opened from elsewhere is the card the list shows, and marked', async () => {
  P.profile.set({ pinnedStops: ['KTR', 'LT13', 'AS5'] });
  B.chosen.set('KTR');
  B.route.set({ kind: 'stop', code: 'AS5' });
  render(html`<${B.BusesTab} visible=${false} />`, root);
  await settle();
  assert.equal(root.querySelector('.bt-pins input:checked').nextElementSibling.textContent, 'AS5');
  const open = root.querySelector('.bt-pager-page.open');
  assert.equal(open.getAttribute('aria-label'), 'AS5');
  assert.equal(open.getAttribute('aria-current'), 'true');
  render(null, root);
  await settle();
  P.profile.set({ pinnedStops: [] });
});

test('beside an open pinned stop, another pin can be chosen, and the open one stays open', async () => {
  P.profile.set({ pinnedStops: ['KTR', 'LT13', 'AS5'] });
  B.chosen.set('KTR');
  B.route.set({ kind: 'stop', code: 'KTR' });
  render(html`<${B.BusesTab} visible=${false} />`, root);
  await settle();
  const checked = () => root.querySelector('.bt-pins input:checked').nextElementSibling.textContent;
  assert.equal(checked(), 'KTR');
  root.querySelectorAll('.bt-pins input')[2].dispatchEvent(new Event('change', { bubbles: true }));
  await settle();
  assert.equal(B.chosen.get(), 'AS5');
  assert.equal(checked(), 'AS5');
  assert.equal(root.querySelector('.bt-pager-page.open').getAttribute('aria-label'), 'KTR');
  B.route.set({ kind: 'stop', code: 'LT13' });
  await settle();
  assert.equal(checked(), 'LT13', 'opening a pinned stop still shows it');
  render(null, root);
  await settle();
  B.route.set({ kind: 'home' });
  P.profile.set({ pinnedStops: [] });
});

test("the open card's public bus takes the page's times too, and one it does not have never joins", () => {
  const card = {
    stop: { code: 'KTR' },
    board: [
      { svc: 'A1', etaS: 200, quality: 'live', later: [] },
      { svc: '95', paid: true, etaS: 100, quality: 'live', later: [] },
    ],
  };
  const board = {
    board: [
      { svc: 'A1', etaS: 60, quality: 'live', later: [] },
      { svc: '95', paid: true, etaS: 420, quality: 'live', later: [] },
      { svc: '151', paid: true, etaS: 30, quality: 'live', later: [] },
    ],
    available: true,
    got: 200_000,
  };
  assert.deepEqual(
    B.withBoard(card, 0, board).board.map((r) => [r.svc, r.etaS, r.quality, r.paid]),
    [
      ['A1', 60, 'live', undefined],
      ['95', 420, 'live', true],
    ],
  );
  assert.equal(board.board.length, 3);
});

test("Stops' sky runs edge to edge at every width, the report has Cancel from 600, and the rail comes before the wordmark", () => {
  const css = read('app/app.css');
  assert.match(css, /\n\.bt-sky \{ margin: 0 calc\(50% - var\(--half\)\); padding: 0 calc\(var\(--half\) - 50%\);/);
  assert.match(
    css,
    /\.bt-split \.bt-pager-page\.open \.stop-sign, \.bt-split \.bt-pager-page\.open \.stop-sign \.plate \{ border-color: transparent; background: var\(--chosen\); \}/,
  );
  const account = read('account/account.css');
  assert.match(
    account,
    /\.report-cancel \{ display: none; \}\n@media \(min-width: 600px\) \{[^@]*\.report-cancel \{ display: inline-flex;/,
  );
  const page = read('app/index.html');
  assert.ok(page.indexOf('<div id="rail"></div>') < page.indexOf('<header class="wrap nav">'));
});

test('nothing in Settings or setup is kept to a line but what is typed, a time, a walk and the favourites', () => {
  const account = read('account/account.css').split('\n');
  const kept = account
    .filter((l) => /white-space: nowrap|text-overflow: ellipsis|line-clamp/.test(l))
    .map((l) => l.slice(0, l.indexOf(' {')));
  assert.deepEqual(kept, [
    '.set-item[data-page="favourites"] .row-sum',
    '.journey .line .time',
    '.journey .line .bus-line small',
    '.link-field input',
    '.stop-sign .plate-name',
    '.ob-walk',
  ]);
  const at = (sel) => account.findIndex((l) => l.startsWith(`${sel} {`));
  assert.match(account[at('.ob-signs .plate-name')], /white-space: normal; overflow-wrap: anywhere;/);
  assert.ok(at('.ob-signs .plate-name') > at('.stop-sign .plate-name'), "setup's sign has the last word");
  assert.match(account[at('.ob-tile strong')], /overflow-wrap: anywhere;/);
  assert.match(account[at('.days .segmented.full')], /flex-wrap: wrap;/);
  assert.match(account[at('.days .segmented.full span')], /padding: 9px 2px; word-break: keep-all;/);
  assert.ok(at('.days .segmented.full span') > at('.trips .segmented.full span'), 'a day has its own padding');
});

test("a class Settings styles by its bare name is not one the app's own screens use for something else", () => {
  const SHARED =
    'btn bus-row day-done done-label done-panel journey night-sky page-head report-open report-sheet search search-list segmented settings settings-page settings-side settings-title stop-sign toast upcoming walk-go widget';
  const selectors = (css) =>
    [...css.matchAll(/([^{};]+)\{/g)].flatMap(([, list]) =>
      list.trim().startsWith('@') ? [] : list.split(/,(?![^(]*\))/).map((s) => s.trim()),
    );
  const account = read('account/account.css');
  const bare = new Set(selectors(account).map((s) => s.match(/^\.([\w-]+)(?![\w.[-])/)?.[1]));
  const app = selectors(read('app/app.css')).flatMap((s) => [...s.matchAll(/\.([a-z][\w-]*)/gi)].map(([, name]) => name));
  assert.ok(app.includes('pick'), "the next bus's time on a stop's sign");
  assert.deepEqual([...new Set(app)].filter((name) => bare.has(name)).sort(), SHARED.split(' '));
  assert.match(account, /\n\.segmented\.full span \{ text-align: center; padding: 8px 10px; \}/, 'the switches on Buses use it too');
});
