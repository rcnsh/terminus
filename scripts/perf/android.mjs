#!/usr/bin/env node
import { execFile, execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { loadavg } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs, promisify } from 'node:util';
import { Waits, buildIn, dexoptStatus, refusedIn, sumOf } from './android-log.mjs';
import { startCanary } from './canary.mjs';
import { PROFILES } from './profiles.mjs';
import { FEWEST_RUNS, TEMPS, makeResult, median, p90, writeResults } from './results.mjs';
import { StopTaking, takeRuns, wholePaths } from './runs.mjs';
import { OUT, ROOT, WEDNESDAY_10AM_IN_TERM, ask, askJson, pause, startLink, startStub } from './stack.mjs';

const run = promisify(execFile);
const APP = 'sh.rcn.terminus';
const APP_PORT = 8787;
const APK = join(ROOT, 'apps/android/app/build/outputs/apk/stable/debug/app-stable-arm64-v8a-debug.apk');
const PGP = '1.2915,103.7828';
const MAY_HAVE_TYPED = 'May have reached the device';
const PROVIDERS = ['fused', 'gps', 'network'];
const PERMISSIONS = ['ACCESS_FINE_LOCATION', 'ACCESS_COARSE_LOCATION', 'POST_NOTIFICATIONS'];
const LONGEST_WAIT_MS = 60_000;
const SERVICES = ['D2', 'A1', 'K', 'R1'];
const SET_UP_TRIES = 3;
const ADB_TRIES = 10;
const DEVICE_BACK_WITHIN_S = 120;
const ALARM_WITHIN_S = [17, 24];
const KEPT_CARD_OLD_AFTER_MIN = 20;
const WIFI = 'AndroidWifi';
const MAP_FILE_BYTES = 3_000_000;
const MAP_AHEAD_WITHIN_S = 90;
const NAMES = {
  P1: 'fresh install to first card',
  P2: 'start without an email',
  'P2.frame': 'start without an email, first frame of the next screen',
  P3: 'relaunch to a card on screen',
  P3b: 'relaunch to a fresh card',
  'P3.old': 'relaunch to a card on screen, the kept one old',
  'P3b.old': 'relaunch to a fresh card, the kept one old',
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
  'P5.ahead': 'first map open, its files fetched ahead, first frame',
  'P5c.ahead': 'first map open, its files fetched ahead, streets drawn',
  P6: 'save a profile change',
  P7: 'refresh alarm to the widget redrawn',
  P8: 'plan a trip to a favourite',
};
const UNITS = [
  'start.verify',
  'start.speed-profile',
  'start.old',
  'app',
  'app.nofix',
  'map',
  'map.ahead',
  'firstRun',
  'firstRun.nofix',
  'widget',
];

const { values: o } = parseArgs({
  options: {
    'agent-device': { type: 'string', default: process.env.AGENT_DEVICE },
    serial: { type: 'string', default: process.env.ANDROID_SERIAL },
    apk: { type: 'string', default: APK },
    'install-from': { type: 'string', default: ROOT },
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
const refuse = (why) => {
  console.error(why);
  process.exit(1);
};
const RUNS = Number(o.runs);
if (!Number.isInteger(RUNS) || RUNS < FEWEST_RUNS) refuse(`--runs ${o.runs}: a result needs ${FEWEST_RUNS} or more`);
for (const unit of o.unit) if (!UNITS.includes(unit)) refuse(`--unit ${unit}: use ${UNITS.join(', ')}`);
for (const profile of o.profile) if (!PROFILES[profile]) refuse(`--profile ${profile}: use ${Object.keys(PROFILES).join(', ')}`);
const STUB = Number(o.port);
const LINK = STUB + 1;
const PARTS = join(o.out, 'parts');
const stopAt = performance.now() + Number(o.minutes) * 60_000;
if (!existsSync(o.apk)) refuse(`no APK at ${o.apk}: build it first (docs/performance.md, Android)`);
mkdirSync(PARTS, { recursive: true });
const MEASURED_APK = join(resolve(o.out), 'measured.apk');
copyFileSync(o.apk, MEASURED_APK);
const commit = buildIn(execFileSync('unzip', ['-p', MEASURED_APK, 'classes*.dex'], { maxBuffer: 256e6 }).toString('latin1'));
if (!commit)
  refuse(`${o.apk} is not a benchmark build, so it may call terminus.run: build it with -Pbenchmark (docs/performance.md, Android)`);
const apk = createHash('sha256').update(readFileSync(MEASURED_APK)).digest('hex');

class OutOfTime extends StopTaking {}
class DeviceGone extends StopTaking {}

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
const agent = async (...args) => (await run(o['agent-device'], args, { cwd: o['install-from'], maxBuffer: 64e6 })).stdout;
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

async function metered(on) {
  const listed = await shell(`cmd netpolicy set metered-network ${WIFI} ${on}; cmd netpolicy list wifi-networks`);
  if (!listed.includes(`${WIFI};${on}`)) throw new Error(`Wi-Fi could not be set to ${on ? 'metered' : 'unmetered'}`);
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
    'svc wifi enable; svc power stayon true; appops set com.android.shell android:mock_location allow; settings put system screen_off_timeout 1800000',
  );
}

async function installFresh() {
  await shell(`pm uninstall ${APP}; true`);
  waits.build = null;
  await agent('install', APP, MEASURED_APK);
  await allow();
  await watchLog();
}

async function connect() {
  for (const port of [APP_PORT, STUB]) await adb('reverse', `tcp:${port}`, `tcp:${LINK}`);
}

const oneConnection = new http.Agent({ keepAlive: true, maxSockets: 1 });
const stubJson = (request) => askJson({ port: STUB, agent: oneConnection, ...request });

async function tellStub(path) {
  const { status, body } = await ask({ port: STUB, agent: oneConnection, method: 'POST', path });
  if (status !== 200) throw new Error(`${path}: ${status} ${body}`);
  return body.toString();
}

async function sameMoment() {
  await tellStub('/__stub/reset');
  await tellStub('/__stub/class?in=50');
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
  throw new DeviceGone('the device did not come back: open a new one and run the same command');
}

class Phone {
  constructor(link, profile, located) {
    Object.assign(this, { link, profile, locate: located ? fix.known : fix.none, taken: [], now: 0 });
  }

  keep(id, temp, taken) {
    this.taken.push({ id, temp, ...taken });
  }

  async read(wanted) {
    const seen = await waits.next(wanted, LONGEST_WAIT_MS);
    const { requests, connections, upBytes, downBytes } = await this.link.counts();
    return { ms: seen.ms, from: seen.from, to: seen.to, requests, connections, bytes: upBytes + downBytes };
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
  const { token } = await stubJson({ method: 'POST', path: '/__stub/session' });
  const { code } = await stubJson({ method: 'POST', path: '/api/me/pair-code', headers: { authorization: `Bearer ${token}` } });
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
  await agent('wait', 'text', 'Pair with a code instead');
  await phone.press('Pair with a code instead');
  await agent('wait', 'text', 'Pair this phone');
  await pause(1_000);
  await agent('type', mine.code).catch((err) => {
    if (!said(err).includes(MAY_HAVE_TYPED)) throw err;
  });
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

async function startWithAnOldCard(phone) {
  await phone.launchCold(...card('cold'));
  await tellStub(`/__stub/skip?min=${KEPT_CARD_OLD_AFTER_MIN}`);
  await phone.tap('Nearby', answered('Nearby'));
  const [, , fresh] = await phone.launchCold(...card('cold'));
  const shown = waits.seen.find(({ wait }) => wait === 'launch_old_card') ?? fresh;
  phone.keep('P3.old', 'cold', { ...fresh, ms: shown.ms, from: shown.from, to: shown.to });
  phone.keep('P3b.old', 'cold', fresh);
}

async function backToNow(phone, round, suffix) {
  const [now, fresh] = await phone.tap('Now', { ...tab('Now'), temp: 'warm' }, answered('Now'));
  if (round !== 'warm') return;
  phone.keep(`P4.now${suffix}`, 'warm', now);
  phone.keep(`P4.now.fresh${suffix}`, 'warm', fresh);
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
    await backToNow(phone, temp, '');
    await one('P8', 'KR MRT', { wait: 'place_card' });
    await phone.press('Next');
  }
}

async function appWithNoFix(phone) {
  const [, , fresh] = await phone.launchCold(...card('cold'));
  phone.keep('P3b.nofix', 'cold', fresh);
  for (const temp of TEMPS) {
    phone.keep('P4.nearby.nofix', temp, (await phone.tap('Nearby', { ...answered('Nearby'), temp }))[0]);
    await backToNow(phone, temp, '.nofix');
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

async function mapFetchedAhead(phone) {
  await shell(`am force-stop ${APP}`);
  await phone.link.quiet();
  await phone.link.drop();
  await signIn(phone);
  await phone.link.mark('map ahead');
  for (let s = 0; (await phone.link.counts()).downBytes < MAP_FILE_BYTES; s++) {
    if (s === MAP_AHEAD_WITHIN_S) throw new Error('no map file was fetched ahead');
    await pause(1_000);
  }
  await phone.link.quiet();
  const [frame, streets] = await phone.tap('Map', { wait: 'map_first_frame' }, { wait: 'map_streets' });
  phone.keep('P5.ahead', 'cold', frame);
  phone.keep('P5c.ahead', 'cold', streets);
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
  const spans = Object.values(taken).map(({ from, to }) => ({ from, to }));
  phone.keep(`P1${suffix}`, temp, { ...sums, waits: taken, spans });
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
  const [lat, lon] = PGP.split(',');
  for (let i = 0; i < 12; i++) {
    const res = await stubJson({ path: `/api/me/next?lat=${lat}&lon=${lon}&acc=10`, headers });
    const now = Date.parse((await tellStub('/__stub/skip?min=0')).replace('now ', '').trim());
    const moments = [res.card?.nextChangeAt, res.refreshAt].filter(Boolean).map((at) => (Date.parse(at) - now) / 1_000);
    const inS = Math.min(...moments.filter((s) => s > 0));
    if (inS >= soonest && inS <= latest) return;
    const skip = inS > latest ? inS - (soonest + latest) / 2 : inS + 2;
    await tellStub(`/__stub/skip?min=${skip / 60}`);
  }
  throw new Error('no moment soon enough for the refresh alarm');
}

async function widget(phone, mine) {
  for (const temp of TEMPS) {
    await sameMoment();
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
  'start.old': { prepare: signIn, take: startWithAnOldCard },
  app: { prepare: signIn, take: app },
  'app.nofix': { located: false, prepare: signIn, take: appWithNoFix },
  map: { prepare: fetchMapOnce, take: map },
  'map.ahead': { unmetered: true, take: mapFetchedAhead },
  firstRun: { take: (phone) => firstRun(phone, '') },
  'firstRun.nofix': { located: false, take: (phone) => firstRun(phone, '.nofix') },
  widget: { prepare: async (phone) => signIn(phone).then((mine) => placeWidget().then(() => mine)), take: widget },
};

const partFile = (unit, profile) => join(PARTS, `${unit}-${profile}.json`);
const resultName = (unit, profile) => `android-${unit}-${profile}`;

function partOf(unit, profile) {
  const file = partFile(unit, profile);
  const part = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { apk, commit, runs: RUNS, paths: [], loads: [] };
  if (part.apk !== apk || part.runs !== RUNS)
    throw new Error(
      `${unit} ${profile} in ${o.out} is ${part.runs ?? part.done} runs of another build (${part.commit}), and this is ${RUNS} of ${commit}: --again measures it anew, --out keeps both`,
    );
  return part;
}

async function measure(unit, profile, canary) {
  const { compiled = 'verify', located = true, unmetered = false, prepare, take } = WORK[unit];
  const part = partOf(unit, profile);
  const job = `${unit} ${profile}`;
  const isWhole = () => part.paths.length > 0 && part.paths.every((path) => path.taken.length === RUNS);
  if (isWhole()) return { part, lost: [] };
  const stamp = new Date().toISOString().replaceAll(/[:.]/g, '-');
  const log = join(o.out, 'logs', `android-${unit}-${profile}-${stamp}.jsonl`);
  const link = await startLink({ profile, listen: LINK, stub: STUB, log });
  const startedAt = performance.now();
  const phone = new Phone(link, profile, located);

  const checked = async (what, act) => {
    if (performance.now() > stopAt) throw new OutOfTime();
    const read = readFileSync(log, 'utf8').length;
    try {
      await sameMoment();
      const got = await act();
      await link.quiet();
      const refused = refusedIn(
        readFileSync(log, 'utf8')
          .slice(read)
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line)),
      );
      if (refused.length) throw new Error(refused.join(', '));
      if (waits.build !== commit) throw new Error(`the app on the phone says it is ${waits.build}, not ${commit}`);
      return got;
    } catch (err) {
      console.error(`${job} ${what}: ${said(err)}`);
      if (err instanceof StopTaking) throw err;
      await agent('screenshot', join(resolve(o.out), `failed-android-${unit}-${profile}.png`)).catch(() => {});
      await reconnect();
      throw new Error(said(err), { cause: err });
    }
  };

  const setUp = async () => {
    await connect();
    await metered(!unmetered);
    await installFresh();
    await resetProviders();
    part.compiled = await compile(compiled);
    const signedIn = await (prepare ?? openOnce)(phone);
    await resetProviders();
    return signedIn;
  };

  try {
    let mine;
    for (let tries = 1; ; tries++) {
      try {
        mine = await checked('set-up', setUp);
        break;
      } catch (err) {
        if (err instanceof StopTaking || tries === SET_UP_TRIES) throw err;
      }
    }
    const visit = () =>
      checked('run', async () => {
        phone.now++;
        phone.taken = [];
        await take(phone, mine);
        return phone.taken;
      });
    const save = (paths) => {
      Object.assign(part, { paths, date: new Date().toISOString() });
      part.loads.push(loadavg()[0]);
      writeFileSync(partFile(unit, profile), JSON.stringify(part));
    };
    phone.now = Math.max(0, ...part.paths.map((path) => path.taken.length));
    const { parts, why } = await takeRuns({
      runs: RUNS,
      visit,
      canary,
      kept: part.paths,
      save,
      say: (text) => console.log(`${job}, ${text}`),
    });
    part.paths = parts;
    const { lost } = wholePaths(parts, RUNS);
    console.log(`${job}: ${isWhole() ? 'done' : 'not whole'}, ${Math.round((performance.now() - startedAt) / 1_000)} s`);
    return { part, lost: [...lost.map((path) => `${job} ${path}`), ...(why ? [`${job}: ${why}`] : [])] };
  } finally {
    await shell(`am force-stop ${APP}`).catch(() => {});
    for (const port of [APP_PORT, STUB]) await adb('reverse', '--remove', `tcp:${port}`).catch(() => {});
    link.stop();
    await pause(300);
  }
}

async function openOnce() {
  await agent('open', APP, '--no-snapshot');
  await waits.next({ wait: 'launch_first_frame' }, LONGEST_WAIT_MS);
}

const said = (err) => (err.stderr ? `${err.cmd.slice(0, 160)}: ${err.stderr.trim().split('\n').at(-1)}` : err.message);

const rounded = (runs) => ({ median: Math.round(median(runs)), p90: Math.round(p90(runs)) });
const middle = (taken, field) => median(taken.map((t) => t[field]));

function resultOf({ id, temp, taken, retaken, retried }, { compiled, loads, date }, profile) {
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
    retaken,
    retried,
    commit,
    date,
    where: 'emulator+stub+link',
    notes: `benchmark build (stable, arm64, R8, not debuggable); dexopt ${compiled}; ${noFix ? 'no location fix' : 'fix known at PGP'}; load ${Math.min(...loads).toFixed(0)} to ${Math.max(...loads).toFixed(0)}`,
  });
}

function traffic() {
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
  const sent = requests.filter((entry) => entry.path.startsWith('/api/timings')).length;
  const connections = lines.filter((entry) => entry.type === 'connect').length;
  return `${sent} of ${requests.length} requests went to /api/timings, on ${connections} connections from the app`;
}

const jobs = o.unit.flatMap((unit) => o.profile.map((profile) => ({ unit, profile })));
if (o.again)
  for (const { unit, profile } of jobs)
    for (const file of [partFile(unit, profile), join(o.out, `${resultName(unit, profile)}.json`)]) rmSync(file, { force: true });
try {
  for (const { unit, profile } of jobs) partOf(unit, profile);
} catch (err) {
  refuse(err.message);
}
console.log(`benchmark build of ${commit}`);
const lost = [];
let stopped = null;
let stub, canary;
try {
  stub = await startStub(STUB, { STUB_NOW: WEDNESDAY_10AM_IN_TERM });
  canary = await startCanary();
  await prepareDevice();
  for (const { unit, profile } of jobs) {
    if (stopped) {
      lost.push(`${unit} ${profile}: not reached`);
      continue;
    }
    try {
      const { part, lost: short } = await measure(unit, profile, canary);
      lost.push(...short);
      const { whole } = wholePaths(part.paths, RUNS);
      if (whole.length)
        console.log(
          writeResults(
            o.out,
            resultName(unit, profile),
            whole.map((path) => resultOf(path, part, profile)),
          ),
        );
    } catch (err) {
      if (err instanceof StopTaking) stopped = err;
      lost.push(`${unit} ${profile}: ${err instanceof OutOfTime ? 'out of time' : said(err)}`);
    }
  }
} catch (err) {
  lost.push(said(err));
}
for (const why of lost) console.log(`NOT MEASURED ${why}`);
console.log(`${traffic()}, ${canary?.stalls.length ?? 0} stalls`);
if (stopped) console.error(`${stopped.message || 'out of time'}: run the same command on a new lease to go on from here`);
canary?.stop();
stub?.stop();
process.exit(stopped instanceof OutOfTime ? 3 : lost.length ? 1 : 0);
