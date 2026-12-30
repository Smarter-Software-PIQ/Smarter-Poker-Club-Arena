-- Owner direction (2026-12-30): comprehensive promo cashout hardening.
-- 1. Scope play-through targets and pool start to currently active grants only
--    (closed_at IS NULL or open restricted promo profits), so lost/returned/
--    historical grants stay permanently gone even if a player gets a new promo.
-- 2. Sub-1-chip unplayed promo prizes (<= 1 chip, no restricted promo profits)
--    never trigger a blanket cashout block on cashable funds (the <= 1 chip
--    itself remains locked until played, cleared, or given up).
-- 3. Preserve the < 25 open promo + > 25 unrestricted net deposit rule: lifts
--    the blanket cashout block so real deposits & profits cash out immediately
--    to the agent, while only the promo chips keep their play-through rule.
-- 4. Exempt real depositors (net deposits >= 25, cashout within own cashable)
--    from the 14-day promo account age hold; keep it for promo-only accounts
--    and cashouts that include promo funds.
-- 5. Bump fn_ca_promo_fee_state_signature so cached fee states recompute.
-- 6. Add read-only staff diagnostic RPC fn_ca_staff_member_cashout_diagnostic.
-- @replaces-md5: public.fn_ca_promo_pool_start(uuid,uuid)=08aa19243911885877719a92a227acb8
-- @replaces-md5: public.fn_ca_promo_shared_fee_state_live(uuid,uuid)=cb1b0a435703d94dcc5b721c54693413
-- @replaces-md5: public.fn_ca_promo_cashout_block(uuid,uuid)=e5acceaaaf53fe61bac98c78a74483ac
-- @replaces-md5: public.fn_ca_promo_cashout_eligibility_guard(text,uuid,uuid,uuid,numeric)=6d8eb1309b475b00871bbc158c148f88
-- @replaces-md5: public.fn_ca_promo_fee_state_signature(uuid,uuid)=c996bd493404dc65e86ae0c188c0eb9a
-- @live-proof: position('open_promo_v2_20261230' in pg_get_functiondef('public.fn_ca_promo_cashout_block(uuid,uuid)'::regprocedure)) > 0 AND position('open_promo_v2_20261230|' in pg_get_functiondef('public.fn_ca_promo_fee_state_signature(uuid,uuid)'::regprocedure)) > 0 AND to_regprocedure('public.fn_ca_staff_member_cashout_diagnostic(uuid,uuid)') IS NOT NULL
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_promo_pool_start(uuid,uuid)'::regprocedure)) IS DISTINCT FROM '08aa19243911885877719a92a227acb8' THEN
    RAISE EXCEPTION 'pre-image drift on fn_ca_promo_pool_start(uuid,uuid)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_promo_shared_fee_state_live(uuid,uuid)'::regprocedure)) IS DISTINCT FROM 'cb1b0a435703d94dcc5b721c54693413' THEN
    RAISE EXCEPTION 'pre-image drift on fn_ca_promo_shared_fee_state_live(uuid,uuid)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_promo_cashout_block(uuid,uuid)'::regprocedure)) IS DISTINCT FROM 'e5acceaaaf53fe61bac98c78a74483ac' THEN
    RAISE EXCEPTION 'pre-image drift on fn_ca_promo_cashout_block(uuid,uuid)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_promo_cashout_eligibility_guard(text,uuid,uuid,uuid,numeric)'::regprocedure)) IS DISTINCT FROM '6d8eb1309b475b00871bbc158c148f88' THEN
    RAISE EXCEPTION 'pre-image drift on fn_ca_promo_cashout_eligibility_guard';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_promo_fee_state_signature(uuid,uuid)'::regprocedure)) IS DISTINCT FROM 'c996bd493404dc65e86ae0c188c0eb9a' THEN
    RAISE EXCEPTION 'pre-image drift on fn_ca_promo_fee_state_signature(uuid,uuid)';
  END IF;
END $preimage$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_pool_start(p_club uuid, p_user uuid)
 RETURNS timestamptz
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  -- open_promo_v2_20261230: only currently active grants (open principal or
  -- open restricted promo profit) participate in the active fee pool.
  RETURN (
    SELECT min(g.granted_at)
      FROM public.ca_promo_play_through_grants g
     WHERE g.club_id = p_club
       AND g.user_id = p_user
       AND (
         g.closed_at IS NULL
         OR EXISTS (
           SELECT 1
             FROM public.ca_promo_profit_custody c
             JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id
            WHERE c.grant_id = g.id
              AND c.amount > 0
              AND w.unlocked_at IS NULL
              AND NOT EXISTS (
                SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = c.grant_id
              )
         )
       )
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_shared_fee_state_live(p_club uuid, p_user uuid)
 RETURNS TABLE(grant_id uuid, fee_start numeric, fees numeric, principal_target numeric, profit_target numeric, principal_state text, profit_state text, consumed_prefix numeric, phase_id uuid, phase_kind text, profit_earned numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
-- open_promo_v2_20261230 / FEES_COUNTED_ONCE_20261224
-- Only currently active grants (open principal or open restricted promo profit)
-- contribute to the active 4x threshold; lost/spent/returned/historical grants
-- stay permanently closed and never inflate a later promo cycle.
DECLARE
  r record;
  now_at timestamptz := clock_timestamp();
  from_at timestamptz;
  v_start timestamptz;
  v_fees numeric := 0;
  v_target numeric := 0;
  v_spent numeric := 0;
  v_own numeric := 0;
  v_winnings numeric := 0;
  v_winnings_target numeric := 0;
  v_excess numeric := 0;
  v_principal_state text;
  v_profit_state text;
  rows jsonb := '[]';
BEGIN
  SELECT min(p.activated_at) INTO from_at
    FROM public.ca_promo_profit_fee_phases p
    JOIN public.ca_promo_play_through_grants g ON g.id = p.grant_id
   WHERE g.club_id = p_club AND g.user_id = p_user;
  IF from_at IS NULL THEN RETURN; END IF;

  SELECT COALESCE(sum(c.amount), 0) INTO v_winnings
    FROM public.ca_promo_profit_custody c
    JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id
   WHERE c.club_id = p_club AND c.user_id = p_user AND c.amount > 0 AND w.unlocked_at IS NULL
     AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = c.grant_id);
  v_winnings_target := round(v_winnings * 2, 2);

  -- A state read with no principal or winnings to release needs no fee scan.
  IF v_winnings > 0 OR EXISTS (
    SELECT 1 FROM public.ca_promo_play_through_grants g
     WHERE g.club_id = p_club AND g.user_id = p_user AND g.closed_at IS NULL
  ) THEN
    v_start := public.fn_ca_promo_pool_start(p_club, p_user);
    IF v_start IS NOT NULL THEN
      SELECT GREATEST(COALESCE(sum(e.fee_credit), 0), 0) INTO v_fees
        FROM public.fn_ca_promo_fee_events(p_club, p_user, v_start, now_at) e;
      SELECT COALESCE(sum(g.amount), 0) * 4 INTO v_target
        FROM public.ca_promo_play_through_grants g
       WHERE g.club_id = p_club AND g.user_id = p_user
         AND g.granted_at >= v_start
         AND (
           g.closed_at IS NULL
           OR g.close_reason = 'met'
           OR EXISTS (
             SELECT 1
               FROM public.ca_promo_profit_custody c
               JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id
              WHERE c.grant_id = g.id AND c.amount > 0 AND w.unlocked_at IS NULL
                AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = c.grant_id)
           )
         );
      SELECT COALESCE(sum(u.fees_spent), 0) INTO v_spent
        FROM public.ca_promo_unlock_receipts u
        JOIN public.ca_promo_play_through_grants g ON g.id = u.grant_id
       WHERE g.club_id = p_club AND g.user_id = p_user AND u.step = 'winnings'
         AND g.granted_at >= v_start
         AND (
           g.closed_at IS NULL
           OR g.close_reason = 'met'
           OR EXISTS (
             SELECT 1
               FROM public.ca_promo_profit_custody c
               JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id
              WHERE c.grant_id = g.id AND c.amount > 0 AND w.unlocked_at IS NULL
                AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = c.grant_id)
           )
         );
      v_fees := GREATEST(v_fees - v_spent, 0);
      v_excess := GREATEST(v_fees - v_target, 0);
    END IF;
  END IF;

  FOR r IN
    SELECT g.*, w.unlocked_at, o.overridden_at, p.id AS phase_id, p.source_kind AS phase_kind,
           EXISTS (SELECT 1 FROM public.ca_promo_profit_custody c WHERE c.grant_id = g.id AND c.amount > 0) AS has_winnings
      FROM public.ca_promo_profit_fee_phases p
      JOIN public.ca_promo_play_through_grants g ON g.id = p.grant_id
      JOIN public.ca_promo_profit_gates w ON w.grant_id = g.id
      LEFT JOIN public.ca_promo_profit_overrides o ON o.grant_id = g.id
     WHERE g.club_id = p_club AND g.user_id = p_user
     ORDER BY g.granted_at, g.id, p.activated_at, p.id
  LOOP
    IF NOT (r.closed_at IS NULL OR (r.unlocked_at IS NULL AND r.overridden_at IS NULL AND r.has_winnings)) THEN
      rows := rows || jsonb_build_array(jsonb_build_object(
        'grant_id', r.id, 'fee_start', 0, 'fees', 0, 'principal_target', r.fee_target, 'profit_target', 0,
        'principal_state', CASE WHEN r.close_reason = 'met' THEN 'met' ELSE 'closed' END,
        'profit_state', CASE WHEN r.unlocked_at IS NOT NULL THEN 'met' WHEN r.overridden_at IS NOT NULL THEN 'override' ELSE 'lost' END,
        'consumed_prefix', 0, 'phase_id', r.phase_id, 'phase_kind', r.phase_kind, 'profit_earned', 0));
      CONTINUE;
    END IF;

    v_own := public.fn_ca_promo_fees_spent(r.id);
    IF r.closed_at IS NULL AND r.phase_kind = 'gift' THEN
      -- Hold every open grant until the combined active requirement is met.
      v_own := GREATEST(r.fee_target - GREATEST(v_target - v_fees, 0), 0);
      v_principal_state := CASE WHEN v_fees >= v_target THEN 'met_pending'
                                WHEN r.expires_at <= now_at THEN 'expired_pending' ELSE 'locked' END;
    ELSE
      v_principal_state := CASE WHEN r.phase_kind = 'gift' AND r.close_reason = 'met' THEN 'met' ELSE 'closed' END;
    END IF;
    v_profit_state := CASE
      WHEN r.unlocked_at IS NOT NULL THEN 'met'
      WHEN r.overridden_at IS NOT NULL THEN 'override'
      WHEN v_fees >= v_target AND (v_winnings <= 0 OR v_excess >= v_winnings_target) THEN 'met_pending'
      ELSE 'locked' END;
    rows := rows || jsonb_build_array(jsonb_build_object(
      'grant_id', r.id, 'fee_start', v_own, 'fees', v_fees, 'principal_target', r.fee_target,
      'profit_target', v_winnings_target, 'principal_state', v_principal_state, 'profit_state', v_profit_state,
      'consumed_prefix', v_target, 'phase_id', r.phase_id, 'phase_kind', r.phase_kind,
      'profit_earned', LEAST(v_excess, v_winnings_target)));
  END LOOP;

  RETURN QUERY
  SELECT x.grant_id, x.fee_start, x.fees, x.principal_target, x.profit_target,
         x.principal_state, x.profit_state, x.consumed_prefix, x.phase_id, x.phase_kind, x.profit_earned
    FROM jsonb_to_recordset(rows) x(
      grant_id uuid, fee_start numeric, fees numeric, principal_target numeric, profit_target numeric,
      principal_state text, profit_state text, consumed_prefix numeric, phase_id uuid, phase_kind text, profit_earned numeric);
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_cashout_block(p_club_id uuid, p_user_id uuid)
 RETURNS TABLE(fees_left numeric, promo_received numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  first_credit timestamptz;
  paid numeric;
  open_promo numeric := 0;
  has_open_profit boolean := false;
BEGIN
  -- open_promo_v2_20261230:
  -- 1. No open promo principal and no restricted promo profits -> no block.
  -- 2. Sub-1-chip unplayed promo prize (<= 1 chip, no restricted promo profits)
  --    never triggers a blanket cashout block on cashable balance.
  -- 3. Under 25 open promo chips + over 25 unrestricted net deposits -> lifts
  --    the blanket block so deposited chips & real profits cash out freely;
  --    only the promo chips themselves keep their play-through requirement.
  -- 4. Otherwise, only currently active grants contribute to the 4x target
  --    (lost/returned/historical grants stay permanently gone).
  fees_left := 0;
  promo_received := 0;
  SELECT COALESCE(sum(g.remaining), 0)
    INTO open_promo
    FROM public.ca_promo_play_through_grants g
   WHERE g.club_id = p_club_id AND g.user_id = p_user_id AND g.closed_at IS NULL;

  SELECT EXISTS (
    SELECT 1
      FROM public.ca_promo_profit_custody c
      JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id
     WHERE c.club_id = p_club_id AND c.user_id = p_user_id
       AND c.amount > 0 AND w.unlocked_at IS NULL
       AND NOT EXISTS (
         SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = c.grant_id
       )
  ) INTO has_open_profit;

  IF open_promo <= 1 AND NOT has_open_profit THEN
    RETURN NEXT;
    RETURN;
  END IF;

  IF open_promo < 25 AND public.fn_ca_net_deposits(p_club_id, p_user_id) > 25 THEN
    RETURN NEXT;
    RETURN;
  END IF;

  first_credit := public.fn_ca_promo_pool_start(p_club_id, p_user_id);
  IF first_credit IS NOT NULL THEN
    SELECT COALESCE(sum(g.amount), 0)
      INTO promo_received
      FROM public.ca_promo_play_through_grants g
     WHERE g.club_id = p_club_id AND g.user_id = p_user_id
       AND g.granted_at >= first_credit
       AND (
         g.closed_at IS NULL
         OR g.close_reason = 'met'
         OR EXISTS (
           SELECT 1
             FROM public.ca_promo_profit_custody c
             JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id
            WHERE c.grant_id = g.id AND c.amount > 0 AND w.unlocked_at IS NULL
              AND NOT EXISTS (
                SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = c.grant_id
              )
         )
       );
    SELECT COALESCE(sum(e.fee_credit), 0) INTO paid
      FROM public.fn_ca_promo_fee_events(p_club_id, p_user_id, first_credit, clock_timestamp()) e;
    SELECT GREATEST(promo_received * 4 - GREATEST(paid - COALESCE(sum(u.fees_spent), 0), 0), 0)
      INTO fees_left
      FROM public.ca_promo_unlock_receipts u
      JOIN public.ca_promo_play_through_grants g ON g.id = u.grant_id
     WHERE g.club_id = p_club_id AND g.user_id = p_user_id AND u.step = 'winnings'
       AND g.granted_at >= first_credit
       AND (
         g.closed_at IS NULL
         OR g.close_reason = 'met'
         OR EXISTS (
           SELECT 1
             FROM public.ca_promo_profit_custody c
             JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id
            WHERE c.grant_id = g.id AND c.amount > 0 AND w.unlocked_at IS NULL
              AND NOT EXISTS (
                SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = c.grant_id
              )
         )
       );
  END IF;
  RETURN NEXT;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_cashout_eligibility_guard(p_action text, p_club_id uuid, p_player_id uuid, p_actor_id uuid, p_amount numeric)
 RETURNS void
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_is_promo_only boolean := false;
  v_has_any_promo boolean := false;
  v_profile_created_at timestamptz;
  v_min_age_days integer := 14;
  v_max_mult numeric := 100;
  v_age_eligible_at timestamptz;
  v_promo_cap numeric := 0;
  v_already_cashed numeric := 0;
  v_actor_role text;
  v_fees_left numeric := 0;
BEGIN
  IF p_club_id IS NULL OR p_player_id IS NULL THEN
    RETURN;
  END IF;

  SELECT COALESCE(s.promo_only_min_account_age_days, 14),
         COALESCE(s.promo_only_max_cashout_multiplier, 100)
    INTO v_min_age_days, v_max_mult
    FROM public.ca_promo_only_policy s
   LIMIT 1;
  v_min_age_days := COALESCE(v_min_age_days, 14);
  v_max_mult := COALESCE(v_max_mult, 100);

  v_is_promo_only := public.fn_ca_is_promo_only_player(p_club_id, p_player_id);

  IF p_action = 'hold' THEN
    SELECT EXISTS (
      SELECT 1 FROM public.ca_promo_play_through_grants g
       WHERE g.club_id = p_club_id AND g.user_id = p_player_id
    ) INTO v_has_any_promo;

    -- #2 (open_promo_v2_20261230): 14-day minimum account age applies to
    -- promo-only accounts (net deposits < 25) and cashouts that include promo
    -- funds. Real depositors cashing out their own cashable balance are exempt.
    IF v_is_promo_only
       OR (v_has_any_promo AND public.fn_ca_promo_cashout_is_promo(p_club_id, p_player_id, p_amount, 0)) THEN
      SELECT p.created_at INTO v_profile_created_at
        FROM public.profiles p WHERE p.id = p_player_id;
      IF v_profile_created_at IS NOT NULL AND v_min_age_days > 0 THEN
        v_age_eligible_at := v_profile_created_at + make_interval(days => v_min_age_days);
        IF clock_timestamp() < v_age_eligible_at THEN
          RAISE EXCEPTION 'cashier_promo_account_age_min'
            USING ERRCODE = '23514',
                  DETAIL = to_char(v_age_eligible_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
                  HINT = 'cashier_promo_account_age_min';
        END IF;
      END IF;
    END IF;

    -- Active promo rake block (returns 0 when no open promo, <= 1 unplayed
    -- prize, or < 25 open promo with > 25 unrestricted net deposits).
    IF v_has_any_promo THEN
      SELECT b.fees_left INTO v_fees_left FROM public.fn_ca_promo_cashout_block(p_club_id, p_player_id) b;
      IF v_fees_left > 0 THEN
        RAISE EXCEPTION 'cashier_promo_rake_unpaid'
          USING ERRCODE = '23514', DETAIL = round(v_fees_left, 2)::text, HINT = 'cashier_promo_rake_unpaid';
      END IF;
    END IF;

    -- #6: 100x lifetime limit. One limit for a person across every club and
    -- every linked account.
    IF v_max_mult > 0 AND public.fn_ca_promo_is_capped(p_club_id, p_player_id) THEN
      SELECT k.cap, k.used INTO v_promo_cap, v_already_cashed FROM public.fn_ca_promo_cap_state(p_player_id) k;
      IF v_promo_cap > 0 AND v_already_cashed + p_amount > v_promo_cap THEN
        RAISE EXCEPTION 'cashier_promo_only_max_cap'
          USING ERRCODE = '23514',
                DETAIL = round(GREATEST(v_promo_cap - v_already_cashed, 0), 2)::text,
                HINT = 'cashier_promo_only_max_cap';
      END IF;
    END IF;
  ELSIF p_action = 'approval' THEN
    -- New credits can arrive after a hold. Preserve escrow and allow release.
    SELECT b.fees_left INTO v_fees_left FROM public.fn_ca_promo_cashout_block(p_club_id, p_player_id) b;
    IF v_fees_left > 0 THEN
      RAISE EXCEPTION 'cashier_promo_rake_unpaid'
        USING ERRCODE = '23514', DETAIL = round(v_fees_left, 2)::text, HINT = 'cashier_promo_rake_unpaid';
    END IF;
    -- #3 & #7: every Promo-Only cashout, clustered or not, needs Club Owner/Admin
    -- approval, and so does any request stamped with a payout date.
    IF v_is_promo_only OR EXISTS (
         SELECT 1 FROM public.cashout_requests cr
          WHERE cr.club_id = p_club_id AND cr.player_id = p_player_id
            AND cr.status = 'pending' AND cr.payout_opens_at IS NOT NULL) THEN
      v_actor_role := COALESCE(public.fn_club_notice_role(p_club_id, p_actor_id), '');
      IF v_actor_role NOT IN ('owner', 'co_owner', 'admin') THEN
        RAISE EXCEPTION 'Promo-Only Cashouts Require Club Owner Or Admin Approval (Paid On The 15th Of Every Month).'
          USING ERRCODE = '42501', HINT = 'cashier_promo_only_owner_required';
      END IF;
    END IF;
  END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_fee_state_signature(p_club uuid, p_user uuid)
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 RETURN (
SELECT md5(
   'open_promo_v2_20261230|' ||
   (SELECT count(*)::text FROM public.ca_promo_unlock_receipts u JOIN public.ca_promo_play_through_grants x ON x.id = u.grant_id
     WHERE x.club_id = p_club AND x.user_id = p_user) || '|' ||
   (SELECT count(*)::text || ':' || COALESCE(extract(epoch FROM max(f.earned_at))::text, '')
      FROM public.ca_promo_event_fee_consumption_receipts f
     WHERE f.club_id = p_club AND f.player_id = p_user
       AND f.earned_at > clock_timestamp() - interval '7 days') || '|' ||
   (SELECT count(*)::text FROM public.ca_promo_event_fee_consumption_receipts f
      JOIN public.tournament_refund_entitlements e ON e.id = f.entitlement_id
      JOIN public.tournaments t ON t.id = e.tournament_id
     WHERE f.club_id = p_club AND f.player_id = p_user AND f.earned_at > clock_timestamp() - interval '7 days'
       AND t.started_at IS NULL AND t.status IN ('ANNOUNCED', 'REGISTERING')) || '|' ||
   COALESCE(
     (SELECT sum(c.amount)::text
        FROM public.ca_promo_profit_custody c
        JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id
       WHERE c.club_id = p_club
         AND c.user_id = p_user
         AND c.amount > 0
         AND w.unlocked_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = c.grant_id)),
     '0'
   ) || '|' ||
   COALESCE(string_agg(jsonb_build_array(
     g.id, g.amount, g.fee_target, g.closed_at, g.close_reason, g.expires_at,
     w.unlocked_at, o.overridden_at, p.id, p.source_kind, p.activated_at, p.closed_at,
     CASE WHEN g.expires_at <= clock_timestamp()
          THEN EXISTS(SELECT 1 FROM public.ca_promo_profit_custody c WHERE c.grant_id = g.id AND c.amount > 0)
     END)::text,
     ';' ORDER BY p.activated_at, p.id), '')
 )
 FROM public.ca_promo_profit_fee_phases p
 JOIN public.ca_promo_play_through_grants g ON g.id = p.grant_id
 JOIN public.ca_promo_profit_gates w ON w.grant_id = g.id
 LEFT JOIN public.ca_promo_profit_overrides o ON o.grant_id = g.id
 WHERE g.club_id = p_club AND g.user_id = p_user
 );
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_staff_member_cashout_diagnostic(p_club_id uuid, p_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_wallet numeric := 0;
  v_restricted numeric := 0;
  v_cashable numeric := 0;
  v_own_cashable numeric := 0;
  v_open_promo numeric := 0;
  v_restricted_profits numeric := 0;
  v_net_deposits numeric := 0;
  v_fees_left numeric := 0;
  v_promo_received numeric := 0;
  v_is_promo_only boolean := false;
  v_created_at timestamptz;
  v_min_age_days integer := 14;
  v_age_days numeric := 0;
  v_min_cashout numeric := 0;
  v_summary jsonb;
  v_block_reason text := NULL;
  v_block_detail text := NULL;
  v_routes_to text := 'agent_immediate';
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND NOT public.fn_ca_is_club_staff(p_club_id, auth.uid()) THEN
    RAISE EXCEPTION 'staff_diagnostic_forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(m.chip_balance, 0) INTO v_wallet
    FROM public.club_members m
   WHERE m.club_id = p_club_id AND m.user_id = p_user_id;
  v_wallet := COALESCE(v_wallet, 0);

  v_restricted := public.fn_ca_promo_restricted_at(p_club_id, p_user_id, 'player_wallet', p_user_id);
  v_cashable := GREATEST(v_wallet - v_restricted, 0);
  v_own_cashable := public.fn_ca_promo_own_cashable(p_club_id, p_user_id, 0);

  SELECT COALESCE(sum(g.remaining), 0) INTO v_open_promo
    FROM public.ca_promo_play_through_grants g
   WHERE g.club_id = p_club_id AND g.user_id = p_user_id AND g.closed_at IS NULL;

  SELECT COALESCE(sum(c.amount), 0) INTO v_restricted_profits
    FROM public.ca_promo_profit_custody c
    JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id
   WHERE c.club_id = p_club_id AND c.user_id = p_user_id AND c.amount > 0 AND w.unlocked_at IS NULL
     AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = c.grant_id);

  v_net_deposits := public.fn_ca_net_deposits(p_club_id, p_user_id);
  v_is_promo_only := public.fn_ca_is_promo_only_player(p_club_id, p_user_id);

  SELECT b.fees_left, b.promo_received INTO v_fees_left, v_promo_received
    FROM public.fn_ca_promo_cashout_block(p_club_id, p_user_id) b;

  SELECT COALESCE(s.promo_only_min_account_age_days, 14) INTO v_min_age_days
    FROM public.ca_promo_only_policy s LIMIT 1;
  v_min_age_days := COALESCE(v_min_age_days, 14);

  SELECT p.created_at INTO v_created_at FROM public.profiles p WHERE p.id = p_user_id;
  IF v_created_at IS NOT NULL THEN
    v_age_days := round(EXTRACT(EPOCH FROM (clock_timestamp() - v_created_at)) / 86400.0, 1);
  END IF;

  v_min_cashout := COALESCE(public.fn_club_effective_min_cashout(p_club_id), 0);
  v_summary := public.fn_ca_promo_play_through_summary(p_club_id, p_user_id);

  IF v_is_promo_only AND v_created_at IS NOT NULL AND clock_timestamp() < v_created_at + make_interval(days => v_min_age_days) THEN
    v_block_reason := 'account_age_min';
    v_block_detail := 'Account must be ' || v_min_age_days || ' days old for promo-only cashouts.';
  ELSIF COALESCE(v_fees_left, 0) > 0 THEN
    v_block_reason := 'promo_rake_unpaid';
    v_block_detail := round(v_fees_left, 2)::text || ' chips in fees remaining before cashout.';
  ELSIF v_min_cashout > 0 AND v_cashable < v_min_cashout THEN
    v_block_reason := 'below_min_cashout';
    v_block_detail := 'Cashable balance (' || round(v_cashable, 2)::text || ') is below club minimum (' || round(v_min_cashout, 2)::text || ').';
  END IF;

  IF v_is_promo_only OR (v_cashable > 0 AND public.fn_ca_promo_cashout_is_promo(p_club_id, p_user_id, v_cashable, 0)) THEN
    v_routes_to := 'owner_15th';
  END IF;

  RETURN jsonb_build_object(
    'wallet_balance', v_wallet,
    'cashable_now', v_cashable,
    'own_cashable_now', v_own_cashable,
    'open_promo_chips', v_open_promo,
    'restricted_promo_profits', v_restricted_profits,
    'net_deposits', v_net_deposits,
    'fees_required', COALESCE((v_summary->>'fee_target')::numeric, 0),
    'fees_paid', COALESCE((v_summary->>'fee_progress')::numeric, 0),
    'fees_remaining', COALESCE(v_fees_left, 0),
    'is_promo_only', v_is_promo_only,
    'account_age_days', v_age_days,
    'min_account_age_days', v_min_age_days,
    'min_cashout', v_min_cashout,
    'blocked', v_block_reason IS NOT NULL,
    'block_reason', v_block_reason,
    'block_detail', v_block_detail,
    'routes_to', v_routes_to
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_promo_pool_start(uuid,uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_shared_fee_state_live(uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_shared_fee_state_live(uuid,uuid) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_cashout_block(uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_cashout_block(uuid,uuid) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_cashout_eligibility_guard(text,uuid,uuid,uuid,numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_cashout_eligibility_guard(text,uuid,uuid,uuid,numeric) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_fee_state_signature(uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_fee_state_signature(uuid,uuid) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_staff_member_cashout_diagnostic(uuid,uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_staff_member_cashout_diagnostic(uuid,uuid) TO authenticated, service_role;

DO $postimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_promo_pool_start(uuid,uuid)'::regprocedure)) IS DISTINCT FROM '049da980c1eeafdb3d14a96ff32922a7' THEN
    RAISE EXCEPTION 'post-image mismatch on fn_ca_promo_pool_start';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_promo_shared_fee_state_live(uuid,uuid)'::regprocedure)) IS DISTINCT FROM 'f9761f07b7185f9ebd47b4345b2c9577' THEN
    RAISE EXCEPTION 'post-image mismatch on fn_ca_promo_shared_fee_state_live';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_promo_cashout_block(uuid,uuid)'::regprocedure)) IS DISTINCT FROM '7044faaaad3f875ac9b24400140a127b' THEN
    RAISE EXCEPTION 'post-image mismatch on fn_ca_promo_cashout_block';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_promo_cashout_eligibility_guard(text,uuid,uuid,uuid,numeric)'::regprocedure)) IS DISTINCT FROM '97333598fe38659608f7d0005dcfe117' THEN
    RAISE EXCEPTION 'post-image mismatch on fn_ca_promo_cashout_eligibility_guard';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_promo_fee_state_signature(uuid,uuid)'::regprocedure)) IS DISTINCT FROM 'e0b399b631ac50638e5010dbe2aa24e0' THEN
    RAISE EXCEPTION 'post-image mismatch on fn_ca_promo_fee_state_signature';
  END IF;
END $postimage$;

-- @probe-for: public.fn_ca_promo_pool_start
-- @probe-for: public.fn_ca_promo_shared_fee_state_live
-- @probe-for: public.fn_ca_promo_cashout_block
-- @probe-for: public.fn_ca_promo_cashout_eligibility_guard
-- @probe-for: public.fn_ca_promo_fee_state_signature
-- @probe-for: public.fn_ca_staff_member_cashout_diagnostic
DO $probe$
DECLARE c uuid := gen_random_uuid(); u uuid := gen_random_uuid();
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM public.fn_ca_promo_pool_start(c, u);
  PERFORM public.fn_ca_promo_shared_fee_state_live(c, u);
  IF (SELECT b.fees_left FROM public.fn_ca_promo_cashout_block(c, u) b) <> 0 THEN
    RAISE EXCEPTION 'unexpected promo debt on empty account';
  END IF;
  PERFORM public.fn_ca_promo_cashout_eligibility_guard('hold', c, u, u, 50);
  PERFORM public.fn_ca_promo_fee_state_signature(c, u);
  PERFORM public.fn_ca_staff_member_cashout_diagnostic(c, u);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
