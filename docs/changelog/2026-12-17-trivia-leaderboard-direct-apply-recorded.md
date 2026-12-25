# Trivia Leaderboard Direct Apply Recorded

## What Changed

Production ran `20261217210527 trivia_solo_leaderboards_rank_every_player` at 3:05 PM Chicago on December 17, 2026 through the Supabase connector on the owner's Supabase account, before any pull request. No repository carried it, so `Installed and merged migrations agree` listed it as in flight and would have failed on main once its 24 hour grace ended.

- `supabase/migrations/20261217210527_trivia_solo_leaderboards_rank_every_player.sql` is production's SQL byte for byte (md5 `0fd879652924122942ff2f324be93fe3`, `public.fn_ca_migration_text`). Nothing is replayed.
- `scripts/ci/recorded-migrations.manifest.json` gains its row, with the live reading of both leaderboard functions.
- `tests/wave5c-cron-spread-and-concurrent-index-hygiene.law.test.ts` excuses only the transaction shape of a verified recording (`manifestMatched`), the same rule `scripts/ci/apply-recorded-migration.mjs` already follows. The migration is one `DO` block, which is atomic on its own, and wrapping it would make it a different migration. Every other hygiene rule still applies to a recording.

## Why It Keeps Happening

Every change applied on December 17 and the days before it without a repository file (the 18 Commander and club invite changes, the two home game changes and this one) carries `created_by` = the owner's Supabase account in `supabase_migrations.schema_migrations`. The protected applier installs through `DATABASE_URL` and leaves `created_by` empty. So each one came through the Supabase management API under the owner's account, which is how the Supabase connector's `apply_migration` reaches production from agent sessions, and not through the protected applier.

## Verification

- File md5 equals production's `public.fn_ca_migration_text(20261217210527)`.
- Read-only 2026-12-17: both functions hold the post-check md5 values the migration pins, stay SECURITY DEFINER and STABLE, and grant no EXECUTE to anon or authenticated.
- The Wave 5C hygiene law failed on this recording before the change and passes after it.
