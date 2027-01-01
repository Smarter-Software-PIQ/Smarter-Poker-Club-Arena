CREATE OR REPLACE FUNCTION public.fn_ca_promo_add_daily_prize(p_ledger uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  l public.chip_ledger%ROWTYPE;
  v_prefix text;
  v_id uuid;
BEGIN
  SELECT * INTO STRICT l FROM public.chip_ledger WHERE id = p_ledger;
  SELECT d.grant_id INTO v_id FROM public.ca_promo_daily_prizes d WHERE d.ledger_id = p_ledger;
  IF FOUND THEN RETURN v_id; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.ca_promo_play_through_settings WHERE id AND enforced_from <= clock_timestamp()) THEN RETURN NULL; END IF;
  -- Takes the member's row, so two prizes at once join the same promo.
  PERFORM public.fn_ca_promo_play_through_settle(l.club_id, l.to_entity_id);
  v_prefix := 'daily_prizes:' || l.club_id || ':' || l.to_entity_id || ':' || l.from_entity_id || ':'
              || (clock_timestamp() AT TIME ZONE 'America/Chicago')::date || ':';
  SELECT g.id INTO v_id FROM public.ca_promo_play_through_grants g
   WHERE g.club_id = l.club_id AND g.user_id = l.to_entity_id AND g.closed_at IS NULL
     AND g.source_ref LIKE v_prefix || '%'
     AND NOT EXISTS (SELECT 1 FROM public.ca_promo_unlock_receipts u WHERE u.grant_id = g.id)
   ORDER BY g.granted_at, g.id LIMIT 1 FOR UPDATE;
  IF v_id IS NULL THEN
    v_id := public.fn_ca_promo_play_through_record_grant(l.club_id, l.to_entity_id, l.amount, 'other_promo',
      v_prefix || l.id, NULL, l.from_type, l.from_entity_id, NULL);
  ELSE
    WITH added AS (
      INSERT INTO public.ca_promo_principal_custody (grant_id, kind, entity_id, amount)
      VALUES (v_id, 'player_wallet', l.to_entity_id, l.amount)
      ON CONFLICT (grant_id, kind, entity_id) DO UPDATE SET amount = public.ca_promo_principal_custody.amount + EXCLUDED.amount
      RETURNING grant_id
    )
    UPDATE public.ca_promo_play_through_grants SET amount = amount + l.amount, remaining = remaining + l.amount
     WHERE id IN (SELECT grant_id FROM added);
  END IF;
  INSERT INTO public.ca_promo_daily_prizes (ledger_id, grant_id, amount) VALUES (l.id, v_id, l.amount);
  RETURN v_id;
END;
$function$;
