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

Before deploying migration 0033, follow the [reset procedure](#removal-of-email-sign-in).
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

Only apply migrations by hand **after** the [first deploy with migration 0033](#removal-of-email-sign-in).
Use `pnpm exec cf d1 migrations apply <db-id>`.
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

### Removal of email sign-in

[Decision 0041](../adr/0041-no-email-addresses.md) requires an empty
start **once per site**, beta first. This includes a site already on 0031.
Dropping sign-in tables leaves addresses in `users.email` and keeps old
sessions valid. The reset invalidates all sessions, Watch pairings, API
keys and restore tickets. Riders must set up again. Get approval for the
site and outage before deleting anything.
Rehearse with `node --test apps/api/test/deploy.test.js` from the root.

1. From `apps/api`, match the live Worker's D1 and KV bindings to
   [the site](configuration.md#choose-the-site) and [the config](../../apps/api/cloudflare.config.ts).
   Run `pnpm exec cf d1 get <db-id>` and check the UUID and name
   (`terminus-beta-2` on beta, `terminus` on stable). Check the latest
   migration and counts without printing personal data.

   ```sh
   pnpm exec cf d1 query <db-id> --sql "SELECT name FROM d1_migrations ORDER BY id DESC LIMIT 1"
   pnpm exec cf d1 query <db-id> --sql "SELECT count(*) AS riders, count(email) AS emails, (SELECT count(*) FROM sessions) AS sessions FROM users"
   ```

   If 0033 is applied, **skip the reset**. Check `SELECT count(*) FROM clean_start`
   and follow the recovery advice below if it is zero.
2. Set the site's [minimum client versions](configuration.md#oldest-app-still-served)
   for `android`, `mac` and `ios` to **4.0.0-beta.3 on beta** and **4.0.0
   on stable**. A release minimum blocks its own betas. Watch sends
   `ios-watch/<version>` and uses the `ios` minimum. Allow for propagation.
   The minimum alone cannot stop writes.
3. Block requests at the edge for that site, including old aliases and
   preview routes. Allow only the deploy machine for verification and
   stop any clients on it. Verify the block from outside. Pause that
   Worker's cron triggers, allow up to 15 minutes to propagate and drain
   requests, background work and in-flight pushes. With the pinned `cf`
   an empty trigger list leaves the schedules unchanged: require
   `schedule: remove all` in the trigger dry run, then check that the
   database write marker and scheduled timestamps stop advancing. Check
   for ongoing writes before continuing. A dormant Trip object can keep its day
   until its Singapore midnight alarm. After reset, old IDs have no
   sessions, push audience or parent row for new trip writes. Check
   for failed expiry alarms after midnight.
4. Recheck the database ID. Run this **manual**, destructive step once.
   D1 cascades the deletion to all rider tables, including Watch sessions,
   reports and trips. Repeat the count query and require three zeroes.

   ```sh
   pnpm exec cf d1 query <db-id> --sql "$(cat scripts/deploy/reset-riders.sql)"
   ```

   In that site's KV remove old rider cursors and retries (`trips:armed`,
   `trips:retry`, `term:reminded`, `term:retry`) and any remaining sign-in
   keys with prefixes `code:`, `held:`, `mail:`, `mailhour:`, `wrongcodes:`.
   Keep operator passkeys, settings, calendars and unrelated data.
5. [Deploy and verify](#deploy-and-verify) with traffic still blocked.
   Never run raw migrations across this boundary. Migration 0028 drops
   the sign-in tables before 0033 checks the remaining rider tables.
   [The deploy script](../../apps/api/scripts/deploy/deploy.mjs) checks
   users **before** migrations and verifies the empty start around Worker
   publication. Require `SELECT deployed FROM clean_start` to return
   one row with `1`. Beta smoke can now create a fresh setup. Verify the
   deployed commit, restored triggers, rejected old sessions and HTTP 426
   for an old identified client on a protected route with a valid new
   session. Check a supported build works. Allow propagation time for
   both Worker and trigger changes. Keep traffic blocked until the old
   Worker has stopped serving requests.

On failure keep traffic blocked. An empty marker table means publication is
unconfirmed. Check the serving commit and counts. If empty, fix and retry
the guarded deploy. If rows appeared, stop and identify their origin before
any further deletion. The reset SQL refuses to delete once 0033 exists.
With `deployed = 1`, retry verification or deploy normally and keep all
new setups. Fix forward. Never restore a pre-reset database into service
or roll back to a Worker from before this reset.

The retired `terminus-beta` D1 database is a separate copy. Confirm it
has no bindings, check its ID against the old config and get separate
approval to delete it. Verify removal. The active reset cannot erase that
copy, old email, logs, analytics or Cloudflare recovery history. D1 Time
Travel and Durable Object recovery data can survive until their retention
windows expire. Record what remains and verify expiry before claiming
erasure.

### Visit counter

Deploy the Worker with the site's token **before** disabling automatic
injection. Reverse that order on rollback. Follow the
[site checklist](../adr/0037-visit-counter-in-our-own-pages.md).
