-- The acceptance endpoint still maps current_terms_revision_required to
-- "Terms have changed. Refresh Club Arena" for the PlayersLockedOutByTerms alert.
-- Every credit, including spent, returned and settled grants, counts once per club.
-- Deposits cannot clear the fee balance. Keep prior winnings receipts separate.
-- The original active-grant window discarded earlier payments and obligations.
-- The lifetime rule requires each affected member's indexed fees since the first
-- grant, including historical cash hand clocks and refunded tournament entries.
-- A shorter window can charge the player twice or release restricted chips.
-- @full-ledger-cost-ok: cash buy-in: classify chips for the table using fees since the first grant so earlier spent grants cannot disappear
-- @full-ledger-cost-ok: cashout request: verify all earlier credits and qualifying fees before any payout, even with no remaining principal
-- @full-ledger-cost-ok: Horse registration: preserve the correct fee history when deciding which chips fund the entry
-- @full-ledger-cost-ok: add-on batch: determine each member's cumulative fee balance before moving chips into the event
-- @full-ledger-cost-ok: add-on that pays off a promo: verify all earlier grants and payments before writing the final unlock receipts
-- @replaces-md5: public.fn_ca_promo_pool_start(uuid,uuid)=69202e537b542e4db5f12ccd294d075e
-- @replaces-md5: public.fn_ca_promo_fee_state_signature(uuid,uuid)=b4ba6dd95cfeefc91322b8f4b88dd0d9
-- @replaces-md5: public.fn_ca_promo_shared_fee_state_live(uuid,uuid)=83f5d2197450bceb9b39ae136b56a949
-- @replaces-md5: public.fn_ca_promo_cashout_block(uuid,uuid)=159c6bde41e5175d156a30e2764501b9
-- @replaces-md5: public.fn_ca_promo_play_through_summary(uuid,uuid)=c4ac48db5e9cc40107cf5b7fbdf7ac09
-- @replaces-md5: public.fn_ca_accept_terms_revision(uuid,text)=1a0d5692834cfb54dc3aff95c41cab37
-- @replaces-md5: public.fn_ca_promo_cashout_eligibility_guard(text,uuid,uuid,uuid,numeric)=a056191fe38c362729988cb627032c43
-- @live-proof: position('cumulative_4x_20261229' in pg_get_functiondef('public.fn_ca_promo_cashout_block(uuid,uuid)'::regprocedure)) > 0 AND position('2027-01-02-2235ec105d11709c' in pg_get_functiondef('public.fn_ca_accept_terms_revision(uuid,text)'::regprocedure)) > 0
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_promo_pool_start(uuid,uuid)'::regprocedure)) IS DISTINCT FROM '69202e537b542e4db5f12ccd294d075e' THEN
    RAISE EXCEPTION 'pre-image drift on fn_ca_promo_pool_start(uuid,uuid)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_promo_fee_state_signature(uuid,uuid)'::regprocedure)) IS DISTINCT FROM 'b4ba6dd95cfeefc91322b8f4b88dd0d9' THEN
    RAISE EXCEPTION 'pre-image drift on fn_ca_promo_fee_state_signature(uuid,uuid)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_promo_shared_fee_state_live(uuid,uuid)'::regprocedure)) IS DISTINCT FROM '83f5d2197450bceb9b39ae136b56a949' THEN
    RAISE EXCEPTION 'pre-image drift on fn_ca_promo_shared_fee_state_live(uuid,uuid)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_promo_cashout_block(uuid,uuid)'::regprocedure)) IS DISTINCT FROM '159c6bde41e5175d156a30e2764501b9' THEN
    RAISE EXCEPTION 'pre-image drift on fn_ca_promo_cashout_block(uuid,uuid)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_promo_play_through_summary(uuid,uuid)'::regprocedure)) IS DISTINCT FROM 'c4ac48db5e9cc40107cf5b7fbdf7ac09' THEN
    RAISE EXCEPTION 'pre-image drift on fn_ca_promo_play_through_summary(uuid,uuid)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_accept_terms_revision(uuid,text)'::regprocedure)) IS DISTINCT FROM '1a0d5692834cfb54dc3aff95c41cab37' THEN
    RAISE EXCEPTION 'pre-image drift on fn_ca_accept_terms_revision(uuid,text)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_promo_cashout_eligibility_guard(text,uuid,uuid,uuid,numeric)'::regprocedure)) IS DISTINCT FROM 'a056191fe38c362729988cb627032c43' THEN
    RAISE EXCEPTION 'pre-image drift on fn_ca_promo_cashout_eligibility_guard';
  END IF;
END $preimage$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_pool_start(p_club uuid, p_user uuid)
 RETURNS timestamptz
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  RETURN (SELECT min(g.granted_at) FROM public.ca_promo_play_through_grants g
           WHERE g.club_id = p_club AND g.user_id = p_user);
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
   'cumulative_4x_20261229|' ||
   (SELECT count(*)::text FROM public.ca_promo_unlock_receipts u JOIN public.ca_promo_play_through_grants x ON x.id = u.grant_id
     WHERE x.club_id = p_club AND x.user_id = p_user) || '|' ||
   -- Entries whose event has not started: when one starts, its fee begins to count.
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

CREATE OR REPLACE FUNCTION public.fn_ca_promo_cashout_block(p_club_id uuid, p_user_id uuid)
 RETURNS TABLE(fees_left numeric, promo_received numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  first_credit timestamptz;
  paid numeric;
BEGIN
  -- cumulative_4x_20261229. Never depend on open custody or on net deposits.
  SELECT COALESCE(sum(g.amount), 0), min(g.granted_at)
    INTO promo_received, first_credit
    FROM public.ca_promo_play_through_grants g
   WHERE g.club_id = p_club_id AND g.user_id = p_user_id;
  fees_left := 0;
  IF first_credit IS NOT NULL THEN
    SELECT COALESCE(sum(e.fee_credit), 0) INTO paid
      FROM public.fn_ca_promo_fee_events(p_club_id, p_user_id, first_credit, clock_timestamp()) e;
    SELECT GREATEST(promo_received * 4 - GREATEST(paid - COALESCE(sum(u.fees_spent), 0), 0), 0)
      INTO fees_left
      FROM public.ca_promo_unlock_receipts u
      JOIN public.ca_promo_play_through_grants g ON g.id = u.grant_id
     WHERE g.club_id = p_club_id AND g.user_id = p_user_id AND u.step = 'winnings';
  END IF;
  RETURN NEXT;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_shared_fee_state_live(p_club uuid, p_user uuid)
 RETURNS TABLE(grant_id uuid, fee_start numeric, fees numeric, principal_target numeric, profit_target numeric, principal_state text, profit_state text, consumed_prefix numeric, phase_id uuid, phase_kind text, profit_earned numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
-- FEES_COUNTED_ONCE_20261224 / QUARTER_UNLOCKS_20261224
-- One cumulative threshold. Closed rows have no custody left to unlock.
-- The cashier still checks their debt even when no open rows exist.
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
    SELECT GREATEST(COALESCE(sum(e.fee_credit), 0), 0) INTO v_fees
      FROM public.fn_ca_promo_fee_events(p_club, p_user, v_start, now_at) e;
    SELECT COALESCE(sum(g.amount), 0) * 4 INTO v_target
      FROM public.ca_promo_play_through_grants g
     WHERE g.club_id = p_club AND g.user_id = p_user;
    SELECT COALESCE(sum(u.fees_spent), 0) INTO v_spent
      FROM public.ca_promo_unlock_receipts u
      JOIN public.ca_promo_play_through_grants g ON g.id = u.grant_id
     WHERE g.club_id = p_club AND g.user_id = p_user AND u.step = 'winnings';
    v_fees := GREATEST(v_fees - v_spent, 0);
    v_excess := GREATEST(v_fees - v_target, 0);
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
      -- Hold every open grant until the combined requirement is met.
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

CREATE OR REPLACE FUNCTION public.fn_ca_promo_play_through_summary(p_club_id uuid, p_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_locked      numeric := 0;
  v_target      numeric := 0;
  v_fees        numeric := 0;
  v_open        integer := 0;
  v_next_expiry timestamptz;
  v_balance     numeric := 0;
  v_progress    numeric := 0;
  v_expired numeric := 0;
  v_next_fees numeric := 0;
  v_next_chips numeric := 0;
BEGIN
  SELECT COALESCE(sum(s.remaining) FILTER (WHERE s.state IN ('locked', 'expired_pending')), 0),
         COALESCE(max(s.cum_target), 0),
         COALESCE(max(s.cycle_fees), 0),
         count(*) FILTER (WHERE s.state IN ('locked', 'expired_pending')),
         COALESCE(sum(s.remaining) FILTER (WHERE s.state = 'expired_pending'),0),
         min(s.expires_at) FILTER (WHERE s.state = 'locked')
    INTO v_locked, v_target, v_fees, v_open, v_expired, v_next_expiry
    FROM public.fn_ca_promo_play_through_state(p_club_id, p_user_id) s;

  SELECT COALESCE(m.chip_balance, 0) INTO v_balance
    FROM public.club_members m
   WHERE m.club_id = p_club_id AND m.user_id = p_user_id;

  v_balance  := COALESCE(v_balance, 0);
  v_progress := LEAST(v_fees, v_target);

  -- Even a player with no chips left from the grant can still owe fees.
  IF v_target = 0 THEN
    SELECT b.promo_received * 4, b.promo_received * 4 - b.fees_left
      INTO v_target, v_progress FROM public.fn_ca_promo_cashout_block(p_club_id, p_user_id) b;
  END IF;
  v_next_fees := GREATEST(v_target - v_progress, 0);
  v_next_chips := v_locked;

  RETURN public.fn_ca_promo_profit_summary(p_club_id,p_user_id)||jsonb_build_object(
    'locked',        v_locked,
    'next_unlock_fees', COALESCE(v_next_fees, 0),
    'next_unlock_chips', COALESCE(v_next_chips, 0),
    'open_grants',   v_open,
    'fee_target',    v_target,
    'fee_progress',  v_progress,
    'fee_remaining', GREATEST(v_target - v_progress, 0),
    'percent',       CASE WHEN v_progress >= v_target THEN 100
                          WHEN v_target <= 0 THEN 0
                          ELSE LEAST(99, floor(100 * v_progress / v_target)::integer) END,
    'wallet',        v_balance,
    'cashable', GREATEST(v_balance-public.fn_ca_promo_restricted_at(p_club_id,p_user_id,'player_wallet',p_user_id),0),
    'integrity_held',public.fn_ca_promo_integrity_locked_at(p_club_id,p_user_id,'player_wallet',p_user_id),
    'agent_integrity_held',public.fn_ca_promo_integrity_locked_at(p_club_id,p_user_id,'agent_wallet',p_user_id),
    'integrity_total_held',(SELECT COALESCE(sum(c.amount),0) FROM public.ca_promo_integrity_custody c WHERE c.club_id=p_club_id AND c.user_id=p_user_id AND c.amount>0 AND NOT EXISTS(SELECT 1 FROM public.ca_promo_integrity_releases r WHERE r.case_id=c.case_id)),
    'expired_locked',v_expired,
    'wallet_locked',public.fn_ca_promo_locked_at(p_club_id,p_user_id,'player_wallet',p_user_id),
    'agent_locked',public.fn_ca_promo_locked_at(p_club_id,p_user_id,'agent_wallet',p_user_id),
    'next_expiry_at', v_next_expiry
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_accept_terms_revision(p_user_id uuid, p_terms_revision text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  c_accepted CONSTANT text[] := ARRAY[
    '2026-12-23-18f2aacce0a36ac0',
    '2026-12-24-8dec828dc0465029',
    '2026-12-25-b78e4875a8dde5a0',
    '2026-12-26-c88157f0fe748ea6',
    '2026-12-27-933ec00bf051248d',
    '2026-12-28-c47fc49f60793053',
    '2026-12-29-ca4c1f3f27a805e6',
    '2026-12-30-32230ede92f20add',
    '2026-12-31-e4384b1d0f6d5a65',
    '2027-01-01-f0c8d82ff7328c13',
    '2027-01-02-2235ec105d11709c'
  ];
  accepted_at timestamptz;
  revision text;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'terms_acceptance_service_role_required' USING ERRCODE = '42501';
  END IF;
  IF p_user_id IS NULL OR p_terms_revision IS NULL OR array_position(c_accepted, p_terms_revision) IS NULL THEN
    RAISE EXCEPTION 'current_terms_revision_required' USING ERRCODE = '22023';
  END IF;
  SELECT p.club_arena_tos_accepted_at, p.club_arena_tos_revision
    INTO accepted_at, revision
    FROM public.profiles p
   WHERE p.id = p_user_id
     FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'terms_acceptance_profile_missing' USING ERRCODE = 'P0002';
  END IF;
  IF array_position(c_accepted, revision) > array_position(c_accepted, p_terms_revision) THEN
    RAISE EXCEPTION 'current_terms_revision_required' USING ERRCODE = '22023';
  END IF;
  IF revision IS DISTINCT FROM p_terms_revision OR accepted_at IS NULL OR NOT isfinite(accepted_at) THEN
    UPDATE public.profiles
       SET club_arena_tos_accepted_at = clock_timestamp(),
           club_arena_tos_revision = p_terms_revision
     WHERE id = p_user_id
     RETURNING club_arena_tos_accepted_at, club_arena_tos_revision INTO accepted_at, revision;
  END IF;
  RETURN jsonb_build_object('termsRevision', revision, 'acceptedAt', accepted_at);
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

    -- #2: 14-day minimum account age from signup for promo accounts.
    IF v_is_promo_only OR v_has_any_promo THEN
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

    -- RAKE_BEFORE_CASHOUT_20261228: no request at all while his free chips still need fees,
    -- including when deposits exceed grants.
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
    -- approval, and so does any request stamped with a payout date. The card names
    -- the cluster so the owner can judge it.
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

DO $postimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_promo_pool_start(uuid,uuid)'::regprocedure)) IS DISTINCT FROM '08aa19243911885877719a92a227acb8' THEN
    RAISE EXCEPTION 'post-image mismatch on fn_ca_promo_pool_start';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_promo_fee_state_signature(uuid,uuid)'::regprocedure)) IS DISTINCT FROM 'd95f8e79acb3692aaa3e24f31b611664' THEN
    RAISE EXCEPTION 'post-image mismatch on fn_ca_promo_fee_state_signature';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_promo_shared_fee_state_live(uuid,uuid)'::regprocedure)) IS DISTINCT FROM 'cb1b0a435703d94dcc5b721c54693413' THEN
    RAISE EXCEPTION 'post-image mismatch on fn_ca_promo_shared_fee_state_live';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_promo_cashout_block(uuid,uuid)'::regprocedure)) IS DISTINCT FROM '69fc89c0a9b6c1f91578cafbe79006b2' THEN
    RAISE EXCEPTION 'post-image mismatch on fn_ca_promo_cashout_block';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_promo_play_through_summary(uuid,uuid)'::regprocedure)) IS DISTINCT FROM '7d404e9170b70e29e0e4c78a2689975b' THEN
    RAISE EXCEPTION 'post-image mismatch on fn_ca_promo_play_through_summary';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_accept_terms_revision(uuid,text)'::regprocedure)) IS DISTINCT FROM '1eb842dba838efac6b880e848665eb91' THEN
    RAISE EXCEPTION 'post-image mismatch on fn_ca_accept_terms_revision';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_promo_cashout_eligibility_guard(text,uuid,uuid,uuid,numeric)'::regprocedure)) IS DISTINCT FROM '6d8eb1309b475b00871bbc158c148f88' THEN
    RAISE EXCEPTION 'post-image mismatch on fn_ca_promo_cashout_eligibility_guard';
  END IF;
END $postimage$;

-- Keep every helper private. Only the existing service entry points remain executable.
REVOKE ALL ON FUNCTION public.fn_ca_promo_pool_start(uuid,uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_fee_state_signature(uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_fee_state_signature(uuid,uuid) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_shared_fee_state_live(uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_shared_fee_state_live(uuid,uuid) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_cashout_block(uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_cashout_block(uuid,uuid) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_play_through_summary(uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_play_through_summary(uuid,uuid) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_accept_terms_revision(uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_accept_terms_revision(uuid,text) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_cashout_eligibility_guard(text,uuid,uuid,uuid,numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_cashout_eligibility_guard(text,uuid,uuid,uuid,numeric) TO service_role;

-- @probe-for: public.fn_ca_promo_cashout_eligibility_guard
-- @probe-for: public.fn_ca_promo_pool_start
-- @probe-for: public.fn_ca_promo_fee_state_signature
-- @probe-for: public.fn_ca_promo_shared_fee_state_live
-- @probe-for: public.fn_ca_promo_cashout_block
-- @probe-for: public.fn_ca_promo_play_through_summary
-- @probe-exempt: public.fn_ca_accept_terms_revision writes a real agreement and is tested in isolation.
DO $probe$
DECLARE c uuid := gen_random_uuid(); u uuid := gen_random_uuid();
BEGIN
  PERFORM public.fn_ca_promo_cashout_eligibility_guard('hold',c,u,u,50);
  PERFORM public.fn_ca_promo_pool_start(c,u);
  PERFORM public.fn_ca_promo_fee_state_signature(c,u);
  PERFORM public.fn_ca_promo_shared_fee_state_live(c,u);
  PERFORM public.fn_ca_promo_play_through_summary(c,u);
  IF (SELECT b.fees_left FROM public.fn_ca_promo_cashout_block(c,u) b) <> 0 THEN
    RAISE EXCEPTION 'unexpected promo debt';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
