import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PUBLIC, read } from './_web.mjs';

const files = fs.readdirSync(PUBLIC, { recursive: true }).filter((f) => /\.(js|html)$/.test(f) && !/^(vendor|privacy|admin)\//.test(f));

test('no page asks for an email address, reads one, or calls a sign-in that is gone', () => {
  assert.ok(files.includes('account/app.js'));
  const gone = /\bemail\b(?!\.)|\.anonymous\b|isAnonymous|\/api\/auth\/(login|code)|\/auth\/verify|\/api\/me\/sessions|type="email"/i;
  const said = [];
  for (const file of files)
    for (const [i, line] of read(file).split('\n').entries())
      if (gone.test(line.replaceAll('No account, no email.', ''))) said.push(`${file}:${i + 1} ${line.trim().slice(0, 120)}`);
  assert.deepEqual(said, []);
});
