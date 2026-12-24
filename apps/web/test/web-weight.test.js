import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PUBLIC, read, web } from './_web.mjs';
import { shellPaths } from '../../api/scripts/deploy/shell.mjs';

const MOST = {
  '/app/': { files: 34, js: 204, css: 118 },
  '/': { files: 18, js: 61, css: 29 },
  '/account/': { files: 20, js: 112, css: 60 },
};
const MOST_KEPT = { files: 41, js: 358, css: 118 };

const FONTS = {
  '/assets/fonts/inter-latin.woff2': 48_432,
  '/assets/fonts/space-grotesk-latin.woff2': 22_320,
};
const MAP_FILES = {
  'maplibre-gl-shared.mjs': 515_877,
  'maplibre-gl-worker.mjs': 19_086,
  'maplibre-gl.css': 83_310,
  'maplibre-gl.mjs': 590_188,
  'pmtiles.mjs': 20_240,
};

const kB = (bytes) => Math.ceil(bytes / 1_000);
const attr = (tag, name) => new RegExp(`\\b${name}="([^"]*)"`).exec(tag)?.[1];

function importsOf(file) {
  return [...read(file).matchAll(/(?:^|[;\s])import\s*(?:[\w$*{}\s,]+?\s*from\s*)?(['"])([^'"]+)\1/gm)].map((m) =>
    m[2].startsWith('/') ? m[2] : path.posix.join(path.posix.dirname(file), m[2]),
  );
}

function filesOf(page) {
  const files = new Set();
  const add = (file) => {
    if (files.has(file)) return;
    files.add(file);
    if (/\.m?js$/.test(file)) importsOf(file).forEach(add);
  };
  const html = read(`${page}index.html`).replace(/<noscript>[\s\S]*?<\/noscript>/g, '');
  for (const [tag] of html.matchAll(/<script\b[^>]*>/g)) if (attr(tag, 'src')) add(attr(tag, 'src'));
  for (const [tag] of html.matchAll(/<link\b[^>]*>/g))
    if (/^(stylesheet|preload|modulepreload)$/.test(attr(tag, 'rel'))) add(attr(tag, 'href'));
  return [...files];
}

function weigh(files) {
  const bytes = (kind) => files.filter((f) => kind.test(f)).reduce((sum, f) => sum + Buffer.byteLength(read(f)), 0);
  return { files: files.length, js: kB(bytes(/\.m?js$/)), css: kB(bytes(/\.css$/)) };
}

const WHY =
  'files, and kB of JS and CSS before compression. If it grew, make it smaller or load the new part later; if it must grow, or shrank, set the new numbers here';

for (const [page, most] of Object.entries(MOST)) {
  test(`a first visit to ${page} asks for no more than it did`, () => {
    assert.deepEqual(weigh(filesOf(page)), most, WHY);
  });
}

test('a returning visit to /app/ asks the network for none of its files: the kept shell has them all', () => {
  const kept = new Set(shellPaths(read('sw.js')));
  assert.deepEqual(
    filesOf('/app/').filter((f) => !kept.has(f)),
    [],
  );
});

test('the shell a first visit downloads for later is no bigger than it was', () => {
  const files = shellPaths(read('sw.js')).filter((f) => f !== '/app/' && f !== '/assets/zh.js');
  assert.deepEqual(weigh(files), MOST_KEPT, WHY);
});

const onDisk = (file) => new URL(decodeURIComponent(file).replace(/^\//, ''), PUBLIC);
const sizes = (files) => Object.fromEntries(files.map((f) => [f, fs.statSync(onDisk(f)).size]));

const LETTER_A = 0x41;
function hasLatinLetters(face) {
  const ranges = /unicode-range:([^;}]*)/.exec(face)?.[1];
  if (!ranges) return true;
  return ranges.split(',').some((range) => {
    const [from, to = from] = range
      .trim()
      .slice(2)
      .split('-')
      .map((hex) => parseInt(hex, 16));
    return from <= LETTER_A && LETTER_A <= to;
  });
}

function fontsOf(page) {
  const faces = filesOf(page)
    .filter((f) => f.endsWith('.css'))
    .flatMap((f) => read(f).match(/@font-face\s*\{[^}]*\}/g) ?? []);
  const preloaded = filesOf(page).filter((f) => f.endsWith('.woff2'));
  const urls = faces.filter(hasLatinLetters).flatMap((face) => [...face.matchAll(/url\(['"]?([^'")]+)/g)].map((m) => m[1]));
  return [...new Set([...preloaded, ...urls])].sort();
}

const WHY_BYTES =
  'bytes on disk, which a first visit downloads. If one grew, or one was added, be sure it is worth it, then set the new numbers here';

for (const page of Object.keys(MOST)) {
  test(`a first visit to ${page} loads these fonts, no heavier than they were`, () => {
    assert.deepEqual(sizes(fontsOf(page)), FONTS, WHY_BYTES);
  });
}

test('the first opening of the map loads this much of MapLibre and PMTiles', async () => {
  const { MAPLIBRE, PMTILES } = await web('app/map-files.js');
  const maplibre = fs.readdirSync(onDisk(MAPLIBRE)).filter((f) => /\.(mjs|css)$/.test(f));
  const found = sizes([...maplibre.map((f) => `${MAPLIBRE}${f}`), PMTILES]);
  const named = Object.fromEntries(Object.entries(found).map(([f, bytes]) => [path.posix.basename(f), bytes]));
  assert.deepEqual(named, MAP_FILES, WHY_BYTES);
});
