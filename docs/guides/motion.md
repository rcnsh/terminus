# How screens move

Keep setup in sync across the web, Android and iPhone. When changing a
transition, compare all three implementations. The Mac uses a separate,
stationary setup window.

| Client | Timing and curves | Tests |
| --- | --- | --- |
| [Web](../../apps/web/README.md#setup-and-sheet-motion) | [Helpers](../../apps/web/public/assets/motion.js) · [Setup](../../apps/web/public/account/onboarding.js) · [Now](../../apps/web/public/app/app.js) | [Setup](../../apps/web/test/web-start.test.js) · [Arrival](../../apps/web/test/web-arrival.test.js) |
| [Android](../../apps/android/README.md#setup-and-sheet-motion) | [SetupMotion](../../apps/android/app/src/main/java/sh/rcn/terminus/ui/SetupMotion.kt) · [Moves](../../apps/android/app/src/main/java/sh/rcn/terminus/ui/Moves.kt) | [SetupMotionTest](../../apps/android/app/src/test/java/sh/rcn/terminus/ui/SetupMotionTest.kt) |
| [iPhone](../../apps/ios/README.md#setup-motion) | [Motion](../../apps/ios/Sources/App/UI/Motion.swift) | [MotionTests](../../apps/ios/Tests/MotionTests.swift) |

## Setup and pairing

- **Welcome.** Draw setup over the departing welcome screen. Keep the
  background continuous so the change never flashes a blank page.
- **Changing steps.** Reverse direction on Back. Keep the buttons in place
  while the content moves. Ignore step button taps for 300 ms after a
  change so a double tap cannot skip a step. Other controls stay live.
- **Finishing.** Block a second submission immediately. Only dim setup
  and show “Starting…” after 150 ms to avoid a flash on fast replies.
- **Errors.** On phones, let a welcome error expand upwards to keep buttons
  under the rider’s finger. Submit the same invalid code twice and check
  that the screen reader announces it both times.

## First look at Now

Play the entrance only after setup or pairing. An ordinary launch stays
still. Show the card as soon as it’s ready. If the skeleton is already
visible, fade it into the card. Never delay a reply to finish an animation.

## The map’s sheet

Keep the sheet open when switching between a stop and a bus. The iPhone
cross-fades the content. Android and the web replace it in place.

On phones, move the rows together as the height changes. On Android,
adjust the scroll position with them. Fade rows the rider collapses,
but remove rows dropped by a live update immediately.

Dismiss the whole sheet, including the part behind the tab bar.
An outgoing sheet must ignore input and disappear from screen readers
as soon as dismissal starts.

## Check a change

Try Back mid-transition, double-tap Continue and change the selected stop
while the sheet closes. Repeat with reduced motion. Setup cuts directly
on the web and Android and may cross-fade on iPhone. On phones, pressing
a control should no longer shrink it. Use the [iPhone debug options](development.md#run-a-client)
to slow down a recording. `agent-device record` saves to the current
folder, and its iPhone videos can drop time around a launch, so judge
timing from logged frame times. On Android halve the emulator's
resolution before recording.
