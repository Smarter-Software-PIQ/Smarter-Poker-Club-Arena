-- Owner direction (2026-12-30):
-- If a player's wallet holds under 25 remaining promo chips and they have over
-- 25 chips in unrestricted net deposits, lift the blanket cashout block so
-- their deposited chips and profits can be cashed out freely. Only the promo
-- chips themselves (and any restricted promo profits) keep their play-through
-- requirement via fn_ca_promo_restricted_at / fn_ca_promo_play_through_state.
-- @replaces-md5: public.fn_ca_promo_cashout_block(uuid,uuid)=dbd38426286624e77480f596ade0ee40
-- @live-proof: position('under_25_promo_over_25_deposit_20261230' in pg_get_functiondef('public.fn_ca_promo_cashout_block(uuid,uuid)'::regprocedure)) > 0
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_promo_cashout_block(uuid,uuid)'::regprocedure)) IS DISTINCT FROM 'dbd38426286624e77480f596ade0ee40' THEN
    RAISE EXCEPTION 'pre-image drift on fn_ca_promo_cashout_block(uuid,uuid)';
  END IF;
END $preimage$;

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
BEGIN
  -- under_25_promo_over_25_deposit_20261230:
  -- 1. Once all promo principal is closed (lost, spent, returned, or unlocked)
  --    and no restricted promo profits remain, deposits with no promo chips have
  --    zero cashout fee requirements.
  -- 2. If remaining open promo chips are under 25 and unrestricted net deposits
  --    are over 25, lift the blanket cashout block so deposited chips and their
  --    profits can be cashed out freely; only the promo chips themselves (and
  --    any restricted promo profits) remain locked under play-through.
  fees_left := 0;
  promo_received := 0;
  SELECT COALESCE(sum(g.remaining), 0)
    INTO open_promo
    FROM public.ca_promo_play_through_grants g
   WHERE g.club_id = p_club_id AND g.user_id = p_user_id AND g.closed_at IS NULL;

  IF open_promo = 0
     AND NOT EXISTS (
       SELECT 1
         FROM public.ca_promo_profit_custody c
         JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id
        WHERE c.club_id = p_club_id AND c.user_id = p_user_id
          AND c.amount > 0 AND w.unlocked_at IS NULL
          AND NOT EXISTS (
            SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = c.grant_id
          )
     ) THEN
    RETURN NEXT;
    RETURN;
  END IF;

  IF open_promo < 25 AND public.fn_ca_net_deposits(p_club_id, p_user_id) > 25 THEN
    RETURN NEXT;
    RETURN;
  END IF;

  SELECT COALESCE(sum(g.amount), 0), min(g.granted_at)
    INTO promo_received, first_credit
    FROM public.ca_promo_play_through_grants g
   WHERE g.club_id = p_club_id AND g.user_id = p_user_id;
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

REVOKE ALL ON FUNCTION public.fn_ca_promo_cashout_block(uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_cashout_block(uuid,uuid) TO service_role;

DO $postimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_promo_cashout_block(uuid,uuid)'::regprocedure)) IS DISTINCT FROM 'e5acceaaaf53fe61bac98c78a74483ac' THEN
    RAISE EXCEPTION 'post-image mismatch on fn_ca_promo_cashout_block';
  END IF;
END $postimage$;

-- @probe-for: public.fn_ca_promo_cashout_block
DO $probe$
DECLARE c uuid := gen_random_uuid(); u uuid := gen_random_uuid();
BEGIN
  IF (SELECT b.fees_left FROM public.fn_ca_promo_cashout_block(c,u) b) <> 0 THEN
    RAISE EXCEPTION 'unexpected promo debt on empty account';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
