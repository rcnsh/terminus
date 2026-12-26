# Repository map

Follow the [request](../architecture.md) for a tour. This page points to
the entry points that cross directory boundaries.

## Worker

Paths below start in [apps/api/src](../../apps/api/src/). To find an
endpoint, search for its path in the router or account routes. The
[public API](https://terminus.run/docs) is generated from [OpenAPI](../../apps/api/src/openapi/).

| Change | Start in | Guide |
| --- | --- | --- |
| Route, HTTP headers or shared types | [index.ts](../../apps/api/src/index.ts), [http.ts](../../apps/api/src/http.ts), [types.ts](../../apps/api/src/types.ts) | [API](../../apps/api/README.md) |
| Identity, sessions, pairing or profile | [accounts/me.ts](../../apps/api/src/accounts/me.ts) | [Accounts](../internals/accounts.md) |
| Timetable import or class selection | [timetable](../../apps/api/src/timetable/) | [Timetable](../internals/timetable.md) |
| Next card, walking, transfers or times | [answer/next.ts](../../apps/api/src/answer/next.ts) | [Answers](../internals/answers.md) |
| Trip state and alarms | [answer/trip.ts](../../apps/api/src/answer/trip.ts), [push/tripdo.ts](../../apps/api/src/push/tripdo.ts) | [Trips](../internals/trips.md) · [Push](../internals/notifications.md) |
| Feed formats, caching or load | [feeds](../../apps/api/src/feeds/), [config.ts](../../apps/api/src/config.ts) | [Limits](../operations/feed-limits.md) · [Feed behaviour](../internals/feeds.md) |
| Bus tracks, timelapse or map files | [map](../../apps/api/src/map/) | [Map](../internals/map.md) |
| Cron, dashboard, incidents or timing | [ops](../../apps/api/src/ops/), [timing.ts](../../apps/api/src/timing.ts) | [Monitoring](../operations/monitoring.md) · [Analytics](../operations/analytics.md) |
| Website responses, downloads or mail | [site](../../apps/api/src/site/) | [Addresses](../operations/addresses.md) |

## Clients

| Client | Code | Tests |
| --- | --- | --- |
| [Web](../../apps/web/README.md) | [Pages and Preact modules](../../apps/web/public/) | [Node](../../apps/web/test/) |
| [Android](../../apps/android/README.md) | [Kotlin, Compose and Glance](../../apps/android/app/src/main/java/sh/rcn/terminus/) | [JVM](../../apps/android/app/src/test/) |
| [Mac](../../apps/macos/README.md) | [Swift package](../../apps/macos/Sources/Terminus/) | [Swift](../../apps/macos/Tests/) |
| [iPhone and Watch](../../apps/ios/README.md) | [App, widgets, notification service and watch](../../apps/ios/Sources/) | [Unit](../../apps/ios/Tests/) · [UI](../../apps/ios/UITests/) |

The clients share [answer and setup fixtures](../../fixtures/README.md).
See [testing](testing.md) before updating them.

## Data, builds and automation

- [Campus data](../../apps/api/data/) is rebuilt by [data scripts](../../apps/api/scripts/data/)
  and the [weekly workflow](../../.github/workflows/scrape.yml).
  Review the [data policy](../adr/0019-campus-data-only-what-is-certain.md).
- [Dev tools](../../apps/api/scripts/dev/) run the [local site](development.md).
  [Performance scripts](../../scripts/perf/) measure [user waits](performance.md).
- [Migrations](../../apps/api/migrations/) run at [deploy](../operations/deployment.md).
  [Release scripts](../../scripts/release/) publish [app builds](../operations/releases.md).
  [Vendor scripts](../../scripts/vendor/) own third-party copies and hashes.
- [CI workflows](../../.github/workflows/) check the Worker, website, data
  and native clients. [README artwork](../readme/) and [posters](../../marketing/posters/README.md)
  have their own sources.

## A file both Apple apps compile

The Mac compiles selected iPhone files through [symbolic links](../adr/0039-mac-compiles-iphone-files-through-links.md).
Edit the originals in `apps/ios/Sources`. An editor saving through the link
can replace it with a copy. List links with `git ls-files -s apps/macos/Sources | grep '^120000'`.

1. Diff the files. Account for every difference in the commit. Extract
   shared code into a whole file. Put it under `Sources/Shared` if it
   also belongs in extensions and Watch, or `Sources/App` for the phone app.
2. Pass differences in presentation as arguments and test the Mac values.
   Group platform APIs under `#if os(macOS)`. Keep Mac-only extensions in
   a differently named file. Avoid `#filePath` and names unavailable to one
   target. Use `AppData.settings` on Mac. Translate strings in both apps.
3. Replace the Mac copy with a relative link of the same name.

   ```sh
   cd apps/macos/Sources/Terminus
   git rm X.swift
   ln -s ../../../ios/Sources/<folder>/X.swift X.swift
   git add X.swift
   git ls-files -s X.swift
   ```

4. Check mode `120000`. Keep each app's tests. Run both apps' unit tests
   and release builds, including widgets and Watch, and `pnpm test` for
   [the link checks](../../apps/api/test/shared-swift.test.js).
