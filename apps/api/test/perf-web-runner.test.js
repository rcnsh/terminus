import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { termDay } from '../src/timetable/calendar.ts';
import { takeRuns, wholePaths } from '../../../scripts/perf/runs.mjs';
import { installProbe, shiftClock } from '../../../scripts/perf/web-page.mjs';
import {
  SERVICES,
  Steps,
  USUAL_GROUPS,
  answered,
  jobsFor,
  neverTimed,
  painted,
  refused,
  resultsName,
  serviceFor,
  sumOfWaits,
  teachingWednesday,
} from '../../../scripts/perf/web-runs.mjs';

const reply = (status) => ({ status: () => status });

test('only a page that answered and painted something is timed', () => {
  for (const status of [200, 304]) answered(reply(status));
  for (const status of [204, 302, 404, 500]) assert.throws(() => answered(reply(status)), new RegExp(status));
  assert.throws(() => answered(null), /nothing/);
  assert.equal(painted(164), 164);
  for (const lcp of [null, undefined, 0, NaN]) assert.throws(() => painted(lcp), /nothing was painted/);
});

test('a path whose end never came fails its visit, and nothing after it on that page is tried', async () => {
  const seen = [];
  const steps = new Steps({ onBroken: async (id) => seen.push(id) });
  await steps.take('P3', async () => ({ ms: 1 }));
  await steps.take('P4.stops', async () => {
    throw new Error('Timeout 30000ms exceeded.\nCall log: …');
  });
  await steps.take('P4.now', async () => assert.fail('not tried on a page that is stuck'));
  assert.deepEqual(steps.items, [{ id: 'P3', ms: 1 }]);
  assert.throws(() => steps.finish(), { message: 'P4.stops: Timeout 30000ms exceeded.' });
  assert.deepEqual(seen, ['P4.stops']);
  steps.newPage();
  await steps.take('P4.now', async () => ({ ms: 2 }));
  assert.deepEqual(steps.finish(), [{ id: 'P4.now', ms: 2 }]);
});

test('an error on the page spoils the path even when its end is seen, and a new page starts clean', async () => {
  const steps = new Steps({ noFix: true });
  steps.crashed(new Error('mins is not defined'));
  await steps.take('P3b', async () => ({ ms: 1 }));
  assert.throws(() => steps.finish(), { message: 'P3b.nofix: the page crashed (mins is not defined)' });
  steps.newPage();
  await steps.take('P4.now', async () => ({ ms: 3 }));
  assert.deepEqual(steps.finish(), [{ id: 'P4.now.nofix', ms: 3 }]);
});

const calm = { now: () => 0, calm: async () => {}, stalledIn: async () => false };

async function runsOf(steps, measure, runs = 10) {
  let visits = 0;
  const visit = async () => {
    visits++;
    steps.newPage();
    for (const id of ['P3', 'P8', 'P4.nearby']) await steps.take(id, async () => measure(id, visits));
    return steps.finish();
  };
  const { parts } = await takeRuns({ runs, visit, canary: calm, say() {} });
  return { ...wholePaths(parts, runs), visits };
}

test('a path that always fails is given up after three visits, with what follows it, and the others keep every run', async () => {
  const { whole, lost, visits } = await runsOf(new Steps(), (id) => {
    if (id === 'P8') throw new Error('Timeout');
    return { ms: 1 };
  });
  assert.deepEqual(
    whole.map(({ id, taken, retried }) => [id, taken.length, retried]),
    [['P3', 10, 2]],
  );
  assert.deepEqual(lost, ['P8: 0 of 10 runs, Timeout', 'P4.nearby: 0 of 10 runs, P8 came first and was not measured']);
  assert.equal(visits, 12);
});

test('a path that fails with no message is given up with a reason, and the others keep every run', async () => {
  const { whole, lost } = await runsOf(new Steps(), (id) => {
    if (id === 'P4.nearby') throw new AggregateError([]);
    return { ms: 1 };
  });
  assert.deepEqual(
    whole.map(({ id }) => id),
    ['P3', 'P8'],
  );
  assert.deepEqual(lost, ['P4.nearby: 0 of 10 runs, it failed and gave no reason']);
});

test('a path that starts failing halfway is given up too, and one that fails now and then loses nothing', async () => {
  const halfway = await runsOf(new Steps(), (id, visit) => {
    if (id === 'P4.nearby' && visit > 5) throw new Error('Timeout');
    return { ms: 1 };
  });
  assert.deepEqual(
    halfway.whole.map(({ id }) => id),
    ['P3', 'P8'],
  );
  assert.deepEqual(halfway.lost, ['P4.nearby: 5 of 10 runs, Timeout']);
  const nowAndThen = await runsOf(new Steps(), (id, visit) => {
    if (id === 'P8' && visit % 3) throw new Error('Target closed');
    return { ms: 1 };
  });
  assert.equal(nowAndThen.whole.length, 3);
  assert.deepEqual(nowAndThen.lost, []);
});

async function warmRunsOf(steps, measure) {
  let open = false;
  const pass = async (warming) => {
    steps.newPage();
    for (const id of ['P3', 'P8', 'P4.nearby']) await steps.take(id, async () => measure(id, warming));
    return steps.finish({ warming });
  };
  const visit = async () => {
    try {
      if (!open) for (let i = 0; i < 2; i++) await pass(true);
      open = true;
      return await pass(false);
    } catch (err) {
      open = false;
      throw err;
    }
  };
  const { parts, why } = await takeRuns({ runs: 10, visit, canary: calm, say() {} });
  return { ...wholePaths(parts, 10), why };
}

test('a path that fails only once warm is given up alone: the visits that warm the browser prove nothing', async () => {
  const { whole, lost, why } = await warmRunsOf(new Steps(), (id, warming) => {
    if (id === 'P8' && !warming) throw new Error('Timeout');
    return { ms: 1 };
  });
  assert.equal(why, null);
  assert.deepEqual(
    whole.map(({ id, taken }) => [id, taken.length]),
    [['P3', 10]],
  );
  assert.deepEqual(lost, ['P8: 0 of 10 runs, Timeout', 'P4.nearby: 0 of 10 runs, P8 came first and was not measured']);
});

test('three paths that each fail once are all measured in the end', async () => {
  const { whole, lost } = await runsOf(new Steps(), (id, visit) => {
    if (['P3', 'P8', 'P4.nearby'][visit - 1] === id) throw new Error('Timeout');
    return { ms: 1 };
  });
  assert.deepEqual(lost, []);
  assert.deepEqual(
    whole.map(({ id, retried }) => [id, retried]),
    [
      ['P3', 3],
      ['P8', 3],
      ['P4.nearby', 3],
    ],
  );
});

test('failures with a path are counted apart from those with none, and a visit that comes back starts every count again', async () => {
  const run = async (errors, runs = 1) => {
    const left = [...errors];
    const visit = async () => {
      const path = left.shift();
      if (path === undefined || path === 'back') return [{ id: 'P3', ms: 1 }];
      throw Object.assign(new Error(`${path} failed`), path.startsWith('/') ? { path } : path ? { failedPath: path } : {});
    };
    const { parts, why } = await takeRuns({ runs, visit, canary: calm, say() {} });
    return why ?? parts[0].why ?? parts[0].taken.length;
  };
  assert.equal(await run(['', '', '']), ' failed');
  assert.equal(await run(['P8', 'P8', 'P8']), 'P8 failed');
  assert.equal(await run(['/a.sock', '/b.sock', '/c.sock']), '/c.sock failed', "a system error's own path is no path of the benchmark");
  assert.equal(await run(['P8', '', 'P9', '', 'P8', 'P9']), 1);
  assert.equal(await run(['P8', '', 'P8', '', 'P9', '']), ' failed');
  assert.equal(await run(['P8', 'P8', 'back', 'P8', 'P8'], 2), 2);
});

test('a visit that failed in a stall is not held against its path', async () => {
  const steps = new Steps();
  for (let i = 0; i < 5; i++) {
    steps.newPage();
    await steps.take('P3', async () => {
      throw new Error('Timeout');
    });
    assert.throws(() => steps.finish({ stalled: true }), /P3: Timeout/);
  }
});

test("a path fails when one of the site's own files does, but for the 401s that say nobody is signed in", async () => {
  const css = { status: 500, path: '/assets/site.css' };
  const unknown = { status: 401, path: '/api/me' };
  assert.equal(refused([], {}), null);
  assert.equal(refused([css, unknown], {}), '/assets/site.css answered 500');
  for (const path of ['/api/me', '/api/me/next', '/api/me/day'])
    assert.equal(refused([{ status: 401, path }], { signedOut: true }), null, path);
  assert.equal(refused([unknown], {}), '/api/me answered 401');
  assert.equal(refused([unknown, css], { signedOut: true }), '/assets/site.css answered 500');
  for (const bad of [
    { status: 500, path: '/api/me' },
    { status: 401, path: '/api/menu' },
  ])
    assert.ok(refused([bad], { signedOut: true }));

  const steps = new Steps();
  await steps.take('P10', async () => {
    steps.spoiled('/assets/site.css answered 500');
    steps.spoiled('/landing.js answered 500');
    return { ms: 178 };
  });
  assert.deepEqual(steps.items, []);
  assert.throws(() => steps.finish(), { message: 'P10: /assets/site.css answered 500' });
});

test('the day is the next teaching Wednesday still to come, at 10:00 in Singapore', () => {
  const next = (now) => teachingWednesday(Date.parse(now));
  assert.equal(next('2026-12-23T00:00:00Z'), '2027-01-13T02:00:00.000Z', 'over the vacation');
  assert.equal(next('2027-01-12T15:59:00Z'), '2027-01-13T02:00:00.000Z', 'a minute before midnight on the Tuesday');
  assert.equal(next('2027-01-12T16:01:00Z'), '2027-01-20T02:00:00.000Z', 'a minute after, so a run can never outlast its day');
  assert.equal(next('2027-02-17T00:00:00Z'), '2027-03-03T02:00:00.000Z', 'over recess week');
  assert.equal(next('2027-03-03T00:00:00Z'), '2027-03-17T02:00:00.000Z', 'over a public holiday');
  for (let at = Date.parse('2026-12-23T00:00:00Z'); at < Date.parse('2027-04-07T00:00:00Z'); at += 86_400_000) {
    const day = Date.parse(teachingWednesday(at));
    assert.ok(day > at);
    assert.equal(new Date(day).getUTCDay(), 3);
    assert.equal(termDay(day).kind, 'instructional');
  }
});

test('with no teaching Wednesday left, the calendar is said to need fetching: special terms do not count', () => {
  assert.throws(() => teachingWednesday(Date.parse('2027-04-20T00:00:00Z')), /no teaching Wednesday after 2027-04-20.*fetch_calendar\.py/);
});

test('every profile and temperature taps the same services as often, the map alone and last, and its first visit only cold', () => {
  const groups = ['map.ahead', 'landing', 'firstRun', 'app', 'map', 'firstRun.nofix', 'app.nofix'];
  const maps = ['map', 'map.ahead'];
  const tapped = [];
  for (const profile of ['wifi', 'slow4g']) {
    const { together, alone } = jobsFor({ profile, temps: ['cold', 'warm'], groups, runs: 10 });
    assert.deepEqual(
      alone.map((job) => `${job.group} ${job.temp}`),
      ['map cold', 'map warm', 'map.ahead cold'],
    );
    assert.ok(together.every((job) => !maps.includes(job.group)));
    for (const temp of ['cold', 'warm']) {
      for (const group of groups.filter((name) => temp === 'cold' || name !== 'map.ahead')) {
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

test('a group timed only cold is refused when no cold run is asked for, before anything starts', () => {
  assert.deepEqual(neverTimed({ groups: ['map', 'map.ahead'], temps: ['warm'] }), ['map.ahead']);
  assert.deepEqual(neverTimed({ groups: ['map.ahead'], temps: ['cold', 'warm'] }), []);
  assert.deepEqual(neverTimed({ groups: USUAL_GROUPS, temps: ['warm'] }), []);
  const web = fileURLToPath(new URL('../../../scripts/perf/web.mjs', import.meta.url));
  const { status, stdout, stderr } = spawnSync(process.execPath, [web, '--group', 'map.ahead', '--temp', 'warm'], {
    encoding: 'utf8',
    timeout: 60_000,
  });
  assert.deepEqual([status, stdout, stderr], [2, '', 'map.ahead is timed only cold: add --temp cold\n']);
});

test('a run of the usual groups at both temperatures is the profile’s own file, and a part of it or more than it says what it holds', () => {
  const temps = ['cold', 'warm'];
  assert.ok(!USUAL_GROUPS.includes('map.ahead'));
  assert.equal(resultsName({ profile: 'wifi', groups: USUAL_GROUPS, temps }), 'web-wifi');
  assert.equal(resultsName({ profile: 'slow4g', groups: [...USUAL_GROUPS].reverse(), temps: ['warm', 'cold'] }), 'web-slow4g');
  assert.equal(resultsName({ profile: 'wifi', groups: ['map'], temps }), 'web-wifi-map-cold-warm');
  assert.equal(resultsName({ profile: 'wifi', groups: USUAL_GROUPS, temps: ['cold'] }), `web-wifi-${USUAL_GROUPS.join('-')}-cold`);
  assert.equal(
    resultsName({ profile: 'wifi', groups: ['map.ahead', ...USUAL_GROUPS], temps }),
    `web-wifi-map.ahead-${USUAL_GROUPS.join('-')}-cold-warm`,
  );
  assert.equal(
    resultsName({ profile: 'wifi', groups: ['map.ahead', ...USUAL_GROUPS.slice(1)], temps }),
    `web-wifi-map.ahead-${USUAL_GROUPS.slice(1).join('-')}-cold-warm`,
  );
});

test('a sum of waits on one page takes its layout shift from the last, which has counted them all', () => {
  const wait = (cls) => ({ ms: 10, requests: 2, bytes: 100, blocked: 1, cls });
  const waits = { open: wait(0.1), start: wait(0.1), finish: wait(0.15) };
  assert.deepEqual(sumOfWaits(waits), { ms: 30, requests: 6, bytes: 300, blocked: 3, cls: 0.15, waits, spans: Object.values(waits) });
});

function pageWith({ opacity, parentOpacity = '1', wanted = 'card', updated = '', banner = null }) {
  const parent = { opacity: parentOpacity, parentElement: null };
  const card = { opacity, parentElement: parent, textContent: '', getClientRects: () => [{}] };
  const frames = [];
  const kept = new Map([['perf-want', JSON.stringify([wanted])]]);
  const says = (textContent) => ({ ...card, textContent });
  const look = { updated, banner };
  const nodes = {
    '.app-card .where': () => says('To KR MRT'),
    '.app-card': () => card,
    '.updated': () => says(look.updated),
    '.offline': () => look.banner && says(look.banner),
  };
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
    document: { querySelector: (selector) => Object.entries(nodes).find(([part]) => selector.includes(part))?.[1]() ?? null },
    getComputedStyle: (node) => ({ opacity: node.opacity }),
    requestAnimationFrame: (f) => frames.push(f),
    addEventListener() {},
  };
  page.window = page;
  vm.runInNewContext(`(${installProbe})()`, page);
  return { card, parent, look, seen: () => page.__perf.seen, frame: () => frames.shift()() };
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

test('a kept card is never a fresh one, though it too says when it was updated', () => {
  for (const wanted of ['freshCard', 'placeCard']) {
    const page = pageWith({ opacity: '1', wanted, updated: 'Updating…' });
    page.frame();
    Object.assign(page.look, { updated: 'Updated 10:00 AM', banner: 'Slow connection. Showing the update from 10:00 AM.' });
    page.frame();
    assert.deepEqual({ ...page.seen() }, {}, wanted);
    page.look.banner = null;
    page.frame();
    assert.deepEqual({ ...page.seen() }, { [wanted]: 1_005 });
  }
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
