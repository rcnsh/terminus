#!/usr/bin/env node
import http from 'node:http';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { startCanary } from './canary.mjs';
import { PROFILES } from './profiles.mjs';
import { SteadySpeed, TEMPS, makeResult, writeResults } from './results.mjs';
import { takeRuns, wholePaths } from './runs.mjs';
import { OUT, PORTS, WEDNESDAY_10AM_IN_TERM, ask, askJson, commitNow, inTurns, startLink } from './stack.mjs';

const { values: o } = parseArgs({
  options: {
    out: { type: 'string', default: OUT },
    runs: { type: 'string', default: '10' },
    only: { type: 'string' },
    profile: { type: 'string', multiple: true, default: ['none', ...Object.keys(PROFILES)] },
    port: { type: 'string', default: String(PORTS.stub) },
  },
});
const RUNS = Number(o.runs);
const STUB_PORT = Number(o.port);
const LINK_PORTS = PORTS.links.map((port) => port - PORTS.stub + STUB_PORT);
const WORKER_ROUNDS = Math.max(RUNS, 60);
const TRIES_A_ROUND = 10;
const WORKER_WARM_UPS = 30;
const WORKER_NOTE =
  'Worker time under Node with an in-memory D1 and a fake feed that answers at once: compare it only with itself, never with production.';
const LINK_NOTE = 'New connection for each run when cold, one kept connection when warm. Accept-Encoding: gzip, as the apps send.';
const AT_PGP = 'lat=1.2915&lon=103.7828&acc=10';
const SHARE = 'https://nusmods.com/timetable/sem-1/share?CS1010=LAB:1';

process.env.PORT = String(STUB_PORT);
process.env.STUB_NOW = WEDNESDAY_10AM_IN_TERM;
const { default: worker } = await import('../../apps/api/src/index.ts');
const { openApiSpec } = await import('../../apps/api/src/openapi.ts');
const workerFetch = worker.fetch;
let workerMs = null;
worker.fetch = async (...args) => {
  const startedAt = performance.now();
  try {
    return await workerFetch.apply(worker, args);
  } finally {
    workerMs = performance.now() - startedAt;
  }
};
await import('../../apps/api/scripts/dev/dev-stub.mjs');

const direct = (method, path, { token, body } = {}) =>
  askJson({ port: STUB_PORT, method, path, body, headers: token ? { authorization: `Bearer ${token}` } : {} });

for (let up = false; !up;)
  up = await direct('GET', '/api/status.json').then(
    () => true,
    () => false,
  );

const newAccount = async () => (await direct('POST', '/api/auth/anon', { body: {} })).token;
const { token: STUDENT } = await direct('POST', '/__stub/session');
const DEVICE = await newAccount();
const profile = await direct('GET', '/api/me/profile', { token: STUDENT });
const newStudent = async () => {
  const token = await newAccount();
  await direct('PUT', '/api/me/profile', { token, body: profile });
  return token;
};
const { card } = await direct('GET', '/api/me/next', { token: STUDENT });
const TRIP = card.actions.find((action) => action.id === 'skipped').trip;

const WATCH = { 'x-terminus-client': 'ios-watch/3.12.2' };
const as = (token) => ({ token });
const newPhone = async () => (await direct('POST', '/api/auth/anon', { body: { platform: 'ios' } })).token;
const pairCode = async () => ({ body: { code: (await direct('POST', '/api/me/pair-code', as(await newPhone()))).code, name: 'Perf' } });
const restoreTicket = async () => ({
  body: { ticket: (await direct('POST', '/api/me/restore-ticket', as(await newPhone()))).ticket, platform: 'ios' },
});

const get = (path, token = STUDENT) => ({ key: `GET ${path}`, method: 'GET', path, token });
const send = (method, path, more = {}) => ({ key: `${method} ${path}`, method, path, token: STUDENT, ...more });

const CASES = [
  send('POST', '/api/auth/anon', { token: null, body: {} }),
  send('POST', '/api/auth/anon/web', { token: null, body: {} }),
  get('/api/me'),
  send('DELETE', '/api/me', { before: async () => as(await newAccount()) }),
  get('/api/me/profile'),
  send('PUT', '/api/me/profile', { token: DEVICE, body: profile }),
  get('/api/me/next'),
  get(`/api/me/next?${AT_PGP}`),
  get('/api/me/next?place=mrt'),
  get('/api/me/day'),
  get(`/api/me/nearby?${AT_PGP}`),
  get('/api/me/stops?codes=PGP,UTOWN'),
  send('POST', '/api/me/signal', { body: { kind: 'skipped', trip: TRIP }, before: async () => as(await newStudent()) }),
  send('POST', '/api/me/step', { body: { trip: TRIP, to: null }, before: async () => as(await newStudent()) }),
  send('POST', '/api/me/import', { token: DEVICE, body: { share: SHARE } }),
  send('POST', '/api/me/push', { token: DEVICE, body: { token: 'perf-registration-token' } }),
  send('DELETE', '/api/me/push', { token: DEVICE }),
  get('/api/me/push/key'),
  get('/api/me/devices', DEVICE),
  get('/api/me/notice'),
  get('/api/me/export', DEVICE),
  send('POST', '/api/me/pair-code', { token: DEVICE }),
  send('POST', '/api/pair/check', { token: null, headers: WATCH, body: { code: 'TEST67' } }),
  send('POST', '/api/pair', { token: null, headers: WATCH, before: pairCode }),
  send('POST', '/api/pair/web', { token: null, before: pairCode }),
  send('POST', '/api/me/restore-ticket', { before: async () => as(await newPhone()) }),
  send('POST', '/api/restore', { token: null, before: restoreTicket }),
  get('/api/campus'),
  get('/api/arrivals?stop=PGP'),
  get('/api/buses?svc=D2'),
  get('/api/line?svc=D2&stop=PGP'),
  get('/api/lines'),
  get('/api/status.json', null),
  get('/api/health', null),
  get('/map/style.json', null),
].filter((c) => !o.only || c.key.includes(o.only));

const covered = new Set(CASES.map((c) => `${c.method} ${c.path.split('?')[0]}`));
const unmeasured = Object.entries(openApiSpec('http://localhost').paths).flatMap(([path, item]) =>
  Object.keys(item)
    .map((method) => `${method.toUpperCase()} ${path}`)
    .filter((key) => !covered.has(key)),
);

const commit = commitNow();
const decoded = (res) => ({ gzip: gunzipSync, br: brotliDecompressSync })[res.headers['content-encoding']]?.(res.body) ?? res.body;

async function once(c, port, agent) {
  const more = (await c.before?.()) ?? {};
  const { token = null, body } = { ...c, ...more };
  const headers = { 'accept-encoding': 'gzip', ...c.headers, ...(token ? { authorization: `Bearer ${token}` } : {}) };
  workerMs = null;
  const from = Date.now();
  const startedAt = performance.now();
  const res = await ask({ port, method: c.method, path: c.path, headers, body, agent });
  const ms = performance.now() - startedAt;
  if (res.status >= 300) throw new Error(`${c.key}: ${res.status} ${decoded(res)}`);
  return { from, to: from + ms, ms, workerMs, bodyBytes: decoded(res).length, sentBytes: res.body.length };
}

const pathOf = (c) => ({ id: c.key, name: c.key.split(' ')[1].split('?')[0] });

const YARDSTICK = Array.from({ length: 300 }, (_, id) => ({ id, name: `stop ${id}`, at: [1.29 + id / 10_000, 103.7 + id / 10_000] }));
function yardstick() {
  let quickest = Infinity;
  for (let i = 0; i < 5; i++) {
    const startedAt = performance.now();
    JSON.parse(JSON.stringify(YARDSTICK));
    quickest = Math.min(quickest, performance.now() - startedAt);
  }
  return quickest;
}

async function workerRun(c, temp) {
  if (temp === 'cold') await ask({ port: STUB_PORT, method: 'POST', path: '/__stub/reset' });
  return once(c, STUB_PORT);
}

async function workerTimes(temp, speed) {
  const taken = new Map(CASES.map((c) => [c, []]));
  for (const c of CASES) for (let i = 0; i < WORKER_WARM_UPS; i++) await workerRun(c, temp);
  for (let round = 0; round < WORKER_ROUNDS; round++) {
    for (const [c, runs] of taken) {
      await once(c, STUB_PORT);
      const tries = await speed.take(async () => {
        const batch = [];
        for (let i = 0; i < TRIES_A_ROUND; i++) batch.push(await workerRun(c, temp));
        return batch;
      });
      runs.push(tries.reduce((a, b) => (b.workerMs < a.workerMs ? b : a)));
    }
  }
  const notes = `${WORKER_NOTE} ${temp === 'cold' ? 'Edge cache and feed gates emptied before each run.' : 'Edge cache as the run before left it.'} Each run is the quickest of ${TRIES_A_ROUND} in a row.`;
  return [...taken].map(([c, runs]) =>
    makeResult({
      client: 'api',
      path: pathOf(c),
      profile: 'none',
      temp,
      runs: runs.map((t) => t.workerMs),
      requests: 1,
      bytes: runs[0].bodyBytes,
      yardstickMs: speed.yardstickMs,
      commit,
      where: 'stub, in process',
      notes,
    }),
  );
}

const lost = [];

async function linkTimes({ profileName, temp, cases, shard, canary }, listen) {
  const link = await startLink({
    profile: profileName,
    listen,
    stub: STUB_PORT,
    log: join(o.out, 'logs', `api-${profileName}-${temp}-${shard}.jsonl`),
  });
  const agent = new http.Agent({ keepAlive: temp === 'warm', maxSockets: 1 });
  const results = [];
  for (const c of cases) {
    const visit = async (missing) => {
      const taken = [];
      if (temp === 'warm') await ask({ port: link.port, path: '/api/status.json', agent });
      for (let i = 0; i < missing; i++) {
        await link.mark(c.key);
        const run = await once(c, link.port, agent);
        const { requests, connections, upBytes, downBytes } = await link.counts();
        if (requests !== 1 || connections !== (temp === 'cold' ? 1 : 0))
          throw new Error(`${requests} requests on ${connections} new connections`);
        taken.push({ ...run, id: c.key, profile: profileName, temp, linkBytes: upBytes + downBytes });
      }
      return taken;
    };
    const { parts, why } = await takeRuns({
      runs: RUNS,
      visit,
      canary,
      say: (text) => console.log(`${c.key} ${profileName} ${temp}, ${text}`),
    });
    const { whole, lost: short } = wholePaths(parts, RUNS);
    lost.push(...short, ...(why ? [`${c.key} ${profileName} ${temp}: ${why}`] : []));
    for (const { taken, retaken, retried } of whole)
      results.push(
        makeResult({
          client: 'api',
          path: pathOf(c),
          profile: profileName,
          temp,
          runs: taken.map((t) => t.ms),
          requests: 1,
          bytes: Math.round(taken.reduce((sum, t) => sum + t.linkBytes, 0) / RUNS),
          bodyBytes: taken[0].bodyBytes,
          compressedBodyBytes: taken[0].sentBytes,
          retaken,
          retried,
          commit,
          where: 'stub+link',
          notes: LINK_NOTE,
        }),
      );
  }
  agent.destroy();
  link.stop();
  return results;
}

async function save(name, take) {
  const began = performance.now();
  const results = await take();
  console.log(`${name}: ${Math.round((performance.now() - began) / 1_000)} s`);
  console.log(writeResults(o.out, `api-${name}`, results));
}
if (o.profile.includes('none')) {
  const speed = new SteadySpeed({ yardstick });
  for (const temp of TEMPS) await save(`worker-${temp}`, () => workerTimes(temp, speed));
  console.log(`Yardstick: ${speed.yardstickMs} ms`);
}
const SHARDS = { wifi: { cold: 2, warm: 2 }, slow4g: { cold: 5, warm: 3 } };
const linkProfiles = o.profile.filter((name) => name !== 'none');
const canary = linkProfiles.length ? await startCanary() : null;
for (const profileName of linkProfiles) {
  const jobs = TEMPS.flatMap((temp) => {
    const count = SHARDS[profileName][temp];
    return Array.from({ length: count }, (_, shard) => ({
      profileName,
      temp,
      shard,
      canary,
      cases: CASES.filter((_c, i) => i % count === shard),
    }));
  });
  await save(profileName, () => inTurns(jobs, LINK_PORTS.slice(0, profileName === 'wifi' ? 2 : jobs.length), linkTimes));
}
canary?.stop();
for (const path of lost) console.log(`NOT MEASURED ${path}`);
console.log(`Routes in the spec with no case here: ${unmeasured.join(', ')}`);
process.exit(lost.length ? 1 : 0);
