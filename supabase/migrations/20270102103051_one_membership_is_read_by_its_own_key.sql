-- 20270102103051_one_membership_is_read_by_its_own_key.sql
--
-- ONE MEMBERSHIP IS READ BY ITS OWN KEY (2027-01-02).
--
-- fn_cashier_member_is_active(club, player) answers one question about one membership. 22 functions and the reading
-- rules under them ask it, some once per member. In the largest club each asking read 25 blocks: 39,114 for 1,530
-- members, 75 ms, most of what opening its Cashier costs.
--
-- WHY. club_members_cashier_tree_idx holds a club's active members by agent and carries role and status. Its condition
-- is the same text as this function's, so the planner answered from that index alone, and looking for one player in an
-- index ordered by agent reads the whole club's part of it.
--
-- NOW. The membership is read first, by (club_id, user_id), and then judged. The rule is word for word the same. On
-- production's rows, read only: 7,444 blocks for the same 1,527 members and the same 875 answers.
--
-- Read only. Nothing the poker engine reads or writes is altered.
--
-- @standalone-clubs: one rule for every club, in a union or not.
-- @replaces-md5: public.fn_cashier_member_is_active(uuid,uuid)=2cabb4a5d0eb8e1cbb32d25cf4c4fa34
-- @live-proof: md5(pg_get_functiondef('public.fn_cashier_member_is_active(uuid,uuid)'::regprocedure)) = 'febf729e886678ab23d7cb45772f8ac7'
-- @live-proof: NOT has_function_privilege('authenticated', 'public.fn_cashier_member_is_active(uuid,uuid)', 'EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.fn_cashier_member_is_active(uuid,uuid)'::regprocedure)) IS DISTINCT FROM '2cabb4a5d0eb8e1cbb32d25cf4c4fa34' THEN
    RAISE EXCEPTION 'not the definition this was written against: public.fn_cashier_member_is_active(uuid,uuid)';
  END IF;
END $pre$;

CREATE OR REPLACE FUNCTION public.fn_cashier_member_is_active(p_club uuid, p_user uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 -- The one membership is read first, by its own key. Asked together, the state rule below let the planner answer from
 -- club_members_cashier_tree_idx, which holds the club by agent: every asking read the whole club's index.
 WITH m AS MATERIALIZED (
  SELECT c.club_id, c.user_id, c.role, c.status FROM public.club_members c WHERE c.club_id=p_club AND c.user_id=p_user
 )
 SELECT EXISTS (
  SELECT 1 FROM m
   WHERE NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id=m.user_id AND p.status='deleted')
   AND coalesce(m.status,'active') IN ('active','approved')
   AND (coalesce(m.role,'player') NOT IN ('super_agent','agent','sub_agent')
    OR EXISTS (SELECT 1 FROM public.agents a WHERE a.club_id=m.club_id
     AND a.user_id=m.user_id AND a.status='active'))
 )
$function$;
REVOKE ALL ON FUNCTION public.fn_cashier_member_is_active(uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cashier_member_is_active(uuid,uuid) TO service_role;

-- @probe-for: public.fn_cashier_member_is_active
DO $probe$
DECLARE
  v_wrong bigint;
BEGIN
  IF public.fn_cashier_member_is_active(gen_random_uuid(), gen_random_uuid()) IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'somebody who is no member is an active one';
  END IF;
  -- Real memberships, judged by the rule as it was written before.
  SELECT count(*) INTO v_wrong
    FROM (SELECT * FROM public.club_members LIMIT 300) m
   WHERE public.fn_cashier_member_is_active(m.club_id, m.user_id) IS DISTINCT FROM (
     NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = m.user_id AND p.status = 'deleted')
     AND COALESCE(m.status, 'active') IN ('active', 'approved')
     AND (COALESCE(m.role, 'player') NOT IN ('super_agent', 'agent', 'sub_agent')
       OR EXISTS (SELECT 1 FROM public.agents a WHERE a.club_id = m.club_id AND a.user_id = m.user_id AND a.status = 'active')));
  IF v_wrong <> 0 THEN
    RAISE EXCEPTION '% memberships are judged differently', v_wrong;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
