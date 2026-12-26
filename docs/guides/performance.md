# Measure a change

Compare the same action on the same machine before and after an edit.
The [runners](../../scripts/perf/) start their own stub and simulate network
delay. Production timings belong in [analytics](../operations/analytics.md).

## Pick a run

Run `pnpm install` at the repository root. Keep other builds off the machine.
For browser tests install `pnpm exec playwright install chromium-headless-shell`.
For the full client runs put the [map files](development.md#screenshots)
in `dev/map/`. Use a separate `--out` directory for each comparison.

```sh
node scripts/perf/api.mjs --only /api/me/next --profile wifi --out build/perf/before
node scripts/perf/report.mjs build/perf/before
```

Repeat with `--out build/perf/after` after changing the code. Omit `--only`
and `--profile` for a full API run. Run one client at a time. The default
stack starts on 8801, with links up to 8809. Set `PERF_PORT` to move the
stack or use a runner's own port options.

| Profile | Round trip | Down | Up |
| --- | --- | --- | --- |
| `wifi` | 20 ms | 30 Mbit/s | 15 Mbit/s |
| `slow4g` | 150 ms | 1.6 Mbit/s | 750 kbit/s |
| `none` (API only) | Direct to stub | — | — |

## Web and Mac

```sh
node scripts/perf/web.mjs --profile wifi --group firstRun --temp cold
node scripts/perf/mac.mjs --profile slow4g --group map
```

Omit the group and temperature for wider coverage. Keep the Mac awake
and unlocked. Compare cold with cold and warm with warm. A warm web run
has a service worker and a cache, a warm Mac run has a running process.

## Android

Use a wiped test emulator. The runner installs the benchmark APK, changes
permissions and location settings, and sets up a widget. **Use the benchmark
build** so requests cannot go to the live site.

```sh
(cd apps/android && ./gradlew :app:assembleStableDebug -Pbenchmark -PapiBase=http://localhost:8787)
node scripts/perf/android.mjs --agent-device "<command>" --serial <serial> --port 8840
```

Use the bound command from `device_open` and the emulator serial. If the
tool permits installation from a different folder, pass that folder as
`--install-from`. The runner needs the next port too. Use `--unit` or
`--profile` for a subset. A full run can take 55 minutes. Exit 3 means
the time budget expired. Resume with the same command and APK, or use
`--again` to start over.

## iPhone

Use an empty test simulator on the Mac. Build after each change. The
runner sets up the simulator and removes the app at the end. Use the
bound command from `device_open` and `--udid` if several simulators are
running.

```sh
apps/ios/scripts/bench-build.sh
node scripts/perf/ios.mjs --agent-device "<command>" --profile wifi
```

Narrow a run with `--group` and `--temp`. To resume use the same commit
and build. `--report` reads saved runs. `--again` restarts measurement.

## Interpret a result

- Compare request counts and bytes first. For latency use the median and
  p90 from at least ten runs. Keep the network profile, location fix,
  process state and path identical.
- A `NOT MEASURED` path is missing evidence. Check the runner's reason
  and retry. A local connection stall can affect several paths at once.
  The [canary](../../scripts/perf/canary.mjs) marks overlapping samples
  for [retakes](../../scripts/perf/runs.mjs).
- The stub uses in-memory D1, fake feeds and local clocks. The host CPU
  and software WebGL can dominate results. Don't quote these times as
  phone performance. Compare live Worker waits separately.
- Check the [measurement definitions](../reports/performance/method.md)
  for path IDs, clocks, stall handling and selection flags. The
  [results archive](../reports/performance/README.md) records the machines,
  revisions and caveats for earlier runs.
