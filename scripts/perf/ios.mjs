#!/usr/bin/env node
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { loadavg } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { parseArgs, promisify } from 'node:util';
import { parseLogLine, sumOfWaits, summaryOf, trafficBetween } from './ios-log.mjs';
import { Loopback } from './loopback.mjs';
import { PROFILES } from './profiles.mjs';
import { TEMPS, makeResult, median, writeResults } from './results.mjs';
import { OUT, PORTS, ROOT, askJson, ask, commitNow, pause, startLink, startStub } from './stack.mjs';

const BUILT = join(ROOT, 'apps/ios/build/bench');
const { values: o } = parseArgs({
  options: {
    'agent-device': { type: 'string', default: process.env.AGENT_DEVICE ?? '' },
    udid: { type: 'string', default: process.env.UDID ?? '' },
    simctl: { type: 'string', default: 'simlock simctl' },
    app: { type: 'string', default: join(BUILT, 'Build/Products/Debug-iphonesimulator/Terminus.app') },
    'stub-port': { type: 'string', default: String(PORTS.stub) },
    'link-port': { type: 'string', default: String(PORTS.links[0]) },
    out: { type: 'string', default: OUT },
    runs: { type: 'string', default: '10' },
    profile: { type: 'string', multiple: true, default: Object.keys(PROFILES) },
    temp: { type: 'string', multiple: true, default: TEMPS },
    group: { type: 'string', multiple: true },
    again: { type: 'boolean', default: false },
    report: { type: 'boolean', default: false },
  },
});

const RUNS = Number(o.runs);
const APP = 'sh.rcn.terminus';
const LOG = 'sh.rcn.terminus.perf';
const BENCH = 'sh.rcn.terminus.bench';
const AT_PGP = '1.2915,103.7828';
const [STUB, LINK] = [Number(o['stub-port']), Number(o['link-port'])];
const SERVER = `http://127.0.0.1:${LINK}`;
const LONGEST_WAIT_MS = 40_000;
const TRIES = 3;
const REACH_TRIES = 6;
const REACH_AGAIN_MS = 5_000;
const RECENT_FIX_MS = 500;
const RECIPE = 'Debug, -O, whole module, no debug dylib';
const VARIABLES = ['API_BASE', 'LANG', 'BENCH', 'RESET', 'TOKEN', 'EMAIL', 'BENCH_BUILD'].map((name) => `TERMINUS_${name}`);

const NAMES = {
  start: 'launch to the first frame, from didFinishLaunching',
  'start.process': 'launch to the first frame, from process start',
  P1: 'fresh install to first card',
  P2: 'start without an email',
  'P2.question': 'start without an email, to the first question',
  P3: 'relaunch to a card on screen, from didFinishLaunching',
  'P3.process': 'relaunch to a card on screen, from process start',
  P3b: 'relaunch to a fresh card, from didFinishLaunching',
  'P3b.process': 'relaunch to a fresh card, from process start',
  'P4.nearby': 'open Nearby',
  'P4.stops': 'open Stops',
  'P4.settings': 'open Settings',
  'P4.now': 'back to Now',
  P5: 'map first frame (route lines)',
  P5b: 'pick a service to its live buses',
  P5c: 'map streets drawn',
  'P5.first': 'map first frame, first ever',
  'P5c.first': 'map streets drawn, first ever',
  P6: 'save a profile change',
  'P6.shown': 'a profile change shown',
  P7: 'widget reload, asked to ready',
  'P7.provider': "widget reload, the provider's own time",
  P8: 'plan a trip to a favourite',
  'P8.live': 'switch the Live Activity on',
};
const nameOf = (id) => (id.endsWith('.nofix') ? `${NAMES[id.slice(0, -6)]}, no location fix` : NAMES[id]);

const exec = promisify(execFile);
class LeaseGone extends Error {}
class Unreachable extends LeaseGone {}
class LogEnded extends LeaseGone {}
class WrongState extends Error {}

const [simctlCommand, ...simctlArgs] = o.simctl.split(' ');

class Phone {
  constructor(udid) {
    this.udid = udid;
    this.marks = [];
    this.waiters = new Set();
    this.deaf = Promise.withResolvers();
    this.deaf.promise.catch(() => {});
  }

  static async drive(...args) {
    for (let tries = 1; ; tries++) {
      try {
        return await Phone.ask(args);
      } catch (err) {
        if (!(err instanceof Unreachable) || tries === REACH_TRIES) throw err;
        await pause(REACH_AGAIN_MS);
      }
    }
  }

  static async ask(args) {
    const { stdout } = await exec(o['agent-device'], args, { cwd: ROOT, timeout: 90_000 }).catch((err) => {
      const said = `${err.stdout ?? ''}${err.stderr ?? ''}` || err.message;
      if (/not reachable/.test(said)) throw new Unreachable(said);
      if (/lease|ENOENT|SESSION_NOT_FOUND|DEVICE_NOT_FOUND/.test(said)) throw new LeaseGone(said);
      throw new Error(`agent-device ${args.join(' ')}: ${said.split('\n')[0]}`);
    });
    return stdout;
  }

  async simctl(name, ...args) {
    const { stdout } = await exec(simctlCommand, [...simctlArgs, name, this.udid, ...args], { timeout: 60_000 });
    return stdout.trim();
  }

  launchctl(...args) {
    return this.simctl('spawn', 'launchctl', ...args);
  }

  async env(values) {
    for (const [name, value] of Object.entries(values)) {
      await (value === null ? this.launchctl('unsetenv', `TERMINUS_${name}`) : this.launchctl('setenv', `TERMINUS_${name}`, value));
    }
  }

  signal(name) {
    return this.simctl('spawn', 'notifyutil', '-p', `${BENCH}.${name}`);
  }

  listen() {
    const predicate = `subsystem == "${LOG}"`;
    const args = [...simctlArgs, 'spawn', this.udid, 'log', 'stream', '--style', 'ndjson', '--predicate', predicate];
    this.stream = spawn(simctlCommand, args, { stdio: ['ignore', 'pipe', 'ignore'] });
    return new Promise((ready, fail) => {
      this.stream.on('exit', () => {
        const gone = new LogEnded('the simulator’s log stream ended: the lease is over, or something stopped it');
        this.deaf.reject(gone);
        fail(gone);
      });
      createInterface({ input: this.stream.stdout }).on('line', (line) => {
        if (line.startsWith('Filtering')) ready();
        const mark = parseLogLine(line);
        if (!mark) return;
        this.marks.push(mark);
        for (const waiter of this.waiters) waiter();
      });
    });
  }

  silence() {
    this.stream?.kill();
  }

  mark(metric, since, wanted = () => true) {
    const heard = this.heard(metric, since, wanted);
    return Promise.race([heard, this.deaf.promise]);
  }

  heard(metric, since, wanted) {
    const found = () => this.marks.find((m) => m.metric === metric && m.from >= since && wanted(m));
    return new Promise((done, fail) => {
      const look = () => {
        const mark = found();
        if (!mark) return;
        this.waiters.delete(look);
        clearTimeout(late);
        done(mark);
      };
      const late = setTimeout(() => {
        this.waiters.delete(look);
        const seen = this.marks.filter((m) => m.from >= since).map((m) => `${m.metric} ${m.start}`);
        fail(new Error(`no ${metric} within ${LONGEST_WAIT_MS / 1_000} s, only ${seen.join(', ') || 'silence'}`));
      }, LONGEST_WAIT_MS);
      this.waiters.add(look);
      look();
    });
  }

  marksSince(metric, since) {
    return this.marks.filter((m) => m.metric === metric && m.from >= since);
  }
}

const button = (label) => `role=button label="${label}"`;
const id = (name) => `id="${name}"`;
const SERVICES = ['D2', 'A1', 'A2', 'D1'];

class Bench {
  constructor({ phone, link, temp, fix }) {
    Object.assign(this, { phone, link, temp, fix, run: 0, suffix: fix ? '' : '.nofix' });
  }

  traffic(from, until) {
    const lines = readFileSync(this.link.log, 'utf8').split('\n').filter(Boolean);
    return trafficBetween(
      lines.map((line) => JSON.parse(line)),
      from,
      until,
    );
  }

  async took(mark, ms = mark.ms) {
    await this.link.quiet();
    return { ms, ...this.traffic(mark.from, mark.until) };
  }

  async tap(target) {
    await this.link.quiet();
    const since = Date.now();
    await Phone.drive('press', ...[target].flat());
    return since;
  }

  async tapUntil(target, metric) {
    return this.phone.mark(metric, await this.tap(target));
  }

  async tapped(target, metric) {
    return this.took(await this.tapUntil(target, metric));
  }

  async place() {
    if (this.fix) return this.phone.simctl('location', 'set', AT_PGP);
    await this.phone.simctl('location', 'clear');
    await this.phone.launchctl('stop', 'com.apple.locationd');
  }

  async checkFix(since) {
    const [asked] = this.phone.marksSince('location_wait', since);
    const right = asked && (this.fix ? asked.fix === 'yes' && asked.ms < RECENT_FIX_MS : asked.fix === 'no');
    if (!right) throw new WrongState(`location was ${asked ? `${asked.fix} after ${asked.ms} ms` : 'never asked for'}`);
  }

  async relaunch() {
    await Promise.all([this.link.quiet(), this.phone.checkServer()]);
    await this.link.drop();
    const since = Date.now();
    await Phone.drive('open', APP, '--relaunch', '--no-snapshot');
    return since;
  }

  async signIn() {
    const { token, email } = await askJson({ port: STUB, method: 'POST', path: '/__stub/session' });
    this.token = token;
    await this.phone.env({ RESET: '1', TOKEN: token, EMAIL: email });
    const since = await this.relaunch();
    await this.phone.mark('launch_fresh_card', since);
    await this.link.quiet();
    await this.phone.env({ RESET: null, TOKEN: null, EMAIL: null });
  }

  async openSignedIn(classInMin = 50) {
    await ask({ port: STUB, method: 'POST', path: `/__stub/class?in=${classInMin}` });
    await this.place();
    const since = await this.relaunch();
    await this.phone.mark('launch_fresh_card', since);
    await this.link.quiet();
    return since;
  }

  async launchTimes(since) {
    const [frame, card, fresh] = await Promise.all(
      ['launch_first_frame', 'launch_first_card', 'launch_fresh_card'].map((metric) => this.phone.mark(metric, since)),
    );
    await this.checkFix(since);
    const cold = this.temp === 'cold';
    const taken = {};
    for (const [path, mark] of [
      ['start', frame],
      ['P3', card],
      ['P3b', fresh],
    ]) {
      if (cold) taken[`${path}.process`] = await this.took(mark);
      taken[path] = await this.took(mark, cold ? Number(mark.since_launched) : mark.ms);
    }
    if (this.fix) return taken;
    return Object.fromEntries(Object.entries(taken).filter(([path]) => path.startsWith('P3b')));
  }
}

const setup = {
  async before(b) {
    if (b.temp === 'warm') await setup.fresh(b);
  },
  async once(b) {
    await b.place();
    if (b.temp === 'cold') return setup.fresh(b);
    await b.link.quiet();
    await b.phone.signal('sign-out');
    await Phone.drive('wait', id('welcome.start'), '10000');
    return setup.walk(b, {});
  },
  async fresh(b) {
    await b.link.quiet();
    await Phone.drive('settings', 'clear-app-state', APP);
    await b.phone.env({ RESET: '1', TOKEN: null, EMAIL: null });
    const opened = await b.phone.mark('launch_first_frame', await b.relaunch());
    return setup.walk(b, { open: await b.took(opened, Number(opened.since_launched)) });
  },
  async walk(b, waits) {
    const began = await b.tap(id('welcome.start'));
    const question = await b.took(await b.phone.mark('setup_question', began));
    waits.start = await b.took(await b.phone.mark('start_tap_next_screen', began));
    waits.home = await b.tapped(id('setup.later'), 'setup_step_1');
    waits.classes = await b.tapped(id('setup.later'), 'setup_step_2');
    waits.pace = await b.tapped(id('setup.next'), 'setup_step_3');
    waits.alerts = await b.tapped(id('setup.next'), 'onboarding_first_card');
    await b.checkFix(began);
    const whole = { P1: sumOfWaits(waits) };
    return b.fix ? { ...whole, P2: waits.start, 'P2.question': question } : whole;
  },
};

const open = {
  async before(b) {
    await b.signIn();
    if (b.temp === 'warm') await b.openSignedIn();
  },
  async once(b) {
    if (b.temp === 'cold') return b.launchTimes(await b.openSignedIn());
    await b.place();
    await Phone.drive('home');
    await b.link.quiet();
    await pause(1_000);
    const since = Date.now();
    await Phone.drive('open', APP, '--no-snapshot');
    return b.launchTimes(since);
  },
};

const tabs = {
  async before(b) {
    await b.signIn();
    if (b.temp === 'cold') return;
    await b.openSignedIn();
    await tabs.once(b);
  },
  async once(b) {
    if (b.temp === 'cold') await b.openSignedIn();
    else await b.place();
    const nearby = await b.tap(button('Nearby'));
    const taken = { 'P4.nearby': await b.took(await b.phone.mark('tab_switch_nearby', nearby)) };
    if (b.temp === 'cold') await b.checkFix(nearby);
    if (b.fix) {
      taken['P4.stops'] = await b.tapped(button('Stops'), 'tab_switch_buses');
      taken['P4.settings'] = await b.tapped(button('Settings'), 'tab_switch_settings');
      Object.assign(taken, await savePace(b));
    }
    taken['P4.now'] = await b.tapped(button('Now'), 'tab_switch_now');
    if (!b.fix) return taken;
    taken.P8 = await b.tapped(button('KR MRT'), 'place_card');
    if (b.temp === 'warm') await b.tap(button('Next'));
    return taken;
  },
};

async function savePace(b) {
  const { walkPace } = await askJson({ port: STUB, path: '/api/me/profile', headers: { authorization: `Bearer ${b.token}` } });
  await b.tap(id('settings.tile.trips'));
  await Phone.drive('wait', button('Fast'), '10000');
  const since = await b.tap(button(walkPace === 'fast' ? 'Slow' : 'Fast'));
  const saved = await b.phone.mark('profile_save', since);
  const taken = { P6: await b.took(saved), 'P6.shown': await b.took(await b.phone.mark('profile_shown', since)) };
  await b.tap(id('settings.back'));
  return taken;
}

async function openMap(b) {
  const tapped = await b.tap(button('Map'));
  const [frame, streets] = await Promise.all(['map_first_frame', 'map_streets'].map((metric) => b.phone.mark(metric, tapped)));
  return { P5: await b.took(frame), P5c: await b.took(streets) };
}

const map = {
  async before(b) {
    await b.signIn();
    await b.openSignedIn();
    await openMap(b);
    await b.tapUntil(button('Now'), 'tab_switch_now');
  },
  async once(b) {
    if (b.temp === 'cold') await b.openSignedIn();
    const taken = await openMap(b);
    taken.P5b = await b.tapped(id(`map.pill.${SERVICES[b.run % SERVICES.length]}`), 'map_first_bus');
    if (b.temp === 'warm') await b.tapUntil(button('Now'), 'tab_switch_now');
    return taken;
  },
};

const MAP_FILES = ['Application Support/map', `Application Support/${APP}/.mapbox`, `Caches/${APP}`];
const mapFirst = {
  temps: ['cold'],
  before: (b) => b.signIn(),
  async once(b) {
    const data = await b.phone.simctl('get_app_container', APP, 'data');
    await b.phone.simctl('terminate', APP).catch(() => {});
    for (const kept of MAP_FILES) rmSync(join(data, 'Library', kept), { recursive: true, force: true });
    await b.openSignedIn();
    const { P5, P5c } = await openMap(b);
    return { 'P5.first': P5, 'P5c.first': P5c };
  },
};

const TRIP_DUE_MIN = 20;
const LIVE_SWITCH = ['340', '404'];
const live = {
  async openPage(b) {
    await b.openSignedIn(TRIP_DUE_MIN);
    await b.tapUntil(button('Settings'), 'tab_switch_settings');
    await b.tap(id('settings.tile.notifications'));
    await Phone.drive('wait', id('settings.liveActivity'), '10000');
  },
  async before(b) {
    await b.signIn();
    if (b.temp === 'warm') await live.openPage(b);
  },
  async once(b) {
    if (b.temp === 'cold') await live.openPage(b);
    const taken = { 'P8.live': await b.took(await b.phone.mark('live_trip', await b.tap(LIVE_SWITCH))) };
    await b.tap(LIVE_SWITCH);
    await b.link.quiet();
    return taken;
  },
};

const WIDGET_FOUND_AT = ['125', '255'];
const widgets = {
  async before(b) {
    await b.signIn();
    await b.openSignedIn();
    await Phone.drive('open', 'com.apple.springboard', '--no-snapshot');
    const shown = await Phone.drive('snapshot', '-i');
    if (!/Leave by|Leave now|Next bus/.test(shown)) await widgets.add();
    await b.openSignedIn();
    await b.tapUntil(button('Settings'), 'tab_switch_settings');
  },
  async add() {
    await Phone.drive('longpress', '200', '560', '1500');
    await Phone.drive('press', button('Edit'), '--settle');
    await Phone.drive('press', 'role=cell label="Add Widget"', '--settle');
    await Phone.drive('fill', 'label="Search Widgets" editable=true', 'terminus', '--settle');
    await Phone.drive('press', ...WIDGET_FOUND_AT, '--settle');
    await Phone.drive('press', button('Add Widget'), '--settle');
    await Phone.drive('press', button('Done'), '--settle');
  },
  async once(b) {
    await Phone.drive('home');
    await b.link.quiet();
    if (b.temp === 'cold') {
      await exec('pkill', ['-f', `${b.phone.udid}.*TerminusWidgets`]).catch(() => {});
      await b.link.drop();
    }
    await pause(500);
    const since = Date.now();
    await b.phone.signal('reload-widgets');
    await Phone.drive('open', APP, '--no-snapshot');
    const asked = await b.phone.mark('widgets_asked', since);
    const ready = await b.phone.mark('widget_timeline', asked.from);
    const whole = { from: asked.from, until: ready.until };
    return { P7: await b.took(whole, whole.until - whole.from), 'P7.provider': await b.took(ready) };
  },
};

const GROUPS = { setup, open, tabs, map, mapFirst, live, widgets };
const NO_FIX = ['setup', 'open', 'tabs'];

function jobsFor() {
  const names = [...Object.keys(GROUPS), ...NO_FIX.map((name) => `${name}.nofix`)];
  const wanted = o.group ?? names;
  const unknown = wanted.filter((name) => !names.includes(name));
  if (unknown.length) throw new Error(`unknown group ${unknown.join(', ')}: use ${names.join(', ')}`);
  return o.profile.flatMap((profile) =>
    wanted.flatMap((name) => {
      const group = GROUPS[name.replace('.nofix', '')];
      const temps = (group.temps ?? TEMPS).filter((temp) => o.temp.includes(temp));
      return temps.map((temp) => ({ profile, name, group, temp, fix: !name.endsWith('.nofix') }));
    }),
  );
}

function builtApp() {
  const file = readFileSync(join(o.app, 'Terminus'));
  if (!file.includes(BENCH))
    throw new Error(`${o.app} is not a Debug build: it would call terminus.run. Run apps/ios/scripts/bench-build.sh`);
  return createHash('sha256').update(file).digest('hex').slice(0, 12);
}

const keptFile = ({ profile, name, temp }) => join(o.out, 'ios-runs', `${profile}-${name}-${temp}.json`);

function kept(job, build) {
  const file = keptFile(job);
  const saved = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
  return saved?.build === build ? saved : { build, load: [], redone: 0, stalled: 0, taken: [] };
}

function keep(job, saved) {
  mkdirSync(join(o.out, 'ios-runs'), { recursive: true });
  writeFileSync(keptFile(job), JSON.stringify(saved));
}

async function prepare(phone, build) {
  if ((await phone.launchctl('getenv', 'TERMINUS_BENCH_BUILD').catch(() => '')) !== build) {
    await phone.env({ API_BASE: SERVER, LANG: 'en', BENCH: '1', RESET: '1', TOKEN: null, EMAIL: null });
    await phone.checkServer();
    await Phone.drive('install', APP, resolve(o.app));
    await phone.simctl('privacy', 'grant', 'location', APP);
    await Phone.drive('open', APP, '--relaunch', '--no-snapshot');
    await phone.env({ BENCH_BUILD: build });
  }
  await phone.env({ API_BASE: SERVER, LANG: 'en', BENCH: '1' });
  await phone.checkServer();
}

Phone.prototype.checkServer = async function checkServer() {
  const server = await this.launchctl('getenv', 'TERMINUS_API_BASE');
  if (server !== SERVER) throw new Error(`the simulator points the app at ${server || 'terminus.run'}, not ${SERVER}`);
};

async function runJob(phone, loopback, job, build) {
  const saved = kept(job, build);
  const label = `${job.profile} ${job.name} ${job.temp}`;
  if (saved.taken.length >= RUNS) return console.log(`${label}: ${saved.taken.length} runs kept`);
  const began = Date.now();
  const link = await startLink({
    profile: job.profile,
    listen: LINK,
    stub: STUB,
    log: join(o.out, 'logs', `ios-${job.profile}-${job.name}-${job.temp}-${began}.jsonl`),
  });
  const b = new Bench({ phone, link, temp: job.temp, fix: job.fix });
  try {
    await b.place();
    let [tries, ready] = [0, false];
    while (saved.taken.length < RUNS) {
      b.run = saved.taken.length;
      if ((await loopback.quiet()) > 1_000) console.log(`${label}, run ${b.run + 1}: waited for 127.0.0.1 to stop stalling`);
      const from = Date.now();
      try {
        if (!ready) await job.group.before(b);
        ready = true;
        const run = await job.group.once(b);
        if (loopback.stalledSince(from)) throw new Error('a connection to 127.0.0.1 stalled');
        saved.taken.push(run);
        saved.load.push(loadavg()[0]);
        tries = 0;
        keep(job, saved);
      } catch (err) {
        const stalled = loopback.stalledSince(from);
        if (err instanceof LeaseGone || (!stalled && ++tries >= TRIES)) throw err;
        saved[stalled ? 'stalled' : 'redone']++;
        console.log(`${label}, run ${b.run + 1}: ${err.message}; again`);
        ready = false;
      }
    }
  } finally {
    link.stop();
    await pause(200);
  }
  const middles = Object.entries(summaryOfAll(saved.taken)).map(([path, s]) => `${path} ${Math.round(median(s.runs))}`);
  console.log(`${label}: ${RUNS} runs in ${Math.round((Date.now() - began) / 1_000)} s: ${middles.join(', ')}`);
}

const summaryOfAll = (taken) => Object.fromEntries(Object.keys(taken[0]).map((path) => [path, summaryOf(taken.map((run) => run[path]))]));

const LAUNCHES = /^(start|P3b?)(\.process)?(\.nofix)?$/;

function notesOn(path, job, saved) {
  const load = `${Math.min(...saved.load).toFixed(0)} to ${Math.max(...saved.load).toFixed(0)}`;
  const launch = 'From process start includes 1.4 s or more that agent-device adds and users do not have.';
  const parts = [`iPhone 17 Pro simulator. ${RECIPE}.`, `Load average ${load}.`];
  if (path.includes('.process') && LAUNCHES.test(path)) parts.push(launch);
  if (job.temp === 'warm' && LAUNCHES.test(path)) parts.push('From willEnterForeground, the app still running.');
  if (path.startsWith('P1')) parts.push('Sum of the waits between taps, with nothing chosen; waits holds each one.');
  if (saved.redone) parts.push(`${saved.redone} runs redone.`);
  if (saved.stalled) parts.push(`${saved.stalled} runs thrown away because 127.0.0.1 stalled.`);
  return parts.join(' ');
}

function report(build) {
  const commit = existsSync(join(BUILT, 'commit')) ? readFileSync(join(BUILT, 'commit'), 'utf8').trim() : commitNow();
  for (const profile of o.profile) {
    const results = [];
    for (const job of jobsFor().filter((job) => job.profile === profile)) {
      const saved = kept(job, build);
      if (saved.taken.length < 10) continue;
      for (const [path, summary] of Object.entries(summaryOfAll(saved.taken))) {
        const pathId = job.fix ? path : `${path}.nofix`;
        results.push(
          makeResult({
            client: 'ios',
            path: { id: pathId, name: nameOf(pathId) },
            profile,
            temp: job.temp,
            ...summary,
            commit,
            where: 'simulator+stub+link',
            notes: notesOn(path, job, saved),
          }),
        );
      }
    }
    if (results.length) console.log(writeResults(o.out, `ios-${profile}`, results));
  }
}

async function main() {
  if (!o['agent-device']) throw new Error('say which agent-device drives the leased simulator: --agent-device <path> or AGENT_DEVICE');
  const build = builtApp();
  if (o.report) return report(build);
  if (o.again) for (const job of jobsFor()) rmSync(keptFile(job), { force: true });
  const udid = o.udid || JSON.parse(await Phone.drive('open', 'com.apple.springboard', '--no-snapshot', '--json')).data.device_udid;
  const phone = new Phone(udid);
  const stub = await startStub(STUB);
  const loopback = new Loopback(STUB);
  try {
    await loopback.quiet();
    await prepare(phone, build);
    await phone.listen();
    for (const job of jobsFor()) await runJob(phone, loopback, job, build);
  } finally {
    phone.silence();
    loopback.stop();
    stub.stop();
    for (const name of VARIABLES) await phone.launchctl('unsetenv', name).catch(() => {});
  }
  report(build);
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error(
      err instanceof LeaseGone ? `${err.message}\nThe simulator is gone: open a new one and run the same command again.` : err.message,
    );
    process.exit(1);
  },
);
