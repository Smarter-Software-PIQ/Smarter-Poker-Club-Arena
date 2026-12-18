# Trivia Friend Challenge Horse Applies Recorded

## What Changed

Production ran three trivia friend challenge changes between 5:42 PM and 6:04 PM Chicago on December 17, 2026 through the Supabase connector on the owner's Supabase account, before any pull request. No repository carried them, so `Installed and merged migrations agree` listed them as in flight and would have failed on main once their 24 hour grace ended at 5:42 PM Chicago on December 18.

- `supabase/migrations/20261217234253_trivia_friend_challenge_horse_answers.sql` (md5 `1b1775ef15966d0bb54f0629a5f29341`)
- `supabase/migrations/20261217234421_trivia_friend_challenges_reach_horses.sql` (md5 `3dba7a1fe248e93737d0518631a8bd63`)
- `supabase/migrations/20261218000421_trivia_friend_challenge_horse_acceptance_is_announced.sql` (md5 `18525b39d7ec7bc67c6a346f8cfa0a22`)

Each file is production's SQL byte for byte (`supabase_migrations.schema_migrations` statements joined by newline). Nothing is replayed, and the trivia work itself is unchanged. `scripts/ci/recorded-migrations.manifest.json` gains a row for each, with the live reading of what each one installed.

## Why It Keeps Happening

All three carry `created_by` = the owner's Supabase account, the same as the 18 Commander and club invite changes, the two home game changes and `20261217210527`. The protected applier leaves `created_by` empty, so each came through the Supabase management API under the owner's account, which is how the Supabase connector's `apply_migration` reaches production from agent sessions.

## Verification

- Each file's md5 equals production's stored statements.
- Read-only 2026-12-17, 7:30 PM Chicago: the answer table has row level security on and no anon or authenticated SELECT; `announced_at` exists; the create, sweep, answer and announce functions hold the post-check md5 values the migrations pin; anon has no EXECUTE on the due function and authenticated has none on the announce function.
