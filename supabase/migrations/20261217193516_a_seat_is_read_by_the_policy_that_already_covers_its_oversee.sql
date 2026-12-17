-- @install-window: daily-maintenance
-- @locks: public.table_seats
-- @live-proof: NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'table_seats' AND policyname = 'union_overseer_read')
-- @live-proof: EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'table_seats' AND policyname = 'seat_read_with_table_or_own' AND permissive = 'PERMISSIVE' AND cmd = 'SELECT' AND roles = '{authenticated}'::name[] AND qual ~ 'EXISTS \( SELECT 1\s+FROM (public\.)?tables t\s+WHERE \(t\.id = table_seats\.table_id\)\)') AND EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'table_seats' AND policyname = 'seat_identity_stays_anonymous' AND permissive = 'RESTRICTIVE')
--
-- 20261217193516_a_seat_is_read_by_the_policy_that_already_covers_its_oversee.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- A SEAT IS READ BY THE POLICY THAT ALREADY COVERS ITS OVERSEER
--
-- WHAT WAS MEASURED (production, 2026-12-17, as KingFish, a union overseer):
--   get_club_players_playing('KINGS CLUB') took 330 ms, and get_club_home's
--   players_playing term the same, on every lobby open. The count reads 406
--   live seats at 170 tables. 245 ms of it was row security on table_seats:
--   the permissive policy union_overseer_read ran its own EXISTS over tables
--   once per seat, and inside it fn_is_union_overseer(t.union_id, auth.uid())
--   once per seat, 0.41 ms x 406 = 165 ms. A player who oversees nothing skips
--   that branch and the same count took 81 ms.
--
-- WHY THE POLICY IS REDUNDANT (no access changes for anyone):
--   table_seats carries two permissive SELECT policies for authenticated:
--
--     seat_read_with_table_or_own (20261007034527)
--       user_id = auth.uid()
--       OR EXISTS (SELECT 1 FROM tables t WHERE t.id = table_seats.table_id)
--
--     union_overseer_read (older)
--       fn_is_any_union_overseer(auth.uid())
--       AND EXISTS (SELECT 1 FROM tables t
--                    WHERE t.id = table_seats.table_id
--                      AND fn_is_union_overseer(t.union_id, auth.uid()))
--
--   Both EXISTS read the same table under the same reader, so the row security
--   of tables applies to both alike. Any row the second EXISTS finds, the first
--   finds too: union_overseer_read implies seat_read_with_table_or_own, and
--   (A OR B) = A. Dropping it cannot grant or take away a single seat. The
--   restrictive seat_identity_stays_anonymous still bounds every reader, and
--   service_role keeps "Service role manages". The precedent is
--   20260826_drop_subsumed_message_reactions_select_policy.
--
-- HOW IT BROKE: union_overseer_read predates 20261007034527. When that
--   migration replaced the open "Public read access" with the readable-table
--   rule, it left the overseer policy beside it on purpose (it narrowed one
--   thing at a time), and nothing then noticed that the new rule already
--   covered every seat the overseer policy granted. The planner evaluates the
--   overseer branch first, so every overseer paid for it on every seat read.
--   20261215144104 made the same policy set-based on club_members and agents;
--   table_seats was not in that pass.
--
-- LOCKS: DROP POLICY takes ACCESS EXCLUSIVE on table_seats, a hot table, and
--   every policy statement also locks the auth tables listed in
--   supautils.policy_grants. So this installs only in the 04:00 Chicago break,
--   and it takes table_seats first, while holding nothing else (20261007034527
--   deadlocked with the engine the other way round). No rows are read or
--   written.
--
-- ROLLBACK:
--   CREATE POLICY union_overseer_read ON public.table_seats
--     AS PERMISSIVE FOR SELECT TO authenticated
--     USING ((SELECT fn_is_any_union_overseer((SELECT auth.uid())))
--            AND EXISTS (SELECT 1 FROM public.tables t
--                         WHERE t.id = table_seats.table_id
--                           AND fn_is_union_overseer(t.union_id, (SELECT auth.uid()))));
--
-- Law: tests/a-seat-is-read-by-the-policy-that-covers-its-overseer.law.test.ts

BEGIN;

SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

-- PRE: the covering policy is exactly the rule the proof above relies on.
DO $pre$
DECLARE q text; r text;
BEGIN
  SELECT p.qual, p.roles::text INTO q, r FROM pg_policies p
   WHERE p.schemaname = 'public' AND p.tablename = 'table_seats'
     AND p.policyname = 'seat_read_with_table_or_own'
     AND p.permissive = 'PERMISSIVE' AND p.cmd = 'SELECT';
  IF q IS NULL THEN
    RAISE EXCEPTION 'seat_read_with_table_or_own is missing; union_overseer_read is not redundant without it';
  END IF;
  IF r <> '{authenticated}' THEN
    RAISE EXCEPTION 'seat_read_with_table_or_own is not for authenticated (%); re-read before dropping', r;
  END IF;
  IF q !~ 'EXISTS \( SELECT 1\s+FROM (public\.)?tables t\s+WHERE \(t\.id = table_seats\.table_id\)\)' THEN
    RAISE EXCEPTION 'seat_read_with_table_or_own lost its plain readable-table branch: %', q;
  END IF;

  SELECT p.qual, p.roles::text INTO q, r FROM pg_policies p
   WHERE p.schemaname = 'public' AND p.tablename = 'table_seats'
     AND p.policyname = 'union_overseer_read';
  IF q IS NOT NULL THEN
    IF r <> '{authenticated}' THEN
      RAISE EXCEPTION 'union_overseer_read on table_seats reaches roles beyond authenticated (%)', r;
    END IF;
    IF q !~ 'EXISTS \( SELECT 1\s+FROM (public\.)?tables t\s+WHERE \(\(t\.id = table_seats\.table_id\) AND ' THEN
      RAISE EXCEPTION 'union_overseer_read on table_seats is not the tables-bound rule this migration proves redundant: %', q;
    END IF;
  END IF;
END
$pre$;

-- The seat table first, while this transaction holds nothing anyone else needs.
LOCK TABLE public.table_seats IN ACCESS EXCLUSIVE MODE;

DROP POLICY IF EXISTS union_overseer_read ON public.table_seats;

-- POST: the end state, read off the catalogue.
DO $post$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public'
              AND tablename = 'table_seats' AND policyname = 'union_overseer_read') THEN
    RAISE EXCEPTION 'union_overseer_read is still on table_seats';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public'
                  AND tablename = 'table_seats' AND policyname = 'seat_read_with_table_or_own'
                  AND permissive = 'PERMISSIVE' AND cmd = 'SELECT') THEN
    RAISE EXCEPTION 'seat_read_with_table_or_own went missing';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public'
                  AND tablename = 'table_seats' AND policyname = 'seat_identity_stays_anonymous'
                  AND permissive = 'RESTRICTIVE' AND cmd = 'SELECT') THEN
    RAISE EXCEPTION 'seat_identity_stays_anonymous went missing';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public'
                  AND tablename = 'table_seats' AND policyname = 'Service role manages') THEN
    RAISE EXCEPTION '"Service role manages" went missing';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public'
              AND tablename = 'table_seats' AND cmd IN ('SELECT', 'ALL') AND qual = 'true'
              AND roles <> '{service_role}'::name[]) THEN
    RAISE EXCEPTION 'a browser role reads every seat';
  END IF;
  IF has_any_column_privilege('anon', 'public.table_seats', 'SELECT') THEN
    RAISE EXCEPTION 'anon reads table_seats';
  END IF;
END
$post$;

COMMIT;
