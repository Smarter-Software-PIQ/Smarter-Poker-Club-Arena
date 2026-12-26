-- The deposit rule of 20261225162013 follows the promo chips on the cashout form. Two
-- things installed after it was written still asked the old question of the account:
--   promo_side_door_guard    let a depositor move unlocked promo money to his own agent
--                            wallet, a ticket or a transfer: no owner, no 15th, no 10x.
--   promo_cashout_next_words told him to ask for his cashout now, without the 15th.
-- Both now ask what the form asks, and chips that left by a side door use up the 10x
-- limit. What he bought, brought from his own agent wallet or won with his own chips is
-- never held. Nothing changes before deposit_keeps_rules_from. No chips move in this file.
--
-- @replaces-md5: smarter_private.promo_side_door_guard(uuid)=8ff878f4d93cedf356c3d267205941cf
-- @replaces-md5: smarter_private.promo_cashout_next_words(uuid,uuid)=e2f370508c346c1ba2c7885baed94f34
-- @live-proof: position('fn_ca_promo_unlocked_unpaid' in (SELECT prosrc FROM pg_proc WHERE oid = to_regprocedure('smarter_private.promo_side_door_guard(uuid)'))) > 0 AND position('promo_side_moved' in (SELECT prosrc FROM pg_proc WHERE oid = to_regprocedure('public.fn_ca_promo_cap_state(uuid)'))) > 0

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

-- Chips that left his player wallet for good without a cashout request, less what came
-- back from his own agent wallet, and less the bought chips fn_ca_net_deposits already
-- took off his deposits for leaving unplayed: the same chips never count twice.
CREATE FUNCTION smarter_private.promo_side_moved(p_club uuid, p_user uuid)
 RETURNS numeric
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT GREATEST(
    COALESCE((SELECT sum(o.amount) FROM public.chip_ledger o
               WHERE o.club_id = p_club AND o.from_entity_id = p_user AND o.from_type = 'player_wallet'
                 AND COALESCE(o.status, 'posted') = 'posted'
                 AND ((o.to_type = 'agent_wallet' AND o.to_entity_id = o.from_entity_id)
                   OR (o.to_type = 'escrow' AND o.category = 'ticket_issue')
                   OR (o.to_type = 'player_wallet' AND o.category = 'transfer' AND o.to_entity_id IS DISTINCT FROM o.from_entity_id))), 0)
    - COALESCE((SELECT sum(i.amount) FROM public.chip_ledger i
                 WHERE i.club_id = p_club AND i.to_entity_id = p_user AND i.to_type = 'player_wallet'
                   AND i.from_type = 'agent_wallet' AND i.from_entity_id = i.to_entity_id
                   AND COALESCE(i.status, 'posted') = 'posted'), 0)
    - GREATEST(COALESCE((SELECT sum(b.amount) FROM public.chip_ledger b
                 WHERE b.club_id = p_club AND b.to_entity_id = p_user AND b.to_type = 'player_wallet' AND b.amount > 0
                   AND b.category IN ('agent_send', 'club_bank_send', 'deposit', 'buyin_deposit')
                   AND NOT (b.from_type = 'agent_wallet' AND b.from_entity_id = p_user)
                   AND COALESCE(b.status, 'posted') = 'posted'), 0)
               - public.fn_ca_net_deposits(p_club, p_user) - public.fn_ca_unplayed_cashouts(p_club, p_user), 0), 0);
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
    SELECT d.* FROM granted d WHERE public.fn_ca_promo_is_capped(d.club_id, d.user_id)
  )
  SELECT round(COALESCE((SELECT max(h.amount) FROM held h), 0)
               * COALESCE((SELECT s.promo_only_max_cashout_multiplier FROM public.ca_promo_only_policy s WHERE s.id), 10)
               -- What he deposited is his on top of the limit.
               + CASE WHEN public.fn_ca_promo_rules_follow_chips()
                      THEN COALESCE((SELECT sum(public.fn_ca_net_deposits(h.club_id, h.user_id)) FROM held h), 0) ELSE 0 END, 2),
         round(GREATEST(COALESCE((SELECT sum(cr.amount) FROM held h
                           JOIN public.cashout_requests cr ON cr.club_id = h.club_id AND cr.player_id = h.user_id
                          WHERE cr.status IN ('approved', 'completed', 'pending')), 0)
               -- His own chips paid back untouched never use up the promo limit.
               - COALESCE((SELECT sum(public.fn_ca_unplayed_cashouts(h.club_id, h.user_id)) FROM held h), 0), 0)
               -- One limit, whichever door the chips left by.
               + CASE WHEN public.fn_ca_promo_rules_follow_chips()
                      THEN COALESCE((SELECT sum(smarter_private.promo_side_moved(h.club_id, h.user_id)) FROM held h), 0) ELSE 0 END, 2);
$function$;

CREATE OR REPLACE FUNCTION smarter_private.promo_cashout_next_words(p_club uuid, p_user uuid)
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_wait text := smarter_private.promo_cashouts_open_words(p_user);
  v_min numeric := public.fn_club_effective_min_cashout(p_club);
BEGIN
  IF v_wait <> '' THEN RETURN v_wait; END IF;
  IF COALESCE((SELECT m.chip_balance FROM public.club_members m
                WHERE m.club_id = p_club AND m.user_id = p_user), 0)
     - public.fn_ca_promo_restricted_at(p_club, p_user, 'player_wallet', p_user) < COALESCE(v_min, 0) THEN
    RETURN ' You Can Ask For A Cashout Once ' || trim_scale(v_min)::text || ' Chips Are Free To Cash Out.';
  END IF;
  IF public.fn_ca_is_promo_only_player(p_club, p_user) OR public.fn_ca_promo_unlocked_unpaid(p_club, p_user) > 0 THEN
    RETURN ' Ask For Your Cashout In The Cashier. It Is Paid From '
      || trim(to_char(public.fn_ca_promo_payout_opens_at(clock_timestamp()) AT TIME ZONE 'America/Chicago', 'FMMonth FMDD')) || '.';
  END IF;
  RETURN ' You Can Ask For Your Cashout Now.';
END
$function$;

CREATE OR REPLACE FUNCTION smarter_private.promo_side_door_guard(p_ledger uuid)
 RETURNS void
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  l public.chip_ledger%ROWTYPE;
  v_wait text;
  v_taken numeric;
  v_own numeric;
  v_unpaid numeric;
  v_left numeric;
  v_cap numeric;
  v_used numeric;
  v_over boolean := false;
BEGIN
  SELECT * INTO STRICT l FROM public.chip_ledger WHERE id = p_ledger;
  IF l.from_type <> 'player_wallet' OR NOT (
       (l.to_type = 'agent_wallet' AND l.to_entity_id = l.from_entity_id)
       OR (l.to_type = 'escrow' AND l.category = 'ticket_issue')
       OR (l.to_type = 'player_wallet' AND l.category = 'transfer' AND l.to_entity_id IS DISTINCT FROM l.from_entity_id)) THEN
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.ca_promo_play_through_grants g
                  WHERE g.club_id = l.club_id AND g.user_id = l.from_entity_id) THEN
    RETURN;
  END IF;
  v_wait := smarter_private.promo_cashouts_open_words(l.from_entity_id);
  IF v_wait = '' AND NOT public.fn_ca_is_promo_only_player(l.club_id, l.from_entity_id) THEN
    -- SIDE_DOORS_FOLLOW_THE_CHIPS_20261226: a depositor's own chips leave by any door. The
    -- move is written already, so what is left must still hold his unlocked promo money,
    -- and everything he took must still fit the 10x limit while he has one.
    v_unpaid := public.fn_ca_promo_unlocked_unpaid(l.club_id, l.from_entity_id);
    SELECT COALESCE((SELECT m.chip_balance FROM public.club_members m
                      WHERE m.club_id = l.club_id AND m.user_id = l.from_entity_id), 0)
           - public.fn_ca_promo_restricted_at(l.club_id, l.from_entity_id, 'player_wallet', l.from_entity_id) INTO v_left;
    IF public.fn_ca_promo_rules_follow_chips() AND public.fn_ca_promo_is_capped(l.club_id, l.from_entity_id) THEN
      SELECT k.cap, k.used INTO v_cap, v_used FROM public.fn_ca_promo_cap_state(l.from_entity_id) k;
      v_over := v_cap > 0 AND v_used > v_cap;
    END IF;
    IF NOT v_over AND (v_unpaid <= 0 OR v_left >= v_unpaid) THEN RETURN; END IF;
  END IF;

  SELECT COALESCE(sum(o.amount), 0) INTO v_taken FROM public.chip_ledger o
   WHERE o.club_id = l.club_id AND o.from_entity_id = l.from_entity_id AND o.from_type = 'player_wallet'
     AND COALESCE(o.status, 'posted') = 'posted'
     AND ((o.to_type = 'agent_wallet' AND o.to_entity_id = o.from_entity_id)
       OR (o.to_type = 'escrow' AND o.category = 'ticket_issue')
       OR (o.to_type = 'player_wallet' AND o.category = 'transfer' AND o.to_entity_id IS DISTINCT FROM o.from_entity_id));
  -- Own chips already paid out by a cashout are not his to take again by another door.
  SELECT v_taken + COALESCE(sum(cr.amount), 0) INTO v_taken FROM public.cashout_requests cr
   WHERE cr.club_id = l.club_id AND cr.player_id = l.from_entity_id
     AND cr.status IN ('pending', 'approved', 'completed') AND cr.payout_opens_at IS NULL
     AND public.fn_ca_promo_rules_follow_chips();
  SELECT COALESCE(sum(i.amount), 0) INTO v_own FROM public.chip_ledger i
   WHERE i.club_id = l.club_id AND i.to_entity_id = l.from_entity_id AND i.to_type = 'player_wallet'
     AND COALESCE(i.status, 'posted') = 'posted'
     AND ((i.from_type = 'agent_wallet' AND i.from_entity_id = i.to_entity_id)
       OR i.category IN ('agent_send', 'club_bank_send', 'deposit', 'buyin_deposit'));
  IF v_taken <= v_own THEN RETURN; END IF;

  RAISE EXCEPTION 'Free Chips And What You Won With Them Leave Your Player Wallet Through A Cashout Request.%', v_wait
    USING ERRCODE = 'P0001', HINT = 'promo_leaves_by_cashout';
END
$function$;

REVOKE ALL ON FUNCTION smarter_private.promo_side_moved(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.promo_side_door_guard(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.promo_cashout_next_words(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_cap_state(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_cap_state(uuid) TO service_role;

-- @probe-for: public.fn_ca_promo_cap_state
-- @probe-for: smarter_private.promo_side_moved
-- @probe-for: smarter_private.promo_cashout_next_words
-- @probe-exempt: smarter_private.promo_side_door_guard needs a real ledger row; tests/a-deposit-keeps-the-promo-rules.law.test.ts moves chips through it
DO $probe$
BEGIN
  PERFORM * FROM public.fn_ca_promo_cap_state(gen_random_uuid());
  PERFORM smarter_private.promo_side_moved(gen_random_uuid(), gen_random_uuid());
  PERFORM smarter_private.promo_cashout_next_words(gen_random_uuid(), gen_random_uuid());
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
