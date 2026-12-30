# Testing a change

Use Node 24 as in [CI](../../.github/workflows/js.yml) (22.19 or newer
works), Python 3 and the pnpm version in [package.json](../../package.json).
Run `pnpm install` at the root of a fresh checkout. The API and website
tests need neither live feeds nor keys.

## From the repository root

| Command | What it checks |
| --- | --- |
| `pnpm test` | [API](../../apps/api/test) and [website](../../apps/web/test) with Node's test runner |
| `pnpm check` | Those tests and TypeScript with `tsc --noEmit` |
| `pnpm lint` | Oxlint with warnings fatal and the [comment check](../../scripts/comments.mjs) |
| `pnpm format:check` | Oxfmt for JavaScript, TypeScript and JSON |

Run **`pnpm lint` and `pnpm check` after the last edit**. CI also parses
each public JavaScript file separately and checks that workerd can load
the Worker and that the deploy bundle fits. Reproduce those jobs with

```sh
find apps/web/public -name '*.js' -print0 | xargs -0 -n 1 node --check
(cd apps/api && pnpm exec cf deploy --dry-run && node scripts/deploy/bundle-size.mjs)
```

### While you work

Run the test files for what you changed, and save the full check for
after the last edit. Both packages' tests run by path from the root:

```sh
node --test apps/api/test/calendar.test.js apps/web/test/web-dom.test.js
```

Stopping `node --test` from outside leaves its child processes running.
Find them with `ps -Ao pid,pcpu,etime,command -r | rg 'node.*--test'`
and stop only your own.

To read a result another way, save the output once and search the file
instead of running the suite again.

Use `pnpm format`, `pnpm format:swift` and `pnpm format:kotlin`, or
`pnpm format:all` for all three. The [pre-commit hook](../../.lefthook.yml)
formats and re-stages JS, TS, JSON and Swift. Run ktfmt yourself because
Gradle takes too long for the hook. Keep HTML, CSS, htm templates and
`cloudflare.config.ts` laid out by hand. Page substitution, translation,
CSS tests and release scripts read their text.

## API tests and shared answers

For an API change, add a test and see it fail without the fix. Prefer real
campus data where possible. Node imports TypeScript directly and strips
types. Use `import type` and avoid enums, namespaces and parameter
properties. Account tests run the migrations against `node:sqlite`.
[Scraper tests](../../apps/api/test/scrapers.test.js) require `python3`.
Set `TERMINUS_SKIP_PYTHON=1` only to deliberately omit those checks.

[golden.test.js](../../apps/api/test/golden.test.js) compares whole
answers, including Chinese, against [fixtures/answers](../../fixtures/answers).
[Fixed headways](../../apps/api/test/_headways.mjs) keep a new measurement
from changing the expected answers. When a change is intentional, run

```sh
UPDATE_GOLDEN=1 pnpm test
git diff -- fixtures
rg -F 'Leave by ~09:36' apps
```

Review every changed answer. Substitute the old value in the search and
update the corresponding client assertions. Run each affected suite.
The clients also share [search rankings](../../fixtures/search.json) and
[offline plans](../../fixtures/offline-day.json).

## Website tests

Import [the loader](../../apps/web/test/_web.mjs) before calling
`await web('app/buses.js')`. A static import resolves before the hook can
map absolute browser paths. Render in [happy-dom](../../apps/web/test/_dom.mjs)
and compare nodes by identity. Printing the getters of a node in a failed
deep comparison can run forever.

Use [the fake clock](../../apps/web/test/_clock.mjs) for positive timeouts.
Advance it with `await pass(ms)` and let effects run with
`await drawn()` from [the app helpers](../../apps/web/test/_app.mjs).
Never wait for an app timer in real time. See the
[website guide](../../apps/web/README.md) for the shell and translation tests.

## Native checks

Run each block in the indicated app directory. Use the
[development stub](development.md) for screenshots. See
[releases](../operations/releases.md) for signing and distribution.

### [Android](../../apps/android/README.md) · Java 21

```sh
./gradlew :app:ktfmtCheck :app:lintStableDebug :app:testStableDebugUnitTest
./gradlew :app:assembleStableRelease :app:checkStableReleaseSize
./gradlew :app:assembleBetaRelease :app:checkBetaReleaseSize
```

Only release builds exercise R8 and resource shrinking. Each flavour has
its own CI job and arm64 APK budget (`largestApkKb`). Without a keystore
the APKs are unsigned. Gradle caches results by task inputs.

### [Mac](../../apps/macos/README.md) · macOS

```sh
../../scripts/format-swift.sh --check
swift build --force-resolved-versions && swift test --force-resolved-versions
swift build -c release --arch arm64 --force-resolved-versions
```

The format check covers every Swift file, including iPhone sources.
CI verifies the vendored MapLibre checksum and library dependencies.
Run `./test.sh` locally to split the tests over several processes.

### [iPhone and watch](../../apps/ios/README.md) · macOS

```sh
python3 -I scripts/strings.py --check
scripts/fetch-maplibre.sh
xcodegen generate
scripts/unit-tests.sh "$PHONE"
xcodebuild build -project terminus.xcodeproj -scheme Terminus -configuration Release -destination generic/platform=iOS CODE_SIGNING_ALLOWED=NO
xcodebuild test -project terminus.xcodeproj -scheme "Terminus Watch Unit" -destination "id=$WATCH" CODE_SIGN_IDENTITY=- DEVELOPMENT_TEAM=
```

Set `PHONE` and `WATCH` to simulator UDIDs. The phone script builds
**Terminus Unit**. The unsigned Release build includes the watch and
extensions. Simulator tests need ad hoc signing for keychain entitlements.
Run the UI suites separately and inspect their screenshots.

### When an Android or Apple job skips

[ci.yml](../../.github/workflows/ci.yml) calls
[js.yml](../../.github/workflows/js.yml), which always runs, and
[android.yml](../../.github/workflows/android.yml) and
[apple.yml](../../.github/workflows/apple.yml), whose Linux `changes` jobs
[look for a pass](../../.github/actions/passed/action.yml) with identical
inputs on main, the branch or an eligible pull request from this repository
([ADR 0028](../adr/0028-ci-jobs-split-by-what-they-hold.md)). On main,
Android counts only main's own passes, because only main's runs write the
Gradle cache. Add external inputs to the corresponding hash when a job
starts reading them, and for Android tests to the `Test` inputs in
[build.gradle.kts](../../apps/android/app/build.gradle.kts) too. Mac
already includes every Swift source outside `apps/ios` and the iPhone files it
links to. iPhone and Android include their whole trees apart from `store/`
and Markdown.
For [shared Swift files](repo-map.md), edit the source under
`apps/ios/Sources`, build and test both apps, then run
[shared-swift.test.js](../../apps/api/test/shared-swift.test.js) with `pnpm test`.
