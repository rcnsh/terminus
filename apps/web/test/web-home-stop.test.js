import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { drawn, fakePlace, visit } from './_app.mjs';
import { settle } from './_dom.mjs';
import SETUP from '../../../fixtures/setup/profile.json' with { type: 'json' };

const read = (name) => JSON.parse(fs.readFileSync(new URL(`../../../fixtures/${name}`, import.meta.url), 'utf8'));
const CAMPUS = read('setup/campus-en.json');
const FIXTURE = read('home-stops.json');

let visitAssets;
let visitProfile;
let visitSetup;
let visitPages;

async function open(home = null, campus = CAMPUS) {
  const { load } = visit('https://terminus.run/account/', '<main id="root"></main>');
  const puts = [];
  const asked = [];
  globalThis.fetch = (path, init = {}) => {
    asked.push(`${init.method ?? 'GET'} ${path}`);
    return new Promise(() => init.method === 'PUT' && puts.push(JSON.parse(init.body)));
  };
  visitAssets = () => load('assets/ui.js');
  visitProfile = () => load('account/profile.js');
  visitPages = () => load('account/settings-pages.js');
  visitSetup = () => load('account/onboarding.js');
  const P = await load('account/profile.js');
  const H = await load('account/settings-pages.js');
  const { html, render } = await load('assets/ui.js');
  P.campus.set(campus);
  P.startProfile({ ...SETUP, home }, '"1"');
  const { Trips } = await load('account/settings-pages.js');
  render(html`<${Trips} />`, document.getElementById('root'));
  await drawn();
  const $ = (s) => document.querySelector(s);
  const press = async (key, init = {}) => {
    const isLeft = $('.home-stops input').dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
    await drawn();
    return isLeft;
  };
  return {
    H,
    $,
    puts,
    asked,
    press,
    openSearch: async () => {
      $('#home-1').click();
      await drawn();
    },
    type: async (text) => {
      $('.home-stops input').value = text;
      $('.home-stops input').dispatchEvent(new Event('input', { bubbles: true }));
      await drawn();
    },
    click: async (el) => {
      el.click();
      await settle(20);
      await drawn();
    },
    rows: () => [...document.querySelectorAll('.home-stops [role="option"]')],
    button: (text) => [...document.querySelectorAll('button')].find((el) => el.textContent === text),
  };
}

test('fixtures/home-stops.json: each stop’s names, and what each search finds', async () => {
  const { H } = await open();
  const groups = H.homeStops(CAMPUS);
  const names = Object.fromEntries(groups.flat().map((r) => [r.code, r.short ? [r.name, r.short] : [r.name]]));
  assert.deepEqual(names, FIXTURE.names);
  for (const { q, expect, why } of FIXTURE.queries)
    assert.deepEqual(
      H.findHomeStops(groups, q).map((g) => g.map((r) => r.code)),
      expect,
      `"${q}": ${why}`,
    );
});

test('every stop is found by its own names and code, first, and stands with the stop across its road', async () => {
  const { H } = await open();
  const groups = H.homeStops(CAMPUS);
  assert.deepEqual(
    groups
      .flat()
      .map((r) => r.code)
      .sort(),
    CAMPUS.stops.map((s) => s.code).sort(),
  );
  for (const s of CAMPUS.stops) {
    for (const q of [s.name, s.longName, s.code, FIXTURE.names[s.code][0], s.name.toUpperCase(), ` ${s.longName.replaceAll(' ', '  ')} `]) {
      const [group] = H.findHomeStops(groups, q);
      assert.equal(group[0].code, s.code, q);
      assert.deepEqual(
        group.slice(1).map((r) => r.code),
        s.opposite ? [s.opposite] : [],
        q,
      );
    }
    const isFar = s.name.startsWith('Opp ');
    assert.equal(FIXTURE.names[s.code][0].startsWith('Opposite '), isFar, s.code);
  }
});

test('the search lists every stop, finds one by name and saves only its code', async () => {
  const s = await open({ stops: ['UTOWN'], residence: null });
  const before = s.asked.length;
  await s.openSearch();
  assert.equal(s.rows().length, CAMPUS.stops.length);
  assert.deepEqual(
    s
      .rows()
      .filter((el) => el.getAttribute('aria-selected') === 'true')
      .map((el) => el.querySelector('strong').textContent),
    ['University Town'],
  );
  await s.type('opp kr');
  assert.deepEqual(
    s.rows().map((el) => [...el.children].map((x) => x.textContent)),
    [
      ['Opposite Kent Ridge MRT', 'Opp KR MRT'],
      ['Kent Ridge MRT', 'KR MRT'],
    ],
  );
  assert.equal(s.asked.length, before, 'typing asks the server nothing');
  await s.click(s.rows()[0]);
  assert.deepEqual(
    s.puts.map((x) => x.home),
    [{ stops: ['KR-MRT-OPP'], residence: null }],
  );
  assert.equal(s.$('.home-stops'), null);
  assert.equal(s.$('#home-1').getAttribute('aria-label'), 'Your stop, Opposite Kent Ridge MRT, Opp KR MRT');
});

test('arrow keys and Enter choose a stop, Escape clears the search, and closing saves nothing', async () => {
  const s = await open({ stops: ['UTOWN'], residence: null });
  await s.openSearch();
  await s.press('Enter');
  assert.ok(s.$('.home-stops'), 'nothing is chosen until a row is');
  await s.type('kent ridge');
  await s.press('Escape');
  assert.equal(s.rows().length, CAMPUS.stops.length);
  await s.type('zzz');
  assert.equal(s.$('.home-stops-none').textContent, 'No stop by that name');
  await s.press('Enter');
  await s.click(s.$('.home-stops-x'));
  assert.deepEqual([s.puts.length, s.$('.home-stops'), s.$('#home-1').dataset.stop], [0, null, 'UTOWN']);
  await s.openSearch();
  await s.type('kent ridge');
  await s.press('ArrowDown');
  const input = s.$('.home-stops input');
  assert.equal(
    document.getElementById(input.getAttribute('aria-activedescendant')).querySelector('strong').textContent,
    'Opposite Kent Ridge MRT',
  );
  await s.press('Enter');
  assert.deepEqual(
    s.puts.map((x) => x.home.stops),
    [['KR-MRT-OPP']],
  );
});

for (const [name, init] of Object.entries({ isComposing: { isComposing: true }, 'keyCode 229': { keyCode: 229 } }))
  test(`keys that belong to a Chinese keyboard choose, move and clear nothing: ${name}`, async () => {
    const s = await open({ stops: ['UTOWN'], residence: null });
    await s.openSearch();
    await s.type('kent ridge');
    const active = () => s.$('.home-stops input').getAttribute('aria-activedescendant');
    const before = active();
    for (const key of ['ArrowDown', 'ArrowUp', 'Enter', 'Escape'])
      assert.equal(await s.press(key, init), true, `${key} is left to the keyboard`);
    assert.deepEqual([active(), s.$('.home-stops input').value, s.puts.length], [before, 'kent ridge', 0]);
    await s.press('Enter');
    assert.equal(s.puts.length, 1);
  });

test('the keyboard stays closed on a touch screen until the search is tapped', async (t) => {
  const s = await open();
  const has = globalThis.matchMedia;
  t.after(() => (globalThis.matchMedia = has));
  for (const [isTouch, focused] of [
    [true, 'DIALOG'],
    [false, 'INPUT'],
  ]) {
    globalThis.matchMedia = (query) => ({ ...has(query), matches: query === '(pointer: coarse)' && isTouch });
    await s.openSearch();
    assert.equal(document.activeElement.tagName, focused);
    await s.click(s.$('.home-stops-x'));
  }
});

const fix = (code, accuracy) => {
  const { lat, lon } = CAMPUS.stops.find((x) => x.code === code);
  return { coords: { latitude: lat, longitude: lon, accuracy }, timestamp: Date.now() };
};

test('a location too rough to tell stops apart saves no home and offers the search', async () => {
  for (const [accuracy, saved] of [
    [2000, []],
    [201, []],
    [200, [['UTOWN']]],
  ]) {
    const s = await open({ stops: ['PGP'], residence: null });
    const place = fakePlace();
    place.install();
    await s.click(s.button('Pick the stop nearest me'));
    await place.arrives(fix('UTOWN', accuracy));
    await drawn();
    assert.deepEqual(
      s.puts.map((x) => x.home.stops),
      saved,
      `${accuracy} m`,
    );
    if (saved.length) continue;
    assert.match(document.body.textContent, /too rough to tell which stop is nearest/);
    await s.click(s.button('Search for your stop'));
    assert.ok(s.$('.home-stops'));
  }
});

test('the keyboard goes to the home stop once one is chosen, however the search was opened', async () => {
  const s = await open({ stops: ['PGP'], residence: null });
  const place = fakePlace();
  place.install();
  await s.click(s.button('Pick the stop nearest me'));
  await place.arrives(fix('UTOWN', 2000));
  await drawn();
  s.button('Search for your stop').focus();
  await s.click(s.button('Search for your stop'));
  await s.type('opp kr');
  await s.click(s.rows()[0]);
  assert.equal(s.button('Search for your stop'), undefined);
  assert.equal(document.activeElement.id, 'home-1');
  document.activeElement.blur();
  await s.openSearch();
  await s.type('utown');
  await s.press('ArrowDown');
  await s.press('Enter');
  assert.equal(document.activeElement.id, 'home-1');
});

test('the keyboard goes to the residence when the stop chosen belongs to one', async () => {
  const s = await open();
  await s.openSearch();
  await s.type('pgp');
  await s.click(s.rows()[0]);
  assert.equal(document.activeElement.id, 'home-1');
  const P = await visitProfile();
  P.profile.set({ ...P.profile.get(), home: { stops: ['PGP'], residence: 'PGP' } });
  await drawn();
  assert.equal(s.$('#home-1'), null);
  assert.equal(document.activeElement.id, 'residence');
});

const BAR = 15;
const LETTER = 10;

function wrapped(text, room, letter) {
  const lines = [''];
  for (const [word] of text.matchAll(/[\u4e00-\u9fff][，。]?|[^\s\u4e00-\u9fff]+|\s+/g)) {
    if ((lines.at(-1) + word.trim()).length * letter > room && lines.at(-1)) lines.push('');
    lines[lines.length - 1] += lines.at(-1) ? word : word.trim();
  }
  return lines.map((x) => x.trim());
}

async function tiles(t, { width, rulerLies = false, names = ['Residences'], lines = 1 }) {
  const { H } = await open();
  const { html, render, useState } = await visitAssets();
  const proto = HTMLElement.prototype;
  const size = { width, passes: 0, letter: LETTER };
  const isOne = () => document.querySelector('.ob-choices').classList.contains('one');
  const insideBar = () => size.width - (isOne() ? 0 : BAR);
  const isTried = (el) => el?.style?.overflowWrap === 'normal';
  const linesIn = (row) => (size.passes > 200 ? [''] : wrapped(row.textContent, parseFloat(row.style.width), size.letter));
  const fakes = {
    clientWidth: {
      get() {
        if (this.classList.contains('ob-tiles')) return insideBar();
        if (this.style.overflowY !== 'scroll') return 0;
        size.passes++;
        return rulerLies ? insideBar() : size.width - BAR;
      },
    },
    offsetHeight: {
      get() {
        return isTried(this) ? linesIn(this).length * parseFloat(this.style.lineHeight) : 0;
      },
    },
    getBoundingClientRect: {
      value() {
        const row = this.parentElement;
        return { width: isTried(row) ? Math.max(...linesIn(row).map((x) => x.length * size.letter)) : 0 };
      },
    },
  };
  for (const [name, fake] of Object.entries(fakes)) Object.defineProperty(proto, name, { configurable: true, ...fake });
  globalThis.innerWidth = width;
  t.after(() => delete globalThis.innerWidth);
  let show;
  const Tiles = () => {
    const [isShown, setIsShown] = useState(true);
    show = setIsShown;
    const [box, one] = H.useOneColumn([{ of: 'strong', lines, rows: names.map((x) => [x]) }]);
    if (!isShown) return html`<p>Gone</p>`;
    return html`<div ref=${box} class=${`ob-choices ${one ? 'one' : ''}`}><div class="ob-tiles" style="column-gap:10px"><button class="ob-tile"><strong>${names[0]}</strong></button></div></div>`;
  };
  render(null, document.getElementById('root'));
  render(html`<${Tiles} />`, document.getElementById('root'));
  await drawn();
  return {
    passes: () => size.passes,
    isOne,
    enlarge: () => (size.letter *= 2),
    leave: () => render(null, document.getElementById('root')),
    show: (is) => show(is),
    resize: async (to) => {
      size.width = globalThis.innerWidth = to;
      dispatchEvent(new Event('resize'));
      await drawn();
    },
  };
}

test('setup shows residences in one column, with the rest folded away, only where they do not fit in two', async (t) => {
  for (const [width, one] of [
    [220, true],
    [900, false],
  ]) {
    await tiles(t, { width });
    const { html, render } = await visitAssets();
    const { Onboarding } = await visitSetup();
    const pages = await visitPages();
    render(null, document.getElementById('root'));
    render(html`<${Onboarding} pages=${pages} onDone=${() => {}} />`, document.getElementById('root'));
    await drawn();
    assert.equal(document.querySelector('.ob-choices').classList.contains('one'), one);
    const shown = [...document.querySelectorAll('.ob-rest .ob-tile strong')].map((el) => el.textContent);
    assert.deepEqual(shown.slice(-2), ['All 15 halls and colleges', 'Off campus']);
    assert.equal(shown.length > 2, !one);
  }
});

test('picking the stop that is already chosen in Settings saves nothing', async () => {
  const s = await open({ stops: ['KR-MRT', 'BIZ2'], residence: null });
  await s.openSearch();
  await s.click(s.rows().find((el) => el.getAttribute('aria-selected') === 'true'));
  assert.deepEqual(s.puts, []);
  await s.openSearch();
  await s.type('museum');
  await s.click(s.rows()[0]);
  assert.deepEqual(s.puts[0].home.stops, ['MUSEUM', 'BIZ2']);
});

test('the number of stops found is announced', async () => {
  const s = await open();
  await s.openSearch();
  await s.type('kent ridge mrt');
  const said = [...document.querySelectorAll('.home-stops [role="status"]')].map((el) => el.textContent).join('');
  assert.equal(said, `${s.rows().length} results`);
});

test('one or two columns does not hang on the scroll bar that the choice itself brings', async (t) => {
  const s = await tiles(t, { width: 220 });
  assert.ok(s.passes() > 0 && s.passes() < 10, `measured ${s.passes()} times`);
  assert.equal(s.isOne(), true);
  await s.resize(225);
  assert.equal(s.isOne(), false, 'two columns fit beside a scroll bar');
  await s.resize(224);
  assert.equal(s.isOne(), true);
  assert.ok(s.passes() < 20, `measured ${s.passes()} times`);
});

test('the columns settle on one even when every width measured depends on the choice', async (t) => {
  const s = await tiles(t, { width: 220, rulerLies: true });
  assert.ok(s.passes() < 60, `measured ${s.passes()} times`);
  assert.equal(s.isOne(), true);
});

test('a window dragged back and forth all day still gets two columns where they fit', async (t) => {
  const s = await tiles(t, { width: 400 });
  for (let i = 0; i < 30; i++) {
    await s.resize(200);
    assert.equal(s.isOne(), true, `drag ${i}`);
    await s.resize(400);
    assert.equal(s.isOne(), false, `drag ${i}`);
  }
});

test('Chinese wraps between its characters, and an English word or a number stays whole', async (t) => {
  for (const [names, lines, one] of [
    [['校外，或我自己选车站', '全部 15 个宿舍和学院'], 3, false],
    [['校外，或我自己选车站'], 1, true],
    [['校外 Residences'], 3, true],
    [['校外 PGP 宿舍 1234567'], 3, false],
  ]) {
    const s = await tiles(t, { width: 220, names, lines });
    assert.equal(s.isOne(), one, `${names} in ${lines} lines`);
  }
});

async function watchedTiles(t) {
  const was = globalThis.ResizeObserver;
  const turns = new Set();
  globalThis.ResizeObserver = class {
    constructor(turn) {
      this.turn = turn;
    }
    observe() {
      turns.add(this.turn);
    }
    disconnect() {
      turns.delete(this.turn);
    }
  };
  t.after(() => (globalThis.ResizeObserver = was));
  const s = await tiles(t, { width: 400 });
  const frames = new Map();
  let id = 0;
  globalThis.requestAnimationFrame = (f) => (frames.set(++id, f), id);
  globalThis.cancelAnimationFrame = (n) => frames.delete(n);
  const posts = [];
  globalThis.fetch = async (path, init) => void posts.push([path, JSON.parse(init.body).message]);
  vm.runInThisContext(fs.readFileSync(new URL('../public/assets/errors.js', import.meta.url), 'utf8'));
  return {
    ...s,
    posts,
    resized: async () => {
      const before = s.isOne();
      for (const turn of turns) turn();
      await settle();
      if (s.isOne() === before) return;
      const message = 'ResizeObserver loop completed with undelivered notifications.';
      dispatchEvent(Object.assign(new Event('error'), { message, filename: location.href }));
    },
    frame: async () => {
      const due = [...frames.values()];
      frames.clear();
      for (const f of due) f(0);
      await settle();
    },
  };
}

test('a new text size changes the columns in the next frame, and no error is sent', async (t) => {
  const s = await watchedTiles(t);
  assert.equal(s.isOne(), false);
  s.enlarge();
  await s.resized();
  await s.resized();
  const before = s.passes();
  await s.frame();
  assert.deepEqual(s.posts, []);
  assert.equal(s.isOne(), true);
  assert.ok(s.passes() - before <= 2, 'two turns in one frame are measured together');
});

test('nothing is measured once the page has gone', async (t) => {
  const s = await watchedTiles(t);
  s.enlarge();
  await s.resized();
  s.leave();
  const before = s.passes();
  await s.frame();
  assert.equal(s.passes(), before);
});

test('tiles that leave the page are not measured, and are measured again when they return', async (t) => {
  const s = await watchedTiles(t);
  s.show(false);
  await settle();
  s.show(true);
  await settle();
  await s.frame();
  const before = s.passes();
  s.enlarge();
  await s.resized();
  s.show(false);
  await settle();
  assert.equal(document.querySelector('.ob-choices'), null);
  dispatchEvent(new Event('resize'));
  await s.frame();
  assert.equal(s.passes(), before);
  s.show(true);
  await settle();
  assert.equal(s.isOne(), true);
});
