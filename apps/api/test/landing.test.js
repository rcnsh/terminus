import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import { makeBucket } from './_stubs.mjs';
import { makeD1 } from './_d1.mjs';
import { APK_BUTTON, WEB_APP_LINK, fillLanding, landingEtag, landingPage } from '../src/site/landing.ts';
import { ensureUser, openSession, SESSION_COOKIE } from '../src/accounts/accounts.ts';

const INDEX = await readFile(new URL('../../web/public/index.html', import.meta.url), 'utf8');
const NOW = 1_790_000_000_000;

const ASSETS = {
  async fetch(req) {
    if (new URL(req.url).pathname !== '/') return new Response('not found', { status: 404 });
    if (req.headers.get('if-none-match')) return new Response(null, { status: 304 });
    return new Response(INDEX, {
      headers: { 'content-type': 'text/html; charset=utf-8', etag: '"abc"', 'cache-control': 'public, max-age=0, must-revalidate' },
    });
  },
};
const downloads = (latest) =>
  makeBucket(async (key) => (key === 'latest.json' && latest ? new TextEncoder().encode(JSON.stringify(latest)) : null));

test('landing: index.html still has the markup the Worker fills', () => {
  for (const mark of ['<span id="version"></span>', '<span id="dl-version"></span>', 'id="account-link">Sign in</a>']) {
    assert.ok(INDEX.includes(mark), mark);
  }
  assert.equal(INDEX.split(APK_BUTTON).length - 1, 2, 'the Android button, at the top and the end');
  assert.equal(INDEX.split(WEB_APP_LINK).length - 1, 2, 'the Web button, at the top and the end');
  assert.match(INDEX, /<li><strong>Android:<\/strong>/, "the APK's install step");
});

test('landing: with a Google Play page, every Android link goes there', () => {
  const play = 'https://play.google.com/store/apps/details?id=sh.rcn.terminus';
  const out = fillLanding(INDEX, { version: null, signedIn: false, play });
  assert.equal(out.split('<a class="play" href="' + play + '">').length - 1, 2, 'both Android buttons are the badge');
  assert.ok(out.includes('src="/assets/badges/google-play.png"') && out.includes('src="/assets/badges/google-play-zh.png"'));
  assert.ok(!out.includes('/download/android'), 'nothing offers the APK');
  assert.ok(!out.includes('<strong>Android:</strong>'), 'no APK install step');
  assert.ok(out.includes('<strong>Mac:</strong>'), "the Mac's step stays");
  for (const bad of ['https://example.com/', 'https://play.google.com/store/apps/details?id=x"><script>', 'javascript:alert(1)']) {
    assert.equal(fillLanding(INDEX, { version: null, signedIn: false, play: bad }), INDEX, `${bad} is not a Play page`);
  }
});

test('landing: the version and Account are in the page as sent', () => {
  const out = fillLanding(INDEX, { version: '2.4.2', signedIn: true });
  assert.ok(out.includes(`<span id="version"> <span data-t="Version {0}." data-t-args='["2.4.2"]'>Version 2.4.2.</span></span>`));
  assert.ok(out.includes('<span id="dl-version"> <span data-t'));
  assert.ok(out.includes('id="account-link">Account</a>'));
  assert.equal(out.split('class="tile" href="/app/"').length - 1, 2, 'signed in, the Web button opens the app');
  assert.ok(!out.includes(WEB_APP_LINK));
  assert.equal(fillLanding(INDEX, { version: null, signedIn: false }), INDEX, 'nothing known: the page as written');
  assert.equal(fillLanding(INDEX, { version: '2.4.2"><script>', signedIn: false }), INDEX, 'only a real version goes in');
  assert.ok(fillLanding(INDEX, { version: '2.5.0-beta.3', signedIn: false }).includes('Version 2.5.0-beta.3.'), 'a beta version goes in');
  for (const v of ['2.4', '2.4.2-Beta', '2.4.2-beta.x', ' 2.4.2'])
    assert.equal(fillLanding(INDEX, { version: v, signedIn: false }), INDEX, `${v} is not a release version`);
});

test("landing: signed in by a live session only, never the file's own 304, private", async () => {
  const db = makeD1();
  const user = await ensureUser(db, 'you@u.nus.edu', NOW);
  const token = await openSession(db, user.id, 'web', null, NOW);
  const env = { DB: db, FILES: downloads({ version: '2.4.2' }) };
  const get = (cookie) =>
    landingPage(
      new Request('https://x.test/', { headers: { accept: 'text/html', 'if-none-match': '"abc"', ...(cookie ? { cookie } : {}) } }),
      ASSETS,
      env,
      NOW,
    );

  const signedIn = await get(`${SESSION_COOKIE}=${token}`);
  assert.equal(signedIn.status, 200);
  assert.equal(signedIn.headers.get('cache-control'), 'private, no-cache');
  assert.match(signedIn.headers.get('etag'), /^W\/"[0-9a-f]{24}"$/, "the page's own ETag, not the file's");
  const html = await signedIn.text();
  assert.ok(html.includes('id="account-link">Account</a>'));
  assert.ok(html.includes('>Version 2.4.2.</span>'));

  const out = await (await get(`${SESSION_COOKIE}=not-a-session`)).text();
  assert.ok(out.includes('id="account-link">Sign in</a>'), 'an unknown cookie is signed out');
  assert.ok((await (await get(null)).text()).includes('id="account-link">Sign in</a>'));
});

test('landing: no release yet leaves the version to the page', async () => {
  const res = await landingPage(new Request('https://x.test/'), ASSETS, { FILES: downloads(null) }, NOW);
  assert.ok((await res.text()).includes('<span id="version"></span>'));
});

test('landing: a copy that is still what would be sent gets a 304; a change to anything in it, the page', async () => {
  const db = makeD1();
  const user = await ensureUser(db, 'you@u.nus.edu', NOW);
  const token = await openSession(db, user.id, 'web', null, NOW);
  const cookie = `${SESSION_COOKIE}=${token}`;
  const env = { DB: db, FILES: downloads({ version: '2.4.2' }) };
  const get = (headers = {}, e = env, now = NOW) =>
    landingPage(new Request('https://x.test/', { headers: { accept: 'text/html', ...headers } }), ASSETS, e, now);

  const first = await get({ cookie });
  const etag = first.headers.get('etag');
  assert.ok(etag);
  const kept = await get({ cookie, 'if-none-match': etag });
  assert.equal(kept.status, 304);
  assert.equal(await kept.text(), '');
  assert.equal(kept.headers.get('etag'), etag);
  assert.equal(kept.headers.get('cache-control'), 'private, no-cache');
  assert.equal((await get({ cookie, 'if-none-match': etag.slice(2) })).status, 304, 'strong or weak, the same');

  const out = await get({ 'if-none-match': etag });
  assert.equal(out.status, 200);
  assert.ok((await out.text()).includes('id="account-link">Sign in</a>'));
  assert.notEqual(out.headers.get('etag'), etag);
  assert.equal((await get({ cookie, 'if-none-match': etag }, { ...env, FILES: downloads({ version: '2.5.0' }) })).status, 200);
  assert.equal((await get({ cookie, 'if-none-match': etag }, { ...env, PUBLIC_ORIGIN: 'https://beta.example.test' })).status, 200);
  const etags = new Set([
    await landingEtag('"abc"', '2.4.2', true, false),
    await landingEtag('"abd"', '2.4.2', true, false),
    await landingEtag('"abc"', null, true, false),
    await landingEtag('"abc"', '2.4.2', false, false),
    await landingEtag('"abc"', '2.4.2', true, true),
    await landingEtag('"abc"', '2.4.2', true, false, 'https://play.google.com/store/apps/details?id=sh.rcn.terminus'),
  ]);
  assert.equal(etags.size, 6);
});

test('landing: a new release shows on the very next request, with no wait', async () => {
  let latest = { version: '2.4.2' };
  const bucket = makeBucket(async (key) => (key === 'latest.json' ? new TextEncoder().encode(JSON.stringify(latest)) : null));
  const get = () => landingPage(new Request('https://x.test/', { headers: { accept: 'text/html' } }), ASSETS, { FILES: bucket }, NOW);
  const before = await get();
  assert.ok((await before.text()).includes('>Version 2.4.2.</span>'));
  latest = { version: '2.4.3' };
  const after = await get();
  assert.ok((await after.text()).includes('>Version 2.4.3.</span>'), 'the same isolate, a second later');
  assert.notEqual(after.headers.get('etag'), before.headers.get('etag'), 'a browser holding the old page gets the new one');
});

test("landing: no link to one of the site's own pages goes through a redirect", () => {
  const { origin } = new URL('https://x.test/');
  const folders = new Set(['account', 'admin', 'app', 'pair', 'privacy', 'status']);
  const links = [...INDEX.matchAll(/<a [^>]*href="(\/[^"]*)"/g)].map((m) => new URL(m[1], origin).pathname);
  assert.ok(links.includes('/account/'));
  for (const path of links) assert.ok(!folders.has(path.slice(1)), `${path} answers 307: link to ${path}/`);
  assert.ok(!links.includes('/app/'), 'signed out, /app/ answers 302');
});
