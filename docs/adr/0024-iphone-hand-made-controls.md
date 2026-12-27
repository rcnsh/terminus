# When iPhone needs a custom control

Prefer SwiftUI's standard controls. Keep an exception only while the
system control loses an interaction, readability or accessibility.

| Case | Why the default falls short | Keep this behaviour |
| --- | --- | --- |
| Pull to refresh | A spinner leaves a grey gap above the sky. | `PullHook` uses a drag begun at the top, restores the scroll offset and stretches the sky. Use `.refreshable` with VoiceOver. |
| Map details | A presented sheet blocks the map or moves when selecting another bus. | `SheetFrame` floats over the live map, keeps its footer visible and replaces the selection in place. An old dismissal cannot close a new sheet. |
| Stop names | A segmented picker truncates long names. | Allow two lines in `Sides`. Keep one in `PinSegments` and scroll sideways when the names do not fit. Double both at accessibility text sizes. |
| Status bar | The sky can be dark in a light theme. | Ask the screen which contrast it needs. Fall back to the system outside the sky. |
| Navigation | Hiding the title for the sky disables the back swipe. | `SwipeBack` restores the interactive pop gesture. |

Keep gesture maths testable without SwiftUI (`PullTests` and `FlingTests`).
Before location and notification prompts, use a neutral “Continue” so the
user makes the choice in the system prompt.

[iPhone guide](../../apps/ios/README.md) · [Layout rules](../guides/window-sizes.md)
