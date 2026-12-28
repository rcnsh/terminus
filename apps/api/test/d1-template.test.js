import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeD1 } from './_d1.mjs';

const schema = (db) => db.prepare('SELECT type, name, sql FROM sqlite_schema ORDER BY type, name').all();
const add = (db, name) => db.exec(`CREATE TABLE ${name} (id INTEGER)`);
const has = async (db, name) => Boolean(await db.prepare('SELECT 1 FROM sqlite_schema WHERE name = ?').bind(name).first());

test('later test databases match the first and stay separate', async () => {
  const first = makeD1();
  const second = makeD1();
  assert.ok((await schema(first)).results.length > 0);
  assert.deepEqual(await schema(second), await schema(first));
  assert.equal((await second.prepare('PRAGMA foreign_keys').first()).foreign_keys, 1);
  add(first, 'only_first');
  add(second, 'only_second');
  const third = makeD1();
  assert.deepEqual([await has(first, 'only_first'), await has(first, 'only_second')], [true, false]);
  assert.deepEqual([await has(second, 'only_first'), await has(second, 'only_second')], [false, true]);
  assert.deepEqual([await has(third, 'only_first'), await has(third, 'only_second')], [false, false]);
});
