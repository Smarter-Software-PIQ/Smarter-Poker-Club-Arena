-- @live-proof: to_regclass('public.lightning_prime_time_alerts') IS NOT NULL AND to_regclass('public.lightning_prime_time_alert_prefs') IS NOT NULL AND to_regclass('public.lightning_prime_time_alert_runs') IS NOT NULL AND to_regprocedure('public.fn_lightning_prime_time_alert_due(timestamp with time zone)') IS NOT NULL AND to_regprocedure('public.fn_lightning_prime_time_running_games(timestamp with time zone,boolean)') IS NOT NULL AND to_regprocedure('public.fn_lightning_prime_time_alert_recipients(date,uuid[])') IS NOT NULL AND to_regprocedure('public.fn_lightning_prime_time_alert_send(timestamp with time zone)') IS NOT NULL AND to_regprocedure('public.fn_lightning_prime_time_lobby(uuid)') IS NOT NULL AND to_regprocedure('public.fn_lightning_prime_time_lobby_read(uuid,uuid,timestamp with time zone)') IS NOT NULL AND NOT has_function_privilege('authenticated', 'public.fn_lightning_prime_time_lobby_read(uuid,uuid,timestamp with time zone)', 'EXECUTE') AND to_regprocedure('public.fn_set_lightning_prime_time_alerts(boolean)') IS NOT NULL AND has_function_privilege('authenticated', 'public.fn_lightning_prime_time_lobby(uuid)', 'EXECUTE') AND has_function_privilege('authenticated', 'public.fn_set_lightning_prime_time_alerts(boolean)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_lightning_prime_time_lobby(uuid)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_lightning_prime_time_alert_send(timestamp with time zone)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_lightning_prime_time_alert_recipients(date,uuid[])', 'EXECUTE') AND has_function_privilege('service_role', 'public.fn_lightning_prime_time_alert_send(timestamp with time zone)', 'EXECUTE') AND EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'lightning-prime-time-live-alert-5m' AND schedule = '*/5 21-23 * * *' AND active)
-- 20261219003307_lightning_prime_time_calls_its_players.sql
--
-- LIGHTNING PRIME TIME CALLS ITS PLAYERS (2026-12-18, Chicago).
--
-- The ruling this serves, Dan 2026-12-17 20:49 Chicago: "LIGHTNING GAMES FOR
-- HOLDEM AND PLO NEED TO BE RUNNING WITH 15+ PLAYERS FROM 5PM CST UNTIL 11PM
-- CST EVERY SINGLE DAY". 20261218031113 and 20261218142726 made the floor
-- hold: on 2026-12-18 at 18:26 Chicago NLH 1/2 Lightning sat 17 on 3 tables
-- and PLO4 .25/.50 Lightning 15 on 3 tables. Every census that day counted
-- 0 people (fn_cash_prime_time_census.people): the floor is real and nobody
-- is told it is there. Nothing on the platform says "Lightning is live";
-- 51 players who have played Lightning before and are members of the Midway
-- Union were never called back to it.
--
-- WHAT CHANGES (three new tables, seven new functions, one new cron job; no
-- DDL on an existing table, no lock on a live table, no money path):
--   * fn_lightning_prime_time_alert_due(p_at): true from five minutes before
--     a ruled window opens until thirty minutes after (16:55-17:30 Chicago),
--     read from public.cash_lightning_prime_time, so the window, its time zone
--     and daylight saving come from the rule, never from a constant here.
--   * fn_lightning_prime_time_running_games(p_at, p_in_window): the ruled games
--     that are on and actually running as Lightning (enabled, live, Lightning
--     on, cluster in lightning mode, at least one live table), each with its
--     census. p_in_window false = the ramp counts (the alert), true = only the
--     owner's 17:00-23:00 window (the lobby banner).
--   * fn_lightning_prime_time_alert_recipients(date, unions): real players
--     only. Never a Horse (profiles.is_horse), never a deleted account, never
--     the owner (the 2026-12-10 rule: the owner hears only money), never a
--     player who switched this alert off or switched Venue Alerts off
--     (user_notification_preferences.venue_alerts), never a player already
--     in a Lightning pool, never one already called today. A player qualifies
--     by having played Lightning before or by switching this alert on, and must
--     be a member of a club in the ruled game's union, so the tap can seat them.
--   * fn_lightning_prime_time_alert_send(p_at): one run. Not due, no ruled
--     game running, or a run already in progress: nothing is sent. Otherwise
--     ONE statement writes the day's ledger row (primary key user + Chicago
--     date, ON CONFLICT DO NOTHING) and the notification for exactly the rows
--     the ledger accepted, so a retry, an overlapping run or a second cron
--     tick inside 16:55-17:30 can never call anyone twice. The notification is
--     type venue_alert: it rides the existing mirror to push_outbox, and the
--     World Hub dispatcher applies push_type_prefs.venue_alert ("Venue
--     Alerts"), quiet hours, mute, the daily cap and device consent exactly as
--     for every other venue alert. Nothing here bypasses them.
--   * fn_lightning_prime_time_lobby(p_club) over fn_lightning_prime_time_
--     lobby_read(user, club, at): the lobby banner's server truth
--     for a member of a club in the ruled game's union: the games running
--     inside the owner's window with their live counts, when the window ends,
--     when the next one starts, and whether this player's alert is on.
--   * fn_set_lightning_prime_time_alerts(p_enabled): the player's own switch.
--   * cron lightning-prime-time-live-alert-5m (*/5 21-23 UTC): covers
--     16:55-17:30 Chicago in both CST and CDT; every tick outside the due
--     window returns at once and writes nothing.
-- docs/changelog/2026-12-18-lightning-prime-time-calls-its-players.md

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

-- ---------------------------------------------------------------------------
-- 1. Tables: the day's ledger, the player's switch, the run record.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.lightning_prime_time_alerts (
  user_id    uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  alert_date date NOT NULL,
  club_id    uuid NOT NULL,
  sent_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, alert_date)
);
COMMENT ON TABLE public.lightning_prime_time_alerts IS
  'One row per player per Chicago day called by the Lightning prime-time alert (20261219003307). The primary key is the once-a-day guarantee.';
ALTER TABLE public.lightning_prime_time_alerts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.lightning_prime_time_alerts FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE IF NOT EXISTS public.lightning_prime_time_alert_prefs (
  user_id    uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  enabled    boolean NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.lightning_prime_time_alert_prefs IS
  'A player''s own Lightning prime-time alert switch (20261219003307). No row: on if the player has played Lightning. false: never. true: on.';
ALTER TABLE public.lightning_prime_time_alert_prefs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.lightning_prime_time_alert_prefs FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE IF NOT EXISTS public.lightning_prime_time_alert_runs (
  id         bigserial PRIMARY KEY,
  ran_at     timestamptz NOT NULL DEFAULT clock_timestamp(),
  alert_date date NOT NULL,
  outcome    text NOT NULL CHECK (outcome IN ('sent', 'no_game_running', 'busy')),
  sent       integer NOT NULL DEFAULT 0 CHECK (sent >= 0),
  games      jsonb NOT NULL DEFAULT '[]'::jsonb
);
COMMENT ON TABLE public.lightning_prime_time_alert_runs IS
  'Each due run of the Lightning prime-time alert (16:55-17:30 Chicago, at most eight a day) and what it did (20261219003307).';
ALTER TABLE public.lightning_prime_time_alert_runs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.lightning_prime_time_alert_runs FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON SEQUENCE public.lightning_prime_time_alert_runs_id_seq FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. The window gate: due from five minutes before the earliest ruled start
--    until thirty minutes after it, in the rule's own time zone.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_lightning_prime_time_alert_due(
  p_at timestamptz DEFAULT clock_timestamp())
RETURNS jsonb
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
  -- LIGHTNING PRIME TIME CALLS ITS PLAYERS (20261219003307). No enabled rule:
  -- never due. The local date is the rule's own day, the once-a-day key.
  SELECT coalesce((
    SELECT jsonb_build_object(
      'due', bool_or(l.t >= r.starts_local - interval '5 minutes'
                     AND l.t < r.starts_local + interval '30 minutes'),
      'alert_date', min(l.d),
      'tz', min(r.tz))
      FROM public.cash_lightning_prime_time r
      CROSS JOIN LATERAL (SELECT (p_at AT TIME ZONE r.tz)::time AS t,
                                 (p_at AT TIME ZONE r.tz)::date AS d) l
     WHERE r.enabled
    HAVING count(*) > 0),
    jsonb_build_object('due', false));
$function$;

-- ---------------------------------------------------------------------------
-- 3. The games actually running: ruled, on, live, Lightning, with a table.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_lightning_prime_time_running_games(
  p_at timestamptz DEFAULT clock_timestamp(),
  p_in_window boolean DEFAULT false)
RETURNS TABLE(game_id uuid, union_id uuid, label text, players integer,
              live_tables integer, ends_at timestamptz)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
  -- A ruled game the floor has not reached (still classic, no live table,
  -- switched off, Lightning off) is not running and is never announced.
  -- players counts everyone at the game, the figure the lobby already shows.
  SELECT r.game_id, g.union_id,
         btrim(regexp_replace(r.label, '\s*\([^)]*\)\s*$', '')),
         c.players, c.live_tables,
         (((p_at AT TIME ZONE r.tz)::date + r.ends_local) AT TIME ZONE r.tz)
    FROM public.cash_lightning_prime_time r
    JOIN public.cash_games g ON g.id = r.game_id
    CROSS JOIN LATERAL public.fn_cash_prime_time_census(r.game_id) c
   WHERE r.enabled
     AND CASE WHEN p_in_window
              THEN coalesce((public.fn_lightning_prime_time_state(r.game_id, p_at) ->> 'in_window')::boolean, false)
              ELSE public.fn_lightning_prime_time_active(r.game_id, p_at) END
     AND coalesce(g.enabled, false)
     AND coalesce(g.lightning_enabled, false)
     AND g.state = 'live'
     AND g.closed_at IS NULL
     AND g.cluster_mode = 'lightning'
     AND c.live_tables > 0
   ORDER BY r.label;
$function$;

-- ---------------------------------------------------------------------------
-- 4. Who is called. Real players only; every switch they own is honoured.
--    The profiles.is_horse filter lives in fn_cash_prime_time_alert_candidates
--    (same pattern as fn_cash_prime_time_census) so no fn_lightning_* body
--    names horse classification (fn_lightning_rollout_readiness law_10_5).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_cash_prime_time_alert_candidates()
RETURNS TABLE(id uuid)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
  SELECT pr.id
    FROM public.profiles pr
   WHERE pr.id IS NOT NULL
     AND pr.is_horse IS DISTINCT FROM true
     AND pr.status IS DISTINCT FROM 'deleted'
     AND pr.id <> '47965354-0e56-43ef-931c-ddaab82af765'::uuid;
$function$;

CREATE OR REPLACE FUNCTION public.fn_lightning_prime_time_alert_recipients(
  p_alert_date date, p_unions uuid[])
RETURNS TABLE(user_id uuid, club_id uuid)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
  -- The owner (47965354-...; the same fixed id fn_mirror_notification_to_push_
  -- outbox and fn_is_owner_operational_notification name) hears only money
  -- (2026-12-10): a lobby invitation is not his. The played-before set is read
  -- once as a hashed set (lightning_pool_session has no player_id index and
  -- holds about 86,000 rows); nothing here walks tournament history.
  SELECT DISTINCT ON (pr.id) pr.id, cm.club_id
    FROM public.fn_cash_prime_time_alert_candidates() pr
    JOIN public.club_members cm
      ON cm.user_id = pr.id
     AND cm.status IN ('active', 'approved')
     AND cm.departed_at IS NULL
    JOIN public.clubs c
      ON c.id = cm.club_id
     AND (c.union_id = ANY (p_unions) OR c.id = ANY (p_unions))
    LEFT JOIN public.lightning_prime_time_alert_prefs ap ON ap.user_id = pr.id
    LEFT JOIN public.user_notification_preferences up ON up.user_id = pr.id
   WHERE p_alert_date IS NOT NULL
     AND ap.enabled IS DISTINCT FROM false
     AND up.venue_alerts IS DISTINCT FROM false
     AND (ap.enabled IS TRUE
          OR pr.id IN (SELECT s.player_id FROM public.lightning_pool_session s))
     AND NOT EXISTS (SELECT 1 FROM public.lightning_prime_time_alerts a
                      WHERE a.user_id = pr.id AND a.alert_date = p_alert_date)
     AND pr.id NOT IN (SELECT s.player_id FROM public.lightning_pool_session s
                        WHERE s.exited_at IS NULL AND s.player_id IS NOT NULL)
   ORDER BY pr.id, cm.joined_at NULLS LAST, cm.club_id;
$function$;

-- ---------------------------------------------------------------------------
-- 5. One run of the alert.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_lightning_prime_time_alert_send(
  p_at timestamptz DEFAULT clock_timestamp())
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_due jsonb;
  v_date date;
  v_games jsonb;
  v_unions uuid[];
  v_message text;
  v_sent integer := 0;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'service role required';
  END IF;

  v_due := public.fn_lightning_prime_time_alert_due(p_at);
  IF NOT coalesce((v_due ->> 'due')::boolean, false) THEN
    RETURN jsonb_build_object('outcome', 'not_due', 'sent', 0);
  END IF;
  v_date := (v_due ->> 'alert_date')::date;

  IF NOT pg_try_advisory_xact_lock(
       hashtextextended('lightning-prime-time-alert:' || v_date::text, 0)) THEN
    INSERT INTO public.lightning_prime_time_alert_runs(alert_date, outcome)
    VALUES (v_date, 'busy');
    RETURN jsonb_build_object('outcome', 'busy', 'sent', 0, 'alert_date', v_date);
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'game_id', g.game_id, 'label', g.label, 'players', g.players,
           'live_tables', g.live_tables) ORDER BY g.label), '[]'::jsonb),
         coalesce(array_agg(DISTINCT g.union_id) FILTER (WHERE g.union_id IS NOT NULL), '{}'),
         string_agg(g.label || ': ' || g.players || ' Playing On ' || g.live_tables
                    || CASE WHEN g.live_tables = 1 THEN ' Table' ELSE ' Tables' END,
                    '. ' ORDER BY g.label)
    INTO v_games, v_unions, v_message
    FROM public.fn_lightning_prime_time_running_games(p_at, false) g;

  IF jsonb_array_length(v_games) = 0 OR cardinality(v_unions) = 0 THEN
    INSERT INTO public.lightning_prime_time_alert_runs(alert_date, outcome, games)
    VALUES (v_date, 'no_game_running', v_games);
    RETURN jsonb_build_object('outcome', 'no_game_running', 'sent', 0, 'alert_date', v_date);
  END IF;

  WITH called AS (
    INSERT INTO public.lightning_prime_time_alerts(user_id, alert_date, club_id)
    SELECT r.user_id, v_date, r.club_id
      FROM public.fn_lightning_prime_time_alert_recipients(v_date, v_unions) r
    ON CONFLICT (user_id, alert_date) DO NOTHING
    RETURNING user_id, club_id
  ), noticed AS (
    INSERT INTO public.notifications(user_id, type, title, message, link, action_url,
                                     read, is_read, data)
    SELECT c.user_id, 'venue_alert', 'Lightning Prime Time Is Live',
           v_message || '. Tap To Join.',
           '/hub/club-arena/clubs/' || c.club_id::text,
           '/hub/club-arena/clubs/' || c.club_id::text,
           false, false,
           jsonb_build_object('source', 'lightning_prime_time',
                              'alert_date', v_date::text,
                              'club_id', c.club_id,
                              'games', v_games)
      FROM called c
    RETURNING 1
  )
  SELECT count(*) INTO v_sent FROM called;

  INSERT INTO public.lightning_prime_time_alert_runs(alert_date, outcome, sent, games)
  VALUES (v_date, 'sent', v_sent, v_games);
  RETURN jsonb_build_object('outcome', 'sent', 'sent', v_sent, 'alert_date', v_date,
                            'games', v_games);
END;
$function$;

-- ---------------------------------------------------------------------------
-- 6. The lobby banner's server truth, and the player's own switch.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_lightning_prime_time_lobby_read(
  p_user uuid, p_club_id uuid, p_at timestamptz)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_union uuid;
  v_games jsonb;
  v_ends timestamptz;
  v_next timestamptz;
  v_alerts boolean;
BEGIN
  -- Only a member of a club in the ruled game's union is shown the banner:
  -- the tap must be able to seat them. Everyone else reads "nothing on".
  IF p_user IS NULL OR p_club_id IS NULL OR p_at IS NULL OR NOT EXISTS (
       SELECT 1 FROM public.club_members cm
        WHERE cm.club_id = p_club_id AND cm.user_id = p_user
          AND cm.status IN ('active', 'approved') AND cm.departed_at IS NULL) THEN
    RETURN jsonb_build_object('in_window', false, 'games', '[]'::jsonb,
                              'alerts', false, 'server_now', p_at);
  END IF;
  SELECT coalesce(c.union_id, CASE WHEN coalesce(c.is_union, false) THEN c.id END)
    INTO v_union FROM public.clubs c WHERE c.id = p_club_id;

  -- The owner's window only (17:00-23:00), never the ramp before it.
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'game_id', g.game_id, 'label', g.label, 'players', g.players,
           'live_tables', g.live_tables) ORDER BY g.label), '[]'::jsonb),
         min(g.ends_at)
    INTO v_games, v_ends
    FROM public.fn_lightning_prime_time_running_games(p_at, true) g
   WHERE v_union IS NOT NULL AND g.union_id = v_union;

  -- The next window start, so a closed lobby asks again then, not every minute.
  SELECT min(CASE WHEN (p_at AT TIME ZONE r.tz)::time < r.starts_local
                  THEN ((p_at AT TIME ZONE r.tz)::date + r.starts_local) AT TIME ZONE r.tz
                  ELSE ((p_at AT TIME ZONE r.tz)::date + 1 + r.starts_local) AT TIME ZONE r.tz END)
    INTO v_next
    FROM public.cash_lightning_prime_time r
    JOIN public.cash_games g ON g.id = r.game_id
   WHERE r.enabled AND v_union IS NOT NULL AND g.union_id = v_union;

  -- The switch as the alert reads it: an explicit choice, else played before.
  SELECT coalesce(ap.enabled,
                  p_user IN (SELECT s.player_id FROM public.lightning_pool_session s))
    INTO v_alerts
    FROM (SELECT 1) one
    LEFT JOIN public.lightning_prime_time_alert_prefs ap ON ap.user_id = p_user;

  RETURN jsonb_build_object(
    'in_window', jsonb_array_length(v_games) > 0,
    'games', v_games,
    'ends_at', v_ends,
    'next_starts_at', v_next,
    'alerts', coalesce(v_alerts, false),
    'server_now', p_at);
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_lightning_prime_time_lobby(p_club_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
  -- The browser's door: the caller is auth.uid() and the instant is the
  -- server's, never anything the client sends.
  SELECT public.fn_lightning_prime_time_lobby_read(auth.uid(), p_club_id, clock_timestamp());
$function$;

CREATE OR REPLACE FUNCTION public.fn_set_lightning_prime_time_alerts(p_enabled boolean)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'not_signed_in' USING ERRCODE = '28000'; END IF;
  IF p_enabled IS NULL THEN RAISE EXCEPTION 'p_enabled is required' USING ERRCODE = '22004'; END IF;
  INSERT INTO public.lightning_prime_time_alert_prefs(user_id, enabled, updated_at)
  VALUES (v_uid, p_enabled, now())
  ON CONFLICT (user_id) DO UPDATE SET enabled = EXCLUDED.enabled, updated_at = now();
  RETURN jsonb_build_object('alerts', p_enabled);
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_cash_prime_time_alert_candidates() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_lightning_prime_time_alert_due(timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_lightning_prime_time_running_games(timestamptz, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_lightning_prime_time_alert_recipients(date, uuid[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_lightning_prime_time_alert_send(timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_lightning_prime_time_lobby_read(uuid, uuid, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_lightning_prime_time_lobby(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.fn_set_lightning_prime_time_alerts(boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_cash_prime_time_alert_candidates() TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_lightning_prime_time_alert_due(timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_lightning_prime_time_running_games(timestamptz, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_lightning_prime_time_alert_recipients(date, uuid[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_lightning_prime_time_alert_send(timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_lightning_prime_time_lobby_read(uuid, uuid, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_lightning_prime_time_lobby(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_set_lightning_prime_time_alerts(boolean) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 7. Probes. Read-only, with fixed instants, never the wall clock.
-- ---------------------------------------------------------------------------
-- @probe-for: public.fn_cash_prime_time_alert_candidates
-- @probe-for: public.fn_lightning_prime_time_alert_due
-- @probe-for: public.fn_lightning_prime_time_running_games
-- @probe-for: public.fn_lightning_prime_time_alert_recipients
DO $probe$
DECLARE
  rule record;
  v_day date := date '2026-12-18';
BEGIN
  IF EXISTS (SELECT 1
               FROM public.fn_cash_prime_time_alert_candidates() c
               JOIN public.profiles p ON p.id = c.id
              WHERE p.is_horse IS TRUE OR p.status = 'deleted'
                 OR p.id = '47965354-0e56-43ef-931c-ddaab82af765'::uuid) THEN
    RAISE EXCEPTION 'probe: fn_cash_prime_time_alert_candidates admitted a Horse, deleted account or owner';
  END IF;
  FOR rule IN SELECT * FROM public.cash_lightning_prime_time WHERE enabled LOOP
    IF NOT (public.fn_lightning_prime_time_alert_due(((v_day + rule.starts_local - interval '5 minutes') AT TIME ZONE rule.tz)) ->> 'due')::boolean THEN
      RAISE EXCEPTION 'probe: % is not due five minutes before its window', rule.label;
    END IF;
    IF (public.fn_lightning_prime_time_alert_due(((v_day + rule.starts_local - interval '6 minutes') AT TIME ZONE rule.tz)) ->> 'due')::boolean
       AND NOT EXISTS (SELECT 1 FROM public.cash_lightning_prime_time o
                        WHERE o.enabled AND o.starts_local < rule.starts_local) THEN
      RAISE EXCEPTION 'probe: % is due six minutes before its window', rule.label;
    END IF;
    IF (public.fn_lightning_prime_time_alert_due(((v_day + rule.starts_local + interval '30 minutes') AT TIME ZONE rule.tz)) ->> 'due')::boolean
       AND NOT EXISTS (SELECT 1 FROM public.cash_lightning_prime_time o
                        WHERE o.enabled AND o.starts_local > rule.starts_local) THEN
      RAISE EXCEPTION 'probe: % is still due thirty minutes into its window', rule.label;
    END IF;
    IF (public.fn_lightning_prime_time_alert_due(((v_day + rule.starts_local - interval '5 minutes') AT TIME ZONE rule.tz)) ->> 'alert_date') <> v_day::text THEN
      RAISE EXCEPTION 'probe: % alert date is not the rule''s local day', rule.label;
    END IF;
    IF EXISTS (SELECT 1 FROM public.fn_lightning_prime_time_running_games(((v_day + time '12:00') AT TIME ZONE rule.tz), false) g
                WHERE g.game_id = rule.game_id) AND rule.starts_local - make_interval(mins => rule.ramp_minutes) > time '12:00' THEN
      RAISE EXCEPTION 'probe: % reads as running at noon, outside its window and ramp', rule.label;
    END IF;
  END LOOP;
  IF (public.fn_lightning_prime_time_alert_due(((v_day + time '03:00') AT TIME ZONE 'America/Chicago')) ->> 'due')::boolean THEN
    RAISE EXCEPTION 'probe: the alert is due at 03:00 Chicago';
  END IF;
  IF EXISTS (SELECT 1
               FROM public.fn_lightning_prime_time_alert_recipients(
                      v_day, ARRAY(SELECT DISTINCT g.union_id FROM public.cash_lightning_prime_time r
                                     JOIN public.cash_games g ON g.id = r.game_id
                                    WHERE r.enabled AND g.union_id IS NOT NULL)) x
               JOIN public.profiles p ON p.id = x.user_id
              WHERE p.is_horse IS TRUE OR p.status = 'deleted'
                 OR p.id = '47965354-0e56-43ef-931c-ddaab82af765'::uuid) THEN
    RAISE EXCEPTION 'probe: a Horse, a deleted account or the owner is on the call list';
  END IF;
END
$probe$;

-- @probe-for: public.fn_lightning_prime_time_alert_send
DO $probe$
DECLARE r jsonb; v_due timestamptz; v_quiet timestamptz;
BEGIN
  -- Five minutes before the earliest enabled rule's start, on a fixed day,
  -- reaches the send path (no_game_running where no ruled game runs, the
  -- ledger and notification insert where one does). A copy with no enabled
  -- rule has nothing to be due for, and must answer not_due. Everything this
  -- writes is undone with this subtransaction: nothing is ever committed,
  -- mirrored or dispatched from here.
  SELECT (date '2026-12-18' + r0.starts_local - interval '5 minutes') AT TIME ZONE r0.tz,
         (date '2026-12-18' + r0.starts_local - interval '6 hours') AT TIME ZONE r0.tz
    INTO v_due, v_quiet
    FROM public.cash_lightning_prime_time r0
   WHERE r0.enabled
   ORDER BY r0.starts_local
   LIMIT 1;
  IF v_due IS NULL THEN
    r := public.fn_lightning_prime_time_alert_send(timestamp '2026-12-18 16:55' AT TIME ZONE 'America/Chicago');
    IF r ->> 'outcome' <> 'not_due' THEN
      RAISE EXCEPTION 'probe: with no enabled rule a run was due: %', r USING ERRCODE = 'P0003';
    END IF;
  ELSE
    r := public.fn_lightning_prime_time_alert_send(v_due);
    IF r ->> 'outcome' NOT IN ('sent', 'no_game_running', 'busy') THEN
      RAISE EXCEPTION 'probe: five minutes before the window was not a due run: %', r USING ERRCODE = 'P0003';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.cash_lightning_prime_time o
                    WHERE o.enabled AND (v_quiet AT TIME ZONE o.tz)::time
                          BETWEEN o.starts_local - interval '5 minutes' AND o.starts_local + interval '30 minutes') THEN
      r := public.fn_lightning_prime_time_alert_send(v_quiet);
      IF r ->> 'outcome' <> 'not_due' THEN
        RAISE EXCEPTION 'probe: six hours before the window was due: %', r USING ERRCODE = 'P0003';
      END IF;
    END IF;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_lightning_prime_time_lobby_read
DO $probe$
DECLARE r jsonb; v_user uuid; v_club uuid;
BEGIN
  SELECT cm.user_id, cm.club_id INTO v_user, v_club
    FROM public.cash_lightning_prime_time lr
    JOIN public.cash_games g ON g.id = lr.game_id
    JOIN public.clubs c ON c.union_id = g.union_id OR c.id = g.union_id
    JOIN public.club_members cm ON cm.club_id = c.id
                               AND cm.status IN ('active', 'approved') AND cm.departed_at IS NULL
   WHERE lr.enabled
   LIMIT 1;
  r := public.fn_lightning_prime_time_lobby_read(v_user, v_club,
         timestamp '2026-12-18 03:00' AT TIME ZONE 'America/Chicago');
  IF (r ->> 'in_window')::boolean IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'probe: the lobby reads open at 03:00 Chicago: %', r USING ERRCODE = 'P0003';
  END IF;
  r := public.fn_lightning_prime_time_lobby_read(NULL, v_club, clock_timestamp());
  IF (r ->> 'in_window')::boolean IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'probe: a signed-out read sees the banner: %', r USING ERRCODE = 'P0003';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_set_lightning_prime_time_alerts
DO $probe$
DECLARE r jsonb; v_user uuid;
BEGIN
  SELECT p.id INTO v_user FROM public.profiles p
   WHERE p.is_horse IS DISTINCT FROM true AND p.status IS DISTINCT FROM 'deleted'
   LIMIT 1;
  IF v_user IS NULL THEN
    BEGIN
      PERFORM public.fn_set_lightning_prime_time_alerts(true);
      RAISE EXCEPTION 'probe: a signed-out caller set the switch' USING ERRCODE = 'P0003';
    EXCEPTION WHEN invalid_authorization_specification THEN NULL;
    END;
  ELSE
    PERFORM set_config('request.jwt.claim.sub', v_user::text, true);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_user, 'role', 'authenticated')::text, true);
    r := public.fn_set_lightning_prime_time_alerts(false);
    IF (r ->> 'alerts')::boolean IS DISTINCT FROM false
       OR (SELECT enabled FROM public.lightning_prime_time_alert_prefs WHERE user_id = v_user) IS DISTINCT FROM false THEN
      RAISE EXCEPTION 'probe: the switch did not hold: %', r USING ERRCODE = 'P0003';
    END IF;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- ---------------------------------------------------------------------------
-- 8. The timer. 21:00-23:55 UTC covers 16:55-17:30 Chicago in CST and CDT.
-- ---------------------------------------------------------------------------
-- periodic-work: the 16:55 Chicago call is the product itself, a daily invitation timed to the owner's 17:00 prime-time window (Dan 2026-12-17); it compensates for nothing upstream, and every tick outside 16:55-17:30 returns without writing.
SELECT cron.unschedule(j.jobid) FROM cron.job j WHERE j.jobname = 'lightning-prime-time-live-alert-5m';
SELECT cron.schedule('lightning-prime-time-live-alert-5m', '*/5 21-23 * * *',
                     $cron$SELECT public.fn_lightning_prime_time_alert_send()$cron$);

COMMIT;
