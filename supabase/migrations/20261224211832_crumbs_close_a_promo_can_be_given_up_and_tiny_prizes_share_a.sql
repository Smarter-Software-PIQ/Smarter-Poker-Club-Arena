-- A promo lost down to 0.05 kept its whole 4x bill and followed the player until
-- it expired; one chip or less left of a mostly lost promo now goes back to its
-- fund within the hour. A player who only wants his own chips can give a promo
-- up. Game prizes under one chip join one promo a day per fund, not one each.
-- @replaces-md5: public.fn_ca_promo_expire_inactive_profits(integer)=c28f8324d89c3a113ca8532c65376ef9
-- @replaces-md5: public.fn_ca_promo_expire_principal(integer)=dda3e7e22f5886ed6b43b911c51e70d8
-- @replaces-md5: public.fn_ca_promo_play_through_on_ledger()=76d3fa3c8e718637d6599866dd978c74
-- @replaces-md5: public.fn_ca_promo_untracked_leak_check(timestamp with time zone)=e481685a7d94aa681b9e445424e4b924
-- @replaces-md5: public.fn_ca_promo_grant_notice()=c646791f101c4f1679559f96ef9af438
-- @replaces-md5: public.fn_ca_promo_plinko_notice(uuid,text)=22ae19bcd433ab477d5b1c242734460e
-- @live-proof: to_regclass('public.ca_promo_daily_prizes') IS NOT NULL AND to_regprocedure('public.fn_ca_give_up_promo(uuid)') IS NOT NULL AND position('CRUMBS_20261224' in pg_get_functiondef('public.fn_ca_promo_expire_principal(integer)'::regprocedure)) > 0
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

-- Locked winnings go back to the promo fund that paid for them. One owner for
-- the idle expiry and for a player who gives a promo up. The caller already
-- holds the funds and the wallet, in that order.
CREATE FUNCTION public.fn_ca_promo_return_locked_winnings(p_club uuid, p_user uuid, p_key text, p_note text)
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_total numeric := 0;
  v_amount numeric;
  v_balance numeric;
  v_member_after numeric;
  v_fund_after numeric;
  v_kind text;
  v_label text;
  v_fund uuid;
  v_key text;
  v_ledger uuid;
  v_saved jsonb;
  v_context jsonb;
  v_name text;
  r record;
BEGIN
  SELECT m.chip_balance INTO v_balance FROM public.club_members m
   WHERE m.club_id = p_club AND m.user_id = p_user FOR UPDATE;
  FOR r IN
    SELECT c.grant_id, c.entity_id, c.amount, g.funded_from_type, g.funded_from_id, g.club_id
      FROM public.ca_promo_profit_custody c
      JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id AND w.unlocked_at IS NULL
      JOIN public.ca_promo_play_through_grants g ON g.id = c.grant_id
     WHERE c.club_id = p_club AND c.user_id = p_user
       AND c.kind = 'player_wallet' AND c.entity_id = p_user AND c.amount > 0
       AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = c.grant_id)
     ORDER BY g.granted_at, c.grant_id
  LOOP
    v_amount := r.amount;
    IF v_balance IS NULL OR v_balance < v_amount THEN
      RAISE EXCEPTION 'promo_profit_exceeds_wallet' USING ERRCODE = '23514';
    END IF;
    v_fund := r.funded_from_id;
    IF r.funded_from_type = 'union_wallet' THEN
      v_kind := 'union_wallet'; v_label := 'union_wallets.promo_wallet';
      SELECT u.union_id INTO v_fund FROM public.union_wallets u
       WHERE u.union_id = r.funded_from_id OR u.id = r.funded_from_id LIMIT 1;
    ELSIF r.funded_from_type = 'promo_wallet' AND EXISTS (SELECT 1 FROM public.clubs WHERE id = v_fund) THEN
      v_kind := 'promo_wallet'; v_label := 'clubs.promo_balance';
    ELSIF r.funded_from_type = 'promo_wallet' THEN
      v_kind := 'promo_wallet'; v_label := 'agents.promo_wallet_balance';
    ELSE
      RAISE EXCEPTION 'promo_return_original_fund_type_unproven' USING ERRCODE = '23514';
    END IF;
    v_key := p_key || ':' || r.grant_id::text || ':' || gen_random_uuid()::text;

    v_saved := public.fn_ca_ledger_declaration_save(ARRAY['clubs', 'agents', 'club_members', 'union_wallets']);
    SELECT jsonb_object_agg(k, COALESCE(current_setting(k, true), '')) INTO v_context
      FROM unnest(ARRAY['app.ledger_idempotency_key', 'app.ledger_tournament', 'app.ledger_tournament_id',
                        'app.ledger_hand_id', 'app.ledger_settlement', 'app.ledger_correlation']) AS ctx(k);
    FOR v_name IN SELECT jsonb_object_keys(v_context) LOOP
      PERFORM set_config(v_name, '', true);
    END LOOP;
    PERFORM public.fn_ca_declare_ledger('reversal', v_kind, v_fund, NULL, v_key,
      ARRAY['clubs', 'agents', 'club_members', 'union_wallets']);
    PERFORM set_config('app.ledger_counterparty_label', v_label, true);

    UPDATE public.club_members SET chip_balance = chip_balance - v_amount, updated_at = now()
     WHERE club_id = p_club AND user_id = p_user RETURNING chip_balance INTO v_member_after;
    v_fund_after := NULL;
    IF v_label = 'union_wallets.promo_wallet' THEN
      UPDATE public.union_wallets SET promo_wallet = promo_wallet + v_amount, updated_at = now()
       WHERE union_id = v_fund RETURNING promo_wallet INTO v_fund_after;
    ELSIF v_label = 'clubs.promo_balance' THEN
      UPDATE public.clubs SET promo_balance = promo_balance + v_amount, updated_at = now()
       WHERE id = v_fund RETURNING promo_balance INTO v_fund_after;
    ELSE
      UPDATE public.agents SET promo_wallet_balance = promo_wallet_balance + v_amount, updated_at = now()
       WHERE club_id = r.club_id AND user_id = v_fund RETURNING promo_wallet_balance INTO v_fund_after;
    END IF;
    IF v_member_after IS NULL OR v_fund_after IS NULL OR v_member_after <> v_balance - v_amount THEN
      RAISE EXCEPTION 'promo_profit_return_landed_nowhere' USING ERRCODE = '23514';
    END IF;
    v_balance := v_member_after;
    PERFORM public.fn_ca_promo_profit_move_grant(r.grant_id, p_club, p_user, 'player_wallet', p_user,
      NULL, NULL, v_amount, NULL, NULL);
    INSERT INTO public.chip_ledger (performed_by, from_type, from_entity_id, to_type, to_entity_id,
      from_label, to_label, amount, category, club_id, description, idempotency_key)
    VALUES (COALESCE(auth.uid(), '2d1cd6c3-5700-4af9-a271-d4863fdab20d'::uuid), 'player_wallet', p_user, v_kind, v_fund,
      'club_members.chip_balance', v_label, v_amount, 'reversal', p_club,
      p_note, v_key)
    RETURNING id INTO v_ledger;
    PERFORM public.fn_ca_ledger_declaration_restore(v_saved);
    FOR v_name IN SELECT jsonb_object_keys(v_context) LOOP
      PERFORM set_config(v_name, v_context ->> v_name, true);
    END LOOP;
    INSERT INTO public.chip_transactions (club_id, from_user_id, amount, transaction_type, notes, metadata, balance_after)
    VALUES (p_club, p_user, v_amount, 'promo_reversal',
      p_note,
      jsonb_build_object('grant_id', r.grant_id, 'reason', p_key, 'ledger_id', v_ledger,
        'funded_from_type', v_kind, 'funded_from_id', v_fund), v_member_after);
    IF v_kind = 'union_wallet' THEN
      INSERT INTO public.union_wallet_transactions (union_id, club_id, wallet, direction, amount, balance_after, tx_type, notes)
      VALUES (v_fund, p_club, 'promo_wallet', 'credit', v_amount, v_fund_after, 'promo_reversal',
        p_note);
    END IF;
    v_total := v_total + v_amount;
  END LOOP;
  RETURN v_total;
END;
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

-- A player who only wants his own chips can hand a promo back: the promo chips
-- still locked and the winnings locked behind them return to their fund, the fee
-- bill ends, and his own chips and every quarter already unlocked stay his.
CREATE FUNCTION public.fn_ca_give_up_promo(p_club_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET lock_timeout TO '3s'
AS $function$
DECLARE
  v_me uuid := auth.uid();
  v_ids uuid[];
  v_promo numeric := 0;
  v_winnings numeric := 0;
  r record;
BEGIN
  IF v_me IS NULL OR NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;
  IF public.fn_platform_frozen() THEN
    RETURN jsonb_build_object('success', false, 'code', 'maintenance', 'error', 'Games Are In Maintenance. Try Again In A Few Minutes.');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.club_members m WHERE m.club_id = p_club_id AND m.user_id = v_me) THEN
    RETURN jsonb_build_object('success', false, 'code', 'not_a_member', 'error', 'Not A Member Of This Club');
  END IF;
  IF EXISTS (SELECT 1 FROM public.cashout_requests q WHERE q.club_id = p_club_id AND q.player_id = v_me AND q.status = 'pending') THEN
    RETURN jsonb_build_object('success', false, 'code', 'cashout_pending', 'error', 'Wait For Your Cashout Request To Finish First.');
  END IF;
  IF NOT pg_try_advisory_xact_lock(hashtextextended('agent-agreement:' || p_club_id::text, 0))
     OR NOT pg_try_advisory_xact_lock(hashtextextended('cashier-hierarchy:' || p_club_id::text, 0)) THEN
    RETURN jsonb_build_object('success', false, 'code', 'busy', 'error', 'The Cashier Is Busy. Try Again In A Moment.');
  END IF;
  SELECT array_agg(DISTINCT g.id) INTO v_ids FROM public.ca_promo_play_through_grants g
   WHERE g.club_id = p_club_id AND g.user_id = v_me
     AND (g.closed_at IS NULL OR EXISTS (
       SELECT 1 FROM public.ca_promo_profit_custody c JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id
        WHERE c.grant_id = g.id AND c.amount > 0 AND w.unlocked_at IS NULL));
  IF v_ids IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'nothing_locked', 'error', 'You Have No Locked Promo Chips Here.');
  END IF;
  PERFORM public.fn_ca_promo_lock_grant_funds(v_ids);
  PERFORM 1 FROM public.club_members m WHERE m.club_id = p_club_id AND m.user_id = v_me FOR UPDATE;
  PERFORM public.fn_ca_promo_profit_prelock_source(p_club_id, v_me, 'player_wallet', v_me);
  -- Whatever the fees already paid for is his before anything goes back.
  PERFORM set_config('app.ca_promo_fee_state', 'live', true);
  PERFORM public.fn_ca_promo_play_through_settle(p_club_id, v_me);
  PERFORM public.fn_ca_promo_profit_settle(p_club_id, v_me);
  IF EXISTS (SELECT 1 FROM public.ca_promo_principal_custody c JOIN public.ca_promo_play_through_grants g ON g.id = c.grant_id
              WHERE g.club_id = p_club_id AND g.user_id = v_me AND g.closed_at IS NULL AND c.amount > 0
                AND c.kind NOT IN ('player_wallet', 'agent_wallet'))
     OR EXISTS (SELECT 1 FROM public.ca_promo_profit_custody c JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id
                 WHERE c.club_id = p_club_id AND c.user_id = v_me AND c.amount > 0 AND w.unlocked_at IS NULL
                   AND c.kind <> 'player_wallet') THEN
    RAISE EXCEPTION 'Leave Your Games First. Some Promo Chips Are Still In Play.' USING ERRCODE = 'P0001', HINT = 'promo_in_play';
  END IF;
  -- Winnings first, then newest promo to oldest: fees part paid toward one
  -- promo never move to another while they are being handed back.
  v_winnings := public.fn_ca_promo_return_locked_winnings(p_club_id, v_me, 'given_up', 'Promo Given Up By The Player');
  FOR r IN
    SELECT g.id, c.kind, g.remaining FROM public.ca_promo_play_through_grants g
      JOIN public.ca_promo_principal_custody c ON c.grant_id = g.id
     WHERE g.id = ANY (v_ids) AND g.closed_at IS NULL AND c.amount > 0
     ORDER BY g.granted_at DESC, g.id DESC, c.kind
  LOOP
    v_promo := v_promo + public.fn_ca_promo_return_principal(r.id, r.kind, 'returned', NULL, 'give_up:' || r.kind || ':' || r.remaining::text);
  END LOOP;
  RETURN jsonb_build_object('success', true, 'promo_returned', v_promo, 'winnings_returned', v_winnings)
         || public.fn_ca_promo_play_through_summary(p_club_id, v_me);
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_expire_principal(p_limit integer DEFAULT 100)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- PROMO_HARDENING_20261221 / PROMO_P2_20261221
  r               record;
  n               integer := 0;
  amount_returned numeric := 0;
  reminders_sent  integer := 0;
  dust_closed     integer := 0;
  horse_purged    integer := 0;
  leak_audit      jsonb := '{}'::jsonb;
  heater_alerts   integer := 0;
  profit_expiry   jsonb := '{}'::jsonb;
  scope_club      uuid;
  grants          uuid[];
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'service_role_required' USING ERRCODE = '42501';
  END IF;
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 100 THEN
    RAISE EXCEPTION 'invalid_promo_expiry_batch';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.ca_promo_play_through_settings WHERE id AND enforced_from <= clock_timestamp()) THEN
    RETURN jsonb_build_object('enabled', false, 'wallets', 0, 'returned', 0, 'reminders', 0, 'dust_closed', 0, 'horse_purged', 0);
  END IF;
  IF NOT pg_try_advisory_xact_lock(hashtextextended('promo-principal-product-expiry', 0)) THEN
    RETURN jsonb_build_object('enabled', true, 'already_running', true);
  END IF;
  IF public.fn_platform_frozen() THEN
    RETURN jsonb_build_object('enabled', true, 'frozen', true);
  END IF;

  reminders_sent := public.fn_ca_promo_send_expiry_reminders(p_limit);
  dust_closed := public.fn_ca_promo_close_busted_dust_grants(p_limit);

  -- Bounded horse notification retention & hourly zero-leak watchdog ride the
  -- existing 15-minute promo-principal-product-expiry cron without adding new
  -- pg_cron slots (preserving docs/attestation/cron-roster.tsv).
  BEGIN
    horse_purged := public.fn_ca_purge_horse_notifications(1500);
  EXCEPTION WHEN OTHERS THEN
    horse_purged := 0;
  END;

  IF NOT EXISTS (
    SELECT 1 FROM public.ca_promo_leak_audit_runs lar
     WHERE lar.checked_at >= clock_timestamp() - interval '55 minutes'
  ) THEN
    BEGIN
      leak_audit := public.fn_ca_promo_run_scheduled_leak_audit(2);
    EXCEPTION WHEN OTHERS THEN
      leak_audit := jsonb_build_object('error', left(SQLERRM, 200));
    END;
  END IF;

  -- NEW: tell the owner about a Promo-Only run at 10x (#8).
  BEGIN
    heater_alerts := public.fn_ca_promo_only_heater_scan(25);
  EXCEPTION WHEN OTHERS THEN
    heater_alerts := -1;
    RAISE WARNING 'promo_only_heater_scan_failed: % %', SQLSTATE, SQLERRM;
  END;

  -- NEW: return one idle Promo-Only player's locked winnings (#9). It takes one
  -- club's money locks, so this tick then stops; principal expiry of another
  -- club waits for the next one and the lock order stays the same.
  BEGIN
    profit_expiry := public.fn_ca_promo_expire_inactive_profits(1);
  EXCEPTION WHEN OTHERS THEN
    profit_expiry := jsonb_build_object('error', left(SQLERRM, 200));
    RAISE WARNING 'promo_profit_inactive_expiry_failed: % %', SQLSTATE, SQLERRM;
  END;
  IF profit_expiry ? 'club_id' THEN
    RETURN jsonb_build_object('enabled', true, 'wallets', 0, 'returned', 0, 'reminders', reminders_sent,
      'dust_closed', dust_closed, 'horse_purged', horse_purged, 'leak_audit', leak_audit,
      'heater_alerts', heater_alerts, 'profit_expiry', profit_expiry);
  END IF;

  SELECT g.club_id INTO scope_club
    FROM public.ca_promo_play_through_grants g
   WHERE g.closed_at IS NULL
     AND (g.expires_at <= clock_timestamp()
       -- CRUMBS_20261224: a promo all but lost never keeps its whole fee bill.
       OR (g.remaining <= 1 AND g.granted_at <= clock_timestamp() - interval '1 hour'
            AND g.amount - g.remaining - COALESCE((SELECT sum(u.chips) FROM public.ca_promo_unlock_receipts u WHERE u.grant_id = g.id), 0) >= g.amount * 0.75
            AND NOT EXISTS (SELECT 1 FROM public.ca_promo_principal_custody x WHERE x.grant_id = g.id AND x.amount > 0 AND x.kind NOT IN ('player_wallet', 'agent_wallet'))))
     AND EXISTS (
       SELECT 1 FROM public.ca_promo_principal_custody c
        WHERE c.grant_id = g.id AND c.amount > 0 AND c.kind IN ('player_wallet', 'agent_wallet')
     )
   ORDER BY g.expires_at, g.id
   LIMIT 1;

  IF scope_club IS NULL THEN
    RETURN jsonb_build_object(
      'enabled', true,
      'wallets', 0,
      'returned', 0,
      'reminders', reminders_sent,
      'dust_closed', dust_closed,
      'horse_purged', horse_purged,
      'leak_audit', leak_audit,
      'heater_alerts', heater_alerts,
      'profit_expiry', profit_expiry
    );
  END IF;

  -- One club per bounded transaction keeps the existing financial lock order.
  IF NOT pg_try_advisory_xact_lock(hashtextextended('agent-agreement:' || scope_club::text, 0))
     OR NOT pg_try_advisory_xact_lock(hashtextextended('cashier-hierarchy:' || scope_club::text, 0)) THEN
    RAISE EXCEPTION 'promo_cashier_lane_busy' USING ERRCODE = '55P03';
  END IF;

  SELECT array_agg(id) INTO grants
    FROM (
      SELECT g.id
        FROM public.ca_promo_play_through_grants g
       WHERE g.club_id = scope_club
         AND g.closed_at IS NULL
         AND (g.expires_at <= clock_timestamp()
           OR (g.remaining <= 1 AND g.granted_at <= clock_timestamp() - interval '1 hour'
            AND g.amount - g.remaining - COALESCE((SELECT sum(u.chips) FROM public.ca_promo_unlock_receipts u WHERE u.grant_id = g.id), 0) >= g.amount * 0.75
            AND NOT EXISTS (SELECT 1 FROM public.ca_promo_principal_custody x WHERE x.grant_id = g.id AND x.amount > 0 AND x.kind NOT IN ('player_wallet', 'agent_wallet'))))
         AND EXISTS (
           SELECT 1 FROM public.ca_promo_principal_custody c
            WHERE c.grant_id = g.id AND c.amount > 0 AND c.kind IN ('player_wallet', 'agent_wallet')
         )
       ORDER BY g.expires_at, g.id
       LIMIT p_limit
    ) selected;

  PERFORM public.fn_ca_promo_lock_grant_funds(COALESCE(grants, ARRAY[]::uuid[]));

  FOR r IN
    SELECT g.id, g.club_id, g.user_id, g.remaining, c.kind, g.expires_at <= clock_timestamp() AS expired
      FROM public.ca_promo_play_through_grants g
      JOIN public.ca_promo_principal_custody c ON c.grant_id = g.id
     WHERE g.id = ANY(grants)
       AND g.closed_at IS NULL
       AND c.amount > 0
       AND c.kind IN ('player_wallet', 'agent_wallet')
     ORDER BY g.user_id, g.granted_at, g.id, c.kind
  LOOP
    PERFORM public.fn_ca_promo_play_through_settle(r.club_id, r.user_id);
    amount_returned := amount_returned + public.fn_ca_promo_return_principal(
      r.id, r.kind, CASE WHEN r.expired THEN 'expired' ELSE 'returned' END, NULL,
      CASE WHEN r.expired THEN 'expiry:' ELSE 'crumb:' END || r.kind || ':' || r.remaining::text
    );
    n := n + 1;
  END LOOP;

  RETURN jsonb_build_object(
    'enabled', true,
    'wallets', n,
    'returned', amount_returned,
    'reminders', reminders_sent,
    'dust_closed', dust_closed,
    'horse_purged', horse_purged,
    'leak_audit', leak_audit,
    'heater_alerts', heater_alerts,
    'profit_expiry', profit_expiry
  );
END $function$;

-- Game prizes under one chip (wheel, Plinko, Crash, Mines, Crossing) join one
-- promo a day instead of opening one each: one fee bill, one expiry.
CREATE TABLE public.ca_promo_daily_prizes (
  ledger_id uuid PRIMARY KEY,
  grant_id uuid NOT NULL,
  amount numeric NOT NULL CHECK (amount > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE public.ca_promo_daily_prizes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.ca_promo_daily_prizes FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.ca_promo_daily_prizes TO service_role;

CREATE FUNCTION public.fn_ca_promo_add_daily_prize(p_ledger uuid)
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

CREATE OR REPLACE FUNCTION public.fn_ca_promo_play_through_on_ledger()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- SIGNUP_AND_CHALLENGE_BONUS_EXEMPT_20261203
  -- SIGNUP_CHIPS_ARE_PROMO_CHIPS_20261217: only the 2,500 bankroll-challenge bonus is
  -- exempt now. The 25 VIP signup chips are promo chips with play-through (Dan).
  -- fn_promo_disburse writes its op id to chip_ledger.correlation_id.
  v_op text := COALESCE(NEW.correlation_id::text, NEW.metadata ->> 'op_id',
                        NULLIF(current_setting('app.ledger_correlation', true), ''));
BEGIN
  IF v_op IS NOT NULL AND NEW.to_entity_id IS NOT NULL
     AND v_op = md5('bankroll-challenge-bonus:' || NEW.to_entity_id::text)::uuid::text THEN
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

CREATE OR REPLACE FUNCTION public.fn_ca_promo_untracked_leak_check(p_since timestamp with time zone DEFAULT (clock_timestamp() - '24:00:00'::interval))
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- PROMO_HARDENING_20261221
  v_since      timestamptz := COALESCE(p_since, clock_timestamp() - interval '24 hours');
  v_leaks      jsonb := '[]'::jsonb;
  v_leak_count integer := 0;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'service_role_required' USING ERRCODE = '42501';
  END IF;

  WITH candidate_credits AS (
    SELECT l.id AS ledger_id,
           l.created_at,
           l.club_id,
           l.to_entity_id AS user_id,
           l.from_type,
           l.category,
           l.amount,
           CASE
             WHEN l.from_type = 'leaderboard_round' AND l.category = 'leaderboard_payout' THEN 'leaderboard_payout'
             WHEN l.from_type = 'prize_liability' AND l.category IN ('tournament_prize', 'bounty')
                  AND public.fn_ca_promo_is_freeroll_tournament(COALESCE(l.from_entity_id, l.tournament_id))
               THEN 'freeroll_winnings'
             WHEN l.from_type = 'promo_wallet'
                  OR (l.from_type = 'union_wallet' AND l.from_label = 'union_wallets.promo_wallet')
               THEN 'direct_promo_wallet'
             ELSE NULL
           END AS leak_source
      FROM public.chip_ledger l
     WHERE l.created_at >= v_since
       AND l.to_type = 'player_wallet'
       AND l.amount > 0
       AND COALESCE(l.status, 'posted') = 'posted'
       AND l.category NOT IN ('settlement', 'reversal', 'refund', 'tournament_refund', 'correction', 'adjustment')
  ),
  untracked AS (
    SELECT c.ledger_id, c.created_at, c.club_id, c.user_id, c.from_type, c.category, c.amount, c.leak_source
      FROM candidate_credits c
     WHERE c.leak_source IS NOT NULL
       AND NOT EXISTS (
         SELECT 1 FROM public.ca_promo_play_through_grants g WHERE g.source_ledger_id = c.ledger_id
       )
       AND NOT EXISTS (
         SELECT 1 FROM public.ca_promo_daily_prizes d WHERE d.ledger_id = c.ledger_id
       )
       AND NOT EXISTS (
         SELECT 1 FROM public.ca_promo_freeroll_payout_receipts r WHERE r.ledger_id = c.ledger_id
       )
       AND NOT (
         c.leak_source = 'freeroll_winnings'
         AND (
           COALESCE((SELECT r.principal FROM public.ca_promo_event_realization_receipts r WHERE r.ledger_id = c.ledger_id), 0)
           + COALESCE((SELECT w.returned FROM public.ca_promo_profit_event_winnings_receipts w WHERE w.ledger_id = c.ledger_id), 0)
           + COALESCE((SELECT i.principal FROM public.ca_promo_integrity_event_receipts i WHERE i.ledger_id = c.ledger_id), 0)
           - COALESCE((SELECT sum(o.amount) FROM public.ca_promo_profit_event_integrity_overlap_returns o WHERE o.ledger_id = c.ledger_id), 0)
         ) >= c.amount
       )
     ORDER BY c.created_at DESC, c.ledger_id DESC
     LIMIT 50
  )
  SELECT count(*)::integer,
         COALESCE(jsonb_agg(to_jsonb(u)), '[]'::jsonb)
    INTO v_leak_count, v_leaks
    FROM untracked u;

  RETURN jsonb_build_object(
    'ok', (v_leak_count = 0),
    'since', v_since,
    'leak_count', v_leak_count,
    'leaks', v_leaks
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_grant_notice()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_plinko uuid;
BEGIN
 -- PLINKO_ONE_NOTICE_20261223
 v_plinko:=public.fn_ca_promo_plinko_award(NEW.source_ledger_id);
 IF TG_OP='INSERT' THEN
  -- A refund successor re-locks promo principal from a refunded entry;
  -- fn_ca_promo_emit_refund_notice already tells the member how much stays
  -- under play-through, so never send a misleading "Promo Chips Received" push.
  IF COALESCE(NEW.source_ref,'') LIKE 'refund_successor:%' THEN RETURN NULL; END IF;
  -- The game already showed a prize under one chip.
  IF COALESCE(NEW.source_ref,'') LIKE 'daily_prizes:%' THEN RETURN NULL; END IF;
  -- One ball of a Plinko game. The game sends one notice when its last ball
  -- is released (fn_wheel_plinko_release), never one per ball.
  IF v_plinko IS NOT NULL THEN
   INSERT INTO public.ca_promo_notice_milestones(grant_id,milestone,principal_amount,fee_progress,fee_target)
   VALUES(NEW.id,'received',NEW.amount,0,NEW.fee_target) ON CONFLICT DO NOTHING;
   RETURN NULL;
  END IF;
  PERFORM public.fn_ca_promo_emit_notice(NEW.id,'received',NEW.amount,0,NEW.fee_target);
 ELSIF v_plinko IS NOT NULL AND OLD.closed_at IS NULL AND NEW.closed_at IS NOT NULL AND NEW.close_reason IS DISTINCT FROM 'override' THEN
  -- However the last ball ends, the game says once what was unlocked.
  IF NEW.close_reason='met' THEN
   INSERT INTO public.ca_promo_notice_milestones(grant_id,milestone,principal_amount,fee_progress,fee_target)
   VALUES(NEW.id,'unlocked',OLD.remaining,NEW.fee_target,NEW.fee_target) ON CONFLICT DO NOTHING;
  END IF;
  PERFORM public.fn_ca_promo_plinko_notice(v_plinko,'unlocked');
 ELSIF OLD.closed_at IS NULL AND NEW.closed_at IS NOT NULL AND NEW.close_reason='met' THEN
  PERFORM public.fn_ca_promo_emit_notice(NEW.id,'unlocked',OLD.remaining,NEW.fee_target,NEW.fee_target);
 ELSIF OLD.closed_at IS NULL AND NEW.closed_at IS NOT NULL AND NEW.close_reason='override' THEN
  -- Record actual manual release for the digest without inventing earned fees
  -- or sending the earned-completion push.
  INSERT INTO public.ca_promo_notice_milestones(grant_id,milestone,principal_amount,fee_progress,fee_target)
  VALUES(NEW.id,'manual_release',OLD.remaining,0,NEW.fee_target) ON CONFLICT DO NOTHING;
  PERFORM public.fn_ca_promo_notice_support_override(NEW.id);
 END IF;
 RETURN NULL;
END $function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_plinko_notice(p_award uuid, p_milestone text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE s public.wheel_plinko_sessions%ROWTYPE;amount numeric;fees numeric;amount_text text;title text;body text;link text;
BEGIN
 IF p_award IS NULL OR p_milestone IS NULL OR p_milestone NOT IN('received','unlocked') THEN
  RAISE EXCEPTION 'plinko_notice_needs_a_game_and_a_milestone' USING ERRCODE='22023'; END IF;
 SELECT * INTO s FROM public.wheel_plinko_sessions WHERE award_id=p_award;
 -- The end of the game is the only moment that speaks for all of its balls.
 IF NOT FOUND OR NOT s.complete THEN RETURN false; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.profiles p WHERE p.id=s.user_id
   AND COALESCE((to_jsonb(p)->>'is_horse')::boolean,false)=false) THEN RETURN false; END IF;
 IF EXISTS(SELECT 1 FROM public.notifications n WHERE n.user_id=s.user_id AND n.type='promo_play_through'
   AND n.data->>'plinko_award_id'=p_award::text AND n.data->>'milestone'=p_milestone) THEN RETURN false; END IF;
 IF p_milestone='received' THEN
  -- Balls under one chip share the day's promo, so the game adds up its own balls.
  SELECT COALESCE(sum(l.amount),0),COALESCE(sum(l.amount),0)*(SELECT multiplier FROM public.ca_promo_play_through_settings WHERE id)
   INTO amount,fees FROM generate_series(1,100) n
   JOIN public.chip_ledger l ON l.idempotency_key='plinko-drop:'||p_award::text||':'||n::text;
 ELSE
  IF EXISTS(SELECT 1 FROM public.fn_ca_promo_plinko_grants(p_award) g WHERE g.closed_at IS NULL) THEN RETURN false; END IF;
  SELECT COALESCE(sum(m.principal_amount),0),COALESCE(sum(m.fee_target),0) INTO amount,fees
   FROM public.fn_ca_promo_plinko_grants(p_award) g
   JOIN public.ca_promo_notice_milestones m ON m.grant_id=g.id AND m.milestone='unlocked' AND m.notification_id IS NULL;
 END IF;
 IF amount<=0 THEN RETURN false; END IF;
 amount_text:=regexp_replace(trim(to_char(amount,'FM999999999999990.00')),'\.00$','');
 IF p_milestone='received' THEN
  title:='Promo Chips Received';
  -- Fees go through the balls in order, so the whole game is unlocked at the
  -- full total. A separate winnings number would only be true for one ball.
  body:='You Got '||amount_text||' Free Chips From Plinko. Pay '||regexp_replace(trim(to_char(fees,'FM999999999999990.00')),'\.00$','')
   ||' In Fees To Cash Them Out, Plus Anything You Win With Them.';
 ELSE
  title:='Your Free Chips Are Unlocked';
  body:=amount_text||' Free Chips From Plinko Are Now Unlocked.';
 END IF;
 link:='/hub/club-arena/wallet?club='||s.club_id::text;
 INSERT INTO public.notifications(user_id,type,title,message,link,action_url,data)
 VALUES(s.user_id,'promo_play_through',title,body,link,link,
  jsonb_build_object('club_id',s.club_id,'plinko_award_id',p_award,'milestone',p_milestone,'principal',amount,
   'fee_progress',CASE WHEN p_milestone='unlocked' THEN fees ELSE 0 END,'fee_target',fees));
 RETURN true;
END $function$;

REVOKE ALL ON FUNCTION public.fn_ca_promo_return_locked_winnings(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_add_daily_prize(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_ca_give_up_promo(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_give_up_promo(uuid) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_expire_inactive_profits(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_expire_inactive_profits(integer) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_expire_principal(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_expire_principal(integer) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_play_through_on_ledger() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_play_through_on_ledger() TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_untracked_leak_check(timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_untracked_leak_check(timestamptz) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_grant_notice() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_plinko_notice(uuid, text) FROM PUBLIC, anon, authenticated, service_role;

INSERT INTO public.ca_money_rpc_registry (proname, status, notes) VALUES
  ('fn_ca_promo_return_locked_winnings', 'approved', 'Returns locked promo winnings from the player wallet to the original promo fund. Owner-only; one journal leg per hold, custody and balance in one transaction. Called by the idle expiry and by Give Up Promo.'),
  ('fn_ca_give_up_promo', 'approved', 'A signed-in player hands back his own locked promo and the winnings locked behind it, through the same return owners. Never touches his own chips or anything already unlocked; refused while promo is in play or a cashout is pending.')
ON CONFLICT (proname) DO NOTHING;

-- @probe-for: public.fn_ca_promo_return_locked_winnings
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_return_locked_winnings('00000000-0000-0000-0000-000000000000'::uuid, '00000000-0000-0000-0000-000000000000'::uuid, 'probe', 'probe');
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_give_up_promo
DO $probe$
BEGIN
  BEGIN
    PERFORM public.fn_ca_give_up_promo('00000000-0000-0000-0000-000000000000'::uuid);
  EXCEPTION WHEN invalid_authorization_specification THEN NULL; -- the installer has no player session
  END;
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

-- @probe-exempt: public.fn_ca_promo_expire_principal it is the live quarter-hour expiry job (up to 26 s); its law runs it
-- @probe-for: public.fn_ca_promo_untracked_leak_check
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_untracked_leak_check(clock_timestamp());
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-exempt: public.fn_ca_promo_add_daily_prize it needs a posted prize ledger row; its law plays real prizes through it
-- @probe-for: public.fn_ca_promo_plinko_notice
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_plinko_notice('00000000-0000-0000-0000-000000000000'::uuid, 'received');
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
