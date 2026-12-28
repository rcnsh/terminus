import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkMoves } from '../scripts/probes/bus_moves.mjs';

const PROBES = fileURLToPath(new URL('../scripts/probes/', import.meta.url));
const run = (script, ...args) => spawnSync(process.execPath, [`${PROBES}${script}.mjs`, ...args], { encoding: 'utf8', timeout: 60_000 });
const usageOf = (script) => run(script, '--help').stdout;
const NOWHERE = ['--site', 'http://127.0.0.1:9'];

test('record_buses --help prints how to run it and stops there', () => {
  const res = run('record_buses', '--help', '--site');
  assert.equal(res.status, 0);
  assert.equal(res.stderr, '');
  assert.ok(res.stdout.startsWith('usage: node scripts/probes/record_buses.mjs '), res.stdout);
  assert.ok(res.stdout.endsWith('.\n'), res.stdout);
});

test("record_buses: a flag with no value, or with another flag for one, is refused under the script's name before any request", () => {
  const usage = usageOf('record_buses');
  for (const args of [
    ['A1', '--site'],
    ['--site', '--out', 'x.json'],
  ]) {
    const res = run('record_buses', ...args);
    assert.equal(res.status, 2);
    assert.equal(res.stdout, '');
    assert.equal(res.stderr, `record_buses: --site needs a value\n\n${usage}`);
  }
});

test('record_buses refuses a mistyped flag, and one given twice, before any request', () => {
  const usage = usageOf('record_buses');
  for (const [args, stray] of [
    [['--mintues', '30', 'A1'], '--mintues'],
    [['--minutes', '20', '--minutes', '30'], '--minutes'],
  ]) {
    const res = run('record_buses', ...args, ...NOWHERE);
    assert.equal(res.status, 2);
    assert.equal(res.stdout, '');
    assert.equal(res.stderr, `record_buses: unknown or repeated: ${stray}\n\n${usage}`);
  }
});

async function onSite(t, script, args, buses, onOutput = () => {}, hangs = null) {
  const asked = [];
  let child = null;
  const server = createServer((req, res) => {
    asked.push(`${req.method} ${req.url}`);
    if (hangs && req.url.startsWith(hangs)) return void child.kill('SIGINT');
    const [status, body] = req.url.startsWith('/api/buses')
      ? typeof buses === 'function'
        ? buses(req.url, child)
        : buses
      : [200, req.url === '/api/auth/anon' ? { token: 'k' } : { routes: {} }];
    res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  t.after(() => (server.closeAllConnections(), server.close()));
  child = spawn(process.execPath, [`${PROBES}${script}.mjs`, '--site', `http://127.0.0.1:${server.address().port}`, ...args], {
    timeout: 20_000,
    killSignal: 'SIGKILL',
  });
  let stdout = '';
  child.stdout.setEncoding('utf8').on('data', (text) => onOutput((stdout += text), child));
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (text) => onOutput((stderr += text), child));
  const [code, signal] = await new Promise((ok) => child.on('close', (...how) => ok(how)));
  return { code, signal, stdout, stderr, asked };
}

const interruptOn = (text) => {
  let sent = false;
  return (said, child) => {
    if (!sent && said.includes(text)) sent = child.kill('SIGINT');
  };
};

test('record_buses stops at once on Ctrl-C between readings, and deletes its account', async (t) => {
  let pressed = 0;
  const res = await onSite(t, 'record_buses', ['A1'], (_url, child) => {
    setTimeout(() => (pressed = (child.kill('SIGINT'), Date.now())), 200);
    return [200, { buses: [{ id: 'a', along: 1 }] }];
  });
  assert.ok(Date.now() - pressed < 4_000);
  assert.deepEqual([res.code, res.signal], [0, null], res.stderr);
  assert.equal(res.asked.filter((r) => r.startsWith('GET /api/buses')).length, 1);
  assert.equal(res.asked.at(-1), 'DELETE /api/me');
});

for (const path of ['/api/campus', '/api/buses'])
  test(`record_buses stops at once on Ctrl-C with a request to ${path} unanswered, and deletes its account`, async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'record-'));
    t.after(() => rmSync(dir, { recursive: true }));
    const began = Date.now();
    const res = await onSite(t, 'record_buses', ['--out', join(dir, 'x'), 'A1'], [200, { buses: [] }], undefined, path);
    assert.ok(Date.now() - began < 10_000);
    assert.equal(res.signal, null);
    assert.equal(res.stderr, '');
    assert.equal(res.asked.at(-1), 'DELETE /api/me');
    assert.match(res.stdout, /every 5 s, stopped early\n[^]*0 requests failed/);
  });

test('record_buses backs off after an error, and Ctrl-C ends the wait with its report', async (t) => {
  let pressed = 0;
  const res = await onSite(t, 'record_buses', ['A1', 'D1'], [500, {}], (said, child) => {
    if (!pressed && said.includes('A1 failed (HTTP 500), waiting 20 s') && said.includes('D1 failed (HTTP 500), waiting 20 s'))
      pressed = (child.kill('SIGTERM'), Date.now());
  });
  assert.ok(pressed, res.stderr);
  assert.ok(Date.now() - pressed < 10_000);
  assert.match(res.stdout, /stopped early\n[^]*2 requests failed/);
  assert.equal(res.asked.filter((r) => r.startsWith('GET /api/buses')).length, 2);
  assert.equal(res.asked.at(-1), 'DELETE /api/me');
});

for (const [state, down] of [
  ['no positions', { available: false, stale: false, buses: [] }],
  ['old positions', { available: true, stale: true, asOf: '2026-08-27T01:00:00Z', buses: [{ id: 'a', plate: 'PA1', along: 1 }] }],
]) {
  test(`record_buses backs off when the site answers with ${state} because the feed is down`, async (t) => {
    const res = await onSite(t, 'record_buses', ['A1'], [200, down], interruptOn('A1 failed (the feed is down), waiting 20 s'));
    assert.equal(res.asked.filter((r) => r.startsWith('GET /api/buses')).length, 1);
    assert.match(res.stdout, /\n0 readings, 0 of a moving bus; 1 requests failed\./);
  });
}

test('record_buses keeps reading the services that answer while another backs off', async (t) => {
  let answered = 0;
  const res = await onSite(t, 'record_buses', ['A1', 'D1'], (url, child) => {
    if (url.endsWith('=A1')) return [500, {}];
    if (++answered === 2) setTimeout(() => child.kill('SIGINT'), 200);
    return [200, { buses: [{ id: 'a', along: 1, at: Date.now() }] }];
  });
  assert.deepEqual(res.asked.filter((r) => r.startsWith('GET /api/buses')).sort(), [
    'GET /api/buses?svc=A1',
    'GET /api/buses?svc=D1',
    'GET /api/buses?svc=D1',
  ]);
  assert.match(res.stdout, /\n2 readings, 0 of a moving bus; 1 requests failed\./);
});

test('a bus unseen for too long to tell which way it went starts afresh, and a jump between close readings is still flagged', () => {
  const line = [
    [103.77, 1.29],
    [103.77, 1.308],
  ];
  const flagged = (loop, ...readings) => {
    const rows = readings.map(([s, along]) => ({ t: s * 1000, svc: 'A1', id: 'a', colo: 'SIN', along }));
    return checkMoves({ routes: { A1: { line, loop } }, rows }, ['A1']).bad.map((b) => b.gone);
  };
  assert.deepEqual(flagged(true, [0, 100], [120, 1_300]), []);
  assert.deepEqual(flagged(false, [0, 1_500], [120, 100]), []);
  assert.deepEqual(flagged(true, [0, 100], [5, 900]), [800]);
  assert.deepEqual(flagged(true, [0, 500], [5, 300]), [-200]);
  assert.deepEqual(flagged(true, ...Array.from({ length: 25 }, (_, i) => [i * 5, 500]), [125, 300]), [-200], 'parked, but seen');
});

test('record_buses counts the readings of a moving bus', async (t) => {
  const buses = [
    { id: 'a', along: 1, moving: true },
    { id: 'b', along: 2, moving: false },
  ];
  const { stdout } = await onSite(t, 'record_buses', ['--minutes', '0.0001', 'A1'], [200, { buses }]);
  assert.match(stdout, /\n2 readings, 1 of a moving bus; 0 requests failed\./);
});

test('record_buses reads the value after its flag, and refuses one out of range', () => {
  for (const minutes of ['61', '0', 'K']) {
    const res = run('record_buses', 'A1', '--minutes', minutes, 'K', ...NOWHERE);
    assert.equal(res.status, 2);
    assert.equal(res.stderr, `record_buses: --minutes is a number of minutes, more than 0 and at most 60\n\n${usageOf('record_buses')}`);
  }
});
