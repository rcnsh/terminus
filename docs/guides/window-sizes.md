# Window sizes

Use the live window size in CSS pixels, dp or points. A fold, rotation,
Split View or Stage Manager can change it while a page is open. Keep the
page, selection and scroll position through the change. The Mac popover
stays phone-sized. See [ADR 0015](../adr/0015-window-sizes.md).

| Width | Layout | What changes |
| --- | --- | --- |
| Under 600 | Narrow | Phone layout |
| 600–799 | Medium | Centre the phone layout in 560 including gutters. Keep the sky edge to edge. |
| 800 and up | Wide | Two panes on Now, Stops and Settings |

Text, controls and touch targets keep their sizes. From 600, centre
sheets and dialogs at up to 560 wide. Welcome, setup, pairing and sign-in
use that column at every width. The map sheet has its own threshold.

## Navigation and rotation

| Client | Navigation | Rotation |
| --- | --- | --- |
| [Web](../../apps/web/public/app/app.css) | Bottom bar, then a left rail with icons above labels from 800 | The browser can turn at any size |
| [Android](../../apps/android/app/src/main/java/sh/rcn/terminus/ui/Widths.kt) | Bottom bar, then Material NavigationRail from 600 | Portrait below 600 on the short side. Android 16 can ignore locks on larger screens. |
| [iPhone](../../apps/ios/Sources/App/UI/WindowWidth.swift) | System TabView, including the iPad tab bar or sidebar and Duo rail | Portrait below 460 on the short side. Both Duo panels can turn. |

Device identity matters only for words such as “this tablet”. Android
checks for a narrowest width of at least 600 dp and no hinge once.
Opening a foldable leaves it a phone.

## Wide screens

### Now

Centre the wordmark, notices, chips, search and answer heading in up to
1040. Keep the sky, town, road and bus full width. Search stays at the
trailing end of the chips at every width.

Below the horizon, put the steps and buttons on the left and Today and
the footer on the right. Today stays when another chip is selected.
With no day to show, centre all the words and the card together in 560.
Keep the initial layout steady while the two replies arrive.

### Nearby and Stops

Nearby stays in a 560 column under a full-width sky. Opening a stop or
service there, on Now or in the map list goes to Stops
([ADR 0017](../adr/0017-nearby-tab.md)).

Stops keeps search, pinned stops and services in a leading pane 360 wide.
Search results replace that list. A hairline separates it from the detail
pane, whose content uses the 560 column. Centre “Choose a stop or a
service.” in muted ink until something opens. Further pages push inside
the detail pane with their own Back action.

### Settings

Use the same split as Stops. Open Your trips by default so the first
screen doesn't lead with Sign out. Put each row's value under its name.
Keep deeper pages in the detail pane.

In both lists, mark the open row or pinned card as selected for screen
readers. Give it rounded corners and about 12% accent fill alone.

### Map

Fill the window. Below 700 the sheet spans the bottom. From 700, even
at medium width, float a 360-wide sheet in the bottom left with all
corners rounded. Limit its height to the space under the pills. Allow
for the sheet in the camera, buttons and attribution.

## Sky and short windows

Align Now's wordmark with the large titles on Nearby, Stops and Settings.
Those three tabs share a slim sky ending on low hills, with the moon beside
the title at night. Stops search sits below the hills on the page colour.
Stop and service pages keep their taller sky. In a split view, extend the
list band to meet the detail horizon. Only the detail draws moon and stars.

A browser tab can't draw behind the status bar as the apps do. Below 800
wide and from 500 tall, the web adds 32 of sky above every header
(`--sky-lift`) so titles don't sit against the browser's top edge.

**Under 500 tall**, compact the header independently of width. A 900 × 412
window still has two panes. Keep normal scrolling and type sizes.

- Now keeps 52 of hills, moon and stars. Omit the road, bus, sign and town.
  The card's arrival line carries the same information.
- Move the wordmark to the start of the chips row. Put notices under
  the card, after Go later, in the card's column.
- End other sky bands just below the words, still level across panes.
  Keep a moon beside a title and omit one that needs a line of its own.

## Check the result

Use [the dev stub and screenshots](development.md) in light and dark.
Check both sides of each threshold, especially at 700 and 500 tall.
Resize with a detail open and rotate after dismissing search.

| Client | Narrow | Medium | Wide | Short |
| --- | --- | --- | --- | --- |
| iPhone | 17 or 18 Pro | iPad Split View or mini portrait (744) | iPad Pro 11-inch landscape (1210), Duo open (867) | Duo tent |
| Android | Pixel phone | Open foldable or tablet split screen | Pixel Tablet portrait (800) and landscape (1280) | Split screen or 915 × 412 dp |
| Web | `--width 390` | `--width 700` | `--width 1280` | `--width 844 --height 390` |

The iPad examples use the iOS 27.0 runtime. Duo needs 27.1 and supports
`agent-device fold`. See [iPhone safe areas](../../apps/ios/README.md#safe-areas-and-rotation),
[WindowWidthTests](../../apps/ios/Tests/WindowWidthTests.swift) and
[WidthsTest](../../apps/android/app/src/test/java/sh/rcn/terminus/ui/WidthsTest.kt).
