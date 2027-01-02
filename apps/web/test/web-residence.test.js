import test from 'node:test';
import assert from 'node:assert/strict';
import SETUP from '../../../fixtures/setup/profile.json' with { type: 'json' };
import { homeResidence } from '../../api/src/answer/residences.ts';
import { CAMPUS } from './_campus.mjs';
import { drawn, fakePlace, visit } from './_app.mjs';
import { pass } from './_clock.mjs';
import { settle } from './_dom.mjs';

const UTOWN_COLLEGES = ['TEMBUSU', 'CAPT', 'RC4', 'ACACIA'];
const named = (code) => CAMPUS.residences.find((r) => r.code === code);
const homeOf = (code) => ({ stops: [...named(code).stops], residence: code });

const asServed = (body) => ({
  ...body,
  home: body.home && { stops: body.home.stops, residence: homeResidence(body.home.stops, body.home.residence) },
});

async function open(home, { part, campus = CAMPUS }) {
  const { load } = visit('https://terminus.run/account/', '<main id="root"></main>');
  const puts = [];
  let newer = null;
  globalThis.fetch = (path, init = {}) =>
    new Promise((ok) => {
      if (init.method !== 'PUT') {
        if (newer && path === '/api/me/profile') ok(Response.json(newer, { headers: { etag: '"9"' } }));
        return;
      }
      const put = { body: JSON.parse(init.body), done: false };
      put.answer = async () => {
        put.done = true;
        ok(Response.json(asServed(put.body), { headers: { etag: `"${puts.length + 1}"` } }));
        await drawn();
      };
      put.changedElsewhere = async (doc) => {
        put.done = true;
        newer = { ...put.body, ...doc };
        ok(Response.json({ error: 'changed elsewhere' }, { status: 412 }));
        await drawn();
      };
      puts.push(put);
    });
  const P = await load('account/profile.js');
  const A = await load('account/active-account.js');
  const { html, render } = await load('assets/ui.js');
  P.campus.set(campus);
  P.startProfile({ ...SETUP, home }, '"1"');
  const pages = await load('account/settings-pages.js');
  const { [part]: Part } = part === 'Onboarding' ? await load('account/onboarding.js') : pages;
  render(html`<${Part} pages=${pages} onDone=${() => {}} />`, document.getElementById('root'));
  await drawn();
  const $ = (s) => document.querySelector(s);
  const choose = async (select, value) => {
    if (select.classList.contains('home-stop-field')) {
      select.click();
      await drawn();
      const name = CAMPUS.stops.find((x) => x.code === value)?.longName.replace(/^Opp /, 'Opposite ');
      const rows = [...document.querySelectorAll('.home-stops [role="option"]')];
      const row = value ? rows.find((el) => el.querySelector('strong').textContent === name) : $('.home-stops-scroll .link-btn');
      (row ?? $('.home-stops-x')).click();
      await drawn();
      return;
    }
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await drawn();
  };
  const click = async (el) => {
    el.click();
    await settle(20);
    await pass(300);
    await drawn();
  };
  const answered = async () => {
    for (const put of puts) if (!put.done) await put.answer();
  };
  return { P, A, $, choose, click, puts, answered, home: () => P.profile.get().home };
}

const settings = (home, options) => open(home, { ...options, part: 'Trips' });
const shown = (s) => s.$('#residence').value;
const byHand = (s) => Boolean(s.$('#home-1'));

async function setup(home, options) {
  const s = await open(home, { ...options, part: 'Onboarding' });
  const next = () => s.click(s.$('.ob-actions .ob-next'));
  assert.equal(s.$('.onboard h1').textContent, 'Where do you live?');
  const tile = (text) => [...document.querySelectorAll('.ob-tile')].find((el) => el.textContent.startsWith(text));
  const chosen = () => [...document.querySelectorAll('.ob-tile[aria-checked="true"]')].map((el) => el.querySelector('strong').textContent);
  const fromAll = async (code) => {
    await s.click(tile('All '));
    await s.choose(s.$('#ob-residence'), code);
  };
  return { ...s, next, tile, chosen, fromAll, back: () => s.click(s.$('.ob-back')) };
}

test('Settings shows the residence the profile names, not the first one with the same stops', async () => {
  for (const code of [...UTOWN_COLLEGES, 'UTR', 'SHEARES', 'KRH', 'PGP', 'KEVII']) {
    const s = await settings(homeOf(code));
    assert.equal(shown(s), code);
    assert.equal(byHand(s), false, 'and no stop to choose by hand');
  }
});

test('Settings: a residence picked shows at once and stays after the server answers, for every residence', async () => {
  for (const r of CAMPUS.residences) {
    const before = CAMPUS.residences.find((x) => x.code !== r.code && x.stops.join() === r.stops.join()) ?? named('PGP');
    const s = await settings(homeOf(before.code === r.code ? 'UTR' : before.code));
    await s.choose(s.$('#residence'), r.code);
    assert.equal(shown(s), r.code, `${r.name} at once`);
    assert.deepEqual(
      [s.puts.length, s.puts[0].body.home, s.puts[0].body.homeWalkMin],
      [1, { stops: r.stops, residence: r.code }, r.walkMin],
    );
    await s.answered();
    assert.equal(shown(s), r.code, `${r.name} after the reply`);
    assert.deepEqual(s.home(), { stops: r.stops, residence: r.code });
  }
});

test('Settings: Tembusu College does not become UTown Residence, nor Sheares Hall Kent Ridge Hall, when read again', async () => {
  for (const [code, first] of [
    ['TEMBUSU', 'UTR'],
    ['SHEARES', 'KRH'],
  ]) {
    const picking = await settings(homeOf(first));
    await picking.choose(picking.$('#residence'), code);
    await picking.answered();
    const again = await settings(picking.home());
    assert.equal(shown(again), code);
    assert.equal(again.$('#residence').selectedOptions[0].textContent, named(code).name);
  }
});

test('Settings: the residence is written out in full beside a picker that a screen reader names once', async () => {
  const s = await settings(homeOf('UTR'));
  const words = () => s.$('.residence-pick > span');
  assert.equal(words().textContent, named('UTR').name);
  assert.equal(words().getAttribute('aria-hidden'), 'true');
  assert.equal(s.$('label[for="residence"]').firstChild.textContent, 'Residence');
  await s.choose(s.$('#residence'), 'RVRC');
  assert.equal(words().textContent, 'Ridge View Residential College');
  await s.choose(s.$('#residence'), '');
  assert.equal(words().textContent, 'Off campus');
});

test('Settings: a stop chosen by hand saves no residence', async () => {
  const s = await settings(homeOf('TEMBUSU'));
  await s.choose(s.$('#residence'), '');
  assert.equal(s.puts.length, 0, 'Off campus alone saves nothing');
  await s.choose(s.$('#home-1'), 'KR-MRT');
  assert.deepEqual(s.puts[0].body.home, { stops: ['KR-MRT'], residence: null });
  await s.answered();
  assert.deepEqual([shown(s), s.$('#home-1').dataset.stop, s.home()], ['', 'KR-MRT', { stops: ['KR-MRT'], residence: null }]);
});

test('Settings: after Off campus, a residence picked shows, the one left and one that shares its stops alike', async () => {
  for (const code of ['TEMBUSU', 'CAPT', 'KRH']) {
    const s = await settings(homeOf('TEMBUSU'));
    await s.choose(s.$('#residence'), '');
    assert.equal(byHand(s), true);
    await s.choose(s.$('#residence'), code);
    assert.deepEqual([shown(s), byHand(s), s.puts[0].body.home], [code, false, homeOf(code)]);
    await s.answered();
    assert.deepEqual([shown(s), byHand(s)], [code, false]);
  }
});

test('Settings: the nearest stop saves no residence', async () => {
  const s = await settings(homeOf('SHEARES'));
  const place = fakePlace();
  place.install();
  await s.choose(s.$('#residence'), '');
  await s.click([...document.querySelectorAll('.link-btn')].find((el) => el.textContent === 'Pick the stop nearest me'));
  const kr = CAMPUS.stops.find((x) => x.code === 'KR-MRT');
  await place.arrives({ coords: { latitude: kr.lat, longitude: kr.lon, accuracy: 10 }, timestamp: Date.now() });
  await drawn();
  assert.deepEqual(s.puts[0].body.home, { stops: ['KR-MRT'], residence: null });
});

const nearestTo = (code) => {
  const { lat, lon } = CAMPUS.stops.find((x) => x.code === code);
  return { coords: { latitude: lat, longitude: lon, accuracy: 10 }, timestamp: Date.now() };
};
const askNearest = (s) => s.click([...document.querySelectorAll('.link-btn')].find((el) => el.textContent === 'Pick the stop nearest me'));

test('Settings: leaving a residence takes all its stops, and a second stop set by hand stays', async () => {
  for (const [from, picked, saved] of [
    [homeOf('SHEARES'), 'KR-MRT', { stops: ['KR-MRT'], residence: null }],
    [homeOf('SHEARES'), '', null],
    [{ stops: ['KR-MRT', 'BIZ2'], residence: null }, 'COM3', { stops: ['COM3', 'BIZ2'], residence: null }],
    [{ stops: ['KR-MRT', 'BIZ2'], residence: null }, 'BIZ2', { stops: ['BIZ2'], residence: null }],
    [{ stops: ['KR-MRT', 'BIZ2'], residence: null }, '', { stops: ['BIZ2'], residence: null }],
  ]) {
    const s = await settings(from);
    if (from.residence) await s.choose(s.$('#residence'), '');
    await s.choose(s.$('#home-1'), picked);
    assert.deepEqual(s.puts[0].body.home, saved, `${from.stops} then ${picked || 'no stop'}`);
  }
});

test('Settings: a stop or residence picked during the nearest-stop lookup stays', async () => {
  for (const [select, value, saved] of [
    ['#home-1', 'COM3', { stops: ['COM3'], residence: null }],
    ['#residence', 'TEMBUSU', homeOf('TEMBUSU')],
  ]) {
    const s = await settings({ stops: ['KR-MRT'], residence: null });
    const place = fakePlace();
    place.install();
    await askNearest(s);
    assert.match(document.body.textContent, /Finding the nearest stop/);
    await s.choose(s.$(select), value);
    assert.doesNotMatch(document.body.textContent, /Finding the nearest stop/);
    await place.arrives(nearestTo('BIZ2'));
    await s.answered();
    assert.deepEqual([s.puts.length, s.puts[0].body.home], [1, saved]);
    assert.doesNotMatch(document.body.textContent, /Picked /);
  }
});

test('Settings: a nearest-stop lookup started by one account changes nothing in the next', async () => {
  const s = await settings({ stops: ['KR-MRT'], residence: null });
  const place = fakePlace();
  place.install();
  await askNearest(s);
  const next = { ...s.P.profile.get(), home: { stops: ['COM3'], residence: null } };
  s.A.dropAccount();
  s.P.startProfile(next, '"9"');
  await drawn();
  await place.arrives(nearestTo('BIZ2'));
  assert.deepEqual([s.puts.length, s.P.profile.get().home], [0, next.home]);
});

test('Settings: a stop chosen by hand that is a residence’s own shows as that residence once the server says so', async () => {
  const s = await settings({ stops: ['KR-MRT'], residence: null });
  assert.equal(shown(s), '');
  await s.choose(s.$('#home-1'), 'KV');
  assert.deepEqual(s.puts[0].body.home, { stops: ['KV'], residence: null });
  assert.equal(shown(s), '', 'the page does not work it out');
  await s.answered();
  assert.equal(shown(s), 'KENT-VALE');
});

test('Settings: a residence the campus list no longer has shows as none', async () => {
  const s = await settings({ stops: ['UTOWN'], residence: 'GONE-HALL' });
  assert.deepEqual([shown(s), s.$('#home-1').dataset.stop], ['', 'UTOWN']);
});

test('setup saves the residence picked with its stops, and shows it on coming back', async () => {
  for (const code of ['TEMBUSU', 'SHEARES', 'RC4']) {
    const s = await setup(null);
    await s.fromAll(code);
    assert.deepEqual(s.chosen(), [named(code).name]);
    await s.next();
    const { home, homeWalkMin } = s.puts.at(-1).body;
    assert.deepEqual([home, homeWalkMin], [homeOf(code), named(code).walkMin]);
    await s.answered();
    await s.back();
    assert.deepEqual(s.chosen(), [named(code).name], 'before and after the server answers');
  }
});

test('setup: a tile saves its residence, and the one shown is the one saved', async () => {
  const s = await setup(null);
  await s.click(s.tile('Kent Ridge Hall'));
  await s.next();
  assert.deepEqual(s.puts.at(-1).body.home, homeOf('KRH'));
  await s.back();
  assert.deepEqual(s.chosen(), ['Kent Ridge Hall']);
});

test('setup: Continue with the list of all residences open saves the residence the list shows', async () => {
  const signs = () => [...document.querySelectorAll('.stop-sign .plate-name')].map((el) => el.textContent);
  const stopNames = (code) => named(code).stops.map((stop) => CAMPUS.stops.find((x) => x.code === stop).name);
  for (const code of ['TEMBUSU', 'SHEARES']) {
    for (const start of [homeOf(code), null]) {
      const from = start ? 'a profile that names it' : 'no home yet';
      const s = await setup(start);
      if (!start) await s.fromAll(code);
      await s.click(s.tile('All '));
      assert.deepEqual(
        [s.chosen(), s.$('#ob-residence').value, signs()],
        [[`All ${CAMPUS.residences.length} halls and colleges`], code, stopNames(code)],
        `${code} from ${from}`,
      );
      await s.next();
      for (const put of s.puts) assert.deepEqual(put.body.home, homeOf(code), `${code} sent from ${from}`);
      await s.answered();
      assert.deepEqual(s.home(), homeOf(code), `${code} kept from ${from}`);
      await s.back();
      assert.deepEqual(s.chosen(), [named(code).name]);
    }
  }
});

test('setup: Off campus with a stop chosen by hand saves no residence', async () => {
  const s = await setup(null);
  await s.click(s.tile('Off campus'));
  await s.choose(s.$('#ob-stop'), 'KR-MRT');
  await s.next();
  assert.deepEqual(s.puts.at(-1).body.home, { stops: ['KR-MRT'], residence: null });
  await s.answered();
  await s.back();
  assert.deepEqual(s.chosen(), ['Off campus']);
});

test('setup: Off campus after a residence no longer says the residence’s stops were added', async () => {
  const said = () => document.querySelector('.onboard .hint[role="status"]:not(.ob-wait)').textContent;
  const fromTile = await setup(null);
  await fromTile.click(fromTile.tile('UTown Residence'));
  assert.match(said(), /^Stops for UTown Residence added\./);
  await fromTile.click(fromTile.tile('Off campus'));
  assert.deepEqual([fromTile.chosen(), said(), fromTile.$('#ob-stop').dataset.stop], [['Off campus'], '', 'UTOWN']);
  await fromTile.answered();
  await fromTile.next();
  await fromTile.answered();
  assert.deepEqual(fromTile.puts.at(-1).body.home, { stops: ['UTOWN'], residence: null });

  const fromAll = await setup(null);
  await fromAll.fromAll('SHEARES');
  assert.match(said(), /^Stops for Sheares Hall added\./);
  await fromAll.click(fromAll.tile('All '));
  await fromAll.choose(fromAll.$('#ob-residence'), '');
  assert.deepEqual([fromAll.chosen(), said()], [['Off campus'], '']);
});

test('setup: Continue on the residence the profile names keeps the order its stops were saved in', async () => {
  const saved = { stops: ['BIZ2', 'HSSML-OPP'], residence: 'KRH' };
  const s = await setup(saved);
  assert.deepEqual(s.chosen(), ['Kent Ridge Hall']);
  await s.next();
  assert.deepEqual(s.puts, [], 'left as it was, BIZ2 stays the first stop');
  const again = await setup(saved);
  await again.click(again.tile('Kent Ridge Hall'));
  await again.next();
  assert.deepEqual(again.puts.at(-1).body.home, homeOf('KRH'), 'picked on this screen, the residence gives the order');
});

for (const where of ['setup', 'Settings'])
  test(`${where}: another residence with the same usual walk is saved with that walk, over one set on another device`, async () => {
    const s = where === 'setup' ? await setup(null) : await settings(null);
    const pick = (code) => (where === 'setup' ? s.click(s.tile(named(code).name)) : s.choose(s.$('#residence'), code));
    assert.equal(named('PGP').walkMin, named('UTR').walkMin);
    await pick('PGP');
    await s.answered();
    await pick('UTR');
    await s.puts.at(-1).changedElsewhere({ home: { stops: ['COM3'], residence: null }, homeWalkMin: 8 });
    assert.equal(s.puts.length, 3);
    assert.deepEqual([s.puts[2].body.home, s.puts[2].body.homeWalkMin], [homeOf('UTR'), named('UTR').walkMin]);
  });

test('Settings: the saved residence chosen again after a new walk sends its usual walk, not the home', async () => {
  const s = await settings(homeOf('PGP'));
  s.P.edit((x) => (x.homeWalkMin = 9));
  await s.answered();
  await s.choose(s.$('#residence'), '');
  await s.choose(s.$('#residence'), 'PGP');
  assert.equal(s.puts.length, 2);
  const elsewhere = { stops: ['COM3'], residence: null };
  await s.puts[1].changedElsewhere({ home: elsewhere, homeWalkMin: 11 });
  assert.equal(s.puts.length, 3);
  assert.deepEqual([s.puts[2].body.home, s.puts[2].body.homeWalkMin], [elsewhere, named('PGP').walkMin]);
});

test('setup opens on the residence the profile names', async () => {
  assert.deepEqual((await setup(homeOf('TEMBUSU'))).chosen(), ['Tembusu College']);
  assert.deepEqual((await setup(homeOf('SHEARES'))).chosen(), ['Sheares Hall']);
  assert.deepEqual((await setup(homeOf('UTR'))).chosen(), ['UTown Residence']);
  assert.deepEqual((await setup({ stops: ['KR-MRT'], residence: null })).chosen(), ['Off campus']);
});

test('setup: leaving a residence takes all its stops, and a second stop set by hand stays', async () => {
  for (const [from, picked, saved] of [
    [homeOf('SHEARES'), 'KR-MRT', { stops: ['KR-MRT'], residence: null }],
    [homeOf('SHEARES'), null, { stops: ['HSSML-OPP'], residence: null }],
    [homeOf('SHEARES'), '', null],
    [{ stops: ['KR-MRT', 'BIZ2'], residence: null }, 'COM3', { stops: ['COM3', 'BIZ2'], residence: null }],
    [{ stops: ['KR-MRT'], residence: null }, '', null],
    [{ stops: ['KR-MRT', 'BIZ2'], residence: null }, '', null],
    [{ stops: ['KR-MRT', 'BIZ2'], residence: null }, null, { stops: ['KR-MRT', 'BIZ2'], residence: null }],
  ]) {
    const s = await setup(from);
    if (from.residence) await s.click(s.tile('Off campus'));
    if (picked !== null) await s.choose(s.$('#ob-stop'), picked);
    await s.next();
    await s.answered();
    assert.deepEqual(s.puts.length ? s.puts.at(-1).body.home : from, saved, `${from.stops} then ${picked}`);
  }
});

test('setup: a home is saved as it is chosen, so closing the page before Continue keeps it', async () => {
  const s = await setup(null);
  await s.click(s.tile('Off campus'));
  await s.choose(s.$('#ob-stop'), 'KR-MRT-OPP');
  await s.answered();
  assert.deepEqual(s.puts.at(-1).body.home, { stops: ['KR-MRT-OPP'], residence: null });
  const again = await setup(s.home());
  assert.deepEqual([again.chosen(), again.$('#ob-stop').dataset.stop], [['Off campus'], 'KR-MRT-OPP']);
});

test('setup: a home set on another device while no stop was picked here stays', async () => {
  const s = await setup(null);
  const home = { stops: ['KR-MRT'], residence: null };
  s.P.profile.set({ ...s.P.profile.get(), home });
  await drawn();
  await s.next();
  assert.deepEqual(s.home(), home);
});

test('setup: a stop or residence picked during the nearest-stop lookup stays', async () => {
  for (const [pick, saved] of [
    [(s) => s.choose(s.$('#ob-stop'), 'COM3'), { stops: ['COM3'], residence: null }],
    [(s) => s.click(s.tile('Kent Ridge Hall')), homeOf('KRH')],
  ]) {
    const s = await setup(null);
    const place = fakePlace();
    place.install();
    await s.click(s.tile('Off campus'));
    await askNearest(s);
    await pick(s);
    await place.arrives(nearestTo('BIZ2'));
    assert.doesNotMatch(document.body.textContent, /Finding the nearest stop|Picked /);
    await s.next();
    assert.deepEqual(s.puts.at(-1).body.home, saved);
  }
});

test('setup: Continue leaves a saved home as it was when the campus list arrived late', async () => {
  const s = await open(homeOf('SHEARES'), { part: 'Onboarding', campus: null });
  s.P.campus.set(CAMPUS);
  await drawn();
  await s.click(s.$('.ob-actions .ob-next'));
  assert.deepEqual(s.puts, []);
});

test('the favourites form goes at the limit and comes back once one is removed', async () => {
  const s = await open(null, { part: 'Favourites' });
  const places = CAMPUS.stops.slice(0, 12).map(({ code, name }, i) => ({ key: `p${i}`, label: name.slice(0, 24), to: code }));
  const hint = "That's the most favourites you can have. Remove one to add another.";
  const look = async (n) => {
    s.P.profile.set({ ...s.P.profile.get(), places: places.slice(0, n) });
    await drawn();
    return [Boolean(s.$('#place-form')), document.body.textContent.includes(hint)];
  };
  assert.deepEqual(await look(11), [true, false]);
  assert.deepEqual(await look(12), [false, true]);
  assert.deepEqual(await look(11), [true, false]);
});

test('adding the last favourite allowed moves focus from the form that goes to the heading, and one before it does not', async () => {
  const to = (n) => CAMPUS.stops.slice(0, n).map(({ code, name }, i) => ({ key: `p${i}`, label: name.slice(0, 24), to: code }));
  const s = await open(null, { part: 'Favourites' });
  const addTo = async (n) => {
    s.P.profile.set({ ...s.P.profile.get(), places: to(n) });
    await drawn();
    const box = s.$('#place-form input');
    box.focus();
    box.value = CAMPUS.stops[n].code;
    box.dispatchEvent(new Event('input', { bubbles: true }));
    await drawn();
    s.$('#place-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await drawn();
    await drawn();
    assert.equal(s.P.profile.get().places.length, n + 1);
    return box;
  };
  const box = await addTo(10);
  assert.equal(document.activeElement, box);
  await addTo(11);
  assert.equal(s.$('#place-form'), null);
  assert.equal(document.activeElement, s.$('.trips-group h3'));
});

test('Setup: a walk that is not a whole number in range is refused with a message, and so is an empty box', async () => {
  for (const bad of ['45', '7.5', '-1', '']) {
    const s = await setup(homeOf('TEMBUSU'));
    const box = s.$('#ob-walk');
    const type = async (value) => {
      box.value = value;
      box.dispatchEvent(new Event('input', { bubbles: true }));
      await drawn();
    };
    await type(bad);
    await s.next();
    assert.equal(s.$('.onboard h1').textContent, 'Where do you live?', bad);
    assert.equal(s.P.toastText.get()?.text, 'Enter the walk as a whole number from 0 to 30.');
    assert.equal(s.puts.length, 0);
    await type('12');
    await s.next();
    assert.notEqual(s.$('.onboard h1').textContent, 'Where do you live?');
    assert.equal(s.P.profile.get().homeWalkMin, 12);
  }
});
