import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { read } from './_web.mjs';
import { shellPaths } from '../../api/scripts/deploy/shell.mjs';

const MOST = {
  '/app/': { files: 34, js: 209, css: 121 },
  '/': { files: 18, js: 61, css: 29 },
  '/account/': { files: 20, js: 127, css: 62 },
};
const MOST_KEPT = { files: 41, js: 367, css: 121 };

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
