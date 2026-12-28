import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';

import { FROZEN_NOW, installGlobals, makeCtx, makeEnv, makeFetch, makeKV } from './_stubs.mjs';
import { makeD1 } from './_d1.mjs';
import worker from '../src/index.ts';

const SMOKE = fileURLToPath(new URL('../scripts/deploy/smoke.mjs', import.meta.url));
const SHELL = `self.terminusShell = {"id":"shell","hashes":[]};\nconst SHELL_FILES = ['/app/'];\nconst ZH = '/app/';\n`;
const DAY = 86_400_000;

async function smoke({ up, checkedMsAgo = 0, nowMs = FROZEN_NOW, answer }, ...flags) {
  installGlobals(makeFetch({ fail: !up }), nowMs);
  const since = nowMs - 3_600_000;
  const upstream = { up, since, checkedAt: nowMs - checkedMsAgo, reason: up ? null : 'timeout' };
  const env = { ...makeEnv(makeKV({ 'monitor:upstream': upstream })), DB: makeD1() };
  const api = async (req) => {
    if (answer) return answer;
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const headers = { ...req.headers, 'cf-connecting-ip': '10.0.0.1' };
    const body = chunks.length ? Buffer.concat(chunks) : undefined;
    const ctx = makeCtx();
    const res = await worker.fetch(new Request(`https://bus.example.test${req.url}`, { method: req.method, headers, body }), env, ctx);
    await ctx.settle();
    return res;
  };
  const server = createServer(async (req, res) => {
    if (!req.url.startsWith('/api/')) return res.setHeader('x-terminus-shell', 'shell').end(req.url === '/sw.js' ? SHELL : 'page');
    const said = await api(req);
    res.writeHead(said.status, { 'content-type': 'application/json' }).end(await said.text());
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  try {
    const child = spawn(process.execPath, [SMOKE, `http://127.0.0.1:${server.address().port}`, ...flags]);
    let said = '';
    for (const out of [child.stdout, child.stderr]) out.on('data', (text) => (said += text));
    const status = await new Promise((ok) => child.on('close', ok));
    return { status, said };
  } finally {
    server.close();
  }
}

const WARNING = /! the NUS feed is down/;

test('a deploy during a feed outage passes the smoke check with a warning, the trip checks included', async () => {
  const well = await smoke({ up: true });
  assert.equal(well.status, 0, well.said);
  assert.match(well.said, /✔ \/api\/health/);
  assert.doesNotMatch(well.said, WARNING);
  const down = await smoke({ up: false }, '--account');
  assert.equal(down.status, 0, down.said);
  assert.match(down.said, WARNING);
  assert.match(down.said, /✔ \/api\/me\/next/);
});

test('an outage does not hide a stopped cron, a calendar that has run out or a 503 from something else', async () => {
  for (const [what, world] of Object.entries({
    'the cron has stopped': { up: false, checkedMsAgo: 3_600_000 },
    'the calendar has run out': { up: false, nowMs: FROZEN_NOW + 3_000 * DAY },
    'the cron has stopped with the feed up': { up: true, checkedMsAgo: 3_600_000 },
    'no JSON': { up: false, answer: new Response('unavailable', { status: 503 }) },
  })) {
    const { status, said } = await smoke(world);
    assert.equal(status, 1, `${what}: ${said}`);
    assert.match(said, /✖ \/api\/health is 503/, what);
    assert.doesNotMatch(said, WARNING, what);
  }
});
