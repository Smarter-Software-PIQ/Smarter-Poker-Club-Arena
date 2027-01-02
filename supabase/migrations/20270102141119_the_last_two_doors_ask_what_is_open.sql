-- 20270102141119_the_last_two_doors_ask_what_is_open.sql
--
-- THE LAST TWO DOORS ASK WHAT IS OPEN (2027-01-02).
--
-- WHY. Found while reading every door for what 20270102132029 and 20270102135841 fix.
--   1. union_owner_leaves_with_the_union kept a union's owner inside a club for ever when he had once been an agent there:
--      it asked whether the record exists. The club keeps that record for good.
--   2. fn_ca_launch_cashier_assert_drained, which a launch reset calls before it starts and before it is undone, refused
--      while any cash out ever approved was on record. Approved is the last status a cash out has.
-- WHAT. The first asks smarter_private.agent_record_open, as the removal from a club and the closing of an account do: chips,
-- promo chips, credit or unpaid commission still hold him. When he leaves, his agent record is suspended and kept, as after a
-- removal. The second counts an approved cash out only while it has no completion. No chip moves and no row is written by
-- installing it.
-- @standalone-clubs: the first is about leaving a union; the second is the same for every club.
-- @replaces-md5: smarter_private.union_owner_leaves_with_the_union()=3009579db1fd95c96eab7737d9dce798
-- @replaces-md5: public.fn_ca_launch_cashier_assert_drained(uuid)=887354154520f422db221f858f4cfa85
-- @live-proof: md5(pg_get_functiondef('smarter_private.union_owner_leaves_with_the_union()'::regprocedure)) = 'f592e609e9105ba960ea9020b58fa40e'
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_launch_cashier_assert_drained(uuid)'::regprocedure)) = '4f85d88c8fb01cde68e3343b0113555a'
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $before$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('smarter_private.union_owner_leaves_with_the_union()', '3009579db1fd95c96eab7737d9dce798'),
    ('public.fn_ca_launch_cashier_assert_drained(uuid)', '887354154520f422db221f858f4cfa85')) x(sig, was)
  LOOP
    IF md5(pg_get_functiondef(r.sig::regprocedure)) IS DISTINCT FROM r.was THEN
      RAISE EXCEPTION 'FENCE_PREIMAGE_MISMATCH: %', r.sig;
    END IF;
  END LOOP;
END
$before$;

CREATE OR REPLACE FUNCTION smarter_private.union_owner_leaves_with_the_union()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
DECLARE
  v_owner uuid;
  v_row public.club_members%ROWTYPE;
  v_previous text := COALESCE(current_setting('app.club_membership_lifecycle_write', true), '');
BEGIN
  IF TG_OP = 'UPDATE'
     AND (NEW.union_id, NEW.club_id) IS NOT DISTINCT FROM (OLD.union_id, OLD.club_id) THEN
    RETURN NULL;
  END IF;

  SELECT u.owner_id INTO v_owner FROM public.unions u WHERE u.id = OLD.union_id;
  IF v_owner IS NULL
     -- The club itself is being deleted, or it is his own club.
     OR NOT EXISTS (SELECT 1 FROM public.clubs c
                     WHERE c.id = OLD.club_id AND c.owner_id IS DISTINCT FROM v_owner)
     -- Still in a union he owns.
     OR EXISTS (SELECT 1 FROM public.union_clubs uc JOIN public.unions u ON u.id = uc.union_id
                 WHERE uc.club_id = OLD.club_id AND u.owner_id = v_owner) THEN
    RETURN NULL;
  END IF;

  SELECT * INTO v_row FROM public.club_members cm
   WHERE cm.club_id = OLD.club_id AND cm.user_id = v_owner
   FOR UPDATE;
  IF NOT FOUND
     OR v_row.membership_lifecycle_status <> 'active'
     OR COALESCE(v_row.status, 'active') NOT IN ('active', 'approved')
     OR v_row.role IS DISTINCT FROM 'player'
     -- A member before the club ever entered the union: his own choice.
     OR v_row.joined_at IS NULL OR OLD.joined_at IS NULL OR v_row.joined_at < OLD.joined_at
     OR abs(COALESCE(v_row.chip_balance, 0)) + abs(COALESCE(v_row.promo_balance, 0))
        + abs(COALESCE(v_row.held_chips, 0)) + abs(COALESCE(v_row.locked_chips, 0))
        + abs(COALESCE(v_row.credit_used, 0)) + abs(COALESCE(v_row.diamonds, 0)) <> 0
     -- The club keeps the record of everybody who was ever an agent. Only what is still open on it holds him.
     OR cardinality(smarter_private.agent_record_open(OLD.club_id, v_owner)) > 0
     OR EXISTS (SELECT 1 FROM public.club_members d
                 WHERE d.club_id = OLD.club_id AND d.membership_lifecycle_status = 'active'
                   AND (d.agent_id = v_owner OR d.parent_agent_id = v_owner))
     OR EXISTS (SELECT 1 FROM public.table_seats ts JOIN public.tables t ON t.id = ts.table_id
                 WHERE t.club_id = OLD.club_id AND ts.user_id = v_owner AND ts.left_at IS NULL)
     OR EXISTS (SELECT 1 FROM public.tournament_players tp
                  JOIN public.tournaments tr ON tr.id = tp.tournament_id
                 WHERE tr.club_id = OLD.club_id AND tp.user_id = v_owner
                   AND lower(COALESCE(tp.status::text, '')) IN ('registered', 'playing')
                   -- An entry of an event that is over is a record, whatever its row still says.
                   AND lower(COALESCE(tr.status::text, '')) NOT IN ('completed', 'cancelled', 'canceled')) THEN
    RETURN NULL;
  END IF;

  INSERT INTO public.audit_trail(
    actor_id, actor_role, action, target_type, target_id, club_id, before_state, after_state, reason
  ) VALUES (
    COALESCE(auth.uid(), v_owner), 'system', 'depart_club_member', 'membership', v_owner, OLD.club_id,
    jsonb_build_object('role', v_row.role, 'status', v_row.status, 'membership_lifecycle_status', 'active'),
    jsonb_build_object('departed', true, 'membership_lifecycle_status', 'departed'),
    'The Club Left The Union, So The Union Owner''s Membership Ended'
  );

  PERFORM set_config('app.club_membership_lifecycle_write', 'depart', true);
  UPDATE public.club_members cm
     SET status = 'suspended',
         is_active = false,
         membership_lifecycle_status = 'departed',
         departed_at = clock_timestamp(),
         departed_by = v_owner,
         departure_reason = 'The Club Left The Union',
         updated_at = clock_timestamp()
   WHERE cm.club_id = OLD.club_id AND cm.user_id = v_owner;
  PERFORM set_config('app.club_membership_lifecycle_write', v_previous, true);
  -- He runs nothing while he is away, as after any removal. The record stays.
  UPDATE public.agents a SET status = 'suspended', updated_at = now()
   WHERE a.club_id = OLD.club_id AND a.user_id = v_owner AND a.status = 'active';
  RETURN NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_launch_cashier_assert_drained(p_operation uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE o public.ca_launch_reset_operations%ROWTYPE;
BEGIN
 IF public.fn_caller_is_engine() IS NOT TRUE OR public.fn_platform_frozen() IS NOT TRUE THEN
  RAISE EXCEPTION 'LAUNCH_CASHIER_REQUIRES_ENGINE_AND_FREEZE' USING ERRCODE='42501'; END IF;
 SELECT * INTO o FROM public.ca_launch_reset_operations WHERE operation_id=p_operation FOR UPDATE;
 IF NOT FOUND OR o.state NOT IN('captured','executed') THEN
  RAISE EXCEPTION 'LAUNCH_CASHIER_OPERATION_REQUIRED'; END IF;
 -- Never cancel a funded hold by changing its status. The original custody
 -- refund must finish before closing positions are captured.
 IF EXISTS(SELECT 1 FROM public.cashout_requests WHERE club_id=ANY(o.scoped_club_ids)
  -- An approved cash out is finished: its chips moved when it was approved.
  AND (status IN('pending','cancelling','completing') OR (status='approved' AND completed_at IS NULL)))
 OR EXISTS(SELECT 1 FROM public.chip_requests WHERE club_id=ANY(o.scoped_club_ids) AND status='pending')
 OR EXISTS(SELECT 1 FROM public.credit_requests WHERE club_id=ANY(o.scoped_club_ids) AND status='pending')
 OR EXISTS(SELECT 1 FROM public.cashier_rpc_operation_intents WHERE club_id=ANY(o.scoped_club_ids) AND receipt IS NULL)
 OR EXISTS(SELECT 1 FROM public.chip_escrow e JOIN public.cashout_requests r ON r.id=e.cashout_request_id WHERE r.club_id=ANY(o.scoped_club_ids) AND e.released_at IS NULL)
 THEN RAISE EXCEPTION 'LAUNCH_CASHIER_ORIGINAL_REQUEST_DRAIN_REQUIRED' USING ERRCODE='55006'; END IF;
END $function$;

REVOKE ALL ON FUNCTION smarter_private.union_owner_leaves_with_the_union() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_ca_launch_cashier_assert_drained(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Each runs once before this commits and writes nothing. Whole cases run on real PostgreSQL in
-- tests/unit/theLastTwoDoorsAskWhatIsOpen.pg.test.ts.
-- @probe-for: public.fn_ca_launch_cashier_assert_drained
-- @probe-for: smarter_private.union_owner_leaves_with_the_union
DO $probe$
DECLARE v_said text;
BEGIN
  BEGIN PERFORM public.fn_ca_launch_cashier_assert_drained(gen_random_uuid());
  EXCEPTION WHEN OTHERS THEN v_said := SQLERRM; END;
  IF coalesce(v_said, '') NOT IN ('LAUNCH_CASHIER_REQUIRES_ENGINE_AND_FREEZE', 'LAUNCH_CASHIER_OPERATION_REQUIRED') THEN
    RAISE EXCEPTION 'a launch that does not exist was let through: %', v_said; END IF;
  -- A trigger body: the proof is that it is wired where it was, and that what it asks answers for nobody.
  IF NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgfoid = 'smarter_private.union_owner_leaves_with_the_union()'::regprocedure AND t.tgenabled <> 'D') THEN
    RAISE EXCEPTION 'union_owner_leaves_with_the_union is not wired'; END IF;
  IF cardinality(smarter_private.agent_record_open(gen_random_uuid(), gen_random_uuid())) <> 0 THEN RAISE EXCEPTION 'something is open for nobody'; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
