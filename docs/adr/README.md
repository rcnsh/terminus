# Architecture decisions

Each record explains why a choice was made and what it costs.
For current behaviour, start with the [maintainer guides](../README.md).

Keep the number and filename stable. Link to a newer decision when it
changes an earlier one. For a new trade-off, state the decision first,
give the constraint and rejected alternative, then link the guide or test
that implements it. Add it to the relevant group here.

## Answers and campus data

- [0001 · Word the card in the Worker](0001-server-words-the-card.md)
- [0005 · Follow the rider’s plan](0005-trips-follow-the-plan.md)
- [0011 · Make paid buses opt-in](0011-public-buses-opt-in.md)
- [0013 · Leave class early and step between buses](0013-step-between-buses.md)
- [0019 · Publish only verified campus data](0019-campus-data-only-what-is-certain.md)
- [0032 · Copy the Trip object’s day to D1](0032-trip-day-copied-to-d1.md)
- [0033 · Ask for a card with the available location](0033-card-asked-with-the-place-known-now.md)
- [0035 · Reuse arrivals for later classes](0035-later-classes-from-a-kept-copy.md)

## Feeds and live buses

- [0002 · Display buses at stops or between them](0002-buses-shown-at-stops.md)
- [0003 · Limit each feed key across data centres](0003-one-feed-call-per-window.md)
- [0004 · Keep one scheduled poller](0004-timelapse-is-the-only-poller.md)

## Accounts and sign-in

- [0012 · Allow accounts without email](0012-anonymous-accounts.md)
- [0020 · Merge browser setup on sign-in](0020-browser-sign-in-folds-anonymous.md)
- [0034 · Remove the web sign-in challenge](0034-the-website-has-no-human-check.md)
- [0038 · Separate sign-in email allowances](0038-sign-in-emails-in-shares.md)
- [0040 · Make browser requests name their account](0040-browser-requests-name-their-account.md)
- [0041 · Hold no email addresses](0041-no-email-addresses.md)

## Screens and navigation

- [0014 · Separate pinned stops from nearby boards](0014-stops-tab-and-nearby.md)
- [0017 · Give Nearby its own tab](0017-nearby-tab.md)
- [0015 · Choose layout by window size](0015-window-sizes.md)
- [0022 · Use the sky to show time](0022-the-sky-shows-the-hour.md)

## Web

- [0009 · Serve web modules as written](0009-website-without-a-build-step.md)
- [0021 · Recover from failed module loads](0021-web-app-loading.md)
- [0030 · Open the installed web app from a complete shell](0030-kept-shell-first.md)
- [0037 · Preserve page caching with a Worker visit counter](0037-visit-counter-in-our-own-pages.md)

## Android

- [0023 · Refresh Android widgets with alarms](0023-android-refresh-on-alarms.md)
- [0031 · Use the Android platform HTTP engine](0031-android-platform-http-engine.md)

## Apple platforms

- [0010 · Store the Mac token in a private file](0010-mac-token-in-a-file.md)
- [0016 · Keep Watch independent after pairing](0016-apple-watch.md)
- [0024 · Choose custom iPhone controls sparingly](0024-iphone-hand-made-controls.md)
- [0025 · Draw iPhone widget timelines ahead](0025-iphone-widgets-draw-ahead.md)
- [0026 · Decode Apple answers leniently](0026-apple-apps-read-answers-leniently.md)
- [0027 · Keep the Mac app in the menu bar](0027-mac-menu-bar-app.md)
- [0039 · Share Apple source files through symlinks](0039-mac-compiles-iphone-files-through-links.md)

## Service and data storage

- [0006 · Give each site one address](0006-terminus-run-with-rcn-sh-backup.md)
- [0007 · Put API routes under /api](0007-api-under-api.md)
- [0008 · Keep migrations additive](0008-migrations-only-add.md)
- [0036 · Copy two KV settings to D1](0036-kv-settings-copied-to-d1.md)

## Repository and builds

- [0018 · Keep code free of comments](0018-no-comments.md)
- [0028 · Separate CI credentials from outside code](0028-ci-jobs-split-by-what-they-hold.md)
- [0029 · Pin third-party downloads](0029-outside-code-pinned-by-our-own-hashes.md)
