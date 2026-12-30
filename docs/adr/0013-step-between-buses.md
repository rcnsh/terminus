# Show the next trip early and let the rider compare buses

`ENDS_EARLY_MIN` shows the next trip 30 minutes before an imported class ends.
A tutorial might finish at :50, but picking a number for each kind of
lesson would still be a guess. Showing the trip while the rider is
in the room gives them time to choose.

The server sends [earlier and later options](../internals/trips.md#earlier-and-later)
with the recommendation. Comparing times must leave the recommended
journey and its alerts unchanged. Only an explicit choice changes the
plan and its alerts across devices. Later can mean up to
20 minutes late for class or an hour after the best bus for other trips.
