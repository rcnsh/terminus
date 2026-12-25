import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const PROBES = fileURLToPath(new URL('../scripts/probes/', import.meta.url));
const run = (script, ...args) => spawnSync(process.execPath, [`${PROBES}${script}.mjs`, ...args], { encoding: 'utf8', timeout: 60_000 });
const usageOf = (script) => run(script, '--help').stdout;
const NOWHERE = ['--site', 'http://127.0.0.1:9'];

for (const script of ['record_eta', 'record_buses', 'eta_backtest']) {
  test(`${script} --help prints how to run it and stops there`, () => {
    const res = run(script, '--help', '--site');
    assert.equal(res.status, 0);
    assert.equal(res.stderr, '');
    assert.ok(res.stdout.startsWith(`usage: node scripts/probes/${script}.mjs `), res.stdout);
    assert.ok(res.stdout.endsWith('.\n'), res.stdout);
  });
}

for (const script of ['record_eta', 'record_buses']) {
  test(`${script}: a flag with no value, or with another flag for one, is refused under the script's name before any request`, () => {
    const usage = usageOf(script);
    for (const args of [
      ['A1', '--site'],
      ['--site', '--out', 'x.json'],
    ]) {
      const res = run(script, ...args);
      assert.equal(res.status, 2);
      assert.equal(res.stdout, '');
      assert.equal(res.stderr, `${script}: --site needs a value\n\n${usage}`);
    }
  });
}

test('each recorder reads the value after its flag, and refuses one out of range', () => {
  const eta = run('record_eta', 'A1', '--every', '5', 'K', ...NOWHERE);
  assert.equal(eta.status, 2);
  assert.equal(eta.stderr, `record_eta: --every is at least 20 seconds\n\n${usageOf('record_eta')}`);
  const board = run('record_eta', '--every', '20', '--board-every', '5', ...NOWHERE);
  assert.equal(board.stderr, `record_eta: --board-every is at least 10 seconds\n\n${usageOf('record_eta')}`);
  const buses = run('record_buses', '--minutes', '61', ...NOWHERE);
  assert.equal(buses.status, 2);
  assert.equal(buses.stderr, `record_buses: --minutes is a number of minutes, more than 0 and at most 60\n\n${usageOf('record_buses')}`);
});

test('eta_backtest refuses a flag with no value and whatever no flag took, under its own name', () => {
  const usage = usageOf('eta_backtest');
  const bare = run('eta_backtest', '--recording');
  assert.equal(bare.status, 2);
  assert.equal(bare.stderr, `eta_backtest: --recording needs a value\n\n${usage}`);
  const stray = run('eta_backtest', '--split', '0.5', 'A1', '--split', '0.7', 'K');
  assert.equal(stray.status, 2);
  assert.equal(stray.stderr, `eta_backtest: unknown arguments: A1 K\n\n${usage}`);
  const none = run('eta_backtest');
  assert.equal(none.stderr, `eta_backtest: give at least one --recording, or --day with --predictions\n\n${usage}`);
});

test('eta_backtest takes a flag given twice at its last value', () => {
  const usage = usageOf('eta_backtest');
  const last = run('eta_backtest', '--recording', 'none.jsonl', '--split', '0.5', '--split', '7', '--walk-from', 'soon');
  assert.equal(last.status, 2);
  assert.equal(last.stderr, `eta_backtest: --split is between 0 and 1\n\n${usage}`);
  const first = run('eta_backtest', '--recording', 'none.jsonl', '--split', '7', '--split', '0.5', '--walk-from', 'soon');
  assert.equal(first.status, 2);
  assert.equal(first.stderr, `eta_backtest: --walk-from is a date, YYYY-MM-DD\n\n${usage}`);
});
