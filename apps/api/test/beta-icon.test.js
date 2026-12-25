import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const ios = new URL('../../ios/', import.meta.url);
const icon = (name) => readFileSync(new URL(`Support/Assets.xcassets/${name}.appiconset/icon.png`, ios));

test('the iPhone beta build takes the icon with the BETA band, not the stable one', () => {
  const project = readFileSync(new URL('project.yml', ios), 'utf8');
  const app = /^ {2}Terminus:\n((?: {4}.*\n)+)/m.exec(project);
  assert.ok(app, 'the Terminus target in apps/ios/project.yml');
  const beta = /^ {6}configs:\n(?: {8}.*\n)*? {8}Beta:\n((?: {10}.*\n)+)/m.exec(app[1]);
  assert.ok(beta, 'the Terminus target has settings for the Beta configuration');
  const named = /^ {10}ASSETCATALOG_COMPILER_APPICON_NAME: (\S+)$/m.exec(beta[1]);
  assert.equal(named?.[1], 'AppIcon-Beta', 'ASSETCATALOG_COMPILER_APPICON_NAME for Beta in the Terminus target');
  assert.ok(!icon(named[1]).equals(icon('AppIcon')), 'the beta icon is drawn differently from the stable one');
});
