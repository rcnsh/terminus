import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { distinct, htmlText, maplibreTags, onceEach, reflow, requoted } from '../../../scripts/vendor/vendor-licences.mjs';

const ROOT = new URL('../../../', import.meta.url);
const read = (path) => readFileSync(new URL(path, ROOT), 'utf8');
const RUN = 'update licences/ with `node scripts/vendor/vendor-licences.mjs` after building the Android app';
const LISTS = { shared: 'licences.json', android: 'licences-app.json', mac: 'licences-app.json' };
const listed = (dir) => JSON.parse(read(`licences/${dir}/${LISTS[dir]}`));

const shipped = read('apps/android/app/gradle.lockfile')
  .split('\n')
  .filter((line) => line.includes('stableReleaseRuntimeClasspath'))
  .map((line) => line.split('=')[0]);

test('each listed licence has its text, and each text is listed', () => {
  for (const dir of Object.keys(LISTS)) {
    const entries = listed(dir);
    const texts = entries.map((entry) => entry.file);
    for (const { name, licence, url } of entries) assert.ok(name && licence && url.startsWith('https://'), `${dir}: ${name}`);
    for (const file of texts) assert.ok(read(`licences/${dir}/${file}`).trim().length > 60, `${dir}/${file} is empty`);
    const files = readdirSync(new URL(`licences/${dir}/`, ROOT)).filter((name) => name !== LISTS[dir]);
    assert.deepEqual(files.sort(), texts.sort());
  }
});

test('no licence text has a character that was lost in decoding', () => {
  for (const dir of Object.keys(LISTS))
    for (const { file } of listed(dir)) assert.ok(!read(`licences/${dir}/${file}`).includes('\uFFFD'), `${dir}/${file}`);
});

test('quotation marks Google lost around a term come back, and nothing else is guessed', () => {
  assert.equal(requoted('as \uFFFDMultiple-Licensed\uFFFD.'), 'as "Multiple-Licensed".');
  assert.equal(requoted('caf\uFFFD'), 'caf\uFFFD');
});

test('every library in the Android app is under a listed licence', () => {
  const covers = listed('android').flatMap((entry) => entry.covers ?? []);
  assert.ok(shipped.length > 100);
  const missing = shipped.filter((library) => !covers.some((cover) => library.startsWith(`${cover}:`) || library.startsWith(`${cover}.`)));
  assert.deepEqual(missing, [], RUN);
});

test('every Google Play services library has its own notices read', () => {
  const read = listed('android').flatMap((entry) => entry.from ?? []);
  const play = shipped.filter((line) => line.startsWith('com.google.android.gms:')).map((line) => line.split(':', 2).join(':'));
  assert.deepEqual(
    play.filter((library) => !read.includes(library)),
    [],
    RUN,
  );
});

test('each licence but the bare Apache one names who holds the copyright', () => {
  for (const dir of Object.keys(LISTS)) {
    for (const { file } of listed(dir)) {
      if (file !== 'apache-2.0.txt') assert.match(read(`licences/${dir}/${file}`), /copyright (\(c\) )?\d{4}/i, file);
    }
  }
});

test('the MapLibre notices come from the release each Apple app ships', () => {
  const { iphone, mac } = maplibreTags();
  assert.match(iphone, /^ios-v\d+\.\d+\.\d+$/);
  assert.match(mac, /^ios-v\d+\.\d+\.\d+$/);
  assert.equal(distinct(['a', 'a\n']), 'a');
  assert.match(distinct(['a', 'b']), /^a\n[^]*\nb$/);
});

test('every app shows the notices for the code inside each MapLibre build', () => {
  const text = read('licences/shared/maplibre-native.txt');
  for (const name of ['FastPFOR', 'MapLibre Tile Spec', 'PMTiles', 'unordered_dense', 'Reachability', 'SMCalloutView'])
    assert.ok(text.includes(name), name);
});

test('the Protocol Buffers copies are listed under their own licence', () => {
  const entry = listed('android').find(({ file }) => file === 'protobuf.txt');
  const copies = shipped.filter((line) => line.includes('external-protobuf')).map((line) => line.split(':', 2).join(':'));
  assert.deepEqual(entry?.covers, copies);
});

test('the Android notices come from libraries the app ships', () => {
  for (const library of listed('android').flatMap((entry) => entry.from ?? []))
    assert.ok(
      shipped.some((line) => line.startsWith(`${library}:`)),
      library,
    );
});

test('reflowing joins wrapped lines and keeps lists and headings apart', () => {
  const long = 'Redistribution and use in source and binary forms, with or without';
  assert.equal(
    reflow(`Title\nCopyright A\n\n  ${long}\n  modification.\n\n${long}\n* one\n`),
    `Title\nCopyright A\n\n${long} modification.\n\n${long}\n* one\n`,
  );
});

test('reflowing keeps a title off the rule above it and a sentence that wraps at copyright whole', () => {
  const rule = '-'.repeat(60);
  assert.equal(reflow(`${rule}\nTITLE\n`), `${rule}\nTITLE\n`);
  const line = 'purpose is hereby granted, provided that the above and all of';
  assert.equal(reflow(`${line}\ncopyright notice appear.\n`), `${line} copyright notice appear.\n`);
  assert.equal(reflow(`${line}\nCopyright (c) 2020 A\n`), `${line}\nCopyright (c) 2020 A\n`);
});

test('reflowing joins a short line that runs on, and keeps the fields of a Rust crate apart', () => {
  assert.equal(
    reflow('Software without restriction, including without\nlimitation the rights'),
    'Software without restriction, including without limitation the rights\n',
  );
  const crate = 'URL: https://crates.io/crates/zerocopy-derive/0.8.48\nAuthors:\nLicense: MIT\n';
  assert.equal(reflow(crate), crate);
});

test('a notice several libraries share is written once under all their names', () => {
  const text = onceEach([
    ['A', 'same'],
    ['B', 'other'],
    ['C', 'same\n'],
  ]);
  assert.match(text, /^A, C\n\nsame\n/);
  assert.equal(text.match(/same/g).length, 1);
});

test('a repeated notice in the Rust page points at the first', () => {
  const text = htmlText('<body><h3>a</h3><pre>MIT &lt;x&gt;</pre><h3>b</h3><pre>MIT &lt;x&gt;</pre></body>');
  assert.equal(text.match(/MIT <x>/g).length, 1);
  assert.match(text, /\[Notice 1, above\]/);
});
