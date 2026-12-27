export function shiftClock(shiftMs) {
  const RealDate = Date;
  const now = () => RealDate.now() + shiftMs;
  function ShiftedDate(...args) {
    if (!new.target) return new RealDate(now()).toString();
    return Reflect.construct(RealDate, args.length ? args : [now()], new.target);
  }
  Object.setPrototypeOf(ShiftedDate, RealDate);
  ShiftedDate.prototype = RealDate.prototype;
  ShiftedDate.prototype.constructor = ShiftedDate;
  ShiftedDate.now = now;
  globalThis.Date = ShiftedDate;
  const at = Object.getOwnPropertyDescriptor(globalThis.GeolocationPosition?.prototype ?? {}, 'timestamp');
  if (!at) return;
  const shifted = {
    ...at,
    get() {
      return at.get.call(this) + shiftMs;
    },
  };
  Object.defineProperty(GeolocationPosition.prototype, 'timestamp', shifted);
}

export function sayOnWifi() {
  Object.defineProperty(navigator, 'connection', { value: { type: 'wifi', saveData: false }, configurable: true });
}

export function installProbe() {
  if (location.origin === 'null') return;
  const WANT = 'perf-want';
  const TAP = 'perf-tap';
  const ON_LOAD = '["signIn","anyCard","card","freshCard"]';
  const ROUTE_LINES_INDICES = 1_000;
  const STREETS_INDICES = 10_000;
  const READABLE_OPACITY = 0.5;
  const epoch = (at = performance.now()) => performance.timeOrigin + at;
  const shown = (selector) => {
    const node = document.querySelector(selector);
    return node && node.getClientRects().length > 0 ? node : null;
  };
  const text = (selector) => shown(selector)?.textContent?.trim() ?? '';
  const opacityOf = (node) => (node ? Number(getComputedStyle(node).opacity) * opacityOf(node.parentElement) : 1);
  const readable = (node) => Boolean(node) && opacityOf(node) >= READABLE_OPACITY;
  const saying = (selector, says) => (says(text(selector)) ? shown(selector) : null);
  const anyCard = () => shown('#tab-now .app-card:not(.loading) .widget:not([aria-busy])');
  const cardShown = () => !shown('#tab-now .widget.old') && anyCard();
  const liveCard = () => text('#tab-now .updated').startsWith('Updated ') && !shown('#tab-now .offline') && cardShown();
  const drawn = { inFrame: 0, last: 0 };
  const step = (n) => () => shown(`.ob-line [aria-current]:nth-child(${n})`) && !shown('.ob-out-fwd') && shown('.ob-actions .ob-next');

  const conditions = {
    signIn: () => shown('.signin-alt .link-btn:not([disabled])'),
    step1: step(1),
    step2: step(2),
    step3: step(3),
    anyCard,
    card: cardShown,
    freshCard: liveCard,
    placeCard: () => text('#tab-now .app-card .where').includes('KR MRT') && liveCard(),
    nearby: () => shown('#tab-nearby .nb-updated'),
    nearbyAnswer: () => shown('#tab-nearby .nb-updated') ?? shown('#tab-nearby .nb-none'),
    stops: () => saying('#tab-buses .bt-service .bt-out', (said) => /\d/.test(said)),
    settings: () => shown('#tab-settings .settings:not(.skeleton) .set-item'),
    saved: () => probe.appMeasure('profile_save', Number(sessionStorage.getItem(TAP) ?? Infinity)) !== null && shown('#full-bus'),
    routeLines: () => drawn.last >= ROUTE_LINES_INDICES && shown('#tab-map canvas'),
    streets: () => drawn.last >= STREETS_INDICES && shown('#tab-map canvas'),
    buses: () => saying('.map-status', (said) => /^\d+ bus/.test(said)),
  };

  const { drawElements } = WebGL2RenderingContext.prototype;
  WebGL2RenderingContext.prototype.drawElements = function (mode, count, ...rest) {
    drawn.inFrame += count;
    return drawElements.call(this, mode, count, ...rest);
  };

  const probe = {
    seen: {},
    lcp: null,
    cls: 0,
    long: [],
    want(names) {
      probe.seen = {};
      sessionStorage.setItem(WANT, JSON.stringify(names));
      sessionStorage.removeItem(TAP);
    },
    read(name, since) {
      const tap = sessionStorage.getItem(TAP);
      const from = since === 'tap' ? Number(tap) : performance.timeOrigin;
      const at = probe.seen[name];
      const blocked = probe.long.filter((task) => task.at >= from && task.at < at).reduce((sum, task) => sum + task.ms - 50, 0);
      return { from, at, blocked, lcp: probe.lcp, cls: probe.cls };
    },
    appMeasure(metric, from) {
      const entry = performance.getEntriesByName(metric, 'measure').at(-1);
      return entry && epoch(entry.startTime + entry.duration) >= from ? entry.detail.ms : null;
    },
  };
  window.__perf = probe;
  window.addEventListener(
    'click',
    (event) => {
      if (sessionStorage.getItem(TAP) === null) sessionStorage.setItem(TAP, String(epoch(event.timeStamp)));
    },
    true,
  );
  const observe = (type, each) => new PerformanceObserver((list) => list.getEntries().forEach(each)).observe({ type, buffered: true });
  observe('largest-contentful-paint', (entry) => (probe.lcp = entry.startTime));
  observe('layout-shift', (entry) => (probe.cls += entry.hadRecentInput ? 0 : entry.value));
  observe('longtask', (entry) => probe.long.push({ at: epoch(entry.startTime), ms: entry.duration }));

  const look = () => {
    if (drawn.inFrame) {
      drawn.last = drawn.inFrame;
      drawn.inFrame = 0;
    }
    for (const name of JSON.parse(sessionStorage.getItem(WANT) ?? ON_LOAD)) {
      if (!(name in probe.seen) && readable(conditions[name]())) probe.seen[name] = epoch();
    }
    requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
}
