import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { drawn, fakePlace, visit } from './_app.mjs';
import { settle } from './_dom.mjs';
import SETUP from '../../../fixtures/setup/profile.json' with { type: 'json' };

const read = (name) => JSON.parse(fs.readFileSync(new URL(`../../../fixtures/${name}`, import.meta.url), 'utf8'));
const CAMPUS = read('setup/campus-en.json');
const FIXTURE = read('home-stops.json');

async function open(home = null, campus = CAMPUS) {
  const { load } = visit('https://terminus.run/account/', '<main id="root"></main>');
  const puts = [];
  const asked = [];
  globalThis.fetch = (path, init = {}) => {
    asked.push(`${init.method ?? 'GET'} ${path}`);
    return new Promise(() => init.method === 'PUT' && puts.push(JSON.parse(init.body)));
  };
  const P = await load('account/profile.js');
  const H = await load('account/settings-pages.js');
  const { html, render } = await load('assets/ui.js');
  P.campus.set(campus);
  P.startProfile({ ...SETUP, home }, '"1"');
  const { Trips } = await load('account/settings-pages.js');
  render(html`<${Trips} />`, document.getElementById('root'));
  await drawn();
  const $ = (s) => document.querySelector(s);
  const press = async (key) => {
    $('.home-stops input').dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    await drawn();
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

test('a residence’s name fits while no word breaks and it takes no more lines than it may', async () => {
  const { H } = await open();
  const widthOf = (text) => text.length;
  const lines = (text, room) => H.linesOf(text.split(' '), room, widthOf);
  assert.equal(lines("Prince George's Park (PGP)", 26), 1);
  assert.equal(lines("Prince George's Park (PGP)", 15), 2);
  assert.equal(lines("Prince George's Park (PGP)", 10), 3);
  assert.equal(lines("Prince George's Park (PGP)", 7), Infinity);
});
