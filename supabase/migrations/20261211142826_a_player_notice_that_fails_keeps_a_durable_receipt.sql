-- 20261211142826_a_player_notice_that_fails_keeps_a_durable_receipt.sql
--
-- Version reserved by scripts/new-migration.mjs.
--
-- A PLAYER NOTICE THAT FAILS KEEPS A DURABLE RECEIPT (notification producer
-- audit, 2026-12-11, lane L1; inventory in
-- docs/checkpoints/2026-12-11-notification-producer-audit.md).
--
-- WHAT WAS WRONG. Five producers that tell a player about money or a prize
-- write their notice in a subtransaction that swallows every error with a
-- RAISE WARNING:
--   trg_ca_notify_tournament_cash        (tournament place, bubble, satellite cash)
--   trg_ca_notify_satellite_seat_award   (a satellite seat or seat ticket)
--   fn_ca_ticket_tells_its_holder        (a ticket arrived)
--   fn_cashier_cancel_ticket_with_reason (a ticket was taken back)
--   fn_notify_achievement_unlocked       (an achievement and its Diamonds)
-- Keeping the money when the notice fails is right. Keeping NOTHING about the
-- notice is the defect: the warning goes to a server log nobody reads, the
-- payment commits, and the player is never told. No row says a notice was
-- owed, no alert reaches the Production Alerts fleet, and the original event
-- (a settled obligation, an inserted award or ticket, an unlock) never fires
-- again, so nothing can ever retry it. fn_cashier_cancel_ticket_with_reason is
-- worse: its notice is gated on the take-back reason row, so the reason row
-- (an unrelated record) is read as proof the holder was told, and a replay of
-- the request finds the reason and skips the notice for good.
--
-- Production readback on 2026-12-11 (read-only): over 14 days 9,449 place,
-- 311 satellite-remainder and 2 bubble obligations settled; every one has its
-- notice or its push_outbox row (the four with no notice row today were
-- deleted by their players after delivery: each has a tournament_cash
-- push_outbox row). The 3 achievements without a notice likewise each have an
-- achievement push. So no player was measured as missed: this closes a
-- structurally certain loss path before it costs one, not after.
--
-- WHAT THIS DOES.
--   1. smarter_private.notification_producer_receipts: one row per notice
--      that could not be written, keyed by (producer, event_key) with the
--      stable notification id md5('notice:'||producer||':'||event_key). It
--      stores the complete notice that was owed. It is written in the SAME
--      transaction as the money, after the notice's own subtransaction rolled
--      back, so it commits exactly when the payment commits.
--   2. Each failure raises one Production Alerts event (source
--      notification-producers), addressed to the fleet.
--   3. Every one of the five producers now writes its notice under that
--      stable id with ON CONFLICT (id) DO NOTHING (a concurrent duplicate is
--      one notice, never a false failure) and proves the row exists before it
--      counts as written (a BEFORE trigger can drop an INSERT silently).
--   4. public.fn_notification_producer_redeliver(uuid): the explicit, finite
--      operation an operator runs for ONE failed receipt after fixing its
--      cause. It writes the stored notice under the same id (never twice),
--      marks the receipt delivered and resolves its alert. Service role only.
--      No cron, watcher, sweep or scheduled retry calls it; nothing here is
--      scheduled (CLAUDE.md 10.12).
-- Nothing here moves a chip, a Diamond, a seat or a ticket. The success path
-- of every producer writes no extra row.
--
-- Pre-image: each replaced function's live body (md5 of prosrc, read
-- 2026-12-11) must be unchanged, or the file refuses rather than overwrite a
-- concurrent fix.
--
-- @live-proof: SELECT to_regclass('smarter_private.notification_producer_receipts') IS NOT NULL AND to_regprocedure('smarter_private.notification_producer_failed(text,text,jsonb,text,text)') IS NOT NULL AND to_regprocedure('public.fn_notification_producer_redeliver(uuid)') IS NOT NULL AND NOT has_function_privilege('authenticated','public.fn_notification_producer_redeliver(uuid)','EXECUTE') AND NOT has_function_privilege('anon','public.fn_notification_producer_redeliver(uuid)','EXECUTE') AND has_function_privilege('service_role','public.fn_notification_producer_redeliver(uuid)','EXECUTE') AND position('notification_producer_failed' in (SELECT prosrc FROM pg_proc WHERE oid='public.trg_ca_notify_tournament_cash()'::regprocedure)) > 0 AS ok;
-- periodic-work: none added.

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
DECLARE v_expected record; v_oid regprocedure;
BEGIN
  FOR v_expected IN
    SELECT * FROM (VALUES
      ('public.trg_ca_notify_tournament_cash()','8c11381b59a15297f9a320db8aa1e15d'),
      ('public.trg_ca_notify_satellite_seat_award()','42704388c7364834a3db21e0b03d72ab'),
      ('public.fn_ca_ticket_tells_its_holder()','aa5b013c4ee9667de4990a5aa367d050'),
      ('public.fn_cashier_cancel_ticket_with_reason(uuid,text)','872e5878ffdd82838e593c470f7bdf94'),
      ('public.fn_notify_achievement_unlocked()','5c896badb546e2646a7b253536e2341f')
    ) AS e(signature, body_md5)
  LOOP
    v_oid := to_regprocedure(v_expected.signature);
    IF v_oid IS NULL THEN
      RAISE EXCEPTION 'notification_producer_preimage_missing: %', v_expected.signature
        USING ERRCODE = '55000';
    END IF;
    -- A replay of this file finds its own bodies, which call the receipt.
    IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = v_oid) IS DISTINCT FROM v_expected.body_md5
       AND position('notification_producer_failed' IN (SELECT p.prosrc FROM pg_proc p WHERE p.oid = v_oid)) = 0 THEN
      RAISE EXCEPTION 'notification_producer_preimage_changed: %', v_expected.signature
        USING ERRCODE = '55000';
    END IF;
  END LOOP;
END;
$preimage$;

-- No foreign key to any live table: an orphan receipt is harmless, a lock on
-- notifications or tournament_obligations is not (CLAUDE.md section 2 rule 7).
CREATE TABLE IF NOT EXISTS smarter_private.notification_producer_receipts (
  notification_id uuid PRIMARY KEY,
  producer text NOT NULL CHECK (producer ~ '^[a-z][a-z0-9-]*$'),
  event_key text NOT NULL CHECK (length(event_key) BETWEEN 1 AND 300),
  recipient_user_id uuid,
  notice jsonb CHECK (notice IS NULL OR jsonb_typeof(notice) = 'object'),
  state text NOT NULL DEFAULT 'failed' CHECK (state IN ('failed', 'delivered')),
  attempts integer NOT NULL DEFAULT 1 CHECK (attempts >= 1),
  last_error text,
  last_sqlstate text CHECK (last_sqlstate IS NULL OR length(last_sqlstate) = 5),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  delivered_at timestamptz,
  UNIQUE (producer, event_key),
  CHECK ((state = 'delivered') = (delivered_at IS NOT NULL))
);
ALTER TABLE smarter_private.notification_producer_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE smarter_private.notification_producer_receipts FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE smarter_private.notification_producer_receipts TO service_role;

-- The one identity a producer's notice has, before and after a failure.
CREATE OR REPLACE FUNCTION smarter_private.notification_producer_id(p_producer text, p_event_key text)
RETURNS uuid
LANGUAGE sql
IMMUTABLE
SET search_path TO 'pg_catalog'
AS $function$
  SELECT md5('notice:' || p_producer || ':' || p_event_key)::uuid
$function$;
REVOKE ALL ON FUNCTION smarter_private.notification_producer_id(text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.notification_producer_id(text,text) TO service_role;

-- Called from a producer's exception handler, after its notice subtransaction
-- rolled back. Commits with the money. Never raises for an alert failure.
CREATE OR REPLACE FUNCTION smarter_private.notification_producer_failed(
  p_producer text, p_event_key text, p_notice jsonb, p_sqlstate text, p_error text
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'smarter_private'
AS $function$
DECLARE
  v_id uuid;
  v_recipient uuid;
  v_notice jsonb;
BEGIN
  IF p_producer IS NULL OR p_event_key IS NULL THEN RETURN NULL; END IF;
  v_id := smarter_private.notification_producer_id(p_producer, p_event_key);
  v_notice := CASE WHEN jsonb_typeof(p_notice) = 'object' THEN p_notice END;
  BEGIN
    v_recipient := (v_notice ->> 'user_id')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    v_recipient := NULL;
  END;

  INSERT INTO smarter_private.notification_producer_receipts AS r
    (notification_id, producer, event_key, recipient_user_id, notice, last_error, last_sqlstate)
  VALUES
    (v_id, p_producer, p_event_key, v_recipient, v_notice, left(p_error, 2000),
     CASE WHEN length(p_sqlstate) = 5 THEN p_sqlstate END)
  ON CONFLICT (notification_id) DO UPDATE
     SET attempts = r.attempts + 1,
         notice = COALESCE(EXCLUDED.notice, r.notice),
         recipient_user_id = COALESCE(EXCLUDED.recipient_user_id, r.recipient_user_id),
         last_error = EXCLUDED.last_error,
         last_sqlstate = EXCLUDED.last_sqlstate,
         updated_at = clock_timestamp()
   WHERE r.state = 'failed';

  BEGIN
    PERFORM public.fn_record_operational_alert(
      'notification-producers', 'notice-failed:' || v_id::text,
      'PlayerNotificationNotWritten', 'firing', 'warning',
      jsonb_build_object(
        'producer', p_producer, 'event_key', p_event_key,
        'notification_id', v_id, 'recipient_user_id', v_recipient,
        'sqlstate', p_sqlstate, 'error', left(p_error, 1000),
        'summary', 'A player action committed but its notice could not be written. Fix the cause, then run public.fn_notification_producer_redeliver(notification_id) once.',
        'target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca'));
  EXCEPTION WHEN OTHERS THEN
    -- The receipt above is authoritative even when alert intake also fails.
    RAISE WARNING 'notification_producer_alert_failed for % SQLSTATE=%', v_id, SQLSTATE;
  END;
  RETURN v_id;
END;
$function$;
REVOKE ALL ON FUNCTION smarter_private.notification_producer_failed(text,text,jsonb,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.notification_producer_failed(text,text,jsonb,text,text) TO service_role;

-- The explicit, finite delivery of ONE failed receipt, run by an operator
-- after the cause is fixed. Same id, so it can never write a second notice.
CREATE OR REPLACE FUNCTION public.fn_notification_producer_redeliver(p_notification_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'smarter_private'
AS $function$
DECLARE
  v_r smarter_private.notification_producer_receipts%ROWTYPE;
  v_n public.notifications%ROWTYPE;
  v_error text;
  v_sqlstate text;
BEGIN
  SELECT * INTO v_r FROM smarter_private.notification_producer_receipts
   WHERE notification_id = p_notification_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'receipt_not_found');
  END IF;
  IF v_r.state = 'delivered' THEN
    RETURN jsonb_build_object('ok', true, 'replayed', true, 'notification_id', v_r.notification_id);
  END IF;
  IF v_r.notice IS NULL OR v_r.recipient_user_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'notice_never_rendered',
                              'notification_id', v_r.notification_id);
  END IF;

  v_n := jsonb_populate_record(NULL::public.notifications, v_r.notice);
  BEGIN
    INSERT INTO public.notifications (id, user_id, type, title, message, data, link, action_url, actor_id)
    VALUES (v_r.notification_id, v_r.recipient_user_id, v_n.type, v_n.title, v_n.message,
            COALESCE(v_n.data, '{}'::jsonb) || jsonb_build_object('delayed_notice', true),
            v_n.link, v_n.action_url, v_n.actor_id)
    ON CONFLICT (id) DO NOTHING;
    IF NOT EXISTS (SELECT 1 FROM public.notifications n
                    WHERE n.id = v_r.notification_id AND n.user_id = v_r.recipient_user_id) THEN
      RAISE EXCEPTION 'notification_producer_notice_not_stored' USING ERRCODE = '23514';
    END IF;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_error = MESSAGE_TEXT, v_sqlstate = RETURNED_SQLSTATE;
    UPDATE smarter_private.notification_producer_receipts
       SET attempts = attempts + 1, last_error = left(v_error, 2000),
           last_sqlstate = v_sqlstate, updated_at = clock_timestamp()
     WHERE notification_id = v_r.notification_id;
    RETURN jsonb_build_object('ok', false, 'reason', 'notice_not_written',
                              'sqlstate', v_sqlstate, 'error', left(v_error, 500),
                              'notification_id', v_r.notification_id);
  END;

  UPDATE smarter_private.notification_producer_receipts
     SET state = 'delivered', delivered_at = clock_timestamp(), updated_at = clock_timestamp(),
         last_error = NULL, last_sqlstate = NULL
   WHERE notification_id = v_r.notification_id;
  BEGIN
    -- Resolve only this receipt's own alert; keep its original evidence.
    UPDATE public.operational_alert_events
       SET status = 'resolved',
           payload = COALESCE(payload, '{}'::jsonb) || jsonb_build_object(
             'resolved_at', clock_timestamp(),
             'recovery_summary', 'The owed player notice was written under its original id.')
     WHERE source = 'notification-producers'
       AND event_key = 'notice-failed:' || v_r.notification_id::text
       AND status = 'firing';
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'notification_producer_resolution_failed for % SQLSTATE=%', v_r.notification_id, SQLSTATE;
  END;
  RETURN jsonb_build_object('ok', true, 'replayed', false, 'notification_id', v_r.notification_id);
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_notification_producer_redeliver(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_notification_producer_redeliver(uuid) TO service_role;

-- ---------------------------------------------------------------------------
-- 1. Tournament cash. Unchanged wording, dedupe and transition rule.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.trg_ca_notify_tournament_cash()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_t record;
  v_target text;
  v_diamond boolean;
  v_unit text;
  v_amount_text text;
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
    v_unit := CASE WHEN v_diamond THEN 'Diamonds' ELSE 'Chips' END;
    /* THE NOTICE PRINTS THE LADDER'S FIGURE (Dan 2026-11-01). Whole, rounded
       to the nearest chip or Diamond, exactly as every tournament surface
       prints a prize - never a decimal, never a second number for one
       payment. The wallet ledger keeps the exact amount. */
    v_amount_text := to_char(round(NEW.amount_paid), 'FM999,999,999,990');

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
      v_message := format('You Won %s %s For First Place In %s. It Is Already In Your Wallet.',
        v_amount_text, v_unit, COALESCE(v_t.name, 'Your Tournament'));
    ELSE
      v_title := format('You Finished %s', public.fn_ca_ordinal(NEW.place));
      v_message := format('You Won %s %s For %s Place In %s. It Is Already In Your Wallet.',
        v_amount_text, v_unit, public.fn_ca_ordinal(NEW.place), COALESCE(v_t.name, 'Your Tournament'));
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
        'asset', CASE WHEN v_diamond THEN 'diamonds' ELSE 'chips' END)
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
GRANT EXECUTE ON FUNCTION public.trg_ca_notify_tournament_cash() TO service_role;

-- ---------------------------------------------------------------------------
-- 2. Satellite seat or seat ticket.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.trg_ca_notify_satellite_seat_award()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_key text;
  v_satellite text;
  v_target_id uuid;
  v_target text;
  v_title text;
  v_message text;
  v_id uuid;
  v_notice jsonb;
  v_error text;
  v_sqlstate text;
BEGIN
  -- A cash delivery is told by its own obligation notice.
  IF NEW.user_id IS NULL OR NEW.delivery_kind NOT IN ('seat', 'ticket') THEN
    RETURN NULL;
  END IF;
  v_key := 'satellite_seat:' || NEW.tournament_id::text || ':' || NEW.user_id::text;
  v_id := smarter_private.notification_producer_id('satellite-seat', v_key);
  /* A notice can never cost a player their seat: its own subtransaction. A
     failure is a durable receipt and an alert, never a rollback of the award. */
  BEGIN
    IF EXISTS (SELECT 1 FROM public.notifications n
                WHERE n.user_id = NEW.user_id
                  AND n.type = 'tournament_cash'
                  AND n.data->>'notice_key' = v_key) THEN
      RETURN NULL;
    END IF;
    SELECT s.name, COALESCE(s.satellite_target_id, s.satellite_target)
      INTO v_satellite, v_target_id
      FROM public.tournaments s WHERE s.id = NEW.tournament_id;
    SELECT t.name INTO v_target FROM public.tournaments t WHERE t.id = v_target_id;
    v_title := format('You Won A Seat Into %s', COALESCE(v_target, 'The Target Event'));
    v_message := CASE WHEN NEW.delivery_kind = 'ticket'
      THEN format('You Won A Seat Into %s From %s. Your Ticket Is Ready To Use.',
                  COALESCE(v_target, 'The Target Event'), COALESCE(v_satellite, 'Your Satellite'))
      ELSE format('You Won A Seat Into %s From %s. You Are Registered.',
                  COALESCE(v_target, 'The Target Event'), COALESCE(v_satellite, 'Your Satellite'))
    END;
    v_notice := jsonb_build_object(
      'user_id', NEW.user_id, 'type', 'tournament_cash', 'title', v_title, 'message', v_message,
      'link', '/hub/club-arena/tournaments/' || COALESCE(v_target_id, NEW.tournament_id)::text,
      'data', jsonb_build_object(
        'notice_key', v_key,
        'tournament_id', NEW.tournament_id,
        'target_tournament_id', v_target_id,
        'kind', 'seat',
        'delivery_kind', NEW.delivery_kind,
        'place', NEW.place,
        'amount', NEW.amount,
        'asset', CASE WHEN public.fn_poker_diamond_tournament(NEW.tournament_id)
                      THEN 'diamonds' ELSE 'chips' END));
    INSERT INTO public.notifications(id, user_id, type, title, message, data, link)
    VALUES (v_id, NEW.user_id, 'tournament_cash', v_title, v_message,
      v_notice->'data', v_notice->>'link')
    ON CONFLICT (id) DO NOTHING;
    IF NOT EXISTS (SELECT 1 FROM public.notifications n WHERE n.id = v_id AND n.user_id = NEW.user_id) THEN
      RAISE EXCEPTION 'satellite_seat_notice_not_stored' USING ERRCODE = '23514';
    END IF;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_error = MESSAGE_TEXT, v_sqlstate = RETURNED_SQLSTATE;
    BEGIN
      PERFORM smarter_private.notification_producer_failed(
        'satellite-seat', v_key, v_notice, v_sqlstate, v_error);
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'satellite seat notice for % in % failed and its receipt failed: % / %',
        NEW.user_id, NEW.tournament_id, v_error, SQLERRM;
    END;
  END;
  RETURN NULL;
END;
$function$;
REVOKE ALL ON FUNCTION public.trg_ca_notify_satellite_seat_award() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.trg_ca_notify_satellite_seat_award() TO service_role;

-- ---------------------------------------------------------------------------
-- 3. A ticket arrived.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_ca_ticket_tells_its_holder()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_club_name text;
  v_value text;
  v_id uuid;
  v_notice jsonb;
  v_error text;
  v_sqlstate text;
BEGIN
  IF NEW.holder_id IS NULL OR COALESCE(NEW.status, 'issued') <> 'issued'
     OR NEW.holder_id IS NOT DISTINCT FROM NEW.issued_by THEN
    RETURN NULL;
  END IF;
  v_id := smarter_private.notification_producer_id('ticket-received', NEW.id::text);
  BEGIN
    SELECT c.name INTO v_club_name FROM public.clubs c WHERE c.id = NEW.club_id;
    v_value := to_char(NEW.value, 'FM999,999,999,990.00');
    v_notice := jsonb_build_object(
      'user_id', NEW.holder_id,
      'type', 'ticket_received',
      'title', 'Ticket Received',
      'message', CASE
        WHEN NEW.redemption_mode = 'tournament_entry_only' THEN
          format('You Won A %s Chip Tournament Entry Ticket In %s. It Is Waiting In Your Cashier Under Tickets.',
                 v_value, COALESCE(v_club_name, 'Your Club'))
        ELSE
          format('%s Sent You A %s Chip Ticket In %s. It Is Waiting In Your Cashier Under Tickets.',
                 COALESCE(public.fn_player_display_name(NEW.issued_by), 'Your Club'),
                 v_value, COALESCE(v_club_name, 'Your Club'))
      END,
      'link', '/hub/club-arena/clubs/' || NEW.club_id::text || '/cashier?tab=tickets',
      'data', jsonb_build_object('ticket_id', NEW.id, 'club_id', NEW.club_id, 'value', NEW.value,
                                 'redemption_mode', NEW.redemption_mode),
      'actor_id', NEW.issued_by);
    INSERT INTO public.notifications (id, user_id, type, title, message, link, data, actor_id)
    VALUES (v_id, NEW.holder_id, 'ticket_received', 'Ticket Received', v_notice->>'message',
            v_notice->>'link', v_notice->'data', NEW.issued_by)
    ON CONFLICT (id) DO NOTHING;
    IF NOT EXISTS (SELECT 1 FROM public.notifications n WHERE n.id = v_id AND n.user_id = NEW.holder_id) THEN
      RAISE EXCEPTION 'ticket_received_notice_not_stored' USING ERRCODE = '23514';
    END IF;
  EXCEPTION WHEN OTHERS THEN
    -- The ticket is the money; the notice is not. A notice that cannot be
    -- written never rolls back a send or a satellite award. It keeps a receipt.
    GET STACKED DIAGNOSTICS v_error = MESSAGE_TEXT, v_sqlstate = RETURNED_SQLSTATE;
    BEGIN
      PERFORM smarter_private.notification_producer_failed(
        'ticket-received', NEW.id::text, v_notice, v_sqlstate, v_error);
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'ticket % issued but its holder notice and receipt failed: % / %',
        NEW.id, v_error, SQLERRM;
    END;
  END;
  RETURN NULL;
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_ticket_tells_its_holder() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_ticket_tells_its_holder() TO service_role;

-- ---------------------------------------------------------------------------
-- 4. A ticket was taken back. The reason row is no longer read as proof the
--    holder was told: a failed notice keeps its own receipt.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_cashier_cancel_ticket_with_reason(p_ticket_id uuid, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_me uuid := auth.uid();
  v_reason text := btrim(regexp_replace(COALESCE(p_reason, ''), '\s+', ' ', 'g'));
  v_t public.tournament_tickets%ROWTYPE;
  v_result jsonb;
  v_recorded uuid;
  v_club_name text;
  v_id uuid;
  v_notice jsonb;
  v_error text;
  v_sqlstate text;
BEGIN
  IF v_me IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Not Authenticated');
  END IF;
  IF char_length(v_reason) < 3 OR char_length(v_reason) > 200 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Give A Reason Between 3 And 200 Characters');
  END IF;
  SELECT * INTO v_t FROM public.tournament_tickets WHERE id = p_ticket_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Ticket Not Found');
  END IF;
  IF v_t.issued_by IS DISTINCT FROM v_me THEN
    RETURN jsonb_build_object('success', false, 'error', 'Only The Issuer May Cancel A Ticket');
  END IF;

  -- The existing door moves the escrow, writes the receipt and replays.
  v_result := public.fn_cancel_tournament_ticket(p_ticket_id);
  IF COALESCE((v_result ->> 'success')::boolean, false) IS NOT TRUE THEN
    RETURN v_result;
  END IF;

  INSERT INTO public.ca_ticket_cancel_reasons
    (ticket_id, club_id, cancelled_by, holder_id, value, reason)
  VALUES (v_t.id, v_t.club_id, v_me, v_t.holder_id, v_t.value, v_reason)
  ON CONFLICT (ticket_id) DO NOTHING
  RETURNING ticket_id INTO v_recorded;

  -- One notice per take-back: a replay finds the reason already kept. A
  -- notice that failed the first time is not lost to that rule: it holds its
  -- own receipt under the same notice id.
  IF v_recorded IS NOT NULL AND v_t.holder_id IS DISTINCT FROM v_me THEN
    v_id := smarter_private.notification_producer_id('ticket-cancelled', v_t.id::text);
    BEGIN
      SELECT c.name INTO v_club_name FROM public.clubs c WHERE c.id = v_t.club_id;
      v_notice := jsonb_build_object(
        'user_id', v_t.holder_id,
        'type', 'ticket_cancelled',
        'title', 'Ticket Taken Back',
        'message', format('%s Took Back Your %s Chip Ticket In %s. Reason: %s',
               COALESCE(public.fn_player_display_name(v_me), 'Your Agent'),
               to_char(v_t.value, 'FM999,999,999,990.00'),
               COALESCE(v_club_name, 'Your Club'),
               v_reason),
        'link', '/hub/club-arena/clubs/' || v_t.club_id::text || '/cashier?tab=tickets',
        'data', jsonb_build_object('ticket_id', v_t.id, 'club_id', v_t.club_id,
                                   'value', v_t.value, 'reason', v_reason),
        'actor_id', v_me);
      INSERT INTO public.notifications (id, user_id, type, title, message, link, data, actor_id)
      VALUES (v_id, v_t.holder_id, 'ticket_cancelled', 'Ticket Taken Back', v_notice->>'message',
              v_notice->>'link', v_notice->'data', v_me)
      ON CONFLICT (id) DO NOTHING;
      IF NOT EXISTS (SELECT 1 FROM public.notifications n WHERE n.id = v_id AND n.user_id = v_t.holder_id) THEN
        RAISE EXCEPTION 'ticket_cancelled_notice_not_stored' USING ERRCODE = '23514';
      END IF;
    EXCEPTION WHEN OTHERS THEN
      -- The take-back is complete and its reason is kept; a notice that cannot
      -- be written must not undo it. It keeps a receipt and raises an alert.
      GET STACKED DIAGNOSTICS v_error = MESSAGE_TEXT, v_sqlstate = RETURNED_SQLSTATE;
      BEGIN
        PERFORM smarter_private.notification_producer_failed(
          'ticket-cancelled', v_t.id::text, v_notice, v_sqlstate, v_error);
      EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'ticket % taken back but its holder notice and receipt failed: % / %',
          v_t.id, v_error, SQLERRM;
      END;
    END;
  END IF;

  RETURN v_result || jsonb_build_object('reason', v_reason);
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_cashier_cancel_ticket_with_reason(uuid,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_cashier_cancel_ticket_with_reason(uuid,text) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 5. An achievement unlocked.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_notify_achievement_unlocked()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_name     text;
  v_paid     text;
  v_diamonds integer := 0;
  v_key      text;
  v_id       uuid;
  v_notice   jsonb;
  v_error    text;
  v_sqlstate text;
BEGIN
  -- Transition only: NULL -> non-NULL. On INSERT, OLD is NULL.
  IF NEW.unlocked_at IS NULL THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.unlocked_at IS NOT NULL THEN
    RETURN NEW;
  END IF;
  IF NEW.user_id IS NULL THEN
    RETURN NEW;
  END IF;

  v_key := NEW.user_id::text || ':' || NEW.achievement_id::text;
  v_id := smarter_private.notification_producer_id('achievement', v_key);
  BEGIN
    SELECT d.name INTO v_name
      FROM public.training_achievement_definitions d
     WHERE d.id::text = NEW.achievement_id::text;

    -- fn_achievement_unlock_server writes '<achievement id>:<diamonds credited>'
    -- just before the row, for this transaction only. Nothing else sets it.
    v_paid := current_setting('ca.achievement_diamonds_awarded', true);
    IF v_paid LIKE NEW.achievement_id::text || ':%'
       AND split_part(v_paid, ':', 2) ~ '^[0-9]{1,9}$' THEN
      v_diamonds := split_part(v_paid, ':', 2)::integer;
    END IF;

    v_notice := jsonb_build_object(
      'user_id', NEW.user_id,
      'type', 'achievement',
      'title', 'Achievement Unlocked',
      'message', COALESCE(NULLIF(btrim(v_name), ''), NEW.achievement_id::text)
        || CASE WHEN v_diamonds > 0
                THEN ': +' || to_char(v_diamonds, 'FM999,999,999') || ' Diamonds'
                ELSE '' END,
      'data', jsonb_build_object(
        'achievement_id', NEW.achievement_id,
        'achievement_name', COALESCE(NULLIF(btrim(v_name), ''), NEW.achievement_id::text),
        'diamonds_awarded', v_diamonds));
    INSERT INTO public.notifications (id, user_id, type, title, message, data)
    VALUES (v_id, NEW.user_id, 'achievement', 'Achievement Unlocked',
            v_notice->>'message', v_notice->'data')
    ON CONFLICT (id) DO NOTHING;
    IF NOT EXISTS (SELECT 1 FROM public.notifications n WHERE n.id = v_id AND n.user_id = NEW.user_id) THEN
      RAISE EXCEPTION 'achievement_notice_not_stored' USING ERRCODE = '23514';
    END IF;
  EXCEPTION WHEN OTHERS THEN
    -- A player earned the achievement. Failing to announce it must never undo
    -- it, and must never fail the write that earned it. It keeps a receipt.
    GET STACKED DIAGNOSTICS v_error = MESSAGE_TEXT, v_sqlstate = RETURNED_SQLSTATE;
    BEGIN
      PERFORM smarter_private.notification_producer_failed(
        'achievement', v_key, v_notice, v_sqlstate, v_error);
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'fn_notify_achievement_unlocked failed for user % achievement % and its receipt failed: % / %',
        NEW.user_id, NEW.achievement_id, v_error, SQLERRM;
    END;
  END;

  RETURN NEW;
END
$function$;
REVOKE ALL ON FUNCTION public.fn_notify_achievement_unlocked() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_notify_achievement_unlocked() TO service_role;

-- @probe-exempt: public.trg_ca_notify_tournament_cash a row trigger on tournament_obligations; the native test drives it end to end with an injected notice failure
-- @probe-exempt: public.trg_ca_notify_satellite_seat_award a row trigger on tournament_satellite_awards; the native test drives it end to end with an injected notice failure
-- @probe-exempt: public.fn_ca_ticket_tells_its_holder a row trigger on tournament_tickets; the native test drives it end to end with an injected notice failure
-- @probe-exempt: public.fn_notify_achievement_unlocked a row trigger on training_user_achievements; the native test drives it end to end with an injected notice failure

-- @probe-for: public.fn_cashier_cancel_ticket_with_reason
DO $probe$
DECLARE v jsonb;
BEGIN
  -- No caller identity inside the installer: the first refusal answers.
  v := public.fn_cashier_cancel_ticket_with_reason(gen_random_uuid(), 'probe reason');
  IF v->>'error' IS DISTINCT FROM 'Not Authenticated' THEN
    RAISE EXCEPTION 'cancel_with_reason_probe_unexpected: %', v;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.notification_producer_failed
-- @probe-for: public.fn_notification_producer_redeliver
DO $probe$
DECLARE v_id uuid; v jsonb;
BEGIN
  v_id := smarter_private.notification_producer_failed('probe-producer', 'probe-' || gen_random_uuid()::text,
    NULL, '23514', 'probe');
  IF NOT EXISTS (SELECT 1 FROM smarter_private.notification_producer_receipts
                  WHERE notification_id = v_id AND state = 'failed') THEN
    RAISE EXCEPTION 'notification_producer_failed_probe_no_receipt';
  END IF;
  v := public.fn_notification_producer_redeliver(v_id);
  IF v->>'reason' IS DISTINCT FROM 'notice_never_rendered' THEN
    RAISE EXCEPTION 'notification_producer_redeliver_probe_unexpected: %', v;
  END IF;
  v := public.fn_notification_producer_redeliver(gen_random_uuid());
  IF v->>'reason' IS DISTINCT FROM 'receipt_not_found' THEN
    RAISE EXCEPTION 'notification_producer_redeliver_probe_unexpected: %', v;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
