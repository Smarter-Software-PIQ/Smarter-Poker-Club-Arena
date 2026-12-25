-- A deposit switched promo rules off. From 25 chips a player lost the small stakes
-- limit, the entry limit, the 10x limit, owner approval, the 15th and the idle
-- expiry, so a promo run up to 1,000 left in one day for a 25 chip deposit.
--
-- Dan, 2026-12-25: the rules stay on after a deposit, and the 10x limit ends once
-- he has deposited 100. From the day the Terms name (deposit_keeps_rules_from) each
-- rule follows the promo chips and what was won with them, never the account:
--   stakes and entries  his own chips play anything; promo chips keep the limits
--   10x limit           10 times the promo plus his deposits, until 100 deposited
--   owner and the 15th  only when a request reaches into unlocked promo money
--   idle expiry         locked winnings go back after 30 idle days, deposit or not
-- The December 26 Terms say so, and are accepted here before any screen asks.
-- His own deposits are always free to cash out. Unlocks before that day are not
-- counted. Every cash table payment passes one check, so no door can miss it.
--
-- @replaces-md5: public.fn_ca_promo_assert_stake_cap(uuid,uuid,uuid)=ad97cfb2738518cf640267dce2b745f0
-- @replaces-md5: public.fn_ca_promo_assert_entry_cap(uuid,uuid,numeric)=bb3b1cf0dbb4c35d0036fa2bf62ee70d
-- @replaces-md5: public.fn_ca_promo_cashout_eligibility_guard(text,uuid,uuid,uuid,numeric)=203b75136abf95d3ee070396cef94d9f
-- @replaces-md5: public.fn_ca_promo_cashout_requests_trigger()=7314c79ebc19ca55a5bd4ac2765af5e7
-- @replaces-md5: public.fn_ca_promo_cap_state(uuid)=919ebd1a2c18a6ab097080f7a6fde30e
-- @replaces-md5: public.fn_ca_promo_expire_inactive_profits(integer)=0f441638a8202bfa7e25e4b4d90f8404
-- @replaces-md5: public.fn_ca_promo_send_rule_notices(integer)=7b4d8f1f95cf71de154309e081c1aceb
-- @replaces-md5: public.fn_ca_my_cashout_timeline(uuid,integer)=b67086be5f3cc5d83dfc7630174b694f
-- @replaces-md5: public.fn_cashier_player_cashout_verification(uuid,uuid)=088890287a35012ac1499dbec731f7da
-- @replaces-md5: public.fn_notice_cashout_card(uuid,uuid)=c53708a1c65d12a53081fea6815f410b
-- @replaces-md5: public.fn_ca_promo_apply_original_cash_funding(uuid)=ad9da2e2e4c952c5d1bc4d8cbcab2420
-- @replaces-md5: public.fn_ca_accept_terms_revision(uuid,text)=f2a53d85563c750ec199a303a1198490
-- @live-proof: to_regprocedure('public.fn_ca_promo_is_capped(uuid,uuid)') IS NOT NULL AND position('fn_ca_promo_assert_table_funding' in (SELECT prosrc FROM pg_proc WHERE oid = to_regprocedure('public.fn_ca_promo_apply_original_cash_funding(uuid)'))) > 0

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

ALTER TABLE public.ca_promo_only_policy
  ADD COLUMN promo_cap_lifts_at_deposit numeric NOT NULL DEFAULT 100 CHECK (promo_cap_lifts_at_deposit > 0),
  ADD COLUMN deposit_keeps_rules_from timestamptz NOT NULL DEFAULT '2026-12-27 00:00:00 America/Chicago';

-- The day a deposit stops switching promo rules off, published in the Terms.
CREATE FUNCTION public.fn_ca_promo_rules_follow_chips()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT COALESCE((SELECT clock_timestamp() >= s.deposit_keeps_rules_from FROM public.ca_promo_only_policy s WHERE s.id), false);
$function$;

-- Net deposits that end the 10x limit: 100 from that day, 25 before it.
CREATE FUNCTION public.fn_ca_promo_cap_lift_deposit()
 RETURNS numeric
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT COALESCE((SELECT CASE WHEN public.fn_ca_promo_rules_follow_chips() THEN s.promo_cap_lifts_at_deposit
                               ELSE s.promo_only_min_deposit END FROM public.ca_promo_only_policy s WHERE s.id), 25);
$function$;

CREATE FUNCTION public.fn_ca_promo_is_capped(p_club_id uuid, p_user_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT EXISTS (SELECT 1 FROM public.ca_promo_play_through_grants g
                  WHERE g.club_id = p_club_id AND g.user_id = p_user_id)
     AND public.fn_ca_net_deposits(p_club_id, p_user_id) < public.fn_ca_promo_cap_lift_deposit();
$function$;

-- Promo chips and winnings unlocked since that day and not yet paid out as a promo cashout.
CREATE FUNCTION public.fn_ca_promo_unlocked_unpaid(p_club_id uuid, p_user_id uuid)
 RETURNS numeric
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT CASE WHEN NOT public.fn_ca_promo_rules_follow_chips() THEN 0 ELSE GREATEST(
    COALESCE((SELECT sum(u.chips) FROM public.ca_promo_unlock_receipts u
                JOIN public.ca_promo_play_through_grants g ON g.id = u.grant_id
               WHERE g.club_id = p_club_id AND g.user_id = p_user_id
                 AND u.unlocked_at >= (SELECT s.deposit_keeps_rules_from FROM public.ca_promo_only_policy s WHERE s.id)), 0)
    - COALESCE((SELECT sum(cr.amount) FROM public.cashout_requests cr
                 WHERE cr.club_id = p_club_id AND cr.player_id = p_user_id
                   AND cr.status IN ('approved', 'completed') AND cr.payout_opens_at IS NOT NULL
                   AND cr.created_at >= (SELECT s.deposit_keeps_rules_from FROM public.ca_promo_only_policy s WHERE s.id)), 0), 0) END;
$function$;

-- What a depositor may cash out on ordinary terms: his cashable chips less the
-- unlocked promo money, and never less than the deposits he has not taken back.
-- p_off is what a request being written has already taken off the wallet.
CREATE FUNCTION public.fn_ca_promo_own_cashable(p_club_id uuid, p_user_id uuid, p_off numeric)
 RETURNS numeric
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH w AS (
    SELECT GREATEST(COALESCE((SELECT m.chip_balance FROM public.club_members m
                               WHERE m.club_id = p_club_id AND m.user_id = p_user_id), 0) + COALESCE(p_off, 0)
                    - public.fn_ca_promo_restricted_at(p_club_id, p_user_id, 'player_wallet', p_user_id), 0) AS cashable
  ), d AS (
    SELECT GREATEST(public.fn_ca_net_deposits(p_club_id, p_user_id)
             - GREATEST(COALESCE((SELECT sum(cr.amount) FROM public.cashout_requests cr
                                   WHERE cr.club_id = p_club_id AND cr.player_id = p_user_id
                                     AND cr.status IN ('approved', 'completed') AND cr.payout_opens_at IS NULL), 0)
                        - public.fn_ca_unplayed_cashouts(p_club_id, p_user_id), 0), 0) AS own
  )
  SELECT GREATEST(w.cashable - public.fn_ca_promo_unlocked_unpaid(p_club_id, p_user_id), LEAST(w.cashable, d.own), 0)
    FROM w, d;
$function$;

-- Owner approval and the 15th: every request of a Promo-Only account, and a
-- depositor's request once it reaches into unlocked promo money.
CREATE FUNCTION public.fn_ca_promo_cashout_is_promo(p_club_id uuid, p_user_id uuid, p_amount numeric, p_off numeric)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF public.fn_ca_is_promo_only_player(p_club_id, p_user_id) THEN RETURN true; END IF;
  IF public.fn_ca_promo_unlocked_unpaid(p_club_id, p_user_id) <= 0 THEN RETURN false; END IF;
  RETURN p_amount > public.fn_ca_promo_own_cashable(p_club_id, p_user_id, p_off);
END;
$function$;

-- Every chip that goes from a wallet to a cash table is paid here, whichever door
-- asked: a buy-in, a rebuy, a top-up or Lightning. The refusal starts with
-- Insufficient because that is the one refusal the engine answers without
-- restarting the table.
CREATE FUNCTION public.fn_ca_promo_assert_table_funding(p_club_id uuid, p_user_id uuid, p_table_id uuid, p_before numeric, p_amount numeric)
 RETURNS void
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_max numeric;
  v_big_blind numeric;
  v_restricted numeric;
BEGIN
  SELECT t.big_blind INTO v_big_blind FROM public.tables t WHERE t.id = p_table_id;
  SELECT s.promo_only_max_big_blind INTO v_max FROM public.ca_promo_only_policy s WHERE s.id;
  IF COALESCE(v_max, 0) <= 0 OR COALESCE(v_big_blind, 0) <= v_max THEN RETURN; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.ca_promo_play_through_grants g WHERE g.club_id = p_club_id AND g.user_id = p_user_id)
     OR EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = p_user_id AND p.is_horse)
     OR NOT public.fn_ca_promo_rules_follow_chips() THEN RETURN; END IF;
  v_restricted := public.fn_ca_promo_locked_at(p_club_id, p_user_id, 'player_wallet', p_user_id)
                + public.fn_ca_promo_profit_locked_at(p_club_id, p_user_id, 'player_wallet', p_user_id);
  IF v_restricted <= 0 OR p_amount <= COALESCE(p_before, 0) - v_restricted THEN RETURN; END IF;
  RAISE EXCEPTION 'Insufficient Own Chips. Promo Chips Can Play Stakes Up To % Big Blind Until They Unlock. You Have % Of Your Own Chips For This Table.',
    trim(to_char(v_max, 'FM999999999990.00')), trim(to_char(GREATEST(p_before - v_restricted, 0), 'FM999,999,990.00'))
    USING ERRCODE = 'P0001', HINT = 'promo_chips_stake_cap';
END;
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
    RAISE EXCEPTION 'Promo-Only Accounts Are Limited To Stakes Up To % Big Blind Until Play-Through Is Cleared. Deposit 25 Chips Or More To Play Higher With Your Own Chips.',
      trim(to_char(v_max_bb, 'FM999999999990.00'))
      USING ERRCODE = 'P0001', HINT = 'promo_only_stake_cap';
  END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_assert_entry_cap(p_club_id uuid, p_user_id uuid, p_amount numeric)
 RETURNS void
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_max numeric;
  v_debit jsonb;
  v_before numeric;
  v_promo_only boolean;
BEGIN
  SELECT s.promo_max_tournament_entry INTO v_max FROM public.ca_promo_only_policy s WHERE s.id;
  IF COALESCE(v_max, 0) <= 0 OR p_amount IS NULL OR p_amount <= v_max THEN RETURN; END IF;
  -- A ticket he was given is already priced by whoever gave it.
  IF NULLIF(current_setting('app.ca_promo_ticket_receipt', true), '') IS NOT NULL THEN RETURN; END IF;
  IF EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = p_user_id AND p.is_horse) THEN RETURN; END IF;
  -- Promo chips anywhere in play count, the same as the small stakes limit.
  IF (EXISTS (SELECT 1 FROM public.ca_promo_principal_custody c
                JOIN public.ca_promo_play_through_grants g ON g.id = c.grant_id
               WHERE g.club_id = p_club_id AND g.user_id = p_user_id AND g.closed_at IS NULL AND c.amount > 0
                 AND c.kind IN ('player_wallet', 'table_stack', 'pending_addon'))
      OR EXISTS (SELECT 1 FROM public.ca_promo_profit_custody c
                   JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id AND w.unlocked_at IS NULL
                  WHERE c.club_id = p_club_id AND c.user_id = p_user_id AND c.amount > 0
                    AND c.kind IN ('player_wallet', 'table_stack', 'pending_addon')
                    AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = c.grant_id)))
     THEN
    v_promo_only := public.fn_ca_is_promo_only_player(p_club_id, p_user_id);
    -- PROMO_RULES_FOLLOW_THE_CHIPS_20261225: a deposit frees his own chips, never the promo.
    IF NOT v_promo_only THEN
      IF NOT public.fn_ca_promo_rules_follow_chips() THEN RETURN; END IF;
      v_debit := NULLIF(current_setting('app.ca_promo_wallet_debit', true), '')::jsonb;
      IF v_debit ->> 'user_id' = p_user_id::text AND v_debit ->> 'club_id' = p_club_id::text
         AND (v_debit ->> 'amount')::numeric = p_amount THEN
        v_before := (v_debit ->> 'balance_before')::numeric;
      ELSE
        SELECT m.chip_balance + p_amount INTO v_before FROM public.club_members m
         WHERE m.club_id = p_club_id AND m.user_id = p_user_id;
      END IF;
      IF p_amount <= COALESCE(v_before, 0) - public.fn_ca_promo_restricted_at(p_club_id, p_user_id, 'player_wallet', p_user_id) THEN
        RETURN;
      END IF;
      RAISE EXCEPTION 'Promo Chips Can Enter Events Up To % Chips Until They Unlock. Your Own Chips Do Not Cover This Entry.',
        regexp_replace(trim(to_char(v_max, 'FM999999999990.00')), '\.00$', '')
        USING ERRCODE = 'P0001', HINT = 'promo_only_entry_cap';
    END IF;
    RAISE EXCEPTION 'Promo-Only Accounts Are Limited To Entries Up To % Chips Until Play-Through Is Cleared. Deposit % Chips Or More To Enter Higher With Your Own Chips.',
      regexp_replace(trim(to_char(v_max, 'FM999999999990.00')), '\.00$', ''),
      (SELECT trim(to_char(p.promo_only_min_deposit, 'FM999999999990')) FROM public.ca_promo_only_policy p WHERE p.id)
      USING ERRCODE = 'P0001', HINT = 'promo_only_entry_cap';
  END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_cashout_eligibility_guard(
  p_action text,
  p_club_id uuid,
  p_player_id uuid,
  p_actor_id uuid,
  p_amount numeric
)
 RETURNS void
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_is_promo_only boolean := false;
  v_has_any_promo boolean := false;
  v_profile_created_at timestamptz;
  v_min_age_days integer := 14;
  v_max_mult numeric := 10;
  v_age_eligible_at timestamptz;
  v_promo_cap numeric := 0;
  v_already_cashed numeric := 0;
  v_actor_role text;
BEGIN
  IF p_club_id IS NULL OR p_player_id IS NULL THEN
    RETURN;
  END IF;

  SELECT COALESCE(s.promo_only_min_account_age_days, 14),
         COALESCE(s.promo_only_max_cashout_multiplier, 10)
    INTO v_min_age_days, v_max_mult
    FROM public.ca_promo_only_policy s
   LIMIT 1;
  v_min_age_days := COALESCE(v_min_age_days, 14);
  v_max_mult := COALESCE(v_max_mult, 10);

  v_is_promo_only := public.fn_ca_is_promo_only_player(p_club_id, p_player_id);

  IF p_action = 'hold' THEN
    SELECT EXISTS (
      SELECT 1 FROM public.ca_promo_play_through_grants g
       WHERE g.club_id = p_club_id AND g.user_id = p_player_id
    ) INTO v_has_any_promo;

    -- #2: 14-day minimum account age from signup for promo accounts.
    IF v_is_promo_only OR v_has_any_promo THEN
      SELECT p.created_at INTO v_profile_created_at
        FROM public.profiles p WHERE p.id = p_player_id;
      IF v_profile_created_at IS NOT NULL AND v_min_age_days > 0 THEN
        v_age_eligible_at := v_profile_created_at + make_interval(days => v_min_age_days);
        IF clock_timestamp() < v_age_eligible_at THEN
          RAISE EXCEPTION 'cashier_promo_account_age_min'
            USING ERRCODE = '23514',
                  DETAIL = to_char(v_age_eligible_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
                  HINT = 'cashier_promo_account_age_min';
        END IF;
      END IF;
    END IF;

    -- #6: 10x lifetime limit. One limit for a person across every club and
    -- every linked account.
    IF v_max_mult > 0 AND public.fn_ca_promo_is_capped(p_club_id, p_player_id) THEN
      SELECT k.cap, k.used INTO v_promo_cap, v_already_cashed FROM public.fn_ca_promo_cap_state(p_player_id) k;
      IF v_promo_cap > 0 AND v_already_cashed + p_amount > v_promo_cap THEN
        RAISE EXCEPTION 'cashier_promo_only_max_cap'
          USING ERRCODE = '23514',
                DETAIL = round(GREATEST(v_promo_cap - v_already_cashed, 0), 2)::text,
                HINT = 'cashier_promo_only_max_cap';
      END IF;
    END IF;
  ELSIF p_action = 'approval' THEN
    -- #3 & #7: every Promo-Only cashout, clustered or not, needs Club Owner/Admin
    -- approval, and so does any request stamped with a payout date. The card names
    -- the cluster so the owner can judge it.
    IF v_is_promo_only OR EXISTS (
         SELECT 1 FROM public.cashout_requests cr
          WHERE cr.club_id = p_club_id AND cr.player_id = p_player_id
            AND cr.status = 'pending' AND cr.payout_opens_at IS NOT NULL) THEN
      v_actor_role := COALESCE(public.fn_club_notice_role(p_club_id, p_actor_id), '');
      IF v_actor_role NOT IN ('owner', 'co_owner', 'admin') THEN
        RAISE EXCEPTION 'Promo-Only Cashouts Require Club Owner Or Admin Approval (Paid On The 15th Of Every Month).'
          USING ERRCODE = '42501', HINT = 'cashier_promo_only_owner_required';
      END IF;
    END IF;
  END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_cashout_requests_trigger()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
    END IF;
    RETURN NEW;
  END IF;
  -- The date a player was given never moves.
  NEW.payout_opens_at := OLD.payout_opens_at;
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
               - COALESCE((SELECT sum(public.fn_ca_unplayed_cashouts(h.club_id, h.user_id)) FROM held h), 0), 0), 2);
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_expire_inactive_profits(p_limit integer DEFAULT 1)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_days integer;
  v_from timestamptz;
  v_cut timestamptz;
  v_club uuid;
  v_user uuid;
  v_grants uuid[];
  v_total numeric := 0;
  v_balance numeric;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'service_role_required' USING ERRCODE = '42501';
  END IF;
  IF p_limit IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'one_player_per_call' USING ERRCODE = '22023';
  END IF;
  SELECT s.promo_only_profit_inactivity_days, s.profit_inactivity_counts_from
    INTO v_days, v_from FROM public.ca_promo_only_policy s WHERE s.id;
  IF v_days IS NULL OR v_from IS NULL
     OR clock_timestamp() < v_from + make_interval(days => v_days) THEN
    RETURN jsonb_build_object('returned', 0, 'reason', 'not_due');
  END IF;
  v_cut := clock_timestamp() - make_interval(days => v_days);

  WITH idle AS MATERIALIZED (
    SELECT c.club_id, c.user_id
      FROM public.ca_promo_profit_custody c
      JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id AND w.unlocked_at IS NULL
      JOIN public.ca_promo_play_through_grants g ON g.id = c.grant_id
     WHERE c.amount > 0
       AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = c.grant_id)
     GROUP BY c.club_id, c.user_id
    HAVING bool_and(c.kind = 'player_wallet' AND g.club_id = c.club_id) AND max(g.granted_at) < v_cut
       AND NOT EXISTS (
         SELECT 1 FROM public.chip_ledger l
          WHERE l.club_id = c.club_id AND l.from_entity_id = c.user_id
            AND l.from_type = 'player_wallet' AND l.created_at >= v_cut)
       AND NOT EXISTS (
         SELECT 1 FROM public.chip_ledger l
          WHERE l.club_id = c.club_id AND l.to_entity_id = c.user_id
            AND l.to_type = 'player_wallet' AND l.created_at >= v_cut)
       AND NOT EXISTS (
         SELECT 1 FROM public.ca_promo_integrity_custody k
          WHERE k.club_id = c.club_id AND k.user_id = c.user_id AND k.amount > 0
            AND NOT EXISTS (SELECT 1 FROM public.ca_promo_integrity_releases x WHERE x.case_id = k.case_id))
  )
  SELECT i.club_id, i.user_id INTO v_club, v_user
    FROM idle i
   WHERE public.fn_ca_is_promo_only_player(i.club_id, i.user_id)
      -- A depositor's 30 days start when the rule reached him.
      OR EXISTS (SELECT 1 FROM public.ca_promo_only_policy s
                  WHERE s.id AND s.deposit_keeps_rules_from + make_interval(days => v_days) <= clock_timestamp())
   ORDER BY i.club_id, i.user_id
   LIMIT 1;
  IF v_club IS NULL THEN
    RETURN jsonb_build_object('returned', 0, 'reason', 'nobody_idle');
  END IF;

  -- The same order the principal expiry takes: club lanes, funds, wallet, grants.
  IF NOT pg_try_advisory_xact_lock(hashtextextended('agent-agreement:' || v_club::text, 0))
     OR NOT pg_try_advisory_xact_lock(hashtextextended('cashier-hierarchy:' || v_club::text, 0)) THEN
    RAISE EXCEPTION 'promo_cashier_lane_busy' USING ERRCODE = '55P03';
  END IF;
  SELECT array_agg(DISTINCT c.grant_id) INTO v_grants
    FROM public.ca_promo_profit_custody c
    JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id AND w.unlocked_at IS NULL
   WHERE c.club_id = v_club AND c.user_id = v_user AND c.kind = 'player_wallet' AND c.amount > 0;
  PERFORM public.fn_ca_promo_lock_grant_funds(v_grants);
  SELECT m.chip_balance INTO v_balance FROM public.club_members m
   WHERE m.club_id = v_club AND m.user_id = v_user FOR UPDATE;
  PERFORM public.fn_ca_promo_profit_prelock_source(v_club, v_user, 'player_wallet', v_user);
  -- Fees already paid may have met the target. Met winnings are the player's.
  PERFORM set_config('app.ca_promo_fee_state', 'live', true);
  PERFORM public.fn_ca_promo_profit_settle(v_club, v_user);
  IF public.fn_ca_promo_profit_locked_at(v_club, v_user, 'player_wallet', v_user) <= 0 THEN
    RETURN jsonb_build_object('returned', 0, 'reason', 'requirements_met', 'club_id', v_club, 'user_id', v_user);
  END IF;

  v_total := public.fn_ca_promo_return_locked_winnings(v_club, v_user, 'profit_inactive',
    'Locked Promo Winnings Returned After ' || v_days || ' Days Without Play');

  RETURN jsonb_build_object('returned', v_total, 'club_id', v_club, 'user_id', v_user);
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_send_rule_notices(p_limit integer DEFAULT 50)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_now timestamptz := clock_timestamp();
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 200);
  v_days integer;
  v_from timestamptz;
  v_age integer;
  v_day integer;
  v_local timestamp := v_now AT TIME ZONE 'America/Chicago';
  v_id uuid;
  v_idle integer := 0;
  v_ready integer := 0;
  v_due integer := 0;
  v_weekly integer := 0;
  r record;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'service_role_required' USING ERRCODE = '42501';
  END IF;
  SELECT s.promo_only_profit_inactivity_days, s.profit_inactivity_counts_from,
         s.promo_only_min_account_age_days, s.promo_only_payout_day_of_month
    INTO v_days, v_from, v_age, v_day FROM public.ca_promo_only_policy s WHERE s.id;
  IF v_days IS NULL OR v_from IS NULL THEN
    RETURN jsonb_build_object('skipped', 'no_policy');
  END IF;

  -- 1. Locked winnings that will go back for inactivity: 7 days ahead, then 48 hours.
  --    The deadline is the one fn_ca_promo_expire_inactive_profits uses.
  IF v_now >= v_from + make_interval(days => v_days - 7) THEN
    FOR r IN
      WITH held AS MATERIALIZED (
        SELECT c.club_id, c.user_id, round(sum(c.amount), 2) AS amount, max(g.granted_at) AS granted_at
          FROM public.ca_promo_profit_custody c
          JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id AND w.unlocked_at IS NULL
          JOIN public.ca_promo_play_through_grants g ON g.id = c.grant_id
          JOIN public.profiles p ON p.id = c.user_id AND NOT COALESCE(p.is_horse, false)
         WHERE c.amount > 0
           AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = c.grant_id)
         GROUP BY c.club_id, c.user_id
        HAVING bool_and(c.kind = 'player_wallet' AND g.club_id = c.club_id)
      ), due AS (
        SELECT h.*, GREATEST(v_from, h.granted_at, spent.at, received.at,
                             CASE WHEN NOT public.fn_ca_is_promo_only_player(h.club_id, h.user_id)
                                  THEN (SELECT s.deposit_keeps_rules_from FROM public.ca_promo_only_policy s WHERE s.id) END)
                    + make_interval(days => v_days) AS due_at
          FROM held h
          LEFT JOIN LATERAL (
            SELECT l.created_at AS at FROM public.chip_ledger l
             WHERE l.club_id = h.club_id AND l.from_entity_id = h.user_id AND l.from_type = 'player_wallet'
             ORDER BY l.created_at DESC LIMIT 1) spent ON true
          LEFT JOIN LATERAL (
            SELECT l.created_at AS at FROM public.chip_ledger l
             WHERE l.club_id = h.club_id AND l.to_entity_id = h.user_id AND l.to_type = 'player_wallet'
             ORDER BY l.created_at DESC LIMIT 1) received ON true
      )
      SELECT d.*, CASE WHEN d.due_at <= v_now + interval '48 hours' THEN 'idle_48h' ELSE 'idle_7d' END AS kind
        FROM due d
       WHERE d.due_at > v_now AND d.due_at <= v_now + interval '7 days'
         AND NOT EXISTS (
           SELECT 1 FROM public.ca_promo_rule_notices n
            WHERE n.kind = CASE WHEN d.due_at <= v_now + interval '48 hours' THEN 'idle_48h' ELSE 'idle_7d' END
              AND n.subject = d.club_id || ':' || d.user_id || ':' || d.due_at::date)
       ORDER BY d.due_at LIMIT v_limit
    LOOP
      v_id := gen_random_uuid();
      INSERT INTO public.ca_promo_rule_notices (kind, subject, user_id, notification_id)
      VALUES (r.kind, r.club_id || ':' || r.user_id || ':' || r.due_at::date, r.user_id, v_id)
      ON CONFLICT DO NOTHING;
      CONTINUE WHEN NOT FOUND;
      INSERT INTO public.notifications (id, user_id, type, title, message, link, action_url, data)
      VALUES (v_id, r.user_id, 'promo_play_through',
        CASE r.kind WHEN 'idle_48h' THEN 'Promo Winnings Go Back Within 48 Hours' ELSE 'Promo Winnings Go Back In 7 Days' END,
        trim(to_char(r.amount, 'FM999,999,990.00')) || ' Locked Promo Winnings Go Back On '
          || trim(to_char(r.due_at AT TIME ZONE 'America/Chicago', 'FMMonth FMDD')) || ' Unless You Play Before Then.',
        '/hub/club-arena/wallet?club=' || r.club_id, '/hub/club-arena/wallet?club=' || r.club_id,
        jsonb_build_object('club_id', r.club_id, 'milestone', r.kind, 'amount', r.amount, 'expires_at', r.due_at));
      v_idle := v_idle + 1;
    END LOOP;
  END IF;

  -- 2. Every promo requirement met, account old enough, enough to cash out.
  FOR r IN
    SELECT DISTINCT g.club_id, g.user_id, m.chip_balance
      FROM public.ca_promo_play_through_grants g
      JOIN public.profiles p ON p.id = g.user_id AND NOT COALESCE(p.is_horse, false)
      JOIN public.club_members m ON m.club_id = g.club_id AND m.user_id = g.user_id
       AND COALESCE(m.status, 'active') IN ('active', 'approved')
     WHERE g.close_reason = 'met'
       AND p.created_at <= v_now - make_interval(days => v_age)
       AND GREATEST(g.closed_at, p.created_at + make_interval(days => v_age)) >= v_from
       AND m.chip_balance >= public.fn_club_effective_min_cashout(g.club_id)
       AND NOT EXISTS (SELECT 1 FROM public.ca_promo_play_through_grants o
                        WHERE o.club_id = g.club_id AND o.user_id = g.user_id AND o.closed_at IS NULL)
       AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_custody c
                         JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id AND w.unlocked_at IS NULL
                        WHERE c.club_id = g.club_id AND c.user_id = g.user_id AND c.amount > 0)
       AND NOT EXISTS (SELECT 1 FROM public.ca_promo_rule_notices n
                        WHERE n.kind = 'can_cash_out' AND n.subject = g.club_id || ':' || g.user_id)
     LIMIT v_limit
  LOOP
    v_id := gen_random_uuid();
    INSERT INTO public.ca_promo_rule_notices (kind, subject, user_id, notification_id)
    VALUES ('can_cash_out', r.club_id || ':' || r.user_id, r.user_id, v_id) ON CONFLICT DO NOTHING;
    CONTINUE WHEN NOT FOUND;
    INSERT INTO public.notifications (id, user_id, type, title, message, link, action_url, data)
    VALUES (v_id, r.user_id, 'promo_play_through', 'You Can Cash Out Now',
      'Your Promo Requirements Are Met. Request Your Cashout In The Cashier.',
      '/hub/club-arena/clubs/' || r.club_id || '/cashier?view=cashout',
      '/hub/club-arena/clubs/' || r.club_id || '/cashier?view=cashout',
      jsonb_build_object('club_id', r.club_id, 'milestone', 'can_cash_out', 'balance', r.chip_balance));
    v_ready := v_ready + 1;
  END LOOP;

  -- 3. Owners and co-owners: the day before the payout day and on it, from 9 AM.
  IF EXTRACT(day FROM v_local + interval '1 day') = v_day OR EXTRACT(day FROM v_local) = v_day THEN
    IF EXTRACT(hour FROM v_local) >= 9 THEN
      FOR r IN
        WITH owed AS (
          SELECT cr.club_id, count(*) AS n, round(sum(cr.amount), 2) AS total
            FROM public.cashout_requests cr
           WHERE cr.status = 'pending' AND cr.payout_opens_at IS NOT NULL
             AND cr.payout_opens_at <= v_now + interval '1 day'
           GROUP BY cr.club_id
        ), staff AS (
          SELECT o.*, c.owner_id AS uid, c.name FROM owed o JOIN public.clubs c ON c.id = o.club_id WHERE c.owner_id IS NOT NULL
          UNION
          SELECT o.*, m.user_id, c.name FROM owed o JOIN public.clubs c ON c.id = o.club_id
            JOIN public.club_members m ON m.club_id = o.club_id
             AND public.fn_club_notice_role(o.club_id, m.user_id) = 'co_owner'
        )
        SELECT s.* FROM staff s
         WHERE NOT EXISTS (SELECT 1 FROM public.ca_promo_rule_notices n
                WHERE n.kind = 'payout_due' AND n.subject = s.club_id || ':' || s.uid || ':' || v_local::date)
         LIMIT v_limit
      LOOP
        v_id := gen_random_uuid();
        INSERT INTO public.ca_promo_rule_notices (kind, subject, user_id, notification_id)
        VALUES ('payout_due', r.club_id || ':' || r.uid || ':' || v_local::date, r.uid, v_id) ON CONFLICT DO NOTHING;
        CONTINUE WHEN NOT FOUND;
        INSERT INTO public.notifications (id, user_id, type, title, message, link, action_url, data)
        VALUES (v_id, r.uid, 'promo_payout_due',
          CASE WHEN EXTRACT(day FROM v_local) = v_day THEN 'Promo Cashouts Are Due Today' ELSE 'Promo Cashouts Are Due Tomorrow' END,
          r.n || CASE WHEN r.n = 1 THEN ' Promo Cashout Totaling ' ELSE ' Promo Cashouts Totaling ' END
            || trim(to_char(r.total, 'FM999,999,990.00')) || ' Chips In ' || COALESCE(NULLIF(btrim(r.name), ''), 'Your Club') || '.',
          '/hub/club-arena/clubs/' || r.club_id || '/cashier', '/hub/club-arena/clubs/' || r.club_id || '/cashier',
          jsonb_build_object('club_id', r.club_id, 'count', r.n, 'total', r.total));
        v_due := v_due + 1;
      END LOOP;
    END IF;
  END IF;

  -- 4. The weekly promo report, Mondays from 9 AM.
  v_weekly := public.fn_ca_promo_send_weekly_reports(5);

  RETURN jsonb_build_object('idle', v_idle, 'can_cash_out', v_ready, 'payout_due', v_due, 'weekly_report', v_weekly);
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_my_cashout_timeline(p_club_id uuid, p_limit integer DEFAULT 10)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_me uuid := auth.uid();
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 10), 1), 25);
  v_now timestamptz := clock_timestamp();
  v_min_cashout numeric := 50.00;
  v_cooldown_hours integer := 0;
  v_club_settings jsonb;
  v_union_id uuid;
  v_union_settings jsonb;
  v_max_per_request numeric := NULL;
  v_max_daily numeric := NULL;
  v_raw text;
  v_val numeric;
  v_used_24h numeric := 0;
  v_pending_count integer := 0;
  v_last_approved_at timestamptz := NULL;
  v_cooldown_next_eligible_at timestamptz := NULL;
  v_items jsonb := '[]'::jsonb;
  v_is_promo_only boolean := false;
  v_has_any_promo boolean := false;
  v_profile_created_at timestamptz := NULL;
  v_min_age_days integer := 14;
  v_max_mult numeric := 10;
  v_account_age_eligible_at timestamptz := NULL;
  v_promo_max_cap numeric := NULL;
  v_promo_cashed_total numeric := 0;
  v_own_now numeric := NULL;
BEGIN
  IF v_me IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Not Authenticated');
  END IF;

  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;

  IF p_club_id IS NULL OR NOT EXISTS (
       SELECT 1
         FROM public.club_members m
        WHERE m.club_id = p_club_id
          AND m.user_id = v_me
          AND COALESCE(m.status, 'active') IN ('active', 'approved')
     ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Not A Member Of This Club');
  END IF;

  v_min_cashout := public.fn_club_effective_min_cashout(p_club_id);
  v_cooldown_hours := public.fn_club_effective_cashout_cooldown_hours(p_club_id);

  SELECT COALESCE(s.promo_only_min_account_age_days, 14),
         COALESCE(s.promo_only_max_cashout_multiplier, 10)
    INTO v_min_age_days, v_max_mult
    FROM public.ca_promo_only_policy s
   LIMIT 1;
  v_min_age_days := COALESCE(v_min_age_days, 14);
  v_max_mult := COALESCE(v_max_mult, 10);

  v_is_promo_only := public.fn_ca_is_promo_only_player(p_club_id, v_me);
  SELECT EXISTS (
    SELECT 1 FROM public.ca_promo_play_through_grants g
     WHERE g.club_id = p_club_id AND g.user_id = v_me
  ) INTO v_has_any_promo;

  SELECT p.created_at INTO v_profile_created_at
    FROM public.profiles p WHERE p.id = v_me;

  IF (v_is_promo_only OR v_has_any_promo) AND v_profile_created_at IS NOT NULL THEN
    v_account_age_eligible_at := v_profile_created_at + make_interval(days => v_min_age_days);
  END IF;

  -- One limit for one person, across his clubs and linked accounts.
  IF v_max_mult > 0 AND public.fn_ca_promo_is_capped(p_club_id, v_me) THEN
    SELECT k.cap, k.used INTO v_promo_max_cap, v_promo_cashed_total
      FROM public.fn_ca_promo_cap_state(v_me) k;
  END IF;

  -- A depositor with unlocked promo money: what leaves on ordinary terms today.
  IF NOT v_is_promo_only AND public.fn_ca_promo_unlocked_unpaid(p_club_id, v_me) > 0 THEN
    v_own_now := public.fn_ca_promo_own_cashable(p_club_id, v_me, 0);
  END IF;

  SELECT c.settings, c.union_id
    INTO v_club_settings, v_union_id
    FROM public.clubs c
   WHERE c.id = p_club_id;

  IF v_union_id IS NULL THEN
    SELECT uc.union_id
      INTO v_union_id
      FROM public.union_clubs uc
     WHERE uc.club_id = p_club_id
     ORDER BY uc.joined_at ASC
     LIMIT 1;
  END IF;

  IF v_union_id IS NOT NULL THEN
    SELECT u.settings
      INTO v_union_settings
      FROM public.unions u
     WHERE u.id = v_union_id;
  END IF;

  IF v_union_settings IS NOT NULL
     AND v_union_settings ? 'max_cashout_per_request'
     AND jsonb_typeof(v_union_settings -> 'max_cashout_per_request') = 'number' THEN
    v_raw := v_union_settings ->> 'max_cashout_per_request';
    BEGIN
      v_val := v_raw::numeric;
      IF v_val IS NOT NULL AND v_val::text NOT IN ('NaN', 'Infinity', '-Infinity') AND v_val > 0 AND v_val <= 1000000000 THEN
        v_max_per_request := round(v_val, 2);
      END IF;
    EXCEPTION WHEN OTHERS THEN NULL;
    END;
  END IF;

  IF v_club_settings IS NOT NULL
     AND v_club_settings ? 'max_cashout_per_request'
     AND jsonb_typeof(v_club_settings -> 'max_cashout_per_request') = 'number' THEN
    v_raw := v_club_settings ->> 'max_cashout_per_request';
    BEGIN
      v_val := v_raw::numeric;
      IF v_val IS NOT NULL AND v_val::text NOT IN ('NaN', 'Infinity', '-Infinity') AND v_val > 0 AND v_val <= 1000000000 THEN
        v_max_per_request := round(v_val, 2);
      ELSIF v_val = 0 THEN
        v_max_per_request := NULL;
      END IF;
    EXCEPTION WHEN OTHERS THEN NULL;
    END;
  END IF;

  IF v_union_settings IS NOT NULL
     AND v_union_settings ? 'max_daily_cashout'
     AND jsonb_typeof(v_union_settings -> 'max_daily_cashout') = 'number' THEN
    v_raw := v_union_settings ->> 'max_daily_cashout';
    BEGIN
      v_val := v_raw::numeric;
      IF v_val IS NOT NULL AND v_val::text NOT IN ('NaN', 'Infinity', '-Infinity') AND v_val > 0 AND v_val <= 1000000000 THEN
        v_max_daily := round(v_val, 2);
      END IF;
    EXCEPTION WHEN OTHERS THEN NULL;
    END;
  END IF;

  IF v_club_settings IS NOT NULL
     AND v_club_settings ? 'max_daily_cashout'
     AND jsonb_typeof(v_club_settings -> 'max_daily_cashout') = 'number' THEN
    v_raw := v_club_settings ->> 'max_daily_cashout';
    BEGIN
      v_val := v_raw::numeric;
      IF v_val IS NOT NULL AND v_val::text NOT IN ('NaN', 'Infinity', '-Infinity') AND v_val > 0 AND v_val <= 1000000000 THEN
        v_max_daily := round(v_val, 2);
      ELSIF v_val = 0 THEN
        v_max_daily := NULL;
      END IF;
    EXCEPTION WHEN OTHERS THEN NULL;
    END;
  END IF;

  SELECT COALESCE(round(sum(cr.amount), 2), 0)
    INTO v_used_24h
    FROM public.cashout_requests cr
   WHERE cr.club_id = p_club_id
     AND cr.player_id = v_me
     AND cr.status IN ('approved', 'pending', 'completed')
     AND COALESCE(cr.completed_at, cr.created_at) >= v_now - interval '24 hours';

  SELECT count(*)::integer
    INTO v_pending_count
    FROM public.cashout_requests cr
   WHERE cr.club_id = p_club_id
     AND cr.player_id = v_me
     AND cr.status = 'pending';

  IF v_cooldown_hours > 0 THEN
    SELECT max(COALESCE(cr.completed_at, cr.updated_at, cr.created_at))
      INTO v_last_approved_at
      FROM public.cashout_requests cr
     WHERE cr.club_id = p_club_id
       AND cr.player_id = v_me
       AND cr.status = 'approved'
       AND COALESCE(cr.completed_at, cr.updated_at, cr.created_at) > v_now - make_interval(hours => v_cooldown_hours);

    IF v_last_approved_at IS NOT NULL THEN
      v_cooldown_next_eligible_at := v_last_approved_at + make_interval(hours => v_cooldown_hours);
    END IF;
  END IF;

  SELECT COALESCE(jsonb_agg(item_obj ORDER BY created_at DESC, id DESC), '[]'::jsonb)
    INTO v_items
    FROM (
      SELECT cr.id, cr.created_at,
        jsonb_build_object(
          'id', cr.id,
          'amount', round(cr.amount, 2),
          'status', cr.status,
          'player_note', cr.player_note,
          'agent_note', cr.agent_note,
          'created_at', cr.created_at,
          'acknowledged_at', cr.acknowledged_at,
          'completed_at', cr.completed_at,
          'cancelled_at', cr.cancelled_at,
          'updated_at', cr.updated_at,
          'payout_opens_at', cr.payout_opens_at
        ) AS item_obj
        FROM public.cashout_requests cr
       WHERE cr.club_id = p_club_id
         AND cr.player_id = v_me
       ORDER BY cr.created_at DESC, cr.id DESC
       LIMIT v_limit
    ) sub;

  RETURN jsonb_build_object(
    'success', true,
    'club_id', p_club_id,
    'min_cashout', v_min_cashout,
    'cooldown_hours', v_cooldown_hours,
    'cooldown_next_eligible_at', v_cooldown_next_eligible_at,
    'last_approved_at', v_last_approved_at,
    'max_cashout_per_request', v_max_per_request,
    'max_daily_cashout', v_max_daily,
    'used_24h', v_used_24h,
    'pending_count', v_pending_count,
    'has_pending_request', (v_pending_count > 0),
    'is_promo_only', v_is_promo_only,
    'account_created_at', v_profile_created_at,
    'account_age_eligible_at', v_account_age_eligible_at,
    'promo_only_max_cap', v_promo_max_cap,
    'promo_only_remaining_cap', CASE WHEN v_promo_max_cap IS NULL THEN NULL ELSE GREATEST(round(v_promo_max_cap - v_promo_cashed_total, 2), 0) END,
    'payout_schedule', CASE WHEN v_is_promo_only THEN '15th_of_month' ELSE 'standard' END,
    'payout_opens_at', CASE WHEN v_is_promo_only THEN public.fn_ca_promo_payout_opens_at(v_now) END,
    'own_cashable_now', v_own_now,
    'promo_part_opens_at', CASE WHEN v_own_now IS NOT NULL THEN public.fn_ca_promo_payout_opens_at(v_now) END,
    'promo_cap_lifts_at_deposit', CASE WHEN v_promo_max_cap IS NOT NULL THEN public.fn_ca_promo_cap_lift_deposit() END,
    'items', v_items
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_cashier_player_cashout_verification(p_club_id uuid, p_player_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_summary jsonb;
  v_pending_rakeback numeric := 0;
  v_min_cashout numeric;
  v_cooldown_hours integer;
  v_is_promo_only boolean := false;
  v_lifetime_rake numeric := 0;
  v_promo_granted numeric := 0;
  v_cluster jsonb;
  v_deposits numeric := 0;
  v_paid_total numeric := 0;
  v_paid_count integer := 0;
  v_used numeric := 0;
  v_opens_at timestamptz;
  v_multiplier numeric;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_signed_in');
  END IF;
  IF p_club_id IS NULL OR p_player_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'incomplete');
  END IF;
  IF NOT (
    public.fn_ca_is_club_staff(p_club_id, v_uid)
    OR (
      COALESCE(public.fn_club_bank_role(p_club_id, v_uid), '') IN ('owner', 'co_owner', 'admin', 'super_agent', 'agent', 'sub_agent')
      AND public.fn_club_cashier_can_transact(p_club_id, v_uid, p_player_id) IS TRUE
    )
  ) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_authorized');
  END IF;

  v_summary := COALESCE(public.fn_ca_promo_play_through_summary(p_club_id, p_player_id), '{}'::jsonb);

  SELECT round(COALESCE(sum(rp.rakeback_amount), 0), 2)
    INTO v_pending_rakeback
    FROM public.rakeback_periods rp
   WHERE rp.club_id = p_club_id
     AND rp.user_id = p_player_id
     AND rp.status = 'pending';

  v_min_cashout := public.fn_club_effective_min_cashout(p_club_id);
  v_cooldown_hours := public.fn_club_effective_cashout_cooldown_hours(p_club_id);
  v_is_promo_only := public.fn_ca_is_promo_only_player(p_club_id, p_player_id);

  SELECT COALESCE(round(sum(u.rake_cents)::numeric / 100.0, 2), 0)
    INTO v_lifetime_rake
    FROM public.ca_club_rake_daily_user u
   WHERE u.club_id = p_club_id AND u.user_id = p_player_id;

  SELECT COALESCE(round(sum(g.amount), 2), 0)
    INTO v_promo_granted
    FROM public.ca_promo_play_through_grants g
   WHERE g.club_id = p_club_id AND g.user_id = p_player_id;

  -- WHAT_A_CASHOUT_MAY_PAY_20261224: the same rules the cashout itself is held to.
  v_deposits := public.fn_ca_net_deposits(p_club_id, p_player_id);
  SELECT COALESCE(sum(cr.amount) FILTER (WHERE cr.status IN ('approved', 'completed')), 0),
         count(*) FILTER (WHERE cr.status IN ('approved', 'completed')),
         COALESCE(sum(cr.amount) FILTER (WHERE cr.status IN ('approved', 'completed', 'pending')), 0)
    INTO v_paid_total, v_paid_count, v_used
    FROM public.cashout_requests cr
   WHERE cr.club_id = p_club_id AND cr.player_id = p_player_id;
  SELECT CASE WHEN v_promo_granted > 0 THEN pr.created_at + make_interval(days => COALESCE(s.promo_only_min_account_age_days, 14)) END,
         COALESCE(s.promo_only_max_cashout_multiplier, 10)
    INTO v_opens_at, v_multiplier
    FROM public.profiles pr LEFT JOIN public.ca_promo_only_policy s ON s.id
   WHERE pr.id = p_player_id;

  v_cluster := CASE WHEN v_is_promo_only
    THEN public.fn_ca_promo_cluster_matches(p_player_id)
    ELSE jsonb_build_object('matched', false, 'match_count', 0, 'signals', '[]'::jsonb)
  END;

  RETURN jsonb_build_object(
    'ok', true,
    'contract', 'cashier_player_cashout_verification.v1',
    'club_id', p_club_id,
    'player_id', p_player_id,
    'wallet', COALESCE((v_summary ->> 'wallet')::numeric, 0),
    'cashable', COALESCE((v_summary ->> 'cashable')::numeric, 0),
    'locked', COALESCE((v_summary ->> 'locked')::numeric, 0),
    'profit_locked', COALESCE((v_summary ->> 'profit_locked')::numeric, 0),
    'percent', COALESCE((v_summary ->> 'percent')::numeric, 100),
    'fee_remaining', COALESCE((v_summary ->> 'fee_remaining')::numeric, 0),
    'open_grants', COALESCE((v_summary ->> 'open_grants')::integer, 0),
    'integrity_held', COALESCE((v_summary ->> 'integrity_held')::numeric, 0),
    'pending_rakeback', COALESCE(v_pending_rakeback, 0),
    'effective_min_cashout', v_min_cashout,
    'cashout_cooldown_hours', v_cooldown_hours,
    'is_promo_only', v_is_promo_only,
    'lifetime_rake', v_lifetime_rake,
    'promo_granted_total', v_promo_granted,
    'payout_schedule', CASE WHEN v_is_promo_only THEN '15th_of_month' ELSE 'standard' END,
    'net_deposits', round(v_deposits, 2),
    'cashouts_paid_total', round(v_paid_total, 2),
    'cashouts_paid_count', v_paid_count,
    'cashout_opens_at', v_opens_at,
    'promo_cap_remaining', CASE WHEN public.fn_ca_promo_is_capped(p_club_id, p_player_id) THEN GREATEST((SELECT k.cap - k.used FROM public.fn_ca_promo_cap_state(p_player_id) k), 0) END,
    'payout_opens_at', COALESCE(
      (SELECT cr.payout_opens_at FROM public.cashout_requests cr
        WHERE cr.club_id = p_club_id AND cr.player_id = p_player_id AND cr.status = 'pending' LIMIT 1),
      CASE WHEN v_is_promo_only THEN public.fn_ca_promo_payout_opens_at(clock_timestamp()) END),
    'cluster_matched', COALESCE((v_cluster ->> 'matched')::boolean, false),
    'cluster_signals', COALESCE(v_cluster -> 'signals', '[]'::jsonb)
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_notice_cashout_card(p_actor uuid, p_cashout uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  r public.cashout_requests;
  c public.clubs;
  n uuid;
  role text;
  can_decide boolean;
  can_escalate boolean;
  v_threshold integer := 4;
  v_is_promo_only boolean := false;
  v_lifetime_rake numeric := 0;
  v_promo_granted numeric := 0;
  v_cluster jsonb;
  v_cluster_matched boolean := false;
BEGIN
  SELECT * INTO r FROM public.cashout_requests WHERE id = p_cashout;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO c FROM public.clubs WHERE id = r.club_id;
  SELECT notice_id INTO n FROM public.club_cashout_escalations WHERE cashout_id = r.id;
  role := public.fn_club_notice_role(r.club_id, p_actor);
  SELECT COALESCE(s.overdue_threshold_hours, 4) INTO v_threshold
    FROM public.club_payout_alert_settings s
   WHERE s.club_id = r.club_id;
  v_threshold := COALESCE(v_threshold, 4);

  v_is_promo_only := public.fn_ca_is_promo_only_player(r.club_id, r.player_id);
  SELECT COALESCE(round(sum(u.rake_cents)::numeric / 100.0, 2), 0)
    INTO v_lifetime_rake
    FROM public.ca_club_rake_daily_user u
   WHERE u.club_id = r.club_id AND u.user_id = r.player_id;
  SELECT COALESCE(round(sum(g.amount), 2), 0)
    INTO v_promo_granted
    FROM public.ca_promo_play_through_grants g
   WHERE g.club_id = r.club_id AND g.user_id = r.player_id;

  IF v_is_promo_only OR r.payout_opens_at IS NOT NULL THEN
    v_cluster := public.fn_ca_promo_cluster_matches(r.player_id);
    v_cluster_matched := COALESCE((v_cluster ->> 'matched')::boolean, false);
  ELSE
    v_cluster := jsonb_build_object('matched', false, 'match_count', 0, 'signals', '[]'::jsonb);
  END IF;

  can_decide := r.status = 'pending' AND p_actor <> r.player_id AND
    CASE WHEN n IS NOT NULL OR v_is_promo_only OR r.payout_opens_at IS NOT NULL THEN role IN ('owner', 'co_owner', 'admin')
      ELSE public.fn_club_cashier_can_transact(r.club_id, p_actor, r.player_id)
    END;
  can_escalate := n IS NULL AND r.status = 'pending' AND p_actor <> r.player_id AND role IS NOT NULL AND (
    p_actor = r.agent_id
    OR (
      role IN ('owner', 'co_owner', 'admin')
      AND r.agent_id IS NOT NULL
      AND r.agent_id IS DISTINCT FROM c.owner_id
      AND GREATEST(r.created_at, r.payout_opens_at) < transaction_timestamp() - make_interval(hours => v_threshold)
    )
  );
  RETURN jsonb_build_object(
    'cashout_id', r.id,
    'club_id', r.club_id,
    'player_id', r.player_id,
    'agent_id', r.agent_id,
    'player_name', public.fn_notify_display_name(r.player_id),
    'agent_name', CASE WHEN r.agent_id IS NULL THEN NULL ELSE public.fn_notify_display_name(r.agent_id) END,
    'amount', round(r.amount, 2)::text,
    'status', r.status,
    'player_note', r.player_note,
    'agent_note', r.agent_note,
    'created_at', r.created_at,
    'is_escalated', n IS NOT NULL,
    'notice_id', n,
    'can_escalate', coalesce(can_escalate, false),
    'can_decide', coalesce(can_decide, false),
    'approval_destination', CASE WHEN n IS NOT NULL THEN 'club_bank' ELSE 'agent_wallet' END,
    'is_promo_only', v_is_promo_only,
    'lifetime_rake', v_lifetime_rake,
    'promo_granted_total', v_promo_granted,
    'payout_schedule', CASE WHEN v_is_promo_only OR r.payout_opens_at IS NOT NULL THEN '15th_of_month' ELSE 'standard' END,
    'payout_opens_at', r.payout_opens_at,
    'cluster_matched', v_cluster_matched,
    'cluster_signals', COALESCE(v_cluster -> 'signals', '[]'::jsonb)
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_apply_original_cash_funding(p_receipt uuid)
RETURNS numeric LANGUAGE plpgsql SECURITY DEFINER SET search_path='public','pg_temp' AS $$
DECLARE f public.cash_participant_funding_receipts%ROWTYPE;
BEGIN
 SELECT * INTO STRICT f FROM public.cash_participant_funding_receipts WHERE id=p_receipt;
 IF f.account_type<>'player_wallet' THEN RETURN 0; END IF;
 PERFORM public.fn_ca_promo_assert_table_funding(f.funding_club_id,f.user_id,f.table_id,f.balance_before,f.amount);
 RETURN public.fn_ca_promo_fund_from_balance(f.source_ledger_id,f.balance_before,
  CASE WHEN f.pending_addon_id IS NULL THEN 'table_stack' ELSE 'pending_addon' END,COALESCE(f.pending_addon_id,f.table_id));
END $$;

CREATE OR REPLACE FUNCTION public.fn_ca_accept_terms_revision(p_user_id uuid, p_terms_revision text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  c_accepted CONSTANT text[] := ARRAY['2026-12-23-18f2aacce0a36ac0', '2026-12-24-8dec828dc0465029', '2026-12-25-b78e4875a8dde5a0', '2026-12-26-4be2c1d625fd4748'];
  accepted_at timestamptz;
  revision text;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'terms_acceptance_service_role_required' USING ERRCODE = '42501';
  END IF;
  IF p_user_id IS NULL OR p_terms_revision IS NULL OR array_position(c_accepted, p_terms_revision) IS NULL THEN
    RAISE EXCEPTION 'current_terms_revision_required' USING ERRCODE = '22023';
  END IF;
  SELECT p.club_arena_tos_accepted_at, p.club_arena_tos_revision
    INTO accepted_at, revision
    FROM public.profiles p
   WHERE p.id = p_user_id
     FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'terms_acceptance_profile_missing' USING ERRCODE = 'P0002';
  END IF;
  IF array_position(c_accepted, revision) > array_position(c_accepted, p_terms_revision) THEN
    RAISE EXCEPTION 'current_terms_revision_required' USING ERRCODE = '22023';
  END IF;
  IF revision IS DISTINCT FROM p_terms_revision OR accepted_at IS NULL OR NOT isfinite(accepted_at) THEN
    UPDATE public.profiles
       SET club_arena_tos_accepted_at = clock_timestamp(),
           club_arena_tos_revision = p_terms_revision
     WHERE id = p_user_id
     RETURNING club_arena_tos_accepted_at, club_arena_tos_revision INTO accepted_at, revision;
  END IF;
  RETURN jsonb_build_object('termsRevision', revision, 'acceptedAt', accepted_at);
END
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_promo_rules_follow_chips() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_rules_follow_chips() TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_cap_lift_deposit() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_cap_lift_deposit() TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_is_capped(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_is_capped(uuid, uuid) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_unlocked_unpaid(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_unlocked_unpaid(uuid, uuid) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_own_cashable(uuid, uuid, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_own_cashable(uuid, uuid, numeric) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_cashout_is_promo(uuid, uuid, numeric, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_cashout_is_promo(uuid, uuid, numeric, numeric) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_assert_table_funding(uuid, uuid, uuid, numeric, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_assert_table_funding(uuid, uuid, uuid, numeric, numeric) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_assert_stake_cap(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_assert_stake_cap(uuid, uuid, uuid) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_assert_entry_cap(uuid, uuid, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_assert_entry_cap(uuid, uuid, numeric) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_cashout_eligibility_guard(text, uuid, uuid, uuid, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_cashout_eligibility_guard(text, uuid, uuid, uuid, numeric) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_cashout_requests_trigger() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_cashout_requests_trigger() TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_cap_state(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_cap_state(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_expire_inactive_profits(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_expire_inactive_profits(integer) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_send_rule_notices(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_send_rule_notices(integer) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_my_cashout_timeline(uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_my_cashout_timeline(uuid, integer) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_cashier_player_cashout_verification(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cashier_player_cashout_verification(uuid, uuid) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_notice_cashout_card(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_notice_cashout_card(uuid, uuid) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_apply_original_cash_funding(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_ca_accept_terms_revision(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_accept_terms_revision(uuid, text) TO service_role;

-- @probe-for: public.fn_ca_promo_assert_stake_cap
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_assert_stake_cap('00000000-0000-0000-0000-000000000000'::uuid, '00000000-0000-0000-0000-000000000000'::uuid, '00000000-0000-0000-0000-000000000000'::uuid);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_promo_assert_entry_cap
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_assert_entry_cap('00000000-0000-0000-0000-000000000000'::uuid, '00000000-0000-0000-0000-000000000000'::uuid, 60);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_promo_cashout_eligibility_guard
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_cashout_eligibility_guard('hold', '00000000-0000-0000-0000-000000000000'::uuid, '00000000-0000-0000-0000-000000000000'::uuid, '00000000-0000-0000-0000-000000000000'::uuid, 60);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_promo_cashout_is_promo
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_cashout_is_promo('00000000-0000-0000-0000-000000000000'::uuid, '00000000-0000-0000-0000-000000000000'::uuid, 60, 0);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_promo_assert_table_funding
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_assert_table_funding('00000000-0000-0000-0000-000000000000'::uuid, '00000000-0000-0000-0000-000000000000'::uuid, (SELECT t.id FROM public.tables t WHERE t.big_blind > 1 LIMIT 1), 100, 60);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_promo_send_rule_notices
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_send_rule_notices(1);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_promo_expire_inactive_profits
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_expire_inactive_profits(1);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_my_cashout_timeline
DO $probe$
BEGIN
  PERFORM public.fn_ca_my_cashout_timeline('00000000-0000-0000-0000-000000000000'::uuid, 1);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_cashier_player_cashout_verification
DO $probe$
BEGIN
  PERFORM public.fn_cashier_player_cashout_verification('00000000-0000-0000-0000-000000000000'::uuid, '00000000-0000-0000-0000-000000000000'::uuid);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_notice_cashout_card
DO $probe$
BEGIN
  PERFORM public.fn_notice_cashout_card('00000000-0000-0000-0000-000000000000'::uuid, (SELECT cr.id FROM public.cashout_requests cr LIMIT 1));
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-exempt: public.fn_ca_accept_terms_revision writes a real player acceptance; the same law accepts all four revisions through it
-- @probe-exempt: public.fn_ca_promo_cashout_requests_trigger is a row trigger on a money table; tests/a-deposit-keeps-the-promo-rules.law.test.ts writes real requests through it
-- @probe-exempt: public.fn_ca_promo_apply_original_cash_funding needs a real funding receipt; the same law pays a table through it

COMMIT;
