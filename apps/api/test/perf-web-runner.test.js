import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { installProbe, shiftClock } from '../../../scripts/perf/web-page.mjs';
import { SERVICES, Steps, answered, jobsFor, merged, painted, serviceFor } from '../../../scripts/perf/web-runs.mjs';

const reply = (status) => ({ status: () => status });

test('only a page that answered and painted something is timed', () => {
  for (const status of [200, 304]) answered(reply(status));
  for (const status of [204, 302, 404, 500]) assert.throws(() => answered(reply(status)), new RegExp(status));
  assert.throws(() => answered(null), /nothing/);
  assert.equal(painted(164), 164);
  for (const lcp of [null, undefined, 0, NaN]) assert.throws(() => painted(lcp), /nothing was painted/);
});

test('a path whose end never came is left out, and so is what was to follow on that page', async () => {
  const seen = [];
  const steps = new Steps({ onBroken: async (id) => seen.push(id) });
  await steps.take('P3', async () => ({ ms: 1 }));
  await steps.take('P4.stops', async () => {
    throw new Error('Timeout 30000ms exceeded.\nCall log: …');
  });
  await steps.take('P4.now', async () => assert.fail('not tried on a page that is stuck'));
  steps.newPage();
  await steps.take('P3', async () => ({ ms: 2 }));
  await steps.take('P4.stops', async () => assert.fail('not waited for again'));
  assert.deepEqual(steps.taken, { P3: [{ ms: 1 }, { ms: 2 }] });
  assert.deepEqual(
    [...steps.broken],
    [
      ['P4.stops', 'Timeout 30000ms exceeded.'],
      ['P4.now', 'P4.stops came first and was not measured'],
    ],
  );
  assert.deepEqual(seen, ['P4.stops']);
});

test('an error on the page spoils the path even when its end is seen, and a new page starts clean', async () => {
  const steps = new Steps({ noFix: true });
  steps.crashed(new Error('mins is not defined'));
  await steps.take('P3b', async () => ({ ms: 1 }));
  assert.deepEqual(steps.taken, {});
  assert.deepEqual([...steps.broken], [['P3b.nofix', 'the page crashed (mins is not defined)']]);
  steps.newPage();
  await steps.take('P4.now', async () => ({ ms: 3 }));
  assert.deepEqual(steps.taken, { 'P4.now.nofix': [{ ms: 3 }] });
});

test('a path broken in one shard is dropped from every shard of that profile and temperature, and named', () => {
  const runs = (n) => Array.from({ length: n }, (_, ms) => ({ ms }));
  const shard = (temp, taken, broken = []) => ({ profile: 'slow4g', temp, taken, broken: new Map(broken) });
  const { measured, broken } = merged([
    shard('cold', { P3: runs(10), 'P4.nearby': runs(10) }),
    shard('cold', { P3: runs(10), 'P4.nearby': runs(4) }, [['P4.nearby', 'the page crashed (x)']]),
    shard('warm', { 'P4.nearby': runs(20) }),
  ]);
  assert.deepEqual(
    measured.map(({ id, temp, taken }) => [id, temp, taken.length]),
    [
      ['P3', 'cold', 20],
      ['P4.nearby', 'warm', 20],
    ],
  );
  assert.deepEqual(broken, [{ id: 'P4.nearby', profile: 'slow4g', temp: 'cold', why: 'the page crashed (x)' }]);
});

test('every profile and temperature taps the same services as often, the map alone and last', () => {
  const groups = ['landing', 'firstRun', 'app', 'map', 'firstRun.nofix', 'app.nofix'];
  const tapped = [];
  for (const profile of ['wifi', 'slow4g']) {
    const { together, alone } = jobsFor({ profile, temps: ['cold', 'warm'], groups, runs: 10 });
    assert.ok(alone.every((job) => job.group === 'map'));
    assert.ok(together.every((job) => job.group !== 'map'));
    for (const temp of ['cold', 'warm']) {
      for (const group of groups) {
        const numbers = [...together, ...alone]
          .filter((job) => job.group === group && job.temp === temp)
          .flatMap((job) => Array.from({ length: job.runs }, (_, i) => job.firstRun + i));
        assert.deepEqual(
          numbers.sort((a, b) => a - b),
          [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
          `${group} ${profile} ${temp}`,
        );
        if (group === 'map') tapped.push(numbers.map(serviceFor).join());
      }
    }
  }
  assert.equal(new Set(tapped).size, 1);
  assert.deepEqual(new Set(tapped[0].split(',')), new Set(SERVICES));
});

function pageWith({ opacity, parentOpacity = '1' }) {
  const parent = { opacity: parentOpacity, parentElement: null };
  const card = { opacity, parentElement: parent, textContent: '', getClientRects: () => [{}] };
  const frames = [];
  const kept = new Map([['perf-want', '["card"]']]);
  const page = {
    location: { origin: 'https://localhost' },
    WebGL2RenderingContext: class {
      drawElements() {}
    },
    PerformanceObserver: class {
      observe() {}
    },
    performance: { now: () => 5, timeOrigin: 1_000 },
    sessionStorage: { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v), removeItem: (k) => kept.delete(k) },
    document: { querySelector: (selector) => (selector.includes('.app-card') ? card : null) },
    getComputedStyle: (node) => ({ opacity: node.opacity }),
    requestAnimationFrame: (f) => frames.push(f),
    addEventListener() {},
  };
  page.window = page;
  vm.runInNewContext(`(${installProbe})()`, page);
  return { card, parent, seen: () => page.__perf.seen, frame: () => frames.shift()() };
}

test('content counts once it can be read: at half its opacity or more, whatever is fading it in', () => {
  const page = pageWith({ opacity: '1', parentOpacity: '0' });
  page.frame();
  page.parent.opacity = '0.49';
  page.frame();
  assert.deepEqual({ ...page.seen() }, {});
  page.parent.opacity = '0.8';
  page.card.opacity = '0.5';
  page.frame();
  assert.deepEqual({ ...page.seen() }, {}, 'a fade inside a fade');
  page.card.opacity = '0.7';
  page.frame();
  assert.deepEqual({ ...page.seen() }, { card: 1_005 });
});

test("the page's date moves to the stub's; its timers, frames and performance clock stay the browser's own", () => {
  const DAY = 86_400_000;
  const own = { performance: {}, setTimeout() {}, requestAnimationFrame() {} };
  class GeolocationPosition {
    get timestamp() {
      return 1_000;
    }
  }
  const page = vm.createContext({ ...own, GeolocationPosition });
  vm.runInContext(`(${shiftClock})(${DAY})`, page);
  const run = (code) => vm.runInContext(code, page);
  const near = (ms) => Math.abs(ms - (Date.now() + DAY)) < 5_000;
  assert.ok(near(run('Date.now()')));
  assert.ok(near(run('new Date().getTime()')));
  assert.ok(near(Date.parse(run('Date()'))));
  assert.equal(run("new Date('2026-01-05T00:00:00Z').getTime()"), Date.parse('2026-01-05T00:00:00Z'));
  assert.equal(run('new Date(2026, 0, 5).getMonth()'), 0);
  assert.equal(run("Date.parse('2026-01-05') === Date.UTC(2026, 0, 5) && new Date() instanceof Date"), true);
  assert.equal(run('new GeolocationPosition().timestamp'), 1_000 + DAY);
  for (const name of Object.keys(own)) assert.equal(page[name], own[name], name);
});
