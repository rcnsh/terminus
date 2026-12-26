# How screens move

The welcome screen, setup and the first look at Now move as one sequence
on the iPhone, Android and the website. All three use the numbers below.
**Change one here and in all three clients.** The Mac sets up in its own
window and stays still.

| Client | Numbers and helpers | Tests | How it works |
| --- | --- | --- | --- |
| Web | [motion.js](../../apps/web/public/assets/motion.js), [onboarding.js](../../apps/web/public/account/onboarding.js), `arrive` in [app.js](../../apps/web/public/app/app.js) | [web-arrival](../../apps/web/test/web-arrival.test.js), [web-start](../../apps/web/test/web-start.test.js) | [Web](../../apps/web/README.md#setup-and-sheet-motion) |
| Android | [SetupMotion.kt](../../apps/android/app/src/main/java/sh/rcn/terminus/ui/SetupMotion.kt), [Moves.kt](../../apps/android/app/src/main/java/sh/rcn/terminus/ui/Moves.kt) | [SetupMotionTest](../../apps/android/app/src/test/java/sh/rcn/terminus/ui/SetupMotionTest.kt) | [Android](../../apps/android/README.md#setup-and-sheet-motion) |
| iPhone | [Motion.swift](../../apps/ios/Sources/App/UI/Motion.swift) | [MotionTests](../../apps/ios/Tests/MotionTests.swift) | [iPhone](../../apps/ios/README.md#setup-motion) |

## Rules

- **Nothing waits for motion.** Every control takes a tap while it moves.
- **A double tap must not skip a step.** A step's buttons take no tap for
  300 ms after the step changes. This is the only wait.
- **A short wait shows nothing.** Setup dims and says “Starting…” only once
  leaving has taken 150 ms. It takes no second tap meanwhile.
- **Only the first look at Now after setup or a sign-in moves in.** Opening
  the app has no entrance. A card that arrives while the skeleton is on
  screen fades in after it. One that arrives sooner appears at once.
- **Now shows whatever it would have shown**: the card, its skeleton while
  the card loads, or “No timetable yet”.

### Reduced motion

| Client | Setup and the first look at Now |
| --- | --- |
| iPhone | Every row cross-fades or cuts. Back and the button beside it change places at once. Nothing shrinks under a press. |
| Web | Cuts straight across |
| Android, with animations off | Cuts straight across. Nothing shrinks under a press. |

## Read the tables

Times are in milliseconds. Distances are in points, dp or CSS pixels.
A piece that **arrives** goes from clear to opaque while moving from the
given offset to its place. One that **leaves** does the reverse. In a list,
each piece starts later than the one before by the gap.

| Curve | `cubic-bezier` | Use |
| --- | --- | --- |
| out | `(0.23, 1, 0.32, 1)` | Arriving or leaving |
| in-out | `(0.77, 0, 0.175, 1)` | Moving while staying on screen |
| drawer | `(0.32, 0.72, 0, 1)` | The sky, the tab bar and the map's sheet |

## Welcome to setup

About 0.8 s. Draw both screens at once, setup over the welcome screen,
neither with a background of its own.

| Piece | Motion | Lasts | Starts | Curve |
| --- | --- | --- | --- | --- |
| Livery stripes | Each pulls back along its own slope to the leading edge, the lowest service stripe first and the accent line last | 360 | 0, gap 12 | in-out |
| App icon | Leaves, 40 towards the leading edge, shrinking to 0.95 | 180 | 0 | out |
| Language switch | Fades out | 140 | 0 | out |
| Name, tagline, badges, buttons | Leave as one, 48 towards the leading edge | 200 | 0 | out |
| Step line's track | Grows from its leading end | 460 | 180 | out |
| Step line's marker | Arrives, growing from 0.6 | 260 | 180 | out |
| Step line's other stops | Arrive, growing from 0.6 | 260 | 300, gap 80 | out |
| Step names | Fade in | 220 | 220, gap 80 | out |
| “Skip setup” | Fades in | 220 | 320 | out |
| The step's blocks (title, line under it, each group) | Arrive from 56 on the trailing side | 420 | 270, gap 45 | out |
| Bottom buttons | Arrive from 24 below | 380 | 320 | out |

### Welcome to sign-in or pairing, and back

The new page slides in over the old from the trailing edge while the old
moves 30% of the width the other way. It takes 420 on the drawer curve.
The iPhone uses the system's own push.

## Step to step

About 0.6 s. `d` is 1 going on and −1 going back.

| Piece | Motion | Lasts | Starts | Curve |
| --- | --- | --- | --- | --- |
| The old step | Leaves as one, 48 against `d` | 170 | 0 | out |
| The new step's blocks | Arrive from 72 on the side of `d` | 400 | 50, gap 45 | out |
| Step line's fill and marker | Travel to the new stop | 380 | 0 | in-out |
| A stop just passed | Takes the accent colour | 160 | 140 | ease |
| Step names | Change colour | 200 | 0 | ease |
| Bottom buttons | Stay in place. A changed label or look cross-fades. | 200 | 0 | ease |
| “Back” | Slides in from the leading edge, or out to it | 260 | 0 | out |

On the phones, sign-in’s form moves as one piece from email to code to
choice, by the first two rows with no gap. Its title cross-fades in 200.
An error arrives from 4 above in 200 and what is below moves with it.
So does a wrong pairing code.
On the welcome screen the error opens upwards instead, so the buttons
below it stay in place.
The same error can return while the last one is still leaving. A line
that comes back unchanged tells a screen reader nothing, so the iPhone
announces from the form around it and Android draws a new line.

### Inside a step

| Piece | Motion | Lasts | Curve |
| --- | --- | --- | --- |
| A pressed button, tile or chip | Shrinks to 0.97 | 140 | out |
| A chosen tile's fill and outline | Change | 180 | |
| A chosen tile's tick | Grows from 0.7 | 220 | out |
| What a choice adds under it (“Your stops”, the walk, each imported class) | Arrives from 10 below | 260, gap 45 | out |
| Tiles added by “All halls and colleges” | Arrive from 8 below | 220, gap 30 | out |
| A permission's “On” | Arrives, growing from 0.9 | 220 | out |

## Setup or a sign-in to Now

About 1.2 s.

| Piece | Motion | Lasts | Starts | Curve |
| --- | --- | --- | --- | --- |
| Setup | Leaves as one, 16 downwards | 200 | 0 | out |
| Now's sky, with its horizon | Comes down from above the window, by its own height | 560 | 0 | drawer |
| The sky's words (name, chips, each line of the head) | Arrive from 12 below | 320 | 260, gap 40 | out |
| The card's parts under the horizon | Arrive from 24 below | 380 | 320, gap 55 | out |
| Tab bar | Comes up from below the window; the iPhone's system bar fades in instead. A [navigation rail](window-sizes.md#navigation-and-rotation) on the web or Android comes from the leading edge. | 420 | 320 | drawer |
| The road's bus | Drives in from the leading edge, wheels turning on the phones | 800 | 420 | out |

## The map's sheet

On the web and Android it slides up in 280 and away in 200 on the drawer
curve. With reduced motion the web fades it in 150. A leaving sheet takes
no input and screen readers skip it.

On the iPhone a snappy spring opens and closes it in about 300. It leaves by
its whole height, so none of it stays behind the tab bar. Switching between
a bus and a stop keeps the sheet in place: the old content fades out in 90,
the new fades in over 210, and the height moves in 280 on the drawer curve.
With reduced motion the height changes at once. The web and Android replace
the content without a move.

## Inside the tabs

| Piece | Motion | Lasts | Curve | Clients |
| --- | --- | --- | --- | --- |
| Map sheet growing or shrinking | Height and rows move as one. On Android the scroll eases back with them. | 280 | drawer | iPhone, Android |
| “Stops ahead” closing | Rows fade where they are while the sheet's edge passes over them | 280 on the iPhone, 150 on Android | drawer on the iPhone, Compose's default on Android | iPhone, Android |
| “Show fewer” | The extra rows fade. A row that a live update removes goes at once. Android’s button fades out with them and back in as “Show more”. | 90, the button back in 150 after 60 | ease | iPhone, Android |
| Now's first card, with what follows it, when it replaces a skeleton that was on screen | The bars fade out in 90, then the card fades in | 210 | out | iPhone, Android |
| Now's horizon, moon and stars, when that first card's head has another height than the skeleton's | Move to the card's layout, and what is below moves with them. During the entrance a card that beats the skeleton does this too. | 280 | drawer | All |
| Now's card when a new place loads | Old words fade out in 90 and hold their place up to 150, new ones fade in | 210 | out | iPhone, Android |
| The parked shuttle, when that first card has a bus | Drives to the bus's place and blends to its colour while the stop's sign fades in | 260 | in-out | iPhone, Android |
| The road's bus, when another bus replaces it or its time is revised | Moves to its new place and blends to its colour | 260 | in-out | iPhone, Android |
| A row of Today and its Undo line | One fades out in 90, then the other fades in | 210 | out | iPhone, Android |
| Elsewhere closing | Field and results fade in 120 while the space closes | 220 | out | iPhone |
| The NUS note in a report | Arrives from 10 below on the iPhone, unfolds on Android. The form moves with it. | 260, away in 220 | out, away on Android with Compose's default | iPhone, Android |
| A class in Settings → Timetable, its stop picker and the form to add one | Unfold and fold. Results stay in the picker while it folds. The form scrolls into view once it is open. | 260, away in 220 | out for the picker and the form, Compose's default for the rest | Android |
| A stop's star | Fills, growing from 0.7. “Pinned” fades in 180 beside the code. | 220 | out | iPhone, Android |
| A switch's highlight on Stops | Slides to the chosen side. Android's pinned stops follow a swipe. | 180 | in-out | iPhone, Android |
| A bus moving on along a service's page | Its old gap closes as the new one opens | 260 | in-out | Android, iPhone |

## Check a change

On the iPhone, set `TERMINUS_SLOW=5` in a debug build to make setup's moves
five times as long, then record them and step through the frames.
See [the other debug variables](development.md#run-a-client).
Check both reduced motion and a double tap on every step.
