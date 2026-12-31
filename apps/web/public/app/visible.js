const TILE = 512;
const MARKER = 12;
const MARGIN = 24;
const TIGHT = 4;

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

const areaOf = (r) => (r.right - r.left) * (r.bottom - r.top);

function rooms(size, covers) {
  const free = freeRects(size, covers);
  const real = free.filter((r) => Math.min(r.right - r.left, r.bottom - r.top) >= 2 * MARGIN);
  return real.length ? real : [free.reduce((a, b) => (areaOf(b) > areaOf(a) ? b : a))];
}

function inside(r, margin) {
  const across = Math.min(margin, (r.right - r.left) / 4);
  const down = Math.min(margin, (r.bottom - r.top) / 4);
  return { left: r.left + across, top: r.top + down, right: r.right - across, bottom: r.bottom - down };
}

function cameraWith(size, [lon, lat], px, zoom) {
  const world = worldOf(zoom);
  return {
    center: [lonOf(xOf(lon) + (size.width / 2 - px.x) / world), latOf(yOf(lat) + (size.height / 2 - px.y) / world)],
    zoom,
  };
}

export function showPoint(size, covers, camera, at) {
  const world = worldOf(camera.zoom);
  const p = {
    x: size.width / 2 + (xOf(at[0]) - xOf(camera.center[0])) * world,
    y: size.height / 2 + (yOf(at[1]) - yOf(camera.center[1])) * world,
  };
  const nearest = (margin) => {
    let best = null;
    for (const free of rooms(size, covers)) {
      const r = inside(free, margin);
      const to = { x: Math.min(Math.max(p.x, r.left), r.right), y: Math.min(Math.max(p.y, r.top), r.bottom) };
      const d = Math.hypot(to.x - p.x, to.y - p.y);
      if (!best || d < best.d) best = { to, d };
    }
    return best;
  };
  return nearest(MARKER).d < 0.5 ? null : cameraWith(size, at, nearest(MARGIN).to, camera.zoom);
}

export function centrePoint(size, covers, at, zoom) {
  const r = rooms(size, covers).reduce((a, b) => (areaOf(b) > areaOf(a) ? b : a));
  return cameraWith(size, at, { x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 }, zoom);
}

export function fitBounds(size, covers, [[west, south], [east, north]], { minZoom, maxZoom }) {
  const wide = xOf(east) - xOf(west);
  const tall = yOf(south) - yOf(north);
  const free = rooms(size, covers);
  const best = (margin) =>
    free
      .map((f) => inside(f, margin))
      .map((r) => ({ r, zoom: Math.log2(Math.min((r.right - r.left) / wide, (r.bottom - r.top) / tall) / TILE) }))
      .reduce((a, b) => (b.zoom > a.zoom ? b : a));
  let fit = best(MARGIN);
  if (fit.zoom < minZoom) fit = best(TIGHT);
  const middle = [lonOf((xOf(west) + xOf(east)) / 2), latOf((yOf(north) + yOf(south)) / 2)];
  const { r } = fit;
  const px = { x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 };
  return cameraWith(size, middle, px, Math.min(maxZoom, Math.max(minZoom, fit.zoom)));
}
