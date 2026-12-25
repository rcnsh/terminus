import test from 'node:test';
import assert from 'node:assert/strict';

import { API_KEY, installGlobals, makeBucket, makeCtx, makeEnv, makeFetch, withApiKey } from './_stubs.mjs';
import worker from '../src/index.ts';

const PAGE = '<!doctype html><title>t</title>';
const ASSETS = {
  async fetch(req) {
    const headers = { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=0, must-revalidate', etag: '"page"' };
    return req.headers.get('if-none-match')?.includes('"page"')
      ? new Response(null, { status: 304, headers })
      : new Response(PAGE, { headers });
  },
};

async function world() {
  installGlobals(makeFetch());
  let latest = { version: '3.12.2' };
  const env = await withApiKey({
    ...makeEnv(),
    ASSETS,
    FILES: makeBucket(async (key) => (key === 'latest.json' ? new TextEncoder().encode(JSON.stringify(latest)) : null)),
  });
  const ask = async (path, init) => {
    const ctx = makeCtx();
    const res = await worker.fetch(new Request(`https://bus.example.test${path}`, init), env, ctx);
    await ctx.settle();
    return res;
  };
  const get = (path, headers = {}) => ask(path, { headers });
  const post = (path, body) => ask(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { get, post, release: (version) => (latest = { version }) };
}

const SHARED = [
  ['/api/openapi.json', 'public, max-age=300'],
  ['/api/status.json', 'public, max-age=60'],
  ['/api/campus', 'private, max-age=3600'],
  ['/api/stops/pairs', 'private, max-age=3600'],
  ['/map/style.json?theme=dark&lang=zh', 'public, max-age=3600'],
  ['/download/latest.json', 'public, max-age=300'],
];

for (const [path, kept] of SHARED) {
  test(`${path} is sent once, then a 304 with no body until it changes`, async () => {
    const { get } = await world();
    const key = { 'x-api-key': API_KEY };
    const first = await get(path, key);
    const etag = first.headers.get('etag');
    assert.equal(first.status, 200);
    assert.match(etag ?? '', /^"[0-9a-f]{24}"$/);
    for (const sent of [etag, `W/${etag}`, `"other", W/${etag}`]) {
      const again = await get(path, { ...key, 'if-none-match': sent });
      assert.deepEqual([again.status, await again.text()], [304, ''], `${sent}, as Cloudflare weakens it when it compresses`);
      assert.deepEqual([again.headers.get('etag'), again.headers.get('cache-control')], [etag, kept]);
      assert.equal(again.headers.get('access-control-allow-origin'), '*');
    }
    const other = await get(path, { ...key, 'if-none-match': '"other"' });
    assert.equal(other.status, 200);
    assert.equal(await other.text(), await first.text());
  });
}

test('a new release, another theme or another language has another ETag', async () => {
  const { get, release } = await world();
  const etag = async (path) => (await get(path)).headers.get('etag');
  const before = await etag('/download/latest.json');
  release('3.13.0');
  assert.notEqual(await etag('/download/latest.json'), before);
  const styles = ['light&lang=en', 'dark&lang=en', 'light&lang=zh', 'dark&lang=zh'].map((q) => `/map/style.json?theme=${q}`);
  assert.equal(new Set(await Promise.all(styles.map(etag))).size, 4);
});

test('a page leaves the Worker as its file with an ETag of its own, and a 304 stays one', async () => {
  const { get } = await world();
  for (const path of ['/app/', '/account/', '/privacy/', '/']) {
    const page = await get(path, { accept: 'text/html' });
    const etag = page.headers.get('etag');
    assert.deepEqual([page.status, await page.text()], [200, PAGE], path);
    assert.notEqual(etag, '"page"', path);
    assert.equal((await get(path, { accept: 'text/html', 'if-none-match': etag })).status, 304, path);
    assert.equal((await get(path, { accept: 'text/html', 'if-none-match': '"page"' })).status, 200, path);
  }
});

test('an answer about a person is never kept', async () => {
  const { get, post } = await world();
  const { token } = await (await post('/api/auth/anon', { name: 'Phone' })).json();
  const as = { authorization: `Bearer ${token}` };
  for (const path of ['', '/profile', '/next', '/day', '/choices', '/notice', '/devices', '/export', '/nearby?lat=1.2915&lon=103.7828']) {
    const res = await get(`/api/me${path}`, as);
    assert.deepEqual([res.status, res.headers.get('cache-control')], [200, 'no-store'], path);
  }
});
