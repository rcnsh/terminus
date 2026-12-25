import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const OPS = new URL('../src/ops/', import.meta.url);

test('src/ops/ never spreads a list into Math.min or Math.max', () => {
  const out = [];
  for (const f of fs.readdirSync(OPS).filter((f) => f.endsWith('.ts'))) {
    fs.readFileSync(new URL(f, OPS), 'utf8')
      .split('\n')
      .forEach((line, i) => {
        if (/Math\.(min|max)\(\s*\.\.\./.test(line)) out.push(`${f}:${i + 1}`);
      });
  }
  assert.deepEqual(out, [], 'Math.min(...xs) throws a RangeError past about 100k items, and ops lists are unbounded: use a loop');
});
