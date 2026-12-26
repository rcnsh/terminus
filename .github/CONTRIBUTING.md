# Contributing

Thanks for helping. A few ground rules first, because this project talks to
NUS's bus feed on everyone's behalf:

- **Never commit keys or captured traffic.** `.dev.vars` and `dev/` are
  gitignored. The NUS feed keys and the LTA DataMall key are not part of
  this repository.
- **Don't add load on NUS.** Every rider's feed call goes through the edge cache
  and the feed gate, and those limits only ever rise. No new pollers, no bulk
  polling, no scanning for endpoints.
- **No NUSNET credentials,** ever. The feed uses a public guest token.

## Working on it

1. [Start the site with fake buses](../docs/guides/development.md).
2. Find the relevant [guide and client README](../docs/README.md).
   Read the [project rules](../CLAUDE.md) and [feed limits](../docs/operations/feed-limits.md).
3. Run `pnpm lint` and `pnpm check`. Follow [the testing guide](../docs/guides/testing.md)
   for formatting, CI and the platforms you touch.

## Sending a change

Work on a branch (from a fork if you don't have write access) and open a
pull request against `main`. Commit under your own name. Commit messages
follow [Conventional Commits](https://www.conventionalcommits.org), for
example `fix(map): make stops easier to tap on a phone`; CLAUDE.md lists the
types and scopes. PRs are squash-merged, so the PR title becomes the
commit on `main`: give it the same form. If an agent such as Claude Code
writes your commits, it follows [CLAUDE.md](../CLAUDE.md), which tells it to
use your git identity and never anyone else's.

## Before you open a PR

- CI passes for the affected platforms.
- Tests for API changes, checked to fail without the fix.
- Screenshots for UI changes, light and dark where it differs.
- Both languages for any new text.
- No version bumps or releases; I cut those with `scripts/release/release.sh`.
- Keep a PR to one change. Deploys happen after merge, by hand.
