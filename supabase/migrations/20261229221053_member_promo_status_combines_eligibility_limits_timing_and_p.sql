-- The status card used to infer credits by dividing a fee target, then fetch
-- dates separately. Use one statement snapshot and the same readers as hold.
-- @live-proof: to_regprocedure('public.fn_ca_member_promo_status(uuid,uuid)') IS NOT NULL AND has_function_privilege('authenticated','public.fn_ca_member_promo_status(uuid,uuid)','execute') AND NOT has_function_privilege('anon','public.fn_ca_member_promo_status(uuid,uuid)','execute') AND NOT has_function_privilege('authenticated','smarter_private.member_promo_status(uuid,uuid)','execute')
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE FUNCTION smarter_private.member_promo_status(p_club_id uuid, p_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
 SET timezone TO 'UTC'
AS $function$
DECLARE
  as_of timestamptz := statement_timestamp();
  s jsonb;
  rules jsonb;
  caps jsonb;
  member_role text;
  assigned uuid;
  cashier_ok boolean;
  created timestamptz;
  first_credit timestamptz;
  unplayed_due timestamptz;
  eligible timestamptz;
  payout timestamptz;
  cooldown timestamptz;
  hours integer;
  pending integer;
  received numeric;
  fees_left numeric;
  qualifying numeric := 0;
  principal_credit numeric := 0;
  fees_window numeric := 0;
  days_window integer := 0;
  window_start timestamptz;
  cap numeric;
  spent numeric;
  allowance numeric;
  minimum numeric;
  per_request numeric;
  daily numeric;
  used_today numeric;
  wallet numeric;
  cashable numeric;
  ordinary numeric;
  held numeric;
  remaining_principal numeric;
  request_ceiling numeric;
  maximum numeric;
  verified boolean;
  scenario numeric;
  scenarios numeric[] := ARRAY[]::numeric[];
BEGIN
  SELECT m.role, COALESCE(m.agent_id,c.owner_id), p.created_at
    INTO member_role, assigned, created
    FROM public.club_members m
    JOIN public.clubs c ON c.id=m.club_id
    JOIN public.profiles p ON p.id=m.user_id
   WHERE m.club_id=p_club_id AND m.user_id=p_user_id
     AND COALESCE(m.status,'active') IN ('active','approved') AND COALESCE(m.is_active,true)
     AND p.status IS DISTINCT FROM 'deleted';
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success',false,'error','Promo Status Unavailable');
  END IF;
  cashier_ok := COALESCE(
    member_role IN ('owner','co_owner','admin','super_agent','agent','sub_agent','player','member')
    AND assigned <> p_user_id
    AND public.fn_club_cashier_can_transact(p_club_id,assigned,p_user_id)
    AND public.fn_club_bank_role(p_club_id,assigned) IN ('owner','co_owner','admin','super_agent','agent','sub_agent'),false);

  s := public.fn_ca_promo_play_through_summary(p_club_id,p_user_id);
  rules := public.fn_ca_promo_rules();
  SELECT b.promo_received,b.fees_left INTO received,fees_left
    FROM public.fn_ca_promo_cashout_block(p_club_id,p_user_id) b;
  SELECT min(g.granted_at),
         min(public.fn_ca_promo_unplayed_due_at(g.id)) FILTER (WHERE g.closed_at IS NULL)
    INTO first_credit,unplayed_due
    FROM public.ca_promo_play_through_grants g
   WHERE g.club_id=p_club_id AND g.user_id=p_user_id;
  IF first_credit IS NOT NULL THEN
    -- Inclusive Chicago calendar days, not 30 days of assumed activity.
    days_window := LEAST(30,GREATEST(1,(as_of AT TIME ZONE 'America/Chicago')::date
                      - (first_credit AT TIME ZONE 'America/Chicago')::date + 1));
    window_start := GREATEST(first_credit,
      ((as_of AT TIME ZONE 'America/Chicago')::date - 29)::timestamp AT TIME ZONE 'America/Chicago');
    SELECT COALESCE(sum(f.fee_credit),0),
           COALESCE(sum(f.fee_credit) FILTER (WHERE f.earned_at>=window_start),0)
      INTO qualifying,fees_window
      FROM public.fn_ca_promo_fee_events(p_club_id,p_user_id,first_credit,as_of) f;
    SELECT GREATEST(qualifying-COALESCE(sum(u.fees_spent),0),0) INTO principal_credit
      FROM public.ca_promo_unlock_receipts u
      JOIN public.ca_promo_play_through_grants g ON g.id=u.grant_id
     WHERE g.club_id=p_club_id AND g.user_id=p_user_id AND u.step='winnings';
  END IF;
  IF first_credit IS NOT NULL OR public.fn_ca_is_promo_only_player(p_club_id,p_user_id) THEN
    eligible := created + make_interval(days => (rules->>'account_age_days')::integer);
  END IF;

  minimum := public.fn_club_effective_min_cashout(p_club_id);
  hours := public.fn_club_effective_cashout_cooldown_hours(p_club_id);
  caps := public.fn_ca_resolve_club_cashout_caps_internal(p_club_id);
  per_request := NULLIF((caps->>'max_cashout_per_request')::numeric,0);
  daily := NULLIF((caps->>'max_daily_cashout')::numeric,0);
  -- Match fn_cashier_cashout_transition hold, including the exact time
  -- columns and states. An existing pending request keeps its stamped date.
  SELECT count(*) FILTER (WHERE r.status='pending'),
         max(r.payout_opens_at) FILTER (WHERE r.status='pending'),
         COALESCE(sum(r.amount) FILTER (WHERE COALESCE(r.completed_at,r.created_at)>=as_of-interval '24 hours'),0),
         max(COALESCE(r.completed_at,r.updated_at,r.created_at)) FILTER (WHERE r.status='approved')
             + make_interval(hours => hours)
    INTO pending,payout,used_today,cooldown
    FROM public.cashout_requests r
   WHERE r.club_id=p_club_id AND r.player_id=p_user_id AND r.status IN ('pending','approved');
  IF hours=0 OR cooldown<=as_of THEN cooldown := NULL; END IF;
  IF pending=0 AND eligible IS NOT NULL THEN
    payout := public.fn_ca_promo_payout_opens_at(GREATEST(as_of,eligible,cooldown));
  END IF;

  IF (rules->>'limit_times')::numeric > 0 AND public.fn_ca_promo_is_capped(p_club_id,p_user_id) THEN
    SELECT k.cap,k.used INTO cap,spent FROM public.fn_ca_promo_cap_state(p_user_id) k;
    IF cap>0 THEN allowance := GREATEST(cap-spent,0); END IF;
  END IF;

  wallet := (s->>'wallet')::numeric;
  cashable := (s->>'cashable')::numeric;
  -- This split follows the payout-date trigger. It is not an attribution
  -- of ordinary cashable chips to historical deposits or winnings.
  ordinary := CASE WHEN public.fn_ca_is_promo_only_player(p_club_id,p_user_id) THEN 0
                   ELSE public.fn_ca_promo_own_cashable(p_club_id,p_user_id,0) END;
  held := (s->>'integrity_held')::numeric;
  remaining_principal := (s->>'wallet_locked')::numeric;
  -- Never add profit_fee_remaining to fees_left: that legacy total includes
  -- principal. Compare the display summary with the actual withdrawal gate,
  -- each open grant's custody, and the wallet/agent reconciliation.
  verified := COALESCE(
     created IS NOT NULL AND minimum>=0 AND hours>=0 AND caps IS NOT NULL
     AND (rules->>'account_age_days')::integer>=0 AND (rules->>'limit_times')::numeric>=0
     AND fees_left=GREATEST((s->>'fee_target')::numeric-principal_credit,0)
     AND fees_left=(s->>'fee_remaining')::numeric
     AND (s->>'fee_progress')::numeric+fees_left=(s->>'fee_target')::numeric
     AND (s->>'winnings_fee_progress')::numeric+(s->>'winnings_fee_remaining')::numeric=(s->>'winnings_fee_target')::numeric
     AND wallet>=cashable AND cashable>=ordinary AND ordinary>=0 AND wallet>=held AND wallet>=remaining_principal
     AND wallet-cashable=public.fn_ca_promo_restricted_at(p_club_id,p_user_id,'player_wallet',p_user_id)
     AND COALESCE((s->>'agent_wallet')::numeric,0)-COALESCE((s->>'agent_cashable')::numeric,0)
          =public.fn_ca_promo_restricted_at(p_club_id,p_user_id,'agent_wallet',p_user_id)
     AND NOT EXISTS (
       SELECT 1 FROM public.ca_promo_play_through_grants g
        WHERE g.club_id=p_club_id AND g.user_id=p_user_id AND g.closed_at IS NULL
          AND g.remaining IS DISTINCT FROM
            (SELECT COALESCE(sum(c.amount),0) FROM public.ca_promo_principal_custody c WHERE c.grant_id=g.id)
     ),false);

  -- Fixed current player wallet, never assume chips at tables or in an agent
  -- wallet will come back. Source-review and profit holds can overlap, so only
  -- release principal in the first projection. Last scenario clears temporary
  -- holds and the rolling window, but retains all structural limits.
  request_ceiling := LEAST(1000000000,per_request,daily,allowance);
  maximum := LEAST(request_ceiling, daily-used_today);
  IF pending>0 OR cooldown IS NOT NULL OR eligible>as_of OR NOT cashier_ok THEN maximum:=0; END IF;
  FOREACH scenario IN ARRAY ARRAY[
    CASE WHEN fees_left>0 THEN 0 ELSE LEAST(maximum,cashable) END,
    LEAST(maximum,cashable+remaining_principal),
    LEAST(maximum,wallet-held),
    LEAST(request_ceiling,wallet)
  ] LOOP
    scenarios := array_append(scenarios,CASE
      WHEN NOT verified OR (s->>'expired_locked')::numeric>0 THEN NULL
      WHEN trunc(scenario,2)<minimum THEN 0 ELSE trunc(scenario,2) END);
  END LOOP;
  RETURN s || jsonb_build_object(
    'next_expiry_at',unplayed_due,'success',true,'computed_at',as_of,'verified',verified,'cashier_available',cashier_ok,
    'promo_received',received,'total_fees_remaining',fees_left+(s->>'winnings_fee_remaining')::numeric,
    'fee_times',(rules->>'fee_times')::numeric,'qualifying_fees',qualifying,'principal_fee_credit',principal_credit,
    'fee_credit_30d',fees_window,'fee_days_30d',days_window,
    'account_created_at',created,'account_age_eligible_at',eligible,'payout_opens_at',payout,
    'cooldown_next_eligible_at',cooldown,'min_cashout',minimum,'pending_count',pending,
    'max_cashout_per_request',per_request,'max_daily_cashout',daily,'used_24h',used_today,
    'promo_cap',cap,'promo_used',spent,'promo_remaining',allowance,
    'cap_lifts_at_deposit',CASE WHEN cap IS NOT NULL THEN public.fn_ca_promo_cap_lift_deposit() END,
    'net_deposits',public.fn_ca_net_deposits(p_club_id,p_user_id),
    -- Deposits are historical flows. No receipt attributes fungible remaining
    -- ordinary chips to deposits versus unrestricted winnings.
    'ordinary_cashable',ordinary,'promo_cleared_due',cashable-ordinary,
    'deposit_balance',NULL,'unrestricted_winnings',NULL,
    'available_now',scenarios[1],'after_promo_fees',scenarios[2],
    'after_all_fees',scenarios[3],'after_all_restrictions',scenarios[4]);
END;
$function$;
REVOKE ALL ON FUNCTION smarter_private.member_promo_status(uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.member_promo_status(uuid,uuid) TO service_role;

CREATE FUNCTION public.fn_ca_member_promo_status(p_club_id uuid, p_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  actor uuid := auth.uid();
BEGIN
  IF actor IS NULL OR p_club_id IS NULL OR p_user_id IS NULL
     OR public.fn_caller_session_is_live() IS NOT TRUE
     OR (NULLIF(current_setting('request.headers',true),'')::jsonb->>'x-ca-promo-request') IS DISTINCT FROM 'explicit'
     OR (actor<>p_user_id AND COALESCE(public.ca_club_roster_access(p_club_id,p_user_id),'none') NOT IN ('staff','downline'))
  THEN
    RETURN jsonb_build_object('success',false,'error','Promo Status Unavailable');
  END IF;
  RETURN smarter_private.member_promo_status(p_club_id,p_user_id);
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_member_promo_status(uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_member_promo_status(uuid,uuid) TO authenticated;
INSERT INTO public.ca_browser_definer_allowlist (proname,reason)
VALUES ('fn_ca_member_promo_status','Explicit session-bound self or authorized roster member cashout eligibility. Returns only the selected member summary and aggregate applicable limits.')
ON CONFLICT (proname) DO NOTHING;

-- @probe-for: smarter_private.member_promo_status
DO $probe$
BEGIN
  IF (smarter_private.member_promo_status(gen_random_uuid(),gen_random_uuid())->>'success') IS DISTINCT FROM 'false' THEN
    RAISE EXCEPTION 'Missing membership exposed promo status';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.fn_ca_member_promo_status
DO $probe$
BEGIN
  IF (public.fn_ca_member_promo_status(NULL,NULL)->>'success') IS DISTINCT FROM 'false' THEN
    RAISE EXCEPTION 'Missing membership or identity exposed promo status';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
