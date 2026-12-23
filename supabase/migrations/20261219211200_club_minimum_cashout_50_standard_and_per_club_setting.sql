-- 20261219211200_club_minimum_cashout_50_standard_and_per_club_setting.sql
--
-- Owner direction (2026-12-19):
--   "AND MAKE IT SO THE MINIMUM CASH OUT IS 50 CHIPS. THIS IS THE STANDARD FOR
--    THE MIDWAY UNION AND ALL CLUBS INSIDE OF IT, BUT CLUBS SHOULD BE ABLE TO
--    SET THERE MINIMUM CASHOUT AMOUNT."
--
-- Design:
--   1. Midway Union (fade0000-0000-0000-0000-000000000001) records
--      unions.settings->>'min_cashout' = 50 as the union standard.
--   2. Every club resolves its effective minimum cashout through
--      public.fn_club_effective_min_cashout(club_id):
--        a. Club explicit override in public.clubs.settings->>'min_cashout'
--           (0 disables minimum; any finite 2dp amount >= 0 and <= 1,000,000,000).
--        b. Otherwise, the club's union standard in public.unions.settings->>'min_cashout'
--           (via clubs.union_id or public.union_clubs).
--        c. Otherwise, the 50.00-chip platform standard.
--   3. public.fn_cashier_cashout_transition enforces the effective minimum
--      atomically under the locked clubs row FOR UPDATE on new 'hold' requests
--      only (after idempotent replay lookup), so existing pending holds,
--      replays, approvals, cancellations, declines and expiries are never
--      disrupted if a club later raises its minimum.
--   4. public.fn_club_min_cashout_setting(p_club_id) lets any club member read
--      the effective minimum and source; public.fn_set_club_min_cashout lets
--      club owners, co-owners and admins update or reset only the 'min_cashout'
--      key of clubs.settings (preserving all other keys and firing
--      fn_audit_club_settings_change automatically).
--   5. Zero table/trigger/index DDL: ordinary migration, no ACCESS EXCLUSIVE
--      table lock, and fn_cashout_request_v2 keeps its exact contract hash.
--
-- @live-proof: (to_regprocedure('public.fn_club_effective_min_cashout(uuid)') IS NOT NULL AND to_regprocedure('public.fn_club_min_cashout_setting(uuid)') IS NOT NULL AND to_regprocedure('public.fn_set_club_min_cashout(uuid,numeric)') IS NOT NULL AND position('CLUB_MIN_CASHOUT_50_20261219' IN pg_get_functiondef('public.fn_cashier_cashout_transition(text,uuid,uuid,numeric,uuid,uuid,text)'::regprocedure)) > 0 AND COALESCE((SELECT (settings->>'min_cashout')::numeric FROM public.unions WHERE id = 'fade0000-0000-0000-0000-000000000001'), 50) = 50)
BEGIN;

SET LOCAL lock_timeout = '2s';

-- Pre-image pin for the live production body of fn_cashier_cashout_transition.
DO $preimage$
DECLARE
  v_sig constant text := 'public.fn_cashier_cashout_transition(text,uuid,uuid,numeric,uuid,uuid,text)';
  v_expected constant text := '4199d65c561012186a472f53ba43d2b6';
  v_actual text;
BEGIN
  SELECT md5(pg_get_functiondef(v_sig::regprocedure)) INTO v_actual;
  IF v_actual IS DISTINCT FROM v_expected THEN
    RAISE EXCEPTION 'club-min-cashout: pre-image drift on % (got %, expected %)',
      v_sig, v_actual, v_expected;
  END IF;
END $preimage$;

-- 1. Stamp Midway Union's 50-chip standard minimum cashout in unions.settings
--    without overwriting an explicit future value.
UPDATE public.unions
   SET settings = jsonb_set(
         coalesce(settings, '{}'::jsonb),
         '{min_cashout}',
         to_jsonb(50::numeric),
         true
       )
 WHERE id = 'fade0000-0000-0000-0000-000000000001'
   AND NOT (coalesce(settings, '{}'::jsonb) ? 'min_cashout');

-- 2. Private authoritative resolver for a club's effective minimum cashout.
CREATE OR REPLACE FUNCTION public.fn_club_effective_min_cashout(p_club_id uuid)
 RETURNS numeric
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_club_settings jsonb;
  v_union_id uuid;
  v_union_settings jsonb;
  v_raw text;
  v_val numeric;
BEGIN
  -- CLUB_MIN_CASHOUT_50_20261219
  IF p_club_id IS NULL THEN
    RETURN 50.00::numeric;
  END IF;

  SELECT c.settings, c.union_id
    INTO v_club_settings, v_union_id
    FROM public.clubs c
   WHERE c.id = p_club_id;

  IF NOT FOUND THEN
    RETURN 50.00::numeric;
  END IF;

  IF v_club_settings IS NOT NULL
     AND v_club_settings ? 'min_cashout'
     AND jsonb_typeof(v_club_settings -> 'min_cashout') = 'number' THEN
    v_raw := v_club_settings ->> 'min_cashout';
    BEGIN
      v_val := v_raw::numeric;
      IF v_val IS NOT NULL
         AND v_val::text NOT IN ('NaN', 'Infinity', '-Infinity')
         AND v_val >= 0
         AND v_val <= 1000000000
         AND v_val = round(v_val, 2) THEN
        RETURN round(v_val, 2);
      END IF;
    EXCEPTION WHEN others THEN
      NULL;
    END;
  END IF;

  IF v_union_id IS NULL THEN
    SELECT uc.union_id
      INTO v_union_id
      FROM public.union_clubs uc
     WHERE uc.club_id = p_club_id
     ORDER BY uc.joined_at ASC
     LIMIT 1;
  END IF;

  IF v_union_id IS NOT NULL THEN
    SELECT u.settings
      INTO v_union_settings
      FROM public.unions u
     WHERE u.id = v_union_id;

    IF v_union_settings IS NOT NULL
       AND v_union_settings ? 'min_cashout'
       AND jsonb_typeof(v_union_settings -> 'min_cashout') = 'number' THEN
      v_raw := v_union_settings ->> 'min_cashout';
      BEGIN
        v_val := v_raw::numeric;
        IF v_val IS NOT NULL
           AND v_val::text NOT IN ('NaN', 'Infinity', '-Infinity')
           AND v_val >= 0
           AND v_val <= 1000000000
           AND v_val = round(v_val, 2) THEN
          RETURN round(v_val, 2);
        END IF;
      EXCEPTION WHEN others THEN
        NULL;
      END;
    END IF;
  END IF;

  RETURN 50.00::numeric;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_club_effective_min_cashout(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- 3. Member-scoped reader for a club's minimum cashout setting and edit rights.
CREATE OR REPLACE FUNCTION public.fn_club_min_cashout_setting(p_club_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_club_settings jsonb;
  v_union_id uuid;
  v_union_settings jsonb;
  v_club_override numeric := NULL;
  v_default_min numeric := 50.00;
  v_effective numeric;
  v_source text;
  v_raw text;
  v_val numeric;
BEGIN
  -- CLUB_MIN_CASHOUT_50_20261219
  IF v_uid IS NULL OR p_club_id IS NULL THEN
    RETURN NULL;
  END IF;
  IF public.fn_club_role(v_uid, p_club_id) IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT c.settings, c.union_id
    INTO v_club_settings, v_union_id
    FROM public.clubs c
   WHERE c.id = p_club_id;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  IF v_union_id IS NULL THEN
    SELECT uc.union_id
      INTO v_union_id
      FROM public.union_clubs uc
     WHERE uc.club_id = p_club_id
     ORDER BY uc.joined_at ASC
     LIMIT 1;
  END IF;

  IF v_union_id IS NOT NULL THEN
    SELECT u.settings
      INTO v_union_settings
      FROM public.unions u
     WHERE u.id = v_union_id;

    IF v_union_settings IS NOT NULL
       AND v_union_settings ? 'min_cashout'
       AND jsonb_typeof(v_union_settings -> 'min_cashout') = 'number' THEN
      v_raw := v_union_settings ->> 'min_cashout';
      BEGIN
        v_val := v_raw::numeric;
        IF v_val IS NOT NULL
           AND v_val::text NOT IN ('NaN', 'Infinity', '-Infinity')
           AND v_val >= 0
           AND v_val <= 1000000000
           AND v_val = round(v_val, 2) THEN
          v_default_min := round(v_val, 2);
        END IF;
      EXCEPTION WHEN others THEN
        NULL;
      END;
    END IF;
  END IF;

  IF v_club_settings IS NOT NULL
     AND v_club_settings ? 'min_cashout'
     AND jsonb_typeof(v_club_settings -> 'min_cashout') = 'number' THEN
    v_raw := v_club_settings ->> 'min_cashout';
    BEGIN
      v_val := v_raw::numeric;
      IF v_val IS NOT NULL
         AND v_val::text NOT IN ('NaN', 'Infinity', '-Infinity')
         AND v_val >= 0
         AND v_val <= 1000000000
         AND v_val = round(v_val, 2) THEN
        v_club_override := round(v_val, 2);
      END IF;
    EXCEPTION WHEN others THEN
      NULL;
    END;
  END IF;

  v_effective := public.fn_club_effective_min_cashout(p_club_id);
  v_source := CASE
    WHEN v_club_override IS NOT NULL THEN 'club'
    WHEN v_union_id IS NOT NULL THEN 'union_default'
    ELSE 'standard_default'
  END;

  RETURN jsonb_build_object(
    'contract', 'club_min_cashout_setting.v1',
    'club_id', p_club_id,
    'min_cashout', v_effective,
    'club_min_cashout', v_club_override,
    'default_min_cashout', v_default_min,
    'source', v_source,
    'in_union', (v_union_id IS NOT NULL),
    'can_edit', public.fn_ca_is_club_staff(p_club_id, v_uid)
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_club_min_cashout_setting(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_club_min_cashout_setting(uuid) TO authenticated, service_role;

-- 4. Club staff writer: owner, co-owner or admin sets or resets clubs.settings.min_cashout.
CREATE OR REPLACE FUNCTION public.fn_set_club_min_cashout(
  p_club_id uuid,
  p_min_cashout numeric DEFAULT NULL::numeric
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_norm numeric := NULL;
  v_setting jsonb;
BEGIN
  -- CLUB_MIN_CASHOUT_50_20261219
  -- A dead session moves no money and changes no role or club rule.
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;

  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_signed_in');
  END IF;
  IF p_club_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'incomplete');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.clubs WHERE id = p_club_id) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'club_not_found');
  END IF;
  IF NOT public.fn_ca_is_club_staff(p_club_id, v_uid) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_a_club_admin');
  END IF;

  IF p_min_cashout IS NOT NULL THEN
    IF p_min_cashout::text IN ('NaN', 'Infinity', '-Infinity')
       OR p_min_cashout < 0
       OR p_min_cashout > 1000000000
       OR p_min_cashout <> round(p_min_cashout, 2) THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'invalid_amount');
    END IF;
    v_norm := round(p_min_cashout, 2);
  END IF;

  -- ONE KEY ONLY: never rewrite the whole settings jsonb document.
  IF v_norm IS NULL THEN
    UPDATE public.clubs
       SET settings = coalesce(settings, '{}'::jsonb) - 'min_cashout'
     WHERE id = p_club_id;
  ELSE
    UPDATE public.clubs
       SET settings = jsonb_set(
             coalesce(settings, '{}'::jsonb),
             '{min_cashout}',
             to_jsonb(v_norm),
             true
           )
     WHERE id = p_club_id;
  END IF;

  v_setting := public.fn_club_min_cashout_setting(p_club_id);
  RETURN jsonb_build_object(
    'ok', true,
    'club_id', p_club_id,
    'min_cashout', (v_setting -> 'min_cashout'),
    'club_min_cashout', (v_setting -> 'club_min_cashout'),
    'default_min_cashout', (v_setting -> 'default_min_cashout'),
    'source', (v_setting ->> 'source'),
    'in_union', (v_setting -> 'in_union')
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_set_club_min_cashout(uuid, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_set_club_min_cashout(uuid, numeric) TO authenticated, service_role;

-- 5. Enforce effective minimum cashout atomically inside fn_cashier_cashout_transition
--    on new 'hold' requests only (preserving live-session gate, replay receipts,
--    escalations, approvals, cancellations, declines and expiries).
CREATE OR REPLACE FUNCTION public.fn_cashier_cashout_transition(p_action text, p_club_id uuid, p_cashout_id uuid, p_amount numeric, p_expected_actor_id uuid, p_op_id uuid, p_note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE bank_approval boolean:=false; escalated boolean:=false; actor uuid:=auth.uid();actual_role text;kind text;request_status text;v_release_type text;
 note text:=NULLIF(btrim(p_note),'');fingerprint jsonb;prior public.accounting_cashier_events%ROWTYPE;
 r public.cashout_requests%ROWTYPE;s public.chip_escrow%ROWTYPE;h public.accounting_cashier_events%ROWTYPE;
 e public.accounting_cashier_events%ROWTYPE;member public.club_members%ROWTYPE;agent public.agents%ROWTYPE;
 club public.clubs%ROWTYPE;wallet_before numeric;wallet_after numeric;agent_row_id uuid;assigned uuid;
 v_min_cashout numeric;
 request_id uuid:=p_cashout_id;escrow_id uuid;event_id uuid:=gen_random_uuid();invoice_id uuid:=gen_random_uuid();tx_id uuid:=gen_random_uuid();leg_id uuid;
 at_time timestamptz:=transaction_timestamp();issue_time timestamptz;leg_count int;rows_written int;persisted numeric;
 tx_type text;tx_note text;tx_from uuid;tx_to uuid;audience uuid[];payload jsonb;result jsonb;wallet_user uuid;
 old_category text:=current_setting('app.ledger_category',true);old_cp text:=current_setting('app.ledger_counterparty',true);
 old_entity text:=current_setting('app.ledger_counterparty_entity',true);old_key text:=current_setting('app.ledger_idempotency_key',true);
 old_settlement text:=current_setting('app.ledger_settlement',true);old_tournament text:=current_setting('app.ledger_tournament',true);
 old_hand text:=current_setting('app.ledger_hand_id',true);old_tournament_id text:=current_setting('app.ledger_tournament_id',true);
BEGIN
  -- A dead session moves no money and changes no role (20261211015845).
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;
  -- Serialize the existing agreement before any operation/hierarchy/row lock.
  -- Nested callers reacquire the same transaction lock; no new money path.
  IF p_club_id IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('agent-agreement:'||p_club_id::text,0));
  END IF;

 IF p_action IS NULL OR p_action NOT IN('hold','approval','release','expiry_refund') OR p_club_id IS NULL OR p_op_id IS NULL
  OR (p_action='hold' AND p_cashout_id IS NOT NULL) OR (p_action<>'hold' AND p_cashout_id IS NULL)
 THEN RAISE EXCEPTION 'cashier_intent_incomplete' USING ERRCODE='22023';END IF;
 IF p_action='expiry_refund' THEN
  IF actor IS NOT NULL OR p_expected_actor_id IS NOT NULL
  THEN RAISE EXCEPTION 'cashier_system_actor_required' USING ERRCODE='42501';END IF;
 ELSE
  IF actor IS NULL OR actor IS DISTINCT FROM p_expected_actor_id
  THEN RAISE EXCEPTION 'cashier_account_changed' USING ERRCODE='42501';END IF;
 END IF;
 IF p_amount IS NULL OR p_amount::text IN('NaN','Infinity','-Infinity') OR p_amount<=0
    OR p_amount>1000000000 OR p_amount<>round(p_amount,2)
 THEN RAISE EXCEPTION 'cashier_invalid_amount' USING ERRCODE='22023';END IF;
 fingerprint:=jsonb_build_object('action',p_action,'actor',actor,'club_id',p_club_id,'cashout_id',p_cashout_id,
   'amount',round(p_amount,2)::text,'note',note);
 PERFORM pg_advisory_xact_lock(hashtextextended('cashout-op:'||COALESCE(actor::text,'system')||':'||p_op_id::text,0));
 -- Hierarchy first: never take a request or wallet row before this scope lock.
 PERFORM pg_advisory_xact_lock(hashtextextended('cashier-hierarchy:'||p_club_id::text,0));
 SELECT * INTO club FROM public.clubs WHERE id=p_club_id FOR UPDATE;
 IF NOT FOUND OR club.owner_id IS NULL THEN RAISE EXCEPTION 'cashier_club_unavailable' USING ERRCODE='23514';END IF;
 SELECT * INTO prior FROM public.accounting_cashier_events WHERE actor_user_id IS NOT DISTINCT FROM actor AND op_id=p_op_id;
 IF FOUND THEN
  IF prior.operation_fingerprint IS DISTINCT FROM fingerprint
  THEN RAISE EXCEPTION 'cashier_operation_conflict' USING ERRCODE='22023';END IF;
  RETURN public.fn_cashier_operation_receipt(prior.id,true);
 END IF;
 IF note IS NOT NULL AND length(note)>2000 THEN RAISE EXCEPTION 'cashier_note_too_long' USING ERRCODE='22023'; END IF;
 -- Legacy chips alone cannot certify a canonical hold, delivery or replay.
 IF EXISTS(SELECT 1 FROM public.chip_transactions t WHERE t.metadata->>'op_id'=p_op_id::text
   AND t.transaction_type IN('cashout_request_escrow','cashout_approved','cashout_cancelled','cashout_denied','cashout_expired_refund')
   AND (t.from_user_id=actor OR t.to_user_id=actor OR (actor IS NULL AND t.transaction_type='cashout_expired_refund')))
 THEN RAISE EXCEPTION 'cashier_legacy_operation_unverified' USING ERRCODE='23514';END IF;
 IF current_setting('app.ledger_autoskip_club_members',true)='1' OR current_setting('app.ledger_autoskip_agents',true)='1'
 THEN RAISE EXCEPTION 'cashier_journal_is_suppressed' USING ERRCODE='23514';END IF;
 IF p_action='hold' THEN
  -- CLUB_MIN_CASHOUT_50_20261219
  v_min_cashout:=public.fn_club_effective_min_cashout(p_club_id);
  IF v_min_cashout>0 AND p_amount<v_min_cashout THEN
   RAISE EXCEPTION 'cashier_below_min_cashout'
    USING ERRCODE='23514',
          DETAIL=round(v_min_cashout,2)::text,
          HINT='cashier_below_min_cashout';
  END IF;
  SELECT agent_id INTO assigned FROM public.club_members WHERE club_id=p_club_id AND user_id=actor;
  PERFORM public.fn_cashier_lock_authority(p_club_id,actor,actor,COALESCE(assigned,club.owner_id));
  SELECT * INTO member FROM public.club_members WHERE club_id=p_club_id AND user_id=actor FOR UPDATE;
  IF NOT FOUND OR COALESCE(member.status,'active') NOT IN('active','approved')
    OR member.role NOT IN('owner','co_owner','admin','super_agent','agent','sub_agent','player','member')
  THEN RAISE EXCEPTION 'cashier_player_wallet_unavailable' USING ERRCODE='42501';END IF;
  actual_role:=member.role;assigned:=COALESCE(member.agent_id,club.owner_id);
  IF assigned IS NULL OR assigned=actor OR public.fn_club_cashier_can_transact(p_club_id,assigned,actor) IS NOT TRUE
    OR COALESCE(public.fn_club_bank_role(p_club_id,assigned),'') NOT IN('owner','co_owner','admin','super_agent','agent','sub_agent')
  THEN RAISE EXCEPTION 'cashier_assigned_cashier_unavailable' USING ERRCODE='42501';END IF;
  IF EXISTS(SELECT 1 FROM public.cashout_requests WHERE club_id=p_club_id AND player_id=actor AND status='pending')
  THEN RAISE EXCEPTION 'cashier_pending_request_exists' USING ERRCODE='23514';END IF;
  request_id:=gen_random_uuid();escrow_id:=gen_random_uuid();kind:='hold';request_status:='pending';wallet_user:=actor;
  wallet_before:=member.chip_balance;
 ELSE
  SELECT * INTO r FROM public.cashout_requests WHERE id=p_cashout_id FOR UPDATE;
  IF NOT FOUND OR r.club_id IS DISTINCT FROM p_club_id OR r.amount IS DISTINCT FROM p_amount
  THEN RAISE EXCEPTION 'cashier_request_intent_mismatch' USING ERRCODE='22023';END IF;
  IF r.status IS DISTINCT FROM 'pending' THEN RAISE EXCEPTION 'cashier_request_already_terminal' USING ERRCODE='23514';END IF;
  SELECT * INTO s FROM public.chip_escrow WHERE cashout_request_id=r.id FOR UPDATE;
  IF NOT FOUND OR s.club_id IS DISTINCT FROM r.club_id OR s.player_id IS DISTINCT FROM r.player_id
    OR s.amount IS DISTINCT FROM r.amount OR s.table_id IS NOT NULL OR s.released_at IS NOT NULL OR s.release_type IS NOT NULL
    OR s.locked_at IS DISTINCT FROM r.created_at
  THEN RAISE EXCEPTION 'cashier_escrow_unverified' USING ERRCODE='23514';END IF;
  SELECT * INTO h FROM public.accounting_cashier_events WHERE cashout_id=r.id AND event_slot='hold';
  IF NOT FOUND THEN RAISE EXCEPTION 'cashier_legacy_hold_unverified' USING ERRCODE='23514';END IF;
  PERFORM public.fn_cashier_operation_receipt(h.id,true);
  escrow_id:=s.id;assigned:=r.agent_id;
  PERFORM public.fn_cashier_lock_authority(p_club_id,actor,r.player_id,assigned);
  escalated:=EXISTS(SELECT 1 FROM public.club_cashout_escalations WHERE cashout_id=r.id);
  IF p_action='expiry_refund' THEN kind:='expiry_refund';actual_role:='system';
  ELSIF p_action='release' AND actor=r.player_id THEN kind:='cancellation';
  ELSE
   actual_role:=public.fn_club_bank_role(p_club_id,actor);
   IF actor=r.player_id OR COALESCE(actual_role,'') NOT IN('owner','co_owner','admin','super_agent','agent','sub_agent')
      OR public.fn_club_cashier_can_transact(p_club_id,actor,r.player_id) IS NOT TRUE
   THEN RAISE EXCEPTION 'cashier_current_authority_required' USING ERRCODE='42501';END IF;
   IF escalated AND coalesce(public.fn_club_notice_role(p_club_id,actor),'') NOT IN ('owner','co_owner','admin') THEN RAISE EXCEPTION 'Escalated Cashouts Require Club Management' USING ERRCODE='42501'; END IF;
   kind:=CASE p_action WHEN 'approval' THEN 'approval' ELSE 'decline' END;
  END IF;
  request_status:=CASE kind WHEN 'approval' THEN 'approved' WHEN 'cancellation' THEN 'cancelled' WHEN 'decline' THEN 'rejected' ELSE 'expired' END;
  v_release_type:=CASE kind WHEN 'approval' THEN 'completed' ELSE request_status END;
  bank_approval:=kind='approval' AND escalated;
  IF bank_approval THEN
   wallet_before:=club.chip_treasury;wallet_user:=p_club_id;
  ELSIF kind='approval' THEN
   agent_row_id:=public.fn_ensure_agent_row(p_club_id,actor,actual_role);
   SELECT * INTO agent FROM public.agents WHERE id=agent_row_id AND club_id=p_club_id AND user_id=actor FOR UPDATE;
   IF NOT FOUND THEN RAISE EXCEPTION 'cashier_destination_wallet_unavailable' USING ERRCODE='23503';END IF;
   wallet_before:=agent.agent_wallet_balance;wallet_user:=actor;
  ELSE
   SELECT * INTO member FROM public.club_members WHERE club_id=p_club_id AND user_id=r.player_id FOR UPDATE;
   IF NOT FOUND THEN RAISE EXCEPTION 'cashier_refund_wallet_missing' USING ERRCODE='23503';END IF;
   IF kind='cancellation' THEN
    actual_role:=member.role;
    IF actual_role IS NULL OR actual_role NOT IN('owner','co_owner','admin','super_agent','agent','sub_agent','player','member')
    THEN RAISE EXCEPTION 'cashier_player_role_unavailable' USING ERRCODE='42501';END IF;
   END IF;
   wallet_before:=member.chip_balance;wallet_user:=r.player_id;
  END IF;
 END IF;
 IF wallet_before IS NULL OR wallet_before<0 OR wallet_before::text IN('NaN','Infinity','-Infinity') OR wallet_before<>round(wallet_before,2)
   OR (kind='hold' AND wallet_before<p_amount)
 THEN RAISE EXCEPTION 'cashier_wallet_balance_unverified' USING ERRCODE='23514';END IF;
 wallet_after:=wallet_before+CASE WHEN kind='hold' THEN -p_amount ELSE p_amount END;
 -- Ambient unrelated ledger context must never contaminate this custody leg.
 PERFORM set_config('app.ledger_settlement','',true);PERFORM set_config('app.ledger_tournament','',true);
 PERFORM set_config('app.ledger_hand_id','',true);PERFORM set_config('app.ledger_tournament_id','',true);
 PERFORM public.fn_ca_declare_ledger(CASE WHEN kind='hold' THEN 'escrow_hold' ELSE 'escrow_release' END,
  'escrow',escrow_id,NULL,'cashout:'||request_id::text||CASE WHEN kind='hold' THEN ':hold' ELSE ':release' END,NULL);
 IF bank_approval THEN
  UPDATE public.clubs SET chip_treasury=wallet_after,updated_at=at_time WHERE id=p_club_id RETURNING chip_treasury INTO persisted;
 ELSIF kind='approval' THEN
  UPDATE public.agents SET agent_wallet_balance=wallet_after,updated_at=at_time WHERE id=agent.id RETURNING agent_wallet_balance INTO persisted;
 ELSE
  UPDATE public.club_members SET chip_balance=wallet_after,updated_at=at_time WHERE club_id=member.club_id AND user_id=member.user_id RETURNING chip_balance INTO persisted;
 END IF;
 GET DIAGNOSTICS rows_written=ROW_COUNT;
 IF rows_written<>1 OR persisted IS DISTINCT FROM wallet_after THEN RAISE EXCEPTION 'cashier_wallet_write_missing' USING ERRCODE='23514';END IF;
 PERFORM set_config('app.ledger_category',COALESCE(old_category,''),true);PERFORM set_config('app.ledger_counterparty',COALESCE(old_cp,''),true);
 PERFORM set_config('app.ledger_counterparty_entity',COALESCE(old_entity,''),true);PERFORM set_config('app.ledger_idempotency_key',COALESCE(old_key,''),true);
 PERFORM set_config('app.ledger_settlement',COALESCE(old_settlement,''),true);PERFORM set_config('app.ledger_tournament',COALESCE(old_tournament,''),true);
 PERFORM set_config('app.ledger_hand_id',COALESCE(old_hand,''),true);PERFORM set_config('app.ledger_tournament_id',COALESCE(old_tournament_id,''),true);
 IF kind='hold' THEN
  INSERT INTO public.cashout_requests(id,club_id,player_id,agent_id,amount,status,player_note,created_at,updated_at)
   VALUES(request_id,p_club_id,actor,assigned,p_amount,'pending',note,at_time,at_time) RETURNING * INTO r;
  IF NOT FOUND THEN RAISE EXCEPTION 'cashier_request_write_missing' USING ERRCODE='23514';END IF;
  INSERT INTO public.chip_escrow(id,cashout_request_id,club_id,player_id,amount,locked_at)
   VALUES(escrow_id,request_id,p_club_id,actor,p_amount,at_time) RETURNING * INTO s;
  IF NOT FOUND THEN RAISE EXCEPTION 'cashier_escrow_write_missing' USING ERRCODE='23514';END IF;
 ELSE
  UPDATE public.chip_escrow SET released_at=at_time,release_type=v_release_type WHERE id=escrow_id RETURNING * INTO s;
  IF NOT FOUND THEN RAISE EXCEPTION 'cashier_escrow_write_missing' USING ERRCODE='23514';END IF;
  UPDATE public.cashout_requests SET status=request_status,
   agent_note=CASE WHEN kind IN('approval','decline') THEN note ELSE agent_note END,
   acknowledged_at=CASE WHEN kind IN('approval','decline') THEN at_time ELSE NULL END,
   completed_at=CASE WHEN kind='approval' THEN at_time ELSE NULL END,
   cancelled_at=CASE WHEN kind IN('cancellation','decline','expiry_refund') THEN at_time ELSE NULL END,updated_at=at_time
   WHERE id=request_id RETURNING * INTO r;
  IF NOT FOUND THEN RAISE EXCEPTION 'cashier_request_write_missing' USING ERRCODE='23514';END IF;
 END IF;
 SELECT count(*),(array_agg(id))[1] INTO leg_count,leg_id FROM public.chip_ledger
  WHERE idempotency_key='cashout:'||request_id::text||CASE WHEN kind='hold' THEN ':hold' ELSE ':release' END;
 IF leg_count<>1 THEN RAISE EXCEPTION 'cashier_physical_ledger_missing_or_duplicate' USING ERRCODE='23514';END IF;
 tx_type:=CASE kind WHEN 'hold' THEN 'cashout_request_escrow' WHEN 'approval' THEN 'cashout_approved'
   WHEN 'cancellation' THEN 'cashout_cancelled' WHEN 'decline' THEN 'cashout_denied' ELSE 'cashout_expired_refund' END;
 tx_note:=COALESCE(note,CASE kind WHEN 'hold' THEN 'Cash Out Requested. Chips Held In Escrow'
  WHEN 'approval' THEN CASE WHEN bank_approval THEN 'Cash Out Approved. Escrow Released Into The Club Chip Bank' ELSE 'Cash Out Approved. Escrow Released Into The Agent Wallet' END
  WHEN 'cancellation' THEN 'Cash Out Cancelled. Escrow Returned To Player'
  WHEN 'decline' THEN 'Cash Out Declined. Escrow Returned To Player' ELSE 'Stale Cash Out Expired. Escrow Returned To Player' END);
 tx_from:=CASE WHEN kind IN('hold','approval') THEN r.player_id ELSE actor END;
 tx_to:=CASE kind WHEN 'hold' THEN assigned WHEN 'approval' THEN actor ELSE r.player_id END;
 INSERT INTO public.chip_transactions(id,club_id,from_user_id,to_user_id,amount,transaction_type,notes,related_cashout_id,metadata,balance_after,created_at)
  VALUES(tx_id,p_club_id,tx_from,tx_to,p_amount,tx_type,tx_note,request_id,
   jsonb_build_object('op_id',p_op_id,'cashier_document_version',1,'event_id',event_id,'assigned_agent_id',assigned,
     'actor_user_id',actor,'actor_role',actual_role)||CASE WHEN bank_approval THEN jsonb_build_object('approval_destination','club_bank','destination_club_id',p_club_id) ELSE '{}'::jsonb END,wallet_after,at_time);
 GET DIAGNOSTICS rows_written=ROW_COUNT;
 IF rows_written<>1 THEN RAISE EXCEPTION 'cashier_transaction_write_missing' USING ERRCODE='23514';END IF;
 -- Owner rule (2026-11-24): club owners never receive notifications of other
 -- agents' downline payout requests or decisions unless the owner is the
 -- assigned agent, the acting decider, the payout was escalated to the club
 -- bank, or the assigned agent profile is missing (preserving cardinality>=2).
 SELECT array_agg(DISTINCT x ORDER BY x) INTO audience FROM unnest(
   ARRAY[r.player_id]
   ||CASE WHEN kind IN('approval','decline') THEN ARRAY[actor]
          WHEN assigned IS NOT NULL AND EXISTS(SELECT 1 FROM public.profiles ap WHERE ap.id=assigned) THEN ARRAY[assigned]
          ELSE ARRAY[club.owner_id] END
   ||CASE WHEN kind IN('approval','decline') AND assigned IS NOT NULL
        AND EXISTS(SELECT 1 FROM public.profiles ap WHERE ap.id=assigned)
      THEN ARRAY[assigned] ELSE ARRAY[]::uuid[] END
   ||CASE WHEN kind<>'hold' AND escalated THEN ARRAY[club.owner_id] ELSE ARRAY[]::uuid[] END) x;
 IF cardinality(audience)<2 OR EXISTS(SELECT 1 FROM unnest(audience) x WHERE x IS NULL OR NOT EXISTS(SELECT 1 FROM public.profiles p WHERE p.id=x))
 THEN RAISE EXCEPTION 'cashier_document_audience_unavailable' USING ERRCODE='23514';END IF;
 issue_time:=clock_timestamp();
 INSERT INTO public.accounting_cashier_events(id,contract_version,cashout_id,escrow_id,source_transaction_id,source_ledger_id,invoice_id,event_slot,event_kind,
  hold_event_id,hold_invoice_id,club_id,player_id,assigned_agent_id,actor_user_id,actor_role,ledger_actor_user_id,
  issuer_representative_id,issuer_name,player_name,audience_user_ids,op_id,operation_fingerprint,accepted_note,transaction_note,amount,
  ledger_from_type,ledger_from_entity_id,ledger_to_type,ledger_to_entity_id,wallet_owner_id,wallet_before,wallet_after,occurred_at,issued_at)
 VALUES(event_id,1,request_id,escrow_id,tx_id,leg_id,invoice_id,CASE WHEN kind='hold' THEN 'hold' ELSE 'terminal' END,kind,
  h.id,h.invoice_id,p_club_id,r.player_id,assigned,actor,actual_role,COALESCE(actor,'2d1cd6c3-5700-4af9-a271-d4863fdab20d'::uuid),
  club.owner_id,COALESCE(NULLIF(btrim(club.name),''),'Club'),public.fn_notify_display_name(r.player_id),audience,p_op_id,fingerprint,note,tx_note,p_amount,
  CASE WHEN kind='hold' THEN 'player_wallet' ELSE 'escrow' END,CASE WHEN kind='hold' THEN r.player_id ELSE escrow_id END,
  CASE kind WHEN 'hold' THEN 'escrow' WHEN 'approval' THEN CASE WHEN bank_approval THEN 'club_treasury' ELSE 'agent_wallet' END ELSE 'player_wallet' END,
  CASE kind WHEN 'hold' THEN escrow_id WHEN 'approval' THEN CASE WHEN bank_approval THEN p_club_id ELSE actor END ELSE r.player_id END,wallet_user,wallet_before,wallet_after,at_time,issue_time)
 RETURNING * INTO e;
 IF NOT FOUND THEN RAISE EXCEPTION 'cashier_event_write_missing' USING ERRCODE='23514';END IF;
 payload:=public.fn_cashier_event_payload(e);
 INSERT INTO public.settlement_invoices(id,club_id,invoice_type,from_entity_type,from_entity_id,to_entity_type,to_entity_id,
  gross_amount,net_amount,deductions,breakdown,status,chips_transferred,transferred_at,source_ledger_id,notes,created_at,updated_at)
 VALUES(invoice_id,p_club_id,'cashier_cashout','club',p_club_id::text,'player',r.player_id::text,p_amount,p_amount,0,
  jsonb_build_object('kind','cashier_cashout','cashier',payload),CASE WHEN kind='hold' THEN 'generated' ELSE 'paid' END,kind<>'hold',
  CASE WHEN kind='hold' THEN NULL ELSE at_time END,leg_id,'Recorded cashier chip custody event.',issue_time,issue_time);
 GET DIAGNOSTICS rows_written=ROW_COUNT;
 IF rows_written<>1 THEN RAISE EXCEPTION 'cashier_invoice_write_missing' USING ERRCODE='23514';END IF;
 -- Read stored rows after all triggers; RETURNING alone cannot establish survival.
 IF bank_approval THEN SELECT chip_treasury INTO persisted FROM public.clubs WHERE id=p_club_id;
 ELSIF kind='approval' THEN SELECT agent_wallet_balance INTO persisted FROM public.agents WHERE id=agent.id AND club_id=p_club_id AND user_id=actor;
 ELSE SELECT chip_balance INTO persisted FROM public.club_members WHERE club_id=member.club_id AND user_id=member.user_id AND club_id=p_club_id AND user_id=wallet_user;END IF;
 IF NOT FOUND OR persisted IS DISTINCT FROM wallet_after THEN RAISE EXCEPTION 'cashier_wallet_write_changed' USING ERRCODE='23514';END IF;
 result:=public.fn_cashier_operation_receipt(event_id,false);
 RETURN result;
END $function$;

REVOKE ALL ON FUNCTION public.fn_cashier_cashout_transition(text, uuid, uuid, numeric, uuid, uuid, text) FROM PUBLIC, anon, authenticated, service_role;

-- @probe-for: public.fn_club_effective_min_cashout
DO $probe$
DECLARE v_val numeric;
BEGIN
  v_val := public.fn_club_effective_min_cashout(gen_random_uuid());
  IF v_val IS DISTINCT FROM 50.00::numeric THEN
    RAISE EXCEPTION 'fn_club_effective_min_cashout probe unexpected: %', v_val;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_club_min_cashout_setting
DO $probe$
DECLARE v_res jsonb;
BEGIN
  v_res := public.fn_club_min_cashout_setting(gen_random_uuid());
  IF v_res IS NOT NULL THEN
    RAISE EXCEPTION 'fn_club_min_cashout_setting probe unexpected: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_set_club_min_cashout
DO $probe$
DECLARE v_res jsonb;
BEGIN
  BEGIN
    v_res := public.fn_set_club_min_cashout(gen_random_uuid(), 50);
    IF v_res ->> 'ok' IS DISTINCT FROM 'false' THEN
      RAISE EXCEPTION 'fn_set_club_min_cashout probe unexpected: %', v_res;
    END IF;
  EXCEPTION WHEN SQLSTATE '28000' THEN
    NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_cashier_cashout_transition
DO $probe$
BEGIN
  BEGIN
    PERFORM public.fn_cashier_cashout_transition('hold', gen_random_uuid(), NULL, 10, gen_random_uuid(), gen_random_uuid(), NULL);
  EXCEPTION WHEN SQLSTATE '42501' OR SQLSTATE '28000' THEN
    NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $postimage$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_cashier_cashout_transition(text,uuid,uuid,numeric,uuid,uuid,text)', 'bf5c5df41d7e7189fbf01c1c0f577baa')
  ) AS t(sig, expected) LOOP
    IF md5(pg_get_functiondef(r.sig::regprocedure)) IS DISTINCT FROM r.expected THEN
      RAISE EXCEPTION 'club-min-cashout: post-image drift on % (got %, expected %)',
        r.sig, md5(pg_get_functiondef(r.sig::regprocedure)), r.expected;
    END IF;
  END LOOP;
END $postimage$;

DO $postcheck$
BEGIN
  IF position('CLUB_MIN_CASHOUT_50_20261219' IN pg_get_functiondef('public.fn_club_effective_min_cashout(uuid)'::regprocedure)) = 0
     OR position('CLUB_MIN_CASHOUT_50_20261219' IN pg_get_functiondef('public.fn_club_min_cashout_setting(uuid)'::regprocedure)) = 0
     OR position('CLUB_MIN_CASHOUT_50_20261219' IN pg_get_functiondef('public.fn_set_club_min_cashout(uuid,numeric)'::regprocedure)) = 0
     OR position('CLUB_MIN_CASHOUT_50_20261219' IN pg_get_functiondef('public.fn_cashier_cashout_transition(text,uuid,uuid,numeric,uuid,uuid,text)'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'club-min-cashout: post-check marker missing';
  END IF;
  IF EXISTS (
    SELECT 1
      FROM pg_proc p
     WHERE p.oid IN (
       'public.fn_club_effective_min_cashout(uuid)'::regprocedure,
       'public.fn_cashier_cashout_transition(text,uuid,uuid,numeric,uuid,uuid,text)'::regprocedure
     )
       AND (NOT p.prosecdef OR p.proacl::text IS DISTINCT FROM '{postgres=X/postgres}')
  ) THEN
    RAISE EXCEPTION 'club-min-cashout: private SECURITY DEFINER or ACL post-check failed';
  END IF;
  IF EXISTS (
    SELECT 1
      FROM pg_proc p
     WHERE p.oid IN (
       'public.fn_club_min_cashout_setting(uuid)'::regprocedure,
       'public.fn_set_club_min_cashout(uuid,numeric)'::regprocedure
     )
       AND (NOT p.prosecdef
            OR has_function_privilege('anon', p.oid, 'EXECUTE')
            OR NOT has_function_privilege('authenticated', p.oid, 'EXECUTE')
            OR NOT has_function_privilege('service_role', p.oid, 'EXECUTE'))
  ) THEN
    RAISE EXCEPTION 'club-min-cashout: public RPC SECURITY DEFINER or ACL post-check failed';
  END IF;
END $postcheck$;

COMMIT;
