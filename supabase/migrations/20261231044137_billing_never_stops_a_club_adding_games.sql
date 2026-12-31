-- 20261231044137_billing_never_stops_a_club_adding_games.sql
--
-- A CLUB'S GAMES NEVER WAIT ON BILLING (2026-12-31)
--
-- The owner, 2026-12-30: "I should not ever have to manually approve a
-- tournament or anything else inside a club ... THEY CAN ADD ANY AND ALL
-- TOURNAMENTS, CASH GAMES ETC WITHOUT REQUIRING APPROVAL OR AUTHORIZATION OR
-- ANYTHING ELSE."
--
-- Today nothing waits: the Diamond commerce admission records and proceeds
-- (32,900 decisions, none refused). But opening a table, creating a tournament
-- and saving a schedule all ask it, and one setting,
-- ca_commerce_settings.admission_enforced_from, would have turned those answers
-- into refusals for every club without a paid entitlement, which is every
-- standalone club outside its trial. No club would have been told why its games
-- stopped.
--
-- fn_ca_commerce_admission_decide now always allows a club to open a table or
-- create a tournament or schedule, whatever that setting says. What the check
-- would have answered is still returned and recorded (would_allow), so the
-- report keeps its numbers. Member capacity, insurance and union tools are
-- unchanged.
--
-- Read only function; no row is written.
--
-- Regression: tests/unit/billingNeverStopsAClubAddingGames.pg.test.ts and
-- tests/a-club-never-needs-approval-to-add-a-game.law.test.ts.
--
-- @replaces-md5: public.fn_ca_commerce_admission_decide(text,uuid,text)=c2055aa62d88160eda580cc8738bbb72
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_commerce_admission_decide(text,uuid,text)'::regprocedure)) = 'b0d1aac3beb315473b8e73a2a5b67d38'

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_commerce_admission_decide(text,uuid,text)'::regprocedure)) <> 'c2055aa62d88160eda580cc8738bbb72' THEN
    RAISE EXCEPTION 'fn_ca_commerce_admission_decide is not the pinned text';
  END IF;
END $pre$;

CREATE OR REPLACE FUNCTION public.fn_ca_commerce_admission_decide(p_scope_kind text, p_scope_id uuid, p_action text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_settings public.ca_commerce_settings;
  v_enforced boolean;
  v_in_trial boolean;
  v_ent public.ca_commerce_entitlements;
  v_kind text;
  v_allowed boolean;
  v_reason text;
  v_roster integer;
BEGIN
  SELECT * INTO v_settings FROM public.ca_commerce_settings WHERE id = 1;
  v_enforced := v_settings.admission_enforced_from IS NOT NULL AND v_settings.admission_enforced_from <= now();
  IF p_scope_kind = 'club' AND EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = p_scope_id AND COALESCE(c.is_platform, false)) THEN
    RETURN jsonb_build_object('allowed', true, 'would_allow', true, 'enforced', v_enforced, 'reason', 'platform_scope');
  END IF;
  v_in_trial := public.fn_ca_commerce_in_trial(p_scope_kind, p_scope_id);
  v_kind := CASE p_action
    WHEN 'approve_member' THEN 'capacity'
    WHEN 'join_member' THEN 'capacity'
    WHEN 'open_table' THEN 'capacity'
    WHEN 'create_tournament' THEN 'capacity'
    WHEN 'union_tools' THEN 'union_back_office'
    WHEN 'club_insurance' THEN 'club_insurance_module'
    WHEN 'union_insurance' THEN 'union_insurance_module'
    ELSE NULL END;
  IF v_kind IS NULL THEN
    RETURN jsonb_build_object('allowed', true, 'would_allow', true, 'enforced', v_enforced, 'reason', 'unpriced_action');
  END IF;
  SELECT * INTO v_ent FROM public.ca_commerce_entitlements e
   WHERE e.scope_kind = p_scope_kind AND e.scope_id = p_scope_id AND e.kind = v_kind AND e.state = 'effective'
     AND e.starts_at <= now() AND (e.ends_at IS NULL OR e.ends_at > now())
   ORDER BY e.ends_at DESC NULLS FIRST LIMIT 1;
  IF v_in_trial THEN
    v_allowed := true; v_reason := 'trial';
  ELSIF v_ent.id IS NULL THEN
    v_allowed := false; v_reason := 'no_effective_entitlement';
  ELSIF p_action IN ('approve_member', 'join_member') THEN
    v_roster := public.fn_ca_commerce_roster_count(p_scope_id);
    v_allowed := v_roster < v_ent.capacity;
    v_reason := CASE WHEN v_allowed THEN 'within_capacity' ELSE 'capacity_reached' END;
  ELSE
    v_allowed := true; v_reason := 'entitled';
  END IF;
  -- A CLUB'S GAMES NEVER WAIT ON BILLING (owner, 2026-12-30): "THEY CAN ADD ANY
  -- AND ALL TOURNAMENTS, CASH GAMES ETC WITHOUT REQUIRING APPROVAL OR
  -- AUTHORIZATION OR ANYTHING ELSE." What it would have said is still recorded.
  RETURN jsonb_build_object('allowed', v_allowed OR NOT v_enforced
      OR (p_scope_kind = 'club' AND p_action IN ('open_table', 'create_tournament')),
    'would_allow', v_allowed, 'enforced', v_enforced,
    'reason', v_reason, 'entitlement_id', v_ent.id, 'capacity', v_ent.capacity, 'roster_count', v_roster, 'trial', v_in_trial);
END $function$;

-- As production has it: only the functions that call it, which run as the owner.
REVOKE ALL ON FUNCTION public.fn_ca_commerce_admission_decide(text, uuid, text)
  FROM PUBLIC, anon, authenticated;

-- @probe-for: public.fn_ca_commerce_admission_decide
DO $probe$
BEGIN
  IF (public.fn_ca_commerce_admission_decide('club', gen_random_uuid(), 'open_table')->>'allowed')::boolean IS DISTINCT FROM true
     OR (public.fn_ca_commerce_admission_decide('club', gen_random_uuid(), 'create_tournament')->>'allowed')::boolean IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'a club was refused a game';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $post$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_commerce_admission_decide(text,uuid,text)'::regprocedure)) <> 'b0d1aac3beb315473b8e73a2a5b67d38' THEN
    RAISE EXCEPTION 'fn_ca_commerce_admission_decide was not installed as reviewed';
  END IF;
  IF has_function_privilege('authenticated', 'public.fn_ca_commerce_admission_decide(text,uuid,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'fn_ca_commerce_admission_decide grants are wrong';
  END IF;
END $post$;

COMMIT;
