# Changing a client

The Worker chooses the trip and writes the card. All four clients display
[`/api/me/next`](../internals/answers.md). A countdown advances on the
client, using the server's time. Put a new travel decision in the Worker
so a student gets the same advice on every screen.

| Build and test | Main surfaces | Map |
| --- | --- | --- |
| [Website](../../apps/web/README.md) | Installable web app, account page and public pages | MapLibre GL JS, service worker |
| [Android](../../apps/android/README.md) | Compose app, Glance widgets and live notification | maplibre-compose |
| [iPhone and Apple Watch](../../apps/ios/README.md) | SwiftUI app, widgets, Live Activity, watch app and complications | MapLibre Native on iPhone |
| [Mac](../../apps/macos/README.md) | Menu bar answer, popover and separate windows | MapLibre Native in its own window |

## Keep the same interaction

Check the other clients first. On the web and phones, **Now** shows the
answer and Today. **Buses** shows nearby arrivals, pinned stops and
services. It owns the stop and service pages, including ones opened from another tab. **Map**
shows live buses. **Settings** edits the same profile as the account page.

Group a control with what it changes. Make the action clear before anyone
taps or hovers. Add supporting words only when they affect the choice, such
as what a reminder shares or when it arrives. Keep privacy details in the
privacy policy. Follow [window sizes](window-sizes.md) for the panes and
each platform's navigation. See [motion](motion.md) for setup and map
transitions.

## Keep the answer current

- Ask for the card with the place already known when someone is waiting.
  See [ADR 0033](../adr/0033-card-asked-with-the-place-known-now.md)
  before changing the order of location, card and day requests.
- Keep the plan separate from a search or a favourite. After a restart,
  check the Singapore date and freshness before showing a countdown.
  Offline, use the saved day plan and the cases in
  [offline-day.json](../../fixtures/offline-day.json).
- Test replies out of order, including an unpairing or account switch during
  a request. A late reply must neither overwrite a newer answer nor put
  another person's data back on disk. A write whose reply was lost may
  already have succeeded. See [accounts](../internals/accounts.md).
- Keep foreground polling tied to the visible screen. Check
  [feed limits](../operations/feed-limits.md) before changing a refresh.
  Native maps read the whole street archive from disk because a failed
  streamed range can break the style. Keep routes and stops usable while
  the file downloads. See [the map](../internals/map.md).

## Write both languages together

Use short British English and Simplified Chinese. Follow the
[glossary](../GLOSSARY.md) across clients, keep place and service names
such as KR MRT and D2 in English, and leave a space between Chinese and
Latin letters or digits. Change a term everywhere it appears.

| Client | Add the phrase | Add the translation |
| --- | --- | --- |
| Web | `t('English {0}', value)` | [zh.js](../../apps/web/public/assets/zh.js) |
| Android | [strings.xml](../../apps/android/app/src/main/res/values/strings.xml) | [values-zh](../../apps/android/app/src/main/res/values-zh/strings.xml) |
| iPhone and watch | `L("English %@", value)` | [Table for that screen](../../apps/ios/Support/zh-Hans.lproj) |
| Mac | `L("English %@", value)` | [Localizable.strings](../../apps/macos/Support/zh-Hans.lproj/Localizable.strings) |

Check [shared fixtures and client tests](testing.md) and look at
[screenshots against the stub](development.md) with and without data,
selected and unselected, in light and dark.
