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
