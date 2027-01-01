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
