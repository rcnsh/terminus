const TILE = 512;
const MARGIN = 24;
const TIGHT = 4;
const AIR = 8;
export const NAME_LIFT = 19;
const LETTER = 0.66;
const WIDE_FROM = 0x2e80;

export const MARK = { left: 16, top: 16, right: 16, bottom: 16 };

export function namedMark(name, text) {
  const wide = [...name].reduce((sum, c) => sum + (c.codePointAt(0) >= WIDE_FROM ? 1 : LETTER), 0) * text;
  const side = Math.max(MARK.left, wide / 2 + TIGHT);
  return { left: side, top: NAME_LIFT + 1.3 * text, right: side, bottom: MARK.bottom };
}

const xOf = (lon) => (lon + 180) / 360;
const yOf = (lat) => (1 - Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / Math.PI) / 2;
const lonOf = (x) => x * 360 - 180;
const latOf = (y) => (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI;
const worldOf = (zoom) => TILE * 2 ** zoom;

const holds = (a, b) => a.left <= b.left && a.top <= b.top && a.right >= b.right && a.bottom >= b.bottom;

export function freeRects({ width, height }, covers) {
  const whole = { left: 0, top: 0, right: width, bottom: height };
  let free = [whole];
  for (const c of covers) {
    const next = [];
    for (const r of free) {
      if (c.left >= r.right || c.right <= r.left || c.top >= r.bottom || c.bottom <= r.top) {
        next.push(r);
        continue;
      }
      next.push({ ...r, bottom: c.top }, { ...r, top: c.bottom }, { ...r, right: c.left }, { ...r, left: c.right });
    }
    const real = next.filter((r) => r.right - r.left >= 1 && r.bottom - r.top >= 1);
    free = real.filter((r, i) => !real.some((o, j) => j !== i && holds(o, r) && (j < i || !holds(r, o))));
  }
  return free.length ? free : [whole];
}

const overlap = (a, b) => ({
  left: Math.max(a.left, b.left),
  top: Math.max(a.top, b.top),
  right: Math.min(a.right, b.right),
  bottom: Math.min(a.bottom, b.bottom),
});

const areaOf = (r) => (r.right - r.left) * (r.bottom - r.top);

function rooms(size, covers) {
  const free = freeRects(size, covers);
  const real = free.filter((r) => Math.min(r.right - r.left, r.bottom - r.top) >= 2 * MARGIN);
  return real.length ? real : [largest(free)];
}

function cameraWith(size, [lon, lat], px, zoom) {
  const world = worldOf(zoom);
  return {
    center: [lonOf(xOf(lon) + (size.width / 2 - px.x) / world), latOf(yOf(lat) + (size.height / 2 - px.y) / world)],
    zoom,
  };
}

function pxOf(size, { center, zoom }, [lon, lat]) {
  const world = worldOf(zoom);
  return { x: size.width / 2 + (xOf(lon) - xOf(center[0])) * world, y: size.height / 2 + (yOf(lat) - yOf(center[1])) * world };
}

const shrunk = (r, k, by) => ({
  left: r.left + k.left + by,
  top: r.top + k.top + by,
  right: r.right - k.right - by,
  bottom: r.bottom - k.bottom - by,
});
const isReal = (r) => r.right >= r.left && r.bottom >= r.top;
const largest = (free) => free.reduce((a, b) => (areaOf(b) > areaOf(a) ? b : a));
const middle = (r) => ({ x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 });

function nearest(p, rects) {
  return rects
    .map((r) => ({ x: Math.min(Math.max(p.x, r.left), r.right), y: Math.min(Math.max(p.y, r.top), r.bottom) }))
    .reduce((a, b) => (Math.hypot(b.x - p.x, b.y - p.y) < Math.hypot(a.x - p.x, a.y - p.y) ? b : a));
}

export function showPoint(size, covers, camera, at, keep = MARK) {
  const p = pxOf(size, camera, at);
  const free = rooms(size, covers);
  const within = (k, by) => free.map((r) => shrunk(r, k, by)).filter(isReal);
  const kept = [keep, MARK].find((k) => within(k, AIR).length);
  const isClear = (to) => Math.hypot(to.x - p.x, to.y - p.y) < 0.5;
  if (isClear(kept ? nearest(p, within(kept, 0)) : middle(largest(free)))) return null;
  return cameraWith(size, at, kept ? nearest(p, within(kept, AIR)) : middle(largest(free)), camera.zoom);
}

export function centrePoint(size, covers, at, zoom, keep = MARK) {
  const r = largest(rooms(size, covers));
  const inner = [keep, MARK].map((k) => shrunk(r, k, 0)).find(isReal);
  return cameraWith(size, at, middle(inner ?? r), zoom);
}

const between = (from, to, room) => {
  const most = [];
  for (const a of from) for (const b of to) if (b.at > a.at) most.push((room - a.by - b.by) / (b.at - a.at));
  return Math.min(...most);
};

function isNameClear(size, covers, camera, { at, keep }) {
  const { x, y } = pxOf(size, camera, at);
  const name = { left: x - keep.left, top: y - keep.top, right: x + keep.right, bottom: y + keep.bottom };
  const isOver = (c) =>
    Math.min(name.right, c.right) - Math.max(name.left, c.left) > 0.5 && Math.min(name.bottom, c.bottom) - Math.max(name.top, c.top) > 0.5;
  return (
    name.left >= -0.5 && name.top >= -0.5 && name.right <= size.width + 0.5 && name.bottom <= size.height + 0.5 && !covers.some(isOver)
  );
}

export function besideCount(size, covers, count, camera, mark, cameraFor) {
  if (!count) return { to: cameraFor(covers), yields: false };
  const all = [...covers, count];
  const to = cameraFor(all);
  if (!mark || isNameClear(size, all, to ?? camera, mark)) return { to, yields: false };
  const without = cameraFor(covers);
  const best = isNameClear(size, covers, without ?? camera, mark) ? without : to;
  return { to: best, yields: !isNameClear(size, [count], best ?? camera, mark) };
}

export function fitBounds(size, covers, [[west, south], [east, north]], { minZoom, maxZoom, mark = null }) {
  const free = rooms(size, covers);
  const edges = (r, margin, keep) => {
    const across = Math.min(margin, (r.right - r.left) / 4);
    const down = Math.min(margin, (r.bottom - r.top) / 4);
    const x = keep && xOf(mark.at[0]);
    const y = keep && yOf(mark.at[1]);
    return {
      left: [{ at: xOf(west), by: across }, ...(keep ? [{ at: x, by: keep.left }] : [])],
      right: [{ at: xOf(east), by: across }, ...(keep ? [{ at: x, by: keep.right }] : [])],
      top: [{ at: yOf(north), by: down }, ...(keep ? [{ at: y, by: keep.top }] : [])],
      bottom: [{ at: yOf(south), by: down }, ...(keep ? [{ at: y, by: keep.bottom }] : [])],
    };
  };
  const best = (margin, keep, holding = keep) =>
    free
      .filter((r) => !holding || isReal(shrunk(r, holding, 0)))
      .map((r) => {
        const e = edges(r, margin, keep);
        const world = Math.min(between(e.left, e.right, r.right - r.left), between(e.top, e.bottom, r.bottom - r.top));
        return { r, e, zoom: world > 0 ? Math.log2(world / TILE) : -Infinity };
      })
      .reduce((a, b) => (a && a.zoom >= b.zoom ? a : b), null);
  const centred = ({ r, e, zoom }) => {
    const at = Math.min(maxZoom, Math.max(minZoom, zoom));
    const world = worldOf(at);
    const ends = (from, to) => [Math.min(...from.map((a) => a.at * world - a.by)), Math.max(...to.map((b) => b.at * world + b.by))];
    const [first, last] = ends(e.left, e.right);
    const [highest, lowest] = ends(e.top, e.bottom);
    const to = cameraWith(size, [lonOf((first + last) / 2 / world), latOf((highest + lowest) / 2 / world)], middle(r), at);
    return { to, across: (r.right - r.left - (last - first)) / 2, down: (r.bottom - r.top - (lowest - highest)) / 2 };
  };
  const holding = (t, keep) => {
    const { to } = centred(t);
    return cameraWith(size, mark.at, nearest(pxOf(size, to, mark.at), [shrunk(t.r, keep, 0)]), to.zoom);
  };
  const alone = best(TIGHT, null);
  if (!mark) {
    const roomy = best(MARGIN, null);
    return centred(roomy.zoom >= minZoom ? roomy : alone).to;
  }
  const named = [best(MARGIN, mark.keep), best(TIGHT, mark.keep)].find((t) => t?.zoom >= minZoom);
  if (named) return centred(named).to;
  if (alone.zoom < minZoom) {
    for (const keep of [mark.keep, MARK]) {
      const t = best(TIGHT, null, keep);
      if (t) return holding(t, keep);
    }
    return centred(alone).to;
  }
  const bare = best(TIGHT, MARK);
  const t = bare?.zoom >= minZoom ? bare : alone;
  const { to, across, down } = centred(t);
  const p = pxOf(size, to, mark.at);
  const inner = shrunk(t.r, MARK, 0);
  const near = isReal(inner) ? nearest(p, [inner]) : p;
  const reach =
    t === bare
      ? { left: p.x - across, right: p.x + across, top: p.y - down, bottom: p.y + down }
      : { left: p.x - across, right: p.x + across, top: near.y, bottom: near.y };
  const spots = freeRects(size, covers)
    .map((f) => overlap(shrunk(f, mark.keep, 0), reach))
    .filter(isReal);
  return cameraWith(size, mark.at, spots.length ? nearest(near, spots) : near, to.zoom);
}
