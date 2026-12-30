# What proves the change?

Use the relevant rows together. Test names below are stems in apps/api/test or apps/web/test. For example, run `node --test apps/api/test/step.test.js apps/web/test/web-today-press.test.js`. Check a failure or boundary alongside the happy path.

| Entry point | Action and observation | Focused tests |
| --- | --- | --- |
| Welcome, Account, Pair, Settings → Devices | Start signed out, pair a second profile with a fresh stub code, try reusing it, then unpair with a reply pending. Check device count and that old data disappears on reload. Repeat with a full setup. | anon-setup, pair-codes, pairing, restore, unpairing, web-pair, web-late-sign-out |
| Account or Settings → Timetable | Import a stub module through a NUSMods share link and try DOWN1000. Check the replacement prompt with existing classes, preserved data on failure and the next teaching day. | nusmods, calendar, web-settings-forms, web-save-lost |
| Now → Next, favourite or search | Compare the visible stop, walk, service, transfer, fare and leave time to /api/me/next. Try no location and a fresh fix. Compare English and Chinese goldens and affected client decoders. | golden, journey, transfer, public, walk, web-journey, web-i18n |
| Now → Compare buses, Not going or Today row | Open the list, refresh and reopen, and check the plan is unchanged. Choose a bus, check Today and a second device follow it, check the card says it is your choice, then go back to the recommended one. On Android repeat with a keyboard: focus enters the list, stays in it and returns to Compare buses. Skip and undo, reopen, then take the client offline across Singapore midnight. | step, trip, trip-rows, web-today-press, web-old-card, web-old-today |
| Buses → Nearby, Pinned, Services or search | Compare permission denied and a simulated fix. Open a stop, pin it, follow a service and go Back. Check the board, opposite stop where available, selection and persistence. | nearby-row, web-nearby, web-buses, web-stops-back |
| Map → D2 → bus or stop | Compare the selected line, vehicle count and next stop to /api/buses and the Buses tab. Reopen without street tiles. Replay captured traces for movement. | campus, buses, map-r2, web-map, web-map-again |
| Settings → Favourites, Language and time, Appearance, Your data | Change one setting, reload and switch account during a save. Check local preferences separately from shared profile data. Use only disposable stub profiles. | profile, accounts, web-settings-language, web-theme, web-delete-account |
| Notifications, widget or complication | Advance the fake clock through due, a missed bus and expiry. Compare the fresh card with the retained copy and alarm. Check retry, unpair and stale data separately from device display. | push, push-failures, apns, webpush, push-calls |
| Public site, install, privacy, status, dashboard | Try signed out, sample data and STUB_ADMIN=empty. Check local links, language, offline shell upgrade and outage wording. Keep downloads and administrator actions local. | landing, shell, web-privacy, web-sw-worker, web-status, web-admin |

## Native surfaces

Read docs/guides/clients.md, window-sizes.md, the target README and docs/guides/testing.md. Set the stub address before first launch. Use the session’s device tools for interaction. Only use a disposable simulator or emulator. Capture changed states in both themes and languages at affected widths, including empty, selected, denied and offline states where applicable. Compare the actual native surface with the same seeded web journey.

- Android, from apps/android with Java 21, run `./gradlew :app:testStableDebugUnitTest --tests '*.AnswerTest' --tests '*.OfflineDayTest' --tests '*.LateCardTest' --tests '*.PushTest' --tests '*.WidgetFrameTest'`. Check the Glance widget and live notification with and without exact alarms.
- iPhone, from apps/ios, run `scripts/unit-tests.sh "$PHONE" LateAnswersTests WidgetSlotTests TodayAgeTests` with the leased simulator UDID. The script regenerates the project. Check WidgetKit timelines, Live Activity and the app separately. For Watch run the Terminus Watch Unit scheme from the testing guide. Check pairing through iPhone and expiry on the complication.
- Mac, from apps/macos, run `swift test --force-resolved-versions --filter 'everyGoldenAnswerDecodes|theGoldensAreFound|OfflineDayTests'`. Check the menu bar, popover and separate map window. Always set TERMINUS_API_BASE to the local stub when running the app. Shared Apple edits require both builds.

## Service and tooling

- Read docs/operations/feed-limits.md before any feed, alarm or scheduled work. Compare /__stub/feeds deltas per stop and service with identical actions on both versions. For Today include a day with three classes left as in web-feed-calls. Inspect back-off and stale expiry with feedgate, edgecache, feed-limits, cron-calls and timelapse-limits. Never run live probes for verification.
- For campus, timetable or recorder data use local fixtures and scrapers, data, setup-files, passings and timelapse tests. Compare stop order and coverage. For API contracts verify openapi and the example against the response. For D1 run deploy and the relevant copies-on or rows-on suites against local SQLite.
- For CI, release or performance work follow docs/guides/testing.md, docs/guides/performance.md and docs/operations/{deployment,releases}.md. Check affected workflow inputs, hashes, size budgets and version agreement with deploy, deploy-smoke, shared-swift and perf-harness as applicable. Use the same action, device and delay for timings. Release scripts publish. Verification alone never authorises a deploy, release, live migration or upload.
