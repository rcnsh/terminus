import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { offlineNext } from '../public/app/offline.js';

const FIXTURES = new URL('../../../fixtures/', import.meta.url);
const spec = JSON.parse(fs.readFileSync(new URL('offline-day.json', FIXTURES), 'utf8'));
const day = JSON.parse(fs.readFileSync(new URL(spec.day, FIXTURES), 'utf8'));

test('offline: the day plan gives the next thing at each moment', () => {
  for (const c of spec.cases) {
    const got = offlineNext(day, Date.parse(c.at));
    assert.deepEqual(got ? { key: got.item.key, step: got.step } : null, c.key === null ? null : { key: c.key, step: c.step }, c.at);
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

test('offline: a class with no leave-by is just the class, and one you are on the bus for says so until you get off', () => {
  const [first, ...rest] = day.items;
  const next = (more, at) => offlineNext({ ...day, items: [{ ...first, leave: null, line: null, ...more }, ...rest] }, Date.parse(at));
  for (const at of ['2026-08-27T01:00:00Z', '2026-08-27T02:10:00Z'])
    for (const leave of [null, undefined, { at: null }]) assert.equal(next({ leave }, at).step, 'noLeave', at);
  const riding = { onBus: { svc: 'R2', off: 'UTown', arrive: '2026-08-27T01:51:30Z' }, line: 'On the R2 · off at UTown · arrive 09:51' };
  assert.equal(next(riding, '2026-08-27T01:45:00Z').step, 'onBus');
  assert.equal(next(riding, '2026-08-27T01:55:00Z').step, 'noLeave');
  assert.equal(next({ ...riding, line: null }, '2026-08-27T01:45:00Z').step, 'noLeave');
  const open = { ...riding, onBus: { ...riding.onBus, arrive: null } };
  assert.equal(next(open, '2026-08-27T01:59:00Z').step, 'onBus');
  assert.equal(next(open, '2026-08-27T02:01:00Z').step, 'noLeave');
});
