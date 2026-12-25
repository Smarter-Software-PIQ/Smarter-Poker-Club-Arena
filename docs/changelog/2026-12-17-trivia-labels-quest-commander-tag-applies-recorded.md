# Trivia Labels, Weekly Quest And Commander Member Tag Applies Recorded

## What Changed

Production ran three changes between 9:15 PM and 9:43 PM Chicago on December 17, 2026 through the Supabase connector on the owner's Supabase account, before any pull request. No repository carried them, so `Installed and merged migrations agree` listed them as in flight and would have failed on main once their 24 hour grace ended at 9:15 PM Chicago on December 18.

- `supabase/migrations/20261218031557_trivia_players_are_never_labelled_in_the_browser.sql` (md5 `62f7a453963dfc186d59548f0f15dd64`)
- `supabase/migrations/20261218031815_trivia_weekly_pvp_quest_counts_every_opponent.sql` (md5 `425a098d3bc8c610ce72d2da40c52ccf`)
- `supabase/migrations/20261218034319_commander_cash_member_tag_backfill.sql` (md5 `3d15dc8d171c42727caf20b50e145b7f`)

Each file is production's SQL byte for byte (`supabase_migrations.schema_migrations` statements joined by newline). Nothing is replayed, and the trivia and Commander work itself is unchanged. `scripts/ci/recorded-migrations.manifest.json` gains a row for each, with the live reading of what each one installed.

`tests/unit/newMigrationsSecurityDefinerAndFkIndex.law.test.ts` grandfathers the two `SECURITY DEFINER` replaces (`trivia_tournament_highlights_v2`, `trivia_weekly_quests_summary_v1`). Both routines were created outside this repository, so the bootstrap snapshot cannot show their kept ACL. The companion test now also accepts the recording's own post-check as that evidence: each one raises, and so refuses to commit, while anon or authenticated holds EXECUTE (a PUBLIC grant reaches both).

## Verification

- Each file's md5 equals production's stored statements.
- Read-only 2026-12-17, 10:20 PM Chicago: both functions' ACLs are postgres and service_role only and their definitions hold the md5 values in the manifest; authenticated has no SELECT on `match_kind` in either PvP table; 2 Commander cash rows carry a member tag.
