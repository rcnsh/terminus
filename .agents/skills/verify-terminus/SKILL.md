---
name: verify-terminus
description: Verify a terminus change or investigate a regression across the Worker, web, Android, Apple apps, widgets, data and release tooling. Use before handing off behaviour changes, including UI and cross-device work.
---

# Verify a terminus change

Start at the repo root. Read AGENTS.md and the relevant guides in docs/README.md. Name the rider action, expected result and side effect before testing. Follow each affected entry point in [the feature map](features.md), including other clients that read the same response. Choose the smallest checks that could disprove the claim.

## Run a real journey

Use the pinned pnpm and Node from docs/guides/testing.md. Install dependencies in a fresh checkout. If Chromium is missing, run `pnpm exec playwright install chromium-headless-shell`.

```sh
node .agents/skills/verify-terminus/scripts/journey.mjs
WIDTH=1000 SCHEME=dark node .agents/skills/verify-terminus/scripts/journey.mjs
```

This launches an isolated loopback stub, checks the new feed counters, signs in the seeded rider and drives Chromium. It checks Now and Today while comparing buses, the unchanged plan on reload, the refreshed list, a chosen bus that survives a reload, the way back to the recommended one, Nearby without location, D2 in Buses and Map, and Settings → Timetable. It blocks service workers, off-origin browser requests and the stub’s upstream fetch fallback. It closes its browser and stub. Read the eight PNGs and journey.json in the printed temporary directory. Copy evidence you need to keep to ignored dev/ before temporary files expire. Missing street tiles are separate from routes and stops.

## Drive a different path

Use docs/guides/development.md for scenario and device controls. For a manual web or API session choose a free port, then run in a dedicated terminal:

```sh
STUB_HOST=127.0.0.1 PORT=8790 STUB_TLS='' node --import 'data:text/javascript,globalThis.fetch=async()=>{throw Error("External fetch blocked")}' apps/api/scripts/dev/dev-stub.mjs
```

Wait for the fake buses line with your port. Check `curl -fsS http://127.0.0.1:8790/__stub/feeds` against a fresh instance. In a fresh browser context block external requests and service workers, open `http://127.0.0.1:8790/__stub/session` and confirm GEA1000 at UTown. Use the page controls for the action. Stub endpoints only set up or inspect the scenario. For service worker changes allow the worker in a disposable profile and verify a second launch. Stop your own process with Ctrl-C and discard only that profile. The ordinary stub can send real pushes when Firebase is configured. Use test doubles for delivery.

## Finish

Run focused tests while working. For out-of-order replies, feed claims or Trip pushes see [verify-terminus-ordering](../verify-terminus-ordering/SKILL.md). Run `pnpm lint` and `pnpm check` after the last edit. Run applicable native checks separately. Report the observed result, artefact paths, failures and untested paths. Distinguish test doubles, simulators and actual devices. Never share session material, raw storage dumps or pairing codes. Keep this map in step with changed routes, selectors and fixtures.
