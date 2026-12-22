export function installProbe() {
  const WANT = 'perf-want';
  const TAP = 'perf-tap';
  const ON_LOAD = '["signIn","card","freshCard"]';
  const ROUTE_LINES_INDICES = 1_000;
  const STREETS_INDICES = 10_000;
  const epoch = (at = performance.now()) => performance.timeOrigin + at;
  const shown = (selector) => {
    const node = document.querySelector(selector);
    return node && node.getClientRects().length > 0 ? node : null;
  };
  const text = (selector) => shown(selector)?.textContent?.trim() ?? '';
  const cardShown = () => shown('#tab-now .app-card:not(.loading) .widget:not([aria-busy])') !== null;
  const drawn = { inFrame: 0, last: 0 };
  const step = (n) => () =>
    text('.ob-count').startsWith(`Step ${n} `) && !shown('.ob-out-fwd') && shown('.ob-actions .btn.accent') !== null;

  const conditions = {
    signIn: () => shown('.signin-alt .link-btn:not([disabled])') !== null,
    welcome: () => text('.ob-count') === 'Welcome' && shown('.ob-actions .btn.accent') !== null,
    step1: step(1),
    step2: step(2),
    step3: step(3),
    step4: step(4),
    card: cardShown,
    freshCard: () => cardShown() && text('#tab-now .updated').startsWith('Updated '),
    placeCard: () =>
      cardShown() && text('#tab-now .app-card .where').includes('KR MRT') && text('#tab-now .updated').startsWith('Updated '),
    nearby: () => shown('#tab-nearby .nb-updated') !== null,
    nearbyNone: () => shown('#tab-nearby .nb-none') !== null,
    stops: () => /\d/.test(text('#tab-buses .bt-service .bt-out')),
    settings: () => shown('#tab-settings .settings:not(.skeleton) .set-item') !== null,
    saved: () => text('.toast.show p') === 'Saved',
    routeLines: () => shown('#tab-map canvas') !== null && drawn.last >= ROUTE_LINES_INDICES,
    streets: () => shown('#tab-map canvas') !== null && drawn.last >= STREETS_INDICES,
    buses: () => /^\d+ bus/.test(text('.map-status')),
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
      if (!(name in probe.seen) && conditions[name]()) probe.seen[name] = epoch();
    }
    requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
}
