#!/usr/bin/env node

import { writeFileSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import { haversineM } from '../../src/geo.ts';
import { cli } from './cli.mjs';

const USAGE = `usage: node scripts/probes/record_buses.mjs [--site https://terminus.run] [--minutes 10] [--out trace.json] [A1 A2 D1 D2]

Reads /api/buses on a live site every 5 s per service for --minutes (at most 60),
with a throwaway anonymous account, and checks each bus's \`along\` between readings.
Prints a Markdown report; exits 1 on a flagged move, or when it saw no buses.`;
const { usage, opt, services } = cli('record_buses', USAGE);
const SITE = opt('site', 'https://terminus.run').replace(/\/+$/, '');
const MINUTES = Number(opt('minutes', '10'));
if (!(MINUTES > 0 && MINUTES <= 60)) usage('--minutes is a number of minutes, more than 0 and at most 60');
const OUT = opt('out', null);
const SERVICES = services(['A1', 'A2', 'D1', 'D2']);
const EVERY_MS = 5_000;
const BACK_M = 60;
const AHEAD_M = 100;
const AHEAD_MPS = 20;
const FIRST_BACKOFF_MS = 20_000;
const MAX_BACKOFF_MS = 5 * 60_000;
const TIMEOUT_MS = 15_000;
const within = () => AbortSignal.timeout(TIMEOUT_MS);
const stopping = new AbortController();
const untilStopped = () => AbortSignal.any([stopping.signal, within()]);
const sleep = (ms) => wait(ms, undefined, { signal: stopping.signal }).catch(() => {});

for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => stopping.abort());

function lengthOf(line) {
  let total = 0;
  for (let i = 1; i < line.length; i++) total += haversineM(line[i - 1][1], line[i - 1][0], line[i][1], line[i][0]);
  return total;
}

async function record() {
  const res = await fetch(`${SITE}/api/auth/anon`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-terminus-client': 'probe/1' },
    body: '{"name":"bus recorder"}',
    signal: within(),
  });
  const { token } = await res.json().catch(() => ({}));
  if (!token) throw new Error(`no anonymous account: HTTP ${res.status}`);
  const headers = { authorization: `Bearer ${token}` };
  const rows = [];
  let failed = 0;
  let routes = {};
  try {
    const campus = await (await fetch(`${SITE}/api/campus`, { headers, signal: untilStopped() })).json();
    routes = Object.fromEntries(
      SERVICES.map((s) => [s, { line: campus.routes?.[s]?.line ?? [], loop: campus.routes?.[s]?.loop === true }]),
    );
    const end = Date.now() + MINUTES * 60_000;
    let backoff = 0;
    while (!stopping.signal.aborted && Date.now() < end) {
      const tick = Date.now();
      const failedBefore = failed;
      await Promise.all(
        SERVICES.map(async (svc) => {
          try {
            const r = await fetch(`${SITE}/api/buses?svc=${encodeURIComponent(svc)}`, { headers, signal: untilStopped() });
            if (!r.ok) return void failed++;
            const d = await r.json();
            const colo = r.headers.get('cf-ray')?.split('-')[1] ?? '?';
            for (const b of d.buses ?? []) rows.push({ t: tick, svc, colo, ...b });
          } catch {
            if (!stopping.signal.aborted) failed++;
          }
        }),
      );
      if (failed > failedBefore) {
        backoff = Math.min(MAX_BACKOFF_MS, backoff ? backoff * 2 : FIRST_BACKOFF_MS);
        console.error(`${failed - failedBefore} requests failed, waiting ${backoff / 1000} s`);
        await sleep(Math.min(backoff, Math.max(0, end - Date.now())));
      } else {
        backoff = 0;
        await sleep(Math.max(0, EVERY_MS - (Date.now() - tick)));
      }
    }
  } catch (err) {
    if (!stopping.signal.aborted) throw err;
  } finally {
    await fetch(`${SITE}/api/me`, { method: 'DELETE', headers, signal: within() }).catch(() => {});
  }
  return { routes, rows, failed };
}

function check({ routes, rows }) {
  const out = [];
  const bad = [];
  for (const svc of SERVICES) {
    const { line = [], loop = false } = routes[svc] ?? {};
    const total = lengthOf(line);
    const byBus = new Map();
    for (const r of rows.filter((x) => x.svc === svc)) {
      if (!byBus.has(r.id)) byBus.set(r.id, []);
      byBus.get(r.id).push(r);
    }
    let moves = 0,
      offLine = 0,
      readings = 0,
      maxBack = 0,
      maxRate = 0;
    for (const [id, list] of byBus) {
      let prev = null;
      for (const r of list) {
        readings++;
        if (r.along == null) {
          offLine++;
          prev = null;
          continue;
        }
        if (prev && r.along !== prev.along) {
          moves++;
          let gone = r.along - prev.along;
          if (loop && total > 0 && gone < -total / 2) gone += total;
          if (loop && total > 0 && gone > total / 2) gone -= total;
          const dt = (r.t - prev.t) / 1000;
          maxBack = Math.max(maxBack, -gone);
          if (dt > 0) maxRate = Math.max(maxRate, gone / dt);
          if (gone < -BACK_M || gone > AHEAD_M + AHEAD_MPS * dt) {
            bad.push({
              svc,
              bus: id.slice(0, 6),
              at: new Date(r.t).toISOString().slice(11, 19),
              from: Math.round(prev.along),
              to: Math.round(r.along),
              gone: Math.round(gone),
              dt: Math.round(dt),
              colos: prev.colo === r.colo ? r.colo : `${prev.colo} → ${r.colo}`,
            });
          }
        }
        if (!prev || r.along !== prev.along) prev = r;
      }
    }
    out.push(
      `| ${svc} | ${byBus.size} | ${readings} | ${offLine} | ${moves} | ${Math.round(Math.max(0, maxBack))} m | ${maxRate.toFixed(1)} m/s |`,
    );
  }
  return { table: out, bad };
}

const trace = await record();
if (OUT) writeFileSync(OUT, JSON.stringify(trace));
const { table, bad } = check(trace);
const moving = trace.rows.filter((r) => r.moving).length;
console.log(`## Live buses on ${SITE}: ${MINUTES} min, every ${EVERY_MS / 1000} s${stopping.signal.aborted ? ', stopped early' : ''}\n`);
console.log(
  `A *move* is a reading whose \`along\` differs from the bus's previous one on its line. A move is flagged when it goes back more than ${BACK_M} m, or forward more than ${AHEAD_M} m + ${AHEAD_MPS} m/s since the previous one: a switch to the other side of the road, or a jump.\n`,
);
console.log('| service | buses | readings | off its line | moves | furthest back | fastest |');
console.log('|---|---|---|---|---|---|---|');
for (const line of table) console.log(line);
const colos = [...new Set(trace.rows.map((r) => r.colo))];
console.log(
  `\n${trace.rows.length} readings, ${moving} of a moving bus; ${trace.failed} requests failed. Answered from ${colos.join(', ')}.`,
);
if (!trace.rows.length) {
  console.log('\n**No buses seen**, so nothing was checked: none running (try inside their hours), or the feed is down.');
  process.exitCode = 1;
} else if (!bad.length) console.log('\n**No flagged moves:** no bus switched sides or jumped.');
else {
  console.log(
    `\n**${bad.length} flagged moves:**\n\n| service | bus | at (UTC) | from | to | moved | over | data centre |\n|---|---|---|---|---|---|---|---|`,
  );
  for (const b of bad) console.log(`| ${b.svc} | ${b.bus} | ${b.at} | ${b.from} m | ${b.to} m | ${b.gone} m | ${b.dt} s | ${b.colos} |`);
  process.exitCode = 1;
}
