#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const OUT = join(ROOT, 'licences');
const GRADLE = join(process.env.GRADLE_USER_HOME ?? join(homedir(), '.gradle'), 'caches/modules-2/files-2.1');
const APACHE =
  'AndroidX, Jetpack Compose, Compose Multiplatform, Kotlin, kotlinx, Firebase, ZXing, Okio, ktxml, HtmlConverterCompose, Guava, Error Prone, JSpecify and javax.inject, under the licence below.';
const NOTO =
  "Copyright 2014-2021 Adobe (http://www.adobe.com/), with Reserved Font Name 'Source'.\nCopyright 2022 The Noto Project Authors.\n\n";
const RULE = `\n\n${'-'.repeat(40)}\n\n`;

export function reflow(text) {
  const out = [];
  for (const block of text
    .replace(/\r\n?/g, '\n')
    .replaceAll('\f', '\n\n')
    .split(/\n[ \t]*\n/)) {
    const lines = block.split('\n').map((line) => line.trim());
    let made = '';
    lines.forEach((line, i) => {
      const before = lines[i - 1] ?? '';
      const starts = /^([-*•#=]|\(?[0-9a-z]{1,3}[.)]\s|(portions\s+)?copyright\s+(\(c\)|©|\d)|(authors|licen[cs]e|url):(\s|$))/i.test(line);
      const runsOn =
        before.length >= 50 || (before.length >= 30 && /[a-z,]$/.test(before) && /^[a-z]/.test(line) && !/\s{3}|@/.test(before + line));
      const wrapped = runsOn && !/all rights reserved\.?$/i.test(before) && /[a-z0-9]/i.test(before) && !starts;
      made += i === 0 ? line : (wrapped ? ' ' : '\n') + line;
    });
    if (made.trim()) out.push(made.trim());
  }
  return out.join('\n\n') + '\n';
}

export function unmarked(markdown) {
  return markdown
    .replace(/^```.*$/gm, '')
    .replace(/^#+ +/gm, '')
    .replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, '$1 ($2)');
}

export function onceEach(notices) {
  const names = new Map();
  for (const [name, text] of notices) {
    const key = text.trim();
    names.set(key, (names.get(key) ?? new Set()).add(name));
  }
  return [...names].map(([text, who]) => `${[...who].join(', ')}\n\n${text}`).join(RULE);
}

export function htmlText(html) {
  const seen = new Map();
  const start = html.search(/<body[ >]/);
  if (start < 0) throw new Error('the Rust notices have no <body>');
  const body = html.slice(start);
  const bare = body
    .replace(/<ul>.*?<\/ul>/s, '')
    .replace(/<h2>Table of Contents<\/h2>/, '')
    .replace(/<pre[^>]*>(.*?)<\/pre>/gs, (_, text) => {
      const n = seen.get(text);
      if (n) return `\n\n[Notice ${n}, above]\n\n`;
      seen.set(text, seen.size + 1);
      return `\n\n[Notice ${seen.size}]\n\n${text}\n\n`;
    })
    .replace(/<[^>]+>/g, '');
  const named = { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' };
  return bare.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (all, hex, dec, name) =>
    hex ? String.fromCodePoint(parseInt(hex, 16)) : dec ? String.fromCodePoint(Number(dec)) : (named[name] ?? all),
  );
}

function artifact(coordinate) {
  const at = join(GRADLE, ...coordinate.split(':'));
  for (const hash of readdirSync(at)) {
    const archive = readdirSync(join(at, hash)).find((name) => /(?<!-sources)\.(aar|jar)$/.test(name));
    if (archive) return join(at, hash, archive);
  }
  throw new Error(`no AAR or JAR for ${coordinate}: build the Android app first`);
}

const unzip = (zip, name) => execFileSync('unzip', ['-p', zip, name], { maxBuffer: 1 << 26 });

export const requoted = (text) => text.replace(/\uFFFD([^\uFFFD\n]{1,40})\uFFFD/g, '"$1"');

function googleNotices(coordinate) {
  const aar = artifact(coordinate);
  const where = JSON.parse(unzip(aar, 'third_party_licenses.json').toString());
  const bytes = unzip(aar, 'third_party_licenses.txt');
  return Object.entries(where).map(([name, { start, length }]) => [name, requoted(bytes.subarray(start, start + length).toString())]);
}

async function web(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} answered HTTP ${res.status}`);
  return res.text();
}

function save(name, text) {
  const file = join(OUT, name);
  writeFileSync(file, reflow(text));
  console.log(`licences/${name}: ${readFileSync(file).length} bytes`);
}

export function maplibreTags() {
  const pin = (path, line) => line.exec(readFileSync(join(ROOT, path), 'utf8'))[1];
  return {
    iphone: `ios-v${pin('apps/ios/scripts/fetch-maplibre.sh', /^VERSION=(\S+)/m)}`,
    mac: pin('scripts/vendor/vendor-maplibre-mac.sh', /^TAG=(\S+)/m),
  };
}

export const distinct = (texts) => [...new Set(texts.map((text) => text.trim()))].join(RULE);

async function main() {
  const read = (name) => JSON.parse(readFileSync(join(OUT, name), 'utf8'));
  const android = read('android/licences-app.json');
  const locked = readFileSync(join(ROOT, 'apps/android/app/gradle.lockfile'), 'utf8')
    .split('\n')
    .filter((line) => line.includes('stableReleaseRuntimeClasspath'))
    .map((line) => line.split('=')[0]);
  const versioned = (library) => {
    const found = locked.find((line) => line.startsWith(`${library}:`));
    if (!found) throw new Error(`the Android app no longer ships ${library}: take it out of licences/android/licences-app.json`);
    return found;
  };
  const version = (library) => versioned(library).split(':')[2];
  const from = Object.fromEntries(android.map((entry) => [entry.file, (entry.from ?? []).map(versioned)]));
  for (const dir of ['shared', 'android', 'mac']) mkdirSync(join(OUT, dir), { recursive: true });

  const [native] = from['maplibre-android.txt'];
  const aar = artifact(native);
  const bundled = (name) => unzip(aar, `META-INF/licenses/maplibre-native-c/${name}`).toString();
  const github = (path) => web(`https://raw.githubusercontent.com/${path}`);

  const tags = maplibreTags();
  const cores = await Promise.all(Object.values(tags).map((tag) => github(`maplibre/maplibre-native/${tag}/LICENSES.core.md`)));
  const apple = (await github(`maplibre/maplibre-native/${tags.iphone}/platform/ios/LICENSE.md`)).split(/^={20,}$/m);
  const portion = (name) => {
    const found = apple.find((section) => section.includes(`uses portions of ${name}.`));
    if (!found) throw new Error(`MapLibre's iOS notices no longer name ${name}`);
    return found;
  };
  const named = (notices) => notices.map(([name, text]) => `${name}\n\n${text.trim()}`).join(RULE);

  save(
    'shared/maplibre-native.txt',
    unmarked(distinct([...cores, bundled('maplibre-native.md')])) +
      RULE +
      named([
        ['MapLibre Tile Spec', bundled('maplibre-tile-spec-mit.txt')],
        ['PMTiles', bundled('pmtiles.txt')],
        ['unordered_dense', bundled('unordered_dense.txt')],
        ['Reachability', portion('Reachability')],
        [
          'SMCalloutView',
          portion('SMCalloutView') +
            '\n\n' +
            (await github(`maplibre/maplibre-native/${tags.iphone}/platform/ios/vendor/SMCalloutView/LICENSE`)),
        ],
      ]),
  );
  save('shared/protomaps.txt', unmarked(await github('protomaps/basemaps/42ffaaa4a85a41bfcb23e43cc0f5b492a5eca123/LICENSE.md')));
  save('shared/noto-sans.txt', NOTO + (await github('notofonts/noto-cjk/f8d157532fbfaeda587e826d4cd5b21a49186f7c/Sans/LICENSE')));

  save(
    'android/maplibre-android.txt',
    named([
      ['MapLibre Compose', await github(`maplibre/maplibre-compose/v${version('org.maplibre.compose:maplibre-compose')}/LICENSE`)],
      ['Spatial K', await github(`maplibre/spatial-k/v${version('org.maplibre.spatialk:geojson')}/LICENSE`)],
      ['MapLibre Native FFI', bundled('maplibre-native-ffi.txt')],
      ['FastPFor', bundled('fastpfor.txt')],
      ['ICU', bundled('icu.txt')],
      ['jni.hpp', bundled('jni.hpp.txt')],
      ['Nunicode', bundled('nunicode.txt')],
    ]),
  );
  save('android/rust.txt', unmarked(bundled('rust.md')) + RULE + htmlText(bundled('rust-std.html')));
  save('android/android-ndk.txt', bundled('cxx-runtime.txt'));
  save('android/google-libraries.txt', onceEach(from['google-libraries.txt'].flatMap(googleNotices)));
  save('android/apache-2.0.txt', APACHE + RULE + (await web('https://www.apache.org/licenses/LICENSE-2.0.txt')));
  save('android/protobuf.txt', await github('protocolbuffers/protobuf/v25.3/LICENSE'));

  const pins = JSON.parse(readFileSync(join(ROOT, 'apps/macos/Package.resolved'), 'utf8')).pins;
  const sparkle = pins.find((pin) => pin.identity === 'sparkle').state.version;
  save('mac/sparkle.txt', await github(`sparkle-project/Sparkle/${sparkle}/LICENSE`));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
