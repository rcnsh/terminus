import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { importsOf, read } from './_web.mjs';

function shellFiles() {
  const list = /const SHELL_FILES = \[([\s\S]*?)\];/.exec(read('sw.js'))[1];
  return new Set([...list.matchAll(/'([^']+)'/g)].map((m) => m[1]));
}

test("every module a tab loads later is kept too, so an open page never mixes two deploys' files", () => {
  const shell = shellFiles();
  const lazy = ['/app/buses.js', '/app/map.js', '/account/settings.js', '/account/settings-pages.js'];
  for (const f of lazyImportsOf('/app/app.js')) assert.ok(lazy.includes(f), `${f} is new: add it here and to SHELL_FILES`);
  const missing = lazy.flatMap((f) => [f, ...startupModules(f)]).filter((f) => !shell.has(f));
  assert.deepEqual(missing, []);
});

function startupModules(entry) {
  const seen = new Set();
  const queue = [entry];
  while (queue.length) {
    const f = queue.shift();
    if (seen.has(f)) continue;
    seen.add(f);
    queue.push(...importsOf(f));
  }
  seen.delete(entry);
  return [...seen].sort();
}

function pageModules(page) {
  const entries = [...read(page).matchAll(/<script type="module" src="([^"]+)"[^>]*><\/script>/g)].map((m) => m[1]);
  assert.ok(entries.length, `${page} has a module script`);
  const all = new Set(entries.flatMap(startupModules));
  for (const e of entries) all.delete(e);
  return [...all].sort();
}

test('each page asks for every module it starts with at once (modulepreload), and only those', () => {
  const pages = [
    '/app/index.html',
    '/account/index.html',
    '/index.html',
    '/pair/index.html',
    '/status/index.html',
    '/admin/index.html',
    '/privacy/index.html',
    '/privacy/zh/index.html',
    '/privacy/policy/index.html',
    '/privacy/policy/zh/index.html',
    '/not-found/index.html',
  ];
  for (const page of pages) {
    const listed = [...read(page).matchAll(/<link rel="modulepreload" href="([^"]+)">/g)].map((m) => m[1]).sort();
    assert.deepEqual(listed, pageModules(page), page);
  }
  assert.ok(!startupModules('/account/app.js').includes('/account/settings.js'));
});

function lazyImportsOf(file) {
  return [...read(file).matchAll(/\bimport(?:Again)?\((['"])([^'"]+)\1\)/g)].map((m) =>
    m[2].startsWith('/') ? m[2] : path.posix.join(path.posix.dirname(file), m[2]),
  );
}

test('Settings asks for all its modules at once, not one level at a time', () => {
  for (const [entry, parts] of [
    ['/app/app.js', ['/account/settings.js', '/account/settings-pages.js']],
    ['/account/app.js', ['/account/settings.js', '/account/onboarding.js']],
  ]) {
    const loaded = new Set([entry, ...startupModules(entry)]);
    const needed = new Set(parts.flatMap((p) => [p, ...startupModules(p)]).filter((f) => !loaded.has(f)));
    const asked = new Set(lazyImportsOf(entry));
    assert.deepEqual(
      [...needed].filter((f) => !asked.has(f)),
      [],
      entry,
    );
  }
});

test('neither half of Settings imports the other, so each can be asked for again at a new address', () => {
  const [settings, pages] = ['/account/settings.js', '/account/settings-pages.js'];
  assert.ok(!startupModules(settings).includes(pages));
  assert.ok(!startupModules(pages).includes(settings));
});

test('only app/map-files.js names the versions of the map libraries', () => {
  for (const f of ['app/map.js', 'admin/timelapse/timelapse.js']) assert.doesNotMatch(read(f), /maplibre-gl%40\d|pmtiles%40\d/, f);
});

test('the Now tab looks for the kept card and day where sw.js keeps them', () => {
  const kept = [...read('app/app.js').matchAll(/\bkept\('([^']+)'/g)].map((m) => m[1]);
  const data = /const DATA_PATHS = new Set\(\[([^\]]*)\]\)/.exec(read('sw.js'))[1];
  assert.deepEqual(kept.sort(), ['/api/me', '/api/me/day', '/api/me/next'], 'kept() is no longer called the way this test expects');
  const keeps = [...data.matchAll(/'([^']+)'/g)].map((m) => m[1]);
  for (const path of kept) assert.ok(keeps.includes(path), `app.js looks for ${path}, which sw.js never keeps`);
});

test('the API key example in Settings calls a route under /api', () => {
  const paths = [...read('account/settings-pages.js').matchAll(/curl [^`]*?\$\{location\.origin\}([^?"]+)/g)].map((m) => m[1]);
  assert.ok(paths.length, 'no curl example found');
  for (const p of paths) assert.match(p, /^\/api\//, `${p} is an old root path: it answers 308, which curl doesn't follow`);
});
