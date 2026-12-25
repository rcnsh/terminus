import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { MAX_AGE_MS } from '../src/answer/card.ts';

const source = (path) => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8');

const product = (text) =>
  text
    .split('*')
    .map((factor) => Number(factor.trim().replaceAll('_', '').replace(/L$/, '')))
    .reduce((a, b) => a * b, 1);

const CLIENTS = [
  { name: 'the website', path: 'apps/web/public/account/preview.js', line: /const LIST_OLD_MS = ([\d_ *]+);/, perUnit: 1 },
  {
    name: 'the Android app',
    path: 'apps/android/app/src/main/java/sh/rcn/terminus/KeptCard.kt',
    line: /const val LIST_GOOD_FOR_MS = ([\d_ *]+L)$/m,
    perUnit: 1,
  },
  {
    name: 'the Mac app',
    path: 'apps/macos/Sources/Terminus/AppModel.swift',
    line: /static let listOldS: TimeInterval = ([\d_ *]+)$/m,
    perUnit: 1000,
  },
  {
    name: 'the iPhone app',
    path: 'apps/ios/Sources/Shared/TodayAge.swift',
    line: /static let longest: TimeInterval = ([\d_ *]+)$/m,
    perUnit: 1000,
  },
];

for (const { name, path, line, perUnit } of CLIENTS) {
  test(`${name} greys Today's list at the age the server calls a card old`, () => {
    const found = line.exec(source(path));
    assert.ok(found, `${path} no longer states its limit where this test reads it`);
    assert.equal(product(found[1]) * perUnit, MAX_AGE_MS);
  });
}
