-- 20261228140500_tournament_exit_summary_enhancements_and_spam_cleanup.sql
--
-- ENHANCE TOURNAMENT EXIT SUMMARIES, SUPPRESS PROMO TICKET REDEEM SPAM,
-- ADD READ-ONLY NOTIFICATION SPAM CANARY, AND CLEAR HISTORICAL UNREAD SPAM.
--
-- Owner direction (2026-12-28):
--   1. Suppress per-transaction "Promo Chips Received" notices for event-custodied
--      promo_ticket_redeem / union_promo_ticket_redeem grants (matching free_buy_funding).
--   2. Upgrade tournament exit summaries (notify_tournament_exit_bounty_summary and
--      trg_ca_notify_tournament_cash) to:
--        - Lead with combined total won upfront (e.g. "You Won 158 Chips In ...: 138 Chips For First Place + 20 Chips In Bounties (9 Knockouts).")
--        - Highlight top Mystery Bounty pull when mystery_bounty_value > 0
--        - Aggregate bounty winnings across re-entries and defer OTM exit summaries while
--          the player still holds another active (registered/playing) entry in the same event
--        - Deep-link place and bounty exit summaries directly to ?tab=results
--   3. Add read-only smarter_private.fn_ca_tournament_notif_spam_canary(interval) to prove
--      zero per-transaction promo/bounty notice leaks and zero duplicate tournament_cash notices.
--   4. Mark the historical pre-2026-12-28 10:22 UTC unread free_buy_funding / freeroll_win /
--      bounty_prize "Promo Chips Received" bell rows as read (touching zero grants or balances).
--
-- ZERO TABLE LOCKS: CREATE OR REPLACE FUNCTION + bounded UPDATE on public.notifications only.
--
-- @replaces-md5: public.fn_ca_promo_grant_notice()=87a402403b1588ce3a6e93e85dca784d
-- @replaces-md5: public.trg_ca_notify_tournament_cash()=95475b41ba393b4ba3ff75bafae6724f
-- @replaces-md5: smarter_private.notify_tournament_exit_bounty_summary(uuid,uuid)=25f2c6f131e9b00d8671636f22038a31
-- @live-proof: position('TOURNAMENT_EXIT_SUMMARY_V2_20261228' in pg_get_functiondef('public.fn_ca_promo_grant_notice()'::regprocedure)) > 0 AND position('TOURNAMENT_EXIT_SUMMARY_V2_20261228' in pg_get_functiondef('public.trg_ca_notify_tournament_cash()'::regprocedure)) > 0 AND position('TOURNAMENT_EXIT_SUMMARY_V2_20261228' in pg_get_functiondef('smarter_private.notify_tournament_exit_bounty_summary(uuid,uuid)'::regprocedure)) > 0 AND to_regprocedure('smarter_private.fn_ca_tournament_notif_spam_canary(interval, uuid)') IS NOT NULL AND NOT has_function_privilege('anon', 'smarter_private.fn_ca_tournament_notif_spam_canary(interval, uuid)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'smarter_private.fn_ca_tournament_notif_spam_canary(interval, uuid)', 'EXECUTE')
-- @probe-exempt: public.fn_ca_promo_grant_notice trigger function cannot be called directly; covered by tests/tournament-exit-summary-enhancements.law.test.ts
-- @probe-exempt: public.trg_ca_notify_tournament_cash trigger function cannot be called directly; covered by tests/tournament-exit-summary-enhancements.law.test.ts

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

-- 1. Suppress promo_ticket_redeem / union_promo_ticket_redeem alongside free_buy_funding & freeroll_win.
CREATE OR REPLACE FUNCTION public.fn_ca_promo_grant_notice()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_plinko uuid;
BEGIN
 -- PLINKO_ONE_NOTICE_20261223 / TOURNAMENT_EXIT_SUMMARY_20261227 / TOURNAMENT_EXIT_SUMMARY_V2_20261228
 v_plinko:=public.fn_ca_promo_plinko_award(NEW.source_ledger_id);
 IF TG_OP='INSERT' THEN
  IF COALESCE(NEW.source_ref,'') LIKE 'refund_successor:%' THEN RETURN NULL; END IF;
  IF COALESCE(NEW.source_ref,'') LIKE 'daily_prizes:%' THEN RETURN NULL; END IF;
  -- Event-custodied ticket/free-buy entries are not wallet credits, and freeroll/bounty
  -- winnings are summarized ONCE after the player exits the tournament.
  IF COALESCE(NEW.source_ref,'') LIKE 'free_buy_funding:%'
     OR COALESCE(NEW.source_ref,'') LIKE 'freeroll_win:%'
     OR COALESCE(NEW.source_ref,'') LIKE 'promo_ticket_redeem:%'
     OR COALESCE(NEW.source_ref,'') LIKE 'union_promo_ticket_redeem:%'
     OR COALESCE(NEW.source_kind,'') IN ('bounty_prize', 'promo_ticket_redeem') THEN
   INSERT INTO public.ca_promo_notice_milestones(grant_id,milestone,principal_amount,fee_progress,fee_target)
   VALUES(NEW.id,'received',NEW.amount,0,NEW.fee_target) ON CONFLICT DO NOTHING;
   RETURN NULL;
  END IF;
  IF v_plinko IS NOT NULL THEN
   INSERT INTO public.ca_promo_notice_milestones(grant_id,milestone,principal_amount,fee_progress,fee_target)
   VALUES(NEW.id,'received',NEW.amount,0,NEW.fee_target) ON CONFLICT DO NOTHING;
   RETURN NULL;
  END IF;
  PERFORM public.fn_ca_promo_emit_notice(NEW.id,'received',NEW.amount,0,NEW.fee_target);
 ELSIF v_plinko IS NOT NULL AND OLD.closed_at IS NULL AND NEW.closed_at IS NOT NULL AND NEW.close_reason IS DISTINCT FROM 'override' THEN
  IF NEW.close_reason='met' THEN
   INSERT INTO public.ca_promo_notice_milestones(grant_id,milestone,principal_amount,fee_progress,fee_target)
   VALUES(NEW.id,'unlocked',OLD.remaining,NEW.fee_target,NEW.fee_target) ON CONFLICT DO NOTHING;
  END IF;
  PERFORM public.fn_ca_promo_plinko_notice(v_plinko,'unlocked');
 ELSIF OLD.closed_at IS NULL AND NEW.closed_at IS NOT NULL AND NEW.close_reason='met' THEN
  PERFORM public.fn_ca_promo_emit_notice(NEW.id,'unlocked',OLD.remaining,NEW.fee_target,NEW.fee_target);
 ELSIF OLD.closed_at IS NULL AND NEW.closed_at IS NOT NULL AND NEW.close_reason='override' THEN
  INSERT INTO public.ca_promo_notice_milestones(grant_id,milestone,principal_amount,fee_progress,fee_target)
  VALUES(NEW.id,'manual_release',OLD.remaining,0,NEW.fee_target) ON CONFLICT DO NOTHING;
  PERFORM public.fn_ca_promo_notice_support_override(NEW.id);
 END IF;
 RETURN NULL;
END $function$;

REVOKE ALL ON FUNCTION public.fn_ca_promo_grant_notice() FROM PUBLIC,anon,authenticated,service_role;

-- 2. Upgrade OTM bounty/freeroll exit summary: multi-re-entry deferral + Mystery Bounty highlight + ?tab=results.
CREATE OR REPLACE FUNCTION smarter_private.notify_tournament_exit_bounty_summary(
  p_tournament_id uuid,
  p_entry_id uuid
)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- TOURNAMENT_EXIT_SUMMARY_20261227 / TOURNAMENT_EXIT_SUMMARY_V2_20261228
  v_tp record;
  v_user_id uuid;
  v_t record;
  v_freeroll boolean;
  v_diamond boolean;
  v_freeroll_receipts numeric := 0;
  v_bounty_total numeric := 0;
  v_ko integer := 0;
  v_mystery numeric := 0;
  v_amt text;
  v_unit text;
  v_ko_part text;
  v_mystery_part text := '';
  v_place_part text;
  v_tail text;
  v_title text;
  v_message text;
  v_key text;
  v_id uuid;
  v_notice jsonb;
BEGIN
  IF p_tournament_id IS NULL OR p_entry_id IS NULL THEN
    RETURN false;
  END IF;

  SELECT tp.id, tp.user_id, tp.status, tp.position, tp.prize, tp.bounty_winnings, tp.bounties_collected
    INTO v_tp
    FROM public.tournament_players tp
   WHERE tp.id = p_entry_id
     AND tp.tournament_id = p_tournament_id;
  IF NOT FOUND OR v_tp.user_id IS NULL THEN
    RETURN false;
  END IF;
  v_user_id := v_tp.user_id;

  -- Skip AI Horses and orphan profiles.
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles p
     WHERE p.id = v_user_id
       AND COALESCE((to_jsonb(p)->>'is_horse')::boolean, false) = false
  ) THEN
    RETURN false;
  END IF;

  -- Defer while the player still has another active entry (re-entry) in this tournament.
  IF EXISTS (
    SELECT 1 FROM public.tournament_players tp2
     WHERE tp2.tournament_id = p_tournament_id
       AND tp2.user_id = v_user_id
       AND tp2.id <> p_entry_id
       AND tp2.status IN ('registered', 'playing')
  ) THEN
    RETURN false;
  END IF;

  -- Cashing players receive ONE combined place + bounty summary from trg_ca_notify_tournament_cash.
  IF COALESCE(v_tp.prize, 0) > 0
     OR EXISTS (
       SELECT 1 FROM public.tournament_obligations o
        WHERE o.tournament_id = p_tournament_id
          AND o.user_id = v_user_id
          AND o.kind = 'place'
     ) THEN
    RETURN false;
  END IF;

  SELECT t.id, t.name INTO v_t FROM public.tournaments t WHERE t.id = p_tournament_id;
  IF NOT FOUND THEN
    RETURN false;
  END IF;

  -- Aggregate bounties and top Mystery Bounty across all entries in this tournament.
  SELECT COALESCE(sum(COALESCE(tp2.bounty_winnings, 0)), 0),
         COALESCE(sum(GREATEST(0, COALESCE(tp2.bounties_collected, 0))), 0)::integer,
         COALESCE(max(COALESCE(tp2.mystery_bounty_value, 0)), 0)
    INTO v_bounty_total, v_ko, v_mystery
    FROM public.tournament_players tp2
   WHERE tp2.tournament_id = p_tournament_id
     AND tp2.user_id = v_user_id;

  v_freeroll := public.fn_ca_promo_is_freeroll_tournament(p_tournament_id);
  IF v_freeroll THEN
    SELECT COALESCE(sum(r.amount), 0) INTO v_freeroll_receipts
      FROM public.ca_promo_freeroll_payout_receipts r
     WHERE r.tournament_id = p_tournament_id
       AND r.user_id = v_user_id;
    v_bounty_total := GREATEST(v_bounty_total, COALESCE(v_freeroll_receipts, 0));
  END IF;
  v_bounty_total := round(v_bounty_total, 2);
  v_mystery := round(COALESCE(v_mystery, 0), 2);
  IF v_bounty_total <= 0 THEN
    RETURN false;
  END IF;

  v_key := 'tournament_exit_bounty:' || p_tournament_id::text || ':' || v_user_id::text;
  v_id := smarter_private.notification_producer_id('tournament-exit-bounty', p_tournament_id::text || ':' || v_user_id::text);
  IF EXISTS (
    SELECT 1 FROM public.notifications n
     WHERE n.user_id = v_user_id
       AND n.type = 'tournament_cash'
       AND (n.id = v_id OR n.data->>'notice_key' = v_key)
  ) THEN
    RETURN false;
  END IF;

  v_amt := trim_scale(v_bounty_total)::text;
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
    IF v_mystery > 0 THEN
      v_mystery_part := ' Including A ' || trim_scale(v_mystery)::text || ' '
        || CASE WHEN v_diamond THEN 'Diamond' ELSE 'Chip' END || ' Mystery Bounty';
    END IF;
    v_message := v_place_part || v_amt || ' ' || v_unit || ' In Bounties' || v_ko_part
      || v_mystery_part || '. It Is Already In Your Wallet.';
  END IF;

  v_notice := jsonb_build_object(
    'tournament_id', p_tournament_id,
    'entry_id', p_entry_id,
    'kind', 'bounty_summary',
    'place', v_tp.position,
    'bounty_amount', v_bounty_total,
    'bounties_collected', v_ko,
    'top_mystery_bounty', v_mystery,
    'is_freeroll', v_freeroll,
    'asset', CASE WHEN v_freeroll THEN 'promo_chips' WHEN COALESCE(v_diamond, false) THEN 'diamonds' ELSE 'chips' END,
    'notice_key', v_key
  );

  INSERT INTO public.notifications(id, user_id, type, title, message, data, link)
  VALUES (
    v_id,
    v_user_id,
    'tournament_cash',
    v_title,
    v_message,
    v_notice,
    '/hub/club-arena/tournaments/' || p_tournament_id::text || '?tab=results'
  )
  ON CONFLICT (id) DO NOTHING;

  RETURN true;
END;
$function$;

REVOKE ALL ON FUNCTION smarter_private.notify_tournament_exit_bounty_summary(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

-- 3. Upgrade trg_ca_notify_tournament_cash: lead with total won when bounties > 0, Mystery Bounty highlight, ?tab=results.
CREATE OR REPLACE FUNCTION public.trg_ca_notify_tournament_cash()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- TOURNAMENT_EXIT_SUMMARY_20261227 / TOURNAMENT_EXIT_SUMMARY_V2_20261228
  v_t record;
  v_target text;
  v_diamond boolean;
  v_freeroll boolean := false;
  v_unit text;
  v_bounty_unit text;
  v_total_unit text;
  v_amount_text text;
  v_total_text text;
  v_bounty_total numeric := 0;
  v_ko integer := 0;
  v_mystery numeric := 0;
  v_bounty_part text := '';
  v_mystery_part text := '';
  v_wallet_tail text;
  v_title text;
  v_message text;
  v_link text;
  v_key text;
  v_id uuid;
  v_notice jsonb;
  v_error text;
  v_sqlstate text;
BEGIN
  IF NEW.settled_at IS NULL OR NEW.user_id IS NULL
     OR COALESCE(NEW.amount_paid,0) <= 0
     OR NEW.kind NOT IN ('place','bubble_protection','satellite_remainder','seat') THEN
    RETURN NULL;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.settled_at IS NOT NULL THEN
    RETURN NULL;
  END IF;

  v_id := smarter_private.notification_producer_id('tournament-cash', NEW.id::text);
  BEGIN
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
    v_amount_text := CASE
      WHEN v_freeroll THEN trim_scale(round(NEW.amount_paid, 2))::text
      ELSE to_char(round(NEW.amount_paid), 'FM999,999,999,990')
    END;

    IF NEW.kind = 'place' THEN
      SELECT round(COALESCE(sum(COALESCE(tp.bounty_winnings, 0)), 0), 2),
             COALESCE(sum(GREATEST(0, COALESCE(tp.bounties_collected, 0))), 0)::integer,
             round(COALESCE(max(COALESCE(tp.mystery_bounty_value, 0)), 0), 2)
        INTO v_bounty_total, v_ko, v_mystery
        FROM public.tournament_players tp
       WHERE tp.tournament_id = NEW.tournament_id
         AND tp.user_id = NEW.user_id;
      v_bounty_total := COALESCE(v_bounty_total, 0);
      v_ko := COALESCE(v_ko, 0);
      v_mystery := COALESCE(v_mystery, 0);
      IF v_bounty_total > 0 THEN
        v_bounty_unit := CASE
          WHEN v_freeroll THEN CASE WHEN v_bounty_total = 1 THEN 'Free Chip' ELSE 'Free Chips' END
          WHEN v_diamond THEN CASE WHEN v_bounty_total = 1 THEN 'Diamond' ELSE 'Diamonds' END
          ELSE CASE WHEN v_bounty_total = 1 THEN 'Chip' ELSE 'Chips' END
        END;
        v_total_unit := CASE
          WHEN v_freeroll THEN CASE WHEN round(NEW.amount_paid + v_bounty_total, 2) = 1 THEN 'Free Chip' ELSE 'Free Chips' END
          WHEN v_diamond THEN 'Diamonds'
          ELSE 'Chips'
        END;
        v_total_text := CASE
          WHEN v_freeroll THEN trim_scale(round(NEW.amount_paid + v_bounty_total, 2))::text
          ELSE to_char(round(NEW.amount_paid + v_bounty_total), 'FM999,999,999,990')
        END;
        IF v_mystery > 0 THEN
          v_mystery_part := ', Top Mystery Bounty: ' || trim_scale(v_mystery)::text;
        END IF;
        v_bounty_part := trim_scale(v_bounty_total)::text || ' ' || v_bounty_unit || ' In Bounties'
          || CASE WHEN v_ko > 0
                  THEN format(' (%s %s%s)', v_ko, CASE WHEN v_ko = 1 THEN 'Knockout' ELSE 'Knockouts' END, v_mystery_part)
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

    v_link := '/hub/club-arena/tournaments/' || NEW.tournament_id::text
      || CASE WHEN NEW.kind = 'place' THEN '?tab=results' ELSE '' END;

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
      IF v_bounty_total > 0 THEN
        v_message := format('You Won %s %s In %s: %s %s For First Place + %s. %s',
          v_total_text, v_total_unit, COALESCE(v_t.name, 'Your Tournament'),
          v_amount_text, v_unit, v_bounty_part, v_wallet_tail);
      ELSE
        v_message := format('You Won %s %s For First Place In %s. %s',
          v_amount_text, v_unit, COALESCE(v_t.name, 'Your Tournament'), v_wallet_tail);
      END IF;
    ELSE
      v_title := format('You Finished %s', public.fn_ca_ordinal(NEW.place));
      IF v_bounty_total > 0 THEN
        v_message := format('You Won %s %s In %s: %s %s For %s Place + %s. %s',
          v_total_text, v_total_unit, COALESCE(v_t.name, 'Your Tournament'),
          v_amount_text, v_unit, public.fn_ca_ordinal(NEW.place), v_bounty_part, v_wallet_tail);
      ELSE
        v_message := format('You Won %s %s For %s Place In %s. %s',
          v_amount_text, v_unit, public.fn_ca_ordinal(NEW.place), COALESCE(v_t.name, 'Your Tournament'), v_wallet_tail);
      END IF;
    END IF;

    v_notice := jsonb_build_object(
      'user_id', NEW.user_id, 'type', 'tournament_cash', 'title', v_title, 'message', v_message,
      'link', v_link,
      'data', jsonb_build_object(
        'obligation_id', NEW.id,
        'tournament_id', NEW.tournament_id,
        'kind', NEW.kind,
        'place', NEW.place,
        'amount', NEW.amount_paid,
        'bounty_amount', v_bounty_total,
        'bounties_collected', v_ko,
        'top_mystery_bounty', v_mystery,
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

-- 4. Read-only regression canary for tournament promo/bounty notification spam.
--    Uses a direct single-user index lookup on idx_notifications_user_type_read when p_user_id
--    is supplied (e.g. install probe or targeted check), and drives from
--    idx_tournament_players_registered_at -> idx_notifications_user_type_read when p_user_id IS NULL.
CREATE OR REPLACE FUNCTION smarter_private.fn_ca_tournament_notif_spam_canary(
  p_lookback interval DEFAULT interval '24 hours',
  p_user_id uuid DEFAULT NULL
)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_leaked bigint := 0;
  v_dups   bigint := 0;
BEGIN
  IF p_user_id IS NOT NULL THEN
    SELECT count(*)
      INTO v_leaked
      FROM public.notifications n
      JOIN public.ca_promo_play_through_grants g
        ON g.id = CASE
             WHEN (n.data->>'grant_id') ~ '^[0-9a-f-]{36}$' THEN (n.data->>'grant_id')::uuid
           END
       AND g.user_id = p_user_id
     WHERE n.user_id = p_user_id
       AND n.type = 'promo_play_through'
       AND n.created_at >= now() - p_lookback
       AND n.title = 'Promo Chips Received'
       AND (
         g.source_ref LIKE 'free_buy_funding:%'
         OR g.source_ref LIKE 'freeroll_win:%'
         OR g.source_ref LIKE 'promo_ticket_redeem:%'
         OR g.source_ref LIKE 'union_promo_ticket_redeem:%'
         OR g.source_kind IN ('bounty_prize', 'promo_ticket_redeem')
       );

    SELECT count(*)
      INTO v_dups
      FROM (
        SELECT n.user_id, n.data->>'tournament_id' AS tid
          FROM public.notifications n
         WHERE n.user_id = p_user_id
           AND n.type = 'tournament_cash'
           AND n.created_at >= now() - p_lookback
           AND n.data->>'kind' IN ('place', 'bounty_summary')
           AND NULLIF(n.data->>'tournament_id', '') IS NOT NULL
         GROUP BY 1, 2
        HAVING count(*) > 1
      ) dup;
  ELSE
    WITH recent_users AS (
      SELECT DISTINCT tp.user_id
        FROM public.tournament_players tp
       WHERE tp.registered_at >= now() - p_lookback - interval '24 hours'
    )
    SELECT count(*)
      INTO v_leaked
      FROM recent_users u
      JOIN public.notifications n
        ON n.user_id = u.user_id
       AND n.type = 'promo_play_through'
       AND n.created_at >= now() - p_lookback
      JOIN public.ca_promo_play_through_grants g
        ON g.id = CASE
             WHEN (n.data->>'grant_id') ~ '^[0-9a-f-]{36}$' THEN (n.data->>'grant_id')::uuid
           END
       AND g.user_id = n.user_id
     WHERE n.title = 'Promo Chips Received'
       AND (
         g.source_ref LIKE 'free_buy_funding:%'
         OR g.source_ref LIKE 'freeroll_win:%'
         OR g.source_ref LIKE 'promo_ticket_redeem:%'
         OR g.source_ref LIKE 'union_promo_ticket_redeem:%'
         OR g.source_kind IN ('bounty_prize', 'promo_ticket_redeem')
       );

    WITH recent_users AS (
      SELECT DISTINCT tp.user_id
        FROM public.tournament_players tp
       WHERE tp.registered_at >= now() - p_lookback - interval '24 hours'
    )
    SELECT count(*)
      INTO v_dups
      FROM (
        SELECT n.user_id, n.data->>'tournament_id' AS tid
          FROM recent_users u
          JOIN public.notifications n
            ON n.user_id = u.user_id
           AND n.type = 'tournament_cash'
           AND n.created_at >= now() - p_lookback
         WHERE n.data->>'kind' IN ('place', 'bounty_summary')
           AND NULLIF(n.data->>'tournament_id', '') IS NOT NULL
         GROUP BY 1, 2
        HAVING count(*) > 1
      ) dup;
  END IF;

  RETURN jsonb_build_object(
    'checked_at', now(),
    'lookback', p_lookback::text,
    'leaked_per_tx_promo_count', v_leaked,
    'duplicate_tournament_summary_count', v_dups
  );
END;
$function$;

REVOKE ALL ON FUNCTION smarter_private.fn_ca_tournament_notif_spam_canary(interval, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.fn_ca_tournament_notif_spam_canary(interval, uuid) TO service_role;

-- 5. One-time cleanup: mark historical pre-2026-12-28 10:22 UTC unread freeroll/free-buy
--    "Promo Chips Received" spam rows as read (touches zero grants or chip balances).
--    Iterates per affected user_id so every UPDATE binds all 4 leading columns of
--    idx_notifications_user_type_read (user_id, type, read, created_at) with zero Seq Scan on notifications.
DO $cleanup$
DECLARE
  v_uid uuid;
BEGIN
  FOR v_uid IN
    SELECT DISTINCT g.user_id
      FROM public.ca_promo_play_through_grants g
     WHERE g.granted_at < '2026-12-28 10:22:00+00'::timestamptz
       AND (
         g.source_ref LIKE 'free_buy_funding:%'
         OR g.source_ref LIKE 'freeroll_win:%'
         OR g.source_ref LIKE 'promo_ticket_redeem:%'
         OR g.source_ref LIKE 'union_promo_ticket_redeem:%'
         OR g.source_kind IN ('bounty_prize', 'promo_ticket_redeem')
       )
  LOOP
    UPDATE public.notifications n
       SET is_read = true,
           read = true
      FROM public.ca_promo_play_through_grants g
     WHERE n.user_id = v_uid
       AND n.type = 'promo_play_through'
       AND n.read = false
       AND n.created_at < '2026-12-28 10:22:00+00'::timestamptz
       AND n.title = 'Promo Chips Received'
       AND g.id = CASE
             WHEN (n.data->>'grant_id') ~ '^[0-9a-f-]{36}$' THEN (n.data->>'grant_id')::uuid
           END
       AND g.user_id = v_uid
       AND (
         g.source_ref LIKE 'free_buy_funding:%'
         OR g.source_ref LIKE 'freeroll_win:%'
         OR g.source_ref LIKE 'promo_ticket_redeem:%'
         OR g.source_ref LIKE 'union_promo_ticket_redeem:%'
         OR g.source_kind IN ('bounty_prize', 'promo_ticket_redeem')
       );
  END LOOP;
END $cleanup$;

-- @probe-for: smarter_private.notify_tournament_exit_bounty_summary
DO $probe$
BEGIN
  BEGIN
    IF smarter_private.notify_tournament_exit_bounty_summary(
         '00000000-0000-0000-0000-000000000000'::uuid,
         '00000000-0000-0000-0000-000000000000'::uuid
       ) IS NOT FALSE THEN
      RAISE EXCEPTION 'notify_tournament_exit_bounty_summary probe failed';
    END IF;
    RAISE EXCEPTION 'probe-unwind';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
  END;
END $probe$;

-- @probe-for: smarter_private.fn_ca_tournament_notif_spam_canary
DO $probe$
DECLARE v jsonb;
BEGIN
  BEGIN
    v := smarter_private.fn_ca_tournament_notif_spam_canary(
           interval '1 minute',
           '00000000-0000-0000-0000-000000000000'::uuid
         );
    IF NOT (v ? 'leaked_per_tx_promo_count' AND v ? 'duplicate_tournament_summary_count') THEN
      RAISE EXCEPTION 'fn_ca_tournament_notif_spam_canary probe failed: %', v;
    END IF;
    RAISE EXCEPTION 'probe-unwind';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
  END;
END $probe$;

COMMIT;
