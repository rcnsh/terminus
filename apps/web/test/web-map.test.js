import test from 'node:test';
import assert from 'node:assert/strict';

import { buildCampusMap, shapeFor } from '../../api/src/map/campus.ts';
import { placeBuses, pointAlong } from '../../api/src/map/buses.ts';
import { GRAPH } from '../../api/src/answer/graph.ts';
import { haversineM } from '../../api/src/geo.ts';

import { web } from './_web.mjs';

const { aheadBy, busesWaitMs, campusBounds, pathOf, pointAt, positionAt, slideMs } = await web('app/map.js');

const CAMPUS = buildCampusMap(GRAPH);
const SERVICES = Object.keys(GRAPH.routes).filter((svc) => shapeFor(svc, GRAPH.routes[svc]));
const pathFor = (svc) => pathOf(CAMPUS.routes[svc].line, CAMPUS.routes[svc].loop);

test('every service has a road shape to slide along', () => {
  assert.deepEqual(SERVICES.sort(), Object.keys(GRAPH.routes).sort());
});

test('metres along a line are the API’s metres: the same point within 1 m all the way along', () => {
  for (const svc of SERVICES) {
    const shape = shapeFor(svc, GRAPH.routes[svc]);
    const path = pathFor(svc);
    const api = pointAlong(shape, Infinity).along;
    assert.ok(Math.abs(path.total - api) < 1, `${svc}: ${path.total} m on the map, ${api} m in the API`);
    for (let m = 0; m <= path.total; m += 25) {
      const a = pointAt(path, m);
      const b = pointAlong(shape, m);
      assert.ok(haversineM(a.lat, a.lon, b.lat, b.lon) < 1, `${svc} at ${m} m`);
    }
  }
});

async function drive(svc) {
  const shape = shapeFor(svc, GRAPH.routes[svc]);
  const total = pointAlong(shape, Infinity).along;
  const laps = GRAPH.loops[svc] ? 1.5 : 1;
  const shown = [];
  let tracks = {};
  for (let m = 0, now = 0; m <= total * laps; m += 120, now += 15_000) {
    const p = pointAlong(shape, m % total);
    const raw = [{ plate: 'PX1', lat: p.lat, lon: p.lon, heading: p.bearing, speed: 30, crowd: null }];
    const placed = await placeBuses(GRAPH, svc, raw, now, tracks, shape);
    tracks = placed.tracks;
    assert.equal(placed.buses.length, 1, `${svc}: placed at ${m} m`);
    shown.push({ ...placed.buses[0], offset: [0, 0] });
  }
  return shown;
}

test('A1 slides on past KRB, round its loop, rather than jumping back to the start', async () => {
  const path = pathFor('A1');
  const shown = await drive('A1');
  const i = shown.findIndex((b, k) => k > 0 && b.along < shown[k - 1].along);
  assert.ok(i > 0, 'the bus never came round to the start');
  const d = aheadBy(path, shown[i - 1], shown[i]);
  assert.ok(d != null && d > 0 && d < path.total / 2, `from ${shown[i - 1].along} m to ${shown[i].along} m: ${d}`);
  const g = { from: shown[i - 1], to: shown[i], start: 0, path, d, ms: slideMs(d) };
  const mid = positionAt(g, g.ms / 2);
  assert.ok(mid.along >= 0 && mid.along < path.total);
});

test('on every line a bus never slides backwards, never jumps between stops it drove past, and slides for 1 to 4 s', async () => {
  for (const svc of SERVICES) {
    const path = pathFor(svc);
    const shown = await drive(svc);
    for (let k = 1; k < shown.length; k++) {
      const [f, b] = [shown[k - 1], shown[k]];
      const d = aheadBy(path, f, b);
      const on = GRAPH.loops[svc] ? (((b.along - f.along) % path.total) + path.total) % path.total : b.along - f.along;
      if (on > 0 && on <= 1_500)
        assert.ok(d != null && Math.abs(d - on) < 0.01, `${svc}: ${f.along} m to ${b.along} m slides ${d}, not ${on}`);
      else assert.equal(d, null, `${svc}: ${f.along} m to ${b.along} m`);
      if (d == null) continue;
      const ms = slideMs(d);
      assert.ok(ms >= 1_000 && ms <= 4_000, `${svc}: ${d} m takes ${ms} ms`);
      const g = { from: f, to: b, start: 0, path, d, ms };
      let was = 0;
      for (let t = 0; t <= ms; t += ms / 20) {
        const p = positionAt(g, t);
        const gone = ((((p.along - f.along + path.total / 2) % path.total) + path.total) % path.total) - path.total / 2;
        assert.ok(gone + 0.01 >= was && gone <= d + 0.01, `${svc}: from ${f.along} m to ${b.along} m, back at ${t} ms`);
        was = Math.min(gone, d);
      }
      assert.equal(positionAt(g, ms), b);
    }
  }
});

test('a slide takes 1 s for a short hop, 100 m a second, and 4 s at most', () => {
  assert.equal(slideMs(1), 1_000);
  assert.equal(slideMs(250), 2_500);
  assert.equal(slideMs(1_500), 4_000);
});

test('on a one-way line, a bus back at the start jumps; it does not slide on round', () => {
  const path = pathFor('K');
  assert.equal(path.loop, false);
  assert.equal(aheadBy(path, { along: path.total - 10 }, { along: 10 }), null);
});

test('failed polls for the buses back off from 5 s to a minute, never before the server says', () => {
  assert.deepEqual(
    [0, 1, 2, 3, 4, 9].map((n) => busesWaitMs(n)),
    [5_000, 10_000, 20_000, 40_000, 60_000, 60_000],
  );
  assert.equal(busesWaitMs(0, 30_000), 30_000);
  assert.equal(busesWaitMs(4, 90_000), 90_000);
});

test("the first view frames the campus's stops and the whole line of each service that stays on it, not P's trip out", () => {
  const core = new Set(CAMPUS.stops.filter((s) => s.core).map((s) => s.code));
  const [[west, south], [east, north]] = campusBounds(CAMPUS);
  const stopsEast = Math.max(...CAMPUS.stops.filter((s) => core.has(s.code)).map((s) => s.lon));
  const onCampus = Object.keys(CAMPUS.routes).filter((svc) => CAMPUS.routes[svc].seq.every((code) => core.has(code)));
  assert.ok(!onCampus.includes('P') && onCampus.includes('K'), onCampus.join());
  for (const svc of onCampus)
    for (const [lon, lat] of CAMPUS.routes[svc].line)
      assert.ok(lon >= west && lon <= east && lat >= south && lat <= north, `${svc} at ${lon},${lat}`);
  const kEast = Math.max(...CAMPUS.routes.K.line.map((p) => p[0]));
  assert.ok(kEast > stopsEast && east === Math.max(kEast, ...onCampus.map((svc) => Math.max(...CAMPUS.routes[svc].line.map((p) => p[0])))));
  assert.ok(east < 103.79 && north < 1.31, `${east},${north}`);
});
