-- AN INTEGRITY FLAG IS READ BY REVIEWERS ONLY (2026-12-18)
--
-- WHAT WAS WRONG. public.anti_cheat_flags let every signed-in player read the
-- rows raised against themselves (policy anti_cheat_flags_self_read, added by
-- 20260429121007 for "transparency about moderation actions"). A flag is not an
-- action. It is an unreviewed suspicion, and its reason names the detector, what
-- it measured and the OTHER player's id. One call to the data API told a player
-- that they were being looked at, for what, and with whom, before anybody had
-- read it. 97 open flags were readable that way when this was written.
--
-- WHAT CHANGES. The policy goes. No screen loses anything: the operator pages
-- read flags through fn_club_anti_cheat_flags and the integrity queue functions,
-- and the World Hub reads them with the service role. No client code reads its
-- own rows.
--
-- The table-level SELECT grant stays on purpose. With row security on and no
-- policy for the role it returns no row, and AntiCheatPage shares one realtime
-- channel between this table and anti_cheat_events: without the grant that
-- subscription is refused and takes the events with it.
--
-- No row is read or changed. DROP POLICY needs a short exclusive lock on a table
-- of a few hundred rows.
--
-- @live-proof: NOT EXISTS (SELECT 1 FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = 'anti_cheat_flags' AND p.roles && ARRAY['authenticated','anon','public']::name[]) AND (SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = 'public.anti_cheat_flags'::regclass)
--
-- ROLLBACK (a new migration): recreate the policy from 20260429121007.

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DROP POLICY IF EXISTS anti_cheat_flags_self_read ON public.anti_cheat_flags;

DO $post$
BEGIN
  IF NOT (SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = 'public.anti_cheat_flags'::regclass) THEN
    RAISE EXCEPTION 'row security is off on anti_cheat_flags';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_policies p
              WHERE p.schemaname = 'public' AND p.tablename = 'anti_cheat_flags'
                AND p.roles && ARRAY['authenticated','anon','public']::name[]) THEN
    RAISE EXCEPTION 'a player role can still read anti_cheat_flags';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies p
              WHERE p.schemaname = 'public' AND p.tablename = 'anti_cheat_flags'
                AND 'service_role' = ANY (p.roles)) THEN
    RAISE EXCEPTION 'the service role lost its access to anti_cheat_flags';
  END IF;
END $post$;

COMMIT;
