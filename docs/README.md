# Maintaining terminus

**New here?** [Run the local site](guides/development.md) and sign in as
`you@u.nus.edu`. Look at the trip to UTown, then [follow its path through
the Worker](architecture.md). You can do both without a feed key.

## Change something

| I want to… | Start here |
| --- | --- |
| Find the code and its tests | [Repository map](guides/repo-map.md) · [Glossary](GLOSSARY.md) |
| Reproduce a journey or take screenshots | [Dev stub and devices](guides/development.md) |
| Change how a screen works | [Shared behaviour](guides/clients.md) · [Window sizes](guides/window-sizes.md) · [Motion](guides/motion.md) |
| Build a client | [Web](../apps/web/README.md) · [Android](../apps/android/README.md) · [Mac](../apps/macos/README.md) · [iPhone and Watch](../apps/ios/README.md) |
| Work on the API | [Worker](../apps/api/README.md) · [Endpoints and examples](https://terminus.run/docs) |
| Check a change | [Testing](guides/testing.md) · [Measuring performance](guides/performance.md) |
| Send a change | [Contributing](../.github/CONTRIBUTING.md) · [Project rules](../CLAUDE.md) |

## Understand a journey

1. [Accounts](internals/accounts.md) explains how a device gets a profile.
2. [Timetable](internals/timetable.md) picks the next destination for that day.
3. [Answers](internals/answers.md) compares walking and riding using
   [feed data](internals/feeds.md). The [map](internals/map.md) places live buses on their lines.
4. [Trips](internals/trips.md) keeps the rider's plan as time passes.
   [Notifications](internals/notifications.md) gets changes to their devices.

[Architecture decisions](adr/README.md) explain the trade-offs behind these choices.

## Run the service

| Task | Guide |
| --- | --- |
| Change a feed call, scheduled job or alarm | [Read the feed limits first](operations/feed-limits.md) |
| Set up a site or change its settings | [Configuration](operations/configuration.md) · [Domains and links](operations/addresses.md) |
| Investigate an outage or slow request | [Monitoring](operations/monitoring.md) · [Analytics queries](operations/analytics.md) |
| Deploy a Worker, migrate D1 or roll back | [Deployment](operations/deployment.md) |
| Choose a version, cut a beta or publish apps | [Releases](operations/releases.md) · [Release highlights](RELEASE_NOTES.md) |

## Check the evidence

- [Observed feed behaviour](reports/feed-observations.md) documents what the upstream services actually return.
- [Arrival-time model](internals/eta-model.md) explains the shadow predictions. [Backtest results](reports/eta-backtest.md) show how they compare with NUS.
- [Performance measurements](reports/performance/README.md) include the original baseline, the corrected comparison and the measured paths.
