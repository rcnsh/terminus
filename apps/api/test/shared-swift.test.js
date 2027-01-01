import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lstatSync, readFileSync, readlinkSync } from 'node:fs';
import { basename, dirname, join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { trackedFiles } from '../../../scripts/comments.mjs';
import { tracked } from '../../../scripts/loc.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const MAC = 'apps/macos/Sources/Terminus/';
const IPHONE = 'apps/ios/Sources/';
const SHARED = new Map([
  [MAC, IPHONE],
  ['apps/macos/Tests/TerminusTests/', 'apps/ios/Tests/'],
]);

const links = tracked({ links: true });
const files = tracked();

test('Claude reads the tracked agent instructions through a relative link', () => {
  assert.ok(files.includes('AGENTS.md'));
  assert.ok(links.includes('CLAUDE.md'));
  assert.equal(readlinkSync(join(root, 'CLAUDE.md')), 'AGENTS.md');
});

test('all other links are Mac sources and tests that are the iPhone’s file of the same name', () => {
  const sources = links.filter((link) => link !== 'CLAUDE.md');
  assert.ok(sources.length > 0, 'the Mac compiles some of the iPhone’s files');
  for (const link of sources) {
    const [, iphone] = [...SHARED].find(([mac]) => link.startsWith(mac)) ?? [];
    assert.ok(iphone && link.endsWith('.swift'), `${link} is a link outside ${[...SHARED.keys()].join(' and ')}`);
    assert.ok(lstatSync(join(root, link)).isSymbolicLink(), `${link} was checked out as a file: this checkout has no symbolic links`);
    const to = readlinkSync(join(root, link));
    const real = posix.join(posix.dirname(link), to);
    assert.ok(to.startsWith(`../../../${iphone.slice('apps/'.length)}`), `${link} points at ${to}, not into ${iphone} by a relative path`);
    assert.ok(real.startsWith(iphone) && files.includes(real), `${link} points at ${real}, which git does not track as a file`);
    assert.equal(basename(real), basename(link), `${link} has another name than the file it is`);
  }
});

test('no Mac source is a copy of an iPhone source: a link that became a file again would be', () => {
  const swift = (under) => files.filter((path) => path.startsWith(under) && path.endsWith('.swift'));
  const iphone = new Map(swift(IPHONE).map((path) => [readFileSync(join(root, path), 'utf8'), path]));
  for (const path of swift(MAC)) {
    assert.equal(iphone.get(readFileSync(join(root, path), 'utf8')), undefined, `${path} repeats an iPhone file: link to it instead`);
  }
});

test('a linked file is scanned for comments once, as the iPhone’s', () => {
  const scanned = trackedFiles();
  for (const link of links) assert.ok(!scanned.includes(link), link);
});
