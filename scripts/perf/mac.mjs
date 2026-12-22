#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { loadavg } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { BenchApp, buildBench, bundleBench, signIn, watchMarks, wipe } from './mac-app.mjs';
import { PROFILES } from './profiles.mjs';
import { makeResult, median, writeResults } from './results.mjs';
import { OUT, PORTS, askJson, commitNow, inTurns, pause, startLink, startStub } from './stack.mjs';

const NAMES = {
  'start.cold': 'process start to the menu bar text',
  P1: 'first run without an email, to the first card',
  P2: 'start without an email to the next screen',
  'P1.pair': 'first run with a pairing code, to the first card',
  'P2.pair': 'pairing code to the next screen',
  P3: 'relaunch to a card in the popover',
  P3b: "relaunch to today's list",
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
  P6: 'save a profile change',
  P8: 'plan a trip to a favourite',
};
const PLACES = { undecided: '', fix: '.fix', nofix: '.nofix' };
const PLACE_NAMES = { undecided: '', fix: ', location at once', nofix: ', no location in 5 s' };
const SETTLE_MS = 300;
const TRIES = 3;

export function countIn(events, { from, to }) {
  const at = (event) => Date.parse(event.time);
  const requests = events.filter((e) => e.type === 'request').map((e) => ({ ...e, ended: at(e), began: at(e) - e.durationMs }));
  const here = requests.filter((r) => r.began >= from && r.began <= to);
  const bytes = here.reduce((sum, r) => sum + (r.requestBytes ?? 0) + (r.ended <= to ? (r.responseBytes ?? 0) : 0), 0);
  return {
    requests: here.length,
    aborted: here.filter((r) => r.aborted).length,
    connections: events.filter((e) => e.type === 'connect' && at(e) >= from && at(e) <= to).length,
    bytes,
  };
}

class Visit {
  constructor({ bench, link, marks, place, account, stub }) {
    Object.assign(this, { bench, link, marks, place, account, stub, suffix: PLACES[place], taken: [] });
  }

  async launch(...say) {
    await this.link.quiet();
    await this.link.drop();
    await pause(SETTLE_MS);
    this.app = new BenchApp(this.bench, this.marks, { place: this.place, say });
    const { at, ms } = await this.app.mark('launch_first_frame');
    this.launched = at - ms;
  }

  async settle({ drop = false } = {}) {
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
  if (v.place !== 'undecided') return;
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
  v.keep('P3', 'cold', await v.app.mark('popover_card'), v.launched);
  v.keep('P3b', 'cold', await v.app.mark('popover_day'), v.launched);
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
  await wipe(v.bench);
  signIn(v.bench, v.account.token);
  await v.launch();
  await v.app.mark('launch_first_card');
  await v.tap('cold', 'map', { map_first_frame: 'P5.first', map_streets: 'P5c.first' });
}

const firstRun = (how, suffix) => async (v) => {
  await wipe(v.bench);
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
  { name: 'app', take: app, place: 'nofix', shards: 3 },
  { name: 'app', take: app, shards: 3 },
  { name: 'relaunch', take: relaunch, place: 'nofix', shards: 2 },
  { name: 'map', take: map, needsMap: true, shards: 2 },
  { name: 'app', take: app, place: 'fix' },
  { name: 'relaunch', take: relaunch },
  { name: 'relaunch', take: relaunch, place: 'fix' },
  { name: 'firstRun', take: anon, bare: true },
  { name: 'pair', take: pair, bare: true },
];

async function makeAccount(stub) {
  await askText(stub, '/__stub/class?in=50');
  const profile = await askJson({ port: stub, path: '/api/me/profile', headers: await seededAccount(stub) });
  const { token } = await askJson({ port: stub, method: 'POST', path: '/api/auth/anon', body: { name: 'bench' } });
  const headers = { authorization: `Bearer ${token}` };
  await askJson({ port: stub, method: 'PUT', path: '/api/me/profile', headers, body: profile });
  return { token };
}

async function seededAccount(stub) {
  const { token } = await askJson({ port: stub, method: 'POST', path: '/__stub/session' });
  return { authorization: `Bearer ${token}` };
}

async function askText(port, path) {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST' });
  if (!res.ok) throw new Error(`${path}: ${res.status}`);
}

async function prime(v, needsMap) {
  await wipe(v.bench);
  signIn(v.bench, v.account.token);
  await v.launch(...(needsMap ? ['map'] : []));
  await v.app.mark('launch_first_card');
  if (needsMap) await v.app.mark('map_streets');
  await v.settle();
  await v.quit();
}

function resultOf({ id, name, place, temp, profile, taken }, { commit, notes }) {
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
    commit,
    where: 'this Mac+stub+link',
    notes,
  });
}

function grouped(parts) {
  const whole = new Map();
  for (const t of parts) {
    const key = `${t.id} ${t.profile} ${t.temp}`;
    if (!whole.has(key)) whole.set(key, { ...t, taken: [] });
    whole.get(key).taken.push(t);
  }
  return [...whole.values()];
}

async function main() {
  const { values: o } = parseArgs({
    options: {
      out: { type: 'string', default: OUT },
      runs: { type: 'string', default: '10' },
      stub: { type: 'string', default: String(PORTS.stub) },
      links: { type: 'string', default: PORTS.links.join() },
      profile: { type: 'string', multiple: true, default: Object.keys(PROFILES) },
      group: { type: 'string', multiple: true, default: [...new Set(JOBS.map((job) => job.name))] },
      bin: { type: 'string' },
      keep: { type: 'boolean', default: false },
    },
  });
  const [stubPort, ports, runs] = [Number(o.stub), o.links.split(',').map(Number), Number(o.runs)];
  const out = resolve(o.out);
  const dir = join(out, 'mac');
  const commit = commitNow();
  const bin = o.bin ? resolve(o.bin) : buildBench(join(dir, 'build'));
  const awake = spawn('caffeinate', ['-dim', '-w', String(process.pid)], { stdio: 'ignore' });
  const stub = await startStub(stubPort);
  const marks = await watchMarks();
  const benches = new Map();
  for (const port of ports) benches.set(port, await bundleBench({ bin, dir, name: String(port), base: `http://localhost:${port}` }));
  const lost = [];
  let timingsSent = 0;
  const loads = [];

  async function measure({ name, take, profile, place = 'undecided', bare = false, needsMap = false, runs, shard }, port) {
    const bench = benches.get(port);
    const log = join(out, 'logs', `mac-${name}-${place}-${profile}-${shard}.jsonl`);
    const link = await startLink({ profile, listen: port, stub: stubPort, log });
    const v = new Visit({ bench, link, marks, place, stub: stubPort, account: await makeAccount(stubPort) });
    const began = performance.now();
    try {
      if (!bare) await prime(v, needsMap);
      for (let i = 1, tries = 1; i <= runs; i++) {
        const before = v.taken.length;
        loads.push(loadavg()[0]);
        try {
          await link.mark(`${name} ${place} ${i}`);
          await take(v);
          await v.settle();
          tries = 1;
        } catch (err) {
          v.taken.length = before;
          if (++tries > TRIES) throw err;
          console.log(`${name} ${place} ${profile} run ${i}, again: ${err.message}`);
          i--;
        } finally {
          await v.quit();
        }
      }
    } catch (err) {
      lost.push(`${name} ${place} ${profile}: ${err.message}`);
      return [];
    } finally {
      await wipe(bench);
      link.stop();
    }
    const events = readFileSync(log, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    timingsSent += events.filter((e) => e.path?.startsWith('/api/timings')).length;
    console.log(`${name} ${place} ${profile}: ${runs} runs in ${Math.round((performance.now() - began) / 1_000)} s`);
    return v.taken.map((t) => {
      const counts = (t.spans ?? [t]).map((span) => countIn(events, span));
      const sum = (field) => counts.reduce((total, c) => total + c[field], 0);
      return { ...t, profile, requests: sum('requests'), aborted: sum('aborted'), connections: sum('connections'), bytes: sum('bytes') };
    });
  }

  const jobs = JOBS.filter((job) => o.group.includes(job.name)).flatMap(({ shards = 1, ...job }) =>
    Array.from({ length: shards }, (_, shard) => shard).flatMap((shard) =>
      o.profile.map((profile) => ({ ...job, profile, shard, runs: Math.floor(runs / shards) + (shard < runs % shards ? 1 : 0) })),
    ),
  );
  const taken = await inTurns(jobs, ports, measure);
  const load = `load ${Math.min(...loads).toFixed(1)} to ${Math.max(...loads).toFixed(1)}`;
  const notes = `Bench build: release optimisation with DEBUG, ad hoc signed, ${ports.length} at once, ${load}.`;
  for (const profile of o.profile) {
    const results = grouped(taken.filter((t) => t.profile === profile)).map((g) => resultOf(g, { commit, notes }));
    if (results.length) console.log(writeResults(out, `mac-${profile}`, results));
  }
  for (const why of lost) console.log(`NOT MEASURED ${why}`);
  console.log(`requests to /api/timings: ${timingsSent}`);
  marks.stop();
  awake.kill();
  stub.stop();
  if (!o.keep) for (const bench of benches.values()) rmSync(bench.app, { recursive: true, force: true });
  process.exit(lost.length ? 1 : 0);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
