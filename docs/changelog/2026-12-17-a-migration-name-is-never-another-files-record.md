# A migration name is never another file's record (2026-12-17)

## What paged

`MergedMigrationNotInstalled` for
`20261217162721_horse_option_register_holdem_tournament_opener_facing_rerais.sql`
(merged 16:12 Central in #13561, 5f97efc7), 61 minutes on main and not in
`supabase_migrations.schema_migrations`.

## What was read

- Production holds `20261214041555` under the name
  `horse_option_register_holdem_tournament_opener_facing_rerais` and holds no row
  for `20261217162721`. The whitelist has no row for
  `holdemTournamentOpenerFacingReraiseIsPricedOnEveryAnswer`.
- Apply run 50171827859 for the December 17 file ended **green** with
  `ALREADY-APPLIED (drained by earlier run) ... (20261214041555)`. It sent nothing.
- Main carries two files with that one name. They register two different Horse
  options. The names share their first 37 characters and
  `scripts/new-migration.mjs` cuts a slug at 60.

## The cause

Every installer and gate asked the ledger `version = $1 OR name = $2 OR name =
left($2, 55)`. The name arm is for a direct apply that stamps its own version.
It also matched a row that is a different file's own record. The generator
checked only the version for uniqueness, so nothing stopped a second file from
taking a name. From the moment the December 14 file installed, the December 17
file read as installed in the queue check, the applier, the older-first and
newer-drain plans, the window installer, the door checks, the release plan and
step 1 of the live gate. No dispatch at any hour could have installed it. The
pager reads by version, which is why it was the only thing that said so.

It did not regress from a working state: the name arm has had this hole since
it was written, and this is the first pair of different migrations to share a
name since the applier became the only route (2026-10-25). The 30 older
same-name pairs on main are the same change twice (re-stamped recordings and
SUPERSEDED BY revisions); each was compared before it was listed.

## The fix

- `scripts/ci/migration-ledger-match.mjs`: a row matched only by name records a
  file only when no other file in the tree owns that row's version. Used by the
  applier, the workflow's queue check, `install-older-merged-first.mjs` (both
  plans), `install-window-migrations.mjs`, `window-migration-doors.mjs` (and
  through it both door checks), `release-plan.mjs`, `check-migrations-are-live.mjs`
  and `window-queue-rehearsal.mjs`. Against today's ledger the answer changes
  for exactly one of 7,135 files: the December 17 file.
- `scripts/new-migration.mjs` gives a taken name a hash tail so it is unique in
  its first 55 characters; `scripts/reserve-migration-version.sh` refuses a
  taken name.
- `scripts/ci/same-name-migration-files.json` freezes the 37 existing name
  groups and the 30 same-change pairs. It is never added to.
- `tests/a-migration-name-is-never-another-files-record.law.test.ts` pins all of
  it, including that every script that reads the ledger by name uses the shared
  rule.

The migration file itself is correct and is not edited. It installs through the
applier, from main, once this is merged and the 19:00 cutover hold clears.
