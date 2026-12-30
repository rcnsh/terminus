# Working on terminus

[terminus](https://terminus.run) helps NUS students decide which bus to catch,
when to leave and whether to walk. It's an independent project. Use the
[glossary](docs/GLOSSARY.md) for code and copy. Start with the
[maintainer guides](docs/README.md) or [repository map](docs/guides/repo-map.md).

## Read before editing

Read the relevant guide before the first edit. Follow the linked platform
or subsystem guide for the part you change.

| Change | Required reading |
| --- | --- |
| Any NUS or LTA call, cron, alarm or Durable Object wake | [Feed limits in full](docs/operations/feed-limits.md) |
| Answers, trips, graph, public buses, map or recorder | [Architecture](docs/architecture.md) and the relevant [journey guide](docs/README.md#understand-a-journey) |
| File ownership or sharing Apple code | [Repository map](docs/guides/repo-map.md) |
| Domains, redirects, emailed links or server choice | [Addresses](docs/operations/addresses.md) |
| Fake feeds or screenshots | [Development](docs/guides/development.md) |
| Screens and layout checks | [Clients](docs/guides/clients.md) and [window sizes](docs/guides/window-sizes.md) |
| Setup, pairing or map sheet animation | [Motion](docs/guides/motion.md) |
| Building or testing apps, CI | [Testing](docs/guides/testing.md) and the client README |
| Linux container | [Cloud sessions](docs/guides/cloud.md) |
| Deploy, migration or rollback | [Deployment](docs/operations/deployment.md) |
| Version bump, beta or release | [Releases](docs/operations/releases.md) and [deployment](docs/operations/deployment.md) |

## Project rules

Keep these numbers stable. Code and docs cite them.

1. **The server computes the answer.** The Worker returns a worded card
   from `/api/me/next`. Clients only count down to the times on it.
2. **Excessive calls to NUS are prohibited.** Use the edge cache and feed
   gate. Minimum windows are 15 s per stop for NUS and LTA arrivals, 5 s
   per service for live buses. Respect failure back-off. Never lower limits,
   poll in bulk, scan endpoints, add pollers or widen the recorder or crons.
   Measure changes on the [stub](docs/guides/development.md) as required
   by the [feed limits](docs/operations/feed-limits.md).
3. **Only `src/feeds/fms.ts` reads the raw NUS shape.** Keep its readers
   tolerant and normalise there. Use `src/feeds/lta.ts` for DataMall.
4. **Protect secrets.** Use `apps/api/.dev.vars` locally and Worker
   secrets on the server. Never put secret values in git or output.
   Keep captures in ignored `dev/`. Only use the public guest token,
   never NUSNET credentials.
5. **Every user-facing string needs English and Simplified Chinese.**

## What to document

For code changes, leave Markdown alone unless the user requests docs,
an existing statement becomes false, or a required setup, deployment,
migration or recovery step changes.

- Correct the affected sentence, table row or command in place. Add a
  missing required step to the existing procedure. Create pages or
  sections only when explicitly requested.
- Give each fact one home. Link to it elsewhere. Keep implementation
  summaries, tuning values and test inventories out of guides and READMEs.

- Start with the reader's question. Use headings people can link to,
  short paragraphs, tables for comparisons and Mermaid for flows.
- Keep deliberate, surprising choices in [decision records](docs/adr/README.md).
  Keep dated measurements and [feed observations](docs/reports/feed-observations.md)
  in reports. Put workarounds in issues and leave change history in git.
- Use names and structure in code. No comments ([ADR 0018](docs/adr/0018-no-comments.md)).
  Lint permits tool directives, shebangs and migration contracts.
- For a changed endpoint shape, update the schema, example and description
  in `src/openapi/paths.ts` and `components.ts`. Link to the
  [API reference](https://terminus.run/docs) for fields and status codes.
- When moving a page, check incoming links, anchors and paths in tests,
  scripts and error messages. Add new guides to [the index](docs/README.md).

## Workflow

Use Node 24 (22.19 or newer works) and the pinned pnpm. Run `pnpm install`
in a new checkout. **After the last edit run both `pnpm lint` and `pnpm check`.**
Before that, run only [the test files for what you changed](docs/guides/testing.md#while-you-work):
several agents often share one machine.
Before committing run `pnpm format` and, for Kotlin, `pnpm format:kotlin`.
See [testing](docs/guides/testing.md) for CI, goldens and app commands.

- Before reporting a behaviour change complete, use
  [verify-terminus](.agents/skills/verify-terminus/SKILL.md) to exercise
  the affected features and capture evidence.
- When changing code covered by
  [verify-terminus-ordering](.agents/skills/verify-terminus-ordering/SKILL.md),
  run the relevant checks and investigate any counterexamples.
- Add tests for API changes. Check each new test fails without the fix.
  Prefer real fixtures. Review every changed golden and the client assertions.
- Use erasable TypeScript, `import type`, ES modules, `.ts` specifiers,
  single quotes and numeric separators. Inside a single-quoted string
  write `does not` or `’`. Export small pure functions for tests.
- Keep JVM-testable Kotlin outside composables. Edit shared Swift under
  `apps/ios/Sources`, never through Mac symlinks. Build both apps.
- Keep API routes under `/api`. Leave existing `rcn.sh` addresses alone.
  Migrations are additive. Never edit applied SQL.
  `main` doesn't auto-deploy.
- Preserve the exact layout of HTML, CSS, htm templates and
  `cloudflare.config.ts`. Code, translations and tests depend on it.

## Client changes

Use short, concrete British English. Name what people see. Start without
supporting text and add it only if it changes a decision. Keep privacy
detail in the privacy policy. A control should explain itself at a glance
through grouping, placement and familiar platform conventions.

Compare the other clients before changing one. Keep behaviour and panes
consistent across window sizes. Check screenshots for every relevant state,
including selected and unselected, empty and full, light and dark.

Follow [the translation guide](docs/guides/clients.md#write-both-languages-together)
for all clients. In the API use `m()` from `src/i18n.ts`. Keep errors in
English in the code and add each to `ERRORS_ZH`. Tests check Chinese
answers against `fixtures/answers/zh` word for word.

## Git and GitHub

- **Identity.** Commit as the person you're working for, with the git
  identity their own setup already gives you. Never set `user.name` or
  `user.email`, in any config, to someone else's, the owner's included:
  every contributor's agent reads this file, so a name here would sign
  their work as someone else.
  If no identity is set, ask the person whose session it is. Commit
  messages and PR descriptions carry no `Co-Authored-By`, session links or
  "Generated with" lines.
- **Branches.** Work on a branch and open a pull request against `main`;
  without write access, from a fork. If you were given a working branch,
  use it. Only the owner pushes to `main`. The owner's own setup (their
  identity, pushing straight to `main`) lives outside the repo, in
  `CLAUDE.local.md` or `~/.claude/CLAUDE.md` on their machines and in their
  cloud environment's settings; follow it when it's there.
- **Commit messages** follow [Conventional Commits](https://www.conventionalcommits.org):
  `type(scope): summary`, the whole line under 100 characters.
  - Types: `feat`, `fix`, `docs`, `refactor`, `perf`, `test`, `build`,
    `ci`, `chore`, `revert`.
  - Scopes: `api`, `web`, `android`, `mac`, `ios`, `widget`, `map`, `calendar`,
    `i18n`, `data`, `scripts`, `release`, `deps`. Leave it out when a
    change spans several.
  - The summary is short plain English, lower case after the colon, and
    names the change in the imperative: a verb, the thing changed and
    where it ends up: `fix(map): make stops easier to tap on a phone`.
    Release notes list these summaries, so users read them too.
  - A version bump is `chore(release): terminus <version>`.
  - The body is wrapped at about 72 characters and gives only what the
    summary and the diff don't, such as the reason for the change. A
    commit that needs none has no body.
- **Merging.** PRs are squash-merged (merge commits are off), so the PR
  title becomes the commit on `main` with ` (#n)` added: it follows the
  commit rules and stays under 93 characters. Branch commits can be rough,
  and merging `main` into the branch is fine, but GitHub fills the squash
  body with the branch's commit messages. Give the body when merging, blank
  unless one is needed: `gh pr merge <n> --squash --body ''`. A PR that
  GitHub lists as part of a stack refuses `gh pr merge`. Merge it with
  `gh api -X PUT repos/{owner}/{repo}/pulls/<n>/merge-async`, passing
  `merge_method=squash`, `merge_action=direct_merge`, `sha`, `commit_title`
  and a `commit_message` of a line or two giving the reason: an empty one
  is ignored and GitHub fills the body with the branch's commit messages. Use
  rebase-and-merge only for a PR whose commits each build and stand alone.
  GitHub deletes the branch on merge; locally, `git branch -D <branch>` (a squashed
  branch never looks merged, so `-d` refuses) and `git fetch --prune`.
- **After pushing,** watch CI on the commit and fix anything red straight
  away. Pushed history stays as it is unless you're asked to rewrite it.
