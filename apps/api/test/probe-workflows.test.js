import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

const workflow = (name) => readFileSync(new URL(`../../../.github/workflows/${name}.yml`, import.meta.url), 'utf8');
const probe = (name) => readFileSync(new URL(`../scripts/probes/${name}`, import.meta.url), 'utf8');

const stepOf = (yml) =>
  yml
    .split('        run: |\n')
    .at(-1)
    .replace(/^ {10}/gm, '');

for (const name of ['probe-buses', 'probe-arrivals']) {
  test(`${name} prints the trace and fails when the probe gives up, with or without a trace`, () => {
    for (const readings of [true, false]) {
      const dir = mkdtempSync(join(tmpdir(), 'probe-'));
      try {
        const script = `${name.replace('-', '_')}.py`;
        const python = `#!/bin/bash\nif [ "$1" = ${script} ]; then ${readings ? 'echo reading > trace.jsonl; ' : ''}exit 3; fi\ncat\n`;
        writeFileSync(join(dir, 'python3'), python, { mode: 0o755 });
        writeFileSync(join(dir, 'step.sh'), stepOf(workflow(name)));
        const summary = join(dir, 'summary.md');
        const { status, stdout } = spawnSync('bash', ['-e', 'step.sh'], {
          cwd: dir,
          encoding: 'utf8',
          env: {
            PATH: `${dir}${delimiter}${process.env.PATH}`,
            GITHUB_STEP_SUMMARY: summary,
            MINUTES: '3',
            EVERY: '5',
            SERVICES: 'A1',
            STOPS: 'COM3',
            TRACE: 'true',
          },
        });
        assert.equal(status, 3);
        assert.equal(stdout, readings ? '--- trace ---\nreading\n--- end trace ---\n' : '');
        assert.ok(existsSync(summary));
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });
}

test('each recording workflow outlasts the longest run its script accepts, and says how long that is', () => {
  for (const [name, script, cap] of [
    ['probe-buses', 'probe_buses.py', /^MAX_MINUTES = ([\d.]+)$/m],
    ['probe-arrivals', 'probe_arrivals.py', /^MAX_MINUTES = ([\d.]+)$/m],
    ['record-buses', 'record_buses.mjs', /MINUTES <= (\d+)\)/],
  ]) {
    const most = Number(probe(script).match(cap)[1]);
    const yml = workflow(name);
    const limit = Number(yml.match(/timeout-minutes: (\d+)/)[1]);
    assert.ok(limit >= most + 5, `${name}: ${limit} minutes for a run of ${most}`);
    assert.match(yml, new RegExp(`description: "How long to (poll|record) \\(at most ${most}\\)"`), name);
  }
});
