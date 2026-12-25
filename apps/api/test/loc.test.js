import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { classify } from '../../../scripts/loc.mjs';

const root = new URL('../../../', import.meta.url);

test('every file in an iPhone test target counts as iPhone tests, the watch ones too', () => {
  const project = readFileSync(new URL('apps/ios/project.yml', root), 'utf8');
  const folders = [...project.matchAll(/type: bundle\.(?:unit-test|ui-testing)\n(?:.*\n)*?\s+- path: (\S+)/g)].map((m) => m[1]);
  assert.deepEqual(folders.sort(), ['Tests', 'UITests', 'WatchTests', 'WatchUITests']);
  const tracked = execFileSync('git', ['ls-files', '-z', ...folders.map((folder) => `apps/ios/${folder}`)], { cwd: root, encoding: 'utf8' })
    .split('\0')
    .filter((path) => path.endsWith('.swift'));
  for (const folder of folders)
    assert.ok(
      tracked.some((path) => path.startsWith(`apps/ios/${folder}/`)),
      folder,
    );
  const code = tracked.filter((path) => !classify(path).test);
  assert.deepEqual(code, []);
  assert.deepEqual(classify('apps/ios/Watch/WatchApp.swift'), { part: 'iPhone', test: false, language: 'Swift' });
});
