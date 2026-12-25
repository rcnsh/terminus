import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const PUBLIC = new URL('../public/', import.meta.url);
const read = (p) => fs.readFileSync(new URL(p.replace(/^\//, ''), PUBLIC), 'utf8');

function shellFiles() {
  const list = /const SHELL_FILES = \[([\s\S]*?)\];/.exec(read('sw.js'))[1];
  return new Set([...list.matchAll(/'([^']+)'/g)].map((m) => m[1]));
}

function importsOf(file) {
  const src = read(file);
  return [...src.matchAll(/(?:^|[;\s])import\s*(?:[\w$*{}\s,]+?\s*from\s*)?(['"])([^'"]+)\1/gm)].map((m) =>
    m[2].startsWith('/') ? m[2] : path.posix.join(path.posix.dirname(file), m[2]),
  );
}

test('every module the web app loads at startup is kept for offline', () => {
  const shell = shellFiles();
  const seen = new Set();
  const queue = ['/app/app.js'];
  while (queue.length) {
    const f = queue.shift();
    if (seen.has(f)) continue;
    seen.add(f);
    queue.push(...importsOf(f));
  }
  const missing = [...seen].filter((f) => !shell.has(f));
  assert.deepEqual(missing, []);
});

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
    '/status/index.html',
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
  return [...read(file).matchAll(/\bimport\((['"])([^'"]+)\1\)/g)].map((m) =>
    m[2].startsWith('/') ? m[2] : path.posix.join(path.posix.dirname(file), m[2]),
  );
}

test('Settings asks for all its modules at once, not one level at a time', () => {
  for (const [entry, parts] of [
    ['/app/app.js', ['/account/settings.js']],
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

test('Chinese is kept for offline only once it is asked for', () => {
  assert.ok(!shellFiles().has('/assets/zh.js'));
  assert.match(read('sw.js'), /const ZH = '\/assets\/zh\.js'/);
});

test('the map libraries named in app/map-files.js are the vendored ones', () => {
  const src = read('app/map-files.js');
  for (const name of ['MAPLIBRE', 'PMTILES']) {
    const at = new RegExp(`export const ${name} = '([^']+)'`).exec(src)[1];
    assert.ok(fs.existsSync(new URL(decodeURIComponent(at).replace(/^\//, ''), PUBLIC)), at);
  }
  for (const f of ['app/map.js', 'admin/timelapse/timelapse.js']) assert.doesNotMatch(read(f), /maplibre-gl%40\d|pmtiles%40\d/, f);
});

test('the Now tab looks for the kept card and day where sw.js keeps them', () => {
  const kept = [...read('app/app.js').matchAll(/\bkept\('([^']+)'/g)].map((m) => m[1]);
  const data = /const DATA_PATHS = new Set\(\[([^\]]*)\]\)/.exec(read('sw.js'))[1];
  assert.deepEqual(kept.sort(), ['/api/me/day', '/api/me/next'], 'kept() is no longer called the way this test expects');
  const keeps = [...data.matchAll(/'([^']+)'/g)].map((m) => m[1]);
  for (const path of kept) assert.ok(keeps.includes(path), `app.js looks for ${path}, which sw.js never keeps`);
});

test('the page keeps its presses, and reads whose they are, where sw.js does', () => {
  const constant = (file, name) => new RegExp(`const ${name} = '([^']+)'`).exec(read(file))[1];
  for (const name of ['DATA', 'STATE', 'MARK']) assert.equal(constant('app/pressed.js', name), constant('sw.js', name));
  assert.ok(read('app/app.js').includes(`get('${constant('sw.js', 'WHOSE')}')`));
});

test('the API key example in Settings calls a route under /api', () => {
  const paths = [...read('account/settings-pages.js').matchAll(/curl [^`]*?\$\{location\.origin\}([^?"]+)/g)].map((m) => m[1]);
  assert.ok(paths.length, 'no curl example found');
  for (const p of paths) assert.match(p, /^\/api\//, `${p} is an old root path: it answers 308, which curl doesn't follow`);
});
