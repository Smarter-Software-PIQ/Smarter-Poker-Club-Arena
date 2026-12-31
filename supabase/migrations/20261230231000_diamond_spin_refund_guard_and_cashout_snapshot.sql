-- =============================================================================
-- Diamond Spin Refund / Chargeback Guard & Cashout Snapshot Attribution
-- =============================================================================
-- 1. Chargeback / refund guard on public.diamond_purchase_lots:
--    When a purchased diamond lot is refunded (refunded increases) or frozen
--    (frozen_at transitions NULL -> NOT NULL) AFTER the user has won
--    unrestricted chips from a purchased-majority Diamond Spin in the past 30
--    days, record an immutable review alert in
--    public.diamond_refund_unrestricted_spin_alerts for Cashier / Fraud review.
-- 2. Enrich public.fn_ca_promo_cashout_requests_trigger() so the immutable
--    cashout_requests.promo_state_snapshot records
--    `recent_unrestricted_diamond_spin_wins` (count of payout_unrestricted=true
--    wheel_spins for that player in that club over the last 30 days) using the
--    existing wheel_spins_user_time_idx index.
-- =============================================================================

-- @replaces-md5: public.fn_ca_promo_cashout_requests_trigger()=e2565b22ad6ee660e0249915a8cb396b
-- @live-proof: SELECT to_regclass('public.diamond_refund_unrestricted_spin_alerts') IS NOT NULL AND to_regprocedure('public.fn_ca_diamond_lot_refund_unrestricted_guard()') IS NOT NULL

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

-- 1. Review alert table for refunded/frozen diamond lots after unrestricted spins
CREATE TABLE IF NOT EXISTS public.diamond_refund_unrestricted_spin_alerts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lot_id uuid NOT NULL,
  user_id uuid NOT NULL,
  refunded_delta bigint NOT NULL DEFAULT 0,
  refunded_total bigint NOT NULL DEFAULT 0,
  frozen_triggered boolean NOT NULL DEFAULT false,
  unrestricted_spin_count integer NOT NULL DEFAULT 0,
  unrestricted_chips_won numeric(14,2) NOT NULL DEFAULT 0,
  detected_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  reviewed_at timestamptz,
  reviewed_by uuid,
  review_note text,
  UNIQUE (lot_id, refunded_total, frozen_triggered)
);

ALTER TABLE public.diamond_refund_unrestricted_spin_alerts ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.diamond_refund_unrestricted_spin_alerts FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.diamond_refund_unrestricted_spin_alerts TO service_role;

-- 2. Trigger function on public.diamond_purchase_lots
CREATE OR REPLACE FUNCTION public.fn_ca_diamond_lot_refund_unrestricted_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_refund_delta bigint := GREATEST(COALESCE(NEW.refunded, 0) - COALESCE(OLD.refunded, 0), 0);
  v_frozen_now boolean := (OLD.frozen_at IS NULL AND NEW.frozen_at IS NOT NULL);
  v_spin_count integer := 0;
  v_chips_won numeric := 0;
BEGIN
  IF v_refund_delta <= 0 AND NOT v_frozen_now THEN
    RETURN NEW;
  END IF;

  SELECT
    count(*)::integer,
    COALESCE(sum(
      CASE
        WHEN ws.outcome_kind = 'chips' THEN COALESCE(ws.outcome_amount, 0)
        ELSE 0
      END
    ), 0)
  INTO v_spin_count, v_chips_won
  FROM public.wheel_spins ws
  WHERE ws.user_id = NEW.user_id
    AND ws.created_at >= clock_timestamp() - interval '30 days'
    AND ws.payout_unrestricted = true;

  IF COALESCE(v_spin_count, 0) > 0 THEN
    INSERT INTO public.diamond_refund_unrestricted_spin_alerts (
      lot_id,
      user_id,
      refunded_delta,
      refunded_total,
      frozen_triggered,
      unrestricted_spin_count,
      unrestricted_chips_won
    )
    VALUES (
      NEW.id,
      NEW.user_id,
      v_refund_delta,
      COALESCE(NEW.refunded, 0),
      v_frozen_now,
      v_spin_count,
      round(COALESCE(v_chips_won, 0), 2)
    )
    ON CONFLICT (lot_id, refunded_total, frozen_triggered) DO NOTHING;
  END IF;

  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_diamond_lot_refund_unrestricted_guard() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_diamond_lot_refund_unrestricted_guard() TO service_role;

DROP TRIGGER IF EXISTS trg_ca_diamond_lot_refund_unrestricted_guard ON public.diamond_purchase_lots;
CREATE TRIGGER trg_ca_diamond_lot_refund_unrestricted_guard
  AFTER UPDATE OF refunded, frozen_at ON public.diamond_purchase_lots
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_ca_diamond_lot_refund_unrestricted_guard();

-- 3. Enrich immutable cashout_requests.promo_state_snapshot with recent unrestricted Diamond Spin wins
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
  v_unrestricted_spin_wins integer := 0;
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

      SELECT count(*)::integer INTO v_unrestricted_spin_wins
        FROM public.wheel_spins ws
       WHERE ws.user_id = NEW.player_id
         AND ws.created_at >= clock_timestamp() - interval '30 days'
         AND ws.club_id = NEW.club_id
         AND ws.payout_unrestricted = true;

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
        'recent_unrestricted_diamond_spin_wins', COALESCE(v_unrestricted_spin_wins, 0),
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
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_cashout_requests_trigger() TO service_role;

-- @probe-for: fn_ca_diamond_lot_refund_unrestricted_guard
-- @probe-for: fn_ca_promo_cashout_requests_trigger
DO $$
BEGIN
  IF to_regclass('public.diamond_refund_unrestricted_spin_alerts') IS NULL THEN
    RAISE EXCEPTION 'diamond_refund_unrestricted_spin_alerts table missing';
  END IF;
  IF to_regprocedure('public.fn_ca_diamond_lot_refund_unrestricted_guard()') IS NULL THEN
    RAISE EXCEPTION 'fn_ca_diamond_lot_refund_unrestricted_guard missing';
  END IF;
  IF to_regprocedure('public.fn_ca_promo_cashout_requests_trigger()') IS NULL THEN
    RAISE EXCEPTION 'fn_ca_promo_cashout_requests_trigger missing';
  END IF;
END $$;

COMMIT;
