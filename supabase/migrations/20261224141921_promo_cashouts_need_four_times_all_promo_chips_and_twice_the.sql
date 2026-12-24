-- Relaunch of #14220 (rolled back by #14242), part 1 of 2: the fee rule.
-- Database first. The client and its Terms publish only after both files are
-- read back on production.
-- @replaces-md5: public.fn_ca_promo_fee_state_signature(uuid,uuid)=5d997af38452f6e7a95e80eb48d53267
-- @replaces-md5: public.fn_ca_promo_shared_fee_state_live(uuid,uuid)=2f46693f32124f0caabcfe26bc18acec
-- @replaces-md5: public.fn_ca_promo_play_through_state(uuid,uuid)=d61a1476ee1c2d2fbfed688a043a5999
-- @replaces-md5: public.fn_ca_promo_profit_locked_at(uuid,uuid,text,uuid)=e8b36fb87918d7864b68865302fc2b2e
-- @replaces-md5: public.fn_ca_promo_profit_settle(uuid,uuid)=70216b6adfbc587a37e64a4f6afadfa3
-- @replaces-md5: public.fn_ca_promo_profit_summary(uuid,uuid)=aac1718cf52e8386f344624cd73d21ea
-- @replaces-md5: public.fn_ca_promo_profit_guard_exit(uuid)=708b0e2c84ed8e757e36e4fc79bb3033
-- @replaces-md5: public.fn_ca_promo_play_through_on_exit()=d85d3c6d1a4345afc8746d371c7fac72
-- @live-proof: position('v2_4x_all_2x_profit' in pg_get_functiondef('public.fn_ca_promo_fee_state_signature(uuid,uuid)'::regprocedure)) > 0 AND position('Cashouts Are Locked Until 100' in pg_get_functiondef('public.fn_ca_promo_play_through_on_exit()'::regprocedure)) > 0
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

-- Owner direction (2026-12-23 / 2026-12-24):
-- Stricter Promo Play-Through Rules (4x on ALL promo chips received + 2x fee on profit beyond that):
--   1. Qualifying fees must reach 4x ALL promo chips received in the active pool before
--      cashing out a SINGLE chip (neither promo principal nor promo profit).
--   2. Once the player crosses that 4x threshold, promo profit beyond that threshold
--      requires 2x its amount in additional qualifying fees to cash out ($2 rake per $1 profit).
--   3. Own chips, deposits, and rakeback remain exempt.
--   4. Applies at once to every gate still locked; unlocked gates and staff overrides stand.

-- 1. Invalidate cached fee states by bumping the signature version and including
--    active promo profit custody so profit-dependent targets stay fresh.
CREATE OR REPLACE FUNCTION public.fn_ca_promo_fee_state_signature(p_club uuid, p_user uuid)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 SELECT md5(
   'v2_4x_all_2x_profit|' ||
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
 WHERE g.club_id = p_club AND g.user_id = p_user;
$function$;

-- 2. Unified active-pool 4x principal + 2x excess-fee profit gate evaluator.
CREATE OR REPLACE FUNCTION public.fn_ca_promo_shared_fee_state_live(p_club uuid, p_user uuid)
 RETURNS TABLE(
   grant_id uuid,
   fee_start numeric,
   fees numeric,
   principal_target numeric,
   profit_target numeric,
   principal_state text,
   profit_state text,
   consumed_prefix numeric,
   phase_id uuid,
   phase_kind text,
   profit_earned numeric
 )
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  r record;
  observed jsonb;
  total numeric := 0;
  now_at timestamptz := clock_timestamp();
  from_at timestamptz;
  v_pool_start_at timestamptz;
  v_pool_start_fees numeric := 0;
  v_pool_fees numeric := 0;
  v_all_principal_target numeric := 0;
  v_total_profit_held numeric := 0;
  v_total_profit_target numeric := 0;
  v_excess_fees numeric := 0;
  v_principal_state text;
  v_profit_state text;
  v_is_active boolean;
  rows jsonb := '[]';
BEGIN
  SELECT min(p.activated_at) INTO from_at
    FROM public.ca_promo_profit_fee_phases p
    JOIN public.ca_promo_play_through_grants g ON g.id = p.grant_id
   WHERE g.club_id = p_club AND g.user_id = p_user;
  IF from_at IS NULL THEN
    RETURN;
  END IF;

  -- Sum all locked promo profit currently held by this player in this club.
  SELECT COALESCE(sum(c.amount), 0) INTO v_total_profit_held
    FROM public.ca_promo_profit_custody c
    JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id
   WHERE c.club_id = p_club
     AND c.user_id = p_user
     AND c.amount > 0
     AND w.unlocked_at IS NULL
     AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = c.grant_id);

  -- Compute active pool start time and combined 4x principal target across ALL
  -- open promo grants (or grants still carrying locked promo profit).
  SELECT min(p.activated_at),
         COALESCE(sum(g.fee_target) FILTER (WHERE p.source_kind = 'gift'), 0)
    INTO v_pool_start_at, v_all_principal_target
    FROM public.ca_promo_profit_fee_phases p
    JOIN public.ca_promo_play_through_grants g ON g.id = p.grant_id
    JOIN public.ca_promo_profit_gates w ON w.grant_id = g.id
    LEFT JOIN public.ca_promo_profit_overrides o ON o.grant_id = g.id
   WHERE g.club_id = p_club
     AND g.user_id = p_user
     AND (
       g.closed_at IS NULL
       OR (
         w.unlocked_at IS NULL
         AND o.overridden_at IS NULL
         AND EXISTS (SELECT 1 FROM public.ca_promo_profit_custody c WHERE c.grant_id = g.id AND c.amount > 0)
       )
     );

  WITH events AS MATERIALIZED (
    SELECT e.earned_at AS at, e.fee_credit AS credit
      FROM public.fn_ca_promo_fee_events(p_club, p_user, COALESCE(v_pool_start_at, from_at), now_at) e
  ), boundaries AS (
    SELECT now_at AS at, 'now'::text AS key
    UNION ALL
    SELECT COALESCE(v_pool_start_at, from_at), 'pool_start'::text
  ), observations AS (
    SELECT x.key, sum(x.credit) OVER (ORDER BY x.at, x.ordinal ROWS UNBOUNDED PRECEDING) AS value
      FROM (
        SELECT e.at, 1 AS ordinal, e.credit, NULL::text AS key FROM events e
        UNION ALL
        SELECT b.at, 0 AS ordinal, 0::numeric AS credit, b.key FROM boundaries b
      ) x
  )
  SELECT jsonb_object_agg(x.key, COALESCE(x.value, 0))
    INTO observed
    FROM observations x
   WHERE x.key IS NOT NULL;

  total := COALESCE((observed ->> 'now')::numeric, 0);
  v_pool_start_fees := COALESCE((observed ->> 'pool_start')::numeric, 0);
  v_pool_fees := GREATEST(total - v_pool_start_fees, 0);
  v_excess_fees := GREATEST(v_pool_fees - v_all_principal_target, 0);
  v_total_profit_target := round(v_total_profit_held * 2, 2);

  FOR r IN
    SELECT g.*,
           w.unlocked_at,
           o.overridden_at,
           p.id AS phase_id,
           p.source_kind AS phase_kind,
           p.activated_at,
           p.closed_at AS phase_closed_at,
           EXISTS (SELECT 1 FROM public.ca_promo_profit_custody c WHERE c.grant_id = g.id AND c.amount > 0) AS has_profit
      FROM public.ca_promo_profit_fee_phases p
      JOIN public.ca_promo_play_through_grants g ON g.id = p.grant_id
      JOIN public.ca_promo_profit_gates w ON w.grant_id = g.id
      LEFT JOIN public.ca_promo_profit_overrides o ON o.grant_id = g.id
     WHERE g.club_id = p_club AND g.user_id = p_user
     ORDER BY p.activated_at, p.id
  LOOP
    v_is_active := (
      r.closed_at IS NULL
      OR (r.unlocked_at IS NULL AND r.overridden_at IS NULL AND r.has_profit)
    );

    IF NOT v_is_active THEN
      v_principal_state := CASE WHEN r.close_reason = 'met' THEN 'met' ELSE 'closed' END;
      v_profit_state := CASE
        WHEN r.unlocked_at IS NOT NULL THEN 'met'
        WHEN r.overridden_at IS NOT NULL THEN 'override'
        ELSE 'lost'
      END;
      rows := rows || jsonb_build_array(jsonb_build_object(
        'grant_id', r.id,
        'fee_start', 0,
        'fees', 0,
        'principal_target', r.fee_target,
        'profit_target', 0,
        'principal_state', v_principal_state,
        'profit_state', v_profit_state,
        'consumed_prefix', 0,
        'phase_id', r.phase_id,
        'phase_kind', r.phase_kind,
        'profit_earned', 0
      ));
    ELSE
      IF r.phase_kind <> 'gift' THEN
        v_principal_state := 'closed';
      ELSIF r.closed_at IS NOT NULL THEN
        v_principal_state := CASE WHEN r.close_reason = 'met' THEN 'met' ELSE 'closed' END;
      ELSIF v_pool_fees >= v_all_principal_target THEN
        v_principal_state := 'met_pending';
      ELSIF r.expires_at <= now_at THEN
        v_principal_state := 'expired_pending';
      ELSE
        v_principal_state := 'locked';
      END IF;

      IF r.unlocked_at IS NOT NULL THEN
        v_profit_state := 'met';
      ELSIF r.overridden_at IS NOT NULL THEN
        v_profit_state := 'override';
      ELSIF v_pool_fees >= v_all_principal_target AND (v_total_profit_held <= 0 OR v_excess_fees >= v_total_profit_target) THEN
        v_profit_state := 'met_pending';
      ELSE
        v_profit_state := 'locked';
      END IF;

      rows := rows || jsonb_build_array(jsonb_build_object(
        'grant_id', r.id,
        'fee_start', v_pool_start_fees,
        'fees', v_pool_fees,
        'principal_target', r.fee_target,
        'profit_target', v_total_profit_target,
        'principal_state', v_principal_state,
        'profit_state', v_profit_state,
        'consumed_prefix', v_all_principal_target,
        'phase_id', r.phase_id,
        'phase_kind', r.phase_kind,
        'profit_earned', LEAST(v_excess_fees, v_total_profit_target)
      ));
    END IF;
  END LOOP;

  RETURN QUERY
  SELECT x.grant_id, x.fee_start, x.fees, x.principal_target, x.profit_target,
         x.principal_state, x.profit_state, x.consumed_prefix, x.phase_id, x.phase_kind, x.profit_earned
    FROM jsonb_to_recordset(rows) x(
      grant_id uuid, fee_start numeric, fees numeric, principal_target numeric, profit_target numeric,
      principal_state text, profit_state text, consumed_prefix numeric, phase_id uuid, phase_kind text, profit_earned numeric
    );
END;
$function$;

-- 3. Principal play-through state reports the combined 4x target across all open grants
--    and the actual pool fees earned (fixing any inflated per-grant fee_start offset).
CREATE OR REPLACE FUNCTION public.fn_ca_promo_play_through_state(p_club_id uuid, p_user_id uuid)
 RETURNS TABLE(
   grant_id uuid,
   amount numeric,
   remaining numeric,
   fee_target numeric,
   cum_target numeric,
   cycle_started_at timestamp with time zone,
   cycle_fees numeric,
   granted_at timestamp with time zone,
   expires_at timestamp with time zone,
   state text
 )
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 WITH shared AS MATERIALIZED (
   SELECT * FROM public.fn_ca_promo_shared_fee_state(p_club_id, p_user_id)
 ),
 current_principal AS MATERIALIZED (
   SELECT g.*, s.fees, s.principal_state, s.consumed_prefix
     FROM public.ca_promo_play_through_grants g
     JOIN shared s ON s.grant_id = g.id
    WHERE s.phase_kind = 'gift'
      AND g.club_id = p_club_id
      AND g.user_id = p_user_id
      AND g.closed_at IS NULL
 ),
 pool AS (
   SELECT COALESCE(max(c.consumed_prefix), 0) AS total_target,
          COALESCE(max(c.fees), 0) AS total_fees
     FROM current_principal c
 )
 SELECT c.id,
        c.amount,
        c.remaining,
        c.fee_target,
        CASE WHEN c.principal_state IN ('locked', 'met_pending', 'expired_pending')
             THEN pool.total_target ELSE 0 END,
        c.cycle_started_at,
        pool.total_fees,
        c.granted_at,
        c.expires_at,
        c.principal_state
   FROM current_principal c
   CROSS JOIN pool
  ORDER BY c.granted_at, c.id;
$function$;

-- 4. Locked promo profit at a location:
--    - On non-wallet locations (table_stack, pending_addon) or when raw profit = 0,
--      return raw custody immediately with zero fee-history scan.
--    - On player_wallet / agent_wallet, 100% of profit stays locked until BOTH 4x on
--      ALL promo chips received AND 2x on all promo profit are 100% met (no partial
--      profit cashout before full completion).
--    - Integrity review overlap always outlasts play-through.
CREATE OR REPLACE FUNCTION public.fn_ca_promo_profit_locked_at(
  p_club uuid,
  p_user uuid,
  p_kind text,
  p_entity uuid
)
 RETURNS numeric
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_raw numeric := 0;
  v_total_profit_held numeric := 0;
  v_pool_fees numeric := 0;
  v_principal_target numeric := 0;
  v_full_target numeric := 0;
  v_overlap numeric := 0;
BEGIN
  SELECT COALESCE(sum(c.amount), 0) INTO v_raw
    FROM public.ca_promo_profit_custody c
    JOIN public.ca_promo_profit_gates g ON g.grant_id = c.grant_id AND g.unlocked_at IS NULL
   WHERE c.club_id = p_club
     AND c.user_id = p_user
     AND c.kind = p_kind
     AND c.entity_id = p_entity
     AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = c.grant_id);

  IF v_raw <= 0 OR p_kind NOT IN ('player_wallet', 'agent_wallet') THEN
    RETURN v_raw;
  END IF;

  SELECT COALESCE(sum(c.amount), 0) INTO v_total_profit_held
    FROM public.ca_promo_profit_custody c
    JOIN public.ca_promo_profit_gates g ON g.grant_id = c.grant_id AND g.unlocked_at IS NULL
   WHERE c.club_id = p_club
     AND c.user_id = p_user
     AND c.amount > 0
     AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = c.grant_id);

  SELECT COALESCE(max(s.fees), 0),
         COALESCE(max(s.consumed_prefix), 0)
    INTO v_pool_fees, v_principal_target
    FROM public.fn_ca_promo_shared_fee_state(p_club, p_user) s
   WHERE s.consumed_prefix > 0;

  v_full_target := round(v_principal_target + v_total_profit_held * 2, 2);
  v_overlap := public.fn_ca_promo_profit_overlap_at(p_club, p_user, p_kind, p_entity);

  IF v_pool_fees >= v_full_target THEN
    RETURN GREATEST(v_overlap, 0);
  END IF;

  RETURN GREATEST(v_raw, v_overlap, 0);
END;
$function$;

-- 5. Settle promo profit gates only when both 4x all-promo AND 2x profit fees are met.
CREATE OR REPLACE FUNCTION public.fn_ca_promo_profit_settle(p_club uuid, p_user uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  r record;
BEGIN
  PERFORM 1
    FROM public.ca_promo_play_through_grants g
   WHERE g.club_id = p_club AND g.user_id = p_user
   ORDER BY g.granted_at, g.id
   FOR UPDATE;

  IF NOT EXISTS (
    SELECT 1
      FROM public.ca_promo_play_through_grants g
      JOIN public.ca_promo_profit_gates w ON w.grant_id = g.id
     WHERE g.club_id = p_club
       AND g.user_id = p_user
       AND w.unlocked_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = g.id)
  ) THEN
    RETURN;
  END IF;

  IF COALESCE(current_setting('app.ca_promo_fee_state', true), '') <> 'live' THEN
    PERFORM public.fn_ca_promo_fee_state_ensure(p_club, p_user);
    IF NOT EXISTS (
      SELECT 1
        FROM public.fn_ca_promo_shared_fee_state(p_club, p_user) s
        JOIN public.ca_promo_profit_gates w ON w.grant_id = s.grant_id AND w.unlocked_at IS NULL
       WHERE s.profit_state = 'met_pending'
         AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = s.grant_id)
    ) THEN
      RETURN;
    END IF;
  END IF;

  FOR r IN
    SELECT DISTINCT s.grant_id
      FROM public.fn_ca_promo_shared_fee_state_live(p_club, p_user) s
     WHERE s.profit_state = 'met_pending'
  LOOP
    UPDATE public.ca_promo_profit_gates
       SET unlocked_at = clock_timestamp()
     WHERE grant_id = r.grant_id
       AND unlocked_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = r.grant_id);
  END LOOP;
END;
$function$;

-- 6. Profit summary reports exact combined target (4x all promo + 2x profit), progress,
--    and remaining fees after the 2x profit allowance.
CREATE OR REPLACE FUNCTION public.fn_ca_promo_profit_summary(p_club uuid, p_user uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_raw_held numeric := 0;
  v_pool_fees numeric := 0;
  v_principal_target numeric := 0;
  v_excess numeric := 0;
  v_allowance numeric := 0;
  held numeric := 0;
  target numeric := 0;
  progress numeric := 0;
  agent_balance numeric := 0;
  wallet_held numeric := 0;
  agent_held numeric := 0;
  override_available boolean := false;
BEGIN
  SELECT COALESCE(sum(c.amount), 0) INTO v_raw_held
    FROM public.ca_promo_profit_custody c
    JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id
   WHERE c.club_id = p_club
     AND c.user_id = p_user
     AND w.unlocked_at IS NULL
     AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = c.grant_id);

  SELECT COALESCE(max(s.fees), 0),
         COALESCE(max(s.consumed_prefix), 0)
    INTO v_pool_fees, v_principal_target
    FROM public.fn_ca_promo_shared_fee_state(p_club, p_user) s
   WHERE s.consumed_prefix > 0;

  IF v_raw_held > 0 THEN
    target := round(v_principal_target + v_raw_held * 2, 2);
    progress := LEAST(v_pool_fees, target);
    held := CASE WHEN v_pool_fees >= target THEN 0 ELSE v_raw_held END;
  ELSE
    target := 0;
    progress := 0;
    held := 0;
  END IF;

  override_available := (
    EXISTS (
      SELECT 1
        FROM public.ca_promo_play_through_grants original
       WHERE original.club_id = p_club
         AND original.user_id = p_user
         AND original.closed_at IS NULL
         AND original.remaining > 0
    )
    OR EXISTS (
      SELECT 1
        FROM public.ca_promo_play_through_grants original
        JOIN public.ca_promo_profit_gates w ON w.grant_id = original.id
       WHERE original.club_id = p_club
         AND original.user_id = p_user
         AND w.unlocked_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = original.id)
         AND EXISTS (SELECT 1 FROM public.ca_promo_profit_custody c WHERE c.grant_id = original.id AND c.amount > 0)
    )
  );

  SELECT COALESCE(a.agent_wallet_balance, 0) INTO agent_balance
    FROM public.agents a
   WHERE a.club_id = p_club AND a.user_id = p_user;

  wallet_held := public.fn_ca_promo_profit_locked_at(p_club, p_user, 'player_wallet', p_user);
  agent_held := public.fn_ca_promo_profit_locked_at(p_club, p_user, 'agent_wallet', p_user);
  held := GREATEST(held, wallet_held + agent_held);

  RETURN jsonb_build_object(
    'wallet_profit_locked', wallet_held,
    'agent_profit_locked', agent_held,
    'profit_locked', held,
    'profit_fee_target', target,
    'profit_fee_progress', progress,
    'profit_fee_remaining', GREATEST(target - progress, 0),
    'profit_percent', CASE
      WHEN held <= 0 THEN 100
      WHEN target <= 0 THEN 0
      ELSE LEAST(99.99, round(100 * progress / target, 2))
    END,
    'integrity_review_available', EXISTS (
      SELECT 1
        FROM public.ca_promo_integrity_cases k
       WHERE (
         (k.club_id = p_club AND k.recipient_id = p_user)
         OR EXISTS (
           SELECT 1
             FROM public.ca_promo_integrity_custody c
            WHERE c.case_id = k.id
              AND c.club_id = p_club
              AND c.user_id = p_user
              AND c.amount > 0
         )
       )
       AND NOT EXISTS (SELECT 1 FROM public.ca_promo_integrity_releases r WHERE r.case_id = k.id)
    ),
    'override_available', COALESCE(override_available, false),
    'agent_wallet', agent_balance,
    'agent_cashable', CASE
      WHEN agent_balance IS NULL THEN NULL
      ELSE GREATEST(agent_balance - public.fn_ca_promo_restricted_at(p_club, p_user, 'agent_wallet', p_user), 0)
    END
  );
END;
$function$;

-- 7. Update exit guard refusal copy to match the 4x all-promo + 2x profit rule.
CREATE OR REPLACE FUNCTION public.fn_ca_promo_profit_guard_exit(p_ledger uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  l public.chip_ledger%ROWTYPE;
  restricted numeric;
  balance numeric;
BEGIN
  SELECT * INTO STRICT l FROM public.chip_ledger WHERE id = p_ledger;
  IF l.from_type NOT IN ('player_wallet', 'agent_wallet')
     OR public.fn_ca_promo_profit_locked_at(l.club_id, l.from_entity_id, l.from_type, l.from_entity_id) <= 0 THEN
    RETURN;
  END IF;
  restricted := public.fn_ca_promo_restricted_at(l.club_id, l.from_entity_id, l.from_type, l.from_entity_id);
  IF l.from_type = 'agent_wallet' THEN
    SELECT agent_wallet_balance INTO balance FROM public.agents WHERE club_id = l.club_id AND user_id = l.from_entity_id;
  ELSE
    SELECT chip_balance INTO balance FROM public.club_members WHERE club_id = l.club_id AND user_id = l.from_entity_id;
  END IF;
  IF COALESCE(balance, 0) < restricted THEN
    RAISE EXCEPTION 'Promo Winnings Stay Locked Until 4x Fees On All Promo Chips Plus 2x Fees On Profit Are Paid.'
      USING ERRCODE = 'P0001', HINT = 'promo_winnings_play_through_locked';
  END IF;
END;
$function$;

-- 7a. Promo-Only: at least one promo grant in the club and no deposit there.
--    treasury_transfer is referral rakeback (0.01 to 1.66 a time), not a deposit.
CREATE OR REPLACE FUNCTION public.fn_ca_is_promo_only_player(p_club_id uuid, p_user_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT EXISTS (
    SELECT 1
      FROM public.ca_promo_play_through_grants g
     WHERE g.club_id = p_club_id
       AND g.user_id = p_user_id
  )
  AND NOT EXISTS (
    SELECT 1
      FROM public.chip_ledger l
     WHERE l.club_id = p_club_id
       AND l.to_type = 'player_wallet'
       AND l.to_entity_id = p_user_id
       AND l.category IN ('agent_send', 'club_bank_send', 'deposit', 'buyin_deposit')
       AND l.amount > 0
       AND COALESCE(l.status, 'posted') = 'posted'
  );
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_is_promo_only_player(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_is_promo_only_player(uuid, uuid) TO service_role;

-- 7b. A player who never deposited has no cashout at all until every promo
--     requirement is met. A depositor may cash out his own chips; the guards
--     below still refuse any part of a request that reaches locked promo chips.
CREATE OR REPLACE FUNCTION public.fn_ca_promo_play_through_on_exit()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  source record;
  locked numeric;
  profit_locked numeric;
  balance numeric;
  s jsonb;
  v_needed numeric;
BEGIN
  PERFORM set_config('app.ca_promo_fee_state', 'live', true);

  IF EXISTS (
    SELECT 1 FROM public.ca_promo_profit_custody c
    JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id AND w.unlocked_at IS NULL
    WHERE c.club_id = NEW.club_id AND c.user_id = NEW.from_entity_id
      AND c.kind = NEW.from_type AND c.entity_id = NEW.from_entity_id AND c.amount > 0
      AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = c.grant_id)
  ) THEN
    PERFORM public.fn_ca_promo_profit_prelock_source(NEW.club_id, NEW.from_entity_id, NEW.from_type, NEW.from_entity_id);
    FOR source IN
      SELECT DISTINCT g.club_id, g.user_id FROM public.ca_promo_profit_custody c
      JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id AND w.unlocked_at IS NULL
      JOIN public.ca_promo_play_through_grants g ON g.id = c.grant_id
      WHERE c.club_id = NEW.club_id AND c.user_id = NEW.from_entity_id
        AND c.kind = NEW.from_type AND c.entity_id = NEW.from_entity_id AND c.amount > 0
        AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = c.grant_id)
      ORDER BY g.club_id, g.user_id
    LOOP
      PERFORM public.fn_ca_promo_profit_settle(source.club_id, source.user_id);
    END LOOP;
  END IF;

  PERFORM public.fn_ca_promo_integrity_guard_exit(NEW.id);

  IF EXISTS (
    SELECT 1 FROM public.ca_promo_play_through_grants
     WHERE club_id = NEW.club_id AND user_id = NEW.from_entity_id AND closed_at IS NULL
  ) THEN
    PERFORM public.fn_ca_promo_play_through_settle(NEW.club_id, NEW.from_entity_id);
  END IF;

  -- Promo-Only: no cashout until 4x on all promo chips and 2x on profit are met.
  IF NEW.category = 'escrow_hold' AND NEW.from_type IN ('player_wallet', 'agent_wallet')
     AND public.fn_ca_is_promo_only_player(NEW.club_id, NEW.from_entity_id) THEN
    locked := public.fn_ca_promo_locked_at(NEW.club_id, NEW.from_entity_id, NEW.from_type, NEW.from_entity_id);
    profit_locked := public.fn_ca_promo_profit_locked_at(NEW.club_id, NEW.from_entity_id, NEW.from_type, NEW.from_entity_id);
    IF locked > 0 OR profit_locked > 0 THEN
      s := public.fn_ca_promo_play_through_summary(NEW.club_id, NEW.from_entity_id);
      v_needed := GREATEST(
        COALESCE((s ->> 'fee_remaining')::numeric, 0),
        COALESCE((s ->> 'profit_fee_remaining')::numeric, 0)
      );
      RAISE EXCEPTION 'Promo Play Through: Cashouts Are Locked Until 100%% Of Your Promo Requirements Are Met (% More Chips In Fees Needed).',
        trim(to_char(v_needed, 'FM999999999990.00'))
        USING ERRCODE = 'P0001', HINT = 'promo_play_through_locked';
    END IF;
  END IF;

  PERFORM public.fn_ca_promo_profit_guard_exit(NEW.id);

  IF NOT EXISTS (
    SELECT 1 FROM public.ca_promo_play_through_grants
     WHERE club_id = NEW.club_id AND user_id = NEW.from_entity_id AND closed_at IS NULL
  ) THEN
    RETURN NULL;
  END IF;

  locked := public.fn_ca_promo_locked_at(NEW.club_id, NEW.from_entity_id, NEW.from_type, NEW.from_entity_id);
  IF locked <= 0 THEN RETURN NULL; END IF;

  IF NEW.from_type = 'agent_wallet' THEN
    SELECT agent_wallet_balance INTO balance FROM public.agents WHERE club_id = NEW.club_id AND user_id = NEW.from_entity_id;
  ELSE
    SELECT chip_balance INTO balance FROM public.club_members WHERE club_id = NEW.club_id AND user_id = NEW.from_entity_id;
  END IF;

  IF COALESCE(balance, 0) >= locked THEN RETURN NULL; END IF;

  IF NEW.to_type IN ('club_treasury', 'union_wallet')
     OR (NEW.to_type = 'promo_wallet' AND (NEW.category = 'reversal' OR (NEW.category = 'club_bank_claim' AND NEW.to_entity_id = NEW.club_id))) THEN
    PERFORM public.fn_ca_promo_move_custody(
      NEW.club_id, NEW.from_entity_id, NEW.from_type, NEW.from_entity_id,
      NULL, NULL, locked - GREATEST(COALESCE(balance, 0), 0), 'returned'
    );
  ELSE
    s := public.fn_ca_promo_play_through_summary(NEW.club_id, NEW.from_entity_id);
    RAISE EXCEPTION 'Promo Play Through: % Promo Chips Stay Locked Until % More Chips In Fees Are Paid.',
      trim(to_char(locked, 'FM999999999990.00')),
      trim(to_char((s ->> 'fee_remaining')::numeric, 'FM999999999990.00'))
      USING ERRCODE = 'P0001', HINT = 'promo_play_through_locked';
  END IF;
  RETURN NULL;
END;
$function$;

-- 8. A gate that already unlocked stays unlocked. ca_promo_profit_gate_final
--    makes every unlock final, and those players were told the winnings were
--    theirs. The new rule governs every gate that is still locked. The cashout
--    guards in the next file (14 days, 10x, owner approval) apply to everyone.

-- 9. Lock down SECURITY DEFINER helper functions to service_role only (invoked by
--    authorized RPCs and triggers, never directly by anon/authenticated callers).
REVOKE ALL ON FUNCTION public.fn_ca_promo_fee_state_signature(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_fee_state_signature(uuid, uuid) TO service_role;

REVOKE ALL ON FUNCTION public.fn_ca_promo_shared_fee_state_live(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_shared_fee_state_live(uuid, uuid) TO service_role;

REVOKE ALL ON FUNCTION public.fn_ca_promo_play_through_state(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_play_through_state(uuid, uuid) TO service_role;

REVOKE ALL ON FUNCTION public.fn_ca_promo_profit_locked_at(uuid, uuid, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_profit_locked_at(uuid, uuid, text, uuid) TO service_role;

REVOKE ALL ON FUNCTION public.fn_ca_promo_profit_settle(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_profit_settle(uuid, uuid) TO service_role;

REVOKE ALL ON FUNCTION public.fn_ca_promo_profit_summary(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_profit_summary(uuid, uuid) TO service_role;

REVOKE ALL ON FUNCTION public.fn_ca_promo_profit_guard_exit(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_profit_guard_exit(uuid) TO service_role;

REVOKE ALL ON FUNCTION public.fn_ca_promo_play_through_on_exit() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_play_through_on_exit() TO service_role;

-- @probe-exempt: public.fn_ca_promo_play_through_on_exit trigger function cannot be invoked directly outside a row trigger context

-- 10. Pre-commit execution probes (rolled back via subtransaction sentinel).
-- @probe-for: public.fn_ca_promo_shared_fee_state_live
DO $probe$
BEGIN
  PERFORM * FROM public.fn_ca_promo_shared_fee_state_live(
    '00000000-0000-0000-0000-000000000000'::uuid,
    '00000000-0000-0000-0000-000000000000'::uuid
  );
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_promo_profit_locked_at
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_profit_locked_at(
    '00000000-0000-0000-0000-000000000000'::uuid,
    '00000000-0000-0000-0000-000000000000'::uuid,
    'player_wallet',
    '00000000-0000-0000-0000-000000000000'::uuid
  );
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_is_promo_only_player
DO $probe$
BEGIN
  IF public.fn_ca_is_promo_only_player(
    '00000000-0000-0000-0000-000000000000'::uuid,
    '00000000-0000-0000-0000-000000000000'::uuid
  ) IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'nobody is not a promo-only player';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_promo_profit_settle
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_profit_settle(
    '00000000-0000-0000-0000-000000000000'::uuid,
    '00000000-0000-0000-0000-000000000000'::uuid
  );
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_promo_profit_summary
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_profit_summary(
    '00000000-0000-0000-0000-000000000000'::uuid,
    '00000000-0000-0000-0000-000000000000'::uuid
  );
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_promo_profit_guard_exit
DO $probe$
DECLARE
  v_ledger_id uuid;
BEGIN
  SELECT id INTO v_ledger_id FROM public.chip_ledger LIMIT 1;
  IF v_ledger_id IS NOT NULL THEN
    PERFORM public.fn_ca_promo_profit_guard_exit(v_ledger_id);
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
