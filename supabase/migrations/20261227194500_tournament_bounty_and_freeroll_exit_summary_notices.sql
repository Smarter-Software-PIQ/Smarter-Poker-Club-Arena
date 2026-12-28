-- 20261227194500_tournament_bounty_and_freeroll_exit_summary_notices.sql
--
-- ONE SUMMARY NOTIFICATION AFTER TOURNAMENT EXIT FOR FREEROLL/PROMO AND BOUNTY EVENTS.
--
-- Owner direction (2026-12-27):
--   "USERS SHOULD NOT GET A NOTIFICATION FOR EVERY SINGLE BOUNTY OR PROMO CHIP THEY WIN
--    IN A FREE ROLL EVENT, OR IN A REAL CHIP BOUNTY EVENT, GIVE THEM ONE SUMMARY AFTER
--    THEY EXIT THE TOURNAMENT, NOT ONE FOR EVERY SINGLE TRANSACTION."
--
-- ROOT CAUSES ADDRESSED:
--   1. public.fn_ca_promo_grant_notice() fired "Promo Chips Received" on every INSERT
--      into ca_promo_play_through_grants, including:
--        - free_buy_funding:* (event-custodied Free Buy entry slices, not wallet credits!)
--        - freeroll_win:* (individual freeroll/Free Buy bounties and prizes mid-tournament)
--        - bounty_prize grants
--      This spammed players with multiple "Promo Chips Received" notifications during a
--      single Free Buy / freeroll tournament (e.g., 1 Free Chip, 0.5 Free Chips, 0.62 Free
--      Chips) and even falsely claimed event-custodied entry slices were added to their wallet.
--   2. Real-chip bounty tournaments (PKO, fixed KO, Mystery Bounty) and freeroll bounty
--      events had no consolidated post-exit summary:
--        - Cashing players received trg_ca_notify_tournament_cash() with only their place
--          prize (omitting bounty winnings) and freeroll cashers received BOTH a promo
--          grant notice AND a tournament_cash notice.
--        - Players who won bounties and exited out of the money received no single exit
--          summary in real-chip events, or got mid-tournament per-bounty promo spam in
--          freerolls.
--
-- ROOT-CAUSE SOURCE FIXES (ZERO TABLE LOCKS: CREATE OR REPLACE FUNCTION ONLY):
--   1. public.fn_ca_promo_grant_notice(): suppresses per-transaction received notices for
--      free_buy_funding:*, freeroll_win:*, and source_kind='bounty_prize' (recording the
--      received milestone with notification_id = NULL, matching Plinko).
--   2. smarter_private.notify_tournament_exit_bounty_summary(uuid, uuid, uuid): emits ONE
--      idempotent exit summary notification when a human player exits a freeroll or bounty
--      tournament out of the money with positive bounty/promo winnings (skipping AI Horses
--      and skipping players who have a place payout obligation).
--   3. public.trg_ca_notify_tournament_cash(): for place payouts, includes total bounty
--      winnings and knockout count in that ONE notification, and uses accurate Free Chip(s)
--      copy for freeroll/Free Buy events.
--   4. public.trg_ca_pay_tournament_finishers_at_commit(): invokes
--      smarter_private.notify_tournament_exit_bounty_summary() for each eliminated player
--      row (even when multiple players bust in the same hand/transaction), wrapped in a
--      subtransaction so a notice failure can never roll back a bust or payout.
--
-- No chips, balances, or tournament rows are mutated.
--
-- @replaces-md5: public.fn_ca_promo_grant_notice()=fb8f4390d3effa792bf82e1018a89d7b
-- @replaces-md5: public.trg_ca_notify_tournament_cash()=75d649f445f04fee314f76b1315c2eef
-- @replaces-md5: public.trg_ca_pay_tournament_finishers_at_commit()=33d584aad3864a857ead8a933cae46d6
-- @live-proof: position('TOURNAMENT_EXIT_SUMMARY_20261227' in pg_get_functiondef('public.fn_ca_promo_grant_notice()'::regprocedure)) > 0 AND position('TOURNAMENT_EXIT_SUMMARY_20261227' in pg_get_functiondef('public.trg_ca_notify_tournament_cash()'::regprocedure)) > 0 AND position('TOURNAMENT_EXIT_SUMMARY_20261227' in pg_get_functiondef('public.trg_ca_pay_tournament_finishers_at_commit()'::regprocedure)) > 0 AND position('TOURNAMENT_EXIT_SUMMARY_20261227' in pg_get_functiondef('smarter_private.notify_tournament_exit_bounty_summary(uuid,uuid,uuid)'::regprocedure)) > 0 AND NOT has_function_privilege('anon', 'smarter_private.notify_tournament_exit_bounty_summary(uuid,uuid,uuid)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'smarter_private.notify_tournament_exit_bounty_summary(uuid,uuid,uuid)', 'EXECUTE')
-- @probe-exempt: public.fn_ca_promo_grant_notice trigger function cannot be called directly; covered by tests/tournament-bounty-and-freeroll-exit-summary.law.test.ts
-- @probe-exempt: public.trg_ca_notify_tournament_cash trigger function cannot be called directly; covered by tests/tournament-bounty-and-freeroll-exit-summary.law.test.ts
-- @probe-exempt: public.trg_ca_pay_tournament_finishers_at_commit trigger function cannot be called directly; covered by tests/tournament-bounty-and-freeroll-exit-summary.law.test.ts

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_promo_grant_notice()'::regprocedure))
     IS DISTINCT FROM 'fb8f4390d3effa792bf82e1018a89d7b' THEN
    RAISE EXCEPTION 'TOURNAMENT_EXIT_SUMMARY_20261227: fn_ca_promo_grant_notice pre-image drift: %',
      md5(pg_get_functiondef('public.fn_ca_promo_grant_notice()'::regprocedure));
  END IF;
  IF md5(pg_get_functiondef('public.trg_ca_notify_tournament_cash()'::regprocedure))
     IS DISTINCT FROM '75d649f445f04fee314f76b1315c2eef' THEN
    RAISE EXCEPTION 'TOURNAMENT_EXIT_SUMMARY_20261227: trg_ca_notify_tournament_cash pre-image drift: %',
      md5(pg_get_functiondef('public.trg_ca_notify_tournament_cash()'::regprocedure));
  END IF;
  IF md5(pg_get_functiondef('public.trg_ca_pay_tournament_finishers_at_commit()'::regprocedure))
     IS DISTINCT FROM '33d584aad3864a857ead8a933cae46d6' THEN
    RAISE EXCEPTION 'TOURNAMENT_EXIT_SUMMARY_20261227: trg_ca_pay_tournament_finishers_at_commit pre-image drift: %',
      md5(pg_get_functiondef('public.trg_ca_pay_tournament_finishers_at_commit()'::regprocedure));
  END IF;
END $pre$;

-- 1. Suppress per-transaction tournament promo/bounty received notices.
CREATE OR REPLACE FUNCTION public.fn_ca_promo_grant_notice()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_plinko uuid;
BEGIN
 -- PLINKO_ONE_NOTICE_20261223 / TOURNAMENT_EXIT_SUMMARY_20261227
 v_plinko:=public.fn_ca_promo_plinko_award(NEW.source_ledger_id);
 IF TG_OP='INSERT' THEN
  -- A refund successor re-locks promo principal from a refunded entry;
  -- fn_ca_promo_emit_refund_notice already tells the member how much stays
  -- under play-through, so never send a misleading "Promo Chips Received" push.
  IF COALESCE(NEW.source_ref,'') LIKE 'refund_successor:%' THEN RETURN NULL; END IF;
  -- The game already showed a prize under one chip.
  IF COALESCE(NEW.source_ref,'') LIKE 'daily_prizes:%' THEN RETURN NULL; END IF;
  -- Free Buy entry funding slices are event-custodied (not wallet credits), and
  -- freeroll/bounty winnings are summarized ONCE after the player exits the tournament.
  IF COALESCE(NEW.source_ref,'') LIKE 'free_buy_funding:%'
     OR COALESCE(NEW.source_ref,'') LIKE 'freeroll_win:%'
     OR COALESCE(NEW.source_kind,'') = 'bounty_prize' THEN
   INSERT INTO public.ca_promo_notice_milestones(grant_id,milestone,principal_amount,fee_progress,fee_target)
   VALUES(NEW.id,'received',NEW.amount,0,NEW.fee_target) ON CONFLICT DO NOTHING;
   RETURN NULL;
  END IF;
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

REVOKE ALL ON FUNCTION public.fn_ca_promo_grant_notice() FROM PUBLIC,anon,authenticated,service_role;

-- 2. Emit ONE exit summary for human players who won bounties / freeroll promo chips
--    and exited out of the money (cashing players get the combined summary in
--    trg_ca_notify_tournament_cash).
CREATE OR REPLACE FUNCTION smarter_private.notify_tournament_exit_bounty_summary(
  p_tournament_id uuid,
  p_user_id uuid,
  p_entry_id uuid
)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- TOURNAMENT_EXIT_SUMMARY_20261227
  v_tp record;
  v_t record;
  v_freeroll boolean;
  v_diamond boolean;
  v_freeroll_receipts numeric := 0;
  v_bounty_total numeric := 0;
  v_ko integer := 0;
  v_amt text;
  v_unit text;
  v_ko_part text;
  v_place_part text;
  v_tail text;
  v_title text;
  v_message text;
  v_key text;
  v_id uuid;
  v_notice jsonb;
BEGIN
  IF p_tournament_id IS NULL OR p_user_id IS NULL OR p_entry_id IS NULL THEN
    RETURN false;
  END IF;

  -- Skip AI Horses and orphan profiles.
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles p
     WHERE p.id = p_user_id
       AND COALESCE((to_jsonb(p)->>'is_horse')::boolean, false) = false
  ) THEN
    RETURN false;
  END IF;

  SELECT tp.id, tp.status, tp.position, tp.prize, tp.bounty_winnings, tp.bounties_collected
    INTO v_tp
    FROM public.tournament_players tp
   WHERE tp.id = p_entry_id
     AND tp.tournament_id = p_tournament_id
     AND tp.user_id = p_user_id;
  IF NOT FOUND THEN
    RETURN false;
  END IF;

  -- Cashing players receive ONE combined place + bounty summary from trg_ca_notify_tournament_cash.
  IF COALESCE(v_tp.prize, 0) > 0
     OR EXISTS (
       SELECT 1 FROM public.tournament_obligations o
        WHERE o.tournament_id = p_tournament_id
          AND o.user_id = p_user_id
          AND o.kind = 'place'
     ) THEN
    RETURN false;
  END IF;

  SELECT t.id, t.name INTO v_t FROM public.tournaments t WHERE t.id = p_tournament_id;
  IF NOT FOUND THEN
    RETURN false;
  END IF;

  v_freeroll := public.fn_ca_promo_is_freeroll_tournament(p_tournament_id);
  v_bounty_total := COALESCE(v_tp.bounty_winnings, 0);
  IF v_freeroll THEN
    SELECT COALESCE(sum(r.amount), 0) INTO v_freeroll_receipts
      FROM public.ca_promo_freeroll_payout_receipts r
     WHERE r.tournament_id = p_tournament_id
       AND r.user_id = p_user_id;
    v_bounty_total := GREATEST(v_bounty_total, COALESCE(v_freeroll_receipts, 0));
  END IF;
  v_bounty_total := round(v_bounty_total, 2);
  IF v_bounty_total <= 0 THEN
    RETURN false;
  END IF;

  v_key := 'tournament_exit_bounty:' || p_entry_id::text;
  v_id := smarter_private.notification_producer_id('tournament-exit-bounty', p_entry_id::text);
  IF EXISTS (
    SELECT 1 FROM public.notifications n
     WHERE n.user_id = p_user_id
       AND n.type = 'tournament_cash'
       AND (n.id = v_id OR n.data->>'notice_key' = v_key)
  ) THEN
    RETURN false;
  END IF;

  v_amt := trim_scale(v_bounty_total)::text;
  v_ko := GREATEST(0, COALESCE(v_tp.bounties_collected, 0));
  v_ko_part := CASE
    WHEN v_ko > 0 THEN format(' (%s %s)', v_ko, CASE WHEN v_ko = 1 THEN 'Knockout' ELSE 'Knockouts' END)
    ELSE ''
  END;
  v_place_part := CASE
    WHEN v_tp.position IS NOT NULL AND v_tp.position > 0
      THEN format('You Finished %s In %s And Won ', public.fn_ca_ordinal(v_tp.position), COALESCE(v_t.name, 'Your Tournament'))
    ELSE format('In %s You Won ', COALESCE(v_t.name, 'Your Tournament'))
  END;
  v_title := 'Tournament Summary';

  IF v_freeroll THEN
    v_unit := CASE WHEN v_bounty_total = 1 THEN 'Free Chip' ELSE 'Free Chips' END;
    v_tail := CASE
      WHEN v_bounty_total = 1 THEN 'It Was Added To Your Wallet And You Can Play With It Right Now.'
      ELSE 'They Were Added To Your Wallet And You Can Play With Them Right Now.'
    END;
    v_message := v_place_part || v_amt || ' ' || v_unit
      || CASE WHEN v_ko > 0 THEN ' In Bounties' || v_ko_part ELSE '' END
      || '. ' || v_tail;
  ELSE
    v_diamond := public.fn_poker_diamond_tournament(p_tournament_id);
    v_unit := CASE
      WHEN v_diamond THEN CASE WHEN v_bounty_total = 1 THEN 'Diamond' ELSE 'Diamonds' END
      ELSE CASE WHEN v_bounty_total = 1 THEN 'Chip' ELSE 'Chips' END
    END;
    v_message := v_place_part || v_amt || ' ' || v_unit || ' In Bounties' || v_ko_part
      || '. It Is Already In Your Wallet.';
  END IF;

  v_notice := jsonb_build_object(
    'tournament_id', p_tournament_id,
    'entry_id', p_entry_id,
    'kind', 'bounty_summary',
    'place', v_tp.position,
    'bounty_amount', v_bounty_total,
    'bounties_collected', v_ko,
    'is_freeroll', v_freeroll,
    'asset', CASE WHEN v_freeroll THEN 'promo_chips' WHEN COALESCE(v_diamond, false) THEN 'diamonds' ELSE 'chips' END,
    'notice_key', v_key
  );

  INSERT INTO public.notifications(id, user_id, type, title, message, data, link)
  VALUES (
    v_id,
    p_user_id,
    'tournament_cash',
    v_title,
    v_message,
    v_notice,
    '/hub/club-arena/tournaments/' || p_tournament_id::text
  )
  ON CONFLICT (id) DO NOTHING;

  RETURN true;
END;
$function$;

REVOKE ALL ON FUNCTION smarter_private.notify_tournament_exit_bounty_summary(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

-- 3. Combine place prize + bounty winnings into ONE exit summary notification in trg_ca_notify_tournament_cash.
CREATE OR REPLACE FUNCTION public.trg_ca_notify_tournament_cash()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- TOURNAMENT_EXIT_SUMMARY_20261227
  v_t record;
  v_target text;
  v_diamond boolean;
  v_freeroll boolean := false;
  v_unit text;
  v_bounty_unit text;
  v_amount_text text;
  v_bounty_total numeric := 0;
  v_ko integer := 0;
  v_bounty_part text := '';
  v_wallet_tail text;
  v_title text;
  v_message text;
  v_key text;
  v_id uuid;
  v_notice jsonb;
  v_error text;
  v_sqlstate text;
BEGIN
  -- Exactly once: the moment the obligation becomes fully paid.
  IF NEW.settled_at IS NULL OR NEW.user_id IS NULL
     OR COALESCE(NEW.amount_paid,0) <= 0
     OR NEW.kind NOT IN ('place','bubble_protection','satellite_remainder','seat') THEN
    RETURN NULL;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.settled_at IS NOT NULL THEN
    RETURN NULL;
  END IF;

  v_id := smarter_private.notification_producer_id('tournament-cash', NEW.id::text);
  /* A notice can never cost a player their money: it runs in its own
     subtransaction. A failure is recorded as a durable receipt and an alert
     in the payment's own transaction, never a rollback of the payment. */
  BEGIN
    -- One notice per tournament, player and satellite kind.
    v_key := CASE WHEN NEW.kind IN ('satellite_remainder', 'seat')
                  THEN NEW.kind || ':' || NEW.tournament_id::text || ':' || NEW.user_id::text END;
    IF EXISTS (SELECT 1 FROM public.notifications n
                WHERE n.user_id = NEW.user_id
                  AND n.type = 'tournament_cash'
                  AND (n.data->>'obligation_id' = NEW.id::text
                       OR (v_key IS NOT NULL AND n.data->>'notice_key' = v_key))) THEN
      RETURN NULL;
    END IF;

    SELECT t.id, t.name, t.satellite_target_id INTO v_t
      FROM public.tournaments t WHERE t.id = NEW.tournament_id;
    IF NOT FOUND THEN
      RETURN NULL;
    END IF;
    v_diamond := public.fn_poker_diamond_tournament(NEW.tournament_id);
    v_freeroll := (NEW.kind = 'place') AND public.fn_ca_promo_is_freeroll_tournament(NEW.tournament_id);
    v_unit := CASE
      WHEN v_freeroll THEN CASE WHEN round(NEW.amount_paid, 2) = 1 THEN 'Free Chip' ELSE 'Free Chips' END
      WHEN v_diamond THEN 'Diamonds'
      ELSE 'Chips'
    END;
    /* THE NOTICE PRINTS THE LADDER'S FIGURE (Dan 2026-11-01). Whole, rounded
       to the nearest chip or Diamond, exactly as every tournament surface
       prints a prize - never a decimal, never a second number for one
       payment. Freeroll promo prizes keep up to 2 decimals when fractional. */
    v_amount_text := CASE
      WHEN v_freeroll THEN trim_scale(round(NEW.amount_paid, 2))::text
      ELSE to_char(round(NEW.amount_paid), 'FM999,999,999,990')
    END;

    IF NEW.kind = 'place' THEN
      SELECT round(COALESCE(tp.bounty_winnings, 0), 2), GREATEST(0, COALESCE(tp.bounties_collected, 0))
        INTO v_bounty_total, v_ko
        FROM public.tournament_players tp
       WHERE tp.tournament_id = NEW.tournament_id
         AND tp.user_id = NEW.user_id
       ORDER BY tp.eliminated_at DESC NULLS FIRST, tp.registered_at DESC
       LIMIT 1;
      v_bounty_total := COALESCE(v_bounty_total, 0);
      v_ko := COALESCE(v_ko, 0);
      IF v_bounty_total > 0 THEN
        v_bounty_unit := CASE
          WHEN v_freeroll THEN CASE WHEN v_bounty_total = 1 THEN 'Free Chip' ELSE 'Free Chips' END
          WHEN v_diamond THEN CASE WHEN v_bounty_total = 1 THEN 'Diamond' ELSE 'Diamonds' END
          ELSE CASE WHEN v_bounty_total = 1 THEN 'Chip' ELSE 'Chips' END
        END;
        v_bounty_part := ' Plus ' || trim_scale(v_bounty_total)::text || ' ' || v_bounty_unit
          || ' In Bounties'
          || CASE WHEN v_ko > 0
                  THEN format(' (%s %s)', v_ko, CASE WHEN v_ko = 1 THEN 'Knockout' ELSE 'Knockouts' END)
                  ELSE '' END;
      END IF;
    END IF;

    v_wallet_tail := CASE
      WHEN v_freeroll AND round(NEW.amount_paid + v_bounty_total, 2) = 1
        THEN 'It Was Added To Your Wallet And You Can Play With It Right Now.'
      WHEN v_freeroll
        THEN 'They Were Added To Your Wallet And You Can Play With Them Right Now.'
      ELSE 'It Is Already In Your Wallet.'
    END;

    IF NEW.kind = 'seat' THEN
      SELECT x.name INTO v_target FROM public.tournaments x WHERE x.id = v_t.satellite_target_id;
      v_title := format('You Won A Seat Into %s', COALESCE(v_target, 'The Target Event'));
      v_message := format('You Won A Seat Into %s From %s.',
        COALESCE(v_target, 'The Target Event'), COALESCE(v_t.name, 'Your Satellite'));
    ELSIF NEW.kind = 'bubble_protection' THEN
      v_title := 'Bubble Protection Paid';
      v_message := format('Your Buy-In Of %s %s From %s Is Back In Your Wallet.',
        v_amount_text, v_unit, COALESCE(v_t.name, 'Your Tournament'));
    ELSIF NEW.kind = 'satellite_remainder' THEN
      v_amount_text := smarter_private.satellite_award_amount_text(NEW.amount_paid, v_diamond);
      v_title := format('%s %s Left Over Credited From %s',
        v_amount_text, v_unit, COALESCE(v_t.name, 'Your Satellite'));
      v_message := format('%s %s Left Over Credited From %s. It Is Already In Your Wallet.',
        v_amount_text, v_unit, COALESCE(v_t.name, 'Your Satellite'));
    ELSIF NEW.place = 1 THEN
      v_title := 'You Won The Tournament';
      v_message := format('You Won %s %s For First Place%s In %s. %s',
        v_amount_text, v_unit, v_bounty_part, COALESCE(v_t.name, 'Your Tournament'), v_wallet_tail);
    ELSE
      v_title := format('You Finished %s', public.fn_ca_ordinal(NEW.place));
      v_message := format('You Won %s %s For %s Place%s In %s. %s',
        v_amount_text, v_unit, public.fn_ca_ordinal(NEW.place), v_bounty_part, COALESCE(v_t.name, 'Your Tournament'), v_wallet_tail);
    END IF;

    v_notice := jsonb_build_object(
      'user_id', NEW.user_id, 'type', 'tournament_cash', 'title', v_title, 'message', v_message,
      'link', '/hub/club-arena/tournaments/' || NEW.tournament_id::text,
      'data', jsonb_build_object(
        'obligation_id', NEW.id,
        'tournament_id', NEW.tournament_id,
        'kind', NEW.kind,
        'place', NEW.place,
        'amount', NEW.amount_paid,
        'bounty_amount', v_bounty_total,
        'bounties_collected', v_ko,
        'is_freeroll', v_freeroll,
        'asset', CASE WHEN v_freeroll THEN 'promo_chips' WHEN v_diamond THEN 'diamonds' ELSE 'chips' END)
        || CASE WHEN v_key IS NULL THEN '{}'::jsonb
                ELSE jsonb_build_object('notice_key', v_key) END);

    INSERT INTO public.notifications(id, user_id, type, title, message, data, link)
    VALUES (v_id, NEW.user_id, 'tournament_cash', v_title, v_message,
      v_notice->'data', v_notice->>'link')
    ON CONFLICT (id) DO NOTHING;
    IF NOT EXISTS (SELECT 1 FROM public.notifications n WHERE n.id = v_id AND n.user_id = NEW.user_id) THEN
      RAISE EXCEPTION 'tournament_cash_notice_not_stored' USING ERRCODE = '23514';
    END IF;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_error = MESSAGE_TEXT, v_sqlstate = RETURNED_SQLSTATE;
    BEGIN
      PERFORM smarter_private.notification_producer_failed(
        'tournament-cash', NEW.id::text, v_notice, v_sqlstate, v_error);
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'tournament cash notice for obligation % failed and its receipt failed: % / %',
        NEW.id, v_error, SQLERRM;
    END;
  END;
  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION public.trg_ca_notify_tournament_cash() FROM PUBLIC, anon, authenticated;

-- 4. Trigger one exit summary for every eliminated player row after instant finisher payouts.
CREATE OR REPLACE FUNCTION public.trg_ca_pay_tournament_finishers_at_commit()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- TOURNAMENT_EXIT_SUMMARY_20261227
  v_tournament_id uuid;
  v_flag text;
  v_result jsonb;
  v_state text;
  v_message text;
  v_attempt integer := 0;
BEGIN
  IF TG_TABLE_NAME = 'tournaments' THEN
    v_tournament_id := NEW.id;
  ELSE
    v_tournament_id := NEW.tournament_id;
  END IF;
  IF v_tournament_id IS NULL THEN
    RETURN NULL;
  END IF;

  -- Deferred triggers fire at COMMIT after every row is written, so one call
  -- per tournament per transaction sees the whole batch.
  v_flag := 'ca_instant_pay.t' || replace(v_tournament_id::text, '-', '');
  IF current_setting(v_flag, true) IS DISTINCT FROM 'done' THEN
    PERFORM set_config(v_flag, 'done', true);

    /* A DEADLOCK IS NEVER RETRIED HERE (2026-10-22). Measured at 06:11:38 UTC:
       every retry of a deadlocked payment deadlocked again, four times, 1 s
       each, because the other member of the cycle waits on a lock this
       transaction holds at top level (its tournaments row, or its hand
       settlement's shared tournament lane), which no subtransaction can give
       back. Retrying only held the hand commit four seconds longer. The partner
       proceeds the moment this transaction commits; a partner that is another
       bust's payer reads the committed bust and pays it, and otherwise the next
       bust or the terminal settlement does. A lock timeout or serialization
       failure is not a cycle, so those still retry. */
    LOOP
      v_attempt := v_attempt + 1;
      BEGIN
        v_result := public.fn_ca_pay_tournament_finishers_now(v_tournament_id);
        EXIT;
      EXCEPTION WHEN OTHERS THEN
        GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_message = MESSAGE_TEXT;
        v_result := jsonb_build_object('ok', false, 'sqlstate', v_state,
                                       'error', v_message, 'attempts', v_attempt);
        EXIT WHEN v_state NOT IN ('55P03', '40001') OR v_attempt >= 4;
        PERFORM pg_sleep(0.05 * v_attempt);
      END;
    END LOOP;

    IF COALESCE((v_result->>'ok')::boolean, false) IS NOT TRUE THEN
      -- The bust stays recorded and the terminal settlement still pays the
      -- place; this says, once per event, that it was not paid at the bust.
      INSERT INTO public.financial_alerts(severity, source, message, context)
      SELECT 'warning', 'tournament.real_time_payout_refused',
             'A finisher was not paid at the moment of the bust; the terminal settlement will pay the place.',
             jsonb_build_object('tournament_id', v_tournament_id, 'result', v_result)
       WHERE NOT EXISTS (
         SELECT 1 FROM public.financial_alerts fa
          WHERE fa.source = 'tournament.real_time_payout_refused'
            AND NOT fa.resolved
            AND fa.context->>'tournament_id' = v_tournament_id::text);
    END IF;
  END IF;

  -- Every eliminated player row (including multi-way busts in one transaction)
  -- gets ONE exit summary if they won bounties / freeroll promo chips out of the money.
  IF TG_TABLE_NAME = 'tournament_players' AND NEW.user_id IS NOT NULL THEN
    BEGIN
      PERFORM smarter_private.notify_tournament_exit_bounty_summary(
        v_tournament_id, NEW.user_id, NEW.id
      );
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'tournament exit bounty summary failed for entry %: %', NEW.id, SQLERRM;
    END;
  END IF;

  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION public.trg_ca_pay_tournament_finishers_at_commit() FROM PUBLIC, anon, authenticated;

-- @probe-for: smarter_private.notify_tournament_exit_bounty_summary
DO $probe$
BEGIN
  BEGIN
    IF smarter_private.notify_tournament_exit_bounty_summary(
         '00000000-0000-0000-0000-000000000000'::uuid,
         '00000000-0000-0000-0000-000000000000'::uuid,
         '00000000-0000-0000-0000-000000000000'::uuid
       ) IS NOT FALSE THEN
      RAISE EXCEPTION 'notify_tournament_exit_bounty_summary unknown entry probe failed';
    END IF;
    RAISE EXCEPTION 'probe-unwind';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
  END;
END $probe$;

COMMIT;
