#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { createServer, request } from 'node:http';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { BenchApp, bundleBench, remove, signIn, watchMarks, wipe } from './mac-app.mjs';
import { OUT, PORTS, WEDNESDAY_10AM_IN_TERM, ask, askJson, pause, startStub } from './stack.mjs';

const SETTLED_MS = 12_000;
const WALK_MS = 300_000;
const CASES = {
  'relaunch, a fix now': { place: 'fix', stays: SETTLED_MS },
  'relaunch, one 5 min old and 200 m away': { place: 'old', stays: SETTLED_MS },
  'relaunch, one 90 s old and 200 m away': { place: 'moved', stays: SETTLED_MS },
  'relaunch, none for 2.5 s': { place: 'late', stays: SETTLED_MS },
  'relaunch, none until a poll': { place: 'found', stays: 45_000 },
  'relaunch, none': { place: 'nofix', stays: SETTLED_MS },
  'Nearby, none': { place: 'nofix', stays: SETTLED_MS, tab: 'tab nearby' },
  'five minutes of walking': { place: 'walk', stays: WALK_MS },
};

const PLANNED = { next: '/api/me/next', day: '/api/me/day' };

const relay = (from, to) =>
  new Promise((ready) => {
    const seen = [];
    const server = createServer((req, res) => {
      const url = new URL(req.url, 'http://localhost');
      seen.push({ path: url.pathname, lat: url.searchParams.get('lat') ?? 'none' });
      const on = request({ host: 'localhost', port: to, method: req.method, path: req.url, headers: req.headers }, (answer) => {
        res.writeHead(answer.statusCode, answer.headers);
        answer.pipe(res);
      });
      on.on('error', () => res.destroy());
      req.pipe(on);
    });
    server.listen(from, 'localhost', () => ready({ server, seen }));
  });

const total = (calls) => Object.values(calls).reduce((sum, n) => sum + n, 0);

const { values: o } = parseArgs({
  options: {
    bin: { type: 'string' },
    port: { type: 'string', default: String(PORTS.stub) },
    out: { type: 'string', default: OUT },
    case: { type: 'string', multiple: true, default: Object.keys(CASES) },
  },
});
if (!o.bin) throw new Error('usage: mac-feeds.mjs --bin <folder of a bench build> [--port <first of two a case>] [--case <name>]');

const awake = spawn('caffeinate', ['-dim', '-w', String(process.pid)], { stdio: 'ignore' });
const marks = await watchMarks();

async function count(name, port) {
  const { place, stays, tab } = CASES[name];
  const stub = await startStub(port, { STUB_NOW: WEDNESDAY_10AM_IN_TERM });
  const { server, seen } = await relay(port + 1, port);
  const base = `http://localhost:${port + 1}`;
  const bench = await bundleBench({ bin: resolve(o.bin), dir: join(o.out, 'mac'), name: String(port), base });
  try {
    wipe(bench);
    const { token } = await askJson({ port, method: 'POST', path: '/__stub/session' });
    await ask({ port, method: 'POST', path: '/__stub/class?in=50' });
    signIn(bench, token);
    const before = await askJson({ port, path: '/__stub/feeds' });
    const app = new BenchApp(bench, marks, { place, say: ['popover'] });
    await app.mark('launch_first_frame');
    if (tab) app.say(tab);
    await pause(stays);
    const after = await askJson({ port, path: '/__stub/feeds' });
    await app.quit();
    const sent = (path) =>
      seen
        .filter((r) => r.path === path)
        .map((r) => r.lat)
        .join(' ');
    const made = (kind) => total(after[kind]) - total(before[kind]);
    return {
      name,
      ...(stays < WALK_MS
        ? Object.fromEntries(Object.entries(PLANNED).map(([key, path]) => [key, sent(path)]))
        : Object.fromEntries(Object.entries(PLANNED).map(([key, path]) => [key, seen.filter((r) => r.path === path).length]))),
      arrivals: made('arrivals'),
      lta: made('lta'),
      buses: made('buses'),
      stops: Object.keys(after.arrivals).sort().join(' '),
    };
  } finally {
    remove(bench);
    server.close();
    stub.stop();
  }
}

try {
  console.table(await Promise.all(o.case.map((name, i) => count(name, Number(o.port) + 2 * i))));
} finally {
  marks.stop();
  awake.kill();
}
process.exit(0);
