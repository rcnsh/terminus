import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = fileURLToPath(new URL('../..', import.meta.url));
export const OUT = join(ROOT, 'build/perf');
const FIRST_PORT = Number(process.env.PERF_PORT ?? 8801);
const LINKS = 8;
export const PORTS = { stub: FIRST_PORT, links: Array.from({ length: LINKS }, (_, i) => FIRST_PORT + 1 + i) };
export const WEDNESDAY_10AM_IN_TERM = '2026-10-07T02:00:00Z';
const SOCKETS = mkdtempSync(join(tmpdir(), 'perf-'));

const children = new Set();
const stopAll = () => {
  for (const child of children) child.kill();
  rmSync(SOCKETS, { recursive: true, force: true });
};
process.on('exit', stopAll);
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(1));

function start(args, env, isReady) {
  const child = spawn(process.execPath, args, { cwd: ROOT, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'inherit'] });
  children.add(child);
  const gone = new Promise((left) => child.once('exit', left));
  return new Promise((done, fail) => {
    child.on('exit', (code) => {
      children.delete(child);
      fail(new Error(`${args[0]} stopped (${code})`));
    });
    let said = '';
    child.stdout.on('data', (chunk) => {
      if (said === null) return;
      said += chunk;
      const line = said.split('\n').slice(0, -1).find(isReady);
      if (!line) return;
      said = null;
      done({
        line,
        stop() {
          child.kill();
          return gone;
        },
      });
    });
  });
}

export const startStub = (port = PORTS.stub, env = {}) =>
  start(['apps/api/scripts/dev/dev-stub.mjs'], { ...env, PORT: String(port) }, (line) => line.startsWith('dev API'));

export function ask({ port, socketPath, method = 'GET', path, headers = {}, body, agent }) {
  const payload = body === undefined ? null : JSON.stringify(body);
  return new Promise((done, fail) => {
    const sent =
      payload === null ? headers : { ...headers, 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) };
    const req = http.request(
      { ...(socketPath ? { socketPath } : { host: '127.0.0.1', port }), method, path, headers: sent, agent },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => done({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
        res.on('error', fail);
      },
    );
    req.on('error', fail);
    req.end(payload ?? undefined);
  });
}

export async function askJson(request) {
  const res = await ask(request);
  if (res.status >= 400) throw new Error(`${request.method ?? 'GET'} ${request.path}: ${res.status} ${res.body}`);
  return JSON.parse(res.body.toString() || '{}');
}

export const pause = (ms) => new Promise((done) => setTimeout(done, ms));

const QUIET_MS = 300;
const QUIET_WITHIN_MS = 60_000;

export async function startLink({ profile, tls = false, realDates = false, workerClockMs = 0, listen, stub = PORTS.stub, log }) {
  const control = join(SOCKETS, `${listen}.sock`);
  rmSync(control, { force: true });
  const args = ['scripts/perf/link.mjs', '--profile', profile, '--listen', listen, '--control', control, '--target', `127.0.0.1:${stub}`];
  const { line, stop } = await start(
    [
      ...args,
      '--log',
      resolve(log),
      ...(tls ? ['--tls'] : []),
      ...(realDates ? ['--real-dates'] : []),
      `--worker-clock=${Math.round(workerClockMs)}`,
    ].map(String),
    {},
    (l) => l.startsWith('{'),
  );
  const tell = (method, path) => askJson({ socketPath: control, method, path });
  const counts = () => tell('GET', '/counts');
  return {
    ...JSON.parse(line),
    port: listen,
    stop,
    counts,
    mark: (run) => tell('POST', `/mark?run=${encodeURIComponent(run)}`),
    drop: () => tell('POST', '/drop'),
    async quiet() {
      const until = performance.now() + QUIET_WITHIN_MS;
      let last = await counts();
      let since = performance.now();
      while (performance.now() - since < QUIET_MS) {
        if (performance.now() > until) throw new Error('the link never went quiet');
        await pause(50);
        const now = await counts();
        if (now.open || now.requests !== last.requests || now.downBytes !== last.downBytes) since = performance.now();
        last = now;
      }
    },
  };
}

const git = (...args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 28 }).trim();

export function treeNow() {
  const commit = commitNow();
  if (!commit.endsWith('+edits')) return commit;
  const edits = createHash('sha256').update(git('diff', '--binary', 'HEAD'));
  for (const file of git('ls-files', '--others', '--exclude-standard').split('\n').filter(Boolean))
    edits.update(file).update(readFileSync(join(ROOT, file)));
  return `${commit}.${edits.digest('hex').slice(0, 8)}`;
}

export function commitNow() {
  return git('rev-parse', '--short=8', 'HEAD') + (git('status', '--porcelain') ? '+edits' : '');
}

export async function inTurns(jobs, slots, run) {
  const waiting = [...jobs];
  const results = [];
  await Promise.all(
    slots.map(async (slot) => {
      while (waiting.length) results.push(...(await run(waiting.shift(), slot)));
    }),
  );
  return results;
}
