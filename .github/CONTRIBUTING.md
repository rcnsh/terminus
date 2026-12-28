# Contributing to terminus

You can test a trip from PGP to UTown on your own machine. The local
server runs the real Worker with fake buses and a test account. You
don’t need feed keys or a NUS account.

## Run the site locally

Use Node 24, Python 3 and the pnpm version in [package.json](../package.json).
Run these commands from the repository root.

```sh
pnpm install
node apps/api/scripts/dev/dev-stub.mjs
```

Open [localhost:8787](http://localhost:8787) and sign in as `you@u.nus.edu`
with the code printed in your terminal. The **Now** tab shows when to leave
for class. To try a tighter connection, [move the class earlier](../docs/guides/development.md#inspect-a-trip-or-change-the-clock).

## Make a change

Create a branch from `main`, forking the repository first if you don’t have
write access. Use the [repository map](../docs/guides/repo-map.md) to find
the code and the [project rules](../AGENTS.md) to see what to read first.

| If you change… | Include in your pull request |
| --- | --- |
| The API | A test that you’ve seen fail without the fix |
| A screen | Screenshots of the affected states in light and dark mode |
| Text a rider sees | [English and Simplified Chinese](../docs/guides/clients.md#write-both-languages-together) |

### Working with bus feeds

Read the [feed limits](../docs/operations/feed-limits.md) before changing
any call to NUS or LTA. Measure requests on the local server. Keep requests
behind the edge cache and feed gate. Never lower the limits, add pollers,
fetch in bulk or scan for endpoints.

Use only the public guest token for NUS, never NUSNET credentials.
Keep secrets in `apps/api/.dev.vars` and captured traffic in `dev/`.
Never commit either.

## Send a pull request

Run `pnpm format` before committing and `pnpm format:kotlin` if you edited
Kotlin. After your last edit, run `pnpm lint` and `pnpm check`, plus the
[native checks](../docs/guides/testing.md#native-checks) for any apps you changed.

Commit under your own name. Use [Conventional Commits](../AGENTS.md#git-and-github)
for both commits and the pull request title. The title becomes the commit
on `main` when we squash and merge. For example, `fix(map): make stops easier to tap on a phone`.

Open one pull request per change against `main`. Explain what changed and
how you tested it, then check that CI passes. The maintainer handles
version bumps, releases and deployment after merge.
