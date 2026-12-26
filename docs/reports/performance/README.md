# Performance measurements

For a new comparison use the [benchmark guide](../../guides/performance.md).

## December 2026

Start with the [corrected comparison](comparison.md). Both sides were
measured on 24 December on the same Mac and the same version of the link.
The web's cold first visit to a card on simulated slow 4G took a median
of 4,822 ms on 3.12.2 and 2,722 ms on the performance branch.

| Question | Evidence |
| --- | --- |
| What changed on each client? | [Web](comparison.md#web) · [Android](comparison.md#android) · [iPhone](comparison.md#iphone) · [Mac](comparison.md#mac) |
| Did the deployed API change? | [Live measurements](comparison.md#live-after) |
| What did each API call cost in the harness? | [Per-route results](comparison.md#through-the-link-after) |
| What starts and ends a wait? | [Measurement definitions](method.md#the-paths) |
| How long did the runners take? | [Run breakdown](method.md#where-a-runs-time-goes) |

The [23 December baseline](baseline.md) is kept for reproducibility.
It overstates some waits because a handshake delayed traffic on other
connections. Use the remeasured 3.12.2 column in the comparison for deltas.

### Setup motion on Android

The frame after “Get started” draws both the welcome screen and setup.
On a debug build in the emulator it took about 150–200 ms, against 135 ms
before [the moves](../../../apps/android/README.md#setup-and-sheet-motion).
Composition took the same time. This was a one-off check outside the
comparison above.
