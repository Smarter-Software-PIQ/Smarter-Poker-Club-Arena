-- A sale of chips that is claimed back before it is played is no deposit. The same
-- chips leaving through a cashout were missed: a cashout leaves the wallet as an
-- escrow hold, which fn_ca_net_deposits never read. A promo player could buy 25
-- or more, cash the same chips out untouched and stay a depositor for good: no
-- small stakes limit, no 10x limit, no owner approval, no 15th.
--
-- Now chips bought and cashed out with no play in between are taken back, up to
-- what was bought since the last play, so winnings cashed out after play never
-- cost anyone his deposits. The request itself keeps the terms it was made on:
-- only an approved cashout counts. Such a cashout does not use the 10x limit
-- either; it is his own money. It applies from installation; no past cashout is
-- counted, so nobody who already deposited changes side.
--
-- @replaces-md5: public.fn_ca_net_deposits(uuid,uuid)=5e7a53324ea9e1abaa535294c16f34e3
-- @replaces-md5: public.fn_ca_promo_cap_state(uuid)=ef6659951e26a4614a361ae254296222
-- @live-proof: to_regprocedure('public.fn_ca_unplayed_cashouts(uuid,uuid)') IS NOT NULL AND position('fn_ca_unplayed_cashouts' in (SELECT prosrc FROM pg_proc WHERE oid = to_regprocedure('public.fn_ca_net_deposits(uuid,uuid)'))) > 0 AND position('fn_ca_unplayed_cashouts' in (SELECT prosrc FROM pg_proc WHERE oid = to_regprocedure('public.fn_ca_promo_cap_state(uuid)'))) > 0

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

ALTER TABLE public.ca_promo_only_policy
  ADD COLUMN unplayed_cashouts_count_from timestamptz NOT NULL DEFAULT now();

-- Chips this member bought and cashed out again without playing in between.
CREATE FUNCTION public.fn_ca_unplayed_cashouts(p_club_id uuid, p_user_id uuid)
 RETURNS numeric
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH paid AS MATERIALIZED (
    SELECT cr.amount, cr.created_at, played.at AS played_at
      FROM public.cashout_requests cr
      LEFT JOIN LATERAL (
        SELECT play.created_at AS at FROM public.chip_ledger play
         WHERE play.club_id = p_club_id AND play.from_entity_id = p_user_id AND play.from_type = 'player_wallet'
           AND play.to_type IN ('table_stack', 'prize_liability')
           AND play.created_at <= cr.created_at
         ORDER BY play.created_at DESC LIMIT 1) played ON true
     WHERE cr.club_id = p_club_id AND cr.player_id = p_user_id
       AND cr.status IN ('approved', 'completed')
       AND cr.created_at >= (SELECT s.unplayed_cashouts_count_from FROM public.ca_promo_only_policy s WHERE s.id)
  ), spells AS (
    -- Every cashout since the same last play is judged against the same sales.
    SELECT p.played_at, sum(p.amount) AS amount, max(p.created_at) AS last_at FROM paid p GROUP BY p.played_at
  )
  SELECT COALESCE(sum(LEAST(s.amount, GREATEST(bought.amount - claimed.amount, 0))), 0)
    FROM spells s
    CROSS JOIN LATERAL (
      SELECT COALESCE(sum(i.amount), 0) AS amount FROM public.chip_ledger i
       WHERE i.club_id = p_club_id AND i.to_entity_id = p_user_id AND i.to_type = 'player_wallet' AND i.amount > 0
         AND i.category IN ('agent_send', 'club_bank_send', 'deposit', 'buyin_deposit')
         -- Moves from his own agent wallet are not sales; they may be commission.
         AND NOT (i.from_type = 'agent_wallet' AND i.from_entity_id = p_user_id)
         AND COALESCE(i.status, 'posted') = 'posted'
         AND i.created_at <= s.last_at AND (s.played_at IS NULL OR i.created_at > s.played_at)) bought
    CROSS JOIN LATERAL (
      -- fn_ca_net_deposits already takes these off; the same chips never count twice.
      SELECT COALESCE(sum(c.amount), 0) AS amount FROM public.chip_ledger c
       WHERE c.club_id = p_club_id AND c.from_entity_id = p_user_id AND c.from_type = 'player_wallet'
         AND c.to_type IN ('club_treasury', 'agent_wallet')
         AND c.category IN ('club_bank_claim', 'agent_claim', 'cashier_claim_back', 'transfer')
         AND COALESCE(c.status, 'posted') = 'posted'
         AND c.created_at <= s.last_at AND (s.played_at IS NULL OR c.created_at > s.played_at)) claimed;
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_net_deposits(p_club_id uuid, p_user_id uuid)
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
  SELECT GREATEST(sold.direct + LEAST(sold.moved, sold.agent_bought) - taken_back.amount
                  -- DEPOSIT_CASHED_OUT_UNPLAYED_20261225: his own chips paid back untouched.
                  - public.fn_ca_unplayed_cashouts(p_club_id, p_user_id), 0) FROM sold, taken_back;
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_cap_state(p_user_id uuid)
 RETURNS TABLE(cap numeric, used numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH granted AS MATERIALIZED (
    SELECT g.club_id, g.user_id, sum(g.amount) AS amount
      FROM public.ca_promo_play_through_grants g
     WHERE g.user_id IN (SELECT public.fn_ca_promo_linked_accounts(p_user_id))
     GROUP BY g.club_id, g.user_id
  ), held AS MATERIALIZED (
    SELECT d.* FROM granted d WHERE public.fn_ca_is_promo_only_player(d.club_id, d.user_id)
  )
  SELECT round(COALESCE((SELECT max(h.amount) FROM held h), 0)
               * COALESCE((SELECT s.promo_only_max_cashout_multiplier FROM public.ca_promo_only_policy s WHERE s.id), 10), 2),
         round(GREATEST(COALESCE((SELECT sum(cr.amount) FROM held h
                           JOIN public.cashout_requests cr ON cr.club_id = h.club_id AND cr.player_id = h.user_id
                          WHERE cr.status IN ('approved', 'completed', 'pending')), 0)
               -- His own chips paid back untouched never use up the promo limit.
               - COALESCE((SELECT sum(public.fn_ca_unplayed_cashouts(h.club_id, h.user_id)) FROM held h), 0), 0), 2);
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_unplayed_cashouts(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_unplayed_cashouts(uuid, uuid) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_net_deposits(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_net_deposits(uuid, uuid) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_cap_state(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_cap_state(uuid) TO service_role;

COMMIT;
