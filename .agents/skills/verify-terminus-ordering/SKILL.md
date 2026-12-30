---
name: verify-terminus-ordering
description: Check races and event order in terminus Trip push bookkeeping, feed gate claims and web Now or Today cache reads. Use when changing these paths or investigating late results.
---

# Check event order

Read AGENTS.md and docs/operations/feed-limits.md. Work from the repo root with its Node and pnpm setup. These checks use the actual implementations with local test doubles. No phone, server or feed credentials are needed.

```sh
node .agents/skills/verify-terminus-ordering/scripts/orders.mjs web gate
node .agents/skills/verify-terminus-ordering/scripts/orders.mjs trip
.agents/skills/verify-terminus-ordering/scripts/model.sh
```

Choose relevant commands. The Node runner appends a test in memory to each named fixture suite to reuse its private helpers. It runs only that new test. Require a named Bounded test result per target. Missing helpers, timeouts or zero tests are inconclusive. Run the original suites independently per docs/guides/testing.md.

## What each check covers

Last matched to 2a8825f4f19eebeaf66616ee545f8d25fb690b60. Compare the relevant paths against that commit and inspect uncommitted edits before relying on these bounds.

- **web** uses apps/web/test/web-now.test.js and apps/web/public/app/now.js (keepNow, drawDay, kept). A saved copy must never replace a live card or list. Check all six orders of live card, live list and cache, on narrow and wide screens with a card hit or miss. The list copy is always present. Excludes new destinations and account switches.
- **gate** uses apps/api/test/feedgate.test.js and apps/api/src/feeds/feedgate.ts (FeedGate.fetch). Only the latest claim can publish. Three successive claims at window boundaries on one key, all six completion orders, eight success or failure combinations, two window lengths. Check the retained result one millisecond before expiry. This stresses delayed writes, including synthetic delays beyond upstream timeout. Excludes cache, transport, outages and production scheduling.
- **trip** uses apps/api/test/push.test.js, apps/api/src/answer/rider.ts (nudgeOthers) and apps/api/src/push/tripdo.ts (Trip.wake and update). One due wake is sending when another device skips that trip two seconds later. The following trip stays idle through the next alarm, 30 seconds after the wake. Check all six orders of two successful fake FCM acceptances and their subsequent notes. Each acknowledgement runs through storage before the next event. No retries, other sessions receiving pushes, provider delivery guarantees, APNs or phone rendering are modelled.

## Read a Trip failure

The proposed checks are that the stored timestamp never moves backwards after the skip settles, and that the last accepted phase after the next alarm agrees with the new plan. At the sync commit both Trip commands pass. A wake that finds the rider's choices changed after its send records that it is unsure, and the next alarm sends the current card again. Refusing the stale note alone is not enough: the newer note would suppress the correction when the older push reached the provider last. Do not infer what a phone displayed. Check its refresh path separately.

[TripPush.tla](TripPush.tla) starts with both sends in flight. AcceptDue and AcceptIdle correspond to the fake provider recording a request. WakeNote and StepNote represent the respective successful writes. StepNote records the skip. The skip is newer, so its timestamp guard admits it, and WakeNote never replaces it. The trip was skipped before the wake's send ended, so WakeNote always leaves the note unsure. NextAlarm summarises a subsequent uninterrupted successful wake. The model runner uses Java and TLC 1.8.0, downloads the checksum-pinned official jar to scratch or accepts an absolute TLA2TOOLS path, then checks both invariants separately. Read the raw TLC trace and warnings. Use pstack /statechart too where available. A tool error is different from an invariant violation.

Replay each failing trace on the real implementation. Keep the observed order, saved note and phases after the alarm. If the model and replay disagree, check the assumptions before proposing a fix. After changes, demonstrate a failure on a scratch variant (remove the cache or claim guard, or let the older write win), then rerun clean. Update bounds and sync commit only after rechecking the correspondence. A green model covers just the named scenarios.
