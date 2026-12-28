#!/usr/bin/env node

import { writeFileSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import { AHEAD_M, AHEAD_MPS, BACK_M, checkMoves } from './bus_moves.mjs';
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
const FIRST_BACKOFF_MS = 20_000;
const MAX_BACKOFF_MS = 5 * 60_000;
const TIMEOUT_MS = 15_000;
const within = () => AbortSignal.timeout(TIMEOUT_MS);
const stopping = new AbortController();
const untilStopped = () => AbortSignal.any([stopping.signal, within()]);
const sleep = (ms) => wait(ms, undefined, { signal: stopping.signal }).catch(() => {});

for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => stopping.abort());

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
    const readings = async (svc) => {
      const t = Date.now();
      const r = await fetch(`${SITE}/api/buses?svc=${encodeURIComponent(svc)}`, { headers, signal: untilStopped() });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const { buses, available, stale } = await r.json();
      if (available === false || stale) throw new Error('the feed is down');
      const colo = r.headers.get('cf-ray')?.split('-')[1] ?? '?';
      return (buses ?? []).map((b) => ({ t, svc, colo, ...b }));
    };
    const follow = async (svc) => {
      let backoff = 0;
      while (!stopping.signal.aborted && Date.now() < end) {
        const tick = Date.now();
        let due = tick + EVERY_MS;
        try {
          rows.push(...(await readings(svc)));
          backoff = 0;
        } catch (err) {
          if (stopping.signal.aborted) return;
          failed++;
          backoff = Math.min(MAX_BACKOFF_MS, backoff ? backoff * 2 : FIRST_BACKOFF_MS);
          due = Date.now() + backoff;
          console.error(`${svc} failed (${err.message}), waiting ${backoff / 1000} s`);
        }
        await sleep(Math.max(0, Math.min(due, end) - Date.now()));
        if (due >= end) return;
      }
    };
    await Promise.all(SERVICES.map(follow));
  } catch (err) {
    if (!stopping.signal.aborted) throw err;
  } finally {
    await fetch(`${SITE}/api/me`, { method: 'DELETE', headers, signal: within() }).catch(() => {});
  }
  return { routes, rows, failed };
}

const trace = await record();
if (OUT) writeFileSync(OUT, JSON.stringify(trace));
const { table, bad } = checkMoves(trace, SERVICES);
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
