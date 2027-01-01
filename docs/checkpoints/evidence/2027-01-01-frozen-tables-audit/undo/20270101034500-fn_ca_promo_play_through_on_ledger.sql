CREATE OR REPLACE FUNCTION public.fn_ca_promo_play_through_on_ledger()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_op text := COALESCE(NEW.correlation_id::text, NEW.metadata ->> 'op_id',
                        NULLIF(current_setting('app.ledger_correlation', true), ''));
BEGIN
  IF NEW.club_id <> 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid AND v_op IS NOT NULL AND NEW.to_entity_id IS NOT NULL
     AND v_op = md5('bankroll-challenge-bonus:' || NEW.to_entity_id::text)::uuid::text THEN
    RETURN NULL;
  END IF;
  -- Purchased-majority Diamond Spin & bonus-game payouts are regular unrestricted chips.
  IF NEW.category IN ('wheel_prize', 'plinko_prize', 'crash_prize', 'mines_prize', 'crossing_prize')
     AND current_setting('app.diamond_prize_unrestricted', true) = 'true' THEN
    RETURN NULL;
  END IF;
  IF NEW.amount < 1 AND NEW.category IN ('wheel_prize', 'plinko_prize', 'crash_prize', 'mines_prize', 'crossing_prize') THEN
    PERFORM public.fn_ca_promo_add_daily_prize(NEW.id);
    RETURN NULL;
  END IF;
  PERFORM public.fn_ca_promo_play_through_record_grant(
    NEW.club_id,
    NEW.to_entity_id,
    NEW.amount,
    CASE
      WHEN NEW.category = 'wheel_prize' THEN 'wheel_prize'
      WHEN NEW.category LIKE '%\_prize' THEN 'other_promo'
      WHEN NEW.from_type = 'union_wallet' THEN 'union_promo'
      WHEN NEW.category = 'promo_send'
           AND COALESCE(NEW.metadata ->> 'actor_role', '') IN ('super_agent', 'agent', 'sub_agent')
        THEN 'agent_promo'
      ELSE 'club_promo'
    END,
    'chip_ledger:' || NEW.id::text,
    NEW.id,
    NEW.from_type,
    NEW.from_entity_id,
    NULL);
  RETURN NULL;
END;
$function$;
