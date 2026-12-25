-- One deposited chip, or chips moved over from your own agent wallet, lifted
-- every promo-only rule for good, even after the chip was taken back. A player is
-- now a depositor once 25 chips he really bought stay with him: sales from staff,
-- own moves only up to what his agent wallet was sold, less sales taken back
-- before he played them. Seven people change sides and none of them can cash out
-- today anyway (all are under the 50 minimum); nothing they hold is locked again.
-- The small stakes limit looked only at the wallet, so putting the promo on one
-- table opened every other. It now counts promo chips anywhere in play.
-- @replaces-md5: public.fn_ca_is_promo_only_player(uuid,uuid)=a107a1c753ec98d322e0bdd8dc979402
-- @replaces-md5: public.fn_ca_promo_assert_stake_cap(uuid,uuid,uuid)=1efa7c78a41b6d31dffd20028c2152f1
-- @live-proof: position('DEPOSITOR_BOUGHT_CHIPS_20261224' in pg_get_functiondef('public.fn_ca_is_promo_only_player(uuid,uuid)'::regprocedure)) > 0 AND position('anywhere in play' in pg_get_functiondef('public.fn_ca_promo_assert_stake_cap(uuid,uuid,uuid)'::regprocedure)) > 0
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

-- What this member really bought. A send from staff is a sale of chips. Moving
-- chips over from your own agent wallet counts only up to what that wallet was
-- sold, never its commission, rakeback or promo. A send taken back before it
-- was ever played was no deposit.
CREATE FUNCTION public.fn_ca_net_deposits(p_club_id uuid, p_user_id uuid)
 RETURNS numeric
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH came_in AS MATERIALIZED (
    SELECT l.amount, l.created_at, l.to_type,
           (l.from_type = 'agent_wallet' AND l.from_entity_id = p_user_id) AS own_move
      FROM public.chip_ledger l
     WHERE l.club_id = p_club_id AND l.to_entity_id = p_user_id
       AND l.to_type IN ('player_wallet', 'agent_wallet') AND l.amount > 0
       AND l.category IN ('agent_send', 'club_bank_send', 'deposit', 'buyin_deposit')
       AND COALESCE(l.status, 'posted') = 'posted'
  ), sold AS (
    SELECT COALESCE(sum(amount) FILTER (WHERE to_type = 'player_wallet' AND NOT own_move), 0) AS direct,
           COALESCE(sum(amount) FILTER (WHERE to_type = 'player_wallet' AND own_move), 0) AS moved,
           COALESCE(sum(amount) FILTER (WHERE to_type = 'agent_wallet' AND NOT own_move), 0) AS agent_bought
      FROM came_in
  ), taken_back AS (
    SELECT COALESCE(sum(c.amount), 0) AS amount
      FROM public.chip_ledger c
      CROSS JOIN LATERAL (SELECT max(i.created_at) AS at FROM came_in i
                           WHERE i.to_type = 'player_wallet' AND i.created_at <= c.created_at) last_sale
     WHERE c.club_id = p_club_id AND c.from_entity_id = p_user_id AND c.from_type = 'player_wallet'
       AND c.to_type IN ('club_treasury', 'agent_wallet')
       AND c.category IN ('club_bank_claim', 'agent_claim', 'cashier_claim_back', 'transfer')
       AND COALESCE(c.status, 'posted') = 'posted' AND last_sale.at IS NOT NULL
       AND NOT EXISTS (
         SELECT 1 FROM public.chip_ledger play
          WHERE play.club_id = p_club_id AND play.from_entity_id = p_user_id AND play.from_type = 'player_wallet'
            AND play.to_type IN ('table_stack', 'prize_liability')
            AND play.created_at >= last_sale.at AND play.created_at <= c.created_at)
  )
  SELECT GREATEST(sold.direct + LEAST(sold.moved, sold.agent_bought) - taken_back.amount, 0) FROM sold, taken_back;
$function$;

ALTER TABLE public.ca_promo_only_policy
  ADD COLUMN promo_only_min_deposit numeric NOT NULL DEFAULT 25 CHECK (promo_only_min_deposit > 0);

CREATE OR REPLACE FUNCTION public.fn_ca_is_promo_only_player(p_club_id uuid, p_user_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- DEPOSITOR_BOUGHT_CHIPS_20261224: one chip, or your own rakeback, is not a deposit.
  SELECT EXISTS (SELECT 1 FROM public.ca_promo_play_through_grants g
                  WHERE g.club_id = p_club_id AND g.user_id = p_user_id)
     AND public.fn_ca_net_deposits(p_club_id, p_user_id)
         < COALESCE((SELECT p.promo_only_min_deposit FROM public.ca_promo_only_policy p WHERE p.id), 25);
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_assert_stake_cap(p_club_id uuid, p_user_id uuid, p_table_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_big_blind numeric := 0;
  v_max_bb numeric := 0.50;
BEGIN
  IF p_club_id IS NULL OR p_user_id IS NULL OR p_table_id IS NULL THEN
    RETURN;
  END IF;

  SELECT COALESCE(s.promo_only_max_big_blind, 0.50) INTO v_max_bb
    FROM public.ca_promo_only_policy s
   LIMIT 1;
  v_max_bb := COALESCE(v_max_bb, 0.50);
  IF v_max_bb <= 0 THEN
    RETURN;
  END IF;

  SELECT COALESCE(t.big_blind, 0) INTO v_big_blind
    FROM public.tables t
   WHERE t.id = p_table_id;

  IF v_big_blind <= v_max_bb THEN
    RETURN;
  END IF;

  -- Promo chips anywhere in play count, not only what is left in the wallet.
  IF (EXISTS (SELECT 1 FROM public.ca_promo_principal_custody c
                JOIN public.ca_promo_play_through_grants g ON g.id = c.grant_id
               WHERE g.club_id = p_club_id AND g.user_id = p_user_id AND g.closed_at IS NULL AND c.amount > 0
                 AND c.kind IN ('player_wallet', 'table_stack', 'pending_addon'))
      OR EXISTS (SELECT 1 FROM public.ca_promo_profit_custody c
                   JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id AND w.unlocked_at IS NULL
                  WHERE c.club_id = p_club_id AND c.user_id = p_user_id AND c.amount > 0
                    AND c.kind IN ('player_wallet', 'table_stack', 'pending_addon')
                    AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = c.grant_id)))
     AND public.fn_ca_is_promo_only_player(p_club_id, p_user_id) THEN
    RAISE EXCEPTION 'Promo-Only Accounts Are Limited To Stakes Up To % Big Blind Until Play-Through Is Cleared Or You Deposit 25 Chips Or More.',
      trim(to_char(v_max_bb, 'FM999999999990.00'))
      USING ERRCODE = 'P0001', HINT = 'promo_only_stake_cap';
  END IF;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_net_deposits(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_net_deposits(uuid, uuid) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_is_promo_only_player(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_is_promo_only_player(uuid, uuid) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_assert_stake_cap(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_assert_stake_cap(uuid, uuid, uuid) TO service_role;

-- @probe-for: public.fn_ca_promo_assert_stake_cap
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_assert_stake_cap('00000000-0000-0000-0000-000000000000'::uuid, '00000000-0000-0000-0000-000000000000'::uuid, '00000000-0000-0000-0000-000000000000'::uuid);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
