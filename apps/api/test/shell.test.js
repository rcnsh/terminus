import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import defineSite from '../cloudflare.config.ts';
import { shellHash, shellHashes, shellPaths } from '../scripts/deploy/shell.mjs';
import { signInFirst } from '../src/index.ts';
import { SHELL_HEADER, markShell, serviceWorker, shellId } from '../src/site/shell.ts';

const PUBLIC = new URL('../../web/public/', import.meta.url);
const SW = readFileSync(new URL('sw.js', PUBLIC), 'utf8');
const HASHES = shellHashes(PUBLIC);
const env = { SHELL_HASHES: HASHES };
const assets = (etag = '"abc"') => ({
  fetch: async () => new Response(SW, { headers: { 'content-type': 'text/javascript', ...(etag ? { etag } : {}) } }),
});
const ask = (headers = {}, e = env, a = assets()) => serviceWorker(new Request('https://x.test/sw.js', { headers }), a, e);

test('each site is deployed with a hash for every file of the shell', () => {
  for (const mode of [undefined, 'beta']) assert.equal(defineSite({ mode }).worker.env.SHELL_HASHES.value, HASHES);
  assert.equal(HASHES.split(' ').length, shellPaths(SW).length);
  assert.ok(HASHES.length < 5_000, 'Cloudflare allows a variable 5 kB');
  assert.equal(HASHES.split(' ')[1], shellHash(readFileSync(new URL('app/app.js', PUBLIC))));
});

test('a change to any file of the shell gives another shell, so browsers fetch it', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'shell-'));
  try {
    cpSync(PUBLIC, folder, { recursive: true });
    const at = pathToFileURL(`${folder}/`);
    const before = await shellId({ SHELL_HASHES: shellHashes(at) });
    assert.equal(before, await shellId(env));
    for (const file of ['app/index.html', 'app/map.js', 'assets/zh.js']) {
      const was = readFileSync(join(folder, file));
      writeFileSync(join(folder, file), `${was}\n`);
      assert.notEqual(await shellId({ SHELL_HASHES: shellHashes(at) }), before, file);
      writeFileSync(join(folder, file), was);
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test('/sw.js names the shell it installs, and is asked about again on every launch', async () => {
  const res = await ask();
  const body = await res.text();
  const box = {};
  new Function('self', body.split('\n')[0])(box);
  assert.deepEqual(box.terminusShell, { id: await shellId(env), hashes: HASHES.split(' ') });
  assert.ok(body.endsWith(SW));
  assert.equal(res.headers.get('cache-control'), 'public, max-age=0, must-revalidate');
  const etag = res.headers.get('etag');
  assert.equal((await ask({ 'if-none-match': `W/${etag}` })).status, 304);
  const other = { SHELL_HASHES: HASHES.replace(/^./, (c) => (c === '0' ? '1' : '0')) };
  assert.equal((await ask({ 'if-none-match': etag }, other)).status, 200, 'the same sw.js with other files is another worker');
  assert.equal((await ask({}, env, assets(null))).headers.get('etag'), null);
});

test('only /app/ itself says which shell it is of', async () => {
  const page = () => new Response('<p>', { headers: { 'content-type': 'text/html' } });
  assert.equal((await markShell(page(), '/app/', env)).headers.get(SHELL_HEADER), await shellId(env));
  assert.equal((await markShell(page(), '/account/', env)).headers.get(SHELL_HEADER), null);
  assert.equal((await markShell(new Response('no', { status: 404 }), '/app/', env)).headers.get(SHELL_HEADER), null);
});

test('/app/ with no session goes to sign-in when opened, through a service worker or not, and never when only fetched', () => {
  const asked = (h) => signInFirst({ headers: new Headers(h) }, new URL('https://x.test/app/'));
  assert.equal(asked({ 'sec-fetch-dest': 'document', 'sec-fetch-mode': 'navigate' }), true);
  assert.equal(asked({ 'sec-fetch-dest': 'empty', 'sec-fetch-mode': 'navigate' }), true);
  assert.equal(asked({ 'sec-fetch-dest': 'empty', 'sec-fetch-mode': 'cors' }), false);
  assert.equal(asked({}), false);
});
