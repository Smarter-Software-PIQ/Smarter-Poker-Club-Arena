-- public.fn_ca_union_promo_ticket_play_through() as production ran it on 2026-12-28, before 20261228154102.
CREATE OR REPLACE FUNCTION public.fn_ca_union_promo_ticket_play_through()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_union_id uuid;
  v_redeem_ledger_id uuid;
BEGIN
  IF OLD.status = 'issued' AND NEW.status = 'redeemed' THEN
    SELECT o.union_id
      INTO v_union_id
      FROM public.club_invite_promo_offers o
     WHERE o.ticket_id = NEW.id
       AND o.offer_type = 'ticket35'
     LIMIT 1;

    IF v_union_id IS NOT NULL THEN
      SELECT cl.id
        INTO v_redeem_ledger_id
        FROM public.chip_ledger cl
       WHERE cl.club_id = NEW.club_id
         AND cl.from_type = 'escrow'
         AND cl.to_type = 'player_wallet'
         AND cl.to_entity_id = NEW.holder_id
         AND cl.category = 'ticket_redeem'
         AND cl.amount = NEW.value
         AND (cl.from_entity_id = NEW.id OR cl.from_entity_id IS NULL)
       ORDER BY (cl.from_entity_id = NEW.id) DESC, cl.created_at DESC, cl.id DESC
       LIMIT 1;

      PERFORM public.fn_ca_promo_play_through_record_grant(
        NEW.club_id,
        NEW.holder_id,
        NEW.value,
        'promo_ticket_redeem',
        'union_promo_ticket_redeem:' || NEW.id::text,
        v_redeem_ledger_id,
        'union_wallet',
        v_union_id,
        NULL
      );
    END IF;
  END IF;
  RETURN NULL;
END;
$function$
;
