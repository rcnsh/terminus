import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { buildCampusMap } from '../../api/src/map/campus.ts';
import { GRAPH } from '../../api/src/answer/graph.ts';
import { web } from './_web.mjs';

const { MARK, besideCount, centrePoint, fitBounds, freeRects, namedMark, showPoint } = await web('app/visible.js');

const { cases, counts } = JSON.parse(fs.readFileSync(new URL('../../../fixtures/visible-area.json', import.meta.url), 'utf8'));
const rect = ([left, top, right, bottom]) => ({ left, top, right, bottom });
const near = (a, b, by) => assert.ok(Math.abs(a - b) <= by, `${a} is not ${b}`);

const pxOf = (size, camera, [lon, lat]) => {
  const world = 512 * 2 ** camera.zoom;
  const y = (v) => (1 - Math.log(Math.tan(Math.PI / 4 + (v * Math.PI) / 360)) / Math.PI) / 2;
  return { x: size.width / 2 + ((lon - camera.center[0]) / 360) * world, y: size.height / 2 + (y(lat) - y(camera.center[1])) * world };
};
const gap = (p, c) => Math.max(c.left - p.x, p.x - c.right, c.top - p.y, p.y - c.bottom);
const boxAt = (p, k) => ({ left: p.x - k.left, top: p.y - k.top, right: p.x + k.right, bottom: p.y + k.bottom });
const apart = (a, b) => Math.max(b.left - a.right, a.left - b.right, b.top - a.bottom, a.top - b.bottom);
const inside = (a, { width, height }) => a.left >= -0.1 && a.top >= -0.1 && a.right <= width + 0.1 && a.bottom <= height + 0.1;

test('every shared case puts the camera where every client puts it', () => {
  for (const c of cases) {
    const [width, height] = c.size;
    const size = { width, height };
    const covers = c.covers.map(rect);
    const keep = c.stop ? namedMark(c.stop, c.text) : MARK;
    const to =
      c.does === 'show'
        ? showPoint(size, covers, c.camera, c.point, keep)
        : c.does === 'centre'
          ? centrePoint(size, covers, c.point, c.zoom, keep)
          : fitBounds(size, covers, c.bounds, { ...c, mark: c.stop ? { at: c.point, keep } : null });
    if (!c.gives) {
      assert.equal(to, null, c.name);
      continue;
    }
    near(to.center[0], c.gives.center[0], 1e-6);
    near(to.center[1], c.gives.center[1], 1e-6);
    near(to.zoom, c.gives.zoom, 1e-4);
    if (c.name.startsWith('everything') || c.name.startsWith('almost') || !c.point) continue;
    const at = pxOf(size, to, c.point);
    if (c.does !== 'fit') for (const k of covers) assert.ok(gap(at, k) >= 23.9, `${c.name}: clear of what covers it`);
    const shown = boxAt(at, c.name.startsWith('large text') ? MARK : keep);
    assert.ok(inside(shown, size), `${c.name}: all of the marker is on the map`);
    for (const k of covers) assert.ok(apart(shown, k) >= -0.1, `${c.name}: nothing covers the marker or its name`);
  }
});

test('every shared case with a bus count shows the name of the open stop, and the count where there is room for both', () => {
  for (const c of counts) {
    const [width, height] = c.size;
    const size = { width, height };
    const mark = { at: c.point, keep: namedMark(c.stop, c.text) };
    const fit = (covers) => fitBounds(size, covers, c.bounds, { ...c, mark });
    const { to, yields } = besideCount(size, c.covers.map(rect), rect(c.count), null, mark, fit);
    near(to.center[0], c.gives.center[0], 1e-6);
    near(to.center[1], c.gives.center[1], 1e-6);
    near(to.zoom, c.gives.zoom, 1e-4);
    assert.equal(yields, c.yields, c.name);
    const shown = boxAt(pxOf(size, to, c.point), mark.keep);
    assert.ok(inside(shown, size), c.name);
    for (const k of [...c.covers, ...(yields ? [] : [c.count])]) assert.ok(apart(shown, rect(k)) >= -0.1, `${c.name}: name covered`);
  }
});

test('with a stop open, the whole line, the marker and its name are clear at every size', () => {
  const campus = buildCampusMap(GRAPH);
  const layouts = [
    [390, 784, [0, 0, 390, 95], [0, 640, 390, 784], [334, 500, 390, 640]],
    [834, 1120, [0, 0, 834, 95], [16, 800, 376, 1104], [784, 960, 834, 1120]],
    [1192, 860, [0, 0, 1192, 95], [16, 340, 376, 844], [1140, 720, 1192, 860]],
  ];
  for (const [width, height, ...covers] of layouts)
    for (const [svc, route] of Object.entries(campus.routes)) {
      if (svc === 'P' && width < 1000) continue;
      const [lons, lats] = [route.line.map((p) => p[0]), route.line.map((p) => p[1])];
      const bounds = [
        [Math.min(...lons), Math.min(...lats)],
        [Math.max(...lons), Math.max(...lats)],
      ];
      for (const stop of campus.stops.filter((s) => s.services.includes(svc))) {
        const size = { width, height };
        const at = [stop.lon, stop.lat];
        const keep = namedMark(stop.name, 14);
        const to = fitBounds(size, covers.map(rect), bounds, { minZoom: 13, maxZoom: 16.5, mark: { at, keep } });
        const shown = boxAt(pxOf(size, to, at), keep);
        const where = `${svc} from ${stop.name} in ${width}x${height}`;
        assert.ok(inside(shown, size), where);
        for (const c of covers) assert.ok(apart(shown, rect(c)) >= -0.1, `${where}: name covered`);
        for (const p of route.line) for (const c of covers) assert.ok(gap(pxOf(size, to, p), rect(c)) >= 0, `${where}: line covered`);
      }
    }
});

test('a covered stop moves no further than it must', () => {
  const size = { width: 390, height: 784 };
  const sheet = rect([0, 590, 390, 784]);
  const camera = { center: [103.7745, 1.3103], zoom: 15 };
  const to = showPoint(size, [sheet], camera, [103.7745, 1.3036]);
  assert.equal(to.zoom, 15);
  near(to.center[0], camera.center[0], 1e-9);
  near(pxOf(size, to, [103.7745, 1.3036]).y, 590 - 24, 0.1);
  assert.equal(showPoint(size, [sheet], to, [103.7745, 1.3036]), null, 'and stays there after that');
});

test('the free rectangles are the largest ones and none holds another', () => {
  const free = freeRects({ width: 100, height: 100 }, [rect([0, 0, 100, 10]), rect([0, 60, 40, 90])]);
  assert.deepEqual(free, [rect([0, 10, 100, 60]), rect([0, 90, 100, 100]), rect([40, 10, 100, 100])]);
});

test("every service's whole line is clear of the pills, the buttons, the credit and the sheet at every size", () => {
  const campus = buildCampusMap(GRAPH);
  const layouts = [
    [390, 784, [0, 0, 390, 95], [0, 640, 390, 784], [334, 500, 390, 640]],
    [390, 784, [0, 0, 390, 140], [0, 560, 390, 784], [334, 420, 390, 560]],
    [320, 508, [0, 0, 320, 95], [0, 380, 320, 508], [280, 280, 320, 380]],
    [700, 940, [0, 0, 700, 95], [16, 402, 376, 924], [650, 780, 700, 940]],
    [1192, 860, [0, 0, 1192, 95], [16, 340, 376, 844], [1140, 720, 1192, 860]],
  ];
  for (const [width, height, ...covers] of layouts)
    for (const [svc, route] of Object.entries(campus.routes)) {
      if (svc === 'P' && width < 1000) continue;
      const [lons, lats] = [route.line.map((p) => p[0]), route.line.map((p) => p[1])];
      const bounds = [
        [Math.min(...lons), Math.min(...lats)],
        [Math.max(...lons), Math.max(...lats)],
      ];
      const size = { width, height };
      const to = fitBounds(size, covers.map(rect), bounds, { minZoom: 13, maxZoom: 16.5 });
      for (const at of route.line) {
        const p = pxOf(size, to, at);
        const where = `${svc} at ${Math.round(p.x)},${Math.round(p.y)} in ${width}x${height}`;
        assert.ok(p.x >= 0 && p.x <= width && p.y >= 0 && p.y <= height, where);
        for (const c of covers) assert.ok(gap(p, rect(c)) >= 0, `${where}: covered`);
      }
    }
});
