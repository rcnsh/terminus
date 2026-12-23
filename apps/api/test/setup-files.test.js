import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

import { API_KEY, installGlobals, makeCtx, makeEnv, makeFetch, withApiKey } from './_stubs.mjs';
import { makeD1 } from './_d1.mjs';
import worker from '../src/index.ts';
import { SETUP_DIR, setupFiles } from '../scripts/data/setup_files.mjs';

const RUN = 'run `node apps/api/scripts/data/setup_files.mjs` and commit fixtures/setup/';
const shipped = (name) => readFileSync(new URL(name, SETUP_DIR), 'utf8');

async function ask(env, path, init) {
  const ctx = makeCtx();
  const res = await worker.fetch(new Request(`https://bus.example.test${path}`, init), env, ctx);
  await ctx.settle();
  return res;
}

test('fixtures/setup/ is what the script writes from the code and data as they are now', async () => {
  const made = await setupFiles();
  assert.deepEqual(readdirSync(SETUP_DIR).sort(), Object.keys(made).sort(), RUN);
  const stale = Object.keys(made).filter((name) => shipped(name) !== made[name]);
  assert.deepEqual(stale, [], `out of date: ${RUN}`);
});

for (const [lang, header] of [
  ['en', 'en-SG'],
  ['zh', 'zh-Hans-SG'],
]) {
  test(`campus-${lang}.json is GET /api/campus byte for byte, and its ETag gets a 304`, async () => {
    installGlobals(makeFetch());
    const env = await withApiKey(makeEnv());
    const headers = { 'x-api-key': API_KEY, 'accept-language': header };
    const res = await ask(env, '/api/campus', { headers });
    assert.ok(Buffer.from(await res.arrayBuffer()).equals(readFileSync(new URL(`campus-${lang}.json`, SETUP_DIR))), RUN);
    assert.equal(res.headers.get('etag'), shipped(`campus-${lang}.etag`), RUN);
    const again = await ask(env, '/api/campus', { headers: { ...headers, 'if-none-match': shipped(`campus-${lang}.etag`) } });
    assert.equal(again.status, 304);
  });
}

test('profile.json is the profile a new account gets', async () => {
  installGlobals(makeFetch());
  const res = await ask({ ...makeEnv(), DB: makeD1() }, '/api/auth/anon', { method: 'POST' });
  assert.equal(shipped('profile.json'), JSON.stringify((await res.json()).profile), RUN);
});
