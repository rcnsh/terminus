#!/usr/bin/env node
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { chromium, devices } from 'playwright';
import { startCanary } from './canary.mjs';
import { PROFILES } from './profiles.mjs';
import { TEMPS, makeResult, median, p90, writeResults } from './results.mjs';
import { takeRuns, wholePaths } from './runs.mjs';
import { OUT, PORTS, ask, askJson, commitNow, inTurns, startLink, startStub } from './stack.mjs';
import { installProbe, shiftClock } from './web-page.mjs';
import { NO_FIX, Steps, answered, jobsFor, painted, refused, serviceFor, teachingWednesday } from './web-runs.mjs';

const { values: o } = parseArgs({
  options: {
    out: { type: 'string', default: OUT },
    runs: { type: 'string', default: '10' },
    jobs: { type: 'string' },
    profile: { type: 'string', multiple: true, default: Object.keys(PROFILES) },
    temp: { type: 'string', multiple: true, default: TEMPS },
    group: { type: 'string', multiple: true, default: ['landing', 'firstRun', 'app', 'app.old', 'map', 'firstRun.nofix', 'app.nofix'] },
  },
});
const RUNS = Number(o.runs);
const LONGEST_WAIT_MS = 30_000;
const AHEAD_AFTER_MS = 11_000;
const LCP_SETTLES_MS = 500;
const APP_MARK_WITHIN_MS = 1_000;
const STARTS_AT = teachingWednesday(Date.now());
const AT_PGP = { latitude: 1.2915, longitude: 103.7828, accuracy: 10 };
const MAP_NOTE =
  'WebGL runs in software here, so drawing costs more than on a phone with a GPU. The whole map file, for offline, is downloaded after the map has drawn.';
const NOTES = {
  P2: 'The stub has no Turnstile keys, so the page loads no widget and waits for no check.',
  P1: 'Sum of the waits between taps, with nothing typed or chosen; waits holds each one.',
  P5: MAP_NOTE,
  P5c: MAP_NOTE,
  'P5.ahead': MAP_NOTE,
  'P5c.ahead': MAP_NOTE,
};
const NAMES = {
  P1: 'fresh visit to first card',
  P2: 'start without an email',
  P3: 'relaunch to a card on screen',
  P3b: 'relaunch to a fresh card',
  'P3.old': 'relaunch to a card on screen, the kept one 20 minutes old',
  'P3b.old': 'relaunch to a fresh card, the kept one 20 minutes old',
  'P4.nearby': 'open Nearby',
  'P4.stops': 'open Stops',
  'P4.settings': 'open Settings',
  'P4.now': 'back to Now',
  P5: 'map first frame (route lines)',
  P5b: 'pick a service to its live buses',
  P5c: 'map streets drawn',
  'P5.ahead': 'first map visit on Wi-Fi, ten seconds after a launch',
  'P5c.ahead': 'the same, to the streets',
  P6: 'save a profile change',
  P8: 'plan a trip to a favourite',
  P10: 'landing page largest paint',
};
for (const id of ['P1', 'P3b', 'P4.nearby', 'P4.now']) NAMES[`${id}${NO_FIX}`] = `${NAMES[id]}, no location fix`;
const PAGE_LOADS = new Set(['P3', 'P3b', 'P3.old', 'P3b.old', 'P10']);

class Visits {
  constructor({ link, temp, noFix, signedOut, clockShiftMs, cookie }) {
    const steps = new Steps({ noFix, onBroken: (id) => this.picture(id) });
    Object.assign(this, { link, temp, noFix, signedOut, clockShiftMs, cookie, steps, run: 0, browser: null, context: null, page: null });
  }

  async launch() {
    this.browser = await chromium.launch({
      args: [
        `--ignore-certificate-errors-spki-list=${this.link.spki}`,
        '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost',
        '--enable-unsafe-swiftshader',
      ],
    });
  }

  async quit() {
    await this.browser?.close().catch(() => {});
    Object.assign(this, { browser: null, context: null, page: null });
  }

  async open() {
    this.context = await this.browser.newContext({
      ...devices['Pixel 7'],
      baseURL: this.link.url,
      ...(this.noFix ? {} : { geolocation: AT_PGP }),
      permissions: ['geolocation'],
      timezoneId: 'Asia/Singapore',
    });
    await this.context.addInitScript(shiftClock, this.clockShiftMs);
    await this.context.addInitScript(installProbe);
    if (this.cookie) await this.context.addCookies([{ ...this.cookie, url: this.link.url }]);
  }

  heed({ failed }) {
    const why = refused(failed, { signedOut: this.signedOut });
    if (why) this.steps.spoiled(why);
  }

  async mark(name) {
    this.heed(await this.link.mark(`${name} ${this.run}`));
  }

  take(id, measure) {
    return this.steps.take(id, async () => {
      try {
        return await measure();
      } finally {
        this.heed(await this.link.counts());
      }
    });
  }

  async freshPage() {
    await this.page?.close();
    await this.link.quiet();
    await this.link.drop();
    this.page = await this.context.newPage();
    await this.link.mark('new page');
    this.steps.newPage();
    this.crash = Promise.withResolvers();
    this.crash.promise.catch(() => {});
    this.page.on('pageerror', (err) => {
      this.steps.crashed(err);
      this.crash.reject(err);
    });
  }

  async picture(id) {
    const path = join(o.out, `failed-${id}-${this.link.profile}-${this.temp}.png`);
    await this.page?.screenshot({ path }).catch(() => {});
  }

  async close() {
    await this.context.close();
    Object.assign(this, { context: null, page: null });
    await this.link.drop();
  }

  async wait(name, since, metric = null) {
    const seen = this.page.waitForFunction((n) => window.__perf && n in window.__perf.seen, name, { timeout: LONGEST_WAIT_MS });
    seen.catch(() => {});
    await Promise.race([this.crash.promise, seen]);
    const counts = await this.link.counts();
    const read = await this.page.evaluate(([n, s]) => window.__perf.read(n, s), [name, since]);
    const appMs = metric && (await this.appMeasure(metric, read.from));
    return { ...read, to: read.at, ms: read.at - read.from, appMs, requests: counts.requests, bytes: counts.upBytes + counts.downBytes };
  }

  async appMeasure(metric, from) {
    const found = this.page.waitForFunction(([m, f]) => window.__perf.appMeasure(m, f), [metric, from], { timeout: APP_MARK_WITHIN_MS });
    return found.then(
      (handle) => handle.jsonValue(),
      () => null,
    );
  }

  async load(path, name, metric) {
    await this.mark(path);
    answered(await this.page.goto(path));
    return this.wait(name, 'load', metric);
  }

  async tap(selector, names, metric) {
    await this.link.quiet();
    await this.page.evaluate((wanted) => window.__perf.want(wanted), names);
    await this.mark(selector);
    await this.page.locator(selector).click();
    return this.wait(names[0], 'tap', metric);
  }
}

const TAB = (id) => `.tabbar [data-tab="${id}"]`;
const CONTINUE = '.ob-actions .btn.accent';

async function landing(v) {
  await v.freshPage();
  await v.take('P10', async () => {
    await v.mark('/');
    answered(await v.page.goto('/', { waitUntil: 'load' }));
    await v.page.waitForTimeout(LCP_SETTLES_MS);
    await v.link.quiet();
    const { requests, upBytes, downBytes } = await v.link.counts();
    const { from, lcp, cls } = await v.page.evaluate(() => ({
      from: performance.timeOrigin,
      lcp: window.__perf.lcp,
      cls: window.__perf.cls,
    }));
    const blocked = await v.page.evaluate(() => window.__perf.long.reduce((sum, task) => sum + task.ms - 50, 0));
    return { from, to: from + lcp, ms: painted(lcp), lcp, cls, blocked, requests, bytes: upBytes + downBytes };
  });
}

async function firstRun(v) {
  await v.context.clearCookies();
  const waits = {};
  const start = async () => {
    waits.open = await v.load('/app/', 'signIn');
    waits.start = await v.tap('.signin-alt .link-btn', ['welcome'], 'start_tap_next_screen');
    return waits.start;
  };
  await v.freshPage();
  if (!v.noFix) await v.take('P2', start);
  await v.take('P1', async () => {
    if (v.noFix) await start();
    waits.welcome = await v.tap(CONTINUE, ['step1']);
    waits.timetable = await v.tap(CONTINUE, ['step2']);
    waits.home = await v.tap(CONTINUE, ['step3']);
    waits.pace = await v.tap(CONTINUE, ['step4']);
    waits.finish = await v.tap(CONTINUE, ['card'], 'onboarding_first_card');
    const sum = (field) => Object.values(waits).reduce((total, wait) => total + wait[field], 0);
    return {
      ms: sum('ms'),
      requests: sum('requests'),
      bytes: sum('bytes'),
      blocked: sum('blocked'),
      cls: sum('cls'),
      waits,
      spans: Object.values(waits),
    };
  });
}

async function app(v) {
  const { steps } = v;
  await v.freshPage();
  await v.take('P3', () => v.load('/app/', 'card'));
  await v.take('P3b', () => v.wait('freshCard', 'load', 'launch_fresh_card'));
  const first = steps.items.find(({ id }) => id === 'P3');
  if (first && !steps.stoppedAt) first.appMs = await v.appMeasure('launch_first_card', first.from);
  await v.take('P4.stops', () => v.tap(TAB('buses'), ['stops'], 'tab_switch'));
  await v.take('P4.settings', () => v.tap(TAB('settings'), ['settings'], 'tab_switch'));
  await v.take('P6', async () => {
    await v.page.locator('.set-item[data-page="trips"]').click();
    return v.tap('#full-bus', ['saved'], 'profile_save');
  });
  await v.take('P4.now', () => v.tap(TAB('now'), ['card'], 'tab_switch'));
  await v.take('P8', () => v.tap('.app-chips button:text-is("KR MRT")', ['placeCard']));
  await v.take('P4.nearby', () => v.tap(TAB('nearby'), ['nearby'], 'tab_switch'));
}

async function appNoFix(v) {
  await v.freshPage();
  await v.take('P3b', async () => {
    await v.load('/app/', 'card');
    return v.wait('freshCard', 'load', 'launch_fresh_card');
  });
  await v.take('P4.nearby', () => v.tap(TAB('nearby'), ['nearbyAnswer']));
  await v.take('P4.now', () => v.tap(TAB('now'), ['card'], 'tab_switch'));
}

async function ageKeptCard(minutes) {
  const cache = await caches.open('data-v3');
  const key = (await cache.keys()).find(({ url }) => url.includes('/api/me/next?'));
  if (!key) return false;
  const kept = await cache.match(key);
  const answer = await kept.json();
  const back = (iso) => new Date(Date.parse(iso) - minutes * 60_000).toISOString();
  answer.asOf = back(answer.asOf);
  answer.card.staleAt = back(answer.card.staleAt);
  await cache.put(key, new Response(JSON.stringify(answer), { headers: kept.headers }));
  return true;
}

async function appOld(v) {
  for (let aged = false, visits = 0; !aged; visits++) {
    if (visits === 3) throw new Error('no card is kept after three visits');
    await v.freshPage();
    await v.load('/app/', 'freshCard');
    await v.page.evaluate(() => navigator.serviceWorker.ready);
    await v.link.quiet();
    aged = await v.page.evaluate(ageKeptCard, 20);
  }
  await v.freshPage();
  await v.take('P3.old', () => v.load('/app/', 'anyCard', 'launch_old_card'));
  await v.take('P3b.old', () => v.wait('freshCard', 'load', 'launch_fresh_card'));
}

async function map(v) {
  await v.freshPage();
  await v.take('P5', async () => {
    await v.load('/app/', 'freshCard');
    return v.tap(TAB('map'), ['routeLines', 'streets'], 'map_first_frame');
  });
  await v.take('P5c', () => v.wait('streets', 'tap'));
  await v.take('P5b', () => v.tap(`.map-pills button:has-text("${serviceFor(v.run)}")`, ['buses'], 'map_first_bus'));
}

async function mapAhead(v) {
  await v.context.addInitScript(() => Object.defineProperty(navigator, 'connection', { value: { type: 'wifi', saveData: false } }));
  await v.freshPage();
  await v.load('/app/', 'freshCard');
  await v.page.evaluate(() => navigator.serviceWorker.ready);
  await v.link.quiet();
  await v.freshPage();
  await v.load('/app/', 'freshCard');
  await v.page.waitForTimeout(AHEAD_AFTER_MS);
  await v.link.quiet();
  await v.take('P5.ahead', () => v.tap(TAB('map'), ['routeLines', 'streets'], 'map_first_frame'));
  await v.take('P5c.ahead', () => v.wait('streets', 'tap'));
}

const GROUPS = { 'map.ahead': mapAhead, landing, firstRun, app, 'app.old': appOld, map, 'firstRun.nofix': firstRun, 'app.nofix': appNoFix };

async function returningAccount() {
  const { token } = await askJson({ port: PORTS.stub, method: 'POST', path: '/__stub/session' });
  const profile = await askJson({ port: PORTS.stub, path: '/api/me/profile', headers: { authorization: `Bearer ${token}` } });
  const made = await ask({ port: PORTS.stub, method: 'POST', path: '/api/auth/anon/web', body: {} });
  const [name, value] = made.headers['set-cookie'][0].split(';')[0].split('=');
  await askJson({ port: PORTS.stub, method: 'PUT', path: '/api/me/profile', body: profile, headers: { cookie: `${name}=${value}` } });
  return { name, value };
}

async function measureGroup({ profile, group, temp, runs, shard, firstRun }, { clockShiftMs, canary, lost }, listen) {
  const job = `${group} ${profile} ${temp}`;
  const began = performance.now();
  let link;
  let v;
  const pass = async ({ warming = false } = {}) => {
    const from = canary.now();
    await GROUPS[group](v);
    const whole = { from, to: canary.now() };
    const items = v.steps.finish({ warming, stalled: v.steps.failed !== null && (await canary.stalledIn(whole)) });
    return group === 'map' ? items.map((item) => ({ ...item, spans: [whole] })) : items;
  };
  const visit = async (missing) => {
    v.run = firstRun + runs - missing;
    v.steps.begin();
    try {
      if (!v.browser?.isConnected()) {
        await v.quit();
        await v.launch();
      }
      if (!v.context) {
        await v.open();
        if (temp === 'warm') for (let i = 0; i < 2; i++) await pass({ warming: true });
      }
      const items = await pass();
      if (temp === 'cold') await v.close();
      return items.map((item) => ({ ...item, profile, temp }));
    } catch (err) {
      await v.quit();
      throw err;
    }
  };
  try {
    link = await startLink({
      profile,
      tls: true,
      workerClockMs: clockShiftMs,
      listen,
      log: join(o.out, 'logs', `web-${group}-${profile}-${temp}-${shard}.jsonl`),
    });
    const cookie = /^(app|map)/.test(group) ? await returningAccount() : null;
    v = new Visits({ link, temp, noFix: group.endsWith(NO_FIX), signedOut: group.startsWith('firstRun'), clockShiftMs, cookie });
    const { parts, why } = await takeRuns({ runs, visit, canary, say: (text) => console.log(`${job}, ${text}`) });
    if (why) lost.push(`${job}: ${why}`);
    console.log(`${job}: ${runs} runs in ${Math.round((performance.now() - began) / 1_000)} s`);
    return parts;
  } catch (err) {
    lost.push(`${job}: ${err.message}`);
    return [];
  } finally {
    await v?.quit();
    await link?.stop();
  }
}

const appMsOf = (taken) => {
  const runs = taken.map((t) => t.appMs).filter((ms) => typeof ms === 'number');
  if (!runs.length) return {};
  const tenth = (ms) => Math.round(ms * 10) / 10;
  return { appMs: { runs: runs.map(tenth), median: tenth(median(runs)), p90: tenth(p90(runs)) } };
};

const middle = (taken, field) => Math.round(median(taken.map((t) => t[field] ?? 0)) * 1_000) / 1_000;

function resultOf({ id, taken, profile, temp, retaken, retried }) {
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
    retaken,
    retried,
    commit,
    where: 'stub+link',
    clock: STARTS_AT,
    notes: NOTES[id] ?? NOTES[id.replace(NO_FIX, '')] ?? '',
  });
}

async function startPinnedStub() {
  const stub = await startStub(PORTS.stub, { STUB_NOW: STARTS_AT });
  const { headers } = await ask({ port: PORTS.stub, path: '/api/auth/config' });
  return { ...stub, clockShiftMs: Date.parse(headers.date) - Date.now() };
}

const AT_ONCE = { wifi: 4, slow4g: 8 };
const commit = commitNow();
const everything = o.group.length === Object.keys(GROUPS).length && o.temp.length === TEMPS.length;
const part = everything ? '' : `-${[...o.group, ...o.temp].join('-')}`;
const canary = await startCanary();
const lost = [];
for (const profile of o.profile) {
  const stub = await startPinnedStub();
  const measure = (job, port) => measureGroup(job, { clockShiftMs: stub.clockShiftMs, canary, lost }, port);
  const { together, alone } = jobsFor({ profile, temps: o.temp, groups: o.group, runs: RUNS });
  const parts = [
    ...(await inTurns(together, PORTS.links.slice(0, Number(o.jobs ?? AT_ONCE[profile])), measure)),
    ...(await inTurns(alone, PORTS.links.slice(0, Number(o.jobs ?? 1)), measure)),
  ];
  const { whole, lost: short } = wholePaths(parts, RUNS);
  lost.push(...short);
  if (whole.length) console.log(writeResults(o.out, `web-${profile}${part}`, whole.map(resultOf)));
  await stub.stop();
}
canary.stop();
for (const why of lost) console.log(`NOT MEASURED ${why}`);
console.log(`stalls: ${canary.stalls.length}`);
process.exit(lost.length ? 1 : 0);
