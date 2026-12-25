import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('../../ios/scripts/test-names.py', import.meta.url));
const RESULTS = fileURLToPath(new URL('fixtures/ios-test-results.json', import.meta.url));
const skip = process.env.TERMINUS_SKIP_PYTHON === '1' && 'TERMINUS_SKIP_PYTHON=1';

function named(...names) {
  const bin = mkdtempSync(join(tmpdir(), 'xcrun-'));
  try {
    writeFileSync(join(bin, 'xcrun'), `#!/bin/sh\ncat '${RESULTS}'\n`, { mode: 0o755 });
    const run = spawnSync('python3', ['-I', SCRIPT, 'unit.xcresult', ...names], {
      env: { PATH: `${bin}${delimiter}${process.env.PATH}` },
      encoding: 'utf8',
      timeout: 60_000,
    });
    assert.ok(!run.error, 'python3 is not on PATH: install it, or set TERMINUS_SKIP_PYTHON=1 to skip the iPhone test-name check');
    return {
      status: run.status,
      missed: run.stdout.split('\n').filter((line) => line.startsWith('no test ran for ')),
      said: run.stdout + run.stderr,
    };
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
}

test('an iPhone unit test run passes when every name it was given ran a test', { skip }, () => {
  const { status, said } = named(
    'CorrectedClockTests',
    'CorrectedClockTests/testAListOnScreenWhenTheClockGoesBackStaysOld',
    'CorrectedClockTests/testAListOnScreenWhenTheClockGoesBackStaysOld()',
    'TodayAgeTests',
    'TodayAgeTests/aListOfNoKnownTimeIsOld()',
    'theClockIsReadAtTheMiddleOfTheRequest()',
  );
  assert.equal(status, 0, said);
  assert.equal(said, '');
});

test('an iPhone unit test run fails on each name that ran no test, as xcodebuild does not', { skip }, () => {
  const asked = [
    'theClockIsReadAtTheMiddleOfTheRequest()',
    'aSlowAnswerAloneIsNoWrongClock',
    'TodayAgeTests/aListOfNoKnownTimeIsOld()',
    'TodayAgeTests/aListTurnsOldAtFifteenMinutes',
    'CorrectedClockTests',
  ];
  const real = named(...asked);
  assert.equal(real.status, 1, real.said);
  assert.deepEqual(real.missed, [
    'no test ran for aSlowAnswerAloneIsNoWrongClock',
    'no test ran for TodayAgeTests/aListTurnsOldAtFifteenMinutes',
  ]);
  const mistyped = named('NoSuchSuiteTests', 'CorrectedClockTests/testNoSuchTest', 'CorrectedClock', 'CorrectedClockTests');
  assert.equal(mistyped.status, 1, mistyped.said);
  assert.deepEqual(mistyped.missed, [
    'no test ran for NoSuchSuiteTests',
    'no test ran for CorrectedClockTests/testNoSuchTest',
    'no test ran for CorrectedClock',
  ]);
});
