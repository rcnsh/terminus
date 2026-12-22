#!/usr/bin/env node
import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { loadavg } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs, promisify } from 'node:util';
import { Waits, dexoptStatus, sumOf } from './android-log.mjs';
import { PROFILES } from './profiles.mjs';
import { TEMPS, makeResult, median, p90, writeResults } from './results.mjs';
import { OUT, ROOT, askJson, commitNow, pause, startLink, startStub } from './stack.mjs';

const run = promisify(execFile);
const APP = 'sh.rcn.terminus';
const APP_PORT = 8787;
const APK = join(ROOT, 'apps/android/app/build/outputs/apk/stable/debug/app-stable-arm64-v8a-debug.apk');
const PGP = '1.2915,103.7828';
const PROVIDERS = ['fused', 'gps', 'network'];
const PERMISSIONS = ['ACCESS_FINE_LOCATION', 'ACCESS_COARSE_LOCATION', 'POST_NOTIFICATIONS'];
const LONGEST_WAIT_MS = 60_000;
const SERVICES = ['D2', 'A1', 'K', 'R1'];
const MOST_TRIES = 4;
const CONNECTS = 40;
const SLOW_CONNECT_MS = 100;
const ADB_TRIES = 10;
const DEVICE_BACK_WITHIN_S = 120;
const ALARM_WITHIN_S = [17, 24];
const NAMES = {
  P1: 'fresh install to first card',
  P2: 'start without an email',
  'P2.frame': 'start without an email, first frame of the next screen',
  P3: 'relaunch to a card on screen',
  P3b: 'relaunch to a fresh card',
  'P4.nearby': 'open Nearby',
  'P4.stops': 'open Stops',
  'P4.settings': 'open Settings',
  'P4.now': 'back to Now',
  'P4.now.fresh': 'back to Now, a fresh card',
  P5: 'map first frame (route lines)',
  P5b: 'pick a service to its live buses',
  P5c: 'map streets drawn',
  'P5.first': 'first map ever on this phone, first frame',
  'P5c.first': 'first map ever on this phone, streets drawn',
  P6: 'save a profile change',
  P7: 'refresh alarm to the widget redrawn',
  P8: 'plan a trip to a favourite',
};
const UNITS = ['start.verify', 'start.speed-profile', 'app', 'app.nofix', 'map', 'firstRun', 'firstRun.nofix', 'widget'];

const { values: o } = parseArgs({
  options: {
    'agent-device': { type: 'string', default: process.env.AGENT_DEVICE },
    serial: { type: 'string', default: process.env.ANDROID_SERIAL },
    apk: { type: 'string', default: APK },
    out: { type: 'string', default: OUT },
    port: { type: 'string', default: '8840' },
    runs: { type: 'string', default: '10' },
    minutes: { type: 'string', default: '55' },
    profile: { type: 'string', multiple: true, default: Object.keys(PROFILES) },
    unit: { type: 'string', multiple: true, default: UNITS },
    again: { type: 'boolean', default: false },
  },
});
if (!o['agent-device'] || !o.serial) {
  console.error(
    'usage: android.mjs --agent-device <command from device_open> --serial <emulator-NNNN> [--port 8840] [--unit …] [--profile …]',
  );
  process.exit(1);
}
const RUNS = Number(o.runs);
const STUB = Number(o.port);
const LINK = STUB + 1;
const PARTS = join(o.out, 'parts');
const stopAt = performance.now() + Number(o.minutes) * 60_000;
const commit = commitNow();

class OutOfTime extends Error {}

async function adb(...args) {
  for (let tries = 1; ; tries++) {
    try {
      return (await run('simlock', ['adb', '-s', o.serial, ...args], { maxBuffer: 64e6 })).stdout;
    } catch (err) {
      if (tries === ADB_TRIES || !err.stderr?.includes('cannot connect to daemon')) throw err;
      await pause(3_000);
    }
  }
}
const shell = (command) => adb('shell', command);
const agent = async (...args) => (await run(o['agent-device'], args, { cwd: ROOT, maxBuffer: 64e6 })).stdout;
const labelled = (label) => `label=${JSON.stringify(label)}`;

const waits = new Waits();
let logcat = null;

async function watchLog() {
  logcat?.kill();
  await adb('logcat', '-c');
  logcat = spawn('simlock', ['adb', '-s', o.serial, 'logcat', '-v', 'epoch', '-s', 'perf:I', 'ActivityTaskManager:I'], {
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  logcat.stdout.setEncoding('utf8').on('data', (chunk) => waits.feed(chunk));
}
process.on('exit', () => logcat?.kill());

const fix = {
  known: () =>
    shell(PROVIDERS.map((p) => `cmd location providers set-test-provider-location ${p} --location ${PGP} --accuracy 10`).join('; ')),
  none: async () => {},
};

async function resetProviders() {
  const each = PROVIDERS.map((p) =>
    [`remove-test-provider ${p}`, `add-test-provider ${p}`, `set-test-provider-enabled ${p} true`]
      .map((command) => `cmd location providers ${command}`)
      .join('; '),
  );
  await shell(`${each.join('; ')}; true`);
}

const allow = () => shell(PERMISSIONS.map((p) => `pm grant ${APP} android.permission.${p}`).join('; '));

async function compile(state) {
  await shell(`am force-stop ${APP}; cmd package compile --reset ${APP}`);
  if (state === 'speed-profile') {
    await shell(
      `am broadcast -a androidx.profileinstaller.action.INSTALL_PROFILE ${APP}/androidx.profileinstaller.ProfileInstallReceiver; sleep 1; cmd package compile -f -m speed-profile ${APP}; am force-stop ${APP}`,
    );
  }
  const got = dexoptStatus(await shell('dumpsys package dexopt'), APP);
  if (got !== state) throw new Error(`compiled as ${got}, not ${state}`);
  return got;
}

async function prepareDevice() {
  await shell(
    'svc power stayon true; appops set com.android.shell android:mock_location allow; settings put system screen_off_timeout 1800000',
  );
}

async function installFresh() {
  await shell(`pm uninstall ${APP}; true`);
  await agent('install', APP, resolve(o.apk));
  await allow();
  await watchLog();
}

async function connect() {
  for (const port of [APP_PORT, STUB]) await adb('reverse', `tcp:${port}`, `tcp:${LINK}`);
}

function connectMs() {
  const from = performance.now();
  return new Promise((done) => {
    const socket = createConnection({ host: '127.0.0.1', port: STUB });
    const end = () => done(performance.now() - from);
    socket.on('connect', () => socket.resetAndDestroy()).on('close', end);
    socket.on('error', () => {});
  });
}

async function calm() {
  for (let checks = 1; ; checks++) {
    if (performance.now() > stopAt) throw new OutOfTime();
    let slowest = 0;
    for (let i = 0; i < CONNECTS && slowest < SLOW_CONNECT_MS; i++) slowest = Math.max(slowest, await connectMs());
    if (slowest < SLOW_CONNECT_MS) return;
    if (checks === 1) console.error(`this Mac took ${Math.round(slowest)} ms to connect to itself: waiting for that to pass`);
    await pause(5_000);
  }
}

async function reconnect() {
  for (let s = 0; s < DEVICE_BACK_WITHIN_S; s += 5) {
    await pause(5_000);
    try {
      if ((await shell('getprop sys.boot_completed')).trim() !== '1') continue;
      await connect();
      return await watchLog();
    } catch (err) {
      console.error(`waiting for the device: ${said(err)}`);
    }
  }
  throw new Error('the device did not come back: open a new one and run the same command');
}

class Phone {
  constructor(link, profile, located) {
    Object.assign(this, { link, profile, locate: located ? fix.known : fix.none, taken: {}, now: 0 });
  }

  keep(id, temp, taken) {
    (this.taken[`${id} ${temp}`] ??= []).push(taken);
  }

  async read(wanted) {
    const seen = await waits.next(wanted, LONGEST_WAIT_MS);
    const { requests, connections, upBytes, downBytes } = await this.link.counts();
    return { ms: seen.ms, requests, connections, bytes: upBytes + downBytes };
  }

  async after(act, ...wanted) {
    await this.link.quiet();
    await this.locate();
    waits.forget();
    await this.link.mark(`${this.now} ${wanted[0].wait} ${wanted[0].detail ?? ''}`.trim());
    await act();
    const read = [];
    for (const each of wanted) read.push(await this.read(each));
    return read;
  }

  press = (label) => agent('press', labelled(label));
  tap = (label, ...wanted) => this.after(() => this.press(label), ...wanted);

  async launchCold(...wanted) {
    await shell(`am force-stop ${APP}`);
    await this.link.quiet();
    await this.link.drop();
    return this.after(() => agent('open', APP, '--no-snapshot'), { wait: 'displayed', detail: APP }, ...wanted);
  }

  async launchWarm(...wanted) {
    await agent('home');
    await pause(700);
    return this.after(() => agent('open', APP, '--no-snapshot'), { wait: 'launch_first_frame', temp: 'warm' }, ...wanted);
  }
}

const card = (temp) => [
  { wait: 'launch_first_card', temp },
  { wait: 'launch_fresh_card', temp },
];
const tab = (name) => ({ wait: 'tab_switch', detail: name });
const answered = (name) => ({ wait: 'tab_fresh_answer', detail: name });

async function account() {
  const { token } = await askJson({ port: STUB, method: 'POST', path: '/__stub/session' });
  const { code } = await askJson({ port: STUB, method: 'POST', path: '/api/me/pair-code', headers: { authorization: `Bearer ${token}` } });
  return { token, code };
}

async function signIn(phone) {
  const mine = await account();
  await shell(`pm clear ${APP}`);
  await allow();
  await fix.known();
  waits.forget();
  await agent('open', APP, '--no-snapshot');
  await waits.next({ wait: 'launch_first_frame' }, LONGEST_WAIT_MS);
  await phone.press('Pair with a code instead');
  await pause(1_000);
  await agent('type', mine.code);
  await agent('wait', 'text', 'Nearby');
  await phone.link.quiet();
  return mine;
}

async function start(phone, state) {
  const [shown, saved, fresh] = await phone.launchCold(...card('cold'));
  phone.keep(`start.cold.${state}`, 'cold', { ...shown, card: saved.ms });
  const [frame, kept, again] = await phone.launchWarm(...card('warm'));
  phone.keep(`start.warm.${state}`, 'warm', { ...frame, card: kept.ms });
  if (state !== 'verify') return;
  phone.keep('P3', 'cold', saved);
  phone.keep('P3b', 'cold', fresh);
  phone.keep('P3', 'warm', kept);
  phone.keep('P3b', 'warm', again);
}

async function app(phone) {
  await phone.launchCold(...card('cold'));
  for (const temp of TEMPS) {
    const one = async (id, label, wanted) => phone.keep(id, temp, (await phone.tap(label, { ...wanted, temp }))[0]);
    await one('P4.nearby', 'Nearby', tab('Nearby'));
    await one('P4.stops', 'Stops', tab('Buses'));
    await one('P4.settings', 'Settings', tab('Settings'));
    await phone.press('Your trips');
    await agent('wait', 'text', 'Allow for packed buses');
    phone.keep('P6', temp, (await phone.tap('Allow for packed buses', { wait: 'profile_save' }))[0]);
    await phone.press('Back');
    const [now, fresh] = await phone.tap('Now', { ...tab('Now'), temp }, answered('Now'));
    phone.keep('P4.now', temp, now);
    phone.keep('P4.now.fresh', temp, fresh);
    await one('P8', 'KR MRT', { wait: 'place_card' });
    await phone.press('Next');
  }
}

async function appWithNoFix(phone) {
  const [, , fresh] = await phone.launchCold(...card('cold'));
  phone.keep('P3b.nofix', 'cold', fresh);
  for (const temp of TEMPS) {
    phone.keep('P4.nearby.nofix', temp, (await phone.tap('Nearby', { ...answered('Nearby'), temp }))[0]);
    const [now, answer] = await phone.tap('Now', { ...tab('Now'), temp }, answered('Now'));
    phone.keep('P4.now.nofix', temp, now);
    phone.keep('P4.now.fresh.nofix', temp, answer);
  }
  const [, , again] = await phone.launchWarm(...card('warm'));
  phone.keep('P3b.nofix', 'warm', again);
}

async function fetchMapOnce(phone) {
  await signIn(phone);
  await phone.tap('Map', { wait: 'map_streets' });
  await phone.link.quiet();
}

async function map(phone) {
  await phone.launchCold(...card('cold'));
  const service = SERVICES[phone.now % SERVICES.length];
  for (const temp of TEMPS) {
    const [frame, streets] = await phone.tap('Map', { wait: 'map_first_frame', temp }, { wait: 'map_streets', temp });
    phone.keep('P5', temp, frame);
    phone.keep('P5c', temp, streets);
    phone.keep('P5b', temp, (await phone.tap(service, { wait: 'map_first_bus', temp }))[0]);
    await phone.press(service);
    await phone.tap('Now', tab('Now'));
  }
}

const LATER = "I'll do this later";
const step = (n) => ({ wait: 'onboarding_step', detail: String(n) });

async function onboard(phone, open, suffix, temp) {
  const taken = { open };
  const [frame, home] = await phone.tap('Get started', { wait: 'start_tap_first_frame' }, { wait: 'start_tap_next_screen' });
  taken.start = home;
  if (!suffix) {
    phone.keep('P2', temp, home);
    phone.keep('P2.frame', temp, frame);
  }
  [taken.home] = await phone.tap(LATER, step(1));
  [taken.timetable] = await phone.tap(LATER, step(2));
  [taken.pace] = await phone.tap('Continue', step(3));
  [taken.finish] = await phone.tap('Start using terminus', { wait: 'onboarding_first_card' });
  const sums = Object.fromEntries(['ms', 'requests', 'connections', 'bytes'].map((field) => [field, sumOf(taken, field)]));
  phone.keep(`P1${suffix}`, temp, { ...sums, waits: taken });
}

async function firstRun(phone, suffix) {
  await shell(`am force-stop ${APP}; pm clear ${APP}`);
  await allow();
  const [shown] = await phone.launchCold({ wait: 'launch_first_frame', temp: 'cold' });
  await onboard(phone, shown, suffix, 'cold');
  if (!suffix) {
    const [frame, streets] = await phone.tap('Map', { wait: 'map_first_frame' }, { wait: 'map_streets' });
    phone.keep('P5.first', 'cold', frame);
    phone.keep('P5c.first', 'cold', streets);
  }
  await phone.link.quiet();
  await phone.press('Settings');
  await phone.press('Not signed in');
  await phone.press('Delete this account');
  await agent('wait', 'text', 'Delete this account?');
  await phone.press('Delete');
  await agent('wait', 'text', 'Get started');
  const [again] = await phone.launchWarm();
  await onboard(phone, again, suffix, 'warm');
}

async function placeWidget() {
  await shell(`appops set ${APP} SCHEDULE_EXACT_ALARM allow`);
  await agent('home');
  await pause(700);
  await agent('longpress', '540', '1300', '1000');
  for (const label of ['Widgets', 'Browse', 'Search']) {
    await pause(1_000);
    await agent('press', labelled(label));
  }
  await agent('type', APP.split('.').at(-1));
  await pause(1_500);
  await agent('press', await refOf('terminus, Next bus'));
  await pause(1_500);
  await agent('press', await refOf('3 × 1, The next bus'));
  await pause(1_000);
  await agent('press', labelled('Add Next bus widget'));
  await pause(1_500);
  if (!(await shell('dumpsys appwidget')).split('\nHosts:')[0].split('\nWidgets:')[1]?.includes('NextBusWidgetReceiver'))
    throw new Error('the widget is not on the home screen');
}

async function refOf(start) {
  const found = [...(await agent('snapshot', '-i')).matchAll(/(@e\d+) \[[\w-]+\] "([^"]*)"/g)].find(([, , label]) =>
    label.startsWith(start),
  );
  if (!found) throw new Error(`nothing on screen starts with "${start}"`);
  return found[1];
}

async function changeSoon(token) {
  const [soonest, latest] = ALARM_WITHIN_S;
  const headers = { authorization: `Bearer ${token}` };
  for (let i = 0; i < 12; i++) {
    const [lat, lon] = PGP.split(',');
    const res = await askJson({ port: STUB, path: `/api/me/next?lat=${lat}&lon=${lon}&acc=10`, headers });
    const { now } = await stubClock();
    const moments = [res.card?.nextChangeAt, res.refreshAt].filter(Boolean).map((at) => (Date.parse(at) - now) / 1_000);
    const inS = Math.min(...moments.filter((s) => s > 0));
    if (inS >= soonest && inS <= latest) return;
    const skip = inS > latest ? inS - (soonest + latest) / 2 : inS + 2;
    await fetch(`http://127.0.0.1:${STUB}/__stub/skip?min=${skip / 60}`, { method: 'POST' });
  }
  throw new Error('no moment soon enough for the refresh alarm');
}

async function stubClock() {
  const res = await fetch(`http://127.0.0.1:${STUB}/__stub/skip?min=0`, { method: 'POST' });
  return { now: Date.parse((await res.text()).replace('now ', '').trim()) };
}

async function widget(phone, mine) {
  for (const temp of TEMPS) {
    await fetch(`http://127.0.0.1:${STUB}/__stub/class?in=50`, { method: 'POST' });
    await changeSoon(mine.token);
    await phone.after(() => agent('open', APP, '--relaunch', '--no-snapshot'), { wait: 'launch_fresh_card' });
    await agent('home');
    await pause(1_000);
    if (temp === 'cold') {
      await shell(`am stop-app ${APP}`);
      await phone.link.drop();
    }
    const [redrawn] = await phone.after(async () => {}, { wait: 'widget_refresh', temp });
    phone.keep('P7', temp, redrawn);
  }
}

const WORK = {
  'start.verify': { compiled: 'verify', prepare: signIn, take: (phone) => start(phone, 'verify') },
  'start.speed-profile': { compiled: 'speed-profile', prepare: signIn, take: (phone) => start(phone, 'speed-profile') },
  app: { prepare: signIn, take: app },
  'app.nofix': { located: false, prepare: signIn, take: appWithNoFix },
  map: { prepare: fetchMapOnce, take: map },
  firstRun: { take: (phone) => firstRun(phone, '') },
  'firstRun.nofix': { located: false, take: (phone) => firstRun(phone, '.nofix') },
  widget: { prepare: async (phone) => signIn(phone).then((mine) => placeWidget().then(() => mine)), take: widget },
};

async function measure(unit, profile) {
  const { compiled = 'verify', located = true, prepare, take } = WORK[unit];
  const part = join(PARTS, `${unit}-${profile}.json`);
  const kept = !o.again && existsSync(part) ? JSON.parse(readFileSync(part, 'utf8')) : null;
  const before = kept?.commit === commit ? kept : { commit, done: 0, taken: {}, loads: [] };
  if (before.done >= RUNS) return before;
  const stamp = new Date().toISOString().replaceAll(/[:.]/g, '-');
  const link = await startLink({
    profile,
    listen: LINK,
    stub: STUB,
    log: join(o.out, 'logs', `android-${unit}-${profile}-${stamp}.jsonl`),
  });
  const startedAt = performance.now();
  const phone = new Phone(link, profile, located);
  const persist = async (what, act) => {
    for (let tries = 1; ; tries++) {
      await calm();
      phone.taken = {};
      try {
        return await act();
      } catch (err) {
        console.error(`${unit} ${profile} ${what}: ${said(err)}`);
        await agent('screenshot', join(resolve(o.out), `failed-android-${unit}-${profile}.png`)).catch(() => {});
        if (tries === MOST_TRIES) throw err;
        await reconnect();
      }
    }
  };
  try {
    const mine = await persist('set-up', async () => {
      await connect();
      await installFresh();
      await resetProviders();
      before.compiled = await compile(compiled);
      const signedIn = await prepare?.(phone);
      await resetProviders();
      return signedIn;
    });
    while (before.done < RUNS) {
      phone.now = before.done + 1;
      await persist(`run ${phone.now}`, () => take(phone, mine));
      for (const [key, taken] of Object.entries(phone.taken)) (before.taken[key] ??= []).push(...taken);
      before.done++;
      before.loads.push(loadavg()[0]);
      before.date = new Date().toISOString();
      writeFileSync(part, JSON.stringify(before));
    }
  } finally {
    await shell(`am force-stop ${APP}`).catch(() => {});
    for (const port of [APP_PORT, STUB]) await adb('reverse', '--remove', `tcp:${port}`).catch(() => {});
    link.stop();
    await pause(300);
  }
  console.log(`${unit} ${profile}: ${before.done} runs, ${Math.round((performance.now() - startedAt) / 1_000)} s`);
  return before;
}

const said = (err) => (err.stderr ? `${err.cmd.slice(0, 160)}: ${err.stderr.trim().split('\n').at(-1)}` : err.message);

const rounded = (runs) => ({ median: Math.round(median(runs)), p90: Math.round(p90(runs)) });
const middle = (taken, field) => median(taken.map((t) => t[field]));

function resultOf(key, taken, { compiled, loads, date }, profile) {
  const [id, temp] = key.split(' ');
  const noFix = id.endsWith('.nofix');
  const plain = id.replace('.nofix', '');
  const [, startTemp, state] = /^start\.(cold|warm)\.(.+)$/.exec(plain) ?? [];
  const name = startTemp ? `${startTemp} start, ${state}` : NAMES[plain];
  const each = Object.keys(taken[0].waits ?? {}).map((wait) => {
    const of = taken.map((t) => t.waits[wait]);
    return [wait, { ...rounded(of.map((t) => t.ms)), requests: middle(of, 'requests') }];
  });
  return makeResult({
    client: 'android',
    path: { id, name: noFix ? `${name}, no location fix` : name },
    profile,
    temp,
    runs: taken.map((t) => t.ms),
    requests: middle(taken, 'requests'),
    connections: middle(taken, 'connections'),
    bytes: Math.round(middle(taken, 'bytes')),
    ...(startTemp ? { card: { ...rounded(taken.map((t) => t.card)), runs: taken.map((t) => t.card) } } : {}),
    ...(each.length ? { waits: Object.fromEntries(each) } : {}),
    commit,
    date,
    where: 'emulator+stub+link',
    notes: `benchmark build (stable, arm64, R8, not debuggable); dexopt ${compiled}; ${noFix ? 'no location fix' : 'fix known at PGP'}; load ${Math.min(...loads).toFixed(0)} to ${Math.max(...loads).toFixed(0)}`,
  });
}

function timingsSent() {
  const logs = join(o.out, 'logs');
  const lines = readdirSync(logs)
    .filter((name) => name.startsWith('android-'))
    .flatMap((name) =>
      readFileSync(join(logs, name), 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line)),
    );
  const requests = lines.filter((entry) => entry.type === 'request');
  return `${requests.filter((entry) => entry.path.startsWith('/api/timings')).length} of ${requests.length} requests went to /api/timings`;
}

mkdirSync(PARTS, { recursive: true });
if (o.again) for (const unit of o.unit) for (const profile of o.profile) rmSync(join(PARTS, `${unit}-${profile}.json`), { force: true });
const stub = await startStub(STUB);
let code = 0;
try {
  await prepareDevice();
  for (const unit of o.unit) {
    for (const profile of o.profile) {
      const part = await measure(unit, profile);
      const results = Object.entries(part.taken).map(([key, taken]) => resultOf(key, taken, part, profile));
      console.log(writeResults(o.out, `android-${unit}-${profile}`, results));
    }
  }
} catch (err) {
  code = err instanceof OutOfTime ? 3 : 1;
  console.error(code === 3 ? 'out of time: run the same command on a new lease to go on from here' : said(err));
}
console.log(timingsSent());
stub.stop();
process.exit(code);
