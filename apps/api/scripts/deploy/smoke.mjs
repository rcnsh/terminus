#!/usr/bin/env node

import { shellHash, shellPaths } from './shell.mjs';

const [base, ...flags] = process.argv.slice(2);
if (!base || !/^https?:\/\//.test(base)) {
  console.error('usage: smoke.mjs <base-url> [--account]');
  process.exit(2);
}
const account = flags.includes('--account');
const AT_PGP = { lat: 1.2915, lon: 103.7805 };
const ASK = `lat=${AT_PGP.lat}&lon=${AT_PGP.lon}&to=UTOWN`;

const failures = [];
const fail = (what) => {
  failures.push(what);
  console.log(`✖ ${what}`);
};
const ok = (what) => console.log(`✔ ${what}`);

async function call(path, { method = 'GET', token, body } = {}) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(base + path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: res.status, json };
}

const health = await call('/api/health');
const { upstream, calendar } = health.json ?? {};
const onlyTheFeedIsDown = health.status === 503 && upstream?.up === false && upstream.cronStale !== true && calendar?.daysLeft > 0;
if (health.status === 200 && health.json?.ok) ok('/api/health');
else if (onlyTheFeedIsDown) console.log('! the NUS feed is down: answers will be guesses');
else fail(`/api/health is ${health.status}`);
for (const page of ['/', '/app/', '/docs']) {
  const { status } = await call(page);
  if (status === 200) ok(page);
  else fail(`${page} is ${status}`);
}

async function shellAsDeployed() {
  const worker = await (await fetch(`${base}/sw.js`)).text();
  const shell = JSON.parse(/^self\.terminusShell = (\{.*\});\n/.exec(worker)?.[1] ?? 'null');
  if (!shell) return { wrong: '/sw.js does not name its shell, so no browser installs it' };
  const sent = async (path) => {
    const res = await fetch(base + path);
    return path === '/app/' ? res.headers.get('x-terminus-shell') === shell.id : shellHash(Buffer.from(await res.arrayBuffer()));
  };
  const paths = shellPaths(worker);
  const got = await Promise.all(paths.map(sent));
  const wrong = paths.filter((path, i) => got[i] !== (path === '/app/' || shell.hashes[i]));
  return wrong.length ? { wrong: `the shell can't be installed: ${wrong.join(', ')} not as deployed` } : { files: paths.length };
}

const SPREADING = { tries: 12, everyMs: 5_000 };
let shell = await shellAsDeployed();
for (let tries = 1; shell.wrong && tries < SPREADING.tries; tries++) {
  await new Promise((done) => setTimeout(done, SPREADING.everyMs));
  shell = await shellAsDeployed();
}
if (shell.wrong) fail(shell.wrong);
else ok(`/sw.js: all ${shell.files} files of its shell are as deployed`);

if (account) {
  const anon = await call('/api/auth/anon', { method: 'POST', body: { name: 'deploy smoke', platform: 'ios' } });
  const token = anon.json?.token;
  if (!token) fail(`/api/auth/anon is ${anon.status}`);
  else {
    const first = await call(`/api/me/next?${ASK}`, { token });
    const later = first.json?.card?.step?.later;
    if (first.status !== 200 || !first.json?.label) fail(`/api/me/next is ${first.status}`);
    else if (!later) ok(`/api/me/next: "${first.json.label}" (no later bus to step to)`);
    else {
      ok(`/api/me/next: "${first.json.label}"`);
      const stepped = await call(`/api/me/step?${ASK}`, {
        method: 'POST',
        token,
        body: { trip: first.json.card.step.trip, to: later, dir: 'later', ...AT_PGP },
      });
      if (stepped.status !== 200) fail(`/api/me/step is ${stepped.status}`);
      else
        for (const n of [1, 2]) {
          const again = await call(`/api/me/next?${ASK}`, { token });
          const kept = again.json?.card?.step?.moved === true && again.json?.leave?.board === later.board;
          if (kept) ok(`answer ${n} after "Later bus" keeps the bus chosen`);
          else fail(`answer ${n} after "Later bus" is back on ${again.json?.leave?.board ?? 'nothing'}, not ${later.board}`);
        }
    }
  }
}

if (failures.length) {
  console.error(`\n${base}: ${failures.length} check(s) failed`);
  process.exit(1);
}
console.log(`\n${base}: all checks passed`);
