-- 20261218140843_turned_off_and_phone_off_notifications_never_queue_a_phone_p.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
-- @live-proof: EXISTS (SELECT 1 FROM pg_catalog.pg_proc WHERE oid = 'public.fn_notification_type_turned_off_silences()'::regprocedure AND prosrc LIKE '%''_push'', ''turned_off''%' AND prosrc LIKE '%''_push'', ''phone_off''%')
--
-- WHAT THIS CHANGES, AND WHY:
--
-- 20261218015640 and 20261218051241 store a turned-off notification already
-- read and marked data.turned_off = true, and keep a "bell only" one
-- (push_type_prefs['phone:' || key] = false) in the bell. Neither told the
-- push path. trg_mirror_notification_to_push_outbox still queued a push_outbox
-- row for both, and only World Hub's dispatcher (push-gate, PR #4299) stood
-- between that row and the player's phone. One layer, in another repo, on
-- another deploy: a dispatcher deployed without it, or any second reader of
-- push_outbox, would buzz a phone for a type the player turned off.
--
-- fn_mirror_notification_to_push_outbox already has the one switch for this:
-- a row whose data._push is set is never queued (accounting rows are queued as
-- 'skipped' with the reason, so their receipt chain stays whole). So the bell
-- trigger now writes that switch itself, only where a producer has not set
-- _push already (message receipts keep 'message_receipt'):
--   turned off or snoozed  -> _push = 'turned_off' (and read, as before)
--   bell only (phone off)  -> _push = 'phone_off'  (stays unread in the bell)
-- No trigger, mirror function or outbox table changes, so the fixtures that pin
-- those definitions stay true. The dispatcher's own check stays as the second
-- layer.
--
-- NOT DONE HERE, ON PURPOSE: deleting stored turned-off rows early. Six tables
-- reference notifications, four ON DELETE CASCADE (cashout overdue receipts,
-- hg alert log and emails), and several unique indexes (daily mission cycle,
-- friend request) use the stored row as the "already sent" receipt. Deleting it
-- early would drop those receipts and let a producer send again. The rows are
-- small and age out with the rest of the table.

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $guard$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc
     WHERE oid = to_regprocedure('public.fn_notification_type_turned_off_silences()')
       AND prosrc LIKE '%fn_notification_row_pref_key(NEW.type, NEW.data)%'
       AND prosrc LIKE '%jsonb_build_object(''turned_off'', true)%'
  ) THEN
    RAISE EXCEPTION 'fn_notification_type_turned_off_silences is not the 20261218051241 version; re-review required';
  END IF;
END
$guard$;

CREATE OR REPLACE FUNCTION public.fn_notification_type_turned_off_silences()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $body$
DECLARE
  v_key text;
  v_prefs jsonb;
BEGIN
  IF NEW.user_id IS NULL OR NEW.type IS NULL THEN
    RETURN NEW;
  END IF;
  v_key := public.fn_notification_row_pref_key(NEW.type, NEW.data);
  IF v_key IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT np.push_type_prefs INTO v_prefs
    FROM public.notification_preferences np
   WHERE np.user_id = NEW.user_id;
  IF v_prefs IS NULL THEN
    RETURN NEW;
  END IF;
  IF public.fn_notification_pref_off(v_prefs -> v_key) THEN
    -- Stored, never received: read on arrival and marked, so producers that
    -- read their row back stay whole (20261218015640 header). _push keeps it
    -- out of push_outbox (fn_mirror_notification_to_push_outbox).
    NEW.read := true;
    NEW.is_read := true;
    NEW.data := COALESCE(NEW.data, '{}'::jsonb) || jsonb_build_object('turned_off', true);
    IF NEW.data ->> '_push' IS NULL THEN
      NEW.data := NEW.data || jsonb_build_object('_push', 'turned_off');
    END IF;
  ELSIF v_prefs -> ('phone:' || v_key) = 'false'::jsonb
        AND NEW.data ->> '_push' IS NULL THEN
    -- Bell only: listed and unread as usual, never queued for the phone.
    NEW.data := COALESCE(NEW.data, '{}'::jsonb) || jsonb_build_object('_push', 'phone_off');
  END IF;
  RETURN NEW;
END
$body$;

REVOKE ALL ON FUNCTION public.fn_notification_type_turned_off_silences() FROM PUBLIC, anon, authenticated;

-- @probe-for: public.fn_notification_type_turned_off_silences
DO $probe$
DECLARE
  v_uid uuid;
  v_off uuid;
  v_phone uuid;
BEGIN
  SELECT id INTO v_uid FROM public.profiles ORDER BY id LIMIT 1;
  IF v_uid IS NOT NULL THEN
    PERFORM public.set_push_type_pref('bonus', false, v_uid);
    PERFORM public.set_notification_phone_pref('achievement', false, v_uid);
    INSERT INTO public.notifications (user_id, type, title, message, data)
    VALUES (v_uid, 'bonus', 'probe', 'probe', jsonb_build_object('probe', '20261218140843'))
    RETURNING id INTO v_off;
    INSERT INTO public.notifications (user_id, type, title, message, data)
    VALUES (v_uid, 'achievement', 'probe', 'probe', jsonb_build_object('probe', '20261218140843'))
    RETURNING id INTO v_phone;
    IF NOT EXISTS (SELECT 1 FROM public.notifications n WHERE n.id = v_off AND n.read
                     AND n.data ->> 'turned_off' = 'true' AND n.data ->> '_push' = 'turned_off') THEN
      RAISE EXCEPTION 'a turned-off row was not stored read and push-suppressed' USING ERRCODE = 'P0001', HINT = 'not the sentinel';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.notifications n WHERE n.id = v_phone AND NOT n.read
                     AND n.data ->> 'turned_off' IS NULL AND n.data ->> '_push' = 'phone_off') THEN
      RAISE EXCEPTION 'a bell-only row left the bell or kept its phone push' USING ERRCODE = 'P0001', HINT = 'not the sentinel';
    END IF;
    IF to_regclass('public.push_outbox') IS NOT NULL
       AND EXISTS (SELECT 1 FROM public.push_outbox o WHERE o.related_entity_id IN (v_off, v_phone)) THEN
      RAISE EXCEPTION 'a turned-off or bell-only row queued a phone push' USING ERRCODE = 'P0001', HINT = 'not the sentinel';
    END IF;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
