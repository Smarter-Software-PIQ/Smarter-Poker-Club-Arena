-- A Promo-Only player was held to small cash tables, but could put a whole promo
-- into one large tournament, spin or sit and go. The 10x cashout limit was kept
-- per club and per account, so a second club or a second account started it again,
-- and the shared-device signal compared an id minted per account, so it had never
-- matched anyone.
--
-- Now: entries stop at 50 chips while a promo is locked, and one person has one
-- 10x limit across his clubs and linked accounts. Who counts as Promo-Only is
-- fn_ca_is_promo_only_player and nothing else.
--
-- @replaces-md5: public.fn_ca_promo_custody_on_ledger()=486c94bf096da9c7a1cb2e9c7922f37d
-- @replaces-md5: public.fn_ca_promo_cashout_eligibility_guard(text,uuid,uuid,uuid,numeric)=a9365e8c96f714ba5a217a78086bef54
-- @replaces-md5: public.fn_ca_my_cashout_timeline(uuid,integer)=3da06131798ca6090928d31a47cf2778
-- @replaces-md5: public.fn_cashier_player_cashout_verification(uuid,uuid)=2a6b1a07f3ad52be7a93a7b63c95dca6
-- @replaces-md5: public.fn_ca_promo_cluster_matches(uuid)=34859a57a56f2c85d8f4fa340356d176
-- @live-proof: to_regprocedure('public.fn_ca_promo_cap_state(uuid)') IS NOT NULL AND position('fn_ca_promo_assert_entry_cap' in (SELECT prosrc FROM pg_proc WHERE oid = to_regprocedure('public.fn_ca_promo_custody_on_ledger()'))) > 0

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

ALTER TABLE public.ca_promo_only_policy
  ADD COLUMN IF NOT EXISTS promo_max_tournament_entry numeric NOT NULL DEFAULT 50
    CHECK (promo_max_tournament_entry >= 0);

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

-- One limit for one person: 10x the promo chips of his largest club, shared by
-- every club and linked account that is still Promo-Only.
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
         round(COALESCE((SELECT sum(cr.amount) FROM held h
                           JOIN public.cashout_requests cr ON cr.club_id = h.club_id AND cr.player_id = h.user_id
                          WHERE cr.status IN ('approved', 'completed', 'pending')), 0), 2);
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
     AND public.fn_ca_is_promo_only_player(p_club_id, p_user_id) THEN
    RAISE EXCEPTION 'Promo-Only Accounts Are Limited To Entries Up To % Chips Until Play-Through Is Cleared Or You Deposit % Chips Or More.',
      regexp_replace(trim(to_char(v_max, 'FM999999999990.00')), '\.00$', ''),
      (SELECT trim(to_char(p.promo_only_min_deposit, 'FM999999999990')) FROM public.ca_promo_only_policy p WHERE p.id)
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
 -- DEPOSIT_NOTICE_20261224: last, and a bad notice never fails the send it is about.
 IF NEW.to_type='player_wallet' AND NEW.category IN('agent_send','club_bank_send') AND NEW.from_entity_id IS DISTINCT FROM NEW.to_entity_id THEN
  PERFORM public.fn_ca_promo_deposit_notice(NEW.id);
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
    IF v_is_promo_only AND v_max_mult > 0 THEN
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
    'promo_cap_remaining', CASE WHEN v_is_promo_only THEN GREATEST((SELECT k.cap - k.used FROM public.fn_ca_promo_cap_state(p_player_id) k), 0) END,
    'payout_opens_at', COALESCE(
      (SELECT cr.payout_opens_at FROM public.cashout_requests cr
        WHERE cr.club_id = p_club_id AND cr.player_id = p_player_id AND cr.status = 'pending' LIMIT 1),
      CASE WHEN v_is_promo_only THEN public.fn_ca_promo_payout_opens_at(clock_timestamp()) END),
    'cluster_matched', COALESCE((v_cluster ->> 'matched')::boolean, false),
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

  -- One limit for one person, across his clubs and linked accounts.
  IF v_is_promo_only AND v_max_mult > 0 THEN
    SELECT k.cap, k.used INTO v_promo_max_cap, v_promo_cashed_total
      FROM public.fn_ca_promo_cap_state(v_me) k;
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
    'items', v_items
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_promo_cashout_eligibility_guard(text, uuid, uuid, uuid, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_cashout_eligibility_guard(text, uuid, uuid, uuid, numeric) TO service_role;
REVOKE ALL ON FUNCTION public.fn_cashier_player_cashout_verification(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cashier_player_cashout_verification(uuid, uuid) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_ca_my_cashout_timeline(uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_my_cashout_timeline(uuid, integer) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_cluster_matches(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_cluster_matches(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_custody_on_ledger() FROM PUBLIC, anon, authenticated;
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
-- @probe-for: public.fn_ca_promo_assert_entry_cap
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_assert_entry_cap('00000000-0000-0000-0000-000000000000','00000000-0000-0000-0000-000000000000',1000);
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
-- @probe-for: public.fn_ca_my_cashout_timeline
DO $probe$
BEGIN
  PERFORM public.fn_ca_my_cashout_timeline('00000000-0000-0000-0000-000000000000',1);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.fn_cashier_player_cashout_verification
DO $probe$
BEGIN
  PERFORM public.fn_cashier_player_cashout_verification('00000000-0000-0000-0000-000000000000','00000000-0000-0000-0000-000000000000');
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-exempt: public.fn_ca_promo_custody_on_ledger is a ledger trigger; tests/one-person-has-one-promo-limit.law.test.ts enters real tournaments through it

COMMIT;
