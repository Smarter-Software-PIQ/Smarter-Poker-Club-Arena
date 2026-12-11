-- Stand-ins for the tables and helpers the five notification producers read,
-- plus each producer's EXACT live body as read from production on 2026-12-11
-- (md5 of prosrc matches the pre-image list in
-- 20261211142826_a_player_notice_that_fails_keeps_a_durable_receipt.sql).
-- Loaded after cashier-ticket-book.sql and the two ticket migrations.
CREATE SCHEMA IF NOT EXISTS smarter_private;
CREATE TABLE operational_alert_events (id bigserial primary key, source text not null, event_key text not null,
  alertname text, status text, severity text, payload jsonb not null, investigation_status text,
  last_received_at timestamptz default now(), delivery_count int default 1, unique (source, event_key));
CREATE FUNCTION fn_record_operational_alert(p_source text, p_event_key text, p_alertname text, p_status text, p_severity text, p_payload jsonb)
RETURNS bigint LANGUAGE plpgsql AS $rec$
DECLARE v_id bigint;
BEGIN
  INSERT INTO public.operational_alert_events(source,event_key,alertname,status,severity,payload,investigation_status)
  VALUES(p_source,p_event_key,p_alertname,p_status,p_severity,p_payload,
         CASE WHEN p_status = 'info' AND p_severity = 'info' THEN 'informational' ELSE 'new' END)
  ON CONFLICT (source,event_key) DO UPDATE
  SET last_received_at=clock_timestamp(), delivery_count=operational_alert_events.delivery_count+1
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$rec$;
CREATE TABLE tournaments (id uuid primary key, name text, satellite_target_id uuid, satellite_target uuid);
CREATE TABLE tournament_obligations (id uuid primary key default gen_random_uuid(), tournament_id uuid, user_id uuid,
  kind text, place int, amount_paid numeric, settled_at timestamptz);
CREATE TABLE tournament_satellite_awards (id uuid primary key default gen_random_uuid(), tournament_id uuid, user_id uuid,
  delivery_kind text, place int, amount numeric);
CREATE TABLE training_achievement_definitions (id text primary key, name text);
CREATE TABLE training_user_achievements (user_id uuid, achievement_id text, unlocked_at timestamptz, primary key (user_id, achievement_id));
CREATE FUNCTION fn_poker_diamond_tournament(p uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
CREATE FUNCTION fn_ca_ordinal(p int) RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT p::text || 'th' $$;
CREATE FUNCTION smarter_private.satellite_award_amount_text(p numeric, d boolean) RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT to_char(p, 'FM999,999,990.00') $$;
CREATE FUNCTION public.trg_ca_notify_tournament_cash() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $fn$
DECLARE
  v_t record;
  v_target text;
  v_diamond boolean;
  v_unit text;
  v_amount_text text;
  v_title text;
  v_message text;
  v_key text;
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

  /* A notice can never cost a player their money: it runs in its own
     subtransaction and a failure is a warning, never a rollback of the
     payment that triggered it. */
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

    INSERT INTO public.notifications(user_id, type, title, message, data, link)
    VALUES (NEW.user_id, 'tournament_cash', v_title, v_message,
      jsonb_build_object(
        'obligation_id', NEW.id,
        'tournament_id', NEW.tournament_id,
        'kind', NEW.kind,
        'place', NEW.place,
        'amount', NEW.amount_paid,
        'asset', CASE WHEN v_diamond THEN 'diamonds' ELSE 'chips' END)
        || CASE WHEN v_key IS NULL THEN '{}'::jsonb
                ELSE jsonb_build_object('notice_key', v_key) END,
      '/hub/club-arena/tournaments/' || NEW.tournament_id::text);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'tournament cash notice for obligation % failed: %', NEW.id, SQLERRM;
  END;
  RETURN NULL;
END;
$fn$;
CREATE FUNCTION public.trg_ca_notify_satellite_seat_award() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $fn$
DECLARE
  v_key text;
  v_satellite text;
  v_target_id uuid;
  v_target text;
  v_title text;
  v_message text;
BEGIN
  -- A cash delivery is told by its own obligation notice.
  IF NEW.user_id IS NULL OR NEW.delivery_kind NOT IN ('seat', 'ticket') THEN
    RETURN NULL;
  END IF;
  /* A notice can never cost a player their seat: its own subtransaction, and
     a failure is a warning, never a rollback of the award. */
  BEGIN
    v_key := 'satellite_seat:' || NEW.tournament_id::text || ':' || NEW.user_id::text;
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
    INSERT INTO public.notifications(user_id, type, title, message, data, link)
    VALUES (NEW.user_id, 'tournament_cash', v_title, v_message,
      jsonb_build_object(
        'notice_key', v_key,
        'tournament_id', NEW.tournament_id,
        'target_tournament_id', v_target_id,
        'kind', 'seat',
        'delivery_kind', NEW.delivery_kind,
        'place', NEW.place,
        'amount', NEW.amount,
        'asset', CASE WHEN public.fn_poker_diamond_tournament(NEW.tournament_id)
                      THEN 'diamonds' ELSE 'chips' END),
      '/hub/club-arena/tournaments/' || COALESCE(v_target_id, NEW.tournament_id)::text);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'satellite seat notice for % in % failed: %', NEW.user_id, NEW.tournament_id, SQLERRM;
  END;
  RETURN NULL;
END;
$fn$;
CREATE FUNCTION public.fn_notify_achievement_unlocked() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $fn$
DECLARE
  v_name     text;
  v_paid     text;
  v_diamonds integer := 0;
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

    INSERT INTO public.notifications (user_id, type, title, message, data)
    VALUES (
      NEW.user_id,
      'achievement',
      'Achievement Unlocked',
      COALESCE(NULLIF(btrim(v_name), ''), NEW.achievement_id::text)
        || CASE WHEN v_diamonds > 0
                THEN ': +' || to_char(v_diamonds, 'FM999,999,999') || ' Diamonds'
                ELSE '' END,
      jsonb_build_object(
        'achievement_id', NEW.achievement_id,
        'achievement_name', COALESCE(NULLIF(btrim(v_name), ''), NEW.achievement_id::text),
        'diamonds_awarded', v_diamonds
      )
    );
  EXCEPTION WHEN OTHERS THEN
    -- A player earned the achievement. Failing to announce it must never undo
    -- it, and must never fail the write that earned it.
    RAISE WARNING 'fn_notify_achievement_unlocked failed for user % achievement %: %',
      NEW.user_id, NEW.achievement_id, SQLERRM;
  END;

  RETURN NEW;
END
$fn$;
CREATE TRIGGER zzz_notify_tournament_cash AFTER INSERT OR UPDATE OF settled_at ON public.tournament_obligations
  FOR EACH ROW WHEN (NEW.settled_at IS NOT NULL) EXECUTE FUNCTION trg_ca_notify_tournament_cash();
CREATE TRIGGER zzz_notify_satellite_seat_award AFTER INSERT ON public.tournament_satellite_awards
  FOR EACH ROW EXECUTE FUNCTION trg_ca_notify_satellite_seat_award();
CREATE TRIGGER trg_notify_achievement_unlocked AFTER INSERT OR UPDATE OF unlocked_at ON public.training_user_achievements
  FOR EACH ROW EXECUTE FUNCTION fn_notify_achievement_unlocked();
-- Test-only fault injection: a session names a notice type to break
-- ('fail:<type>' raises, 'drop:<type>' silently returns NULL).
CREATE FUNCTION test_notice_fault() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('test.notice_fault', true) = 'fail:' || NEW.type THEN
    RAISE EXCEPTION 'injected notice failure for %', NEW.type USING ERRCODE = '22023';
  END IF;
  IF current_setting('test.notice_fault', true) = 'drop:' || NEW.type THEN
    RETURN NULL;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER aa_test_notice_fault BEFORE INSERT ON public.notifications FOR EACH ROW EXECUTE FUNCTION test_notice_fault();
INSERT INTO tournaments VALUES ('22222222-0000-0000-0000-000000000001','Sunday Major',NULL,NULL),
  ('22222222-0000-0000-0000-000000000002','Sunday Satellite','22222222-0000-0000-0000-000000000001',NULL);
INSERT INTO training_achievement_definitions VALUES ('hands_100','Hundred Hands'),('streak_30','Thirty Day Streak');
