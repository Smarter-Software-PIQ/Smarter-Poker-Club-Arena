# tests/union-overseer-rls-stays-set-based.law.test.ts

`union_overseer_read` RLS on `club_members` and `agents` stays set-based via `public.fn_viewer_overseen_club_ids()` instead of per-row `fn_union_oversees_club(club_id, auth.uid())` probes.
