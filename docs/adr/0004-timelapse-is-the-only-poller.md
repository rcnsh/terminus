# Keep one scheduled feed poller

Measuring how often buses run needs positions even when nobody has the
map open. A few representative days are enough, so recording is off
except on days the operator names.
The [timelapse recorder](../internals/map.md) is the sole exception for
scheduled polling (9abc5663, 3f77f09e). It shares the map’s cache and
breaker and reads only live shuttle positions. The health checks and
Trip wakes have separate, fixed budgets.

Keep the [limits and kill switch](../operations/feed-limits.md#the-timelapse-recorder-the-one-poller).
A new poller, faster rate or wider hours would require a new decision.
