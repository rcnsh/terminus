#!/usr/bin/env node
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { subscribe } from 'node:diagnostics_channel';
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { loadavg } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { parseArgs, promisify } from 'node:util';
import { startCanary } from './canary.mjs';
import { agedAnswer, parseLogLine, sinceLaunched, startedAs, sumOfWaits, summaryOf, trafficBetween } from './ios-log.mjs';
import { KeptRuns, reportOfJobs, sameCardAt, sameDayAt, takeJob } from './ios-runs.mjs';
import { PROFILES } from './profiles.mjs';
import { TEMPS, makeResult, median, writeResults } from './results.mjs';
import { OUT, PORTS, ROOT, WEDNESDAY_10AM_IN_TERM, askJson, ask, pause, startLink, startStub, treeNow } from './stack.mjs';

const BUILT = join(ROOT, 'apps/ios/build/bench');
const { values: o } = parseArgs({
  options: {
    'agent-device': { type: 'string', default: process.env.AGENT_DEVICE ?? '' },
    udid: { type: 'string', default: process.env.UDID ?? '' },
    simctl: { type: 'string', default: 'simlock simctl' },
    app: { type: 'string', default: join(BUILT, 'Build/Products/Debug-iphonesimulator/Terminus.app') },
    'stub-port': { type: 'string', default: String(PORTS.stub) },
    'link-port': { type: 'string', default: String(PORTS.links[0]) },
    'install-from': { type: 'string', default: ROOT },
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
const REFUSES_OTHER_SERVERS = 'bench: TERMINUS_API_BASE must be a server on this Mac';
const AUTOMATION = ['AccessibilityEnabled', 'ApplicationAccessibilityEnabled', 'AutomationEnabled'];
const AT_PGP = '1.2915,103.7828';
const [STUB, LINK] = [Number(o['stub-port']), Number(o['link-port'])];
const SERVER = `http://127.0.0.1:${LINK}`;
const LONGEST_WAIT_MS = 40_000;
const REACH_TRIES = 6;
const REACH_AGAIN_MS = 5_000;
const RECENT_FIX_MS = 500;
const GROUP = 'group.sh.rcn.terminus';
const KEPT_AGE_MIN = 20;
const FIX_AGE_MS = 70_000;
const PANE_IN_MS = 700;
const AHEAD_WAIT_MS = 60_000;
const RECIPE = 'Debug, -O, whole module, no debug dylib';
const VARIABLES = ['API_BASE', 'LANG', 'BENCH', 'RESET', 'TOKEN', 'EMAIL'].map((name) => `TERMINUS_${name}`);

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
  'P3.old': 'relaunch to a card on screen, the kept one 20 min old',
  'P3b.old': 'relaunch to a fresh card, the kept one 20 min old',
  'P3b.known': 'relaunch to a fresh card, the last fix over a minute old',
  'P4.nearby': 'open Nearby',
  'P4.stops': 'open Stops',
  'P4.settings': 'open Settings',
  'P4.now': 'back to Now',
  P5: 'map first frame (route lines)',
  P5b: 'pick a service to its live buses',
  P5c: 'map streets drawn',
  'P5.first': 'map first frame, first ever',
  'P5c.first': 'map streets drawn, first ever',
  'P5.ahead': 'map first frame, its file fetched ahead',
  'P5c.ahead': 'map streets drawn, its file fetched ahead',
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

  static asked = 0;

  static async ask(args) {
    Phone.asked++;
    const { stdout } = await exec(o['agent-device'], args, { cwd: o['install-from'], timeout: 90_000 }).catch((err) => {
      const said = `${err.stdout ?? ''}${err.stderr ?? ''}` || err.message;
      if (/not reachable/.test(said)) throw new Unreachable(said);
      if (/lease|ENOENT|SESSION_NOT_FOUND|DEVICE_NOT_FOUND/.test(said)) throw new LeaseGone(said);
      throw new Error(`agent-device ${args.join(' ')}: ${said.split('\n')[0]}`);
    });
    return stdout;
  }

  async simctl(name, ...args) {
    const { stdout } = await exec(simctlCommand, [...simctlArgs, name, this.udid, ...args], { timeout: 60_000 }).catch((err) => {
      const said = `${err.stderr ?? ''}` || err.message;
      if (/lease|Invalid device|Unable to lookup in current state|not booted/i.test(said)) throw new LeaseGone(said.trim());
      throw new Error(`simctl ${name}: ${said.split('\n')[0]}`);
    });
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

  async launch() {
    await this.simctl('terminate', APP).catch(() => {});
    for (const flag of AUTOMATION) await this.simctl('spawn', 'defaults', 'write', 'com.apple.Accessibility', flag, '-bool', 'false');
    const since = Date.now();
    await this.simctl('launch', APP);
    return since;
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

  async first(metrics, since) {
    await Promise.race(metrics.map((metric) => this.mark(metric, since)));
    return metrics.flatMap((metric) => this.marksSince(metric, since)).sort((a, b) => a.until - b.until)[0];
  }

  async ageKeptAnswer(min) {
    const file = join(await this.simctl('get_app_container', APP, GROUP), 'next.json');
    writeFileSync(file, agedAnswer(readFileSync(file, 'utf8'), min, Date.now()));
  }

  marksSince(metric, since) {
    return this.marks.filter((m) => m.metric === metric && m.from >= since);
  }
}

const button = (label) => `role=button label="${label}"`;
const id = (name) => `id="${name}"`;
const SERVICES = ['D2', 'A1', 'A2', 'D1'];

class Bench {
  constructor({ phone, link, canary, temp, fix, pinned }) {
    Object.assign(this, { phone, link, canary, temp, fix, pinned, run: 0 });
  }

  as(temp) {
    return Object.assign(Object.create(Bench.prototype), this, { temp });
  }

  async setClock(classInMin = 50) {
    if (this.pinned) await ask({ port: STUB, method: 'POST', path: '/__stub/reset' });
    const { status } = await ask({ port: STUB, method: 'POST', path: `/__stub/class?in=${classInMin}` });
    if (status !== 200) throw new Error(`/__stub/class: ${status}`);
  }

  async settle() {
    await this.canary.calm();
    await this.link.quiet();
  }

  traffic(from, until) {
    const lines = readFileSync(this.link.log, 'utf8').split('\n').filter(Boolean);
    return trafficBetween(
      lines.map((line) => JSON.parse(line)),
      from,
      until,
    );
  }

  async took(mark) {
    return this.tookAnyStart(startedAs(mark, this.temp));
  }

  async tookAnyStart({ ms, from, until }) {
    await this.link.quiet();
    return { ms, from, to: until, ...this.traffic(from, until) };
  }

  async tap(target) {
    await this.settle();
    const since = Date.now();
    await Phone.drive('press', ...[target].flat());
    return since;
  }

  async signalled(name) {
    await this.settle();
    const since = Date.now();
    await this.phone.signal(name);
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
    await Promise.all([this.settle(), this.phone.checkServer()]);
    await this.link.drop();
    return this.phone.launch();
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
    await this.setClock(classInMin);
    await this.place();
    const since = await this.relaunch();
    await this.phone.mark('launch_fresh_card', since);
    await this.link.quiet();
    return since;
  }

  async handOver(shown) {
    await Phone.drive('open', APP, '--no-snapshot');
    await Phone.drive('wait', shown, '10000');
    await this.settle();
  }

  async openToTap(classInMin) {
    await this.openSignedIn(classInMin);
    await this.handOver(button('Nearby'));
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
      taken[path] = await this.took(cold ? sinceLaunched(mark) : mark);
    }
    if (this.fix) return taken;
    return Object.fromEntries(Object.entries(taken).filter(([path]) => path.startsWith('P3b')));
  }
}

const setup = {
  async before(b) {
    if (b.temp === 'warm') await setup.fresh(b.as('cold'));
  },
  async once(b) {
    await b.place();
    if (b.temp === 'cold') return setup.fresh(b);
    await b.setClock();
    await b.settle();
    await b.phone.signal('sign-out');
    await Phone.drive('wait', id('welcome.start'), '10000');
    return setup.walk(b, {});
  },
  async fresh(b) {
    await b.setClock();
    await b.settle();
    await Phone.drive('settings', 'clear-app-state', APP);
    await b.phone.env({ RESET: '1', TOKEN: null, EMAIL: null });
    const opened = await b.phone.mark('launch_first_frame', await b.relaunch());
    const launch = await b.took(sinceLaunched(opened));
    await b.handOver(id('welcome.start'));
    return setup.walk(b, { open: launch });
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
  pinned: false,
  async before(b) {
    await b.signIn();
    if (b.temp === 'warm') await b.openSignedIn();
  },
  async once(b) {
    if (!sameCardAt(Date.now()))
      throw new WrongState('from 23:00 to midnight in Singapore the card is another one: run this earlier or later');
    if (b.temp === 'cold') return b.launchTimes(await b.openSignedIn());
    await b.setClock();
    await b.place();
    await Phone.drive('home');
    await b.link.quiet();
    await pause(1_000);
    const since = Date.now();
    await Phone.drive('open', APP, '--no-snapshot');
    return b.launchTimes(since);
  },
};

const openOld = {
  pinned: false,
  temps: ['cold'],
  async before(b) {
    await b.signIn();
    await b.openSignedIn();
  },
  async once(b) {
    if (!sameCardAt(Date.now()) || !sameDayAt(Date.now(), KEPT_AGE_MIN))
      throw new WrongState('around midnight in Singapore the kept card is from another day: run this earlier or later');
    await b.setClock();
    await b.place();
    await b.phone.simctl('terminate', APP).catch(() => {});
    await b.phone.ageKeptAnswer(KEPT_AGE_MIN);
    const since = await b.relaunch();
    const fresh = await b.phone.mark('launch_fresh_card', since);
    const shown = await b.phone.first(['launch_old_card', 'launch_first_card'], since);
    await b.checkFix(since);
    return { 'P3.old': await b.took(sinceLaunched(shown)), 'P3b.old': await b.took(sinceLaunched(fresh)) };
  },
};

const openKnown = {
  pinned: false,
  temps: ['cold'],
  before: (b) => b.signIn(),
  async once(b) {
    await b.openSignedIn();
    await b.phone.simctl('terminate', APP).catch(() => {});
    await b.phone.simctl('location', 'clear');
    await pause(FIX_AGE_MS);
    const since = await b.relaunch();
    const fresh = await b.phone.mark('launch_fresh_card', since);
    const [asked] = b.phone.marksSince('location_wait', since);
    if (asked?.fix !== 'yes') throw new WrongState('the last fix was gone');
    return { 'P3b.known': await b.took(sinceLaunched(fresh)) };
  },
};

const tabs = {
  async before(b) {
    await b.signIn();
    if (b.temp === 'cold') return;
    await tabs.once(b.as('cold'));
    await b.handOver(button('Nearby'));
    await b.tap(button('Next'));
  },
  async once(b) {
    const cold = b.temp === 'cold';
    if (cold) await b.openSignedIn();
    else {
      await b.setClock();
      await b.place();
    }
    const go = (tab, label) => (cold ? b.signalled(`tab-${tab}`) : b.tap(button(label)));
    const visit = async (tab, label) => b.took(await b.phone.mark(`tab_switch_${tab}`, await go(tab, label)));
    const nearby = await go('nearby', 'Nearby');
    const taken = { 'P4.nearby': await b.took(await b.phone.mark('tab_switch_nearby', nearby)) };
    if (cold) await b.checkFix(nearby);
    if (b.fix) {
      taken['P4.stops'] = await visit('buses', 'Stops');
      taken['P4.settings'] = await visit('settings', 'Settings');
      if (!cold) Object.assign(taken, await savePace(b));
    }
    taken['P4.now'] = await visit('now', 'Now');
    if (!b.fix) return taken;
    if (cold) {
      await b.handOver(button('Nearby'));
      await b.tapUntil(button('Settings'), 'tab_switch_settings');
      Object.assign(taken, await savePace(b));
      await b.tapUntil(button('Now'), 'tab_switch_now');
    }
    taken.P8 = await b.tapped(button('KR MRT'), 'place_card');
    if (!cold) await b.tap(button('Next'));
    return taken;
  },
};

async function savePace(b) {
  const { walkPace } = await askJson({ port: STUB, path: '/api/me/profile', headers: { authorization: `Bearer ${b.token}` } });
  await b.tap(id('settings.tile.trips'));
  await Phone.drive('wait', button('Fast'), '10000');
  await pause(PANE_IN_MS);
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
    await b.openToTap();
    await b.tapUntil(button('Map'), 'map_streets');
    await b.tapUntil(id(`map.pill.${SERVICES.at(-1)}`), 'map_first_bus');
    await b.tapUntil(button('Now'), 'tab_switch_now');
  },
  async once(b) {
    if (b.temp === 'cold') await b.openToTap();
    else await b.setClock();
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
    await b.openToTap();
    const { P5, P5c } = await openMap(b);
    return { 'P5.first': P5, 'P5c.first': P5c };
  },
};

const mapAhead = {
  temps: ['cold'],
  before: (b) => b.signIn(),
  async once(b) {
    const data = await b.phone.simctl('get_app_container', APP, 'data');
    await b.phone.simctl('terminate', APP).catch(() => {});
    for (const kept of MAP_FILES) rmSync(join(data, 'Library', kept), { recursive: true, force: true });
    await b.openToTap();
    await keptAhead(join(data, 'Library'));
    const { P5, P5c } = await openMap(b);
    return { 'P5.ahead': P5, 'P5c.ahead': P5c };
  },
};

async function keptAhead(library) {
  for (const until = Date.now() + AHEAD_WAIT_MS; Date.now() < until; await pause(500)) {
    if (readdirSync(library, { recursive: true }).some((name) => name.endsWith('campus.pmtiles.json'))) return;
  }
  throw new WrongState('the street map was not fetched ahead');
}

const TRIP_DUE_MIN = 20;
const LIVE_SWITCH = ['340', '404'];
const live = {
  async openPage(b) {
    await b.openToTap(TRIP_DUE_MIN);
    await b.tapUntil(button('Settings'), 'tab_switch_settings');
    await b.tap(id('settings.tile.notifications'));
    await Phone.drive('wait', id('settings.liveActivity'), '10000');
  },
  async before(b) {
    await b.signIn();
    if (b.temp === 'cold') return;
    await live.openPage(b);
    await live.toggle(b);
  },
  async toggle(b) {
    const on = await b.phone.mark('live_trip', await b.tap(LIVE_SWITCH));
    await b.tap(LIVE_SWITCH);
    await b.link.quiet();
    return on;
  },
  async once(b) {
    if (b.temp === 'cold') await live.openPage(b);
    else await b.setClock(TRIP_DUE_MIN);
    return { 'P8.live': await b.took(await live.toggle(b)) };
  },
};

const WIDGET_FOUND_AT = ['125', '255'];
const widgets = {
  async before(b) {
    await b.signIn();
    await b.openToTap();
    await Phone.drive('home');
    await Phone.drive('open', 'com.apple.springboard', '--no-snapshot');
    const shown = await Phone.drive('snapshot', '-i');
    if (!/Leave by|Leave now|Next bus/.test(shown)) await widgets.add();
    await b.openToTap();
    await b.tapUntil(button('Settings'), 'tab_switch_settings');
  },
  async add() {
    await Phone.drive('longpress', '200', '560', '1500');
    await Phone.drive('press', button('Edit'), '--settle');
    await Phone.drive('press', 'role=cell label="Add Widget"', '--settle');
    await Phone.drive('fill', 'role=search editable=true', 'terminus', '--settle');
    await Phone.drive('press', ...WIDGET_FOUND_AT, '--settle');
    await Phone.drive('press', button('Add Widget'), '--settle');
    await Phone.drive('press', button('Done'), '--settle');
  },
  async once(b) {
    await b.setClock();
    await Phone.drive('home');
    await b.settle();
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
    const whole = { ms: ready.until - asked.from, from: asked.from, until: ready.until };
    return { P7: await b.tookAnyStart(whole), 'P7.provider': await b.tookAnyStart(ready) };
  },
};

const GROUPS = { setup, open, openOld, openKnown, tabs, map, mapFirst, mapAhead, live, widgets };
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
  if (!file.includes(REFUSES_OTHER_SERVERS))
    throw new Error(`${o.app} is not a benchmark build: it could call terminus.run. Run apps/ios/scripts/bench-build.sh`);
  const from = join(o.app, '../../../../commit');
  const [builtAt, commit] = [existsSync(from) ? readFileSync(from, 'utf8').trim() : 'an unknown commit', treeNow()];
  if (builtAt !== commit) throw new Error(`the app was built from ${builtAt} and this is ${commit}: run apps/ios/scripts/bench-build.sh`);
  return { commit, build: createHash('sha256').update(file).digest('hex').slice(0, 12) };
}

async function onlyBooted() {
  const { stdout } = await exec(simctlCommand, [...simctlArgs, 'list', 'devices', 'booted', '--json']);
  const booted = Object.values(JSON.parse(stdout).devices).flat();
  if (booted.length !== 1) throw new Error(`${booted.length} simulators are running: say which one is yours with --udid`);
  return booted[0].udid;
}

async function prepare(phone) {
  await phone.env({ API_BASE: SERVER, LANG: 'en', BENCH: '1', RESET: '1', TOKEN: null, EMAIL: null });
  await phone.checkServer();
  await phone.simctl('install', resolve(o.app));
  await phone.simctl('privacy', 'grant', 'location', APP);
  await phone.launch();
  await phone.env({ RESET: null });
}

async function clear(phone) {
  await phone.simctl('terminate', APP).catch(() => {});
  await phone.simctl('uninstall', APP).catch((err) => console.log(`the app may still be installed: ${err.message}`));
  for (const name of VARIABLES) await phone.launchctl('unsetenv', name).catch(() => {});
}

Phone.prototype.checkServer = async function checkServer() {
  const server = await this.launchctl('getenv', 'TERMINUS_API_BASE');
  if (server !== SERVER) throw new Error(`the simulator points the app at ${server || 'terminus.run'}, not ${SERVER}`);
};

async function runJob(phone, canary, job, kept) {
  const label = `${job.profile} ${job.name} ${job.temp}`;
  const began = Date.now();
  const pinned = job.group.pinned ?? true;
  const log = join(o.out, 'logs', `ios-${job.profile}-${job.name}-${job.temp}-${began}.jsonl`);
  const stub = await startStub(STUB, pinned ? { STUB_NOW: WEDNESDAY_10AM_IN_TERM } : {});
  let link;
  try {
    link = await startLink({ profile: job.profile, listen: LINK, stub: STUB, log, realDates: true });
    const b = new Bench({ phone, link, canary, temp: job.temp, fix: job.fix, pinned });
    let ready = false;
    const visit = async (missing) => {
      b.run = RUNS - missing;
      try {
        if (!ready) {
          await Phone.drive('open', APP, '--no-snapshot');
          await b.place();
          await job.group.before(b);
        }
        ready = true;
        const run = await job.group.once(b);
        const load = loadavg()[0];
        return Object.entries(run).map(([path, taken]) => ({ id: job.fix ? path : `${path}.nofix`, temp: job.temp, load, ...taken }));
      } catch (err) {
        ready = false;
        throw err;
      }
    };
    const say = (text) => console.log(`${label}, ${text}`);
    const { over, why } = await takeJob({ job, runs: RUNS, visit, canary, kept, say, isOver: (err) => err instanceof LeaseGone });
    const middles = kept.of(job).map((path) => `${path.id} ${Math.round(median(path.taken.map((run) => run.ms)))}`);
    console.log(`${label}: ${Math.round((Date.now() - began) / 1_000)} s: ${middles.join(', ')}`);
    return { over, why, connections: readFileSync(log, 'utf8').split('"type":"connect"').length - 1 };
  } finally {
    await link?.stop();
    await stub.stop();
  }
}

const LAUNCHES = /^(start|P3b?)(\.process)?(\.nofix)?$/;

function notesOn({ id: path, temp, taken }) {
  const loads = taken.map((run) => run.load);
  const parts = [
    `iPhone 17 Pro simulator. ${RECIPE}.`,
    `Load average ${Math.min(...loads).toFixed(0)} to ${Math.max(...loads).toFixed(0)}.`,
  ];
  if (temp === 'warm' && LAUNCHES.test(path)) parts.push('From willEnterForeground, the app still running.');
  if (path.startsWith('P1')) parts.push('Sum of the waits between taps, with nothing chosen; waits holds each one.');
  return parts.join(' ');
}

function report(jobs, kept, commit, whys) {
  const { whole, lost } = reportOfJobs({ jobs, kept, runs: RUNS, whys });
  for (const profile of o.profile) {
    const results = whole
      .filter((path) => path.job.profile === profile)
      .map((path) =>
        makeResult({
          client: 'ios',
          path: { id: path.id, name: nameOf(path.id) },
          profile,
          temp: path.temp,
          ...summaryOf(path.taken),
          retaken: path.retaken,
          retried: path.retried,
          commit: commit.replace(/\+edits.*/, '+edits'),
          where: 'simulator+stub+link',
          notes: notesOn(path),
        }),
      );
    if (results.length) console.log(writeResults(o.out, `ios-${profile}`, results));
  }
  for (const path of lost) console.log(`NOT MEASURED ${path}`);
  return lost.length ? 1 : 0;
}

function countOwnConnections() {
  const own = { count: 0 };
  subscribe('net.client.socket', ({ socket }) => socket.once('connect', () => (own.count += socket.remoteAddress === '127.0.0.1' ? 1 : 0)));
  return own;
}

async function main() {
  const { commit, build } = builtApp();
  const kept = new KeptRuns(o.out, { commit, build });
  const jobs = jobsFor();
  if (o.report) return report(jobs, kept, commit);
  if (!o['agent-device']) throw new Error('say which agent-device drives the leased simulator: --agent-device <path> or AGENT_DEVICE');
  if (jobs.some((job) => job.group.pinned === false) && !sameCardAt(Date.now()))
    throw new Error('from 23:00 to midnight in Singapore the test account has another card, so the open groups can’t be measured');
  if (o.again) for (const job of jobs) rmSync(kept.file(job), { force: true });
  const began = Date.now();
  const own = countOwnConnections();
  const canary = await startCanary();
  const phone = new Phone(o.udid || (await onlyBooted()));
  const whys = new Map();
  let connections = 0;
  try {
    await canary.calm();
    await prepare(phone);
    await phone.listen();
    for (const job of jobs) {
      try {
        const { over, why, connections: more } = await runJob(phone, canary, job, kept);
        connections += more;
        if (why) whys.set(job, why);
        if (over) {
          console.error(`${over.message}\nThe simulator is gone: open a new one and run the same command again.`);
          break;
        }
      } catch (err) {
        whys.set(job, err.message);
      }
    }
  } finally {
    phone.silence();
    canary.stop();
    await clear(phone);
  }
  const runner = own.count - canary.probes;
  console.log(
    `${Math.round((Date.now() - began) / 60_000)} min. New local connections: the app ${connections}, the canary ${canary.probes}, the runner ${runner}. Stalls: ${canary.stalls.length}. Commands to agent-device: ${Phone.asked}`,
  );
  return report(jobs, kept, commit, whys);
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(err.message);
    process.exit(1);
  },
);
