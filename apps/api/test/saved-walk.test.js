import test from 'node:test';
import assert from 'node:assert/strict';
import { installGlobals, makeCtx, makeDurableObjects, makeEnv, makeFetch } from './_stubs.mjs';
import { makeD1, makeEmail } from './_d1.mjs';
import { cookieFor, phoneOn, send, userOf } from './_caller.mjs';
import { Trip } from '../src/push/tripdo.ts';
import { answerWake, loadWake } from '../src/answer/rider.ts';
import { answerFor, collectArrivals } from '../src/answer/answer.ts';
import { GRAPH } from '../src/answer/graph.ts';
import { loadDay, sgtDate, tripRev, updateTrip } from '../src/answer/trip.ts';
import { liveActivityState } from '../src/push/apns.ts';

const NIGHT = Date.parse('2026-08-27T23:20:00+08:00');
const CLB = 'lat=1.2966&lon=103.7724&acc=5';
const TEMBUSU = 'lat=1.30549&lon=103.77344&acc=5';
const PGP = 'lat=1.2915&lon=103.7828&acc=5';
const KEVII = 'lat=1.2925&lon=103.7806&acc=5';
const TEMASEK = 'lat=1.29284&lon=103.77121&acc=5';
const EUSOFF = 'lat=1.29348&lon=103.77011&acc=5';
const VALOUR = 'lat=1.30054&lon=103.77475&acc=5';
const RVRC = 'lat=1.29821&lon=103.77624&acc=5';
const GO_HOME = { place: '_home', atMin: 1438 };
const HOME_KEY = '4:1438:KR-MRT:home';

const stopAt = (code) => {
  const { name, lat, lon } = GRAPH.stops.find((s) => s.code === code);
  return { name, lat, lon };
};

async function setup(stops, profile = {}, vars = {}) {
  installGlobals(makeFetch({ byStop: {} }), NIGHT);
  const env = { ...makeEnv(), DB: makeD1(), EMAIL: makeEmail(), EMAIL_FROM: 'x@example.test', ...vars };
  env.TRIPS = makeDurableObjects(Trip, () => env);
  const cookie = await cookieFor(env);
  const json = async (path, options) => {
    const res = await send(env, path, options);
    assert.equal(res.status, 200, await res.clone().text());
    return res.json();
  };
  const edit = async (change) => {
    const { etag: _etag, ...now } = await json('/api/me/profile', { cookie });
    return json('/api/me/profile', { method: 'PUT', cookie, body: { ...now, ...change } });
  };
  await json('/api/me/profile', { method: 'PUT', cookie, body: { home: { stops }, ...profile } });
  const phone = await phoneOn(env, cookie, 'Pixel');
  const mac = await phoneOn(env, cookie, 'MacBook');
  const user = await userOf(env, cookie);
  const plans = async () => (await loadDay(env, user, NIGHT)).plans ?? {};
  return {
    edit,
    plans,
    located: (here, q = '') => json(`/api/me/next?${here}${q}`, { token: phone }),
    unlocated: (q = '') => json(`/api/me/next${q}`, { token: mac }),
    once: (here, body) => json(`/api/me/once?${here}`, { method: 'POST', token: phone, body }),
    row: async () => (await json('/api/me/day', { token: mac })).items.at(-1),
    async store(key, change) {
      const day = await loadDay(env, user, NIGHT);
      const plan = JSON.parse(JSON.stringify({ ...day.plans[key], ...change }));
      await updateTrip(env, user, { plans: { [key]: plan }, basis: { [key]: tripRev(day, key) } }, NIGHT);
    },
    stored: async () => ({
      record: await loadDay(env, user, NIGHT),
      row: JSON.parse(env.DB._db.prepare('SELECT day FROM trip_days').get().day),
      exported: await json('/api/me/export', { cookie }),
    }),
    async wake() {
      const trip = env.TRIPS.get([...env.TRIPS.instances.keys()][0]);
      const day = await (await trip.fetch(`https://trip/day?date=${sgtDate(NIGHT)}`)).json();
      const deps = { answerFor, collectArrivals };
      return (await answerWake(env, makeCtx(), deps, await loadWake(env, user), day, NIGHT, { savePlan: async () => {} })).answer;
    },
  };
}

const SAID = { COM3: 'COM 3', KRB: 'KR Bus Ter', 'KR-MRT': 'KR MRT', UHC: 'UHC', MUSEUM: 'Museum', PGP: 'PGP', YIH: 'YIH' };

function endsAt(answer, code, seconds) {
  const { card } = answer;
  assert.equal(answer.foot.s, seconds);
  assert.equal(card.journey.toStop, SAID[code]);
  assert.equal(card.onFoot.button, `Walking directions to ${SAID[code]}`);
  assert.deepEqual(card.walkTo, { ...stopAt(code), name: SAID[code] });
  assert.deepEqual(card.onFoot.stop, { code, ...stopAt(code), name: SAID[code] });
}

for (const via of ['Go later', 'Home'])
  test(`a walk home saved via ${via} leads a device with no location to the stop it was timed to`, async () => {
    const t = await setup(['KR-MRT', 'COM3']);
    if (via === 'Home') await t.once(TEMBUSU, GO_HOME);
    else await t.once(CLB, GO_HOME);
    const phone = await t.located(CLB, via === 'Home' ? '&place=_home' : '');
    endsAt(phone, 'COM3', 318);
    const mac = await t.unlocated();
    endsAt(mac, 'COM3', 318);
    const wake = await t.wake();
    endsAt(wake, 'COM3', 318);
    assert.equal(liveActivityState(mac, NIGHT)?.headline, liveActivityState(wake, NIGHT)?.headline);
    const row = await t.row();
    assert.equal(row.leave.at, mac.leave.at);
    assert.equal(mac.walkTo, undefined);
  });

test('a walk saved before its end was kept is not shown as a walk to another stop', async () => {
  for (const stops of [['KR-MRT', 'COM3'], ['KR-MRT']]) {
    const t = await setup(stops);
    await t.once(CLB, GO_HOME);
    await t.store(HOME_KEY, { walkTo: undefined });
    assert.ok((await t.plans())[HOME_KEY].walkAllS);
    const mac = await t.unlocated();
    assert.equal(mac.foot, undefined);
    assert.equal(mac.card.walkTo, null);
    assert.equal(mac.card.onFoot, undefined);
    assert.equal((await t.row()).leave ?? null, null);
    const phone = await t.located(CLB);
    endsAt(await t.unlocated(), stops.at(-1), phone.foot.s);
  }
});

test('a walk to a meeting at a home stop keeps its time and end without the saved end', async () => {
  const t = await setup(['KR-MRT', 'COM3']);
  await t.once(CLB, { to: 'COM3', label: 'Meet', atMin: 1438 });
  await t.store('4:1438:COM3', { walkTo: undefined });
  endsAt(await t.unlocated(), 'COM3', 318);
});

test('a walk to a home stop since removed is dropped, and one to a stop still saved is kept', async () => {
  const t = await setup(['KR-MRT', 'COM3']);
  await t.once(CLB, GO_HOME);
  await t.edit({ home: { stops: ['COM3', 'KR-MRT'] } });
  endsAt(await t.unlocated(), 'COM3', 318);
  await t.edit({ home: { stops: ['KR-MRT', 'UTOWN'] } });
  const mac = await t.unlocated();
  assert.equal(mac.foot, undefined);
  assert.equal(mac.card.walkTo, null);
  assert.equal((await t.wake()).card.walkTo, null);
  assert.equal((await t.row()).leave ?? null, null);
  const phone = await t.located(CLB);
  const { name } = phone.card.walkTo;
  const again = await t.unlocated();
  assert.equal(again.card.walkTo.name, name);
  assert.equal(again.foot.s, phone.foot.s);
});

for (const walkPace of ['slow', 'fast'])
  test(`a ${walkPace} pace retimes a saved walk to the same end`, async () => {
    const t = await setup(['KR-MRT', 'COM3']);
    await t.once(CLB, GO_HOME);
    await t.edit({ walkPace });
    const mac = await t.unlocated();
    assert.notEqual(mac.foot.s, 318);
    endsAt(mac, 'COM3', (await t.located(CLB)).foot.s);
  });

test('a walk from a second home keeps its time, and the day list names the first home stop', async () => {
  const t = await setup(['KR-MRT', 'UTOWN']);
  await t.once(TEMBUSU, { to: 'KR-MRT', label: 'Meet', atMin: 1438 });
  const phone = await t.located(TEMBUSU);
  const row = await t.row();
  assert.equal(row.from, 'KR-MRT');
  assert.equal(row.to, 'KR-MRT');
  endsAt(await t.unlocated(), 'KR-MRT', phone.foot.s);
  await t.located(TEMBUSU, '&place=_home');
  endsAt(await t.unlocated(), 'KR-MRT', phone.foot.s);
  await t.edit({ home: { stops: ['KR-MRT'] } });
  endsAt(await t.unlocated(), 'KR-MRT', phone.foot.s);
});

test('a walk saved from one home is timed again when Home is asked for at the other', async () => {
  const t = await setup(['PGP', 'UTOWN']);
  await t.once(TEMBUSU, { to: 'PGP', label: 'Meet', atMin: 1438 });
  const far = (await t.unlocated()).foot.s;
  assert.ok(far > 1800);
  await t.located(PGP, '&place=_home');
  const mac = await t.unlocated();
  assert.equal(mac.foot.s, 300, 'the walk from the home the rider is now in');
  endsAt(mac, 'PGP', 300);
});

test('when two home stops tie at one pace, every pace is timed to the one the directions name', async () => {
  const here = 'lat=1.2904&lon=103.7794&acc=5';
  const slow = async (stops) => {
    const t = await setup(stops, { walkPace: 'fast' });
    await t.once(here, GO_HOME);
    assert.equal((await t.unlocated()).foot.s, 663);
    await t.edit({ walkPace: 'slow' });
    return t.unlocated();
  };
  const alone = await slow(['KR-MRT']);
  assert.equal(alone.foot.s, 905);
  endsAt(await slow(['KR-MRT', 'COM3']), 'KR-MRT', 905);
});

test('a walk home is saved again when only its end changes', async () => {
  const t = await setup(['MUSEUM', 'YIH']);
  await t.once('lat=1.2990&lon=103.7773&acc=5', GO_HOME);
  endsAt(await t.unlocated(), 'YIH', 287);
  endsAt(await t.located('lat=1.3014&lon=103.7765&acc=5'), 'MUSEUM', 287);
  endsAt(await t.unlocated(), 'MUSEUM', 287);
});

for (const [change, before, after] of [
  ['its stops swap places', ['KR-MRT', 'PGP', 'PGPR'], ['KR-MRT', 'PGPR', 'PGP']],
  ['the first stop swaps with another of its stops', ['PGP', 'PGPR', 'KR-MRT'], ['PGPR', 'PGP', 'KR-MRT']],
  ['another home comes first', ['PGP', 'PGPR', 'KR-MRT'], ['KR-MRT', 'PGPR', 'PGP']],
  ['one of its stops is added', ['KR-MRT', 'PGP'], ['KR-MRT', 'PGPR', 'PGP']],
  ['one of its stops is removed', ['KR-MRT', 'PGP', 'PGPR'], ['KR-MRT', 'PGPR']],
])
  test(`a walk from a residence is kept by Home there after ${change}`, async () => {
    const t = await setup(before);
    await t.once(PGP, { to: 'KR-MRT', label: 'Meet', atMin: 1438 });
    const { s } = (await t.located(PGP)).foot;
    assert.notEqual(s, 300);
    const saved = (await t.plans())['4:1438:KR-MRT'];
    await t.edit({ home: { stops: after } });
    endsAt(await t.unlocated(), 'KR-MRT', s);
    await t.located(PGP, '&place=_home');
    const kept = (await t.plans())['4:1438:KR-MRT'];
    const mac = await t.unlocated();
    if (change !== 'one of its stops is added') assert.deepEqual(kept, saved);
    endsAt(mac, 'KR-MRT', (await t.located(PGP)).foot.s);
    assert.deepEqual((await t.plans())['4:1438:KR-MRT'].walkByPaceS, kept.walkByPaceS);
  });

test('a walk from a second home saved before its end was kept is kept by Home there', async () => {
  const t = await setup(['KR-MRT', 'UTOWN']);
  const key = '4:1438:KR-MRT';
  await t.once(TEMBUSU, { to: 'KR-MRT', label: 'Meet', atMin: 1438 });
  await t.store(key, { walkTo: undefined, stopCode: 'KR-MRT' });
  const { s } = (await t.unlocated()).foot;
  await t.located(TEMBUSU, '&place=_home');
  assert.equal((await t.plans())[key]?.walkAllS, s);
  endsAt(await t.unlocated(), 'KR-MRT', s);
});

test('reordering the stops of a residence does not save its walk again', async () => {
  const t = await setup(['KR-MRT', 'PGP', 'PGPR']);
  await t.once(PGP, { to: 'KR-MRT', label: 'Meet', atMin: 1438 });
  await t.located(PGP);
  const saved = await t.plans();
  await t.edit({ home: { stops: ['KR-MRT', 'PGPR', 'PGP'] } });
  await t.located(PGP);
  assert.deepEqual(await t.plans(), saved);
});

test('Home at a residence that shares a saved stop gives the walk from there, whatever its place in the list', async () => {
  for (const stops of [
    ['KR-MRT', 'PGP', 'PGPR'],
    ['KR-MRT', 'PGPR', 'PGP'],
  ]) {
    const t = await setup(stops);
    await t.once(PGP, { to: 'KR-MRT', label: 'Meet', atMin: 1438 });
    await t.located(KEVII, '&place=_home');
    endsAt(await t.unlocated(), 'KR-MRT', (await t.located(KEVII)).foot.s);
  }
});

for (const [name, from, to, before, after] of [
  ['King Edward VII Hall', KEVII, PGP, ['PGP', 'KR-MRT'], ['KR-MRT', 'PGPR']],
  ['Temasek Hall', TEMASEK, EUSOFF, ['KRB', 'AS5'], ['KRB', 'BIZ2']],
  ['Temasek Hall, with no edit,', TEMASEK, EUSOFF, ['KRB', 'AS5'], ['KRB', 'AS5']],
  ['Valour House', VALOUR, RVRC, ['UHC', 'KR-MRT', 'MUSEUM'], ['MUSEUM', 'UHC', 'YIH']],
])
  for (const old of [false, true])
    test(`a walk from ${name} saved by ${old ? 'main' : 'this version'} is timed again by Home at another home`, async () => {
      const [meet] = before.filter((stop) => after.includes(stop));
      const key = `4:1438:${meet}`;
      const t = await setup(before);
      await t.once(from, { to: meet, label: 'Meet', atMin: 1438 });
      if (old) await t.store(key, { walkTo: undefined, stop: 'PGP Foyer' });
      const { walkAllS } = (await t.plans())[key];
      await t.edit({ home: { stops: after } });
      await t.located(to, '&place=_home');
      const mac = await t.unlocated();
      const plan = (await t.plans())[key];
      const phone = await t.located(to);
      assert.notEqual(phone.foot.s, walkAllS);
      endsAt(mac, meet, phone.foot.s);
      const { originMin: _at, ...home } = plan;
      const { originMin: _later, ...now } = (await t.plans())[key];
      assert.deepEqual(home, now);
    });

test('a walk is not lost by Home at the same residence when all its saved stops are replaced', async () => {
  const t = await setup(['AS5', 'KR-MRT']);
  await t.once(EUSOFF, { to: 'KR-MRT', label: 'Meet', atMin: 1438 });
  await t.edit({ home: { stops: ['KR-MRT', 'KRB'] } });
  await t.located(EUSOFF, '&place=_home');
  const mac = await t.unlocated();
  endsAt(mac, 'KR-MRT', (await t.located(EUSOFF)).foot.s);
});

test('two residences with the same walk time need no second save', async () => {
  const t = await setup(['PGP', 'COM3']);
  const key = '4:1438:COM3';
  await t.once(KEVII, { to: 'COM3', label: 'Meet', atMin: 1438 });
  const saved = (await t.plans())[key];
  for (const ask of ['', '&place=_home']) {
    await t.located(PGP, ask);
    assert.deepEqual((await t.plans())[key], saved);
  }
  await t.edit({ home: { stops: ['COM3', 'PGPR'] } });
  await t.located(PGP, '&place=_home');
  assert.equal((await t.unlocated()).foot.s, (await t.located(PGP)).foot.s);
});

test('a position that wavers inside a residence does not save the walk again on Home', async () => {
  const t = await setup(['UTOWN']);
  await t.once('lat=1.3083&lon=103.7732&acc=5', { to: 'UTOWN', label: 'Meet', atMin: 1438 });
  const saved = await t.plans();
  const { walkAllS } = saved['4:1438:UTOWN'];
  const phone = await t.located('lat=1.3084&lon=103.7732&acc=5', '&place=_home');
  assert.equal(phone.arrived, true);
  assert.deepEqual(await t.plans(), saved);
  await t.located(TEMBUSU, '&place=_home');
  const { foot } = await t.unlocated();
  assert.ok(walkAllS - foot.s > 20);
  assert.equal(foot.s, (await t.located(TEMBUSU)).foot.s);
});

const withoutTimes = ({ watch: _watch, revs: _revs, ...day }) => ({
  ...day,
  plans: Object.fromEntries(
    Object.entries(day.plans).map(([key, { walkAllS, walkByPaceS: _paces, arrive: _arrive, ...plan }]) => {
      assert.ok(walkAllS);
      return [key, plan];
    }),
  ),
});

for (const [halls, stops] of [
  [
    [PGP, KEVII],
    ['PGP', 'KR-MRT'],
  ],
  [
    [PGP, KEVII],
    ['KR-MRT', 'PGPR', 'PGP'],
  ],
  [
    [TEMASEK, EUSOFF],
    ['KRB', 'AS5'],
  ],
  [
    [KEVII, TEMBUSU],
    ['PGP', 'UTOWN'],
  ],
])
  for (const ask of ['Go later', 'Now', 'Home'])
    test(`${ask} stores no sign of which residence the rider is in, with homes ${stops.join(', ')}`, async () => {
      const seen = [];
      for (const hall of halls) {
        const t = await setup(stops, {}, { TRIP_ROWS: 'on' });
        await t.once(ask === 'Go later' ? hall : halls[0], { to: stops[0], label: 'Meet', atMin: 1438 });
        if (ask !== 'Go later') await t.located(hall, ask === 'Home' ? '&place=_home' : '');
        const { record, row, exported } = await t.stored();
        seen.push({ record: withoutTimes(record), row: withoutTimes(row), exported: { ...exported, today: withoutTimes(exported.today) } });
      }
      assert.deepEqual(seen[0], seen[1]);
    });
