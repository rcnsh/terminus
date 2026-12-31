import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { offlineNext } from '../public/app/offline.js';

const FIXTURES = new URL('../../../fixtures/', import.meta.url);
const spec = JSON.parse(fs.readFileSync(new URL('offline-day.json', FIXTURES), 'utf8'));
const day = JSON.parse(fs.readFileSync(new URL(spec.day, FIXTURES), 'utf8'));

test('offline: the day plan gives the next thing at each moment', () => {
  const [first, ...rest] = day.items;
  for (const c of spec.cases) {
    if (c.edit) assert.ok(spec.edits[c.edit], c.edit);
    const got = offlineNext({ ...day, items: [{ ...first, ...spec.edits[c.edit] }, ...rest] }, Date.parse(c.at));
    const want = c.key === null ? null : { key: c.key, step: c.step };
    assert.deepEqual(got ? { key: got.item.key, step: got.step } : null, want, `${c.edit ?? 'as kept'} ${c.at}`);
  }
});

test('offline: a class with no stop is shown only once no trip is left, until it ends', () => {
  const noStop = JSON.parse(fs.readFileSync(new URL(spec.needsStop.day, FIXTURES), 'utf8'));
  for (const c of spec.needsStop.cases) {
    const items = noStop.items.filter((i) => !c.without?.includes(i.key));
    const got = offlineNext({ ...noStop, items }, Date.parse(c.at));
    assert.deepEqual(got && [got.item.key, got.step], c.key && [c.key, c.step], c.at);
  }
});

test('offline: what was done or taken off when the plan was fetched stays that way', () => {
  const at = Date.parse('2026-08-27T01:00:00Z');
  const first = day.items[0];
  for (const status of ['done', 'skipped']) {
    const edited = { ...day, items: [{ ...first, status }, ...day.items.slice(1)] };
    assert.equal(offlineNext(edited, at).item.key, 'gap-home:UTOWN', status);
  }
  assert.equal(offlineNext(null, at), null);
  assert.equal(offlineNext({ ...day, items: [] }, at), null);
});

test('offline: a class whose plan leaves out the leave-by is just the class', () => {
  const [{ leave: _, ...first }, ...rest] = day.items;
  assert.equal(offlineNext({ ...day, items: [first, ...rest] }, Date.parse('2026-08-27T01:00:00Z')).step, 'noLeave');
});
