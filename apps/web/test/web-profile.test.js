import test from 'node:test';
import assert from 'node:assert/strict';
import { dropTimers, tick } from './_clock.mjs';
import { useLang, web } from './_web.mjs';
import { buildCampusMap, buildDestinations } from '../../api/src/map/campus.ts';
import { GRAPH } from '../../api/src/answer/graph.ts';
import { haversineM } from '../../api/src/geo.ts';
import { residenceList } from '../../api/src/answer/residences.ts';
import classBus from '../../../fixtures/answers/class-bus.json' with { type: 'json' };
import riding from '../../../fixtures/answers/riding.json' with { type: 'json' };
import ridingZh from '../../../fixtures/answers/zh/riding.json' with { type: 'json' };

const { isStale, leaveHead, leaveText, showsTiming } = await web('account/preview.js');
const P = await web('account/profile.js');
const { t } = await web('account/dom.js');

const map = buildCampusMap(GRAPH);
const CAMPUS = JSON.parse(
  JSON.stringify({
    viewBox: map.viewBox,
    stops: map.stops,
    routes: map.routes,
    destinations: buildDestinations(GRAPH),
    residences: residenceList(),
  }),
);
P.campus.set(CAMPUS);
useLang('en');

const iso = (ms) => new Date(ms).toISOString();

test('a card is old once past its staleAt; one without staleAt never is; no card always is', () => {
  const now = Date.now();
  assert.equal(isStale({ card: { staleAt: iso(now + 60_000) } }), false);
  assert.equal(isStale({ card: { staleAt: iso(now - 1_000) } }), true);
  assert.equal(isStale({ card: { staleAt: null } }), false);
  assert.equal(isStale({ card: {} }), false);
  assert.equal(isStale({}), true);
  assert.equal(isStale(null), true);
});

test('the headline is the server\'s "Leave by" until the leave time, then "Leave now"; at the stop, always the bus', () => {
  const now = Date.now();
  const a = (at, phase = 'idle') => ({ ...classBus, leave: { ...classBus.leave, at: iso(at) }, card: { ...classBus.card, phase } });
  assert.equal(leaveHead(a(now + 60_000)), 'Leave by ~09:36');
  assert.equal(leaveText(a(now + 60_000)), 'Leave by ~09:36 · catch the ~09:42 R2 at PGP');
  assert.equal(leaveHead(a(now - 1_000)), 'Leave now');
  assert.equal(leaveText(a(now - 1_000)), 'Leave now · catch the ~09:42 R2 at PGP');
  const waiting = a(now - 60_000, 'waiting');
  waiting.card.leaveBy = 'R2 at 09:42';
  assert.equal(leaveHead(waiting), 'R2 at 09:42');
  assert.equal(leaveText({ ...a(now + 60_000), card: { ...a(now + 60_000).card, leaveVia: null } }), 'Leave by ~09:36');
  useLang('zh');
  assert.equal(leaveHead(a(now - 1_000)), t('Leave now'));
  assert.notEqual(t('Leave now'), 'Leave now');
  useLang('en');
});

test('stops nearest first, every stop once, at the distances the API works out', () => {
  for (const from of CAMPUS.stops.slice(0, 10)) {
    const near = P.stopsNear(from.lat, from.lon);
    assert.equal(near.length, CAMPUS.stops.length);
    assert.equal(new Set(near.map((x) => x.s.code)).size, CAMPUS.stops.length);
    assert.equal(near[0].d, 0, from.code);
    assert.ok(
      near.some((x) => x.s.code === from.code && x.d === 0),
      from.code,
    );
    for (let i = 1; i < near.length; i++) assert.ok(near[i].d >= near[i - 1].d);
    for (const { s, d } of near) assert.ok(Math.abs(d - haversineM(from.lat, from.lon, s.lat, s.lon)) < 1e-6);
  }
  const kr = CAMPUS.stops.find((s) => s.code === 'KR-MRT');
  assert.ok(kr);
  assert.equal(P.stopsNear(kr.lat + 0.0001, kr.lon)[0].s.code, 'KR-MRT');
});

test('a residence is found from its home stops, in any order, and only from exactly them', () => {
  assert.ok(CAMPUS.residences.length > 5);
  for (const r of CAMPUS.residences) {
    const found = P.residenceFor([...r.stops].reverse());
    assert.deepEqual([...found.stops].sort(), [...r.stops].sort(), r.name);
    const sharing = P.residencesByName().filter((x) => [...x.stops].sort().join() === [...r.stops].sort().join());
    assert.equal(found.code, sharing[0].code, r.name);
  }
  assert.equal(P.residenceFor(['PGP', 'PGPR']).code, 'PGP');
  assert.equal(P.residenceFor(['PGP']).code, 'KEVII');
  assert.equal(P.residenceFor(['PGPR']), null);
  assert.equal(P.residenceFor(['UTOWN']).code, 'UTR');
  assert.equal(P.residenceFor(['BIZ2', 'HSSML-OPP']).code, 'KRH');
  assert.equal(P.residenceFor([]), null);
  assert.equal(P.residenceFor(['NOT-A-STOP']), null);
  assert.equal(P.residenceFor([...CAMPUS.residences[0].stops, 'COM3']), null);
});

test('a favourite is called what was picked, keyed from its name, one per place', () => {
  const p = { places: [] };
  assert.equal(P.withPlace(p, 'KR-MRT', 'KR MRT'), null);
  assert.deepEqual(p.places, [{ key: 'kr-mrt', label: 'KR MRT', to: 'KR-MRT' }]);
  assert.deepEqual(P.withPlace(p, 'KR-MRT', 'Kent Ridge'), p.places[0]);
  assert.equal(p.places.length, 1);
  P.withPlace(p, 'COM3', 'School of Computing, Building COM3 and more');
  assert.equal(p.places[1].label, 'School of Computing, Bui');
  assert.equal(p.places[1].key, 'school-of-computing-bui');
  P.withPlace(p, 'COM1', 'KR MRT');
  assert.match(p.places[2].key, /^kr-mrt-\d\d$/);
  assert.notEqual(p.places[2].key, p.places[0].key);
  P.withPlace(p, 'UTOWN', '大学城');
  assert.equal(p.places[3].key, 'place');
  P.withPlace(p, 'YIH', `${'x'.repeat(23)}\u{1f68b}`);
  assert.equal(p.places[4].label, 'x'.repeat(23), 'a character the cut goes through is left out');
  assert.equal(new Set(p.places.map((x) => x.key)).size, p.places.length);
});

test("a reload while a save is on its way keeps the change, not the server's copy from before it", async () => {
  const realFetch = globalThis.fetch;
  let answerSave;
  globalThis.fetch = async (url, init) => {
    if (init?.method === 'PUT')
      return new Promise((ok) => (answerSave = () => ok(new Response(init.body, { headers: { 'content-type': 'application/json' } }))));
    return new Response(JSON.stringify({ walkPace: 'normal' }), { headers: { 'content-type': 'application/json' } });
  };
  dropTimers();
  try {
    P.profile.set({ walkPace: 'normal' });
    P.toastText.set(null);
    P.edit((p) => (p.walkPace = 'fast'));
    tick(400);
    for (let i = 0; i < 50 && !answerSave; i++) await new Promise((ok) => setImmediate(ok));
    await P.reloadProfile();
    assert.equal(P.profile.get().walkPace, 'fast');
    answerSave();
    for (let i = 0; i < 50 && P.toastText.get()?.text !== 'Saved'; i++) await new Promise((ok) => setImmediate(ok));
    assert.equal(P.profile.get().walkPace, 'fast');
    await P.reloadProfile();
    assert.equal(P.profile.get().walkPace, 'normal', 'once it has landed, a reload reads the server again');
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('an edit made while a saveNow is on its way is kept, with the saved change on it too', async () => {
  const realFetch = globalThis.fetch;
  let answerSave;
  const bodies = [];
  globalThis.fetch = async (url, init) => {
    if (init?.method !== 'PUT') return new Response(JSON.stringify({ walkPace: 'normal', clock: '24' }), { headers: { etag: '"1"' } });
    bodies.push(JSON.parse(init.body));
    if (!answerSave)
      return new Promise((ok) => (answerSave = () => ok(new Response(init.body, { headers: { 'content-type': 'application/json' } }))));
    return new Response(init.body, { headers: { 'content-type': 'application/json' } });
  };
  dropTimers();
  try {
    await P.loadProfile();
    P.toastText.set(null);
    const saving = P.saveNow((p) => (p.clock = '12'));
    for (let i = 0; i < 50 && !answerSave; i++) await new Promise((ok) => setImmediate(ok));
    P.edit((p) => (p.walkPace = 'fast'));
    answerSave();
    await saving;
    assert.deepEqual(P.profile.get(), { walkPace: 'fast', clock: '12' }, 'the newer edit, not the reply from before it');
    tick(400);
    for (let i = 0; i < 50 && bodies.length < 2; i++) await new Promise((ok) => setImmediate(ok));
    assert.deepEqual(bodies[1], { walkPace: 'fast', clock: '12' });
  } finally {
    globalThis.fetch = realFetch;
  }
});

function fakeServer(doc) {
  const s = { doc, version: 1, puts: [], held: null };
  const reply = (body, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', etag: `"${s.version}"` } });
  s.hold = () => {
    let release;
    s.held = new Promise((ok) => (release = ok));
    return () => {
      s.held = null;
      release();
    };
  };
  s.elsewhere = (change) => {
    s.doc = structuredClone(s.doc);
    change(s.doc);
    s.version++;
  };
  s.fetch = async (url, init = {}) => {
    const method = init.method ?? 'GET';
    if (url === '/api/me/profile' && method === 'GET') return reply(s.doc);
    if (url === '/api/me/profile' && method === 'PUT') {
      const put = { body: JSON.parse(init.body), ifMatch: init.headers['if-match'] ?? null };
      s.puts.push(put);
      if (s.held) await s.held;
      if (put.ifMatch && put.ifMatch !== `"${s.version}"`)
        return new Response(JSON.stringify({ error: 'your settings were changed on another device; try again' }), { status: 412 });
      s.doc = put.body;
      s.version++;
      return reply(s.doc);
    }
    if (s.route) return s.route(url, init, reply);
    return new Response('{"error":"not found"}', { status: 404 });
  };
  return s;
}

async function until(done) {
  for (let i = 0; i < 200 && !done(); i++) await new Promise((ok) => setImmediate(ok));
  assert.ok(done(), 'waited too long');
}

async function withServer(doc, body) {
  const realFetch = globalThis.fetch;
  const server = fakeServer(doc);
  globalThis.fetch = server.fetch;
  dropTimers();
  try {
    await P.loadProfile();
    P.toastText.set(null);
    await body(server);
  } finally {
    tick(60_000);
    globalThis.fetch = realFetch;
  }
}

test('a save sends the version it was made on, and keeps what another device saved meanwhile (412, read again, the change made again)', async () => {
  await withServer({ walkPace: 'normal', clock: '24', places: [] }, async (server) => {
    server.elsewhere((p) => (p.clock = '12'));
    P.edit((p) => (p.walkPace = 'fast'));
    await until(() => server.puts.length === 2 && P.toastText.get()?.text === 'Saved');
    assert.equal(server.puts[0].ifMatch, '"1"');
    assert.deepEqual(server.puts[0].body.clock, '24', 'the first try is on the copy this page had');
    assert.equal(server.puts[1].ifMatch, '"2"');
    assert.deepEqual(server.doc, { walkPace: 'fast', clock: '12', places: [] });
    assert.deepEqual(P.profile.get(), server.doc);
  });
});

test('one save at a time: a change made while one is on its way goes next, on the version it saved', async () => {
  await withServer({ walkPace: 'normal', clock: '24' }, async (server) => {
    const release = server.hold();
    P.edit((p) => (p.walkPace = 'fast'));
    tick(400);
    await until(() => server.puts.length === 1);
    P.edit((p) => (p.clock = '12'));
    tick(400);
    for (let i = 0; i < 20; i++) await new Promise((ok) => setImmediate(ok));
    assert.equal(server.puts.length, 1, 'not sent while the first is on its way');
    assert.deepEqual(P.profile.get(), { walkPace: 'fast', clock: '12' });
    release();
    await until(() => server.puts.length === 2 && server.version === 3);
    assert.equal(server.puts[1].ifMatch, '"2"');
    assert.deepEqual(server.doc, { walkPace: 'fast', clock: '12' });
    await until(() => P.toastText.get()?.text === 'Saved' && P.profile.get().clock === '12');
    assert.deepEqual(P.profile.get(), { walkPace: 'fast', clock: '12' });
  });
});

test("setup's saveNow saves only its change on the server's copy, and answers once it has landed", async () => {
  await withServer({ clock: 'auto', seen: [] }, async (server) => {
    server.elsewhere((p) => (p.seen = ['tips']));
    const saved = await P.saveNow((p) => (p.seen = [...new Set([...(p.seen ?? []), 'onboarding'])]));
    assert.deepEqual(saved, { clock: 'auto', seen: ['tips', 'onboarding'] });
    assert.deepEqual(server.doc, saved);
    assert.equal(server.puts.at(-1).ifMatch, '"2"');
    assert.equal(P.toastText.get(), null);
  });
});

test("a save refused again and again gives up, and the profile shown is the server's", async () => {
  await withServer({ clock: '24' }, async (server) => {
    const realFetch = server.fetch;
    globalThis.fetch = async (url, init = {}) => {
      if (init.method === 'PUT') server.elsewhere(() => {});
      return realFetch(url, init);
    };
    await assert.rejects(
      P.saveNow((p) => (p.clock = '12')),
      { status: 412 },
    );
    assert.equal(server.puts.length, 3);
    assert.equal(server.doc.clock, '24');
    assert.equal(P.profile.get().clock, '24', 'not shown as saved');
  });
});

test('a save without a version (an older page state) is still sent, and the server takes it as before', async () => {
  await withServer({ clock: '24' }, async (server) => {
    const realFetch = server.fetch;
    globalThis.fetch = async (url, init) => {
      const res = await realFetch(url, init);
      return new Response(await res.text(), { status: res.status });
    };
    await P.loadProfile();
    await P.saveNow((p) => (p.clock = '12'));
    assert.equal(server.puts.at(-1).ifMatch, null);
    assert.equal(server.doc.clock, '12');
  });
});

test('a favourite added and taken off before the save is gone once it saves (its key is the same each time the change is made)', async () => {
  await withServer({ places: [{ key: 'kr-mrt', label: 'KR MRT', to: 'KR-MRT' }] }, async (server) => {
    const keep = {};
    P.edit((p) => P.withPlace(p, 'COM3', 'KR MRT', keep));
    const added = P.profile.get().places[1].key;
    assert.match(added, /^kr-mrt-\d\d$/);
    P.edit((p) => P.withoutPlace(p, added));
    await until(() => server.puts.length === 2 && P.toastText.get()?.text === 'Saved');
    assert.deepEqual(server.doc.places, [{ key: 'kr-mrt', label: 'KR MRT', to: 'KR-MRT' }]);
  });
  const keep = {};
  const a = { places: [{ key: 'x', label: 'X', to: 'A' }] };
  P.withPlace(a, 'B', 'X', keep);
  for (let i = 0; i < 20; i++) {
    const b = { places: [{ key: 'x', label: 'X', to: 'A' }] };
    P.withPlace(b, 'B', 'X', keep);
    assert.equal(b.places[1].key, a.places[1].key);
  }
});

const later = async () => {
  for (let i = 0; i < 20; i++) await new Promise((ok) => setImmediate(ok));
};

test('ten quick taps make two saves, the last value wins, and "Saved" is said once, for 2 s', async () => {
  await withServer({ walkPace: 'normal', n: 0 }, async (server) => {
    const said = [];
    const stop = P.toastText.subscribe((x) => x && said.push(x.text));
    const release = server.hold();
    for (let n = 1; n <= 10; n++) {
      P.edit((p) => (p.n = n));
      tick(30);
    }
    assert.equal(server.puts.length, 1, 'the first tap goes at once');
    release();
    await until(() => server.puts.length === 2 && P.toastText.get());
    await later();
    assert.deepEqual([server.puts.length, server.doc.n, P.profile.get().n], [2, 10, 10]);
    assert.deepEqual(said, ['Saved']);
    tick(1_900);
    assert.equal(P.toastText.get().text, 'Saved');
    tick(200);
    assert.equal(P.toastText.get(), null);
    stop?.();
  });
});

test('typing or stepping makes one save, 400 ms after the last change', async () => {
  await withServer({ gapHours: 2 }, async (server) => {
    for (const v of [2.5, 3, 3.5]) {
      P.edit((p) => (p.gapHours = v), { run: true });
      tick(300);
    }
    assert.equal(server.puts.length, 0);
    tick(100);
    await until(() => server.doc.gapHours === 3.5);
    assert.equal(server.puts.length, 1);
  });
});

for (const [how, leave] of [
  ['its field is left', () => document.dispatchEvent(new document.defaultView.Event('focusout'))],
  ['the page is hidden', () => document.dispatchEvent(new document.defaultView.Event('visibilitychange'))],
])
  test(`a run is saved at once when ${how}`, async (t) => {
    if (how === 'the page is hidden') t.mock.getter(document, 'visibilityState', () => 'hidden');
    await withServer({ gapHours: 2 }, async (server) => {
      P.edit((p) => (p.gapHours = 3), { run: true });
      leave();
      await until(() => server.doc.gapHours === 3);
      tick(400);
      await later();
      assert.equal(server.puts.length, 1, 'and not again');
    });
  });

test('"Saving…" after a second with no reply, until the reply', async () => {
  await withServer({ walkPace: 'normal' }, async (server) => {
    const release = server.hold();
    P.edit((p) => (p.walkPace = 'fast'));
    tick(999);
    assert.equal(P.toastText.get(), null);
    tick(1);
    assert.equal(P.toastText.get().text, 'Saving…');
    tick(30_000);
    assert.equal(P.toastText.get().text, 'Saving…');
    release();
    await until(() => P.toastText.get()?.text === 'Saved');
  });
});

test('"Saving…" goes when the last save fails, though what failed says so itself', async () => {
  await withServer({ walkPace: 'normal', places: [] }, async (server) => {
    const real = globalThis.fetch;
    const release = server.hold();
    P.edit((p) => (p.walkPace = 'fast'));
    tick(1_000);
    assert.equal(P.toastText.get().text, 'Saving…');
    const starred = P.saveNow((p) => P.withPlace(p, 'UTOWN', 'UTown')).catch((err) => err.message);
    globalThis.fetch = async () => new Response('{"error":"something broke"}', { status: 500 });
    release();
    assert.equal(await starred, 'Something broke.');
    assert.equal(P.toastText.get(), null);
    assert.equal(server.doc.walkPace, 'fast');
    globalThis.fetch = real;
  });
});

test('a message with an Undo stays through "Saving…" and "Saved"', async () => {
  await withServer({ places: [{ key: 'a', label: 'A', to: 'A' }] }, async (server) => {
    const release = server.hold();
    P.edit((p) => P.withoutPlace(p, 'a'));
    P.toast('A removed', { action: { label: 'Undo', run() {} } });
    tick(1_000);
    assert.equal(P.toastText.get().text, 'A removed');
    release();
    await until(() => !server.doc.places.length);
    await later();
    assert.equal(P.toastText.get().text, 'A removed');
  });
});

test('a failed save takes back only its own change, says so, and the later one is still sent', async () => {
  await withServer({ walkPace: 'normal', clock: '24' }, async (server) => {
    const real = globalThis.fetch;
    let fail = null;
    globalThis.fetch = (url, init) =>
      init?.method === 'PUT' && !fail
        ? new Promise((ok) => (fail = () => ok(new Response('{"error":"something broke"}', { status: 500 }))))
        : real(url, init);
    const said = [];
    const stop = P.toastText.subscribe((x) => x && said.push(x.text));
    const saved = P.saves.get();
    P.edit((p) => (p.walkPace = 'fast'));
    P.edit((p) => (p.clock = '12'));
    fail();
    await until(() => server.doc.clock === '12' && P.saves.get() > saved);
    assert.deepEqual(P.profile.get(), { walkPace: 'normal', clock: '12' });
    assert.deepEqual(said, ['Not saved. Something broke.'], 'the later save does not hide that the first was lost');
    tick(4_000);
    P.edit((p) => (p.walkPace = 'slow'));
    await until(() => server.doc.walkPace === 'slow' && said.includes('Saved'));
    assert.equal(P.toastText.get().text, 'Saved', 'four seconds on, a save says so again');
    stop?.();
  });
});

test('"Saving…" does not hide a "Not saved" either', async () => {
  await withServer({ walkPace: 'normal', clock: '24' }, async (server) => {
    const real = globalThis.fetch;
    let fail = null;
    globalThis.fetch = (url, init) =>
      init?.method === 'PUT' && !fail
        ? new Promise((ok) => (fail = () => ok(new Response('{"error":"something broke"}', { status: 500 }))))
        : real(url, init);
    const saved = P.saves.get();
    P.edit((p) => (p.walkPace = 'fast'));
    P.edit((p) => (p.clock = '12'));
    const release = server.hold();
    fail();
    await until(() => server.puts.length === 1);
    tick(1_000);
    assert.equal(P.toastText.get().text, 'Not saved. Something broke.');
    release();
    await until(() => server.doc.clock === '12' && P.saves.get() > saved);
    assert.equal(P.toastText.get().text, 'Not saved. Something broke.');
  });
});

test("the app's own edits and pins say nothing when saved, and say so when not", async () => {
  await withServer({ lang: 'auto', pinnedStops: [] }, async (server) => {
    P.edit((p) => (p.lang = 'en'), { quiet: true });
    await until(() => server.doc.lang === 'en');
    await P.togglePin('COM3');
    await until(() => server.doc.pinnedStops.length === 1);
    await later();
    assert.equal(P.toastText.get(), null);
    globalThis.fetch = async () => new Response('{"error":"something broke"}', { status: 500 });
    await P.togglePin('COM3');
    await until(() => P.toastText.get()?.error);
    assert.deepEqual(P.profile.get().pinnedStops, ['COM3'], 'the star goes back');
  });
});

function importRoute(server, trips, gate = null) {
  server.route = async (url, init, reply) => {
    if (url !== '/api/me/import') return new Response('{"error":"not found"}', { status: 404 });
    server.imports = (server.imports ?? 0) + 1;
    if (gate) await gate;
    server.doc = { ...server.doc, trips, share: JSON.parse(init.body).share };
    server.version++;
    return reply({ profile: server.doc, term: 'AY2026/27 Sem 1' });
  };
}

test('an import saves a change still waiting first, so the change is not lost under it', async () => {
  await withServer({ walkPace: 'normal', trips: [] }, async (server) => {
    importRoute(server, [{ day: 1, arriveByMin: 540, label: 'CS2030', to: 'COM3' }]);
    P.edit((p) => (p.walkPace = 'fast'));
    const r = await P.importTimetable('https://nusmods.com/timetable/sem-1/share?CS2030=LEC:1');
    assert.equal(r.profile.trips.length, 1);
    assert.equal(server.puts.length, 1, 'the change went before the import');
    assert.equal(server.doc.walkPace, 'fast');
    assert.equal(server.doc.trips.length, 1);
    assert.deepEqual(P.profile.get(), server.doc);
    tick(400);
    for (let i = 0; i < 20; i++) await new Promise((ok) => setImmediate(ok));
    assert.equal(server.puts.length, 1, 'nothing more to save');
  });
});

test("a change made while an import runs stays, on top of the import's answer, and is saved on its version", async () => {
  await withServer({ walkPace: 'normal', trips: [] }, async (server) => {
    let answer;
    importRoute(server, [{ day: 1, arriveByMin: 540, label: 'CS2030', to: 'COM3' }], new Promise((ok) => (answer = ok)));
    const importing = P.importTimetable('https://nusmods.com/timetable/sem-1/share?CS2030=LEC:1');
    await until(() => server.imports === 1);
    P.edit((p) => (p.walkPace = 'fast'));
    tick(400);
    for (let i = 0; i < 20; i++) await new Promise((ok) => setImmediate(ok));
    assert.equal(server.puts.length, 0, 'held until the import answers');
    answer();
    await importing;
    assert.equal(P.profile.get().walkPace, 'fast');
    assert.equal(P.profile.get().trips.length, 1);
    await until(() => server.puts.length === 1 && P.toastText.get()?.text === 'Saved');
    assert.equal(server.puts[0].ifMatch, '"2"');
    assert.deepEqual(server.doc, { walkPace: 'fast', trips: P.profile.get().trips, share: P.profile.get().share });
    assert.deepEqual(P.profile.get(), server.doc);
  });
});

test('a failed import keeps the changes made while it ran, and saves them', async () => {
  await withServer({ walkPace: 'normal', trips: [] }, async (server) => {
    let answer;
    const gate = new Promise((ok) => (answer = ok));
    server.route = async () => {
      server.imports = 1;
      await gate;
      return new Response(JSON.stringify({ error: 'not a valid NUSMods share link' }), { status: 400 });
    };
    const importing = P.importTimetable('nope');
    await until(() => server.imports === 1);
    P.edit((p) => (p.walkPace = 'fast'));
    tick(400);
    answer();
    await assert.rejects(importing, { status: 400 });
    await until(() => server.puts.length === 1 && server.doc.walkPace === 'fast');
    assert.deepEqual(server.doc.trips, []);
  });
});

test('on the bus the arrival is said once, in the line under the headline, not again in a pill', () => {
  for (const a of [riding, ridingZh]) {
    assert.ok(a.card.ride && a.timing.text, 'the fixture is a ride with a timing');
    assert.equal(showsTiming(a), false);
    assert.equal(showsTiming({ ...a, detail: 'Off at UTown' }), false);
  }
  const off = { ...riding, card: { ...riding.card, ride: null }, detail: 'Off at UTown' };
  assert.equal(showsTiming(off), true);
  assert.equal(showsTiming({ ...off, detail: `Off at UTown · ${riding.timing.text.toLowerCase()}` }), false);
  assert.equal(showsTiming({ ...off, timing: { status: 'late' } }), false);
});
