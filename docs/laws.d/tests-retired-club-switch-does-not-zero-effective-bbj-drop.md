# tests/retired-club-switch-does-not-zero-effective-bbj-drop.law.test.ts

Locks that the latest `public.fn_effective_bbj_drop` only zeroes expected BBJ drops when `clubs.bbj_rake_enabled IS FALSE` on non-retired clubs (`COALESCE(lifecycle_status, '') <> 'retired'`), and that `fn_rake_law_violations` symmetrically excludes retired-club `bbj = 0` rows from `bbj_under_spec`, preventing post-retirement switch flips from firing false `bbj_over_spec` / `bbj_under_spec` drift incidents.
