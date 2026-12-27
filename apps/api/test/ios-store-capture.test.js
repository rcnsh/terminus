import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('../../ios/store/capture.sh', import.meta.url));

test('the widget slide keeps the time its test read at the shot', () => {
  const dir = mkdtempSync(join(tmpdir(), 'capture-'));
  const program = (path, body) => writeFileSync(join(dir, path), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  try {
    for (const made of ['bin', 'store', 'scripts']) mkdirSync(join(dir, made));
    copyFileSync(SCRIPT, join(dir, 'store/capture.sh'));
    program('scripts/fetch-maplibre.sh', ':');
    for (const quiet of ['xcrun', 'xcodegen', 'curl']) program(`bin/${quiet}`, ':');
    program('bin/node', 'exec sleep 60');
    program(
      'bin/xcodebuild',
      `case "$*" in *test2Widget*)
  mkdir -p "$TEST_RUNNER_TERMINUS_SHOTS"
  echo "png $TEST_RUNNER_STORE_LANG" > "$TEST_RUNNER_TERMINUS_SHOTS/$TEST_RUNNER_STORE_LANG-2-widget.png"
  echo "time $TEST_RUNNER_STORE_LANG" > "$TEST_RUNNER_TERMINUS_SHOTS/$TEST_RUNNER_STORE_LANG-2-widget.time"
esac`,
    );
    const run = spawnSync('sh', [join(dir, 'store/capture.sh'), 'a-simulator', 'test2Widget'], {
      env: { ...process.env, DEVICE: '', SHOT_DISPLAY: '', PATH: `${join(dir, 'bin')}${delimiter}${process.env.PATH}` },
      encoding: 'utf8',
      timeout: 60_000,
    });
    assert.equal(run.status, 0, run.stderr);
    for (const lang of ['en', 'zh']) {
      assert.equal(readFileSync(join(dir, 'store/captures', lang, '2-widget.png'), 'utf8'), `png ${lang}\n`);
      assert.equal(readFileSync(join(dir, 'store/captures', lang, '2-widget.time'), 'utf8'), `time ${lang}\n`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
