-- 20270102075440_a_club_audit_log_reads_one_page.sql
--
-- A CLUB'S AUDIT LOG READS ONE PAGE (2027-01-02).
--
-- The Audit Log on a club's admin page asks for the newest 50 rows of one club. Measured in production: 570 ms and
-- 42,128 blocks a call, 4,366 calls; the count beside it 620 ms, 1,082 calls. Two causes:
--
--   1. No index holds a club's rows by time. (club_id, action, created_at) cannot give the newest 50, so every row the
--      club ever wrote was read and sorted.
--   2. "club admins read own club rows" asked is_club_admin(club_id) of every one of those rows, 14,332 for the largest
--      club, and each asking reads the membership, the agent and the profile again.
--
-- NOW. An index on (club_id, created_at), and the same rule asked once per club the viewer is a member of. is_club_admin
-- still decides. A viewer reads exactly the rows he read before: it is true only for a club he has a membership in, and
-- an account always reads its own memberships ("Members can read own club memberships", agent_member_boundary).
--
-- No row is written and nothing the poker engine reads is altered.
--
-- @standalone-clubs: one rule for every club, in a union or not.
-- @live-proof: EXISTS (SELECT 1 FROM pg_catalog.pg_index x JOIN pg_catalog.pg_class i ON i.oid = x.indexrelid WHERE i.relnamespace = 'public'::regnamespace AND i.relname = 'idx_audit_trail_club_recent' AND x.indisvalid AND x.indisready)
-- @live-proof: EXISTS (SELECT 1 FROM pg_catalog.pg_policies WHERE schemaname = 'public' AND tablename = 'audit_trail' AND policyname = 'club admins read own club rows' AND qual LIKE '%club_members%')

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_audit_trail_club_recent
  ON public.audit_trail (club_id, created_at DESC);

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_index x
       JOIN pg_catalog.pg_class i ON i.oid = x.indexrelid
      WHERE i.relnamespace = 'public'::regnamespace
        AND i.relname = 'idx_audit_trail_club_recent'
        AND x.indisvalid AND x.indisready AND x.indislive) THEN
    RAISE EXCEPTION 'idx_audit_trail_club_recent is missing or not valid';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policies
      WHERE schemaname = 'public' AND tablename = 'audit_trail' AND policyname = 'club admins read own club rows'
        AND qual = '((club_id IS NOT NULL) AND is_club_admin(club_id))') THEN
    RAISE EXCEPTION 'not the rule this was written against: club admins read own club rows';
  END IF;
END $pre$;

ALTER POLICY "club admins read own club rows" ON public.audit_trail
  USING (club_id IN (SELECT m.club_id FROM public.club_members m
                      WHERE m.user_id = (SELECT auth.uid())
                        AND m.role IN ('owner', 'co_owner', 'admin')
                        AND public.is_club_admin(m.club_id)));

COMMIT;
