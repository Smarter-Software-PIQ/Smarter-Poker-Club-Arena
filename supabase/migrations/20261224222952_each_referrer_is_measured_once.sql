-- 20261224222952_each_referrer_is_measured_once.sql
--
-- READY FOR AGENT MEASURES EACH REFERRER ONCE.
--
-- 20261224141647 shipped smarter_private.referral_four_plus_players. Its outer
-- test, "4 or more verified", reads only the grouping column, so the planner
-- moved it below the GROUP BY and ran referral_quality once per invited member
-- instead of once per referrer, the owner included. On KINGS CLUB that took 59
-- seconds and fn_club_referral_owner_overview ended in a statement timeout.
-- Fenced, the same question took 0.15 seconds on the live data.
--
-- Same rows, same columns, same order. No lock on any table, no money.
-- ROLLBACK: restore the prior body.
--
-- @replaces-md5: smarter_private.referral_four_plus_players(uuid)=26575ef5ad8bf0418e5905f4aedc36dc
-- @live-proof: position('EACH_REFERRER_IS_MEASURED_ONCE_20261224' in pg_get_functiondef('smarter_private.referral_four_plus_players(uuid)'::regprocedure)) > 0

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pin$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('smarter_private.referral_four_plus_players(uuid)', '26575ef5ad8bf0418e5905f4aedc36dc')
  ) AS reviewed(signature, pin) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.pin THEN
      RAISE EXCEPTION 'ready-for-agent-20261224: pre-image drift on %: got %',
        r.signature, md5(pg_get_functiondef(r.signature::regprocedure));
    END IF;
  END LOOP;
END $pin$;


CREATE OR REPLACE FUNCTION smarter_private.referral_four_plus_players(p_club_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  -- EACH_REFERRER_IS_MEASURED_ONCE_20261224: both steps are fenced. Unfenced, the
  -- planner moved the "4 verified" test below the grouping and measured a referrer
  -- once per player they invited: 59 seconds for a club of 475.
  WITH referrers AS MATERIALIZED (
    SELECT cm.invited_by AS referrer_id FROM public.club_members cm
     WHERE cm.club_id = p_club_id AND cm.invited_by IS NOT NULL AND cm.invited_by <> cm.user_id
       AND cm.status IN ('active', 'approved', 'automatic')
     GROUP BY cm.invited_by HAVING count(*) >= 4
  ), eligible AS MATERIALIZED (
    SELECT g.referrer_id FROM referrers g
      JOIN public.clubs cl ON cl.id = p_club_id AND cl.owner_id IS DISTINCT FROM g.referrer_id
      JOIN public.club_members me ON me.club_id = p_club_id AND me.user_id = g.referrer_id
       AND me.status IN ('active', 'approved', 'automatic')
       AND me.role NOT IN ('owner', 'co_owner', 'admin')
     WHERE NOT EXISTS (SELECT 1 FROM public.agents a
             WHERE a.club_id = p_club_id AND a.user_id = g.referrer_id AND a.status = 'active')
  ), measured AS MATERIALIZED (
    SELECT e.referrer_id, smarter_private.referral_quality(p_club_id, e.referrer_id) AS quality FROM eligible e
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object('user_id', c.referrer_id,
           'username', COALESCE(NULLIF(btrim(p.username), ''), 'Player'),
           'has_pending_request', EXISTS (SELECT 1 FROM public.club_referral_agent_requests ar
              WHERE ar.club_id = p_club_id AND ar.user_id = c.referrer_id AND ar.status = 'pending'))
           || c.quality ORDER BY (c.quality ->> 'verified')::integer DESC, c.referrer_id), '[]'::jsonb)
    FROM measured c
    LEFT JOIN public.profiles p ON p.id = c.referrer_id
   WHERE (c.quality ->> 'verified')::integer >= 4;
$function$;
REVOKE ALL ON FUNCTION smarter_private.referral_four_plus_players(uuid) FROM PUBLIC, anon, authenticated, service_role;

DO $postimage$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('smarter_private.referral_four_plus_players(uuid)', 'a371d7bb558398bfac6aef521cb6bc9c')
  ) AS reviewed(signature, pin) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.pin THEN
      RAISE EXCEPTION 'ready-for-agent-20261224: post-image drift on %: got %',
        r.signature, md5(pg_get_functiondef(r.signature::regprocedure));
    END IF;
  END LOOP;
END $postimage$;

-- @probe-for: smarter_private.referral_four_plus_players
DO $verify$
BEGIN
  BEGIN
    IF smarter_private.referral_four_plus_players('00000000-0000-4000-8000-00000000dead') IS DISTINCT FROM '[]'::jsonb THEN
      RAISE EXCEPTION 'verify: an unknown club was given referrers';
    END IF;
    RAISE EXCEPTION 'probe-unwind';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM IS DISTINCT FROM 'probe-unwind' THEN RAISE; END IF;
  END;
END $verify$;

COMMIT;
