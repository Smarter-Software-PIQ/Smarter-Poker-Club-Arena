-- One chip from an agent made a promo player a "depositor" and removed the stake
-- limit, the 10x cap, the owner approval and the big-winner alert, even when the
-- agent took the chip straight back. Tournaments, spins and sit and gos had no
-- limit at all, and every club and every linked account had its own 10x cap.
--
-- Now: a deposit counts only while it stays with the player, and the limits hold
-- until those deposits match the promo chips received. His own deposits are
-- always his: they never need the 15th, an owner or room under the cap.
-- Nobody who had deposited before this was installed is newly limited.
--
-- @replaces-md5: public.fn_ca_is_promo_only_player(uuid,uuid)=28e73fad7a4f26ecb9758180d6a287d9
-- @replaces-md5: public.fn_ca_promo_assert_stake_cap(uuid,uuid,uuid)=44e06ce5fde348560ceed259b213651b
-- @replaces-md5: public.fn_ca_promo_custody_on_ledger()=d817c2b61103a48c2309902965eb741f
-- @replaces-md5: public.fn_ca_promo_cashout_eligibility_guard(text,uuid,uuid,uuid,numeric)=a9365e8c96f714ba5a217a78086bef54
-- @replaces-md5: public.fn_ca_promo_only_heater_scan(integer)=cf5b934675f323cc8b39048a4626bec8
-- @replaces-md5: public.fn_notice_cashout_card(uuid,uuid)=c53708a1c65d12a53081fea6815f410b
-- @replaces-md5: public.fn_ca_my_cashout_timeline(uuid,integer)=3da06131798ca6090928d31a47cf2778
-- @replaces-md5: public.fn_ca_promo_cashout_requests_trigger()=7314c79ebc19ca55a5bd4ac2765af5e7
-- @replaces-md5: public.fn_ca_promo_cluster_matches(uuid)=34859a57a56f2c85d8f4fa340356d176
-- @live-proof: to_regprocedure('public.fn_ca_promo_is_limited(uuid,uuid)') IS NOT NULL AND position('fn_ca_promo_assert_entry_cap' in (SELECT prosrc FROM pg_proc WHERE oid = to_regprocedure('public.fn_ca_promo_custody_on_ledger()'))) > 0

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

ALTER TABLE public.ca_promo_only_policy
  ADD COLUMN IF NOT EXISTS deposits_must_match_from timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS promo_max_tournament_entry numeric NOT NULL DEFAULT 50
    CHECK (promo_max_tournament_entry >= 0);

-- What the player put in and nobody took back.
CREATE OR REPLACE FUNCTION public.fn_ca_promo_own_deposits(p_club_id uuid, p_user_id uuid)
 RETURNS numeric
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT GREATEST(
    COALESCE((SELECT sum(l.amount) FROM public.chip_ledger l
               WHERE l.club_id = p_club_id AND l.to_entity_id = p_user_id AND l.to_type = 'player_wallet'
                 AND l.category IN ('agent_send', 'club_bank_send', 'deposit', 'buyin_deposit')
                 AND l.amount > 0 AND COALESCE(l.status, 'posted') = 'posted'), 0)
    - COALESCE((SELECT sum(l.amount) FROM public.chip_ledger l
               WHERE l.club_id = p_club_id AND l.from_entity_id = p_user_id AND l.from_type = 'player_wallet'
                 AND l.to_type IN ('agent_wallet', 'club_treasury') AND l.category IN ('club_bank_claim', 'transfer')
                 AND l.amount > 0 AND COALESCE(l.status, 'posted') = 'posted'), 0), 0);
$function$;

-- Someone who had deposited before the rule keeps the standing he had.
CREATE OR REPLACE FUNCTION public.fn_ca_promo_deposited_before_rule(p_club_id uuid, p_user_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.chip_ledger l
     WHERE l.club_id = p_club_id AND l.to_entity_id = p_user_id AND l.to_type = 'player_wallet'
       AND l.category IN ('agent_send', 'club_bank_send', 'deposit', 'buyin_deposit')
       AND l.amount > 0 AND COALESCE(l.status, 'posted') = 'posted'
       AND l.created_at < (SELECT s.deposits_must_match_from FROM public.ca_promo_only_policy s WHERE s.id));
$function$;

-- No deposit that stayed: the whole wallet waits for the play-through.
CREATE OR REPLACE FUNCTION public.fn_ca_is_promo_only_player(p_club_id uuid, p_user_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT EXISTS (SELECT 1 FROM public.ca_promo_play_through_grants g
                  WHERE g.club_id = p_club_id AND g.user_id = p_user_id)
     AND NOT public.fn_ca_promo_deposited_before_rule(p_club_id, p_user_id)
     AND public.fn_ca_promo_own_deposits(p_club_id, p_user_id) <= 0;
$function$;

-- Deposits below the promo chips received: the stake, entry, cap, approval and
-- payout day limits apply, but never to the player's own deposits.
CREATE OR REPLACE FUNCTION public.fn_ca_promo_is_limited(p_club_id uuid, p_user_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT COALESCE((SELECT sum(g.amount) FROM public.ca_promo_play_through_grants g
                    WHERE g.club_id = p_club_id AND g.user_id = p_user_id), 0)
         > public.fn_ca_promo_own_deposits(p_club_id, p_user_id)
     AND NOT public.fn_ca_promo_deposited_before_rule(p_club_id, p_user_id);
$function$;

-- His own deposits he has not cashed out yet.
CREATE OR REPLACE FUNCTION public.fn_ca_promo_own_left(p_club_id uuid, p_user_id uuid)
 RETURNS numeric
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT GREATEST(public.fn_ca_promo_own_deposits(p_club_id, p_user_id)
    - COALESCE((SELECT sum(cr.amount) FROM public.cashout_requests cr
                 WHERE cr.club_id = p_club_id AND cr.player_id = p_user_id
                   AND cr.status IN ('approved', 'completed', 'pending')), 0), 0);
$function$;

-- The same person: a shared phone, email or device. A shared internet address
-- alone never links anyone; families and card rooms share one.
CREATE OR REPLACE FUNCTION public.fn_ca_promo_linked_accounts(p_user_id uuid)
 RETURNS SETOF uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT p_user_id WHERE p_user_id IS NOT NULL
  UNION
  SELECT b.user_id FROM public.club_invite_promo_offers a
    JOIN public.club_invite_promo_offers b ON b.phone_sha256 = a.phone_sha256
   WHERE a.user_id = p_user_id AND a.phone_sha256 IS NOT NULL AND b.user_id IS NOT NULL
  UNION
  SELECT b.user_id FROM public.club_invite_promo_offers a
    JOIN public.club_invite_promo_offers b ON b.email_sha256 = a.email_sha256
   WHERE a.user_id = p_user_id AND a.email_sha256 IS NOT NULL AND b.user_id IS NOT NULL
  UNION
  SELECT b.user_id FROM public.ca_browser_bindings a
    JOIN public.ca_browser_bindings b ON b.browser_token = a.browser_token
   WHERE a.user_id = p_user_id;
$function$;

-- One cap for one person: 10x the promo chips of his largest club, shared by
-- every club and linked account, against all promo money they cashed out.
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
  ), cashed AS (
    SELECT d.club_id, d.user_id,
           GREATEST(COALESCE((SELECT sum(cr.amount) FROM public.cashout_requests cr
                               WHERE cr.club_id = d.club_id AND cr.player_id = d.user_id
                                 AND cr.status IN ('approved', 'completed', 'pending')), 0)
                    - public.fn_ca_promo_own_deposits(d.club_id, d.user_id), 0) AS promo_out
      FROM granted d
     WHERE NOT public.fn_ca_promo_deposited_before_rule(d.club_id, d.user_id)
  )
  SELECT round(COALESCE((SELECT max(amount) FROM granted), 0)
               * COALESCE((SELECT s.promo_only_max_cashout_multiplier FROM public.ca_promo_only_policy s WHERE s.id), 10), 2),
         round(COALESCE((SELECT sum(promo_out) FROM cashed), 0), 2);
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_assert_entry_cap(p_club_id uuid, p_user_id uuid, p_amount numeric)
 RETURNS void
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_max numeric;
BEGIN
  SELECT s.promo_max_tournament_entry INTO v_max FROM public.ca_promo_only_policy s WHERE s.id;
  IF COALESCE(v_max, 0) <= 0 OR p_amount IS NULL OR p_amount <= v_max THEN RETURN; END IF;
  -- A ticket he was given is already priced by whoever gave it.
  IF NULLIF(current_setting('app.ca_promo_ticket_receipt', true), '') IS NOT NULL THEN RETURN; END IF;
  IF EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = p_user_id AND p.is_horse) THEN RETURN; END IF;
  IF NOT public.fn_ca_promo_is_limited(p_club_id, p_user_id) THEN RETURN; END IF;
  IF public.fn_ca_promo_locked_at(p_club_id, p_user_id, 'player_wallet', p_user_id) > 0
     OR public.fn_ca_promo_profit_locked_at(p_club_id, p_user_id, 'player_wallet', p_user_id) > 0 THEN
    RAISE EXCEPTION 'Promo Accounts Are Limited To Entries Up To % Chips Until Play-Through Is Cleared Or Your Deposits Match Your Promo Chips.',
      regexp_replace(trim(to_char(v_max, 'FM999999999990.00')), '\.00$', '')
      USING ERRCODE = 'P0001', HINT = 'promo_only_entry_cap';
  END IF;
END;
$function$;

-- The device signal compared club_invite_attributions.device_id, which is minted
-- per account, so it had never matched anyone. The browser itself is the device.
CREATE OR REPLACE FUNCTION public.fn_ca_promo_cluster_matches(p_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_ip_matches integer := 0;
  v_phone_matches integer := 0;
  v_email_matches integer := 0;
  v_device_matches integer := 0;
  v_signals text[] := ARRAY[]::text[];
BEGIN
  IF p_user_id IS NULL THEN
    RETURN jsonb_build_object('matched', false, 'match_count', 0, 'signals', '[]'::jsonb);
  END IF;

  SELECT count(DISTINCT o2.user_id)
    INTO v_ip_matches
    FROM public.club_invite_promo_offers o1
    JOIN public.club_invite_promo_offers o2
      ON o2.claim_ip_sha256 = o1.claim_ip_sha256
     AND o2.user_id <> o1.user_id
   WHERE o1.user_id = p_user_id
     AND o1.claim_ip_sha256 IS NOT NULL;

  SELECT count(DISTINCT o2.user_id)
    INTO v_phone_matches
    FROM public.club_invite_promo_offers o1
    JOIN public.club_invite_promo_offers o2
      ON o2.phone_sha256 = o1.phone_sha256
     AND o2.user_id <> o1.user_id
   WHERE o1.user_id = p_user_id
     AND o1.phone_sha256 IS NOT NULL;

  SELECT count(DISTINCT o2.user_id)
    INTO v_email_matches
    FROM public.club_invite_promo_offers o1
    JOIN public.club_invite_promo_offers o2
      ON o2.email_sha256 = o1.email_sha256
     AND o2.user_id <> o1.user_id
   WHERE o1.user_id = p_user_id
     AND o1.email_sha256 IS NOT NULL;

  SELECT count(DISTINCT b2.user_id)
    INTO v_device_matches
    FROM public.ca_browser_bindings b1
    JOIN public.ca_browser_bindings b2 ON b2.browser_token = b1.browser_token AND b2.user_id <> b1.user_id
   WHERE b1.user_id = p_user_id;

  IF v_ip_matches > 0 THEN v_signals := array_append(v_signals, 'shared_claim_ip'); END IF;
  IF v_phone_matches > 0 THEN v_signals := array_append(v_signals, 'shared_phone'); END IF;
  IF v_email_matches > 0 THEN v_signals := array_append(v_signals, 'shared_email'); END IF;
  IF v_device_matches > 0 THEN v_signals := array_append(v_signals, 'shared_device'); END IF;

  RETURN jsonb_build_object(
    'matched', (v_ip_matches + v_phone_matches + v_email_matches + v_device_matches) > 0,
    'match_count', (v_ip_matches + v_phone_matches + v_email_matches + v_device_matches),
    'signals', to_jsonb(v_signals)
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_assert_stake_cap(
  p_club_id uuid,
  p_user_id uuid,
  p_table_id uuid
)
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

  IF NOT public.fn_ca_promo_is_limited(p_club_id, p_user_id) THEN
    RETURN;
  END IF;

  IF public.fn_ca_promo_locked_at(p_club_id, p_user_id, 'player_wallet', p_user_id) > 0
     OR public.fn_ca_promo_profit_locked_at(p_club_id, p_user_id, 'player_wallet', p_user_id) > 0 THEN
    RAISE EXCEPTION 'Promo Accounts Are Limited To Stakes Up To % Big Blind Until Play-Through Is Cleared Or Your Deposits Match Your Promo Chips.',
      trim(to_char(v_max_bb, 'FM999999999990.00'))
      USING ERRCODE = 'P0001', HINT = 'promo_only_stake_cap';
  END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_custody_on_ledger()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE uid uuid;dest text;dest_id uuid;debit jsonb;moved numeric:=0;
BEGIN
 IF NEW.amount<=0 OR NEW.club_id IS NULL OR COALESCE(NEW.status,'posted')<>'posted' THEN RETURN NULL; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.ca_promo_play_through_settings WHERE id AND enforced_from<=clock_timestamp()) THEN RETURN NULL; END IF;
 IF NEW.to_type='agent_wallet' AND (NEW.from_type='promo_wallet'
  OR (NEW.from_type='union_wallet' AND NEW.from_label='union_wallets.promo_wallet'))
  AND NEW.category NOT IN('settlement','reversal','refund','correction','adjustment') THEN
  PERFORM public.fn_ca_promo_play_through_record_grant(NEW.club_id,NEW.to_entity_id,NEW.amount,
   'agent_promo','chip_ledger:'||NEW.id,NEW.id,NEW.from_type,NEW.from_entity_id,NULL);
 END IF;
 IF NEW.from_type IN('player_wallet','agent_wallet') THEN
  uid:=NEW.from_entity_id;
  -- Own-wallet and cash-table admissions run at their original balance owner,
  -- which supplies exact source balance. Never guess it from this ledger hook.
  IF NEW.to_type='prize_liability' AND NEW.category IN('tournament_buyin','tournament_rebuy','rebuy','reentry','addon') THEN dest:='event';dest_id:=NEW.to_entity_id;
   -- Every tournament, spin, sit and go, rebuy and add-on charge passes here.
   IF NEW.from_type='player_wallet' THEN PERFORM public.fn_ca_promo_assert_entry_cap(NEW.club_id,uid,NEW.amount); END IF;
  END IF;
  IF dest IS NOT NULL THEN
   PERFORM public.fn_ca_promo_profit_prelock_source(NEW.club_id,uid,NEW.from_type,uid);
   -- 20261119175942: dest='event' delegates settle/state once to fn_ca_promo_fund_from_balance
   -- (and only when open-grant principal custody exists in the source wallet).
   IF dest<>'event' THEN
    PERFORM public.fn_ca_promo_play_through_settle(NEW.club_id,uid);
   END IF;
   IF dest='event' THEN
    debit:=NULLIF(current_setting('app.ca_promo_wallet_debit',true),'')::jsonb;
    IF debit->>'user_id' IS DISTINCT FROM uid::text OR debit->>'club_id' IS DISTINCT FROM NEW.club_id::text
     OR debit->>'category' IS DISTINCT FROM NEW.category OR debit->>'tournament_id' IS DISTINCT FROM NEW.to_entity_id::text
     OR (debit->>'amount')::numeric IS DISTINCT FROM NEW.amount
     OR COALESCE(NULLIF(debit->>'operation_key',''),NULLIF(debit->>'context_token','')) IS NULL THEN
     RAISE EXCEPTION 'original_tournament_promo_balance_required'; END IF;
    moved:=public.fn_ca_promo_fund_from_balance(NEW.id,(debit->>'balance_before')::numeric,dest,dest_id);
   ELSE
    moved:=public.fn_ca_promo_move_custody(NEW.club_id,uid,NEW.from_type,uid,dest,dest_id,NEW.amount);
   END IF;
   IF dest='event' THEN
    PERFORM public.fn_ca_promo_record_event_charge(NEW.id);
    PERFORM public.fn_ca_promo_capture_entry_funding(NEW.id,moved);
   END IF;
  END IF;
 ELSIF NEW.to_type='player_wallet' AND NEW.from_type IN('table_stack','prize_liability') THEN
  uid:=NEW.to_entity_id;
  dest:=CASE NEW.from_type WHEN 'table_stack' THEN 'table_stack' ELSE 'event' END;
  -- 20261119175941: tournament prize, bounty and refund credits (dest='event')
  -- never settle promo progress inside a payout; hourly sweep and live cash-out release.
  IF NEW.category='table_cashout' THEN
   PERFORM public.fn_ca_promo_profit_prelock_source(NEW.club_id,uid,'table_stack',NEW.from_entity_id);
   PERFORM public.fn_ca_promo_play_through_settle(NEW.club_id,uid);
  END IF;
  IF dest='event' THEN
   PERFORM public.fn_ca_promo_realize_event_principal(NEW.id);
   PERFORM public.fn_ca_promo_integrity_realize_event(NEW.id);
   IF NEW.category IN('refund','tournament_refund') THEN PERFORM public.fn_ca_promo_profit_realize_event(NEW.id,NULL,'player_wallet',NEW.to_entity_id);END IF;
   -- FREEROLL_WINNINGS_ARE_PROMO_CHIPS_20261219
   IF NEW.category IN('tournament_prize','bounty')
      AND public.fn_ca_promo_is_freeroll_tournament(COALESCE(NEW.from_entity_id,NEW.tournament_id)) THEN
    PERFORM public.fn_ca_promo_record_freeroll_winnings_grant(NEW.id,'player_wallet',NEW.to_entity_id,NEW.club_id,NEW.to_entity_id);
   END IF;
  ELSIF NEW.category='table_cashout' THEN
   PERFORM public.fn_ca_promo_profit_cashout(NEW.id);
   PERFORM public.fn_ca_promo_integrity_move(NEW.club_id,uid,'table_stack',NEW.from_entity_id,'player_wallet',uid,NEW.amount);
   PERFORM public.fn_ca_promo_move_custody(NEW.club_id,uid,dest,NEW.from_entity_id,'player_wallet',uid,NEW.amount);
  END IF;
 ELSIF NEW.to_type='player_wallet' AND NEW.from_type='leaderboard_round' AND NEW.category='leaderboard_payout' THEN
  -- PROMO_HARDENING_20261221
  PERFORM public.fn_ca_promo_record_leaderboard_winnings_grant(NEW.id,NEW.club_id,NEW.to_entity_id);
 END IF;
 RETURN NULL;
END $function$;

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
  v_part numeric := 0;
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

    -- #6: 10x lifetime cap on promo money. One cap for a person across every
    -- club and every linked account; his own deposits never count against it.
    IF v_max_mult > 0 AND public.fn_ca_promo_is_limited(p_club_id, p_player_id) THEN
      v_part := GREATEST(p_amount - public.fn_ca_promo_own_left(p_club_id, p_player_id), 0);
      IF v_part > 0 THEN
        SELECT k.cap, k.used INTO v_promo_cap, v_already_cashed FROM public.fn_ca_promo_cap_state(p_player_id) k;
        IF v_promo_cap > 0 AND v_already_cashed + v_part > v_promo_cap THEN
          RAISE EXCEPTION 'cashier_promo_only_max_cap'
            USING ERRCODE = '23514',
                  DETAIL = round(GREATEST(v_promo_cap - v_already_cashed, 0), 2)::text,
                  HINT = 'cashier_promo_only_max_cap';
        END IF;
      END IF;
    END IF;
  ELSIF p_action = 'approval' THEN
    -- #3 & #7: every Promo-Only cashout, clustered or not, needs Club Owner/Admin
    -- approval. The card names the cluster so the owner can judge it.
    IF v_is_promo_only THEN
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
      -- Any part of the request beyond his own deposits is promo money.
      IF public.fn_ca_promo_is_limited(NEW.club_id, NEW.player_id)
         AND NEW.amount > public.fn_ca_promo_own_left(NEW.club_id, NEW.player_id) THEN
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
    IF NEW.payout_opens_at IS NOT NULL
       AND COALESCE(public.fn_club_notice_role(NEW.club_id, COALESCE(auth.uid(), NEW.agent_id)), '')
           NOT IN ('owner', 'co_owner', 'admin') THEN
      RAISE EXCEPTION 'Promo-Only Cashouts Require Club Owner Or Admin Approval (Paid On The 15th Of Every Month).'
        USING ERRCODE = '42501', HINT = 'cashier_promo_only_owner_required';
    END IF;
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
    'is_promo_limited', v_is_promo_only OR r.payout_opens_at IS NOT NULL,
    'lifetime_rake', v_lifetime_rake,
    'promo_granted_total', v_promo_granted,
    'payout_schedule', CASE WHEN v_is_promo_only OR r.payout_opens_at IS NOT NULL THEN '15th_of_month' ELSE 'standard' END,
    'payout_opens_at', r.payout_opens_at,
    'cluster_matched', v_cluster_matched,
    'cluster_signals', COALESCE(v_cluster -> 'signals', '[]'::jsonb)
  );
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
  v_is_limited boolean := false;
  v_own_left numeric := 0;
  v_promo_max_cap numeric := NULL;
  v_promo_cashed_total numeric := 0;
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

  v_is_limited := public.fn_ca_promo_is_limited(p_club_id, v_me);
  IF v_is_limited THEN
    SELECT k.cap, k.used INTO v_promo_max_cap, v_promo_cashed_total
      FROM public.fn_ca_promo_cap_state(v_me) k;
    v_own_left := public.fn_ca_promo_own_left(p_club_id, v_me);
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
    'is_promo_limited', v_is_limited,
    'own_deposits_left', v_own_left,
    'account_created_at', v_profile_created_at,
    'account_age_eligible_at', v_account_age_eligible_at,
    'promo_only_max_cap', v_promo_max_cap,
    'promo_only_remaining_cap', CASE WHEN v_promo_max_cap IS NULL THEN NULL ELSE GREATEST(round(v_promo_max_cap - v_promo_cashed_total, 2), 0) + v_own_left END,
    'payout_schedule', CASE WHEN v_is_limited THEN '15th_of_month' ELSE 'standard' END,
    'payout_opens_at', CASE WHEN v_is_limited THEN public.fn_ca_promo_payout_opens_at(v_now) END,
    'items', v_items
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_only_heater_scan(p_limit integer DEFAULT 25)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_mult numeric;
  v_sent integer := 0;
  v_name text;
  r record;
BEGIN
  SELECT s.promo_only_heater_alert_multiplier INTO v_mult FROM public.ca_promo_only_policy s WHERE s.id;
  v_mult := COALESCE(v_mult, 10);

  FOR r IN
    WITH granted AS MATERIALIZED (
      SELECT g.club_id, g.user_id, sum(g.amount) AS promo
        FROM public.ca_promo_play_through_grants g
        JOIN public.profiles p ON p.id = g.user_id
       WHERE NOT COALESCE(p.is_horse, false)
       GROUP BY g.club_id, g.user_id
    ), held AS MATERIALIZED (
      SELECT x.club_id, x.user_id, x.promo,
             COALESCE(m.chip_balance, 0) + COALESCE((
               SELECT sum(ts.stack) FROM public.table_seats ts
                 JOIN public.tables t ON t.id = ts.table_id
                WHERE ts.user_id = x.user_id AND ts.club_id = x.club_id
                  AND ts.left_at IS NULL AND t.tournament_id IS NULL), 0) AS chips
        FROM granted x
        JOIN public.club_members m ON m.club_id = x.club_id AND m.user_id = x.user_id
    ), hot AS MATERIALIZED (
      SELECT h.* FROM held h WHERE h.chips >= GREATEST(h.promo * v_mult, 100)
    )
    SELECT h.club_id, h.user_id, h.promo, h.chips, c.owner_id,
           COALESCE(NULLIF(btrim(c.name), ''), 'Club') AS club_name
      FROM hot h
      JOIN public.clubs c ON c.id = h.club_id
     WHERE c.owner_id IS NOT NULL
       AND public.fn_ca_promo_is_limited(h.club_id, h.user_id)
       AND NOT EXISTS (
         SELECT 1 FROM public.notifications n
          WHERE n.user_id = c.owner_id
            AND n.type = 'promo_heater_alert'
            AND n.data ->> 'player_id' = h.user_id::text
            AND n.data ->> 'club_id' = h.club_id::text
            -- Once, then again only when the run has doubled since the last one.
            AND h.chips < 2 * COALESCE((n.data ->> 'balance')::numeric, h.chips))
     ORDER BY h.chips DESC
     LIMIT LEAST(GREATEST(COALESCE(p_limit, 25), 1), 100)
  LOOP
    v_name := public.fn_notify_display_name(r.user_id);
    INSERT INTO public.notifications (user_id, type, title, message, link, action_url, data)
    VALUES (
      r.owner_id,
      'promo_heater_alert',
      'Promo-Only Heater: ' || v_name,
      v_name || ' (' || trim(to_char(public.fn_ca_promo_own_deposits(r.club_id, r.user_id), 'FM999,999,990.00')) || ' Deposited) Has ' || trim(to_char(r.chips, 'FM999,999,990.00')) || ' Chips In '
        || r.club_name || ' From ' || trim(to_char(r.promo, 'FM999,999,990.00')) || ' Promo Chips.',
      '/hub/club-arena/club/' || r.club_id::text,
      '/hub/club-arena/club/' || r.club_id::text,
      jsonb_build_object('club_id', r.club_id, 'player_id', r.user_id,
                         'balance', round(r.chips, 2), 'promo_granted', round(r.promo, 2))
    );
    v_sent := v_sent + 1;
  END LOOP;
  RETURN v_sent;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_promo_assert_stake_cap(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_assert_stake_cap(uuid, uuid, uuid) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_cashout_eligibility_guard(text, uuid, uuid, uuid, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_cashout_eligibility_guard(text, uuid, uuid, uuid, numeric) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_only_heater_scan(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_only_heater_scan(integer) TO service_role;
REVOKE ALL ON FUNCTION public.fn_notice_cashout_card(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_notice_cashout_card(uuid, uuid) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_my_cashout_timeline(uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_my_cashout_timeline(uuid, integer) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_cashout_requests_trigger() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_cashout_requests_trigger() TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_cluster_matches(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_cluster_matches(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_is_promo_only_player(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_is_promo_only_player(uuid, uuid) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_custody_on_ledger() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_ca_promo_own_deposits(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_own_deposits(uuid, uuid) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_deposited_before_rule(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_deposited_before_rule(uuid, uuid) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_is_limited(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_is_limited(uuid, uuid) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_own_left(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_own_left(uuid, uuid) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_linked_accounts(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_linked_accounts(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_cap_state(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_cap_state(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_assert_entry_cap(uuid, uuid, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_assert_entry_cap(uuid, uuid, numeric) TO service_role;

-- @probe-for: public.fn_ca_promo_cap_state
DO $probe$
BEGIN
  PERFORM * FROM public.fn_ca_promo_cap_state('00000000-0000-0000-0000-000000000000');
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.fn_ca_promo_linked_accounts
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_linked_accounts('00000000-0000-0000-0000-000000000000');
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.fn_ca_promo_cluster_matches
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_cluster_matches('00000000-0000-0000-0000-000000000000');
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.fn_ca_promo_own_left
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_own_left('00000000-0000-0000-0000-000000000000','00000000-0000-0000-0000-000000000000');
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.fn_ca_promo_own_deposits
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_own_deposits('00000000-0000-0000-0000-000000000000','00000000-0000-0000-0000-000000000000');
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.fn_ca_promo_deposited_before_rule
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_deposited_before_rule('00000000-0000-0000-0000-000000000000','00000000-0000-0000-0000-000000000000');
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.fn_ca_promo_is_limited
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_is_limited('00000000-0000-0000-0000-000000000000','00000000-0000-0000-0000-000000000000');
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.fn_ca_is_promo_only_player
DO $probe$
BEGIN
  PERFORM public.fn_ca_is_promo_only_player('00000000-0000-0000-0000-000000000000','00000000-0000-0000-0000-000000000000');
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.fn_ca_promo_assert_entry_cap
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_assert_entry_cap('00000000-0000-0000-0000-000000000000','00000000-0000-0000-0000-000000000000',1000);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.fn_ca_promo_assert_stake_cap
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_assert_stake_cap('00000000-0000-0000-0000-000000000000','00000000-0000-0000-0000-000000000000','00000000-0000-0000-0000-000000000000');
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.fn_ca_promo_cashout_eligibility_guard
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_cashout_eligibility_guard('hold','00000000-0000-0000-0000-000000000000','00000000-0000-0000-0000-000000000000','00000000-0000-0000-0000-000000000000',50);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.fn_notice_cashout_card
DO $probe$
BEGIN
  PERFORM public.fn_notice_cashout_card('00000000-0000-0000-0000-000000000000','00000000-0000-0000-0000-000000000000');
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.fn_ca_my_cashout_timeline
DO $probe$
BEGIN
  PERFORM public.fn_ca_my_cashout_timeline('00000000-0000-0000-0000-000000000000',1);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.fn_ca_promo_only_heater_scan
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_only_heater_scan(1);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-exempt: public.fn_ca_promo_custody_on_ledger is a ledger trigger; tests/promo-limits-follow-real-deposits.law.test.ts proves its entry check
-- @probe-exempt: public.fn_ca_promo_cashout_requests_trigger is a trigger; the two promo cashout laws run it on real requests

COMMIT;
