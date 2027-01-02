-- 20270102110211_the_staff_headline_counts_real_open_clubs.sql
--
-- THE STAFF HEADLINE COUNTS REAL OPEN CLUBS (2027-01-02).
--
-- WHY. World Hub's staff console counted every row of clubs, club_members and tables. On January 2
-- that said 219 clubs where 8 real ones are open: the release checks open and close about 330 a day,
-- and a closed club and an ended membership keep their rows.
--
-- WHAT. One function the console asks. Whose club counts is smarter_private.sp_counted_club_ids, the
-- rule the owner's daily email uses, never a second copy of it. Of those it counts the clubs that are
-- open, the memberships in force in them and their open tables.
--
-- @replaces-md5: public.fn_sp_headline_counts()=none
-- @live-proof: to_regprocedure('public.fn_sp_headline_counts()') IS NOT NULL
-- @live-proof: NOT has_function_privilege('anon','public.fn_sp_headline_counts()','EXECUTE') AND NOT has_function_privilege('authenticated','public.fn_sp_headline_counts()','EXECUTE') AND has_function_privilege('service_role','public.fn_sp_headline_counts()','EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE FUNCTION public.fn_sp_headline_counts()
RETURNS jsonb
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
  WITH open_clubs AS MATERIALIZED (
    SELECT c.id FROM public.clubs c
     WHERE c.id = ANY (smarter_private.sp_counted_club_ids()) AND c.lifecycle_status IS DISTINCT FROM 'retired'
  )
  SELECT jsonb_build_object(
    'clubs', (SELECT count(*) FROM open_clubs),
    'members', (SELECT count(*) FROM public.club_members m JOIN open_clubs o ON o.id = m.club_id
                 WHERE m.membership_lifecycle_status = 'active' AND coalesce(m.status, 'active') IN ('active', 'approved')),
    'tables', (SELECT count(*) FROM public.tables t JOIN open_clubs o ON o.id = t.club_id
                WHERE t.status IN ('running', 'active', 'waiting') AND t.is_deleted IS NOT TRUE))
$$;
REVOKE ALL ON FUNCTION public.fn_sp_headline_counts() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_sp_headline_counts() TO service_role;
COMMENT ON FUNCTION public.fn_sp_headline_counts() IS
  'Open clubs of real owners, the memberships in force in them and their open tables, for the staff console.';

-- @probe-for: public.fn_sp_headline_counts
DO $probe$
DECLARE v jsonb := public.fn_sp_headline_counts();
BEGIN
  IF (v ->> 'clubs')::integer IS DISTINCT FROM (SELECT count(*)::integer FROM public.clubs c
       WHERE c.lifecycle_status IS DISTINCT FROM 'retired' AND c.id = ANY (smarter_private.sp_counted_club_ids()))
     OR (v ->> 'members')::integer < 0 OR (v ->> 'tables')::integer < 0 THEN
    RAISE EXCEPTION 'HEADLINE_COUNTS: % is not what the club rule says', v;
  END IF;
END $probe$;

COMMIT;
