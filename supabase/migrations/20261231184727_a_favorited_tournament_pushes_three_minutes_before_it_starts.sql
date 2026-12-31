-- 20261231184727_a_favorited_tournament_pushes_three_minutes_before_it_starts.sql
--
-- Version reserved by scripts/new-migration.mjs.
--
-- WHAT THIS CHANGES, AND WHY:
--
-- Owner order, December 31, 2026, verbatim: "if a user has a tournament marked
-- as a 'favorite' they should get a push notification 3 minutes before that
-- tournament starts daily."
--
-- Until now the star in the lobby only pinned a game to the top of a list. The
-- only start reminders were the 15 minute and 2 minute pushes to players who had
-- already REGISTERED (prepare_tournament_reminders). A player who starred the
-- Nightly 35K and had not bought in yet was told nothing.
--
-- HOW IT WORKS
--
-- 1. fn_tournament_favorited_by(tournament) answers "who has this starred, right
--    now, and can still play it" from player_lobby_favorites, by the same game
--    key the lobby uses (fn_lobby_tournament_key). A scheduled event is starred
--    by its SCHEDULE, so one star covers every day's edition: that is the
--    "daily" in the order, and it needs no calendar of its own.
-- 2. prepare_tournament_favorite_reminders queues ONE push per starred player
--    from three minutes before the start until the start, and claims a receipt
--    per (tournament, player, scheduled start) in the same transaction, so a
--    player is told once per edition. A rescheduled start is a new receipt.
--    Several starred events due in the same tick are one push that lists them.
-- 3. prepare_tournament_reminders, which the reminder worker already calls on a
--    timer that wakes at the next due moment, calls it first. No new timer, no
--    cron, no second sender.
-- 4. claim_tournament_reminder_pushes and get_tournament_reminder_delivery carry
--    the two new events through the same just-in-time sender, which re-checks at
--    the last moment that the event is still on, still at that time, and still
--    starred.
--
-- TWO EVENTS, BECAUSE THEY ARE TWO PROMISES
--
--   tournament_favorite_registered_3m   the player is in it. The World Hub push
--                                       gate files it under Tournament Starting,
--                                       which reaches a player at any hour.
--   tournament_favorite_3m              the player only starred it. It has its
--                                       own switch (Favorite Tournament
--                                       Reminders) and obeys quiet hours the
--                                       player set and their daily cap.
--
-- RULES IT KEEPS
--
-- - Reachability, never species (CLAUDE.md 10.5, docs/laws.d/
--   a-reminder-needs-a-device.md): a recipient needs an active device; nothing
--   here reads is_horse.
-- - A star does not outlive the door. Measured December 31: 9 of 98 players
--   holding a schedule star were no longer an active member of the event's club
--   or of any club in its union. They are not told about an event they cannot
--   enter. A player who is registered for the edition is always told.
-- - Sit and Gos and Spins are left out. They start when they fill; over seven
--   days a Sit and Go began on average 266 minutes away from its start_time, so
--   "starts in 3 minutes" would be untrue. The SAME defect sat in the registered
--   15 and 2 minute reminders (they filtered game_type = 'spin', and no Spin has
--   that game type): in 14 days 23 such reminders were claimed and only spared
--   the player because each was seated at the time. Fixed here at the filter, in
--   the enqueue and in the BEFORE INSERT claim.
-- - A later day or flight of a multi-day event is not a start a starred player
--   can join, so it is left out.
-- - A registered player who also starred the event gets this push in place of
--   the 2 minute one, not both a minute apart. The 15 minute push is unchanged.
-- - Unlike the registered reminders, a player seated at another table is still
--   told: starring a tournament is asking to be told.
-- - Receipts older than thirty days are removed a few at a time by the same
--   tick, through their own index, so the table cannot grow without bound.
--
-- LOCKS: one new table with its indexes, and function bodies. Nothing on
-- tournaments, push_outbox or any hot table is altered, and the new receipts
-- table has no foreign key (CLAUDE.md section 2 rule 7). player_lobby_favorites
-- holds about 1,000 rows and is read by a scan measured at 0.3 ms.
--
-- @replaces-md5: public.fn_tournament_favorited_by(uuid)=none
-- @replaces-md5: public.prepare_tournament_favorite_reminders(integer)=none
-- @replaces-md5: public.prepare_tournament_reminders(integer)=dfaba6669f346d3e1200984f37c5e24d
-- @replaces-md5: public.claim_tournament_reminder_pushes(integer,integer)=2a2025eae198113d99cec54f1472c462
-- @replaces-md5: public.get_tournament_reminder_delivery(uuid[])=5058afd92e8210e6bbff4a265260ae5f
-- @replaces-md5: public.trg_claim_tournament_reminder()=c1d7a5f300f9228bd9425018c9cea11c
-- @live-proof: position('prepare_tournament_favorite_reminders' in pg_get_functiondef('public.prepare_tournament_reminders(integer)'::regprocedure)) > 0
-- @live-proof: position('tournament_favorite_registered_3m' in pg_get_functiondef('public.claim_tournament_reminder_pushes(integer,integer)'::regprocedure)) > 0
-- @live-proof: position('reminder_unfavorited' in pg_get_functiondef('public.get_tournament_reminder_delivery(uuid[])'::regprocedure)) > 0
-- @live-proof: position('SNG' in pg_get_functiondef('public.trg_claim_tournament_reminder()'::regprocedure)) > 0
-- @live-proof: to_regclass('public.tournament_favorite_reminder_receipts') IS NOT NULL
-- @live-proof: NOT has_function_privilege('authenticated', 'public.prepare_tournament_favorite_reminders(integer)', 'EXECUTE')
-- @live-proof: NOT has_table_privilege('authenticated', 'public.tournament_favorite_reminder_receipts', 'SELECT')
-- @live-proof: NOT has_table_privilege('service_role', 'public.tournament_favorite_reminder_receipts', 'INSERT')
-- @probe-exempt: public.trg_claim_tournament_reminder a trigger function is not called directly; the probe below reaches it through the enqueue it guards

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE TABLE public.tournament_favorite_reminder_receipts (
  tournament_id uuid NOT NULL,
  recipient_user_id uuid NOT NULL,
  scheduled_start_at timestamptz NOT NULL,
  outbox_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tournament_id, recipient_user_id, scheduled_start_at)
);
CREATE INDEX tournament_favorite_reminder_receipts_outbox_idx
  ON public.tournament_favorite_reminder_receipts (outbox_id);
CREATE INDEX tournament_favorite_reminder_receipts_start_idx
  ON public.tournament_favorite_reminder_receipts (scheduled_start_at);
ALTER TABLE public.tournament_favorite_reminder_receipts ENABLE ROW LEVEL SECURITY;
-- Written only by the SECURITY DEFINER enqueue; read only by the service role.
REVOKE ALL ON public.tournament_favorite_reminder_receipts FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.tournament_favorite_reminder_receipts TO service_role;

CREATE OR REPLACE FUNCTION public.fn_tournament_favorited_by(p_tournament_id uuid)
 RETURNS SETOF uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  WITH RECURSIVE t AS (
    SELECT x.id, x.club_id, x.union_id, public.fn_lobby_tournament_key(x) AS k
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
$function$;
REVOKE ALL ON FUNCTION public.fn_tournament_favorited_by(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_tournament_favorited_by(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.prepare_tournament_favorite_reminders(p_limit integer DEFAULT 300)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  u record;
  v_id uuid;
  v_count integer;
  v_minutes integer;
  v_minutes_text text;
  v_queued integer := 0;
  v_next timestamptz;
  v_won integer[];
  v_names text;
  v_title text;
  v_body text;
  v_url text;
  v_tag text;
  v_first integer;
  v_registered boolean;
  i integer;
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
            AND tp.status IN ('registered', 'playing')) AS registered
      FROM public.tournaments t
      CROSS JOIN LATERAL public.fn_tournament_favorited_by(t.id) AS f(user_id)
      WHERE t.status IN ('ANNOUNCED', 'REGISTERING') AND t.game_type != 'spin'
        AND t.start_time > now() AND t.start_time <= now() + interval '3 minutes'
        -- REACHABILITY, NOT SPECIES: the same predicate as the registered
        -- reminders. Anyone who enrols a device is admitted on the next tick.
        AND EXISTS (SELECT 1 FROM public.push_subscriptions s
          WHERE s.user_id = f.user_id AND s.is_active)
        AND NOT EXISTS (SELECT 1 FROM public.tournament_favorite_reminder_receipts r
          WHERE r.tournament_id = t.id AND r.recipient_user_id = f.user_id
            AND r.scheduled_start_at = t.start_time)
    )
    SELECT d.user_id,
      array_agg(d.id ORDER BY d.start_time, d.id) AS ids,
      array_agg(d.start_time ORDER BY d.start_time, d.id) AS starts,
      array_agg(d.name ORDER BY d.start_time, d.id) AS names,
      array_agg(d.detail ORDER BY d.start_time, d.id) AS details,
      array_agg(d.registered ORDER BY d.start_time, d.id) AS registered,
      array_agg(d.status ORDER BY d.start_time, d.id) AS statuses
    FROM due d GROUP BY d.user_id
    ORDER BY min(d.start_time), d.user_id LIMIT p_limit
  LOOP
    v_id := gen_random_uuid();
    v_won := '{}';
    -- The receipt is the claim. Two concurrent callers cannot both win it, and
    -- the push row is written only for the editions this caller won.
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
      v_url := '/hub/club-arena/tournaments/' || u.ids[v_first];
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
    v_tag := 'tf:' || u.ids[v_first] || ':' || (extract(epoch FROM u.starts[v_first]) * 1000)::bigint;
    INSERT INTO public.push_outbox
      (id, recipient_user_id, title, body, url, event, related_entity_id, tag)
    VALUES (v_id, u.user_id, v_title, left(v_body, 500), v_url,
      CASE WHEN v_registered THEN 'tournament_favorite_registered_3m' ELSE 'tournament_favorite_3m' END,
      CASE WHEN array_length(v_won, 1) = 1 THEN u.ids[v_first] END, v_tag);
    v_queued := v_queued + 1;
  END LOOP;
  -- The worker sleeps at most thirty seconds, so only the next few minutes of
  -- starts can move its wake-up time.
  SELECT min(greatest(t.start_time - interval '3 minutes', now())) INTO v_next
  FROM public.tournaments t
  WHERE t.status IN ('ANNOUNCED', 'REGISTERING') AND t.game_type != 'spin'
    AND t.start_time > now() AND t.start_time <= now() + interval '5 minutes'
    AND EXISTS (
      SELECT 1 FROM public.fn_tournament_favorited_by(t.id) AS f(user_id)
      WHERE EXISTS (SELECT 1 FROM public.push_subscriptions s
          WHERE s.user_id = f.user_id AND s.is_active)
        AND NOT EXISTS (SELECT 1 FROM public.tournament_favorite_reminder_receipts r
          WHERE r.tournament_id = t.id AND r.recipient_user_id = f.user_id
            AND r.scheduled_start_at = t.start_time));
  -- Retention: a receipt only matters until its start has passed. Removed a few
  -- at a time through tournament_favorite_reminder_receipts_start_idx.
  DELETE FROM public.tournament_favorite_reminder_receipts r
  WHERE r.ctid = ANY (ARRAY(
    SELECT x.ctid FROM public.tournament_favorite_reminder_receipts x
    WHERE x.scheduled_start_at < now() - interval '30 days' LIMIT 200));
  RETURN jsonb_build_object('queued', v_queued, 'next_due_at', v_next);
END;
$function$;
REVOKE ALL ON FUNCTION public.prepare_tournament_favorite_reminders(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prepare_tournament_favorite_reminders(integer) TO service_role;

-- The live definition (pg_get_functiondef, December 31, 2026) with five changes:
-- it calls the favorite enqueue first; a registered player who was sent the
-- favorite push is not also sent the 2 minute one; Sit and Gos and Spins, whose
-- start_time is a placeholder, are left out; next_due_at takes the earlier of
-- the two; and oldest_pending_at counts the new events.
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
            AND fr.scheduled_start_at = t.start_time))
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
            AND fr.recipient_user_id = tp.user_id AND fr.scheduled_start_at = t.start_time)));
  v_next := least(v_next, (v_favorite ->> 'next_due_at')::timestamptz);
  SELECT min(created_at) INTO v_oldest FROM public.push_outbox
    WHERE event IN ('tournament_reminder_15m', 'tournament_reminder_2m', 'tournament_favorite_3m', 'tournament_favorite_registered_3m')
      AND (status = 'pending' OR (status = 'processing' AND coalesce(claimed_at, created_at) < now() - interval '15 minutes'));
  RETURN jsonb_build_object('busy', false,
    'queued', v_queued + coalesce((v_favorite ->> 'queued')::integer, 0),
    'accounted', v_accounted, 'favorite_queued', coalesce((v_favorite ->> 'queued')::integer, 0),
    'next_due_at', v_next, 'oldest_pending_at', v_oldest);
END;
$function$;
REVOKE ALL ON FUNCTION public.prepare_tournament_reminders(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prepare_tournament_reminders(integer) TO service_role;

-- The live BEFORE INSERT claim with one line added: the same Sit and Go and Spin
-- filter, so the rule holds at the table and not only in one function's WHERE.
CREATE OR REPLACE FUNCTION public.trg_claim_tournament_reminder()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_tournament uuid;
  v_start timestamptz;
  v_name text;
  v_stage text;
  v_due timestamptz;
  v_expires timestamptz;
  v_tag text;
  v_seated boolean;
  v_claimed boolean;
BEGIN
  IF NEW.event NOT IN ('tournament_reminder_15m', 'tournament_reminder_2m')
     OR NEW.event IS NULL THEN RETURN NEW; END IF;
  IF NEW.status != 'pending' THEN RETURN NEW; END IF;
  -- A reminder needs a device to reach. Reachability, never species: the same
  -- line refuses a human with no subscription and admits a horse with one.
  -- No receipt is claimed here - see the header.
  IF NOT EXISTS (SELECT 1 FROM public.push_subscriptions s
    WHERE s.user_id = NEW.recipient_user_id AND s.is_active) THEN RETURN NULL; END IF;
  v_stage := CASE NEW.event WHEN 'tournament_reminder_15m' THEN '15m' ELSE '2m' END;
  v_tournament := NEW.related_entity_id;
  IF v_tournament IS NULL THEN
    v_tournament := substring(NEW.url FROM '/tournaments/([0-9a-fA-F-]{36})$')::uuid;
  END IF;
  SELECT t.start_time, t.name INTO v_start, v_name
  FROM public.tournaments t
  WHERE t.id = v_tournament AND t.status IN ('ANNOUNCED', 'REGISTERING')
    AND t.game_type != 'spin'
    AND upper(coalesce(t.tournament_type, '')) NOT IN ('SNG', 'SPIN')
    AND EXISTS (SELECT 1 FROM public.tournament_players tp
      WHERE tp.tournament_id = t.id AND tp.user_id = NEW.recipient_user_id
        AND tp.status IN ('registered', 'playing'));
  IF NOT FOUND OR v_start IS NULL THEN RETURN NULL; END IF;
  v_due := v_start - CASE v_stage WHEN '15m' THEN interval '15 minutes' ELSE interval '2 minutes' END;
  v_expires := v_start - CASE v_stage WHEN '15m' THEN interval '2 minutes' ELSE interval '0' END;
  IF now() < v_due OR now() >= v_expires THEN RETURN NULL; END IF;
  v_tag := 'tr:' || v_tournament || ':' || (extract(epoch FROM v_start) * 1000)::bigint || ':' || v_stage;
  -- An intent selected before a concurrent reschedule cannot acquire its new version.
  IF NEW.tag IS NOT NULL AND NEW.tag != v_tag THEN RETURN NULL; END IF;
  SELECT EXISTS (SELECT 1 FROM public.table_seats ts
    WHERE ts.user_id = NEW.recipient_user_id AND ts.left_at IS NULL) INTO v_seated;
  INSERT INTO public.tournament_reminder_receipts
    (tournament_id, recipient_user_id, scheduled_start_at, stage, outcome, outbox_id)
  VALUES (v_tournament, NEW.recipient_user_id, v_start, v_stage,
    CASE WHEN v_seated THEN 'seated' ELSE 'queued' END,
    CASE WHEN v_seated THEN NULL ELSE NEW.id END)
  ON CONFLICT DO NOTHING RETURNING true INTO v_claimed;
  IF v_claimed IS NOT TRUE OR v_seated THEN RETURN NULL; END IF;
  NEW.related_entity_id := v_tournament;
  NEW.tag := v_tag;
  NEW.url := '/hub/club-arena/tournaments/' || v_tournament;
  NEW.title := 'Tournament Starting Soon';
  NEW.body := CASE v_stage WHEN '15m'
    THEN 'Your Tournament "' || v_name || '" Starts In 15 Minutes!'
    ELSE 'Get Ready! "' || v_name || '" Starts In 2 Minutes!' END;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.trg_claim_tournament_reminder() FROM PUBLIC, anon, authenticated;

-- The live definition with the new events added to both lists.
CREATE OR REPLACE FUNCTION public.claim_tournament_reminder_pushes(p_limit integer DEFAULT 100, p_max_attempts integer DEFAULT 5)
 RETURNS SETOF push_outbox
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
  UPDATE public.push_outbox o SET status = CASE WHEN o.attempts >= 5 THEN 'failed' ELSE 'pending' END,
    claimed_at = NULL, failure_reason = CASE WHEN o.attempts >= 5 THEN 'reminder_attempts_exhausted' ELSE 'reminder_claim_expired' END
  WHERE o.id IN (SELECT q.id FROM public.push_outbox q
    WHERE q.event IN ('tournament_reminder_15m', 'tournament_reminder_2m', 'tournament_favorite_3m', 'tournament_favorite_registered_3m')
      AND ((q.status = 'processing' AND coalesce(q.claimed_at, q.created_at) < now() - interval '15 minutes')
        OR (q.status = 'pending' AND q.attempts >= 5))
    ORDER BY q.created_at, q.id LIMIT 300 FOR UPDATE SKIP LOCKED);
  RETURN QUERY
  UPDATE public.push_outbox o SET status = 'processing', attempts = o.attempts + 1, claimed_at = now()
  WHERE o.id IN (SELECT q.id FROM public.push_outbox q WHERE q.status = 'pending'
    AND q.event IN ('tournament_reminder_15m', 'tournament_reminder_2m', 'tournament_favorite_3m', 'tournament_favorite_registered_3m')
    AND q.attempts < least(greatest(p_max_attempts, 1), 5)
    ORDER BY q.created_at, q.id LIMIT least(greatest(p_limit, 1), 300) FOR UPDATE SKIP LOCKED)
  RETURNING o.*;
END;
$function$;
REVOKE ALL ON FUNCTION public.claim_tournament_reminder_pushes(integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_tournament_reminder_pushes(integer, integer) TO service_role;

-- The live definition, unchanged for the registered reminders, plus one branch
-- for the favorite push. One push can carry several editions, so the branch
-- answers per push: it is sent while ANY of its editions is still on, at that
-- time and starred, and expires at the last such start.
CREATE OR REPLACE FUNCTION public.get_tournament_reminder_delivery(p_outbox_ids uuid[])
 RETURNS TABLE(outbox_id uuid, expires_at timestamp with time zone, skip_reason text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT o.id, r.scheduled_start_at - CASE r.stage WHEN '15m' THEN interval '2 minutes' ELSE interval '0' END,
    CASE
      WHEN r.outbox_id IS NULL THEN 'reminder_unversioned'
      WHEN t.id IS NULL OR t.status NOT IN ('ANNOUNCED', 'REGISTERING') OR t.game_type = 'spin' THEN 'reminder_canceled'
      WHEN t.start_time IS DISTINCT FROM r.scheduled_start_at THEN 'reminder_rescheduled'
      WHEN now() >= r.scheduled_start_at - CASE r.stage WHEN '15m' THEN interval '2 minutes' ELSE interval '0' END THEN 'reminder_expired'
      WHEN NOT EXISTS (SELECT 1 FROM public.tournament_players tp WHERE tp.tournament_id = r.tournament_id
        AND tp.user_id = r.recipient_user_id AND tp.status IN ('registered', 'playing')) THEN 'reminder_unregistered'
      WHEN EXISTS (SELECT 1 FROM public.table_seats ts WHERE ts.user_id = r.recipient_user_id AND ts.left_at IS NULL) THEN 'reminder_seated'
      ELSE NULL
    END
  FROM public.push_outbox o
  LEFT JOIN public.tournament_reminder_receipts r ON r.outbox_id = o.id AND r.recipient_user_id = o.recipient_user_id
  LEFT JOIN public.tournaments t ON t.id = r.tournament_id
  WHERE o.id = ANY(p_outbox_ids) AND o.event IN ('tournament_reminder_15m', 'tournament_reminder_2m')
  UNION ALL
  SELECT o.id,
    max(e.scheduled_start_at) FILTER (WHERE e.reason IS NULL),
    CASE WHEN count(e.tournament_id) = 0 THEN 'reminder_unversioned'
      WHEN bool_or(e.reason IS NULL) THEN NULL
      ELSE min(e.reason) END
  FROM public.push_outbox o
  LEFT JOIN LATERAL (
    SELECT fr.tournament_id, fr.scheduled_start_at,
      CASE
        WHEN t.id IS NULL OR t.status NOT IN ('ANNOUNCED', 'REGISTERING') OR t.game_type = 'spin' THEN 'reminder_canceled'
        WHEN t.start_time IS DISTINCT FROM fr.scheduled_start_at THEN 'reminder_rescheduled'
        WHEN now() >= fr.scheduled_start_at THEN 'reminder_expired'
        WHEN NOT EXISTS (SELECT 1 FROM public.fn_tournament_favorited_by(fr.tournament_id) AS f(user_id)
          WHERE f.user_id = fr.recipient_user_id) THEN 'reminder_unfavorited'
        ELSE NULL
      END AS reason
    FROM public.tournament_favorite_reminder_receipts fr
    LEFT JOIN public.tournaments t ON t.id = fr.tournament_id
    WHERE fr.outbox_id = o.id AND fr.recipient_user_id = o.recipient_user_id
  ) e ON true
  WHERE o.id = ANY(p_outbox_ids)
    AND o.event IN ('tournament_favorite_3m', 'tournament_favorite_registered_3m')
  GROUP BY o.id;
$function$;
REVOKE ALL ON FUNCTION public.get_tournament_reminder_delivery(uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_tournament_reminder_delivery(uuid[]) TO service_role;

-- Every new body runs once before COMMIT, in a subtransaction that is always
-- undone, so whatever it queued or claimed is rolled back with it.
-- @probe-for: public.prepare_tournament_favorite_reminders
-- @probe-for: public.prepare_tournament_reminders
-- @probe-for: public.claim_tournament_reminder_pushes
DO $probe$
BEGIN
  PERFORM public.fn_tournament_favorited_by('00000000-0000-0000-0000-000000000000'::uuid);
  PERFORM public.prepare_tournament_favorite_reminders(1);
  PERFORM public.prepare_tournament_reminders(1);
  PERFORM public.claim_tournament_reminder_pushes(1, 1);
  PERFORM public.get_tournament_reminder_delivery('{}'::uuid[]);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
