-- 20261231213144_the_favorite_reminder_reaches_the_bell_and_obeys_the_players.sql
--
-- Version reserved by scripts/new-migration.mjs.
--
-- WHAT THIS CHANGES, AND WHY:
--
-- Second part of the owner order of December 31, 2026 ("if a user has a
-- tournament marked as a 'favorite' they should get a push notification 3
-- minutes before that tournament starts daily"), after he asked for every
-- improvement on the list to be built.
--
-- 1. THE BELL. Measured that day: 39 of the 50 players holding a starred
--    tournament had no device enrolled, so a push alone reached 11. Every
--    favorite reminder now also writes a row to the notification bell, whether
--    or not the player has a device. The row carries data._push, so the bell
--    bridge does not send a second push for it.
-- 2. THE PLAYER'S OPTIONS, kept in notification_preferences.preferences under
--    favorite_reminders and written only through fn_set_my_favorite_reminder_options:
--      lead_minutes   3, 10 or 30 (3 when never chosen)
--      satellites     true to be reminded of the satellites of a starred event
--    fn_my_favorite_reminder_options reads them back for the settings screen.
-- 3. NOT TODAY. fn_set_my_favorite_reminder_skip(tournament, true) claims that
--    one edition's receipt with no push behind it, so nothing is sent for it and
--    the star stays. false gives the edition back while it has not started.
-- 4. CANCELLED OR MOVED. A player who was told an event starts soon is told when
--    it is then cancelled or moved five minutes or more, once.
-- 5. A READOUT. fn_tournament_favorite_reminder_report(days) for the admin page
--    and the standing live check: per day, what was queued, sent, skipped and
--    why, shown in the bell only, skipped by the player, and how many players
--    who were not registered when told were registered afterwards.
-- 6. RETENTION FOR THE REGISTERED RECEIPTS. tournament_reminder_receipts had none
--    (37,816 rows since September 9). The tick now removes receipts of starts
--    more than thirty days gone, 200 a tick, through an index built without
--    blocking, before the transaction.
-- 7. THE TYPE MAP. fn_notification_type_pref_key learns the favorite types, so a
--    bell row obeys the same switches as its push (Tournament Starting for a
--    registered player, Favorite Tournament Reminders for a star alone).
--
-- WHAT A RECEIPT'S outbox_id NOW SAYS
--
--   a push id                                  a push was queued
--   00000000-0000-0000-0000-000000000001       bell only: no device at the time
--   00000000-0000-0000-0000-000000000000       the player said Not Today
--
-- A player with no device still claims the edition, so one who enrols a device
-- inside the last minutes gets the bell row for that edition and the push from
-- the next one. The registered reminders keep their own rule (no receipt
-- without a device); this is a different promise, because here the bell row IS
-- a delivery.
--
-- LOCKS: one column added to tournament_favorite_reminder_receipts, a table
-- this change's first part created, read and written only by these functions,
-- and one index on tournament_reminder_receipts built CONCURRENTLY.
-- Nothing on tournaments, push_outbox, notifications or any hot table is
-- altered. The functions insert into notifications and push_outbox as any
-- producer does.
--
-- @replaces-md5: public.fn_tournament_favorited_by(uuid)=7b66146f1df2ba23abb0cb2fce0c4e79
-- @replaces-md5: public.prepare_tournament_favorite_reminders(integer)=2183bb53ceed542e6f1524818d0c1889
-- @replaces-md5: public.prepare_tournament_reminders(integer)=504b7282216105555d1f5a600ca9ea5d
-- @replaces-md5: public.fn_notification_type_pref_key(text)=bc15e2ef27b18442342e0bc15b01956a
-- @produces-md5: public.fn_notification_type_pref_key(text)=2ea3d23badb1d846402a58c25be907a6
-- @replaces-md5: public.fn_favorite_reminder_lead(uuid)=none
-- @replaces-md5: public.fn_set_my_favorite_reminder_options(integer,boolean)=none
-- @replaces-md5: public.fn_my_favorite_reminder_options()=none
-- @replaces-md5: public.fn_set_my_favorite_reminder_skip(uuid,boolean)=none
-- @replaces-md5: public.fn_tournament_favorite_reminder_report(integer)=none
-- @live-proof: public.fn_notification_type_pref_key('tournament_favorite_3m') = 'tournament_favorite' AND public.fn_notification_type_pref_key('tournament_favorite_registered_3m') = 'tournament_starting' AND public.fn_notification_type_pref_key('tournament_reminder_2m') = 'tournament_starting'
-- @live-proof: position('public.notifications' in pg_get_functiondef('public.prepare_tournament_favorite_reminders(integer)'::regprocedure)) > 0
-- @live-proof: has_function_privilege('authenticated', 'public.fn_set_my_favorite_reminder_options(integer,boolean)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_set_my_favorite_reminder_options(integer,boolean)', 'EXECUTE')
-- @live-proof: NOT has_function_privilege('authenticated', 'public.fn_tournament_favorite_reminder_report(integer)', 'EXECUTE')
-- @live-proof: EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'tournament_favorite_reminder_receipts' AND column_name = 'changed_notice_at')
-- @live-proof: EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'tournament_reminder_receipts_start_idx')

-- Built without blocking, outside the transaction (the applier's one preamble).
CREATE INDEX CONCURRENTLY IF NOT EXISTS tournament_reminder_receipts_start_idx
  ON public.tournament_reminder_receipts (scheduled_start_at);

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

-- A concurrent build that failed leaves an invalid index behind; refuse to go on with one.
DO $idx$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_index i
      JOIN pg_class c ON c.oid = i.indexrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public'
       AND c.relname = 'tournament_reminder_receipts_start_idx'
       AND i.indrelid = 'public.tournament_reminder_receipts'::regclass
       AND i.indisvalid AND i.indisready AND i.indislive
  ) THEN
    RAISE EXCEPTION 'public.tournament_reminder_receipts_start_idx is missing or invalid';
  END IF;
END
$idx$;

ALTER TABLE public.tournament_favorite_reminder_receipts ADD COLUMN changed_notice_at timestamptz;

CREATE OR REPLACE FUNCTION public.fn_favorite_reminder_lead(p_user_id uuid)
 RETURNS interval
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT make_interval(mins => coalesce((
    SELECT CASE np.preferences -> 'favorite_reminders' ->> 'lead_minutes'
      WHEN '10' THEN 10 WHEN '30' THEN 30 ELSE 3 END
    FROM public.notification_preferences np WHERE np.user_id = p_user_id), 3))
$function$;
REVOKE ALL ON FUNCTION public.fn_favorite_reminder_lead(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_favorite_reminder_lead(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.fn_my_favorite_reminder_options()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT jsonb_build_object(
    'lead_minutes', coalesce((SELECT CASE np.preferences -> 'favorite_reminders' ->> 'lead_minutes'
        WHEN '10' THEN 10 WHEN '30' THEN 30 ELSE 3 END
      FROM public.notification_preferences np WHERE np.user_id = auth.uid()), 3),
    'satellites', coalesce((SELECT np.preferences -> 'favorite_reminders' -> 'satellites' = 'true'::jsonb
      FROM public.notification_preferences np WHERE np.user_id = auth.uid()), false),
    'skipped', coalesce((SELECT jsonb_agg(r.tournament_id)
      FROM public.tournament_favorite_reminder_receipts r
      WHERE r.recipient_user_id = auth.uid() AND r.scheduled_start_at > now()
        AND r.outbox_id = '00000000-0000-0000-0000-000000000000'::uuid), '[]'::jsonb))
  WHERE auth.uid() IS NOT NULL
$function$;
REVOKE ALL ON FUNCTION public.fn_my_favorite_reminder_options() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_my_favorite_reminder_options() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_set_my_favorite_reminder_options(p_lead_minutes integer, p_satellites boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_options jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Sign In To Change Reminders' USING ERRCODE = '42501';
  END IF;
  IF p_lead_minutes IS NULL OR p_lead_minutes NOT IN (3, 10, 30) OR p_satellites IS NULL THEN
    RAISE EXCEPTION 'Choose 3, 10 Or 30 Minutes' USING ERRCODE = '22023';
  END IF;
  v_options := jsonb_build_object('lead_minutes', p_lead_minutes, 'satellites', p_satellites);
  INSERT INTO public.notification_preferences (user_id, preferences)
  VALUES (v_uid, jsonb_build_object('favorite_reminders', v_options))
  ON CONFLICT (user_id) DO UPDATE
    SET preferences = coalesce(public.notification_preferences.preferences, '{}'::jsonb)
          || jsonb_build_object('favorite_reminders', v_options),
        updated_at = now();
  RETURN public.fn_my_favorite_reminder_options();
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_set_my_favorite_reminder_options(integer, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_set_my_favorite_reminder_options(integer, boolean) TO authenticated, service_role;

-- The definition of the first part with one addition: a star on an event also
-- reaches that event's satellites, for a player who asked for it.
CREATE OR REPLACE FUNCTION public.fn_tournament_favorited_by(p_tournament_id uuid)
 RETURNS SETOF uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  WITH RECURSIVE t AS (
    SELECT x.id, x.club_id, x.union_id, x.satellite_target_id, public.fn_lobby_tournament_key(x) AS k
    FROM public.tournaments x
    WHERE x.id = p_tournament_id
      AND upper(coalesce(x.tournament_type, '')) NOT IN ('SNG', 'SPIN')
      AND x.parent_tournament_id IS NULL AND coalesce(x.day_number, 1) <= 1
  ), keys(k, depth) AS (
    SELECT t.k, 0 FROM t WHERE t.k IS NOT NULL
    UNION ALL
    -- A favorite saved under a key that an alias now forwards here still counts.
    SELECT a.old_key, keys.depth + 1
    FROM keys JOIN public.lobby_game_aliases a ON a.new_key = keys.k
    WHERE keys.depth < 8
  ), target AS (
    -- The event this one feeds, by the key a star on it is saved under.
    SELECT CASE WHEN tt.schedule_id IS NOT NULL THEN 'schedule:' || tt.schedule_id::text
      ELSE 'tournament:' || tt.id::text END AS k
    FROM t JOIN public.tournaments tt ON tt.id = t.satellite_target_id
  )
  SELECT DISTINCT pf.user_id
  FROM keys
  JOIN public.player_lobby_favorites pf
    ON pf.kind = 'tournament' AND pf.active AND pf.game_key = keys.k
  CROSS JOIN t
  WHERE (t.k LIKE 'schedule:%' OR t.k LIKE 'tournament:%' OR pf.club_id = t.club_id)
    -- A star does not outlive the door: an active member of the event's club,
    -- or of a club in its union, or a player already registered for it.
    AND (EXISTS (SELECT 1 FROM public.club_members cm
        JOIN public.clubs c ON c.id = cm.club_id
        WHERE cm.user_id = pf.user_id AND cm.is_active IS TRUE
          AND coalesce(cm.membership_lifecycle_status, 'active') = 'active'
          AND coalesce(cm.status, 'active') NOT IN ('pending', 'suspended')
          AND (c.id = t.club_id OR (t.union_id IS NOT NULL AND c.union_id = t.union_id)))
      OR EXISTS (SELECT 1 FROM public.tournament_players tp
        WHERE tp.tournament_id = t.id AND tp.user_id = pf.user_id
          AND tp.status IN ('registered', 'playing')))
  UNION
  SELECT pf.user_id
  FROM target
  JOIN public.player_lobby_favorites pf
    ON pf.kind = 'tournament' AND pf.active AND pf.game_key = target.k
  CROSS JOIN t
  WHERE EXISTS (SELECT 1 FROM public.notification_preferences np
      WHERE np.user_id = pf.user_id
        AND np.preferences -> 'favorite_reminders' -> 'satellites' = 'true'::jsonb)
    AND (EXISTS (SELECT 1 FROM public.club_members cm
        JOIN public.clubs c ON c.id = cm.club_id
        WHERE cm.user_id = pf.user_id AND cm.is_active IS TRUE
          AND coalesce(cm.membership_lifecycle_status, 'active') = 'active'
          AND coalesce(cm.status, 'active') NOT IN ('pending', 'suspended')
          AND (c.id = t.club_id OR (t.union_id IS NOT NULL AND c.union_id = t.union_id)))
      OR EXISTS (SELECT 1 FROM public.tournament_players tp
        WHERE tp.tournament_id = t.id AND tp.user_id = pf.user_id
          AND tp.status IN ('registered', 'playing')))
$function$;
REVOKE ALL ON FUNCTION public.fn_tournament_favorited_by(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_tournament_favorited_by(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.fn_set_my_favorite_reminder_skip(p_tournament_id uuid, p_skip boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_start timestamptz;
  v_count integer;
  c_not_today CONSTANT uuid := '00000000-0000-0000-0000-000000000000';
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Sign In To Change Reminders' USING ERRCODE = '42501';
  END IF;
  IF p_tournament_id IS NULL OR p_skip IS NULL THEN
    RAISE EXCEPTION 'Tournament And Choice Required' USING ERRCODE = '22023';
  END IF;
  SELECT t.start_time INTO v_start FROM public.tournaments t
  WHERE t.id = p_tournament_id AND t.status IN ('ANNOUNCED', 'REGISTERING') AND t.start_time > now();
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_upcoming');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.fn_tournament_favorited_by(p_tournament_id) AS f(user_id)
      WHERE f.user_id = v_uid) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_a_favorite');
  END IF;
  IF p_skip THEN
    INSERT INTO public.tournament_favorite_reminder_receipts
      (tournament_id, recipient_user_id, scheduled_start_at, outbox_id)
    VALUES (p_tournament_id, v_uid, v_start, c_not_today)
    ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS v_count = ROW_COUNT;
    -- A reminder that already went out cannot be taken back; say so.
    RETURN jsonb_build_object('ok', true, 'skipped', EXISTS (
        SELECT 1 FROM public.tournament_favorite_reminder_receipts r
        WHERE r.tournament_id = p_tournament_id AND r.recipient_user_id = v_uid
          AND r.scheduled_start_at = v_start AND r.outbox_id = c_not_today),
      'already_reminded', v_count = 0 AND NOT EXISTS (
        SELECT 1 FROM public.tournament_favorite_reminder_receipts r
        WHERE r.tournament_id = p_tournament_id AND r.recipient_user_id = v_uid
          AND r.scheduled_start_at = v_start AND r.outbox_id = c_not_today));
  END IF;
  DELETE FROM public.tournament_favorite_reminder_receipts r
  WHERE r.tournament_id = p_tournament_id AND r.recipient_user_id = v_uid
    AND r.scheduled_start_at = v_start AND r.outbox_id = c_not_today;
  RETURN jsonb_build_object('ok', true, 'skipped', false, 'already_reminded', false);
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_set_my_favorite_reminder_skip(uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_set_my_favorite_reminder_skip(uuid, boolean) TO authenticated, service_role;

-- The definition of the first part, with: the player's own lead time; a bell row
-- for every reminder; players with no device (bell only); and the cancelled or
-- moved notice.
CREATE OR REPLACE FUNCTION public.prepare_tournament_favorite_reminders(p_limit integer DEFAULT 300)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  u record;
  c record;
  v_id uuid;
  v_count integer;
  v_minutes integer;
  v_minutes_text text;
  v_queued integer := 0;
  v_bell integer := 0;
  v_changed integer := 0;
  v_next timestamptz;
  v_won integer[];
  v_names text;
  v_title text;
  v_body text;
  v_url text;
  v_tag text;
  v_event text;
  v_first integer;
  v_registered boolean;
  i integer;
  c_bell_only CONSTANT uuid := '00000000-0000-0000-0000-000000000001';
  c_not_today CONSTANT uuid := '00000000-0000-0000-0000-000000000000';
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 1000 THEN
    RAISE EXCEPTION 'Reminder batch limit must be between 1 and 1000' USING ERRCODE = '22023';
  END IF;
  FOR u IN
    WITH due AS (
      SELECT t.id, t.start_time, f.user_id, t.status,
        coalesce(nullif(btrim(t.name), ''), 'Your Tournament') AS name,
        CASE WHEN coalesce(t.guaranteed_prize, 0) > 0
          THEN to_char(t.guaranteed_prize, 'FM999,999,999,990') || ' Guaranteed. ' ELSE '' END
        || CASE WHEN t.free_buy IS TRUE THEN 'Free Entry. '
            WHEN coalesce(t.buy_in_amount, 0) + coalesce(t.buy_in_fee, 0) > 0 THEN
              to_char(coalesce(t.buy_in_amount, 0) + coalesce(t.buy_in_fee, 0),
                CASE WHEN (coalesce(t.buy_in_amount, 0) + coalesce(t.buy_in_fee, 0)) % 1 = 0
                  THEN 'FM999,999,990' ELSE 'FM999,999,990.00' END) || ' Chip Buy In. '
            ELSE '' END AS detail,
        EXISTS (SELECT 1 FROM public.tournament_players tp
          WHERE tp.tournament_id = t.id AND tp.user_id = f.user_id
            AND tp.status IN ('registered', 'playing')) AS registered,
        -- REACHABILITY, NOT SPECIES. A device decides push or bell only, for
        -- anyone; it never decides whether the player is told.
        EXISTS (SELECT 1 FROM public.push_subscriptions s
          WHERE s.user_id = f.user_id AND s.is_active) AS reachable
      FROM public.tournaments t
      CROSS JOIN LATERAL public.fn_tournament_favorited_by(t.id) AS f(user_id)
      WHERE t.status IN ('ANNOUNCED', 'REGISTERING') AND t.game_type != 'spin'
        AND t.start_time > now() AND t.start_time <= now() + interval '30 minutes'
        AND t.start_time <= now() + public.fn_favorite_reminder_lead(f.user_id)
        AND NOT EXISTS (SELECT 1 FROM public.tournament_favorite_reminder_receipts r
          WHERE r.tournament_id = t.id AND r.recipient_user_id = f.user_id
            AND r.scheduled_start_at = t.start_time)
    )
    SELECT d.user_id, bool_or(d.reachable) AS reachable,
      array_agg(d.id ORDER BY d.start_time, d.id) AS ids,
      array_agg(d.start_time ORDER BY d.start_time, d.id) AS starts,
      array_agg(d.name ORDER BY d.start_time, d.id) AS names,
      array_agg(d.detail ORDER BY d.start_time, d.id) AS details,
      array_agg(d.registered ORDER BY d.start_time, d.id) AS registered,
      array_agg(d.status ORDER BY d.start_time, d.id) AS statuses
    FROM due d GROUP BY d.user_id
    ORDER BY min(d.start_time), d.user_id LIMIT p_limit
  LOOP
    v_id := CASE WHEN u.reachable THEN gen_random_uuid() ELSE c_bell_only END;
    v_won := '{}';
    -- The receipt is the claim. Two concurrent callers cannot both win it, and
    -- the push and the bell row are written only for the editions this caller won.
    FOR i IN 1 .. array_length(u.ids, 1) LOOP
      INSERT INTO public.tournament_favorite_reminder_receipts
        (tournament_id, recipient_user_id, scheduled_start_at, outbox_id)
      VALUES (u.ids[i], u.user_id, u.starts[i], v_id)
      ON CONFLICT DO NOTHING;
      GET DIAGNOSTICS v_count = ROW_COUNT;
      IF v_count = 1 THEN v_won := v_won || i; END IF;
    END LOOP;
    IF array_length(v_won, 1) IS NULL THEN CONTINUE; END IF;
    v_first := v_won[1];
    v_minutes := greatest(1, ceil(extract(epoch FROM u.starts[v_first] - now()) / 60.0)::integer);
    v_minutes_text := v_minutes || CASE WHEN v_minutes = 1 THEN ' Minute' ELSE ' Minutes' END;
    SELECT bool_or(u.registered[w]) INTO v_registered FROM unnest(v_won) AS w;
    IF array_length(v_won, 1) = 1 THEN
      -- One edition: its name, what it pays and costs, and where the player stands.
      v_title := 'Favorite Tournament Starting Soon';
      v_body := '"' || u.names[v_first] || '" Starts In ' || v_minutes_text || '. '
        || u.details[v_first]
        || CASE WHEN u.registered[v_first] THEN 'You Are Registered.'
             WHEN u.statuses[v_first] = 'REGISTERING' THEN 'Registration Is Open.'
             ELSE 'Registration Opens Soon.' END;
      -- An unregistered player lands on the event with its own register step open.
      v_url := '/hub/club-arena/tournaments/' || u.ids[v_first]
        || CASE WHEN NOT u.registered[v_first] AND u.statuses[v_first] = 'REGISTERING'
             THEN '?register=1' ELSE '' END;
    ELSE
      -- Several starred events due together are ONE push, not one buzz each.
      SELECT string_agg('"' || u.names[w] || '"', ', ' ORDER BY ord) INTO v_names
      FROM unnest(v_won) WITH ORDINALITY AS x(w, ord) WHERE ord <= 3;
      v_title := 'Favorite Tournaments Starting Soon';
      v_body := array_length(v_won, 1) || ' Of Your Favorites Start In ' || v_minutes_text || ': '
        || v_names
        || CASE WHEN array_length(v_won, 1) > 3
             THEN ' And ' || (array_length(v_won, 1) - 3) || ' More.' ELSE '.' END;
      v_url := '/hub/club-arena/tournaments';
    END IF;
    v_body := left(v_body, 500);
    v_event := CASE WHEN v_registered THEN 'tournament_favorite_registered_3m' ELSE 'tournament_favorite_3m' END;
    v_tag := 'tf:' || u.ids[v_first] || ':' || (extract(epoch FROM u.starts[v_first]) * 1000)::bigint;
    IF u.reachable THEN
      INSERT INTO public.push_outbox
        (id, recipient_user_id, title, body, url, event, related_entity_id, tag)
      VALUES (v_id, u.user_id, v_title, v_body, v_url, v_event,
        CASE WHEN array_length(v_won, 1) = 1 THEN u.ids[v_first] END, v_tag);
      v_queued := v_queued + 1;
    ELSE
      v_bell := v_bell + 1;
    END IF;
    -- The bell row. data._push tells the bell bridge this row's push is already
    -- owned, so it is never sent twice. A refusal by the bell must never undo
    -- the push or the receipt, so it is taken alone.
    BEGIN
      INSERT INTO public.notifications (user_id, type, title, message, link, action_url, data)
      VALUES (u.user_id, v_event, v_title, v_body, v_url, v_url,
        jsonb_build_object('_push', 'tournament_favorite',
          'tournamentId', CASE WHEN array_length(v_won, 1) = 1 THEN u.ids[v_first] END,
          'startsAt', u.starts[v_first]));
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'favorite reminder bell row refused for %: %', u.user_id, SQLERRM;
    END;
  END LOOP;

  -- CANCELLED OR MOVED. A player who was told an event starts soon is told when
  -- it then does not: once per receipt, and only when that reminder was a push
  -- that went out or a bell row.
  FOR c IN
    SELECT r.tournament_id, r.recipient_user_id, r.scheduled_start_at, r.outbox_id,
      coalesce(nullif(btrim(t.name), ''), 'Your Tournament') AS name, t.status, t.start_time
    FROM public.tournament_favorite_reminder_receipts r
    JOIN public.tournaments t ON t.id = r.tournament_id
    WHERE r.changed_notice_at IS NULL AND r.outbox_id <> c_not_today
      AND r.created_at > now() - interval '45 minutes'
      AND (t.status = 'CANCELLED'
        OR (t.status IN ('ANNOUNCED', 'REGISTERING') AND t.start_time >= r.scheduled_start_at + interval '5 minutes'))
      AND (r.outbox_id = c_bell_only OR EXISTS (SELECT 1 FROM public.push_outbox o
        WHERE o.id = r.outbox_id AND o.status = 'sent'))
    ORDER BY r.created_at LIMIT 200
  LOOP
    UPDATE public.tournament_favorite_reminder_receipts r SET changed_notice_at = now()
    WHERE r.tournament_id = c.tournament_id AND r.recipient_user_id = c.recipient_user_id
      AND r.scheduled_start_at = c.scheduled_start_at AND r.changed_notice_at IS NULL;
    GET DIAGNOSTICS v_count = ROW_COUNT;
    IF v_count = 0 THEN CONTINUE; END IF;
    IF c.status = 'CANCELLED' THEN
      v_title := 'Favorite Tournament Cancelled';
      v_body := '"' || c.name || '" Was Cancelled.';
    ELSE
      v_minutes := greatest(1, ceil(extract(epoch FROM c.start_time - now()) / 60.0)::integer);
      v_title := 'Favorite Tournament Moved';
      v_body := '"' || c.name || '" Now Starts In ' || CASE
        WHEN v_minutes >= 120 THEN round(v_minutes / 60.0) || ' Hours.'
        WHEN v_minutes = 1 THEN '1 Minute.' ELSE v_minutes || ' Minutes.' END;
    END IF;
    v_url := '/hub/club-arena/tournaments/' || c.tournament_id;
    IF c.outbox_id <> c_bell_only THEN
      INSERT INTO public.push_outbox (recipient_user_id, title, body, url, event, related_entity_id, tag)
      VALUES (c.recipient_user_id, v_title, v_body, v_url, 'tournament_favorite_changed', c.tournament_id,
        'tfc:' || c.tournament_id || ':' || (extract(epoch FROM c.scheduled_start_at) * 1000)::bigint);
    END IF;
    BEGIN
      INSERT INTO public.notifications (user_id, type, title, message, link, action_url, data)
      VALUES (c.recipient_user_id, 'tournament_favorite_changed', v_title, v_body, v_url, v_url,
        jsonb_build_object('_push', 'tournament_favorite', 'tournamentId', c.tournament_id));
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'favorite change bell row refused for %: %', c.recipient_user_id, SQLERRM;
    END;
    v_changed := v_changed + 1;
  END LOOP;

  -- The worker sleeps at most thirty seconds, so only starts whose reminder is
  -- due inside the next two minutes can move its wake-up time.
  SELECT min(greatest(t.start_time - public.fn_favorite_reminder_lead(f.user_id), now())) INTO v_next
  FROM public.tournaments t
  CROSS JOIN LATERAL public.fn_tournament_favorited_by(t.id) AS f(user_id)
  WHERE t.status IN ('ANNOUNCED', 'REGISTERING') AND t.game_type != 'spin'
    AND t.start_time > now() AND t.start_time <= now() + interval '32 minutes'
    AND t.start_time <= now() + public.fn_favorite_reminder_lead(f.user_id) + interval '2 minutes'
    AND NOT EXISTS (SELECT 1 FROM public.tournament_favorite_reminder_receipts r
      WHERE r.tournament_id = t.id AND r.recipient_user_id = f.user_id
        AND r.scheduled_start_at = t.start_time);
  -- Retention: a receipt only matters until its start has passed. Removed a few
  -- at a time through tournament_favorite_reminder_receipts_start_idx.
  DELETE FROM public.tournament_favorite_reminder_receipts r
  WHERE r.ctid = ANY (ARRAY(
    SELECT x.ctid FROM public.tournament_favorite_reminder_receipts x
    WHERE x.scheduled_start_at < now() - interval '30 days' LIMIT 200));
  RETURN jsonb_build_object('queued', v_queued, 'bell_only', v_bell, 'changed', v_changed, 'next_due_at', v_next);
END;
$function$;
REVOKE ALL ON FUNCTION public.prepare_tournament_favorite_reminders(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prepare_tournament_favorite_reminders(integer) TO service_role;

-- The definition of the first part with three changes: only a queued favorite
-- PUSH stands in for the 2 minute reminder (not a bell-only row, not Not Today);
-- the report carries the bell-only and change counts; and receipts of starts
-- more than thirty days gone are removed.
CREATE OR REPLACE FUNCTION public.prepare_tournament_reminders(p_limit integer DEFAULT 300)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  c record;
  v_queued integer := 0;
  v_accounted integer := 0;
  v_count integer;
  v_next timestamptz;
  v_oldest timestamptz;
  v_favorite jsonb;
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 1000 THEN
    RAISE EXCEPTION 'Reminder batch limit must be between 1 and 1000' USING ERRCODE = '22023';
  END IF;
  IF NOT pg_try_advisory_xact_lock(72419, 901) THEN
    RETURN jsonb_build_object('busy', true);
  END IF;
  -- Favorites first, so their receipts exist before the 2 minute stage looks.
  v_favorite := public.prepare_tournament_favorite_reminders(p_limit);
  FOR c IN
    SELECT t.id, tp.user_id, t.start_time,
      CASE WHEN t.start_time > now() + interval '2 minutes' THEN '15m' ELSE '2m' END stage
    FROM public.tournaments t
    JOIN public.tournament_players tp ON tp.tournament_id = t.id
    WHERE t.status IN ('ANNOUNCED', 'REGISTERING') AND t.game_type != 'spin'
      -- A Sit and Go or a Spin starts when it fills. Its start_time is a
      -- placeholder, so a reminder timed from it tells the player a lie.
      AND upper(coalesce(t.tournament_type, '')) NOT IN ('SNG', 'SPIN')
      AND t.start_time > now() AND t.start_time <= now() + interval '15 minutes'
      AND tp.status IN ('registered', 'playing')
      -- REACHABILITY, NOT SPECIES. A recipient with no live device cannot be
      -- sent a push by anyone; queueing one only produces a skip. This asks
      -- about the device and nothing else - never is_horse, never a role,
      -- never an account age. Anyone who enrols a device is admitted on the
      -- next tick, horse or human alike.
      AND EXISTS (SELECT 1 FROM public.push_subscriptions s
        WHERE s.user_id = tp.user_id AND s.is_active)
      AND NOT EXISTS (SELECT 1 FROM public.tournament_reminder_receipts r
        WHERE r.tournament_id = t.id AND r.recipient_user_id = tp.user_id
          AND r.scheduled_start_at = t.start_time
          AND r.stage = CASE WHEN t.start_time > now() + interval '2 minutes' THEN '15m' ELSE '2m' END)
      -- One buzz, not two a minute apart: the favorite push stands in for the
      -- 2 minute reminder of the same start.
      AND NOT (t.start_time <= now() + interval '2 minutes'
        AND EXISTS (SELECT 1 FROM public.tournament_favorite_reminder_receipts fr
          WHERE fr.tournament_id = t.id AND fr.recipient_user_id = tp.user_id
            AND fr.scheduled_start_at = t.start_time
            -- Only a push that was queued stands in. Bell only and Not Today do not.
            AND fr.outbox_id NOT IN ('00000000-0000-0000-0000-000000000000'::uuid,
              '00000000-0000-0000-0000-000000000001'::uuid)))
    ORDER BY t.start_time, t.id, tp.user_id LIMIT p_limit
  LOOP
    INSERT INTO public.push_outbox
      (recipient_user_id, title, body, url, event, related_entity_id, tag)
    VALUES (c.user_id, 'Tournament Starting Soon', 'Tournament Reminder',
      '/hub/club-arena/tournaments/' || c.id, 'tournament_reminder_' || c.stage, c.id,
      'tr:' || c.id || ':' || (extract(epoch FROM c.start_time) * 1000)::bigint || ':' || c.stage);
    GET DIAGNOSTICS v_count = ROW_COUNT;
    v_queued := v_queued + v_count;
    v_accounted := v_accounted + 1;
  END LOOP;
  SELECT min(greatest(s.due_at, now())) INTO v_next
  FROM public.tournaments t
  CROSS JOIN LATERAL (VALUES
    ('15m', t.start_time - interval '15 minutes', t.start_time - interval '2 minutes'),
    ('2m', t.start_time - interval '2 minutes', t.start_time)) s(stage, due_at, expires_at)
  WHERE t.status IN ('ANNOUNCED', 'REGISTERING') AND t.game_type != 'spin'
    AND upper(coalesce(t.tournament_type, '')) NOT IN ('SNG', 'SPIN')
    AND s.expires_at > now() AND EXISTS (
      SELECT 1 FROM public.tournament_players tp WHERE tp.tournament_id = t.id
        AND tp.status IN ('registered', 'playing')
        -- Same predicate as the loop, for the same reason: `next_due_at` is a
        -- statement about work this function will do, and it will not queue a
        -- reminder for a recipient it cannot reach.
        AND EXISTS (SELECT 1 FROM public.push_subscriptions ps
          WHERE ps.user_id = tp.user_id AND ps.is_active)
        AND NOT EXISTS (
          SELECT 1 FROM public.tournament_reminder_receipts r WHERE r.tournament_id = t.id
            AND r.recipient_user_id = tp.user_id AND r.scheduled_start_at = t.start_time AND r.stage = s.stage)
        AND NOT (s.stage = '2m' AND EXISTS (
          SELECT 1 FROM public.tournament_favorite_reminder_receipts fr WHERE fr.tournament_id = t.id
            AND fr.recipient_user_id = tp.user_id AND fr.scheduled_start_at = t.start_time
            AND fr.outbox_id NOT IN ('00000000-0000-0000-0000-000000000000'::uuid,
              '00000000-0000-0000-0000-000000000001'::uuid))));
  v_next := least(v_next, (v_favorite ->> 'next_due_at')::timestamptz);
  SELECT min(created_at) INTO v_oldest FROM public.push_outbox
    WHERE event IN ('tournament_reminder_15m', 'tournament_reminder_2m', 'tournament_favorite_3m', 'tournament_favorite_registered_3m')
      AND (status = 'pending' OR (status = 'processing' AND coalesce(claimed_at, created_at) < now() - interval '15 minutes'));
  -- Retention. A receipt only matters until its start has passed, and this table
  -- had none: 37,816 rows since September 9. Removed a few at a time through
  -- tournament_reminder_receipts_start_idx.
  DELETE FROM public.tournament_reminder_receipts r
  WHERE r.ctid = ANY (ARRAY(
    SELECT x.ctid FROM public.tournament_reminder_receipts x
    WHERE x.scheduled_start_at < now() - interval '30 days' LIMIT 200));
  RETURN jsonb_build_object('busy', false,
    'queued', v_queued + coalesce((v_favorite ->> 'queued')::integer, 0),
    'accounted', v_accounted, 'favorite_queued', coalesce((v_favorite ->> 'queued')::integer, 0),
    'favorite_bell_only', coalesce((v_favorite ->> 'bell_only')::integer, 0),
    'favorite_changed', coalesce((v_favorite ->> 'changed')::integer, 0),
    'next_due_at', v_next, 'oldest_pending_at', v_oldest);
END;
$function$;
REVOKE ALL ON FUNCTION public.prepare_tournament_reminders(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prepare_tournament_reminders(integer) TO service_role;

CREATE OR REPLACE FUNCTION public.fn_tournament_favorite_reminder_report(p_days integer DEFAULT 7)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  WITH r AS (
    SELECT (fr.scheduled_start_at AT TIME ZONE 'America/Chicago')::date AS day, fr.*,
      o.status AS push_status, o.failure_reason, o.event, o.created_at AS queued_at,
      EXISTS (SELECT 1 FROM public.tournament_players tp
        WHERE tp.tournament_id = fr.tournament_id AND tp.user_id = fr.recipient_user_id
          AND tp.registered_at >= fr.created_at) AS registered_after
    FROM public.tournament_favorite_reminder_receipts fr
    LEFT JOIN public.push_outbox o ON o.id = fr.outbox_id
    WHERE fr.scheduled_start_at >= now() - make_interval(days => least(greatest(coalesce(p_days, 7), 1), 30))
  ), per_day AS (
    SELECT r.day,
      count(*) AS editions_told,
      count(DISTINCT r.recipient_user_id) AS players,
      count(DISTINCT r.outbox_id) FILTER (WHERE r.push_status IS NOT NULL) AS pushes_queued,
      count(DISTINCT r.outbox_id) FILTER (WHERE r.push_status = 'sent') AS pushes_sent,
      count(DISTINCT r.outbox_id) FILTER (WHERE r.push_status = 'skipped') AS pushes_skipped,
      count(DISTINCT r.outbox_id) FILTER (WHERE r.push_status = 'failed') AS pushes_failed,
      count(DISTINCT r.outbox_id) FILTER (WHERE r.push_status IN ('pending', 'processing')) AS pushes_waiting,
      count(*) FILTER (WHERE r.outbox_id = '00000000-0000-0000-0000-000000000001'::uuid) AS bell_only,
      count(*) FILTER (WHERE r.outbox_id = '00000000-0000-0000-0000-000000000000'::uuid) AS skipped_by_player,
      count(*) FILTER (WHERE r.event = 'tournament_favorite_3m' AND r.push_status = 'sent') AS told_unregistered,
      count(*) FILTER (WHERE r.event = 'tournament_favorite_3m' AND r.push_status = 'sent' AND r.registered_after) AS registered_after,
      count(*) FILTER (WHERE r.changed_notice_at IS NOT NULL) AS change_notices,
      -- Queued with less than a minute to go: the tick was late.
      count(DISTINCT r.outbox_id) FILTER (WHERE r.push_status IS NOT NULL
        AND r.queued_at > r.scheduled_start_at - interval '1 minute') AS queued_late
    FROM r GROUP BY r.day
  ), reasons AS (
    SELECT r.day, coalesce(r.failure_reason, 'unknown') AS reason, count(DISTINCT r.outbox_id) AS n
    FROM r WHERE r.push_status = 'skipped' GROUP BY 1, 2
  )
  SELECT jsonb_build_object(
    'generated_at', now(),
    'days', coalesce((SELECT jsonb_agg(to_jsonb(d) || jsonb_build_object('skip_reasons',
        coalesce((SELECT jsonb_object_agg(x.reason, x.n) FROM reasons x WHERE x.day = d.day), '{}'::jsonb))
      ORDER BY d.day DESC) FROM per_day d), '[]'::jsonb),
    'active_stars', (SELECT count(*) FROM public.player_lobby_favorites pf WHERE pf.kind = 'tournament' AND pf.active),
    'players_with_stars', (SELECT count(DISTINCT pf.user_id) FROM public.player_lobby_favorites pf
      WHERE pf.kind = 'tournament' AND pf.active),
    'players_with_stars_and_a_device', (SELECT count(DISTINCT pf.user_id) FROM public.player_lobby_favorites pf
      WHERE pf.kind = 'tournament' AND pf.active AND EXISTS (SELECT 1 FROM public.push_subscriptions s
        WHERE s.user_id = pf.user_id AND s.is_active)),
    -- A push still waiting after its start is one the sender never finished.
    'stuck_now', (SELECT count(*) FROM public.push_outbox o
      WHERE o.event IN ('tournament_favorite_3m', 'tournament_favorite_registered_3m')
        AND o.status IN ('pending', 'processing') AND o.created_at < now() - interval '35 minutes'))
$function$;
REVOKE ALL ON FUNCTION public.fn_tournament_favorite_reminder_report(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_tournament_favorite_reminder_report(integer) TO service_role;

-- The live map (pg_get_functiondef, December 31, 2026) written out whole with
-- four lines added, so tests/a-turned-off-notification-type-is-never-delivered
-- reads the map the database runs.
CREATE OR REPLACE FUNCTION public.fn_notification_type_pref_key(p_type text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
 SET search_path TO 'pg_catalog'
AS $function$
  SELECT m.pref_key
  FROM (VALUES
      ('new_message', 'new_message'),
      ('incoming_call', 'incoming_call'),
      ('missed_call', 'missed_call'),
      ('friend_request', 'friend_request'),
      ('friend_accept', 'friend_accept'),
      ('new_follow', 'new_follow'),
      ('like', 'like'),
      ('comment', 'comment'),
      ('mention', 'mention'),
      ('live', 'live'),
      ('live_invite', 'live_invite'),
      ('live_gift', 'live_gift'),
      ('video_library_upload', 'video_library_upload'),
      ('home_game_new', 'home_game_new'),
      ('home_game_rsvp', 'home_game_rsvp'),
      ('home_game_reminder', 'home_game_reminder'),
      ('home_game_cancelled', 'home_game_cancelled'),
      ('home_group_announcement', 'home_group_announcement'),
      ('home_group_friend_joined', 'home_group_friend_joined'),
      ('home_group_request', 'home_group_request'),
      ('home_game_review', 'home_game_review'),
      ('home_host_tips', 'home_host_tips'),
      ('home_game_review_prompt', 'home_game_review'),
      ('home_local_demand', 'home_host_tips'),
      ('home_host_invite', 'home_host_tips'),
      ('club_announcement', 'club_announcement'),
      ('table_invite', 'table_invite'),
      ('seat_open', 'seat_open'),
      ('tournament_starting', 'tournament_starting'),
      ('nightly_invites', 'nightly_invites'),
      ('trivia_challenges', 'trivia_challenges'),
      ('late_reg_closing', 'late_reg_closing'),
      ('venue_alert', 'venue_alert'),
      ('personal_assistant_audit_complete', 'personal_assistant_audit_complete'),
      ('personal_assistant_review_due', 'personal_assistant_review_due'),
      ('personal_assistant_weekly_digest', 'personal_assistant_weekly_digest'),
      ('diamond_received', 'diamond_received'),
      ('bonus', 'bonus'),
      ('achievement', 'achievement'),
      ('daily_challenge', 'daily_challenge'),
      ('academy_reminder', 'academy_reminder'),
      ('vip', 'vip'),
      ('venue_claim', 'venue_claim'),
      ('system', 'system'),
      ('cashier', 'cashier'),
      ('home_game_late', 'home_game_rsvp'),
      ('home_game_live', 'live'),
      ('home_game_new_followed', 'home_game_new'),
      ('home_game_seat', 'home_game_rsvp'),
      ('home_game_table', 'home_group_announcement'),
      ('home_game_waitlist_promoted', 'home_game_rsvp'),
      ('trivia_challenge_accepted', 'trivia_challenges'),
      ('trivia_challenge_received', 'trivia_challenges'),
      ('message', 'new_message'),
      ('dm', 'new_message'),
      ('messenger_message', 'new_message'),
      ('call_incoming', 'incoming_call'),
      ('call_missed', 'missed_call'),
      ('friend_accepted', 'friend_accept'),
      ('follow', 'new_follow'),
      ('follow_request', 'new_follow'),
      ('page_like', 'like'),
      ('post_like', 'like'),
      ('home_post_like', 'like'),
      ('page_comment', 'comment'),
      ('post_comment', 'comment'),
      ('reply', 'comment'),
      ('home_post_comment', 'comment'),
      ('page_mention', 'mention'),
      ('tag', 'mention'),
      ('reel_like', 'like'),
      ('reel_comment', 'comment'),
      ('live_started', 'live'),
      ('going_live', 'live'),
      ('home_game_rsvp_confirmed', 'home_game_rsvp'),
      ('home_game_new_follower', 'home_group_friend_joined'),
      ('home_game_host_broadcast', 'home_group_announcement'),
      ('home_group_announcement_followed', 'home_group_announcement'),
      ('home_group_approved', 'home_group_request'),
      ('home_group_pending_request', 'home_group_request'),
      ('home_group_banned', 'home_group_request'),
      ('home_group_hidden', 'home_group_request'),
      ('home_group_stale_warning', 'home_group_request'),
      ('home_badges_earned', 'achievement'),
      ('venue_claim_approved', 'venue_claim'),
      ('vip_lapse', 'vip'),
      ('vip_stipend', 'vip'),
      ('page_completion_nudge', 'system'),
      ('welcome_back_chips', 'bonus'),
      ('promo_play_through', 'bonus'),
      ('welcome_back_club_nudge', 'bonus'),
      ('welcome_back_play_nudge', 'bonus'),
      ('ticket_received', 'bonus'),
      ('ticket_cancelled', 'bonus'),
      ('late_reg', 'late_reg_closing'),
      ('game_threshold', 'venue_alert'),
      ('geofence_alert', 'venue_alert'),
      ('pnm_follow_update', 'venue_alert'),
      ('page_update', 'venue_alert'),
      ('waitlist_seat_open', 'seat_open'),
      ('waitlist_offer_expired', 'seat_open'),
      ('waitlist_ready', 'seat_open'),
      ('seat_available', 'seat_open'),
      ('cashout_request', 'cashier'),
      ('cashout_request_escrow', 'cashier'),
      ('cashout_overdue', 'cashier'),
      ('cashout_prebreach_warning', 'cashier'),
      ('cashout_approved', 'cashier'),
      ('cashout_cancelled', 'cashier'),
      ('cashout_denied', 'cashier'),
      ('cashout_expired_refund', 'cashier'),
      ('credit_request', 'cashier'),
      ('credit_approved', 'cashier'),
      ('credit_denied', 'cashier'),
      ('credit_cancelled', 'cashier'),
      ('settlement_dispute_filed', 'cashier'),
      ('dispute_resolved', 'cashier'),
      ('accounting_invoice', 'cashier'),
      ('weekly_rakeback_credit', 'cashier'),
      ('agent_weekly_statement', 'cashier'),
      ('invoice_reminder', 'cashier'),
      ('invoice_payment_reported', 'cashier'),
      ('invoice_payment_corrected', 'cashier'),
      ('invoice_payment_not_received', 'cashier'),
      ('diamond_spin_settlement', 'cashier'),
      ('diamond_spin_owner_credit', 'cashier'),
      ('chip_request', 'cashier'),
      ('notice_board_mention', 'club_announcement'),
      ('notice_board_reply', 'club_announcement'),
      ('club_invite_joined', 'club_announcement'),
      ('club_join_request', 'club_announcement'),
      ('club_member_left', 'club_announcement'),
      ('club_role_changed', 'club_announcement'),
      ('member_joined', 'club_announcement'),
      ('club_security', 'system'),
      ('tournament_blinding_off', 'tournament_starting'),
      ('tournament_resumed', 'tournament_starting'),
      ('tournament_cash', 'tournament_starting'),
      ('tournament_reminder_15m', 'tournament_starting'),
      ('tournament_reminder_2m', 'tournament_starting'),
      ('tournament_favorite', 'tournament_favorite'),
      ('tournament_favorite_3m', 'tournament_favorite'),
      ('tournament_favorite_changed', 'tournament_favorite'),
      ('tournament_favorite_registered_3m', 'tournament_starting'),
      ('trivia_nightly_reminder', 'tournament_starting'),
      ('trivia_round_open', 'tournament_starting'),
      ('trivia_nightly_invite', 'nightly_invites'),
      ('bankroll_challenge_ended', 'daily_challenge'),
      ('rakeback_received', 'cashier'),
      ('settlement', 'cashier'),
      ('financial_attestation', 'cashier'),
      ('accounting_invoice_detail', 'cashier'),
      ('financial_digest', 'cashier'),
      ('club_monthly_pnl', 'cashier'),
      ('financial_incident', 'cashier'),
      ('weekly_payout_report', 'cashier'),
      ('union_statements_issued', 'cashier'),
      ('weekly_horse_promo_report', 'cashier'),
      ('weekly_settlement_summary', 'cashier'),
      ('club_invite_signup', 'club_announcement'),
      ('club_invite_verified', 'club_announcement'),
      ('weekly_wire_published', 'system'),
      ('monthly_magazine_published', 'system'),
      -- Types main named on 2026-12-18 (#13733, #13752); the client map lists them,
      -- so the bell switch governs them here too.
      ('engine_break_failed', 'system'),
      ('engine_break_recovered', 'system'),
      ('estate_digest', 'system'),
      ('financial_incident_resolved', 'cashier'),
      ('guarantee_bank_short', 'cashier'),
      ('guarantee_bank_recovered', 'cashier'),
      ('accounting_correction', 'cashier'),
      ('cashier_cashout', 'cashier'),
      ('cashout_requested', 'cashier'),
      ('credit_limit_change', 'cashier'),
      ('commission_claimed', 'cashier'),
      ('union_invoice', 'cashier'),
      ('union_invoice_disputed', 'cashier'),
      ('relaunch_chips_landed', 'bonus'),
      ('announcement_chips_landed', 'bonus'),
      ('vip_renewal_chips', 'vip'),
      ('bankroll_challenge_completed', 'daily_challenge'),
      ('club_ownership_transferred', 'club_announcement'),
      ('player_announcement', 'club_announcement'),
      ('home_game_digest', 'home_group_announcement'),
      ('venue_claim_rejected', 'venue_claim'),
      ('your_turn', 'seat_open'),
      ('your_turn_reminder', 'seat_open'),
      ('time_bank_active', 'seat_open'),
      ('hand_won', 'achievement'),
      ('hand_of_the_day', 'achievement'),
      ('ban_appeal_approved', 'system'),
      ('ban_appeal_denied', 'system'),
      ('moderation_action', 'system'),
      ('moderation_auto_hide', 'system'),
      ('daily_login', 'bonus'),
      ('streak_reward', 'achievement'),
      ('trivia_entry', 'tournament_starting'),
      ('home_group_ownership_transferred', 'home_group_announcement'),
      ('home_invite_redeemed', 'home_group_friend_joined'),
      ('referral_agent_goal_reached', 'club_announcement'),
      ('agent_upgrade_request', 'club_announcement'),
      ('agent_upgrade_approved', 'club_announcement'),
      ('agent_upgrade_declined', 'club_announcement')
  ) AS m(notification_type, pref_key)
  WHERE m.notification_type = btrim(p_type)
$function$;

-- @probe-for: public.prepare_tournament_favorite_reminders
-- @probe-for: public.prepare_tournament_reminders
-- @probe-for: public.fn_set_my_favorite_reminder_options
-- @probe-for: public.fn_set_my_favorite_reminder_skip
-- @probe-for: public.fn_notification_type_pref_key
DO $probe$
BEGIN
  PERFORM public.fn_tournament_favorited_by('00000000-0000-0000-0000-000000000000'::uuid);
  PERFORM public.fn_favorite_reminder_lead('00000000-0000-0000-0000-000000000000'::uuid);
  PERFORM public.prepare_tournament_favorite_reminders(1);
  PERFORM public.prepare_tournament_reminders(1);
  PERFORM public.fn_tournament_favorite_reminder_report(1);
  PERFORM public.fn_my_favorite_reminder_options();
  IF public.fn_notification_type_pref_key('tournament_favorite_3m') IS DISTINCT FROM 'tournament_favorite' THEN
    RAISE EXCEPTION 'the type map did not learn the favorite reminder';
  END IF;
  -- Both player doors refuse a caller with no session, which is what the
  -- installer is.
  BEGIN
    PERFORM public.fn_set_my_favorite_reminder_options(3, false);
    RAISE EXCEPTION 'options accepted a caller with no session';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.fn_set_my_favorite_reminder_skip('00000000-0000-0000-0000-000000000000'::uuid, true);
    RAISE EXCEPTION 'skip accepted a caller with no session';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
