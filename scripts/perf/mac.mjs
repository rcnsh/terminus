#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { loadavg } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { startCanary } from './canary.mjs';
import { BenchApp, ageKeptCard, buildBench, bundleBench, remove, signIn, watchMarks, wipe } from './mac-app.mjs';
import { PROFILES } from './profiles.mjs';
import { makeResult, median, writeResults } from './results.mjs';
import { takeRuns, wholePaths } from './runs.mjs';
import { OUT, PORTS, WEDNESDAY_10AM_IN_TERM, ask, askJson, commitNow, inTurns, pause, startLink, startStub } from './stack.mjs';

const NAMES = {
  'start.cold': 'process start to the menu bar text',
  P1: 'first run without an email, to the first card',
  P2: 'start without an email to the next screen',
  'P1.pair': 'first run with a pairing code, to the first card',
  'P2.pair': 'pairing code to the next screen',
  P3: 'relaunch to a card in the popover',
  P3b: "relaunch to today's list",
  'P3.old': 'relaunch to the old card, 20 minutes old',
  'P3b.old': 'relaunch to a fresh card, the kept one 20 minutes old',
  'P3.fresh': 'relaunch to a fresh card',
  'P3.popover': 'open the popover to a card',
  'P3.popover.fresh': 'open the popover to a fresh card',
  'P4.nearby': 'open Nearby',
  'P4.now': 'back to Next',
  'P4.settings': 'open Settings',
  P5: 'map first frame (route lines)',
  P5b: 'pick a service to its live buses',
  P5c: 'map streets drawn',
  'P5.first': 'first map ever, first frame',
  'P5c.first': 'first map ever, streets drawn',
  'P5.ahead': 'first map ever, its files fetched ahead, first frame',
  'P5c.ahead': 'first map ever, its files fetched ahead, streets drawn',
  P6: 'save a profile change',
  P8: 'plan a trip to a favourite',
};
const PLACES = { undecided: '', fix: '.fix', nofix: '.nofix' };
const PLACE_NAMES = { undecided: '', fix: ', location at once', nofix: ', no location in 5 s' };
const SETTLE_MS = 300;

export function countIn(events, { from, to }) {
  const at = (event) => Date.parse(event.time);
  const requests = events.filter((e) => e.type === 'request').map((e) => ({ ...e, ended: at(e), began: at(e) - e.durationMs }));
  const here = requests.filter((r) => r.began >= from && r.began <= to);
  const bytes = here.reduce((sum, r) => sum + (r.requestBytes ?? 0) + (r.ended <= to ? (r.responseBytes ?? 0) : 0), 0);
  return {
    requests: here.length,
    aborted: here.filter((r) => r.aborted && r.ended <= to).length,
    connections: events.filter((e) => e.type === 'connect' && at(e) >= from && at(e) <= to).length,
    bytes,
  };
}

class Visit {
  constructor({ bench, link, marks, place, stub, canary }) {
    Object.assign(this, { bench, link, marks, place, stub, canary, suffix: PLACES[place], taken: [] });
  }

  async launch(...say) {
    await this.settle({ drop: true });
    this.app = new BenchApp(this.bench, this.marks, { place: this.place, say });
    const { at, ms } = await this.app.mark('launch_first_frame');
    this.launched = at - ms;
  }

  async settle({ drop = false } = {}) {
    await this.canary.calm();
    await this.link.quiet();
    if (drop) await this.link.drop();
    await pause(SETTLE_MS);
  }

  keep(id, temp, mark, from = mark.at - mark.ms) {
    this.taken.push({ id: id + this.suffix, place: this.place, name: id, temp, ms: mark.at - from, from, to: mark.at });
  }

  async tap(temp, line, waits) {
    await this.settle({ drop: temp === 'cold' });
    this.app.forget(...Object.keys(waits));
    this.app.say(line);
    for (const [wait, id] of Object.entries(waits)) this.keep(id, temp, await this.app.mark(wait));
  }

  async quit() {
    await this.app?.quit();
    this.app = null;
  }
}

const OPENED = { popover_card: 'P3.popover', popover_fresh_card: 'P3.popover.fresh' };

async function closed(v, what) {
  await v.settle();
  v.app.say(`${what} close`);
  await pause(SETTLE_MS);
}

async function app(v) {
  await v.launch();
  v.keep('start.cold', 'cold', await v.app.mark('launch_first_card'), v.launched);
  await v.tap('cold', 'popover', OPENED);
  await closed(v, 'popover');
  await v.tap('warm', 'popover', OPENED);
  if (v.place !== 'undecided') {
    await v.tap('cold', 'tab nearby', { tab_switch: 'P4.nearby' });
    return;
  }
  for (const temp of ['cold', 'warm']) {
    await v.tap(temp, 'tab nearby', { tab_switch: 'P4.nearby' });
    await v.tap(temp, 'tab mrt', { tab_switch: 'P8' });
    await v.tap(temp, 'tab plan', { tab_switch: 'P4.now' });
  }
  for (const temp of ['cold', 'warm']) {
    await v.tap(temp, 'settings', { settings_rows: 'P4.settings' });
    await v.tap(temp, 'save', { profile_save: 'P6' });
    await closed(v, 'settings');
  }
}

async function relaunch(v) {
  await v.launch('popover');
  const card = await v.app.mark('popover_card');
  v.keep('P3', 'cold', card, v.launched);
  v.keep('P3b', 'cold', await v.app.mark('popover_day'), v.launched);
  v.keep('P3.fresh', 'cold', later(card, await v.app.mark('launch_fresh_card')), v.launched);
}

const later = (a, b) => (a.at > b.at ? a : b);

async function relaunchOld(v) {
  const { headers } = await ask({ port: v.stub, path: '/' });
  const now = Date.parse(headers.date);
  const kept = ageKeptCard(v.bench, { fromMs: now - 20 * 60_000, staleMs: now - 10 * 60_000 });
  await v.launch('popover');
  const card = await v.app.mark('popover_card');
  const fresh = later(card, await v.app.mark('launch_fresh_card'));
  v.keep('P3.old', 'cold', (kept && v.app.already('launch_old_card')) || card, v.launched);
  v.keep('P3b.old', 'cold', fresh, v.launched);
}

const DRAWN = { map_first_frame: 'P5', map_streets: 'P5c' };

async function map(v) {
  await v.launch();
  await v.app.mark('launch_first_card');
  await v.tap('cold', 'map', DRAWN);
  await v.tap('cold', 'buses D2', { map_first_bus: 'P5b' });
  await v.tap('warm', 'buses A1', { map_first_bus: 'P5b' });
  await closed(v, 'map');
  await v.tap('warm', 'map', DRAWN);
}

async function mapFirst(v) {
  wipe(v.bench);
  signIn(v.bench, v.account.token);
  await v.launch();
  await v.app.mark('launch_first_card');
  await v.tap('cold', 'map', { map_first_frame: 'P5.first', map_streets: 'P5c.first' });
}

async function mapAhead(v) {
  wipe(v.bench);
  signIn(v.bench, v.account.token);
  await v.launch();
  await v.app.mark('launch_first_card');
  v.app.say('map ahead');
  await v.app.mark('map_ahead');
  await v.tap('cold', 'map', { map_first_frame: 'P5.ahead', map_streets: 'P5c.ahead' });
}

const firstRun = (how, suffix) => async (v) => {
  wipe(v.bench);
  const line = await how(v);
  await v.launch('popover');
  const opened = await v.app.mark('popover_sign_in');
  await v.settle();
  v.app.say(line);
  const next = await v.app.mark('start_tap_next_screen');
  const card = await v.app.mark('onboarding_first_card');
  v.keep(`P2${suffix}`, 'cold', next);
  const waits = { open: opened.at - v.launched, tap: next.ms, card: card.ms - next.ms };
  const spans = [
    { from: v.launched, to: opened.at },
    { from: card.at - card.ms, to: card.at },
  ];
  v.taken.push({ id: `P1${suffix}`, name: `P1${suffix}`, place: v.place, temp: 'cold', ms: waits.open + card.ms, spans, waits });
};

const anon = firstRun(() => 'anon', '');
const pairWithCode = firstRun(async ({ stub }) => {
  const headers = await seededAccount(stub);
  const { code } = await askJson({ port: stub, method: 'POST', path: '/api/me/pair-code', headers, body: {} });
  return `pair ${code}`;
}, '.pair');

let lastPairing = Promise.resolve();
function pair(v) {
  const mine = lastPairing.then(() => pairWithCode(v));
  lastPairing = mine.catch(() => {});
  return mine;
}

const JOBS = [
  { name: 'mapFirst', take: mapFirst, bare: true, shards: 3 },
  { name: 'mapAhead', take: mapAhead, bare: true },
  { name: 'app', take: app, place: 'nofix', shards: 3 },
  { name: 'app', take: app, shards: 3 },
  { name: 'relaunch', take: relaunch, place: 'nofix', shards: 2 },
  { name: 'map', take: map, needsMap: true, shards: 2 },
  { name: 'app', take: app, place: 'fix' },
  { name: 'relaunch', take: relaunch },
  { name: 'relaunch', take: relaunch, place: 'fix' },
  { name: 'relaunchOld', take: relaunchOld, place: 'fix' },
  { name: 'firstRun', take: anon, bare: true },
  { name: 'pair', take: pair, bare: true },
];

async function makeAccount(stub) {
  const seeded = await seededAccount(stub);
  const { token } = await askJson({ port: stub, method: 'POST', path: '/api/auth/anon', body: { name: 'bench' } });
  return { token, seeded, headers: { authorization: `Bearer ${token}` } };
}

async function classIn50Minutes(stub, { seeded, headers }) {
  const { status } = await ask({ port: stub, method: 'POST', path: '/__stub/class?in=50' });
  if (status !== 200) throw new Error(`/__stub/class: ${status}`);
  const profile = await askJson({ port: stub, path: '/api/me/profile', headers: seeded });
  await askJson({ port: stub, method: 'PUT', path: '/api/me/profile', headers, body: profile });
}

async function seededAccount(stub) {
  const { token } = await askJson({ port: stub, method: 'POST', path: '/__stub/session' });
  return { authorization: `Bearer ${token}` };
}

async function prime(v, needsMap) {
  wipe(v.bench);
  signIn(v.bench, v.account.token);
  await v.launch(...(needsMap ? ['map'] : []));
  await v.app.mark('launch_first_card');
  if (needsMap) await v.app.mark('map_streets');
  await v.settle();
  await v.quit();
}

function resultOf({ id, name, place, temp, profile, taken, retaken, retried }, { commit, notes }) {
  const middle = (field) => median(taken.map((t) => t[field]));
  const waits = Object.keys(taken[0].waits ?? {}).map((wait) => [wait, Math.round(median(taken.map((t) => t.waits[wait])))]);
  return makeResult({
    client: 'mac',
    path: { id, name: NAMES[name] + PLACE_NAMES[place] },
    profile,
    temp,
    runs: taken.map((t) => t.ms),
    requests: middle('requests'),
    bytes: Math.round(middle('bytes')),
    connections: middle('connections'),
    aborted: middle('aborted'),
    ...(waits.length ? { waits: Object.fromEntries(waits) } : {}),
    retaken,
    retried,
    commit,
    where: 'this Mac+stub+link',
    notes,
  });
}

async function main() {
  const { values: o } = parseArgs({
    options: {
      out: { type: 'string', default: OUT },
      runs: { type: 'string', default: '10' },
      stub: { type: 'string', default: String(PORTS.stub) },
      links: { type: 'string', default: String(PORTS.links[0]) },
      profile: { type: 'string', multiple: true, default: Object.keys(PROFILES) },
      group: { type: 'string', multiple: true, default: [...new Set(JOBS.map((job) => job.name))] },
      bin: { type: 'string' },
    },
  });
  const [stubPort, ports, runs] = [Number(o.stub), o.links.split(',').map(Number), Number(o.runs)];
  const out = resolve(o.out);
  const dir = join(out, 'mac');
  const commit = commitNow();
  const bin = o.bin ? resolve(o.bin) : buildBench(join(dir, 'build'));
  const awake = spawn('caffeinate', ['-dim', '-w', String(process.pid)], { stdio: 'ignore' });
  const benches = new Map();
  const lost = [];
  let [timingsSent, connections, loads] = [0, 0, []];
  let marks, stub, canary;

  async function measure({ name, take, profile, place = 'undecided', bare = false, needsMap = false, runs, shard }, port) {
    const bench = benches.get(port);
    const log = join(out, 'logs', `mac-${name}-${place}-${profile}-${shard}.jsonl`);
    const job = `${name} ${place} ${profile}`;
    const began = performance.now();
    let link;
    try {
      link = await startLink({ profile, listen: port, stub: stubPort, log, realDates: true });
      const v = new Visit({ bench, link, marks, place, stub: stubPort, canary });
      let primed = bare;
      const visit = async () => {
        v.taken = [];
        loads.push(loadavg()[0]);
        try {
          v.account ??= await makeAccount(stubPort);
          await classIn50Minutes(stubPort, v.account);
          if (!primed) await prime(v, needsMap);
          primed = true;
          await link.mark(job);
          await take(v);
          await v.settle();
          return v.taken;
        } finally {
          await v.quit();
        }
      };
      const { parts, why } = await takeRuns({ runs, visit, canary, say: (text) => console.log(`${job}, ${text}`) });
      if (why) lost.push(`${job}: ${why}`);
      const events = readFileSync(log, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line));
      timingsSent += events.filter((e) => e.path?.startsWith('/api/timings')).length;
      connections += events.filter((e) => e.type === 'connect').length;
      console.log(`${job}: ${runs} runs in ${Math.round((performance.now() - began) / 1_000)} s`);
      const counted = (t) => {
        const counts = (t.spans ?? [t]).map((span) => countIn(events, span));
        const sum = (field) => counts.reduce((total, c) => total + c[field], 0);
        return { ...t, requests: sum('requests'), aborted: sum('aborted'), connections: sum('connections'), bytes: sum('bytes') };
      };
      return parts.map((part) => ({ ...part, profile, taken: part.taken.map(counted) }));
    } catch (err) {
      lost.push(`${job}: ${err.message}`);
      return [];
    } finally {
      wipe(bench);
      link?.stop();
    }
  }

  try {
    stub = await startStub(stubPort, { STUB_NOW: WEDNESDAY_10AM_IN_TERM });
    canary = await startCanary();
    marks = await watchMarks();
    for (const port of ports) benches.set(port, await bundleBench({ bin, dir, name: String(port), base: `http://localhost:${port}` }));
    for (const profile of o.profile) {
      loads = [];
      const jobs = JOBS.filter((job) => o.group.includes(job.name)).flatMap(({ shards = 1, ...job }) => {
        const parts = Math.min(shards, ports.length, runs);
        return Array.from({ length: parts }, (_, shard) => ({
          ...job,
          profile,
          shard,
          runs: Math.floor(runs / parts) + (shard < runs % parts ? 1 : 0),
        }));
      });
      const { whole, lost: short } = wholePaths(await inTurns(jobs, ports, measure), runs);
      lost.push(...short);
      const load = `load ${Math.min(...loads).toFixed(1)} to ${Math.max(...loads).toFixed(1)}`;
      const apps = ports.length === 1 ? 'one app at a time' : `${ports.length} apps at once`;
      const notes = `Bench build: release optimisation with DEBUG, ad hoc signed, ${apps}, ${load}.`;
      if (whole.length) {
        const results = whole.map((path) => resultOf(path, { commit, notes }));
        console.log(writeResults(out, `mac-${profile}`, results));
      }
    }
    for (const why of lost) console.log(`NOT MEASURED ${why}`);
    console.log(`requests to /api/timings: ${timingsSent}, connections from the apps: ${connections}, stalls: ${canary.stalls.length}`);
  } finally {
    canary?.stop();
    marks?.stop();
    awake.kill();
    stub?.stop();
    for (const bench of benches.values()) remove(bench);
  }
  process.exit(lost.length ? 1 : 0);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
