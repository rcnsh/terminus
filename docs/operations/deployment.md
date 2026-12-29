# Deploy the Worker

Merging to `main` leaves both sites alone. A deploy changes the API and
website for that site. Installed apps have a [separate release](releases.md).

## Before deploying

1. Use a clean checkout of the intended commit. Run
   `pnpm install --frozen-lockfile` at its root to install the pinned
   Cloudflare CLI and test dependencies.
2. Check [configuration](configuration.md) and the target database in
   [the deploy scripts](../../apps/api/package.json).
3. Read the [migration rules](#change-a-column) and check whether this
   deploy crosses a [rollout boundary](#rollouts-and-rollback).
4. From `apps/api`, check `pnpm exec cf auth whoami`. Use `CLOUDFLARE_API_TOKEN`
   or `pnpm exec cf auth login`. To check the bundle locally run
   `pnpm exec cf deploy --dry-run`.

## Deploy and verify

Run the command for **one** site from `apps/api`. Use `pnpm run deploy`
because `pnpm deploy` is pnpm's own command.

| Site | Deploy | Verify |
| --- | --- | --- |
| Beta | `pnpm run deploy:beta` | Automatically runs `node scripts/deploy/smoke.mjs https://beta.terminus.run --account` |
| Stable | `pnpm run deploy` | Run `node scripts/deploy/smoke.mjs https://terminus.run` without `--account` |

[Predeploy](../../apps/api/scripts/deploy/predeploy.mjs) checks for conflicts,
uncommitted API or website changes and runs `pnpm check`. Then the script
applies pending D1 migrations **before** `cf deploy`. A failed deploy can
leave the old Worker serving the new schema.

[Smoke checks](../../apps/api/scripts/deploy/smoke.mjs) verify pages, health
and every file hash in the web app shell. A mismatch blocks installation.
Allow a minute for propagation. A feed outage alone is a warning. The beta also
checks a trip and a later bus with a temporary account when services run.

Check the newest deployment message for the commit, substituting
`terminus-beta` on beta.

```sh
pnpm exec cf workers deployments list --worker terminus --per-page 3
```

## Change a column

[Decision 0008](../adr/0008-migrations-only-add.md) keeps both Worker
versions usable during deployment. Add numbered migrations in order. Never
edit applied SQL. Try each step on beta first, with a separate deploy per step.

1. **Expand.** Add a table, index, nullable column or column with a default.
   Write both forms and read the new one with a fallback to the old.
2. **Backfill.** Copy old values in a later migration or one-off statement.
   Switch readers and retire old writes before removing anything.
3. **Contract.** Only after every deployed version has stopped using the
   old shape, drop it in a later migration with a `-- contract:` line.
   Check foreign-key cascades before rebuilding a table.

If applying by hand, run `pnpm exec cf d1 migrations apply <db-id>` first.
Once applied to **either** database, from `apps/api/migrations` append
`shasum -a 256 <file> >> ../test/fixtures/migrations.sha256`.
[Deploy tests](../../apps/api/test/deploy.test.js) check the sequence,
additive changes, applied hashes and site isolation.

## Rollouts and rollback

Check out the target commit in a clean worktree. **Before deploying or
restoring triggers**, run `pnpm install --frozen-lockfile` at that
worktree's root, then `cd apps/api`.

Confirm the target can run on the current schema and has the secrets it
expects. Run **that commit's deploy script** for the site and repeat the
[verification steps](#deploy-and-verify). Keep D1 intact.

When deploying the removal of packed-bus predictions, wait until the old
Worker has stopped serving requests. Then clear the old bus plates and
counts once on that site's database. A pre-deploy migration would let the
old Worker write more rows after the cleanup.

```sh
pnpm exec cf d1 query <db-id> --sql "DELETE FROM crowd_seen"
pnpm exec cf d1 query <db-id> --sql "DELETE FROM crowd_stats"
```

### Settings copies and the two-minute trigger

**Never use a dashboard or version rollback across this trigger.** It
would leave the schedule behind. An older Worker runs the whole cron
every two minutes, including extra NUS and LTA checks. If this happens,
[prepare the older commit's worktree](#rollouts-and-rollback) immediately.
From its `apps/api`, run `pnpm exec cf workers triggers deploy` (add
`--mode beta` for beta). Allow up to 15 minutes to propagate.

`KV_COPIES` needs migration 0021. Deploying with it on adds the trigger.
The minimum version copies every two minutes, the calendar every 15.
Until a fresh copy exists the Worker reads KV. Switching off removes the
trigger on deploy and the rows expire naturally.
[Decision 0036](../adr/0036-kv-settings-copied-to-d1.md)

### Trip rows

[Decision 0032](../adr/0032-trip-day-copied-to-d1.md) keeps the Trip object
authoritative. A missing row falls back to the object. A stale row can hide
a newer tap. Do this per site, checking the database ID before clearing rows.

1. Deploy with `TRIP_ROWS` off to start writing `trip_days`.
2. Wait for a Singapore midnight at least ten minutes after deployment.
   On beta only, you can instead clear the table ten minutes after deployment.
3. Deploy with `TRIP_ROWS` on.
4. Ten minutes later clear the table even on stable, using
   `pnpm exec cf d1 query <db-id> --sql "DELETE FROM trip_days"`.

Switch off at any time. Repeat step 4 when re-enabling. After rolling back
to code that predates the table, clear it ten minutes later and start
again at step 1 on the next rollout.

### Sign-in emails

When crossing [the email limits change](../adr/0038-sign-in-emails-in-shares.md)
(migrations 0022–0027) in either direction, website codes issued on the
other version can fail for up to 15 minutes. The emailed link and app codes
still work. Requesting a new code works too. Hourly and wrong-code counts
can restart, and the inbox cooldown can restart at deployment.

The older Worker leaves hashes behind. If it stays over a day, clear
`inbox_mail` and `wrong_codes` in the affected database to meet retention
limits. Use `pnpm exec cf d1 query <db-id> --sql "DELETE FROM inbox_mail"`
and repeat for `wrong_codes`. Before rolling back to a build that requires
Turnstile, restore its secret and check the [site requirements](../adr/0034-the-website-has-no-human-check.md).

### Visit counter

Deploy the Worker with the site's token **before** disabling automatic
injection. Reverse that order on rollback. Follow the
[site checklist](../adr/0037-visit-counter-in-our-own-pages.md).
