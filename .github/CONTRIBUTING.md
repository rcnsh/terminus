# Contributing to terminus

You can test a trip from PGP to UTown on your own machine. The local
server runs the real Worker with fake buses and a test account. You
don’t need feed keys or a NUS account.

## Run the site locally

Use Node 24, Python 3 and the pnpm version in [package.json][].
Run these commands from the repository root.

```sh
pnpm install
node apps/api/scripts/dev/dev-stub.mjs
```

Open [localhost:8787](http://localhost:8787) and sign in as `you@u.nus.edu`
with the code printed in your terminal. The **Now** tab shows when to leave
for class. To try a tighter connection, [move the class earlier][].

## Make a change

Create a branch from `main`, forking the repository first if you don’t have
write access. Use the [repository map][] to find
the code and the [project rules][] to see what to read first.

| If you change… | Include in your pull request |
| --- | --- |
| The API | A test that you’ve seen fail without the fix |
| A screen | Screenshots of the affected states in light and dark mode |
| Text a rider sees | [English and Simplified Chinese][] |

### Working with bus feeds

Read the [feed limits][] before changing
any call to NUS or LTA. Measure requests on the local server. Keep requests
behind the edge cache and feed gate. Never lower the limits, add pollers,
fetch in bulk or scan for endpoints.

Use only the public guest token for NUS, never NUSNET credentials.
Keep secrets in `apps/api/.dev.vars` and captured traffic in `dev/`.
Never commit either.

## Send a pull request

Run `pnpm format` before committing and `pnpm format:kotlin` if you edited
Kotlin. After your last edit, run `pnpm lint` and `pnpm check`, plus the
[native checks][] for any apps you changed.

Commit under your own name. Use [Conventional Commits][]
for both commits and the pull request title. The title becomes the commit
on `main` when we squash and merge. For example, `fix(map): make stops easier to tap on a phone`.

Open one pull request per change against `main`. Explain what changed and
how you tested it, then check that CI passes. The maintainer handles
version bumps, releases and deployment after merge.

[package.json]: https://github.com/rcnsh/terminus/blob/main/package.json
[move the class earlier]: https://github.com/rcnsh/terminus/blob/main/docs/guides/development.md#inspect-a-trip-or-change-the-clock
[repository map]: https://github.com/rcnsh/terminus/blob/main/docs/guides/repo-map.md
[project rules]: https://github.com/rcnsh/terminus/blob/main/AGENTS.md
[English and Simplified Chinese]: https://github.com/rcnsh/terminus/blob/main/docs/guides/clients.md#write-both-languages-together
[feed limits]: https://github.com/rcnsh/terminus/blob/main/docs/operations/feed-limits.md
[native checks]: https://github.com/rcnsh/terminus/blob/main/docs/guides/testing.md#native-checks
[Conventional Commits]: https://github.com/rcnsh/terminus/blob/main/AGENTS.md#git-and-github
