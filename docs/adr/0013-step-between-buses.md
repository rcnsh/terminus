# Show the next trip early and let the rider step between buses

`ENDS_EARLY_MIN` shows the next trip 30 minutes before an imported class ends.
A tutorial might finish at :50, but picking a number for each kind of
lesson would still be a guess. Showing the trip while the rider is
in the room gives them time to choose.

The server calculates “Earlier bus” and “Later bus” and keeps the choice
[for the trip that day](../internals/trips.md). Later can mean up to
20 minutes late for class or an hour after the best bus for other trips.

[Count steps](../operations/analytics.md) by direction and trip kind
without an account to judge the 30-minute choice. Keep them separate
from outcomes. Adding a kind would require rebuilding `trip_outcomes`.
