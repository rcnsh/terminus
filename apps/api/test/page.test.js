import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';

import { counted } from '../cloudflare.config.ts';
import { cspFor, withSecurityHeaders } from '../src/http.ts';
import worker from '../src/index.ts';
import { filledPage, visitCounter } from '../src/site/page.ts';
import { SHELL_HEADER } from '../src/site/shell.ts';
import { makeD1 } from './_d1.mjs';
import { installGlobals, makeBucket, makeCtx, makeEnv, makeFetch } from './_stubs.mjs';

const PUBLIC = new URL('../../web/public/', import.meta.url);
const TOKEN = '0123456789abcdef'.repeat(2);
const COUNTER = `<script type="module" src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon='{"token": "${TOKEN}"}'></script>`;
const PAGES = (await readdir(PUBLIC, { recursive: true }))
  .filter((f) => f.endsWith('index.html'))
  .map((f) => `/${f.replace(/index\.html$/, '')}`);
const COUNTED = PAGES.filter((p) => !p.startsWith('/admin/') && p !== '/pair/');

const ASSETS = {
  async fetch(req) {
    const { pathname } = new URL(req.url);
    const body = PAGES.includes(pathname) && (await readFile(new URL(`.${pathname}index.html`, PUBLIC), 'utf8'));
    if (!body) return new Response('not found', { status: 404 });
    const etag = `"${createHash('sha256').update(body).digest('hex')}"`;
    if (req.headers.get('if-none-match')?.replace(/^W\//, '') === etag) return new Response(null, { status: 304, headers: { etag } });
    return new Response(body, {
      headers: { 'content-type': 'text/html; charset=utf-8', etag, 'cache-control': 'public, max-age=0, must-revalidate' },
    });
  },
};

const site = (over = {}) => {
  installGlobals(makeFetch());
  const env = { ...makeEnv(), ASSETS, FILES: makeBucket(async () => null), SHELL_HASHES: 'aa bb', ...over };
  return async (path, headers = {}, method = 'GET') => {
    const ctx = makeCtx();
    const res = await worker.fetch(
      new Request(`https://x.test${path}`, { method, redirect: 'manual', headers: { accept: 'text/html', ...headers } }),
      env,
      ctx,
    );
    await ctx.settle();
    return res;
  };
};
const occurrences = (html) => html.split('cloudflareinsights').length - 1;

test('with a Web Analytics token, each page carries the script once, as the last thing in its body', async () => {
  const get = site({ WEB_ANALYTICS_TOKEN: TOKEN });
  assert.ok(COUNTED.length >= 8);
  for (const path of [...COUNTED, '/docs']) {
    const html = await (await get(path)).text();
    assert.equal(occurrences(html), 1, path);
    assert.ok(html.includes(`${COUNTER}\n</body>`), path);
  }
  const lost = await get('/no-such-page');
  assert.equal(lost.status, 404);
  assert.equal(occurrences(await lost.text()), 1, 'the page for an address the site does not have');
});

test('the dashboard, and pages whose address carries a sign-in or pairing code, never carry the script', async () => {
  const get = site({ WEB_ANALYTICS_TOKEN: TOKEN });
  for (const path of ['/admin/', '/admin/timelapse/', '/pair/', '/pair/?code=ABC234', '/admin/nothing', '/auth/nothing'])
    assert.equal(occurrences(await (await get(path)).text()), 0, path);
  for (const path of ['/auth/verify', '/auth/approve', '/pair']) assert.equal(visitCounter({ WEB_ANALYTICS_TOKEN: TOKEN }, path), '', path);
});

const asCloudflare = {
  fetch: (req) => {
    const { pathname, search } = new URL(req.url);
    const right = pathname.split('/').map(decodeURIComponent).join('/').replace(/\/+/g, '/');
    if (right === pathname || !PAGES.includes(right) || req.redirect !== 'manual')
      return ASSETS.fetch(new Request(`https://x.test${right}`, req));
    return Promise.resolve(new Response(null, { status: 307, headers: { location: right + search } }));
  },
};

test('another spelling of a page’s address is sent on to the right one, never served there with the script and the wrong headers', async () => {
  for (const token of [TOKEN, '']) {
    const get = site({ WEB_ANALYTICS_TOKEN: token, ASSETS: asCloudflare });
    for (const [page, spellings] of [
      ['/pair/', ['//pair/', '/%70air/', '/%2Fpair/', '/pair//', '/pair%2F']],
      ['/admin/', ['//admin/', '/%61dmin/']],
      ['/admin/timelapse/', ['/%61dmin/timelapse/', '/admin%2Ftimelapse/']],
      ['/account/', ['/account//']],
    ])
      for (const path of spellings) {
        const res = await get(`${path}?code=ABC234`);
        assert.deepEqual([res.status, res.headers.get('location'), await res.text()], [307, `${page}?code=ABC234`, ''], path);
      }
  }
});

test('the 404 page leaves the script out when the address has a query, which a mistyped link may carry a code in', async () => {
  const get = site({ WEB_ANALYTICS_TOKEN: TOKEN, ASSETS: asCloudflare });
  for (const path of ['/PAIR/?code=ABC234', '/AUTH/verify?t=made-up', '/%61uth/verify?t=made-up']) {
    const res = await get(path);
    assert.equal(res.status, 404, path);
    assert.equal(occurrences(await res.text()), 0, path);
  }
  assert.equal(occurrences(await (await get('/nope')).text()), 1);
});

test('the 404 page sends no referrer when the address has a query, so the next page’s script cannot read a code from it', async () => {
  for (const token of [TOKEN, '']) {
    const get = site({ WEB_ANALYTICS_TOKEN: token, ASSETS: asCloudflare });
    for (const [path, policy] of [
      ['/PAIR/?code=ABC234', 'no-referrer'],
      ['/PAIR?code=ABC234', 'no-referrer'],
      ['/Auth/verify?t=made-up', 'no-referrer'],
      ['//auth/verify?t=made-up', 'no-referrer'],
      ['/nope?x=1', 'no-referrer'],
      ['/nope', 'strict-origin-when-cross-origin'],
    ]) {
      const res = await get(path);
      assert.deepEqual([res.status, res.headers.get('referrer-policy')], [404, policy], path);
    }
  }
});

test('a page’s own file cannot loosen the headers of an address that carries a code', () => {
  const at = (path, policy) =>
    withSecurityHeaders(new Response('', { headers: { 'referrer-policy': policy } }), path).headers.get('referrer-policy');
  assert.equal(at('/pair/', 'strict-origin-when-cross-origin'), 'no-referrer');
  assert.equal(at('/account/', 'unsafe-url'), 'strict-origin-when-cross-origin');
  assert.equal(at('/account/', 'no-referrer'), 'no-referrer');
});

test('with no token, or something that is not one, every page is the file as written', async () => {
  for (const token of [undefined, '', 'made-up', `${TOKEN}'><script>`]) {
    const get = site({ WEB_ANALYTICS_TOKEN: token });
    for (const path of PAGES) {
      const file = await ASSETS.fetch(new Request(`https://x.test${path}`));
      assert.deepEqual(new Uint8Array(await (await get(path)).arrayBuffer()), new Uint8Array(await file.arrayBuffer()), path);
    }
    assert.equal(occurrences(await (await get('/docs')).text()), 0);
  }
});

for (const [named, token] of [
  ['with a token', TOKEN],
  ['with none', ''],
])
  test(`${named}, a page that has not changed keeps its ETag, never the file’s, and a browser that has it is sent nothing again`, async () => {
    const get = site({ WEB_ANALYTICS_TOKEN: token });
    for (const path of PAGES) {
      const etag = (await get(path)).headers.get('etag');
      assert.match(etag, /^W\/"[0-9a-f]{24}"$/, path);
      assert.equal((await get(path)).headers.get('etag'), etag, path);
      assert.equal((await get(path, {}, 'HEAD')).headers.get('etag'), etag, path);
      const again = await get(path, { 'if-none-match': etag });
      assert.equal(again.status, 304, path);
      assert.equal(await again.text(), '', path);
      assert.equal(again.headers.get('etag'), etag, path);
      assert.match(again.headers.get('cache-control'), /no-cache|must-revalidate/, path);

      const file = await ASSETS.fetch(new Request(`https://x.test${path}`));
      const kept = await get(path, { 'if-none-match': file.headers.get('etag') });
      assert.equal(kept.status, 200, `${path}: a browser holding the file’s own ETag is sent the page and its headers`);
      assert.equal(kept.headers.get('content-security-policy'), cspFor(path), path);
    }
  });

test('one file under other security headers is another page, with a token or none', async () => {
  const one = {
    fetch: async (req) =>
      req.headers.get('if-none-match') === '"one"'
        ? new Response(null, { status: 304, headers: { etag: '"one"' } })
        : new Response('<body></body>', { headers: { 'content-type': 'text/html', etag: '"one"' } }),
  };
  for (const token of [TOKEN, '']) {
    const get = site({ WEB_ANALYTICS_TOKEN: token, ASSETS: one });
    const etags = await Promise.all(['/admin/', '/pair/', '/admin/timelapse/'].map(async (p) => (await get(p)).headers.get('etag')));
    assert.equal(new Set(etags).size, 3, 'the dashboard’s CSP, no referrer, and neither');
    for (const etag of etags.slice(0, 2)) assert.equal((await get('/admin/timelapse/', { 'if-none-match': etag })).status, 200);
  }
});

test('every page is an index.html, the only address whose own ETag the Worker looks for', async () => {
  const files = await readdir(PUBLIC, { recursive: true });
  assert.deepEqual(
    files.filter((f) => f.endsWith('.html') && !/(^|\/)index\.html$/.test(f)),
    [],
  );
});

test('a page with no ETag of its own is never answered 304', async () => {
  const file = await ASSETS.fetch(new Request('https://x.test/not-found/'));
  for (const token of [TOKEN, ''])
    for (const ifNoneMatch of ['*', file.headers.get('etag')])
      for (const [path, status] of [
        ['/nope', 404],
        ['/docs', 200],
        ['/auth/verify?t=made-up', 400],
        ['/auth/approve?r=made-up', 400],
      ]) {
        const res = await site({ WEB_ANALYTICS_TOKEN: token, DB: makeD1() })(path, { 'if-none-match': ifNoneMatch });
        assert.equal(res.status, status, path);
        assert.equal(res.headers.get('etag'), null, path);
        assert.ok(res.headers.get('content-security-policy'), path);
        assert.ok((await res.text()).includes('</html>'), path);
      }
});

test('a browser that holds the page without the script, or with another token, is sent the new one', async () => {
  const before = site();
  const now = site({ WEB_ANALYTICS_TOKEN: TOKEN });
  const other = site({ WEB_ANALYTICS_TOKEN: TOKEN.replace('0', 'f') });
  for (const path of COUNTED) {
    for (const old of [before, other]) {
      const res = await now(path, { 'if-none-match': (await old(path)).headers.get('etag') });
      assert.equal(res.status, 200, path);
      assert.ok((await res.text()).includes(COUNTER), path);
    }
  }
});

test('a 304 leaves a browser the headers it kept, so a page’s ETag also stands for its CSP', async () => {
  const file = () => new Response('<body></body>', { headers: { 'content-type': 'text/html', etag: '"abc"' } });
  const etagAt = async (path) =>
    (await filledPage(new Request(`https://x.test${path}`), file(), { madeFrom: [], fill: (html) => html })).headers.get('etag');
  assert.notEqual(cspFor('/docs'), cspFor('/status/'));
  assert.notEqual(await etagAt('/docs'), await etagAt('/status/'), 'the same file under another CSP');
  assert.equal(await etagAt('/account/'), await etagAt('/status/'), 'the same file under the same one');
});

test('the token is part of the kept shell, so an installed app takes the page with the script', async () => {
  const shell = async (over) => (await site(over)('/app/')).headers.get(SHELL_HEADER);
  const without = await shell({});
  assert.ok(without);
  assert.equal(await shell({ WEB_ANALYTICS_TOKEN: '' }), without);
  const withToken = await shell({ WEB_ANALYTICS_TOKEN: TOKEN });
  assert.notEqual(withToken, without);
  const sw = await site({ WEB_ANALYTICS_TOKEN: TOKEN, ASSETS: { fetch: async () => new Response('', { headers: { etag: '"sw"' } }) } })(
    '/sw.js',
  );
  assert.ok((await sw.text()).includes(withToken), 'and /sw.js installs that shell');
});

test('a deploy that changes only a module sends a returning browser /app/ again, with the new shell’s id, and no other page', async () => {
  for (const token of [TOKEN, '']) {
    const before = site({ WEB_ANALYTICS_TOKEN: token });
    const after = site({ WEB_ANALYTICS_TOKEN: token, SHELL_HASHES: 'aa cc' });
    for (const path of PAGES) {
      const held = await before(path);
      const again = await after(path, { 'if-none-match': held.headers.get('etag') });
      assert.equal(again.status, path === '/app/' ? 200 : 304, path);
      if (path !== '/app/') continue;
      assert.notEqual(again.headers.get(SHELL_HEADER), held.headers.get(SHELL_HEADER));
      assert.equal(again.headers.get(SHELL_HEADER), (await after(path)).headers.get(SHELL_HEADER));
      const still = await after(path, { 'if-none-match': again.headers.get('etag') });
      assert.deepEqual([still.status, still.headers.get('etag')], [304, again.headers.get('etag')]);
    }
  }
});

test('a site is given its token only once it has one, and only a real one', () => {
  assert.deepEqual(counted(''), {});
  assert.equal(counted(TOKEN).WEB_ANALYTICS_TOKEN.value, TOKEN);
  assert.throws(() => counted('not-a-token'), /32 hex/);
});
