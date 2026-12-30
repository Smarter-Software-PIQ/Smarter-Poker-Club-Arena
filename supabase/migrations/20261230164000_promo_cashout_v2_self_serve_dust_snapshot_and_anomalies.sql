-- @live-proof: SELECT count(*) = 2 FROM pg_indexes WHERE schemaname = 'public' AND indexname IN ('idx_ca_promo_grants_member_granted_cover', 'idx_ca_promo_fee_receipts_charge_gross_cover')
-- ============================================================================
-- Promo Cashout V2 Suite:
--   1. Covering indexes for high-volume grinder fee & grant lookups
--   2. Immutable cashout decision snapshot (`cashout_requests.promo_state_snapshot`)
--      captured in `fn_ca_promo_cashout_requests_trigger` and surfaced in
--      `fn_notice_cashout_card` (Agent Cashout Approval Queue)
--   3. Shared diagnostic core (`fn_ca_cashout_diagnostic_core`) with:
--        - Grant source & date attribution (`active_grants`)
--        - Seated in-play chips (`in_play_chips`)
--        - Multi-club scope (`club_name`)
--        - Deposit-unlock eligibility & threshold (`deposit_unlock_eligible`,
--          `deposit_needed_to_unblock`)
--        - Sub-1-chip dust forfeit eligibility (`can_forfeit_dust`)
--        - 14-day promo-only unlock timestamp (`account_age_unlocks_at`)
--   4. Player self-serve read-only RPC (`fn_ca_my_cashout_diagnostic`)
--   5. One-click sub-1-chip promo dust forfeit RPC (`fn_ca_forfeit_promo_dust`)
--      delegating to `fn_ca_promo_return_principal` for full double-entry
--      ledger conservation back to the original promo fund
--   6. Admin blocked-depositors anomaly RPC (`fn_ca_staff_blocked_depositors`)
-- ============================================================================

-- 1. High-volume grinder covering indexes (CONCURRENTLY, outside transaction)
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_ca_promo_grants_member_granted_cover
  ON public.ca_promo_play_through_grants (club_id, user_id, granted_at, id)
  INCLUDE (amount, remaining, fee_target, closed_at, close_reason, source_kind);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_ca_promo_fee_receipts_charge_gross_cover
  ON public.ca_promo_event_fee_consumption_receipts (charge_ledger_id)
  INCLUDE (gross_fee);

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $verify_promo_v2_idx$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM pg_index i
      JOIN pg_class c ON c.oid = i.indexrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public'
       AND c.relname IN (
         'idx_ca_promo_grants_member_granted_cover',
         'idx_ca_promo_fee_receipts_charge_gross_cover'
       )
       AND NOT i.indisvalid
  ) THEN
    RAISE EXCEPTION 'promo cashout v2 covering index is INVALID';
  END IF;
END;
$verify_promo_v2_idx$;

-- 2. Immutable cashout decision snapshot column
ALTER TABLE public.cashout_requests
  ADD COLUMN IF NOT EXISTS promo_state_snapshot jsonb;

-- 3. Shared diagnostic core (internal; called only by SECURITY DEFINER wrappers)
CREATE OR REPLACE FUNCTION public.fn_ca_cashout_diagnostic_core(
  p_club_id uuid,
  p_user_id uuid,
  p_escrowed_amount numeric DEFAULT 0
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_escrow numeric := GREATEST(COALESCE(p_escrowed_amount, 0), 0);
  v_club_name text := '';
  v_wallet numeric := 0;
  v_in_play numeric := 0;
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
  v_age_unlocks_at timestamptz := NULL;
  v_min_cashout numeric := 0;
  v_summary jsonb;
  v_active_grants jsonb := '[]'::jsonb;
  v_block_reason text := NULL;
  v_block_detail text := NULL;
  v_routes_to text := 'agent_immediate';
  v_deposit_unlock_eligible boolean := false;
  v_deposit_needed numeric := 0;
  v_can_forfeit_dust boolean := false;
  v_wallet_promo_custody numeric := 0;
BEGIN
  SELECT COALESCE(c.name, '') INTO v_club_name
    FROM public.clubs c
   WHERE c.id = p_club_id;
  v_club_name := COALESCE(v_club_name, '');

  SELECT COALESCE(m.chip_balance, 0) INTO v_wallet
    FROM public.club_members m
   WHERE m.club_id = p_club_id AND m.user_id = p_user_id;
  v_wallet := COALESCE(v_wallet, 0) + v_escrow;

  SELECT COALESCE(sum(ts.stack), 0) INTO v_in_play
    FROM public.table_seats ts
   WHERE ts.club_id = p_club_id
     AND ts.user_id = p_user_id
     AND ts.left_at IS NULL
     AND ts.stack > 0;
  v_in_play := COALESCE(v_in_play, 0);

  v_restricted := public.fn_ca_promo_restricted_at(p_club_id, p_user_id, 'player_wallet', p_user_id);
  v_cashable := GREATEST(v_wallet - v_restricted, 0);
  v_own_cashable := public.fn_ca_promo_own_cashable(p_club_id, p_user_id, v_escrow);

  SELECT COALESCE(sum(g.remaining), 0),
         COALESCE(
           jsonb_agg(
             jsonb_build_object(
               'grant_id', g.id,
               'source_kind', g.source_kind,
               'granted_at', g.granted_at,
               'original_amount', round(g.amount, 2),
               'remaining_amount', round(g.remaining, 2)
             )
             ORDER BY g.granted_at DESC, g.id DESC
           ),
           '[]'::jsonb
         )
    INTO v_open_promo, v_active_grants
    FROM public.ca_promo_play_through_grants g
   WHERE g.club_id = p_club_id
     AND g.user_id = p_user_id
     AND g.closed_at IS NULL
     AND g.remaining > 0;

  v_open_promo := COALESCE(v_open_promo, 0);
  v_active_grants := COALESCE(v_active_grants, '[]'::jsonb);

  SELECT COALESCE(sum(pc.amount), 0) INTO v_wallet_promo_custody
    FROM public.ca_promo_principal_custody pc
    JOIN public.ca_promo_play_through_grants g ON g.id = pc.grant_id
   WHERE g.club_id = p_club_id
     AND g.user_id = p_user_id
     AND g.closed_at IS NULL
     AND pc.kind = 'player_wallet'
     AND pc.entity_id = p_user_id
     AND pc.amount > 0;
  v_wallet_promo_custody := COALESCE(v_wallet_promo_custody, 0);

  SELECT COALESCE(sum(c.amount), 0) INTO v_restricted_profits
    FROM public.ca_promo_profit_custody c
    JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id
   WHERE c.club_id = p_club_id AND c.user_id = p_user_id AND c.amount > 0 AND w.unlocked_at IS NULL
     AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = c.grant_id);
  v_restricted_profits := COALESCE(v_restricted_profits, 0);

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
    v_age_unlocks_at := v_created_at + make_interval(days => v_min_age_days);
  END IF;

  v_min_cashout := COALESCE(public.fn_club_effective_min_cashout(p_club_id), 0);
  v_summary := public.fn_ca_promo_play_through_summary(p_club_id, p_user_id);

  IF v_open_promo > 1 AND v_open_promo < 25 AND v_restricted_profits = 0 AND v_net_deposits <= 25 THEN
    v_deposit_unlock_eligible := true;
    v_deposit_needed := round(GREATEST(25.01 - v_net_deposits, 0.01), 2);
  END IF;

  v_can_forfeit_dust := (
    v_open_promo > 0
    AND v_open_promo <= 1.00
    AND v_restricted_profits = 0
    AND v_wallet_promo_custody >= v_open_promo
    AND (v_wallet - v_escrow) >= v_open_promo
  );

  IF v_is_promo_only AND v_age_unlocks_at IS NOT NULL AND clock_timestamp() < v_age_unlocks_at THEN
    v_block_reason := 'account_age_min';
    v_block_detail := 'Account must be ' || v_min_age_days || ' days old for promo-only cashouts.';
  ELSIF COALESCE(v_fees_left, 0) > 0 THEN
    v_block_reason := 'promo_rake_unpaid';
    v_block_detail := round(v_fees_left, 2)::text || ' chips in fees remaining before cashout.';
  ELSIF v_min_cashout > 0 AND v_cashable < v_min_cashout THEN
    v_block_reason := 'below_min_cashout';
    v_block_detail := 'Cashable balance (' || round(v_cashable, 2)::text || ') is below club minimum (' || round(v_min_cashout, 2)::text || ').';
  END IF;

  IF v_is_promo_only OR (v_cashable > 0 AND public.fn_ca_promo_cashout_is_promo(p_club_id, p_user_id, v_cashable, v_escrow)) THEN
    v_routes_to := 'owner_15th';
  END IF;

  RETURN jsonb_build_object(
    'club_name', v_club_name,
    'wallet_balance', round(v_wallet, 2),
    'in_play_chips', round(v_in_play, 2),
    'cashable_now', round(v_cashable, 2),
    'own_cashable_now', round(v_own_cashable, 2),
    'promo_locked', round(v_restricted, 2),
    'open_promo_chips', round(v_open_promo, 2),
    'restricted_promo_profits', round(v_restricted_profits, 2),
    'net_deposits', round(v_net_deposits, 2),
    'fees_required', round(COALESCE((v_summary->>'fee_target')::numeric, 0), 2),
    'fees_paid', round(COALESCE((v_summary->>'fee_progress')::numeric, 0), 2),
    'fees_remaining', round(COALESCE(v_fees_left, 0), 2),
    'is_promo_only', v_is_promo_only,
    'account_age_days', v_age_days,
    'min_account_age_days', v_min_age_days,
    'account_age_unlocks_at', v_age_unlocks_at,
    'min_cashout', round(v_min_cashout, 2),
    'blocked', v_block_reason IS NOT NULL,
    'block_reason', v_block_reason,
    'block_detail', v_block_detail,
    'routes_to', v_routes_to,
    'deposit_unlock_eligible', v_deposit_unlock_eligible,
    'deposit_needed_to_unblock', v_deposit_needed,
    'can_forfeit_dust', v_can_forfeit_dust,
    'active_grants', v_active_grants
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_cashout_diagnostic_core(uuid, uuid, numeric) FROM PUBLIC, anon, authenticated;

-- 4. Staff diagnostic wrapper (preserves signature, adds v2 fields)
CREATE OR REPLACE FUNCTION public.fn_ca_staff_member_cashout_diagnostic(
  p_club_id uuid,
  p_user_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND NOT public.fn_ca_is_club_staff(p_club_id, auth.uid()) THEN
    RAISE EXCEPTION 'staff_diagnostic_forbidden' USING ERRCODE = '42501';
  END IF;
  RETURN public.fn_ca_cashout_diagnostic_core(p_club_id, p_user_id, 0);
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_staff_member_cashout_diagnostic(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_staff_member_cashout_diagnostic(uuid, uuid) TO authenticated, service_role;

-- 5. Player self-serve read-only diagnostic RPC
CREATE OR REPLACE FUNCTION public.fn_ca_my_cashout_diagnostic(
  p_club_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not_authenticated' USING ERRCODE = '42501';
  END IF;
  RETURN public.fn_ca_cashout_diagnostic_core(p_club_id, v_uid, 0);
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_my_cashout_diagnostic(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_my_cashout_diagnostic(uuid) TO authenticated, service_role;

-- 6. One-click "Clear Promo Dust (<= 1 Chip)" RPC
--    Returns sub-1-chip unplayed promo principal to its original promo fund
--    via `fn_ca_promo_return_principal` (full double-entry ledger & custody
--    conservation). Never touches real deposits or active promo profits.
CREATE OR REPLACE FUNCTION public.fn_ca_forfeit_promo_dust(
  p_club_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_open_promo numeric := 0;
  v_restricted_profits numeric := 0;
  v_wallet_custody numeric := 0;
  v_returned numeric := 0;
  v_total_returned numeric := 0;
  v_grants_closed integer := 0;
  g record;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not_authenticated' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(sum(gr.remaining), 0) INTO v_open_promo
    FROM public.ca_promo_play_through_grants gr
   WHERE gr.club_id = p_club_id AND gr.user_id = v_uid AND gr.closed_at IS NULL AND gr.remaining > 0;

  IF v_open_promo <= 0 OR v_open_promo > 1.00 THEN
    RAISE EXCEPTION 'promo_dust_not_eligible'
      USING ERRCODE = 'P0001',
            HINT = 'cashier_promo_dust_not_eligible',
            DETAIL = 'Only unplayed promo balances of 1.00 chip or less can be cleared.';
  END IF;

  SELECT COALESCE(sum(c.amount), 0) INTO v_restricted_profits
    FROM public.ca_promo_profit_custody c
    JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id
   WHERE c.club_id = p_club_id AND c.user_id = v_uid AND c.amount > 0 AND w.unlocked_at IS NULL
     AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = c.grant_id);

  IF v_restricted_profits > 0 THEN
    RAISE EXCEPTION 'promo_dust_has_restricted_profits'
      USING ERRCODE = 'P0001',
            HINT = 'cashier_promo_dust_not_eligible';
  END IF;

  SELECT COALESCE(sum(pc.amount), 0) INTO v_wallet_custody
    FROM public.ca_promo_principal_custody pc
    JOIN public.ca_promo_play_through_grants gr ON gr.id = pc.grant_id
   WHERE gr.club_id = p_club_id
     AND gr.user_id = v_uid
     AND gr.closed_at IS NULL
     AND pc.kind = 'player_wallet'
     AND pc.entity_id = v_uid
     AND pc.amount > 0;

  IF v_wallet_custody < v_open_promo THEN
    RAISE EXCEPTION 'promo_dust_in_play'
      USING ERRCODE = 'P0001',
            HINT = 'cashier_promo_dust_in_play',
            DETAIL = 'Leave active tables or tournaments before clearing promo dust.';
  END IF;

  FOR g IN
    SELECT gr.id, gr.remaining
      FROM public.ca_promo_play_through_grants gr
     WHERE gr.club_id = p_club_id
       AND gr.user_id = v_uid
       AND gr.closed_at IS NULL
       AND gr.remaining > 0
     ORDER BY gr.granted_at, gr.id
  LOOP
    v_returned := public.fn_ca_promo_return_principal(
      g.id,
      'player_wallet',
      'returned',
      g.remaining,
      'player_dust_forfeit:' || g.id::text
    );
    IF v_returned > 0 THEN
      v_total_returned := v_total_returned + v_returned;
      v_grants_closed := v_grants_closed + 1;
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'forfeited_amount', round(v_total_returned, 2),
    'grants_closed', v_grants_closed,
    'diagnostic', public.fn_ca_cashout_diagnostic_core(p_club_id, v_uid, 0)
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_forfeit_promo_dust(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_forfeit_promo_dust(uuid) TO authenticated, service_role;

-- 7. Admin "Blocked Depositors" anomaly RPC
CREATE OR REPLACE FUNCTION public.fn_ca_staff_blocked_depositors(
  p_club_id uuid,
  p_limit integer DEFAULT 50
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 200);
  v_rows jsonb := '[]'::jsonb;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND NOT public.fn_ca_is_club_staff(p_club_id, auth.uid()) THEN
    RAISE EXCEPTION 'staff_diagnostic_forbidden' USING ERRCODE = '42501';
  END IF;

  WITH candidates AS (
    SELECT DISTINCT g.user_id
      FROM public.ca_promo_play_through_grants g
     WHERE g.club_id = p_club_id AND g.closed_at IS NULL AND g.remaining > 0
    UNION
    SELECT DISTINCT c.user_id
      FROM public.ca_promo_profit_custody c
      JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id
     WHERE c.club_id = p_club_id AND c.amount > 0 AND w.unlocked_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = c.grant_id)
  ),
  evaluated AS (
    SELECT
      cand.user_id,
      public.fn_notify_display_name(cand.user_id) AS display_name,
      COALESCE(m.chip_balance, 0) AS wallet_balance,
      public.fn_ca_net_deposits(p_club_id, cand.user_id) AS net_deposits,
      b.fees_left AS fees_remaining,
      COALESCE((
        SELECT sum(g.remaining) FROM public.ca_promo_play_through_grants g
         WHERE g.club_id = p_club_id AND g.user_id = cand.user_id AND g.closed_at IS NULL
      ), 0) AS open_promo_chips,
      COALESCE(
        (public.fn_ca_promo_play_through_summary(p_club_id, cand.user_id) ->> 'fee_progress')::numeric,
        0
      ) AS fees_paid
    FROM candidates cand
    LEFT JOIN public.club_members m ON m.club_id = p_club_id AND m.user_id = cand.user_id
    CROSS JOIN LATERAL public.fn_ca_promo_cashout_block(p_club_id, cand.user_id) b
    WHERE COALESCE(b.fees_left, 0) > 0
  )
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'user_id', e.user_id,
        'display_name', e.display_name,
        'wallet_balance', round(e.wallet_balance, 2),
        'open_promo_chips', round(e.open_promo_chips, 2),
        'net_deposits', round(e.net_deposits, 2),
        'fees_paid', round(e.fees_paid, 2),
        'fees_remaining', round(e.fees_remaining, 2)
      )
      ORDER BY e.net_deposits DESC, e.fees_remaining DESC, e.user_id
    ),
    '[]'::jsonb
  ) INTO v_rows
  FROM (
    SELECT * FROM evaluated
     WHERE net_deposits > 0
     ORDER BY net_deposits DESC, fees_remaining DESC, user_id
     LIMIT v_limit
  ) e;

  RETURN jsonb_build_object(
    'club_id', p_club_id,
    'count', jsonb_array_length(v_rows),
    'items', v_rows
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_staff_blocked_depositors(uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_staff_blocked_depositors(uuid, integer) TO authenticated, service_role;

-- 8. Capture immutable `promo_state_snapshot` on cashout request INSERT and freeze on UPDATE
--    Hot-path lightweight scalar reads only (zero extra Seq Scans on ca_promo_profit_custody
--    or fn_ca_promo_play_through_summary during cashout request submission).
CREATE OR REPLACE FUNCTION public.fn_ca_promo_cashout_requests_trigger()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_wallet numeric := 0;
  v_open_promo numeric := 0;
  v_fees_required numeric := 0;
  v_restricted_profits numeric := 0;
  v_promo_locked numeric := 0;
  v_cashable numeric := 0;
  v_net_deposits numeric := 0;
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.payout_opens_at := NULL;
    IF NEW.status = 'pending' THEN
      PERFORM public.fn_ca_promo_cashout_eligibility_guard(
        'hold', NEW.club_id, NEW.player_id, COALESCE(auth.uid(), NEW.player_id), NEW.amount
      );
      -- The chips are already off his wallet here.
      IF public.fn_ca_promo_cashout_is_promo(NEW.club_id, NEW.player_id, NEW.amount, NEW.amount) THEN
        NEW.payout_opens_at := public.fn_ca_promo_payout_opens_at(clock_timestamp());
      END IF;
      SELECT COALESCE(m.chip_balance, 0) INTO v_wallet
        FROM public.club_members m
       WHERE m.club_id = NEW.club_id AND m.user_id = NEW.player_id;
      v_wallet := COALESCE(v_wallet, 0) + NEW.amount;

      SELECT COALESCE(sum(g.remaining), 0), COALESCE(sum(g.fee_target), 0)
        INTO v_open_promo, v_fees_required
        FROM public.ca_promo_play_through_grants g
       WHERE g.club_id = NEW.club_id AND g.user_id = NEW.player_id AND g.closed_at IS NULL;

      SELECT COALESCE(sum(c.amount), 0) INTO v_restricted_profits
        FROM public.ca_promo_profit_custody c
        JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id
       WHERE c.club_id = NEW.club_id
         AND c.user_id = NEW.player_id
         AND c.kind = 'player_wallet'
         AND c.entity_id = NEW.player_id
         AND c.amount > 0
         AND w.unlocked_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = c.grant_id);

      v_promo_locked := COALESCE(v_open_promo, 0) + COALESCE(v_restricted_profits, 0);
      v_cashable := GREATEST(v_wallet - v_promo_locked, 0);
      v_net_deposits := public.fn_ca_net_deposits(NEW.club_id, NEW.player_id);

      NEW.promo_state_snapshot := jsonb_build_object(
        'captured_at', clock_timestamp(),
        'requested_amount', round(NEW.amount, 2),
        'wallet_balance', round(v_wallet, 2),
        'cashable_now', round(v_cashable, 2),
        'promo_locked', round(v_promo_locked, 2),
        'open_promo_chips', round(COALESCE(v_open_promo, 0), 2),
        'restricted_promo_profits', round(COALESCE(v_restricted_profits, 0), 2),
        'net_deposits', round(COALESCE(v_net_deposits, 0), 2),
        'fees_required', round(COALESCE(v_fees_required, 0), 2),
        'routes_to', CASE WHEN NEW.payout_opens_at IS NOT NULL THEN 'owner_15th' ELSE 'agent_immediate' END
      );
    END IF;
    RETURN NEW;
  END IF;
  -- The date and decision snapshot a player was given never move.
  NEW.payout_opens_at := OLD.payout_opens_at;
  NEW.promo_state_snapshot := OLD.promo_state_snapshot;
  IF OLD.status = 'pending' AND NEW.status = 'approved' THEN
    PERFORM public.fn_ca_promo_cashout_eligibility_guard(
      'approval', NEW.club_id, NEW.player_id, COALESCE(auth.uid(), NEW.agent_id), NEW.amount
    );
    IF NEW.payout_opens_at > clock_timestamp() THEN
      RAISE EXCEPTION 'This Promo Cashout Can Be Approved From %.',
        trim(to_char(NEW.payout_opens_at AT TIME ZONE 'America/Chicago', 'FMMonth FMDD, YYYY'))
        USING ERRCODE = 'P0001', HINT = 'cashier_promo_payout_not_open',
              DETAIL = to_char(NEW.payout_opens_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"');
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_promo_cashout_requests_trigger() FROM PUBLIC, anon, authenticated;

-- 9. Surface `promo_state_snapshot` in `fn_notice_cashout_card` (Agent Cashout Queue)
CREATE OR REPLACE FUNCTION public.fn_notice_cashout_card(p_actor uuid, p_cashout uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  r public.cashout_requests;
  c public.clubs;
  n uuid;
  role text;
  can_decide boolean;
  can_escalate boolean;
  v_threshold integer := 4;
  v_is_promo_only boolean := false;
  v_lifetime_rake numeric := 0;
  v_promo_granted numeric := 0;
  v_cluster jsonb;
  v_cluster_matched boolean := false;
BEGIN
  SELECT * INTO r FROM public.cashout_requests WHERE id = p_cashout;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO c FROM public.clubs WHERE id = r.club_id;
  SELECT notice_id INTO n FROM public.club_cashout_escalations WHERE cashout_id = r.id;
  role := public.fn_club_notice_role(r.club_id, p_actor);
  SELECT COALESCE(s.overdue_threshold_hours, 4) INTO v_threshold
    FROM public.club_payout_alert_settings s
   WHERE s.club_id = r.club_id;
  v_threshold := COALESCE(v_threshold, 4);

  v_is_promo_only := public.fn_ca_is_promo_only_player(r.club_id, r.player_id);
  SELECT COALESCE(round(sum(u.rake_cents)::numeric / 100.0, 2), 0)
    INTO v_lifetime_rake
    FROM public.ca_club_rake_daily_user u
   WHERE u.club_id = r.club_id AND u.user_id = r.player_id;
  SELECT COALESCE(round(sum(g.amount), 2), 0)
    INTO v_promo_granted
    FROM public.ca_promo_play_through_grants g
   WHERE g.club_id = r.club_id AND g.user_id = r.player_id;

  IF v_is_promo_only OR r.payout_opens_at IS NOT NULL THEN
    v_cluster := public.fn_ca_promo_cluster_matches(r.player_id);
    v_cluster_matched := COALESCE((v_cluster ->> 'matched')::boolean, false);
  ELSE
    v_cluster := jsonb_build_object('matched', false, 'match_count', 0, 'signals', '[]'::jsonb);
  END IF;

  can_decide := r.status = 'pending' AND p_actor <> r.player_id AND
    CASE WHEN n IS NOT NULL OR v_is_promo_only OR r.payout_opens_at IS NOT NULL THEN role IN ('owner', 'co_owner', 'admin')
      ELSE public.fn_club_cashier_can_transact(r.club_id, p_actor, r.player_id)
    END;
  can_escalate := n IS NULL AND r.status = 'pending' AND p_actor <> r.player_id AND role IS NOT NULL AND (
    p_actor = r.agent_id
    OR (
      role IN ('owner', 'co_owner', 'admin')
      AND r.agent_id IS NOT NULL
      AND r.agent_id IS DISTINCT FROM c.owner_id
      AND GREATEST(r.created_at, r.payout_opens_at) < transaction_timestamp() - make_interval(hours => v_threshold)
    )
  );
  RETURN jsonb_build_object(
    'cashout_id', r.id,
    'club_id', r.club_id,
    'player_id', r.player_id,
    'agent_id', r.agent_id,
    'player_name', public.fn_notify_display_name(r.player_id),
    'agent_name', CASE WHEN r.agent_id IS NULL THEN NULL ELSE public.fn_notify_display_name(r.agent_id) END,
    'amount', round(r.amount, 2)::text,
    'status', r.status,
    'player_note', r.player_note,
    'agent_note', r.agent_note,
    'created_at', r.created_at,
    'is_escalated', n IS NOT NULL,
    'notice_id', n,
    'can_escalate', coalesce(can_escalate, false),
    'can_decide', coalesce(can_decide, false),
    'approval_destination', CASE WHEN n IS NOT NULL THEN 'club_bank' ELSE 'agent_wallet' END,
    'is_promo_only', v_is_promo_only,
    'lifetime_rake', v_lifetime_rake,
    'promo_granted_total', v_promo_granted,
    'payout_schedule', CASE WHEN v_is_promo_only OR r.payout_opens_at IS NOT NULL THEN '15th_of_month' ELSE 'standard' END,
    'payout_opens_at', r.payout_opens_at,
    'promo_state_snapshot', r.promo_state_snapshot,
    'cluster_matched', v_cluster_matched,
    'cluster_signals', COALESCE(v_cluster -> 'signals', '[]'::jsonb)
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_notice_cashout_card(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_notice_cashout_card(uuid, uuid) TO authenticated, service_role;

-- @probe-for: public.fn_ca_cashout_diagnostic_core
DO $probe$
BEGIN
  PERFORM public.fn_ca_cashout_diagnostic_core(gen_random_uuid(), gen_random_uuid(), 0);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_staff_member_cashout_diagnostic
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM public.fn_ca_staff_member_cashout_diagnostic(gen_random_uuid(), gen_random_uuid());
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_my_cashout_diagnostic
DO $probe$
DECLARE v_uid uuid := gen_random_uuid();
BEGIN
  PERFORM set_config('request.jwt.claim.sub', v_uid::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_uid::text, 'role', 'authenticated')::text, true);
  BEGIN
    PERFORM public.fn_ca_my_cashout_diagnostic(gen_random_uuid());
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM <> 'not_authenticated' THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_forfeit_promo_dust
DO $probe$
DECLARE v_uid uuid := gen_random_uuid();
BEGIN
  PERFORM set_config('request.jwt.claim.sub', v_uid::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_uid::text, 'role', 'authenticated')::text, true);
  BEGIN
    PERFORM public.fn_ca_forfeit_promo_dust(gen_random_uuid());
  EXCEPTION
    WHEN raise_exception THEN
      IF SQLERRM <> 'promo_dust_not_eligible' THEN RAISE; END IF;
    WHEN insufficient_privilege THEN
      IF SQLERRM <> 'not_authenticated' THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_staff_blocked_depositors
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM public.fn_ca_staff_blocked_depositors(gen_random_uuid(), 10);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_notice_cashout_card
DO $probe$
BEGIN
  PERFORM public.fn_notice_cashout_card(gen_random_uuid(), gen_random_uuid());
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
