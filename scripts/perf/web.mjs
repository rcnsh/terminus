#!/usr/bin/env node
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { chromium, devices } from 'playwright';
import { PROFILES } from './profiles.mjs';
import { TEMPS, makeResult, median, p90, writeResults } from './results.mjs';
import { OUT, PORTS, ask, askJson, commitNow, inTurns, startLink, startStub } from './stack.mjs';
import { installProbe } from './web-page.mjs';

const { values: o } = parseArgs({
  options: {
    out: { type: 'string', default: OUT },
    runs: { type: 'string', default: '10' },
    jobs: { type: 'string' },
    profile: { type: 'string', multiple: true, default: Object.keys(PROFILES) },
    temp: { type: 'string', multiple: true, default: TEMPS },
    group: { type: 'string', multiple: true, default: ['landing', 'firstRun', 'app', 'map', 'firstRun.nofix', 'app.nofix'] },
  },
});
const RUNS = Number(o.runs);
const LONGEST_WAIT_MS = 30_000;
const LCP_SETTLES_MS = 500;
const APP_MARK_WITHIN_MS = 1_000;
const NO_FIX = '.nofix';
const AT_PGP = { latitude: 1.2915, longitude: 103.7828, accuracy: 10 };
const NOTES = {
  P2: 'The stub has no Turnstile keys, so the page loads no widget and waits for no check.',
  P1: 'Sum of the waits between taps, with nothing typed or chosen; waits holds each one.',
  P5: 'WebGL runs in software here, so drawing costs more than on a phone with a GPU.',
  P5c: 'WebGL runs in software here, so drawing costs more than on a phone with a GPU.',
};
const NAMES = {
  P1: 'fresh visit to first card',
  P2: 'start without an email',
  P3: 'relaunch to a card on screen',
  P3b: 'relaunch to a fresh card',
  'P4.nearby': 'open Nearby',
  'P4.stops': 'open Stops',
  'P4.settings': 'open Settings',
  'P4.now': 'back to Now',
  P5: 'map first frame (route lines)',
  P5b: 'pick a service to its live buses',
  P5c: 'map streets drawn',
  P6: 'save a profile change',
  P8: 'plan a trip to a favourite',
  P10: 'landing page largest paint',
};
for (const id of ['P1', 'P3b', 'P4.nearby', 'P4.now']) NAMES[`${id}${NO_FIX}`] = `${NAMES[id]}, no location fix`;
const PAGE_LOADS = new Set(['P3', 'P3b', 'P10']);

class PageCrashed extends Error {}

class Visits {
  constructor({ browser, link, temp, noFix }) {
    Object.assign(this, { browser, link, temp, noFix, taken: {}, broken: new Map(), run: 0, cookie: null, context: null, page: null });
  }

  async open() {
    this.context = await this.browser.newContext({
      ...devices['Pixel 7'],
      ...(this.noFix ? {} : { geolocation: AT_PGP }),
      permissions: ['geolocation'],
    });
    await this.context.addInitScript(installProbe);
    if (this.cookie) await this.context.addCookies([{ ...this.cookie, url: this.link.url }]);
  }

  async freshPage() {
    await this.page?.close();
    await this.link.quiet();
    await this.link.drop();
    this.page = await this.context.newPage();
  }

  async close() {
    await this.context.close();
    this.page = null;
    await this.link.drop();
  }

  async wait(name, since, metric = null) {
    const crash = Promise.withResolvers();
    const onCrash = (err) => crash.reject(new PageCrashed(err.message));
    this.page.on('pageerror', onCrash);
    const seen = this.page.waitForFunction((n) => window.__perf && n in window.__perf.seen, name, { timeout: LONGEST_WAIT_MS });
    seen.catch(() => {});
    try {
      await Promise.race([seen, crash.promise]);
    } finally {
      this.page.off('pageerror', onCrash);
    }
    const counts = await this.link.counts();
    const read = await this.page.evaluate(([n, s]) => window.__perf.read(n, s), [name, since]);
    const appMs = metric && (await this.appMeasure(metric, read.from));
    return { ...read, ms: read.at - read.from, appMs, requests: counts.requests, bytes: counts.upBytes + counts.downBytes };
  }

  async appMeasure(metric, from) {
    const found = this.page.waitForFunction(([m, f]) => window.__perf.appMeasure(m, f), [metric, from], { timeout: APP_MARK_WITHIN_MS });
    return found.then(
      (handle) => handle.jsonValue(),
      () => null,
    );
  }

  keep(id, taken) {
    (this.taken[this.noFix ? `${id}${NO_FIX}` : id] ??= []).push(taken);
  }

  async keepUnlessCrashed(id, taking) {
    try {
      this.keep(id, await taking);
    } catch (err) {
      if (!(err instanceof PageCrashed)) throw err;
      this.broken.set(this.noFix ? `${id}${NO_FIX}` : id, err.message);
    }
  }

  async load(path, name, metric) {
    await this.freshPage();
    await this.link.mark(`${path} ${this.run}`);
    await this.page.goto(path);
    return this.wait(name, 'load', metric);
  }

  async tap(selector, names, metric) {
    await this.link.quiet();
    await this.page.evaluate((wanted) => window.__perf.want(wanted), names);
    await this.link.mark(`${selector} ${this.run}`);
    await this.page.locator(selector).click();
    return this.wait(names[0], 'tap', metric);
  }
}

const SERVICES = ['D2', 'A1', 'K', 'R1'];
const TAB = (id) => `.tabbar [data-tab="${id}"]`;
const CONTINUE = '.ob-actions .btn.accent';

async function landing(v) {
  await v.freshPage();
  await v.link.mark(`/ ${v.run}`);
  await v.page.goto('/', { waitUntil: 'load' });
  await v.page.waitForTimeout(LCP_SETTLES_MS);
  await v.link.quiet();
  const { requests, upBytes, downBytes } = await v.link.counts();
  const { lcp, cls } = await v.page.evaluate(() => ({ lcp: window.__perf.lcp, cls: window.__perf.cls }));
  const blocked = await v.page.evaluate(() => window.__perf.long.reduce((sum, task) => sum + task.ms - 50, 0));
  v.keep('P10', { ms: lcp, lcp, cls, blocked, requests, bytes: upBytes + downBytes });
}

async function firstRun(v) {
  await v.context.clearCookies();
  const waits = {};
  waits.open = await v.load('/app/', 'signIn');
  waits.start = await v.tap('.signin-alt .link-btn', ['welcome'], 'start_tap_next_screen');
  if (!v.noFix) v.keep('P2', waits.start);
  waits.welcome = await v.tap(CONTINUE, ['step1']);
  waits.timetable = await v.tap(CONTINUE, ['step2']);
  waits.home = await v.tap(CONTINUE, ['step3']);
  waits.pace = await v.tap(CONTINUE, ['step4']);
  waits.finish = await v.tap(CONTINUE, ['card'], 'onboarding_first_card');
  const sum = (field) => Object.values(waits).reduce((total, wait) => total + wait[field], 0);
  v.keep('P1', { ms: sum('ms'), requests: sum('requests'), bytes: sum('bytes'), blocked: sum('blocked'), cls: sum('cls'), waits });
}

async function app(v) {
  const first = await v.load('/app/', 'card');
  v.keep('P3b', await v.wait('freshCard', 'load', 'launch_fresh_card'));
  v.keep('P3', { ...first, appMs: await v.appMeasure('launch_first_card', first.from) });
  v.keep('P4.stops', await v.tap(TAB('buses'), ['stops'], 'tab_switch'));
  v.keep('P4.settings', await v.tap(TAB('settings'), ['settings'], 'tab_switch'));
  await v.page.locator('.set-item[data-page="trips"]').click();
  v.keep('P6', await v.tap('#full-bus', ['saved'], 'profile_save'));
  v.keep('P4.now', await v.tap(TAB('now'), ['card'], 'tab_switch'));
  v.keep('P8', await v.tap('.app-chips button:text-is("KR MRT")', ['placeCard']));
  await v.keepUnlessCrashed('P4.nearby', v.tap(TAB('nearby'), ['nearby'], 'tab_switch'));
}

async function appNoFix(v) {
  await v.load('/app/', 'card');
  v.keep('P3b', await v.wait('freshCard', 'load', 'launch_fresh_card'));
  v.keep('P4.nearby', await v.tap(TAB('nearby'), ['nearbyNone']));
  v.keep('P4.now', await v.tap(TAB('now'), ['card'], 'tab_switch'));
}

async function map(v) {
  await v.load('/app/', 'freshCard');
  v.keep('P5', await v.tap(TAB('map'), ['routeLines', 'streets'], 'map_first_frame'));
  v.keep('P5c', await v.wait('streets', 'tap'));
  v.keep('P5b', await v.tap(`.map-pills button:has-text("${SERVICES[v.run % SERVICES.length]}")`, ['buses'], 'map_first_bus'));
}

const GROUPS = { landing, firstRun, app, map, 'firstRun.nofix': firstRun, 'app.nofix': appNoFix };

async function returningAccount() {
  const { token } = await askJson({ port: PORTS.stub, method: 'POST', path: '/__stub/session' });
  const profile = await askJson({ port: PORTS.stub, path: '/api/me/profile', headers: { authorization: `Bearer ${token}` } });
  const made = await ask({ port: PORTS.stub, method: 'POST', path: '/api/auth/anon/web', body: {} });
  const [name, value] = made.headers['set-cookie'][0].split(';')[0].split('=');
  await askJson({ port: PORTS.stub, method: 'PUT', path: '/api/me/profile', body: profile, headers: { cookie: `${name}=${value}` } });
  return { name, value };
}

async function measureGroup({ profile, group, temp, runs, shard }, listen) {
  const link = await startLink({ profile, tls: true, listen, log: join(o.out, 'logs', `web-${group}-${profile}-${temp}-${shard}.jsonl`) });
  const browser = await chromium.launch({
    args: [
      `--ignore-certificate-errors-spki-list=${link.spki}`,
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost',
      '--enable-unsafe-swiftshader',
    ],
  });
  const v = new Visits({ browser, link, temp, noFix: group.endsWith(NO_FIX) });
  const context = browser.newContext.bind(browser);
  browser.newContext = (options) => context({ ...options, baseURL: link.url });
  if (/^(app|map)/.test(group)) v.cookie = await returningAccount();
  try {
    if (temp === 'warm') {
      await v.open();
      for (let i = 0; i < 2; i++) await GROUPS[group](v);
      v.taken = {};
    }
    for (v.run = 1; v.run <= runs; v.run++) {
      if (temp === 'cold') await v.open();
      await GROUPS[group](v);
      if (temp === 'cold') await v.close();
    }
  } catch (err) {
    await v.page?.screenshot({ path: join(o.out, `failed-${group}-${profile}-${temp}.png`) }).catch(() => {});
    throw new Error(`${group} ${profile} ${temp}, run ${v.run}: ${err.message}`, { cause: err });
  } finally {
    await browser.close();
    link.stop();
  }
  console.log(`${group} ${profile} ${temp}: ${runs} runs`);
  for (const [id, why] of v.broken) console.log(`NOT MEASURED ${id} ${profile} ${temp}: the page crashed (${why})`);
  return Object.entries(v.taken)
    .filter(([id]) => !v.broken.has(id))
    .map(([id, taken]) => ({ id, taken, profile, temp }));
}

function merged(parts) {
  const whole = new Map();
  for (const { taken, ...rest } of parts) {
    const key = Object.values(rest).join(' ');
    if (!whole.has(key)) whole.set(key, { ...rest, taken: [] });
    whole.get(key).taken.push(...taken);
  }
  return [...whole.values()].map(resultOf);
}

const AT_ONCE = { wifi: 4, slow4g: 8 };
const COLD_SHARDS = {
  wifi: { landing: 1, firstRun: 1, app: 1, map: 1, 'firstRun.nofix': 1, 'app.nofix': 3 },
  slow4g: { landing: 1, firstRun: 2, app: 2, map: 5, 'firstRun.nofix': 2, 'app.nofix': 3 },
};
const SLOWEST_FIRST = ['map', 'app.nofix', 'app', 'firstRun.nofix', 'firstRun', 'landing'];
function jobsFor(profile) {
  const jobs = o.temp.flatMap((temp) =>
    o.group.flatMap((group) => {
      const shards = temp === 'cold' ? COLD_SHARDS[profile][group] : 1;
      return Array.from({ length: shards }, (_, shard) => {
        const runs = Math.floor(RUNS / shards) + (shard < RUNS % shards ? 1 : 0);
        return { profile, group, temp, runs, shard };
      });
    }),
  );
  return jobs.sort((a, b) => SLOWEST_FIRST.indexOf(a.group) - SLOWEST_FIRST.indexOf(b.group));
}

const appMsOf = (taken) => {
  const runs = taken.map((t) => t.appMs).filter((ms) => typeof ms === 'number');
  if (!runs.length) return {};
  const tenth = (ms) => Math.round(ms * 10) / 10;
  return { appMs: { runs: runs.map(tenth), median: tenth(median(runs)), p90: tenth(p90(runs)) } };
};

const middle = (taken, field) => Math.round(median(taken.map((t) => t[field] ?? 0)) * 1_000) / 1_000;

function resultOf({ id, taken, profile, temp }) {
  const waits = Object.keys(taken[0].waits ?? {}).map((name) => {
    const ms = taken.map((t) => t.waits[name].ms);
    return [
      name,
      {
        median: Math.round(median(ms)),
        p90: Math.round(p90(ms)),
        requests: median(taken.map((t) => t.waits[name].requests)),
        ...appMsOf(taken.map((t) => t.waits[name])),
      },
    ];
  });
  return makeResult({
    client: 'web',
    path: { id, name: NAMES[id] },
    profile,
    temp,
    runs: taken.map((t) => t.ms),
    ...appMsOf(taken),
    requests: middle(taken, 'requests'),
    bytes: Math.round(middle(taken, 'bytes')),
    ...(PAGE_LOADS.has(id) ? { lcp: Math.round(middle(taken, 'lcp')) } : {}),
    cls: middle(taken, 'cls'),
    totalBlockingMs: Math.round(middle(taken, 'blocked')),
    ...(waits.length ? { waits: Object.fromEntries(waits) } : {}),
    commit,
    where: 'stub+link',
    notes: NOTES[id] ?? NOTES[id.replace(NO_FIX, '')] ?? '',
  });
}

const commit = commitNow();
const stub = await startStub();
const whole = o.group.length === Object.keys(GROUPS).length && o.temp.length === TEMPS.length;
const part = whole ? '' : `-${[...o.group, ...o.temp].join('-')}`;
for (const profile of o.profile) {
  const parts = await inTurns(jobsFor(profile), PORTS.links.slice(0, Number(o.jobs ?? AT_ONCE[profile])), measureGroup);
  console.log(writeResults(o.out, `web-${profile}${part}`, merged(parts)));
}
stub.stop();
process.exit(0);
