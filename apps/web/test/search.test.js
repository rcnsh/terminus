import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { web } from './_web.mjs';

const { busesTabIndex, grouped, placeNamed, rank, results, samePlace, score } = await web('account/search.js');

const FIXTURE = JSON.parse(fs.readFileSync(new URL('../../../fixtures/search.json', import.meta.url), 'utf8'));
const ids = (list) => list.map((d) => `${d.kind}:${d.code}`);
const rows = (groups) => groups.flatMap((g) => g.rows);

const LT27 = { code: 'LT27', label: 'Lecture Theatre 27', stopCode: 'LT27', kind: 'building', walkM: 40 };

test('score ladder: exact, starts with, word, contains', () => {
  assert.equal(score(LT27, 'lt27'), 0);
  assert.equal(score(LT27, 'lectu'), 1);
  assert.equal(score(LT27, 'theatre'), 2);
  assert.equal(score(LT27, 'eatr'), 3);
  assert.equal(score(LT27, 'zzz'), -1);
});

test('the box lists each kind once: groups in the order of their best result, rank order inside', () => {
  const index = [
    { code: 'COM3', label: 'COM 3', stopCode: 'COM3', kind: 'stop' },
    { code: 'COM1', label: 'COM1', stopCode: 'COM3', kind: 'building' },
    { code: 'OPP-COM', label: 'Opp COM', stopCode: 'OPP-COM', kind: 'stop' },
    { code: 'COM2', label: 'Computing 2', stopCode: 'COM3', kind: 'building' },
  ];
  const ranked = rank(index, 'com');
  assert.deepEqual(ids(ranked), ['stop:COM3', 'building:COM1', 'building:COM2', 'stop:OPP-COM']);
  assert.deepEqual(ids(rows(grouped(ranked))), ['stop:COM3', 'stop:OPP-COM', 'building:COM1', 'building:COM2']);
  const mixed = [
    { kind: 'building', code: 'A' },
    { kind: 'stop', code: 'B' },
    { kind: 'shop', code: 'C' },
    { kind: 'building', code: 'D' },
    { kind: 'cafe', code: 'E' },
    { kind: 'toString', code: 'F' },
  ];
  assert.deepEqual(ids(rows(grouped(mixed))), ['building:A', 'building:D', 'stop:B', 'shop:C', 'cafe:E', 'toString:F']);
  const pinned = [{ code: 'T1', label: 'COM2 (CS2030)', stopCode: 'COM3', kind: 'timetable' }];
  const got = ids(rows(grouped(results('com', { source: () => index, suggestions: () => [], pinned: () => pinned }))));
  assert.deepEqual(got, ['timetable:T1', 'stop:COM3', 'stop:OPP-COM', 'building:COM1', 'building:COM2']);
});

test('a pinned timetable row hides only the stop or food court it is, not a building with the same code', () => {
  const index = [
    { code: 'COM3', label: 'COM3', stopCode: 'COM3', kind: 'stop' },
    { code: 'COM3', label: 'COM3', stopCode: 'COM3', kind: 'building' },
    { code: 'TECHNO', label: 'Techno Edge', stops: ['COM3'], kind: 'landmark' },
  ];
  const row = { code: 'COM3', label: 'COM3', stopCode: 'COM3', kind: 'timetable', detail: 'CS2030' };
  const got = ids(results('com3', { source: () => index, suggestions: () => [], pinned: () => [row] }));
  assert.deepEqual(got, ['timetable:COM3', 'building:COM3']);
  const food = { code: 'TECHNO', label: 'Techno Edge', stopCode: 'TECHNO', kind: 'timetable' };
  assert.deepEqual(ids(results('techno', { source: () => index, suggestions: () => [], pinned: () => [food] })), ['timetable:TECHNO']);
  assert.ok(samePlace({ kind: 'stop', code: 'COM3' }, { kind: 'stop', code: 'COM3' }));
  assert.ok(!samePlace({ kind: 'stop', code: 'COM3' }, { kind: 'building', code: 'COM3' }));
  assert.ok(!samePlace({ kind: 'timetable', code: 'COM3' }, { kind: 'room', code: 'COM3' }));
});

test('fixtures/search.json: destinations, ranked as the fixture says', () => {
  const { index, queries, limit } = FIXTURE.destinations;
  assert.ok(queries.length > 20);
  for (const { q, expect } of queries) {
    const got = ids(rank(index, q));
    assert.ok(got.length <= limit, `"${q}": at most ${limit}`);
    assert.deepEqual(got, expect, `"${q}"`);
  }
});

test('fixtures/search.json: the headings over the results, and what each is called', () => {
  const { queries } = FIXTURE.headings;
  assert.ok(queries.length > 5);
  for (const { q, expect } of queries) {
    const got = grouped(rank(FIXTURE.destinations.index, q));
    assert.deepEqual(
      got.map((g) => [g.kind, ids(g.rows)]),
      expect,
      `"${q}"`,
    );
  }
  const names = (...kinds) => grouped(kinds.map((kind, i) => ({ kind, code: String(i) }))).map((g) => g.name);
  assert.deepEqual(names('building', 'stop', 'room'), ['Places', 'Stops']);
  assert.deepEqual(names('building', 'building', 'room', 'room'), ['Buildings', 'Rooms']);
  assert.deepEqual(names('building', 'building', 'building'), ['Buildings']);
  assert.deepEqual(names('landmark', 'service', 'shop'), ['Food & places', 'Services', 'Other places']);
});

test('fixtures/search.json: the Buses tab, its index from /campus and its results', () => {
  const { campus, index, queries, limit } = FIXTURE.busesTab;
  const built = busesTabIndex(campus);
  assert.deepEqual(ids(built), index);
  const services = built.filter((d) => d.kind === 'service');
  assert.ok(queries.some(({ q }) => !q.trim()));
  assert.ok(queries.some(({ expect }) => expect.length === limit));
  for (const { q, expect } of queries) {
    const got = ids(results(q, { source: () => built, suggestions: () => services }));
    if (q.trim()) assert.ok(got.length <= limit, `"${q}": at most ${limit}`);
    else assert.deepEqual(got, ids(services), `"${q}": every service`);
    assert.deepEqual(got, expect, `"${q}"`);
  }
});

test('the Buses tab index: services name where they run, stops keep their short name as an alias', () => {
  const built = busesTabIndex(FIXTURE.busesTab.campus);
  const k = built.find((d) => d.code === 'K');
  assert.equal(k.detail, "Prince George's Park to Kent Vale");
  assert.equal(built.find((d) => d.code === 'A1').detail, 'Loop from Kent Ridge Bus Terminal');
  assert.deepEqual(built.find((d) => d.kind === 'stop' && d.code === 'CLB').aliases, ['clb', 'library', 'central library', 'clb']);
  assert.deepEqual(busesTabIndex(null), []);
});

test('the fixture covers what the other apps need to get right', () => {
  const { index, queries } = FIXTURE.destinations;
  const kinds = new Set(index.map((d) => d.kind));
  for (const k of ['stop', 'landmark', 'building', 'room']) assert.ok(kinds.has(k), k);
  assert.ok(
    [...kinds].some((k) => !['timetable', 'place', 'class', 'service', 'stop', 'landmark', 'building', 'room'].includes(k)),
    'an unknown kind',
  );
  assert.ok(index.some((d) => d.code.includes('_')) && index.some((d) => d.code.includes('-')) && index.some((d) => / {2}/.test(d.label)));
  for (const q of [...queries, ...FIXTURE.busesTab.queries]) assert.ok(q.why, `"${q.q}" says why`);
});

test('an exact name is a code or a label first, then another code, then an alias that only one place has', () => {
  const index = [
    { code: 'FOOD', label: 'Frontier', stopCode: 'FOOD', kind: 'landmark', aliases: ['canteen'] },
    { code: 'Frontier', label: 'Frontier Room', stopCode: 'BIZ2', kind: 'room', aliases: ['lt50', 'canteen'] },
    { code: 'LT19', label: 'Lecture Theatre 19', stopCode: 'S17', kind: 'building', aliases: ['lecture theater 19', 'old-50'] },
    { code: 'LT50', label: 'Lecture Theatre 50', stopCode: 'UTOWN', kind: 'building', aliases: ['utsrc-lt50'], codes: ['OLD-50'] },
  ];
  const found = (name) => placeNamed(index, name)?.code;
  for (const [name, code] of [
    ['frontier', 'FOOD'],
    ['Lecture Theater 19', 'LT19'],
    [' lt50 ', 'LT50'],
    ['old-50', 'LT50'],
    ['UTSRC-LT50', 'LT50'],
    ['canteen', undefined],
    ['lecture', undefined],
    ['', undefined],
  ])
    assert.equal(found(name), code, name);
});
