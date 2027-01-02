import test from 'node:test';
import assert from 'node:assert/strict';
import roomsJson from '../data/rooms.json' with { type: 'json' };
import venuesJson from '../data/venues.json' with { type: 'json' };
import {
  parseShareUrl,
  resolveTrips,
  theatreOf,
  venueAt,
  venueBuilding,
  venueLabel,
  venueStops,
  venueToStop,
} from '../src/timetable/nusmods.ts';
import { GRAPH } from '../src/answer/graph.ts';
import { resolveTo } from '../src/answer/next.ts';
import { haversineM } from '../src/geo.ts';
import { termsForImport } from '../src/timetable/calendar.ts';

const SHARE = 'https://nusmods.com/timetable/sem-1/share?EC1101E=TUT:W11,LEC:2&MA1100=LEC:1&hidden=PC1101';

test('parseShareUrl expands short lesson codes and skips view state', () => {
  const s = parseShareUrl(SHARE);
  assert.equal(s.semester, 1);
  assert.deepEqual(s.selections.map((x) => `${x.module}/${x.lessonType}/${x.classNo}`).sort(), [
    'EC1101E/Lecture/2',
    'EC1101E/Tutorial/W11',
    'MA1100/Lecture/1',
  ]);
});

test('parseShareUrl reads special terms, and only takes NUSMods links', () => {
  assert.equal(parseShareUrl('https://nusmods.com/timetable/sem-2/share?CS1010=LEC:1').semester, 2);
  assert.equal(parseShareUrl('https://nusmods.com/timetable/st-i/share?CS1010=LEC:1').semester, 3);
  assert.equal(parseShareUrl('https://nusmods.com/timetable/st-ii/share?CS1010=LEC:1').semester, 4);
  for (const bad of [
    'javascript://nusmods.com/timetable/sem-1/share?CS1010=LEC:1',
    'https://evil.example/timetable/sem-1/share?CS1010=LEC:1',
    'http://nusmods.com/timetable/sem-1/share?CS1010=LEC:1',
  ]) {
    assert.throws(() => parseShareUrl(bad), bad);
  }
});

test('acadYear rolls at August (sem 1 starts then)', () => {
  assert.equal(termsForImport(1, Date.UTC(2026, 7, 28))[0].acadYear, '2026/2027', 'late August is a new AY');
  assert.equal(termsForImport(2, Date.UTC(2026, 2, 1))[0].acadYear, '2025/2026', 'March belongs to the AY that began last August');
});

function stubFetch(modules) {
  return async (u) => {
    const m = /modules\/([^.]+)\.json/.exec(String(u));
    const mod = m && modules[m[1]];
    if (!mod) return new Response('not found', { status: 404 });
    return Response.json(mod);
  };
}

const MODULES = {
  EC1101E: {
    semesterData: [
      {
        semester: 1,
        timetable: [
          { lessonType: 'Lecture', classNo: '2', day: 'Tuesday', startTime: '1600', endTime: '1800', venue: 'LT27' },
          { lessonType: 'Tutorial', classNo: 'W11', day: 'Wednesday', startTime: '1300', endTime: '1400', venue: 'COM3-0120' },
          { lessonType: 'Lecture', classNo: '1', day: 'Monday', startTime: '0900', endTime: '1100', venue: 'LT27' },
        ],
      },
    ],
  },
  MA1100: {
    semesterData: [
      {
        semester: 1,
        timetable: [{ lessonType: 'Lecture', classNo: '1', day: 'Monday', startTime: '0800', endTime: '1000', venue: 'UTOWN' }],
      },
    ],
  },
};

test('resolveTrips turns selections into destination trips, ignoring unselected classes', async () => {
  const share = parseShareUrl(SHARE);
  const { trips, unresolved } = await resolveTrips(share, Date.UTC(2026, 7, 28), stubFetch(MODULES));
  assert.equal(unresolved.length, 0);

  assert.equal(trips.length, 3, 'one trip per selected lesson, none for the unselected one');
  assert.ok(!trips.some((t) => t.day === 1 && t.arriveByMin === 540), 'unselected 09:00 Mon class leaked in');

  const tue = trips.find((t) => t.day === 2);
  assert.equal(tue.arriveByMin, 16 * 60);
  assert.equal(tue.to, 'LT27');
  assert.match(tue.label, /EC1101E/);
});

test('an imported class is called by its building, or by its room when the code starts with none', async () => {
  const rows = ['COM3-01-20', 'I4-01-02', 'com1-0212', 'WT-Lab', 'Y-PerfHall', 'UT-AUD1'];
  const day = (venue, i) => ({ lessonType: 'Lecture', classNo: '1', day: 'Monday', startTime: `1${i}00`, endTime: `1${i}30`, venue });
  const mods = { GEA1000: { semesterData: [{ semester: 1, timetable: rows.map(day) }] } };
  const share = parseShareUrl('https://nusmods.com/timetable/sem-1/share?GEA1000=LEC:1');
  const { trips } = await resolveTrips(share, Date.UTC(2026, 7, 28), stubFetch(mods));
  assert.deepEqual(
    trips.map((t) => t.label),
    ['COM3', 'i4', 'COM1', 'WT', 'West Core - Performance Hall', 'UTown Auditorium 1'].map((place) => `GEA1000 @ ${place}`),
  );
});

test('a stale share link (class no longer offered) is skipped, not fatal', async () => {
  const share = parseShareUrl('https://nusmods.com/timetable/sem-1/share?MA1100=TUT:GONE');
  const { trips } = await resolveTrips(share, Date.UTC(2026, 7, 28), stubFetch(MODULES));
  assert.equal(trips.length, 0, 'no crash, just nothing resolved');
});

test('Duke-NUS rooms are outside the shuttle network, distinct from online and unconfirmed hybrid classes', async () => {
  const mods = {
    GEA1000: {
      semesterData: [
        {
          semester: 1,
          timetable: [
            { lessonType: 'Tutorial', classNo: '1', day: 'Monday', startTime: '1000', endTime: '1200', venue: 'E-Learn_C' },
            { lessonType: 'Tutorial', classNo: '1', day: 'Tuesday', startTime: '1000', endTime: '1200', venue: '' },
            ...['DUKENUS', 'DUKE-04-18', 'DUKE-3-14A', 'duke05-11a', 'DUKE-07-7C', 'DUKE-02-11', 'E-Hybrid_A', 'DUKETOWN'].map((venue) => ({
              lessonType: 'Tutorial',
              classNo: '1',
              day: 'Friday',
              startTime: '1000',
              endTime: '1200',
              venue,
            })),
          ],
        },
      ],
    },
  };
  const r = await resolveTrips(
    parseShareUrl('https://nusmods.com/timetable/sem-1/share?GEA1000=TUT:1'),
    Date.UTC(2026, 7, 28),
    stubFetch(mods),
  );
  assert.deepEqual(r.listOnly, [
    { kind: 'online', module: 'GEA1000', day: 1, arriveByMin: 600, endMin: 720 },
    { kind: 'venueTba', module: 'GEA1000', day: 2, arriveByMin: 600, endMin: 720 },
  ]);
  assert.equal(r.trips.length, 0);
  assert.equal(r.outsideNetwork, 6);
  assert.deepEqual(
    r.unresolved.map((x) => x.venue),
    ['E-Hybrid_A', 'DUKETOWN'],
  );
  assert.equal(venueToStop('DUKENUS'), null);
});

test('a venue is online or TBA only in the words NUSMods uses, and any other unknown one needs a stop', async () => {
  const kindOf = async (venue) => {
    const row = { lessonType: 'Tutorial', classNo: '1', day: 'Monday', startTime: '1000', endTime: '1200', venue };
    const share = parseShareUrl('https://nusmods.com/timetable/sem-1/share?GEA1000=TUT:1');
    const mods = { GEA1000: { semesterData: [{ semester: 1, timetable: [row] }] } };
    const r = await resolveTrips(share, Date.UTC(2026, 7, 28), stubFetch(mods));
    return r.listOnly[0]?.kind ?? (r.unresolved.length ? 'stop' : 'trip');
  };
  const kinds = {
    online: ['E-Learn_A', 'E-Learn_C', 'e-learn_b', 'ONLINE', 'Zoom'],
    venueTba: ['', '  ', undefined, null, 'TBA', 'tba'],
    stop: ['E-Hybrid_A', 'E-Hybrid_D', 'VIRTUAL-1', 'NOWHERE-01'],
    trip: ['COM3-0120', 'LT19'],
  };
  for (const [kind, venues] of Object.entries(kinds)) for (const venue of venues) assert.equal(await kindOf(venue), kind, String(venue));
});

test('teaching rooms use their campus stops, including the new UTown and Bukit Timah room codes', () => {
  for (const [stop, rooms] of Object.entries({
    UTOWN: ['EC-02-18', 'AC-SR1A/1B', 'AC-SR5', 'TC-TR3', 'WC-01-13'],
    S17: ['CQT/S15-06-16', 'CQT/SR0514'],
    LT27: ['MSL-04-06', 'MSL-01-02'],
    OTH: ['LKY_SR2-1', 'LKY_SR3-5', 'BB_CR3-5', 'BB_SR3-1', 'SPPB_LT', 'LKY_TB10SR'],
  }))
    for (const room of rooms) assert.equal(venueToStop(room)?.stop, stop, room);
});

test('a sem-1 link in July reads next academic year, and falls back when NUSMods has none yet', async () => {
  const seen = [];
  const f = async (u) => {
    seen.push(String(u));
    return String(u).includes('2025-2026') ? Response.json(MODULES.MA1100) : new Response('nf', { status: 404 });
  };
  const r = await resolveTrips(parseShareUrl('https://nusmods.com/timetable/sem-1/share?MA1100=LEC:1'), Date.UTC(2026, 6, 1), f);
  assert.match(seen[0], /2026-2027/, 'tries the coming year first');
  assert.deepEqual(r.term, { acadYear: '2025/2026', semester: 1 });
  assert.equal(r.trips.length, 1);
});

test('a network failure is reported per module, never thrown', async () => {
  const f = async () => {
    throw new TypeError('network down');
  };
  const r = await resolveTrips(parseShareUrl(SHARE), Date.UTC(2026, 7, 28), f);
  assert.deepEqual(r.failed.sort(), ['EC1101E', 'MA1100']);
});

test('venueAt: the room itself from the room map, else its building, else nothing', () => {
  const lt11 = venueAt('LT11');
  assert.ok(lt11 && Math.abs(lt11.lat - 1.29546) < 1e-5 && Math.abs(lt11.lon - 103.7714) < 1e-5);
  assert.deepEqual(venueAt('lt11 '), lt11, 'case and spaces do not matter');
  const room = venueAt('AS1-0201');
  const building = venueAt('AS1');
  assert.ok(room && building);
  assert.notDeepEqual(room, building, "a room has its own point, not its building's mean");
  assert.deepEqual(venueAt('COM3-01-19'), venueAt('COM3'));
  assert.ok(venueAt('COM3'));
  assert.equal(venueAt('NOT-A-PLACE'), null);
});

test('every code in the venue and room tables finds its own entry, however it is typed', () => {
  const routed = Object.fromEntries(
    ['LT50', 'LT51', 'LT52', 'LT53'].flatMap((t) => [t, `UTSRC-${t}`].map((code) => [code, roomsJson.rooms[`UTSRC-${t}`]])),
  );
  for (const code of Object.keys(venuesJson.venues))
    for (const typed of [code, code.toUpperCase(), ` ${code.toLowerCase()} `]) {
      const v = routed[code] ?? venuesJson.venues[code];
      assert.deepEqual(venueToStop(typed), { stop: v.stop, m: v.m }, typed);
      assert.deepEqual(venueStops(typed).walkM, v.stops ?? { [v.stop]: v.m }, typed);
      if (!code.includes('-')) assert.equal(venueBuilding(typed), code, typed);
    }
  for (const [code, r] of Object.entries(roomsJson.rooms))
    if (r.lat !== undefined) assert.deepEqual(venueAt(code), { lat: r.lat, lon: r.lon }, code);
  assert.equal(venueToStop('WT-Lab').stop, 'IT');
  assert.equal(roomsJson.rooms['WT-Lab'].stop, 'IT', 'the destination search agrees');
});

test('LT50 to LT53 take the position and routed walk of the room they are, under either code, and keep their name', () => {
  for (const theatre of ['LT50', 'LT51', 'LT52', 'LT53']) {
    const { stop, m, lat, lon } = roomsJson.rooms[`UTSRC-${theatre}`];
    const { lat: stopLat, lon: stopLon } = GRAPH.stops.find((s) => s.code === stop);
    assert.ok(m > haversineM(lat, lon, stopLat, stopLon) * 1.1, `${theatre}: ${m} m is a path, not a straight line`);
    for (const code of [theatre, `UTSRC-${theatre}`]) {
      assert.deepEqual(venueStops(code), { to: stop, also: [], walkM: { [stop]: m } }, code);
      assert.deepEqual(venueToStop(code), { stop, m }, code);
      assert.deepEqual(venueAt(code), { lat, lon }, code);
    }
    assert.deepEqual(resolveTo(theatre), { to: 'UTOWN', label: theatre, venue: theatre });
  }
  assert.equal(theatreOf('Y-LT1', roomsJson.rooms['Y-LT1'].name), null, 'the theatre at Saga is not LT1');
  assert.equal(theatreOf('SR_LT19', roomsJson.rooms.SR_LT19.name), null);
  assert.notDeepEqual(venueAt('Y-LT1'), venueAt('LT1'));
});

test('a destination is called by its building, or by the room’s own name when its code starts with none', () => {
  for (const [code, label] of [
    ['COM1-0212', 'COM1'],
    ['com3', 'COM3'],
    ['I4-01-02', 'i4'],
    ['EHCOM', 'EHCom'],
    ['Y-PERFHALL', 'West Core - Performance Hall'],
    ['UT-AUD1', 'UTown Auditorium 1'],
    ['TP-SR2', 'TP-SR2'],
  ])
    assert.equal(venueLabel(code), label);
  assert.equal(resolveTo('Y-PerfHall').label, 'West Core - Performance Hall');
  for (const typed of ['i4-01-02', 'I4-01-02']) assert.equal(resolveTo(typed).label, 'i4');
  for (const code of Object.keys(roomsJson.rooms)) {
    const label = venueLabel(code);
    assert.ok(label.length > 1 && `At ${label}`.length <= 40, `${code}: ${label}`);
  }
});
