# Decode Apple answers leniently and use the server clock

The Worker changes faster than installed apps. An unexpected number such
as a walk of 95.5 seconds once made a whole answer look offline. Both apps
now use [shared decoding helpers](../../apps/ios/Sources/Shared/Lenient.swift)
with their own answer types.

## What to keep

Drop a bad list element, round a fractional integer and ignore an unreadable
optional field. Keep the few fields essential to a screen mandatory.
[Golden tests](../guides/testing.md#api-tests-and-shared-answers) check
every expected part so a broken decoder cannot silently lose data.

- **iPhone.** An unknown card kind falls back to a trip. If a bus was
  present but unreadable, discard the journey. A missing bus would turn it
  into a walk. Keep raw answer bytes for feedback.
- **Mac.** An unknown quality is never shown as live; an unknown phase gives
  no reminder. Discard replies and in-progress setup edits belonging to a
  previous session.
- **Profiles.** Preserve unknown JSON fields across saves. On a conflicting
  edit reread the profile and reapply the change to the intended item,
  even when a class has moved in the list.

## Which clock to use

Use `Date` from `no-store` responses. Cached replies carry an old time.
Ignore offsets under three seconds. The iPhone compares with the request
midpoint and allows half a second for the header's rounding. Shift widget
and Live Activity timer ranges together, keeping the end at or after the start.
Display Singapore time in the rider's clock format, even if the device
uses another time zone.

Strict decoding with a version check would still fail on an independently
updated field. Trusting the device clock would move every leave-by on a
device with incorrect time.
