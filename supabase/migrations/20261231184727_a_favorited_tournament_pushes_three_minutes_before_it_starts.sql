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
--    now" from player_lobby_favorites, by the same game key the lobby uses
--    (fn_lobby_tournament_key). A scheduled event is starred by its SCHEDULE, so
--    one star covers every day's edition: that is the "daily" in the order, and
--    it needs no calendar of its own.
-- 2. prepare_tournament_favorite_reminders queues one push per starred player
--    from three minutes before the start until the start, and writes a receipt
--    (tournament, player, scheduled start) in the same transaction, so a player
--    is told once per edition. A rescheduled start is a new receipt.
-- 3. prepare_tournament_reminders, which the reminder worker already calls on a
--    timer that wakes at the next due moment, calls it first. No new timer, no
--    cron, no second sender.
-- 4. claim_tournament_reminder_pushes and get_tournament_reminder_delivery carry
--    the new event (tournament_favorite_3m) through the same just-in-time sender,
--    which re-checks at the last moment that the event is still on, still at
--    that time, and still starred.
--
-- RULES IT KEEPS
--
-- - Reachability, never species (CLAUDE.md 10.5, docs/laws.d/
--   a-reminder-needs-a-device.md): a recipient needs an active device; nothing
--   here reads is_horse.
-- - Sit and Gos and Spins are left out. They start when they fill; their
--   start_time is a placeholder, so "starts in 3 minutes" would be untrue.
-- - A registered player who also starred the event gets this push in place of
--   the 2 minute one, not both a minute apart. The 15 minute push is unchanged.
-- - Unlike the registered reminders, a player seated at another table is still
--   told: starring a tournament is asking to be told.
-- - The switch is the existing "Tournament Starting" notification type (the
--   World Hub push gate maps the event to it), and removing the star stops it.
--
-- LOCKS: one new table and function bodies. Nothing on tournaments, push_outbox
-- or any hot table is altered, and the new receipts table has no foreign key
-- (CLAUDE.md section 2 rule 7). player_lobby_favorites holds about 1,000 rows
-- and is read by a scan measured at 0.3 ms, so it gets no index.
--
-- @replaces-md5: public.fn_tournament_favorited_by(uuid)=none
-- @replaces-md5: public.prepare_tournament_favorite_reminders(integer)=none
-- @replaces-md5: public.prepare_tournament_reminders(integer)=dfaba6669f346d3e1200984f37c5e24d
-- @replaces-md5: public.claim_tournament_reminder_pushes(integer,integer)=2a2025eae198113d99cec54f1472c462
-- @replaces-md5: public.get_tournament_reminder_delivery(uuid[])=5058afd92e8210e6bbff4a265260ae5f
-- @live-proof: position('prepare_tournament_favorite_reminders' in pg_get_functiondef('public.prepare_tournament_reminders(integer)'::regprocedure)) > 0
-- @live-proof: position('tournament_favorite_3m' in pg_get_functiondef('public.claim_tournament_reminder_pushes(integer,integer)'::regprocedure)) > 0
-- @live-proof: position('reminder_unfavorited' in pg_get_functiondef('public.get_tournament_reminder_delivery(uuid[])'::regprocedure)) > 0
-- @live-proof: to_regclass('public.tournament_favorite_reminder_receipts') IS NOT NULL
-- @live-proof: NOT has_function_privilege('authenticated', 'public.prepare_tournament_favorite_reminders(integer)', 'EXECUTE')
-- @live-proof: NOT has_table_privilege('authenticated', 'public.tournament_favorite_reminder_receipts', 'SELECT')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE TABLE public.tournament_favorite_reminder_receipts (
  tournament_id uuid NOT NULL,
  recipient_user_id uuid NOT NULL,
  scheduled_start_at timestamptz NOT NULL,
  outbox_id uuid NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tournament_id, recipient_user_id, scheduled_start_at)
);
ALTER TABLE public.tournament_favorite_reminder_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.tournament_favorite_reminder_receipts FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.tournament_favorite_reminder_receipts TO service_role;

CREATE OR REPLACE FUNCTION public.fn_tournament_favorited_by(p_tournament_id uuid)
 RETURNS SETOF uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  WITH RECURSIVE t AS (
    SELECT x.club_id, public.fn_lobby_tournament_key(x) AS k
    FROM public.tournaments x
    WHERE x.id = p_tournament_id
      AND upper(coalesce(x.tournament_type, '')) NOT IN ('SNG', 'SPIN')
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
  WHERE t.k LIKE 'schedule:%' OR t.k LIKE 'tournament:%' OR pf.club_id = t.club_id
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
  c record;
  v_id uuid;
  v_count integer;
  v_minutes integer;
  v_queued integer := 0;
  v_next timestamptz;
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 1000 THEN
    RAISE EXCEPTION 'Reminder batch limit must be between 1 and 1000' USING ERRCODE = '22023';
  END IF;
  FOR c IN
    SELECT t.id, t.start_time, f.user_id,
      coalesce(nullif(btrim(t.name), ''), 'Your Tournament') AS name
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
    ORDER BY t.start_time, t.id, f.user_id LIMIT p_limit
  LOOP
    v_id := gen_random_uuid();
    -- The receipt is the claim. Two concurrent callers cannot both win it, and
    -- the push row is written only by the one that did.
    INSERT INTO public.tournament_favorite_reminder_receipts
      (tournament_id, recipient_user_id, scheduled_start_at, outbox_id)
    VALUES (c.id, c.user_id, c.start_time, v_id)
    ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS v_count = ROW_COUNT;
    IF v_count = 0 THEN CONTINUE; END IF;
    v_minutes := greatest(1, ceil(extract(epoch FROM c.start_time - now()) / 60.0)::integer);
    INSERT INTO public.push_outbox
      (id, recipient_user_id, title, body, url, event, related_entity_id, tag)
    VALUES (v_id, c.user_id, 'Favorite Tournament Starting Soon',
      'Your Favorite "' || c.name || '" Starts In ' || v_minutes
        || CASE WHEN v_minutes = 1 THEN ' Minute!' ELSE ' Minutes!' END,
      '/hub/club-arena/tournaments/' || c.id, 'tournament_favorite_3m', c.id,
      'tf:' || c.id || ':' || (extract(epoch FROM c.start_time) * 1000)::bigint);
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
  RETURN jsonb_build_object('queued', v_queued, 'next_due_at', v_next);
END;
$function$;
REVOKE ALL ON FUNCTION public.prepare_tournament_favorite_reminders(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prepare_tournament_favorite_reminders(integer) TO service_role;

-- The live definition (pg_get_functiondef, December 31, 2026) with four changes:
-- it calls the favorite enqueue first, a registered player who was sent the
-- favorite push is not also sent the 2 minute one, next_due_at takes the earlier
-- of the two, and oldest_pending_at counts the new event.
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
    WHERE event IN ('tournament_reminder_15m', 'tournament_reminder_2m', 'tournament_favorite_3m')
      AND (status = 'pending' OR (status = 'processing' AND coalesce(claimed_at, created_at) < now() - interval '15 minutes'));
  RETURN jsonb_build_object('busy', false,
    'queued', v_queued + coalesce((v_favorite ->> 'queued')::integer, 0),
    'accounted', v_accounted, 'favorite_queued', coalesce((v_favorite ->> 'queued')::integer, 0),
    'next_due_at', v_next, 'oldest_pending_at', v_oldest);
END;
$function$;
REVOKE ALL ON FUNCTION public.prepare_tournament_reminders(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prepare_tournament_reminders(integer) TO service_role;

-- The live definition with the new event added to both lists.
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
    WHERE q.event IN ('tournament_reminder_15m', 'tournament_reminder_2m', 'tournament_favorite_3m')
      AND ((q.status = 'processing' AND coalesce(q.claimed_at, q.created_at) < now() - interval '15 minutes')
        OR (q.status = 'pending' AND q.attempts >= 5))
    ORDER BY q.created_at, q.id LIMIT 300 FOR UPDATE SKIP LOCKED);
  RETURN QUERY
  UPDATE public.push_outbox o SET status = 'processing', attempts = o.attempts + 1, claimed_at = now()
  WHERE o.id IN (SELECT q.id FROM public.push_outbox q WHERE q.status = 'pending'
    AND q.event IN ('tournament_reminder_15m', 'tournament_reminder_2m', 'tournament_favorite_3m')
    AND q.attempts < least(greatest(p_max_attempts, 1), 5)
    ORDER BY q.created_at, q.id LIMIT least(greatest(p_limit, 1), 300) FOR UPDATE SKIP LOCKED)
  RETURNING o.*;
END;
$function$;
REVOKE ALL ON FUNCTION public.claim_tournament_reminder_pushes(integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_tournament_reminder_pushes(integer, integer) TO service_role;

-- The live definition, unchanged for the registered reminders, plus one branch
-- for the favorite push: still on, still at that time, still starred.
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
  SELECT o.id, fr.scheduled_start_at,
    CASE
      WHEN fr.outbox_id IS NULL THEN 'reminder_unversioned'
      WHEN t.id IS NULL OR t.status NOT IN ('ANNOUNCED', 'REGISTERING') OR t.game_type = 'spin' THEN 'reminder_canceled'
      WHEN t.start_time IS DISTINCT FROM fr.scheduled_start_at THEN 'reminder_rescheduled'
      WHEN now() >= fr.scheduled_start_at THEN 'reminder_expired'
      WHEN NOT EXISTS (SELECT 1 FROM public.fn_tournament_favorited_by(fr.tournament_id) AS f(user_id)
        WHERE f.user_id = fr.recipient_user_id) THEN 'reminder_unfavorited'
      ELSE NULL
    END
  FROM public.push_outbox o
  LEFT JOIN public.tournament_favorite_reminder_receipts fr ON fr.outbox_id = o.id AND fr.recipient_user_id = o.recipient_user_id
  LEFT JOIN public.tournaments t ON t.id = fr.tournament_id
  WHERE o.id = ANY(p_outbox_ids) AND o.event = 'tournament_favorite_3m';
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
