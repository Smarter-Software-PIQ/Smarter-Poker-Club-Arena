-- 20261231203636_owner_alerts_are_limited_per_game_and_tried_in_silence.sql
--
-- AN OWNER ALERT IS LIMITED PER GAME, TRIED IN SILENCE FIRST, AND SILENT FOR A
-- GAME AT REST (owner, Dan, 2026-12-31 09:50 Chicago, his list items 4 to 6).
--
-- WHAT WAS TRUE.
--   1. The anti-flap limit of the owner page route counted pages per KIND.
--      After three "Tournament Is Frozen" pages in 24 hours every further one
--      was held for six hours, whichever tournament it named, because the per
--      tournament rule sat behind IF NOT v_dampened. A page that was wrong
--      (PLO4 Heads-Up 2 and 5 had finished before he was told) used up the
--      limit too. The rule also remembered only the last tournament, so two
--      taking turns each paged every time. 'settlement_blocked' had the same
--      limit: replaying its own alert history, the limit would have held 41
--      alerts in four separate spells on 2026-11-17 and 18, whichever games
--      they had stopped. 'dealing' and 'stage_held' had it too: one message
--      about any stopped table held every other one for three hours, and
--      after three pages for six.
--   2. An alert name reached his phone the moment a migration mapped it.
--      TournamentBustsNotRecorded was mapped at 21:54 Chicago and was wrong at
--      01:57 the same night.
--   3. The route paged about games with nothing to freeze: a finished or
--      cancelled tournament for every alert except the frozen ones, a game
--      still waiting for its players, and a count that was already back to
--      zero ("It was already clear when this message was written").
--
-- WHAT THIS CHANGES (one transaction; two cold tables, helper functions, the
-- route and its weekly drill; no chips, seats, rosters or tournament rows):
--   smarter_private.ca_owner_pages: one row per page sent, with the games it
--     was about. The limits of 'tournament_frozen', 'settlement_blocked',
--     'dealing' and 'stage_held' read it per game: at most three pages about
--     one game in 24 hours and then six hours apart, and another game pages
--     at once. A frozen tournament or a blocked settlement is said again after
--     30 minutes; a stopped game after three quiet hours or twelve hours, as
--     before. Alerts about the whole floor share one subject. Several stopped
--     tables of one tournament are one message with their count. A page about a tournament
--     that had already ended counts for nothing. The pages of the last 48 hours are read in from the bell, so
--     last night's two false pages stop counting by rule, not by a reset.
--   smarter_private.ca_owner_alert_trials: one row per alert name. Every name
--     mapped today is grandfathered. A name with no row starts a trial at its
--     first alert and is recorded for the agents only. It reaches him after
--     24 hours with no false alarm and no alert still waiting for a verdict;
--     a false alarm starts the 24 hours again. The weekly drill names a trial
--     that is not moving.
--     The hourly guard watch raises OwnerAlertOnTrial for the agents for every
--     name on trial, from the hour it is mapped.
--   The route stays silent for a game that is over, for a count that is
--     already clear, and for a game waiting for its players: a private one
--     until its refund is overdue, any other one until the start it promised.
--     A closed cash table where somebody still holds a seat is not over.
--   After five pages of one kind in ten minutes the next is one summary with
--     the count and the names. For ten minutes other games are added to it;
--     after them each pages again unless a later message has named it.
--   Every function the route calls is called in a block of its own: one that
--     fails costs its sentence, never the page. An error outside those blocks
--     sends a plain page, never waiting more than a second for each of its two
--     locks (one alert three times a day at most, five in ten
--     minutes) and raises OwnerAlertRouteBroken for the agents. The clock is read after the page state is locked.
--   A_SLOW_HAND_NAMES_ONLY_HIS_TABLES_20261231 (20261231171138) is carried whole,
--     and holds for the plain page too.
--   The weekly drill gains four checks for the above.
--
-- Messenger: this file sends nothing. The route's request id is made from the
-- id of the alert row that was just inserted, so public.messenger_send_requests
-- can hold no earlier send under it, and the probe's sends are unwound.
--
-- @replaces-md5: public.fn_ca_a_real_alert_reaches_the_owner()=5a66432cb1f9f554fad7ad8586b6a063
-- @replaces-md5: public.fn_ca_alert_route_drill()=e689469b6461f94cb5c1b1ea283c4e7a
-- @replaces-md5: public.fn_ca_guard_defs_watch()=f933e6ebd08b2fa9f68999456c8bfa7d
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_a_real_alert_reaches_the_owner()'::regprocedure)) = '91c50c3508f6fc698b2373d2f6244153'
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_alert_route_drill()'::regprocedure)) = 'eb65d85bd07b2449238614797c147a19'
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_guard_defs_watch()'::regprocedure)) = '7e3546f4cc52d41cb79cc6a660cf2fa6'
-- @live-proof: to_regclass('smarter_private.ca_owner_pages') IS NOT NULL
-- @live-proof: NOT EXISTS (SELECT 1 FROM smarter_private.ca_owner_page_alerts() a WHERE NOT EXISTS (SELECT 1 FROM smarter_private.ca_owner_alert_trials t WHERE t.source = a.source AND t.alertname = a.alertname))
-- @live-proof: NOT has_table_privilege('authenticated', 'smarter_private.ca_owner_pages', 'SELECT')
-- @live-proof: NOT has_table_privilege('authenticated', 'smarter_private.ca_owner_alert_trials', 'SELECT')
-- @live-proof: NOT has_table_privilege('authenticated', 'smarter_private.ca_owner_game_firings', 'SELECT')
-- @live-proof: NOT has_function_privilege('authenticated', 'public.fn_ca_alert_route_drill()', 'EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pre$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_ca_a_real_alert_reaches_the_owner()', '5a66432cb1f9f554fad7ad8586b6a063'),
    ('public.fn_ca_alert_route_drill()', 'e689469b6461f94cb5c1b1ea283c4e7a'),
    ('public.fn_ca_guard_defs_watch()', 'f933e6ebd08b2fa9f68999456c8bfa7d')
  ) AS installed(signature, pre) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.pre THEN
      RAISE EXCEPTION 'OWNER_ALERT_PER_GAME_20261231: pre-image drift on %', r.signature;
    END IF;
  END LOOP;
END
$pre$;

CREATE TABLE smarter_private.ca_owner_pages (
  id bigserial PRIMARY KEY,
  inbox_id bigint NOT NULL UNIQUE,
  kind text NOT NULL,
  alert_source text NOT NULL,
  alertname text NOT NULL,
  issue text NOT NULL,
  subject_keys text[] NOT NULL DEFAULT '{}',
  tournament_id uuid,
  table_id uuid,
  headline text NOT NULL,
  -- Set on a summary only: every game its message names, the newest first.
  -- subject_keys holds the ones he was told about by a message of their own.
  games text[],
  -- Messenger took the message: a summary he deleted there is not added to.
  in_messenger boolean NOT NULL DEFAULT false,
  paged_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  ended_at timestamptz,
  all_clear_at timestamptz,
  closed_at timestamptz
);
CREATE INDEX ca_owner_pages_kind_paged_at_idx ON smarter_private.ca_owner_pages (kind, paged_at DESC);
ALTER TABLE smarter_private.ca_owner_pages ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE smarter_private.ca_owner_pages FROM PUBLIC, anon, authenticated;
COMMENT ON TABLE smarter_private.ca_owner_pages IS
  'One row per page the owner page route sent: the alert, the games it was about and when. The per game limits read it.';

-- When each game last raised an alert, paged or held: a stopped game that
-- keeps firing is one episode until it has been quiet for three hours.
CREATE TABLE smarter_private.ca_owner_game_firings (
  kind text NOT NULL,
  game text NOT NULL,
  last_firing_at timestamptz NOT NULL,
  PRIMARY KEY (kind, game)
);
ALTER TABLE smarter_private.ca_owner_game_firings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE smarter_private.ca_owner_game_firings FROM PUBLIC, anon, authenticated;
COMMENT ON TABLE smarter_private.ca_owner_game_firings IS
  'The last alert about each game, for the owner page route. Rows older than two days are removed as new ones arrive.';

CREATE TABLE smarter_private.ca_owner_alert_trials (
  source text NOT NULL,
  alertname text NOT NULL,
  kind text NOT NULL,
  grandfathered boolean NOT NULL DEFAULT false,
  first_started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  graduated_at timestamptz,
  firings integer NOT NULL DEFAULT 0,
  unjudged integer NOT NULL DEFAULT 0,
  false_alarms integer NOT NULL DEFAULT 0,
  last_firing_at timestamptz,
  last_inbox_id bigint,
  last_verdict jsonb,
  PRIMARY KEY (source, alertname)
);
ALTER TABLE smarter_private.ca_owner_alert_trials ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE smarter_private.ca_owner_alert_trials FROM PUBLIC, anon, authenticated;
COMMENT ON TABLE smarter_private.ca_owner_alert_trials IS
  'One row per alert name that maps to an owner page kind. graduated_at NULL: recorded for the agents only. A name ending in % is a prefix.';

-- Every alert name fn_ca_owner_page_kind maps, read from the function itself:
-- each pair of the words it quotes is put back to it, so nothing here has to
-- be kept in step by hand.
CREATE OR REPLACE FUNCTION smarter_private.ca_owner_page_alerts()
 RETURNS TABLE(source text, alertname text, kind text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  WITH quoted AS (
    SELECT DISTINCT replace(m[1], '\', '') AS word
      FROM pg_proc p CROSS JOIN LATERAL regexp_matches(p.prosrc, '''([^'']+)''', 'g') AS m
     WHERE p.oid = 'public.fn_ca_owner_page_kind(text,text,text)'::regprocedure
  )
  SELECT DISTINCT s.word, a.word, k.kind
    FROM quoted s CROSS JOIN quoted a
   CROSS JOIN unnest(ARRAY['critical', 'warning']) AS sev(severity)
   CROSS JOIN LATERAL (SELECT public.fn_ca_owner_page_kind(s.word, a.word, sev.severity) AS kind OFFSET 0) k
   WHERE k.kind IS NOT NULL;
$function$;
REVOKE ALL ON FUNCTION smarter_private.ca_owner_page_alerts() FROM PUBLIC, anon, authenticated;

-- What one alert is about, for telling a repeat from another problem.
CREATE OR REPLACE FUNCTION smarter_private.ca_owner_alert_issue(p_kind text, p_source text, p_alertname text, p_payload jsonb)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'pg_catalog'
AS $function$
  SELECT CASE p_kind
      WHEN 'tournament_frozen' THEN 'tournament_frozen:' || COALESCE(g.tournament_id, 'unknown')
      WHEN 'settlement_blocked' THEN 'settlement_blocked'
      WHEN 'hand_delay' THEN concat_ws(':', 'hand_delay', p_payload #>> '{original_event,context,kind}', p_payload #>> '{original_event,context,shape}')
      ELSE concat_ws(':', p_source, p_alertname, COALESCE(g.table_id, g.tournament_id)) END
    FROM (SELECT
      COALESCE(NULLIF(btrim(p_payload #>> '{original_event,context,tournament_id}'), ''), NULLIF(btrim(p_payload #>> '{original_event,tournament_id}'), ''),
               NULLIF(btrim(p_payload #>> '{alert,labels,tournament_id}'), ''), NULLIF(btrim(p_payload ->> 'tournament_id'), ''),
               NULLIF(btrim(p_payload #>> '{original_notification,data,tournament_id}'), '')) AS tournament_id,
      COALESCE(NULLIF(btrim(p_payload #>> '{original_event,context,table_id}'), ''), NULLIF(btrim(p_payload #>> '{original_event,table_id}'), ''),
               NULLIF(btrim(p_payload #>> '{alert,labels,table_id}'), ''), NULLIF(btrim(p_payload ->> 'table_id'), ''),
               NULLIF(btrim(p_payload #>> '{original_notification,data,table_id}'), '')) AS table_id) g;
$function$;
REVOKE ALL ON FUNCTION smarter_private.ca_owner_alert_issue(text, text, text, jsonb) FROM PUBLIC, anon, authenticated;

-- May a page about these games go out now? Any one game that may is enough.
-- No games: every page of the kind counts. The same game is said again after
-- p_repeat, or sooner once it has raised no alert for p_quiet.
CREATE OR REPLACE FUNCTION smarter_private.ca_owner_games_may_page(
  p_kind text, p_keys text[], p_now timestamptz, p_repeat interval DEFAULT interval '30 minutes', p_quiet interval DEFAULT NULL)
 RETURNS TABLE(may_page boolean, told_before boolean, pages integer)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  WITH counted AS (
    SELECT p.subject_keys, p.paged_at, p.all_clear_at
      FROM smarter_private.ca_owner_pages p
     WHERE p.kind = p_kind AND p.paged_at > p_now - interval '24 hours'
       -- A page about a tournament that was already over was false.
       AND NOT EXISTS (SELECT 1 FROM public.tournaments t
                        WHERE t.id = p.tournament_id AND t.status IN ('COMPLETED', 'CANCELLED') AND t.ended_at <= p.paged_at)
  ), games AS (
    SELECT k.key, count(c.paged_at)::integer AS pages, max(c.paged_at) AS last_paged_at,
           (array_agg(c.all_clear_at ORDER BY c.paged_at DESC))[1] AS told_it_ended_at
      FROM unnest(CASE WHEN COALESCE(cardinality(p_keys), 0) = 0 THEN ARRAY[NULL::text] ELSE p_keys END) AS k(key)
      LEFT JOIN counted c ON k.key IS NULL OR k.key = ANY (c.subject_keys)
     GROUP BY k.key
  )
  SELECT bool_or(g.last_paged_at IS NULL
                 OR ((p_now - g.last_paged_at >= p_repeat OR g.told_it_ended_at IS NOT NULL
                      OR COALESCE(p_now - greatest(g.last_paged_at, f.last_firing_at) >= p_quiet, false))
                     AND NOT (g.pages >= 3 AND p_now - g.last_paged_at < interval '6 hours'))),
         bool_and(g.last_paged_at IS NOT NULL),
         max(g.pages)
    FROM games g
    LEFT JOIN smarter_private.ca_owner_game_firings f ON f.kind = p_kind AND f.game = g.key;
$function$;
REVOKE ALL ON FUNCTION smarter_private.ca_owner_games_may_page(text, text[], timestamptz, interval, interval) FROM PUBLIC, anon, authenticated;

-- The games a 'dealing' or 'stage_held' alert is about. A tournament's tables
-- are one game, a cash table is its own, and every alert about the whole floor
-- is one subject. A late start is its own problem, apart from a stop.
CREATE OR REPLACE FUNCTION smarter_private.ca_owner_dealing_game_keys(
  p_kind text, p_alertname text, p_subject jsonb, p_table_id text, p_tournament_id text)
 RETURNS text[]
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT CASE
      WHEN COALESCE((p_subject ->> 'whole_floor')::boolean, false) OR p_alertname = 'MttFleetNotDealing' THEN ARRAY[p_kind || ':floor']
      ELSE COALESCE((
        SELECT array_agg(DISTINCT p_kind || CASE WHEN p_alertname = 'TournamentNeverStarted' THEN ':not_started:' ELSE ':' END
                                  || COALESCE(tb.tournament_id::text, ids.id))
          FROM unnest(CASE WHEN COALESCE(split_part(p_subject ->> 'key', ':', 2), '') <> '' THEN string_to_array(split_part(p_subject ->> 'key', ':', 2), ',')
                           ELSE ARRAY[COALESCE(p_tournament_id, p_table_id)] END) AS ids(id)
          LEFT JOIN public.tables tb ON tb.id = CASE WHEN pg_input_is_valid(ids.id, 'uuid') THEN ids.id::uuid END
         WHERE ids.id IS NOT NULL), ARRAY[p_kind || ':' || p_alertname]) END;
$function$;
REVOKE ALL ON FUNCTION smarter_private.ca_owner_dealing_game_keys(text, text, jsonb, text, text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION smarter_private.ca_owner_games_fired(p_kind text, p_keys text[], p_now timestamptz)
 RETURNS void
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  DELETE FROM smarter_private.ca_owner_game_firings f WHERE f.last_firing_at < p_now - interval '2 days';
  INSERT INTO smarter_private.ca_owner_game_firings AS f (kind, game, last_firing_at)
  SELECT p_kind, k.key, p_now FROM (SELECT DISTINCT u.key FROM unnest(p_keys) AS u(key)) k
  ON CONFLICT (kind, game) DO UPDATE SET last_firing_at = greatest(f.last_firing_at, EXCLUDED.last_firing_at);
$function$;
REVOKE ALL ON FUNCTION smarter_private.ca_owner_games_fired(text, text[], timestamptz) FROM PUBLIC, anon, authenticated;

-- Several tables of one tournament stopped: the tournament and how many. The
-- table watch records them one by one, so the count is the one it took before
-- it wrote the first alert.
CREATE OR REPLACE FUNCTION smarter_private.ca_owner_tournament_tables_subject(p_tournament_id text, p_facts jsonb)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT jsonb_build_object(
      'headline', format('%s Tables Stopped Dealing', n.silent + 1),
      'detail', format('%s (%s): %s of its %s tables have dealt no hand for over a minute%s.', t.name, COALESCE(c.name, 'unknown club'),
                       n.silent + 1, greatest(n.tables, n.silent) + 1,
                       CASE WHEN p_facts ->> 'people_waiting' = 'true' THEN ', and a real player is waiting' ELSE '' END),
      'count', n.silent + 1, 'tournament_id', t.id)
    FROM (SELECT CASE WHEN p_facts ->> 'sibling_tables_silent' ~ '^[0-9]{1,5}$' THEN (p_facts ->> 'sibling_tables_silent')::integer END AS silent,
                 CASE WHEN p_facts ->> 'sibling_tables' ~ '^[0-9]{1,5}$' THEN (p_facts ->> 'sibling_tables')::integer END AS tables) n
    JOIN public.tournaments t ON t.id = CASE WHEN pg_input_is_valid(COALESCE(p_tournament_id, ''), 'uuid') THEN p_tournament_id::uuid END
    LEFT JOIN public.clubs c ON c.id = t.club_id
   WHERE n.silent > 0;
$function$;
REVOKE ALL ON FUNCTION smarter_private.ca_owner_tournament_tables_subject(text, jsonb) FROM PUBLIC, anon, authenticated;

-- The owner's own games the table watch shows stopped: one key per tournament,
-- one for all of his cash tables.
CREATE OR REPLACE FUNCTION smarter_private.ca_owner_stopped_game_keys()
 RETURNS text[]
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT COALESCE(array_agg(DISTINCT 'settlement_blocked:' || COALESCE(COALESCE(w.tournament_id, tb.tournament_id)::text, 'cash')), '{}')
    FROM smarter_private.ca_table_stall_watch w
    LEFT JOIN public.tables tb ON tb.id = w.table_id
    LEFT JOIN public.tournaments t ON t.id = COALESCE(w.tournament_id, tb.tournament_id)
   WHERE w.intended_reason IS NULL
     AND (t.id IS NULL OR t.status = 'RUNNING')
     AND smarter_private.ca_club_is_the_owners(COALESCE(t.club_id, tb.club_id), t.union_id);
$function$;
REVOKE ALL ON FUNCTION smarter_private.ca_owner_stopped_game_keys() FROM PUBLIC, anon, authenticated;

-- What a summary says about these games: how many, and the names of as many as
-- fit one message, in the order given. shown: the games it names.
CREATE OR REPLACE FUNCTION smarter_private.ca_owner_storm_text(p_kind text, p_games text[])
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  WITH named AS (
    SELECT g.game, g.n,
           CASE WHEN i.id = 'cash' THEN 'Cash tables'
                WHEN t.id IS NOT NULL THEN format('%s (%s)', left(t.name, 60), COALESCE(left(c.name, 40), 'unknown club'))
                WHEN tb.id IS NOT NULL THEN format('%s (%s)', left(tb.name, 60), COALESCE(left(c.name, 40), 'unknown club'))
                ELSE format('a game that could not be read (%s)', left(i.id, 8)) END
           || CASE WHEN g.game LIKE '%:not\_started:%' THEN ', not started' ELSE '' END AS said
      FROM unnest(p_games) WITH ORDINALITY AS g(game, n)
     CROSS JOIN LATERAL (SELECT substring(g.game FROM '[^:]*$') AS id) i
      LEFT JOIN public.tournaments t ON t.id = CASE WHEN pg_input_is_valid(i.id, 'uuid') THEN i.id::uuid END
      LEFT JOIN public.tables tb ON tb.id = CASE WHEN pg_input_is_valid(i.id, 'uuid') THEN i.id::uuid END AND t.id IS NULL
      LEFT JOIN public.clubs c ON c.id = COALESCE(t.club_id, tb.club_id)
  ), fits AS (
    SELECT x.*, sum(length(x.said) + 2) OVER (ORDER BY x.n) <= 1200 AS shown FROM named x
  ), whole AS (
    SELECT count(*) AS total, count(*) FILTER (WHERE f.shown) AS shown,
           string_agg(f.said, '; ' ORDER BY f.n) FILTER (WHERE f.shown) AS names,
           jsonb_agg(f.game ORDER BY f.n) FILTER (WHERE f.shown) AS games
      FROM fits f
  )
  SELECT jsonb_build_object(
      'headline', w.total || CASE p_kind
          WHEN 'tournament_frozen' THEN CASE WHEN w.total = 1 THEN ' Tournament Is Frozen' ELSE ' Tournaments Are Frozen' END
          WHEN 'settlement_blocked' THEN CASE WHEN w.total = 1 THEN ' Game Is Stuck After A Hand' ELSE ' Games Are Stuck After A Hand' END
          WHEN 'stage_held' THEN CASE WHEN w.total = 1 THEN ' Tournament Day Is Held' ELSE ' Tournament Days Are Held' END
          ELSE CASE WHEN w.total = 1 THEN ' Game Has Stopped' ELSE ' Games Have Stopped' END END,
      'detail', 'These raised alerts close together, so they are in one message: ' || w.names
          || CASE WHEN w.total > w.shown THEN format('; and %s more', w.total - w.shown) ELSE '' END
          || '. Any other one in the next 10 minutes is added to this list.',
      'shown', w.games)
    FROM whole w;
$function$;
REVOKE ALL ON FUNCTION smarter_private.ca_owner_storm_text(text, text[]) FROM PUBLIC, anon, authenticated;

-- A page about these games may go out. Is it one too many? NULL: send it.
-- After five pages of one kind in ten minutes the next one is a summary: it
-- names those games and every other one. For ten minutes after it another game
-- is added to it ('held_in') and he gets no new message. A game that was only
-- added was never announced, so once the ten minutes are over it pages again,
-- or the next page names all of them. An alert about the whole floor is one
-- subject and always goes out.
CREATE OR REPLACE FUNCTION smarter_private.ca_owner_page_storm(p_kind text, p_keys text[], p_now timestamptz)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  c_window CONSTANT interval := interval '10 minutes';
  c_pages CONSTANT integer := 5;
  v_open bigint;
  v_stands boolean;
  v_pages integer;
  v_recent text[];
  v_waiting text[];
  v_said jsonb;
BEGIN
  IF p_kind || ':floor' = ANY (p_keys) THEN RETURN NULL; END IF;
  -- The fresh summary stands while he can still read it. One he deleted, or
  -- that is nowhere, is not added to: the next game starts a new one.
  SELECT p.inbox_id,
         CASE WHEN p.in_messenger THEN EXISTS (
                SELECT 1 FROM public.social_messages m
                 WHERE m.sender_id = (SELECT rs.system_sender_id FROM smarter_private.reliability_settings rs WHERE rs.id)
                   AND m.request_id = md5('owner-real-alert:' || p.inbox_id::text)::uuid
                   AND NOT COALESCE(m.is_deleted, false)
                   AND NOT EXISTS (SELECT 1 FROM public.messenger_hidden_messages h
                                     JOIN public.ca_incident_recipients r ON r.user_id = h.user_id
                                    WHERE h.message_id = m.id AND r.scope = 'platform' AND r.active AND r.senior))
              ELSE EXISTS (
                SELECT 1 FROM public.notifications n
                 WHERE n.user_id IN (SELECT r.user_id FROM public.ca_incident_recipients r
                                      WHERE r.scope = 'platform' AND r.active AND r.senior AND r.user_id IS NOT NULL)
                   AND n.created_at > p.paged_at - interval '15 minutes'
                   AND n.data ->> 'source' = 'owner-real-alert' AND n.data ->> 'inbox_id' = p.inbox_id::text) END
    INTO v_open, v_stands
    FROM smarter_private.ca_owner_pages p
   WHERE p.kind = p_kind AND p.games IS NOT NULL AND p.paged_at > p_now - c_window
   ORDER BY p.paged_at DESC LIMIT 1;
  IF v_stands THEN RETURN jsonb_build_object('held_in', v_open); END IF;

  SELECT count(*) INTO v_pages FROM smarter_private.ca_owner_pages p
   WHERE p.kind = p_kind AND p.paged_at > p_now - c_window AND NOT p_kind || ':floor' = ANY (p.subject_keys);
  SELECT COALESCE(array_agg(x.game ORDER BY x.at DESC), '{}') INTO v_recent FROM (
    SELECT k.game, max(p.paged_at) AS at
      FROM smarter_private.ca_owner_pages p CROSS JOIN LATERAL unnest(p.subject_keys) AS k(game)
     WHERE p.kind = p_kind AND p.paged_at > p_now - c_window AND k.game <> p_kind || ':floor' GROUP BY k.game) x;
  -- Added to a summary of the last half hour and never announced since.
  SELECT COALESCE(array_agg(DISTINCT k.game), '{}') INTO v_waiting
    FROM smarter_private.ca_owner_pages p CROSS JOIN LATERAL unnest(p.games) AS k(game)
   WHERE p.kind = p_kind AND p.paged_at > p_now - interval '30 minutes'
     AND NOT k.game = ANY (p_keys)
     AND NOT EXISTS (SELECT 1 FROM smarter_private.ca_owner_pages o
                      WHERE o.kind = p_kind AND o.paged_at > p.paged_at - c_window AND k.game = ANY (o.subject_keys))
     AND NOT EXISTS (SELECT 1 FROM public.tournaments t
                      WHERE t.id = CASE WHEN pg_input_is_valid(COALESCE(substring(k.game FROM '[^:]*$'), ''), 'uuid') THEN (substring(k.game FROM '[^:]*$'))::uuid END
                        AND t.status IN ('COMPLETED', 'CANCELLED'));
  IF v_pages < c_pages AND cardinality(v_waiting) = 0 AND v_open IS NULL THEN RETURN NULL; END IF;

  SELECT array_agg(x.game ORDER BY x.n) INTO v_recent
    FROM (SELECT u.game, min(u.n) AS n FROM unnest(p_keys || v_waiting || v_recent) WITH ORDINALITY AS u(game, n) GROUP BY u.game) x;
  v_said := smarter_private.ca_owner_storm_text(p_kind, v_recent);
  -- Told: this alert's own games, and the waiting ones the message names.
  RETURN v_said || jsonb_build_object('games', to_jsonb(v_recent), 'told', (
    SELECT jsonb_agg(DISTINCT u.game) FROM unnest(p_keys || v_waiting) AS u(game)
     WHERE u.game = ANY (p_keys) OR v_said -> 'shown' ? u.game));
END;
$function$;
REVOKE ALL ON FUNCTION smarter_private.ca_owner_page_storm(text, text[], timestamptz) FROM PUBLIC, anon, authenticated;

-- Another game, while a summary is fresh: its name and the new count go into
-- the summary he already has, in Messenger and in the bell. False when that
-- summary is in neither, and then the page is sent by itself.
CREATE OR REPLACE FUNCTION smarter_private.ca_owner_summary_adds(p_inbox_id bigint, p_keys text[])
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  p smarter_private.ca_owner_pages%ROWTYPE;
  v_games text[];
  v_said jsonb;
  v_messages integer;
  v_bells integer;
BEGIN
  SELECT * INTO p FROM smarter_private.ca_owner_pages x WHERE x.inbox_id = p_inbox_id AND x.games IS NOT NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF p_keys <@ p.games THEN RETURN true; END IF;
  v_games := ARRAY(SELECT DISTINCT u.game FROM unnest(p_keys) AS u(game) WHERE NOT u.game = ANY (p.games) ORDER BY u.game) || p.games;
  v_said := smarter_private.ca_owner_storm_text(p.kind, v_games);
  UPDATE public.social_messages m
     SET content = upper(v_said ->> 'headline') || E'\n' || (v_said ->> 'detail') || E'\nOpen: https://smarter.poker/hub/club-arena',
         is_edited = true, updated_at = clock_timestamp()
   WHERE m.sender_id = (SELECT rs.system_sender_id FROM smarter_private.reliability_settings rs WHERE rs.id)
     AND m.request_id = md5('owner-real-alert:' || p_inbox_id::text)::uuid
     AND NOT COALESCE(m.is_deleted, false);
  GET DIAGNOSTICS v_messages = ROW_COUNT;
  UPDATE public.notifications n
     SET message = (v_said ->> 'headline') || E'\n' || (v_said ->> 'detail')
   WHERE n.user_id IN (SELECT r.user_id FROM public.ca_incident_recipients r
                        WHERE r.scope = 'platform' AND r.active AND r.senior AND r.user_id IS NOT NULL)
     AND n.created_at > p.paged_at - interval '15 minutes' AND n.created_at <= p.paged_at + interval '1 minute'
     AND n.data ->> 'source' = 'owner-real-alert' AND n.data ->> 'inbox_id' = p_inbox_id::text;
  GET DIAGNOSTICS v_bells = ROW_COUNT;
  IF v_messages + v_bells = 0 THEN RETURN false; END IF;
  UPDATE smarter_private.ca_owner_pages x SET games = v_games, headline = v_said ->> 'headline' WHERE x.inbox_id = p_inbox_id;
  RETURN true;
END;
$function$;
REVOKE ALL ON FUNCTION smarter_private.ca_owner_summary_adds(bigint, text[]) FROM PUBLIC, anon, authenticated;

-- Why the game an alert names has nothing to freeze, or NULL when it may.
CREATE OR REPLACE FUNCTION smarter_private.ca_owner_alert_game_at_rest(p_table_id text, p_tournament_id text)
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_event uuid := CASE WHEN pg_input_is_valid(COALESCE(p_tournament_id, ''), 'uuid') THEN p_tournament_id::uuid END;
  v_table uuid := CASE WHEN pg_input_is_valid(COALESCE(p_table_id, ''), 'uuid') THEN p_table_id::uuid END;
  v_table_status text;
  v_private boolean;
  v_waiting_since timestamptz;
  t record;
BEGIN
  IF v_event IS NULL AND v_table IS NOT NULL THEN
    SELECT tb.tournament_id, tb.status INTO v_event, v_table_status FROM public.tables tb WHERE tb.id = v_table;
    -- A closed cash table is over once nobody holds a seat at it. With a seat
    -- still held, somebody's chips are at a table that will never deal.
    IF v_event IS NULL AND v_table_status = 'closed'
       AND NOT EXISTS (SELECT 1 FROM public.table_seats s WHERE s.table_id = v_table AND s.left_at IS NULL) THEN
      RETURN 'closed';
    END IF;
  END IF;
  IF v_event IS NULL THEN RETURN NULL; END IF;
  SELECT x.status, x.start_time, x.started_at, x.current_players, x.min_players INTO t FROM public.tournaments x WHERE x.id = v_event;
  IF t.status IN ('COMPLETED', 'CANCELLED') THEN RETURN lower(t.status); END IF;
  -- Short of its players with no hand dealt is waiting only while nobody is
  -- owed anything: a private game until its refund is overdue, and any other
  -- one until the start it promised. These are the two limits of
  -- fn_spin_fill_waits. After them the buy-ins it holds are stuck.
  IF t.status IN ('REGISTERING', 'ANNOUNCED') AND t.started_at IS NULL
     AND COALESCE(t.current_players, 0) < COALESCE(t.min_players, 2)
     AND NOT EXISTS (SELECT 1 FROM public.hand_history h WHERE h.tournament_id = v_event) THEN
    SELECT true, COALESCE((SELECT min(s.joined_at) FROM public.tables tb JOIN public.table_seats s ON s.table_id = tb.id
                            WHERE tb.tournament_id = v_event AND s.left_at IS NULL), m.created_at)
      INTO v_private, v_waiting_since
      FROM public.private_seat_first_matches m WHERE m.tournament_id = v_event AND m.status <> 'closed';
    IF (CASE WHEN v_private
         THEN v_waiting_since >= now() - make_interval(mins => COALESCE((SELECT p.unfilled_timeout_minutes FROM public.spin_fill_policy p LIMIT 1), 30) + 20)
         ELSE t.start_time >= now() - interval '120 seconds' END) THEN
      RETURN 'waiting for players';
    END IF;
  END IF;
  RETURN NULL;
END;
$function$;
REVOKE ALL ON FUNCTION smarter_private.ca_owner_alert_game_at_rest(text, text) FROM PUBLIC, anon, authenticated;

-- May this alert name reach the owner? Called once per critical alert.
CREATE OR REPLACE FUNCTION smarter_private.ca_owner_alert_trial_passed(
  p_source text, p_alertname text, p_kind text, p_inbox_id bigint, p_table_id text, p_tournament_id text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  c_trial CONSTANT interval := interval '24 hours';
  v_now timestamptz;
  t smarter_private.ca_owner_alert_trials%ROWTYPE;
  v_false text;
BEGIN
  SELECT * INTO t FROM smarter_private.ca_owner_alert_trials x
   WHERE x.source = p_source
     AND (x.alertname = p_alertname OR (right(x.alertname, 1) = '%' AND starts_with(p_alertname, left(x.alertname, -1))))
   ORDER BY x.alertname = p_alertname DESC, length(x.alertname) DESC LIMIT 1;
  IF t.graduated_at IS NOT NULL THEN RETURN true; END IF;
  IF t.source IS NULL THEN
    INSERT INTO smarter_private.ca_owner_alert_trials (source, alertname, kind) VALUES (p_source, p_alertname, p_kind)
    ON CONFLICT DO NOTHING;
    t.alertname := p_alertname;
  END IF;
  SELECT * INTO t FROM smarter_private.ca_owner_alert_trials x
   WHERE x.source = p_source AND x.alertname = t.alertname FOR UPDATE;
  v_now := clock_timestamp();
  IF t.graduated_at IS NOT NULL THEN RETURN true; END IF;

  v_false := smarter_private.ca_owner_alert_game_at_rest(p_table_id, p_tournament_id);
  IF v_false IS NULL AND t.unjudged = 0 AND v_now - t.started_at >= c_trial THEN
    UPDATE smarter_private.ca_owner_alert_trials x SET graduated_at = v_now, last_firing_at = v_now, last_inbox_id = p_inbox_id, firings = x.firings + 1
     WHERE x.source = t.source AND x.alertname = t.alertname;
    RETURN true;
  END IF;

  UPDATE smarter_private.ca_owner_alert_trials x
     SET firings = x.firings + 1, last_firing_at = v_now, last_inbox_id = p_inbox_id,
         unjudged = x.unjudged + CASE WHEN v_false IS NULL THEN 1 ELSE 0 END,
         false_alarms = x.false_alarms + CASE WHEN v_false IS NULL THEN 0 ELSE 1 END,
         started_at = CASE WHEN v_false IS NULL THEN x.started_at ELSE v_now END,
         last_verdict = CASE WHEN v_false IS NULL THEN x.last_verdict
                             ELSE jsonb_build_object('false_alarm', true, 'at', v_now, 'by', 'owner page route', 'inbox_id', p_inbox_id,
                                                     'evidence', 'the game it names was ' || v_false) END
   WHERE x.source = t.source AND x.alertname = t.alertname;
  -- The agents read the row: it says why nobody was messaged and what is owed.
  UPDATE public.operational_alert_events e
     SET payload = e.payload || jsonb_build_object('owner_trial', jsonb_build_object(
           'held_from_owner', true, 'alert', t.alertname, 'false_alarm', v_false,
           'next', CASE WHEN v_false IS NULL
             THEN 'Decide whether this alert was right, then call smarter_private.ca_owner_alert_trial_verdict(source, alert name, was it false, evidence, by). Until then this name does not reach the owner.' END))
   WHERE e.id = p_inbox_id;
  RETURN false;
END;
$function$;
REVOKE ALL ON FUNCTION smarter_private.ca_owner_alert_trial_passed(text, text, text, bigint, text, text) FROM PUBLIC, anon, authenticated;

-- An agent's verdict on every alert of a name that is still on trial.
CREATE OR REPLACE FUNCTION smarter_private.ca_owner_alert_trial_verdict(
  p_source text, p_alertname text, p_false_alarm boolean, p_evidence text, p_by text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_now timestamptz := clock_timestamp();
  t smarter_private.ca_owner_alert_trials%ROWTYPE;
BEGIN
  IF p_false_alarm IS NULL OR length(btrim(COALESCE(p_evidence, ''))) < 20 OR length(btrim(COALESCE(p_by, ''))) < 3 THEN
    RAISE EXCEPTION 'a trial verdict needs true or false, evidence and who decided' USING ERRCODE = '22023';
  END IF;
  UPDATE smarter_private.ca_owner_alert_trials x
     SET unjudged = 0,
         false_alarms = x.false_alarms + CASE WHEN p_false_alarm THEN 1 ELSE 0 END,
         started_at = CASE WHEN p_false_alarm THEN v_now ELSE x.started_at END,
         last_verdict = jsonb_build_object('false_alarm', p_false_alarm, 'at', v_now, 'by', p_by, 'inbox_id', x.last_inbox_id, 'evidence', p_evidence)
   WHERE x.source = p_source AND x.alertname = p_alertname AND x.graduated_at IS NULL
  RETURNING * INTO t;
  IF NOT FOUND THEN
    RAISE EXCEPTION '% from % is not on trial', p_alertname, p_source USING ERRCODE = 'P0002';
  END IF;
  RETURN jsonb_build_object('alert', t.alertname, 'false_alarms', t.false_alarms, 'reaches_the_owner_after', t.started_at + interval '24 hours');
END;
$function$;
REVOKE ALL ON FUNCTION smarter_private.ca_owner_alert_trial_verdict(text, text, boolean, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.ca_owner_alert_trial_verdict(text, text, boolean, text, text) TO service_role;

-- A name on trial does not reach the owner, so the agents hear about it: one
-- open alert per name, from the hour it is mapped until it has finished its
-- trial. It starts no clock: the 24 hours begin with the name's first alert.
-- p_source: only the names of this source; NULL is every one.
CREATE OR REPLACE FUNCTION smarter_private.ca_owner_alert_trial_watch(p_source text DEFAULT NULL)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  r record;
  v_open integer := 0;
  v_keys text[] := '{}';
  v_key text;
BEGIN
  FOR r IN
    SELECT a.source, a.alertname, a.kind, t.started_at, COALESCE(t.unjudged, 0) AS unjudged, COALESCE(t.false_alarms, 0) AS false_alarms
      FROM smarter_private.ca_owner_page_alerts() a
      LEFT JOIN smarter_private.ca_owner_alert_trials t ON t.source = a.source AND t.alertname = a.alertname
     WHERE t.graduated_at IS NULL AND (p_source IS NULL OR a.source = p_source)
     ORDER BY a.source, a.alertname
  LOOP
    v_open := v_open + 1;
    v_key := 'owner-alert-on-trial:' || r.source || ':' || r.alertname;
    v_keys := v_keys || v_key;
    CONTINUE WHEN EXISTS (SELECT 1 FROM public.operational_alert_events e
                           WHERE e.source = 'alert-route-drill' AND e.event_key = v_key AND e.status = 'firing');
    PERFORM public.fn_record_operational_alert(
      'alert-route-drill', v_key, 'OwnerAlertOnTrial', 'firing', 'warning',
      jsonb_build_object(
        'summary', format('%s (%s) is mapped to the owner as %s and is on trial: its alerts do not reach him until 24 hours have passed since its first one with no false alarm. %s',
                          r.alertname, r.source, r.kind,
                          CASE WHEN r.started_at IS NULL THEN 'It has not fired yet.'
                               ELSE format('%s of its alerts wait for a verdict and %s were wrong.', r.unjudged, r.false_alarms) END),
        'next', 'Judge every alert of this name with smarter_private.ca_owner_alert_trial_verdict. Until it finishes its trial, a real fault it reports is yours to act on: he is not told.',
        'runbook', 'docs/runbooks/alert-route-drill.md')
        || jsonb_build_object('target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca'));
  END LOOP;
  UPDATE public.operational_alert_events e
     SET status = 'resolved', last_received_at = clock_timestamp(),
         payload = e.payload || jsonb_build_object('resolved_at', clock_timestamp(),
                     'resolution', 'this alert name finished its trial, or is no longer mapped to the owner')
   WHERE e.source = 'alert-route-drill' AND e.alertname = 'OwnerAlertOnTrial' AND e.status = 'firing'
     AND starts_with(e.event_key, 'owner-alert-on-trial:' || COALESCE(p_source || ':', ''))
     AND NOT e.event_key = ANY (v_keys);
  RETURN v_open;
END;
$function$;
REVOKE ALL ON FUNCTION smarter_private.ca_owner_alert_trial_watch(text) FROM PUBLIC, anon, authenticated;

-- The hourly guard watch (cron ca-guard-defs-hourly) runs it. The installed
-- text is patched at its one anchor and pinned before and after.
DO $patch$
DECLARE
  v_def text := pg_get_functiondef('public.fn_ca_guard_defs_watch()'::regprocedure);
  c_anchor CONSTANT text := E'  RETURN v_changes;\nEND';
  c_new CONSTANT text := $new$  -- A_NEW_ALERT_IS_TRIED_IN_SILENCE_20261231: an alert name on trial does not
  -- reach the owner, so the agents hear about it here. A failure of its own
  -- never stops the guard watch.
  BEGIN
    PERFORM smarter_private.ca_owner_alert_trial_watch();
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'the owner alert trials were not watched: %', SQLERRM;
  END;
  RETURN v_changes;
END$new$;
BEGIN
  IF (length(v_def) - length(replace(v_def, c_anchor, ''))) / length(c_anchor) <> 1 THEN
    RAISE EXCEPTION 'OWNER_ALERT_PER_GAME_20261231: the guard watch does not have its one anchor';
  END IF;
  EXECUTE replace(v_def, c_anchor, c_new);
  PERFORM public.fn_ca_declare_guard_redefinition('fn_ca_guard_defs_watch',
    'migration 20261231203636_owner_alerts_are_limited_per_game_and_tried_in_silence');
END
$patch$;

-- Every name mapped today has already been sent to him: no trial.
INSERT INTO smarter_private.ca_owner_alert_trials (source, alertname, kind, grandfathered, graduated_at)
SELECT a.source, a.alertname, a.kind, true, clock_timestamp() FROM smarter_private.ca_owner_page_alerts() a;

-- The pages of the last 48 hours, from the bell. Closed: nothing is owed for them.
INSERT INTO smarter_private.ca_owner_pages
  (inbox_id, kind, alert_source, alertname, issue, subject_keys, tournament_id, table_id, headline, paged_at, closed_at)
SELECT DISTINCT ON (x.inbox_id) x.inbox_id, x.kind, x.alert_source, x.alertname,
       concat_ws(':', x.kind, COALESCE(x.tournament_id, x.table_id)),
       CASE WHEN x.kind = 'tournament_frozen' THEN ARRAY['tournament_frozen:' || COALESCE(x.tournament_id, 'unknown')]
            WHEN x.kind IN ('dealing', 'stage_held') AND COALESCE(x.tournament_id, x.table_id) IS NOT NULL
              THEN ARRAY[x.kind || CASE WHEN x.alertname = 'TournamentNeverStarted' THEN ':not_started:' ELSE ':' END || COALESCE(x.tournament_id, x.table_id)]
            WHEN x.kind = 'dealing' THEN ARRAY['dealing:floor'] ELSE '{}' END,
       CASE WHEN pg_input_is_valid(COALESCE(x.tournament_id, ''), 'uuid') THEN x.tournament_id::uuid END,
       CASE WHEN pg_input_is_valid(COALESCE(x.table_id, ''), 'uuid') THEN x.table_id::uuid END,
       x.title, x.created_at, clock_timestamp()
  FROM (
    SELECT (n.data ->> 'inbox_id')::bigint AS inbox_id, n.data ->> 'kind' AS kind, COALESCE(n.data ->> 'alert_source', 'unknown') AS alert_source,
           COALESCE(n.data ->> 'alert', 'unknown') AS alertname, n.data ->> 'tournament_id' AS tournament_id, n.data ->> 'table_id' AS table_id,
           n.title, n.created_at
      FROM (SELECT DISTINCT rc.user_id FROM public.ca_incident_recipients rc
             WHERE rc.scope = 'platform' AND rc.active AND rc.senior AND rc.user_id IS NOT NULL) who
      JOIN public.notifications n ON n.user_id = who.user_id
     WHERE n.created_at > now() - interval '48 hours' AND n.data ->> 'source' = 'owner-real-alert'
       AND (n.data ->> 'inbox_id') ~ '^[0-9]{1,18}$' AND n.data ? 'kind') x
 ORDER BY x.inbox_id, x.created_at;

CREATE OR REPLACE FUNCTION public.fn_ca_a_real_alert_reaches_the_owner()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  c_new_episode CONSTANT interval := interval '3 hours';
  c_reminder CONSTANT interval := interval '12 hours';
  c_flap_window CONSTANT interval := interval '24 hours';
  c_flap_threshold CONSTANT integer := 3;
  c_flap_cooldown CONSTANT interval := interval '6 hours';
  v_table_id text;
  v_tournament_id text;
  v_entity_tag text;
  v_action_url text;
  v_raw_delay_kind text;
  v_raw_delay_shape text;
  v_delay_kind_label text;
  v_delay_shape_label text;
  v_next_window_start timestamptz;
  v_next_pages_in_window integer;
  v_kind text;
  -- A record, not the table's row type: a type that cannot be read stops the
  -- function before its handler, and the alert itself would not be recorded.
  v_state record;
  v_now timestamptz := clock_timestamp();
  v_page boolean;
  v_dampened boolean := false;
  v_same_subject boolean := false;
  v_title text;
  v_summary text;
  v_held_suffix text;
  v_subject jsonb;
  v_subject_key text;
  v_headline text;
  v_rec uuid;
  v_keys text[];
  v_may_page boolean;
  v_told_before boolean;
  v_game_pages integer;
  v_issue text;
  v_storm jsonb;
  v_games text[];
  v_held boolean := false;
  v_reached boolean := false;
  v_messaged boolean := false;
  v_error text;
  v_plain jsonb := '[]'::jsonb;
  v_locked boolean := false;
  v_lock_timeout_before text := current_setting('lock_timeout');
  v_lock_timeout text;
BEGIN
  -- A_BROKEN_READER_NEVER_COSTS_A_PAGE_20261231. Every function this route
  -- calls is called in a block of its own. One that fails is a warning and the
  -- page goes out without what it would have said. Only an error that a retry
  -- can cure is raised again, for the writer of the alert to retry.
  BEGIN
    v_kind := public.fn_ca_owner_page_kind(NEW.source, NEW.alertname, NEW.severity);
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN
      RAISE;
    END IF;
    RAISE WARNING 'owner page % could not read its kind: %', NEW.id, SQLERRM;
    -- The names that have already reached him are on record with their kind.
    IF NEW.severity = 'critical' THEN
      SELECT x.kind INTO v_kind FROM smarter_private.ca_owner_alert_trials x
       WHERE x.source = NEW.source AND x.graduated_at IS NOT NULL
         AND (x.alertname = NEW.alertname OR (right(x.alertname, 1) = '%' AND starts_with(NEW.alertname, left(x.alertname, -1))))
       ORDER BY length(x.alertname) DESC LIMIT 1;
    END IF;
  END;
  IF v_kind IS NULL THEN RETURN NULL; END IF;

  v_title := CASE v_kind
               WHEN 'dealing' THEN 'Tables Have Stopped Dealing'
               WHEN 'restarts' THEN 'Engine Restart Storm'
               WHEN 'releases' THEN 'Engine Update Missed At 4 AM'
               WHEN 'daily_window' THEN '3 AM Lobby Close Keeps Failing'
               WHEN 'migrations' THEN 'Merged Migration Not Installed'
               WHEN 'cutover_readiness' THEN '4 AM Engine Update At Risk'
               WHEN 'hand_delay' THEN 'Unintended Delay Between Hands'
               WHEN 'domain_renewal' THEN 'Domain Renewal Due'
               WHEN 'certificate_expiry' THEN 'Certificate Renewal Failed'
               WHEN 'hetzner_blocked' THEN 'Hetzner Blocked Our Servers'
               WHEN 'engine_unreachable' THEN 'Engine Unreachable From Outside'
               WHEN 'stage_held' THEN 'Tournament Day Is Held'
               WHEN 'tournament_frozen' THEN 'Tournament Is Frozen'
               WHEN 'settlement_blocked' THEN 'Tables Are Stuck After A Hand'
               ELSE 'Money Check Failed'
             END;

  BEGIN
    IF v_kind = 'dealing' AND NEW.source = 'alertmanager'
       AND NEW.alertname IN ('SLOTableHasStalled', 'MttPlayStopped', 'MttFleetNotDealing')
       AND NOT public.fn_ca_stall_watch_confirms_people_stuck() THEN
      RETURN NULL;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN
      RAISE;
    END IF;
    RAISE WARNING 'owner page % could not ask the table watch who is stuck: %', NEW.id, SQLERRM;
  END;

  v_table_id := COALESCE(
    NULLIF(btrim(NEW.payload->'original_event'->'context'->>'table_id'), ''),
    NULLIF(btrim(NEW.payload->'original_event'->>'table_id'), ''),
    NULLIF(btrim(NEW.payload->'alert'->'labels'->>'table_id'), ''),
    NULLIF(btrim(NEW.payload->>'table_id'), ''),
    NULLIF(btrim(NEW.payload->'original_notification'->'data'->>'table_id'), ''));
  v_tournament_id := COALESCE(
    NULLIF(btrim(NEW.payload->'original_event'->'context'->>'tournament_id'), ''),
    NULLIF(btrim(NEW.payload->'original_event'->>'tournament_id'), ''),
    NULLIF(btrim(NEW.payload->'alert'->'labels'->>'tournament_id'), ''),
    NULLIF(btrim(NEW.payload->>'tournament_id'), ''),
    NULLIF(btrim(NEW.payload->'original_notification'->'data'->>'tournament_id'), ''));
  -- A_NEW_ALERT_IS_TRIED_IN_SILENCE_20261231 (owner list, 2026-12-31: the
  -- frozen alert reached his phone the same night it shipped and was wrong
  -- twice). An alert name reaches him only after 24 hours recorded for the
  -- agents alone with no false alarm. A mapped name with no trial record
  -- starts its trial here. The alert row stays recorded and says it is on
  -- trial. A trial that cannot be read never costs him a page.
  BEGIN
    IF NOT smarter_private.ca_owner_alert_trial_passed(NEW.source, NEW.alertname, v_kind, NEW.id, v_table_id, v_tournament_id) THEN
      RETURN NULL;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN
      RAISE;
    END IF;
    RAISE WARNING 'owner page % could not read its trial: %', NEW.id, SQLERRM;
  END;

  -- A_GAME_WITH_NOTHING_TO_FREEZE_IS_NOT_PAGED_20261231. An alert that names a
  -- game which is over, or which is still waiting for its players and has dealt
  -- no hand, is about nothing that can be stuck. A game that cannot be read is
  -- paged as before.
  BEGIN
    IF v_kind IN ('dealing', 'stage_held', 'tournament_frozen')
       AND smarter_private.ca_owner_alert_game_at_rest(v_table_id, v_tournament_id) IS NOT NULL THEN
      RETURN NULL;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN
      RAISE;
    END IF;
    RAISE WARNING 'owner page % could not read whether its game is at rest: %', NEW.id, SQLERRM;
  END;

  -- OWNER_ALERTS_ARE_HIS_CLUBS_20261230 (owner order 2026-12-30: "do not give me
  -- random notification's from random clubs I am not a part of"). A game alert
  -- whose every game belongs to a club the owner neither owns nor belongs to
  -- stops here, before the page state, so it cannot delay one that is his. The
  -- alert row itself stays recorded. Whole-floor and money alerts are not games.
  IF v_kind IN ('dealing', 'stage_held') THEN
    BEGIN
      v_subject := smarter_private.ca_owner_alert_subject(NEW.alertname, v_table_id::uuid, v_tournament_id::uuid);
    EXCEPTION WHEN OTHERS THEN
      IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN
        RAISE;
      END IF;
      v_subject := NULL;
    END;
    -- AN_ALERT_ALREADY_CLEAR_IS_NOT_PAGED_20261231. These three count
    -- tournaments in this database and name none. When the same count, read
    -- now, finds nobody late or stopped (the event finished, was cancelled,
    -- went on its break or started), there is nothing to tell him.
    IF NEW.alertname IN ('TournamentNeverStarted', 'MttPlayStopped', 'MttFleetNotDealing')
       AND COALESCE((v_subject ->> 'cleared')::boolean, false) THEN
      RETURN NULL;
    END IF;
    IF v_subject ? 'outside_owners_clubs' THEN RETURN NULL; END IF;
  END IF;

  SELECT * INTO v_state FROM public.ca_owner_page_state WHERE kind = v_kind FOR UPDATE;
  IF NOT FOUND THEN
    -- A kind that has never paged has no state yet. That is no reason to be silent.
    INSERT INTO public.ca_owner_page_state (kind) VALUES (v_kind) ON CONFLICT DO NOTHING;
    SELECT * INTO v_state FROM public.ca_owner_page_state WHERE kind = v_kind FOR UPDATE;
  END IF;
  -- Read after the lock: an alert that waited here for another page must not
  -- be judged at a time before that page was sent.
  v_now := clock_timestamp();

  v_page := v_state.last_firing_at IS NULL
         OR v_now - v_state.last_firing_at >= c_new_episode
         OR v_state.last_paged_at IS NULL
         OR v_now - v_state.last_paged_at >= c_reminder;

  -- Anti-flap dampening (2026-11-21): after 3 pages in 24h, enforce a 6h
  -- minimum cooldown from last_paged_at even if quiet gaps exceed 3h.
  v_dampened := v_state.last_paged_at IS NOT NULL
     AND v_state.window_started_at IS NOT NULL
     AND v_now - v_state.window_started_at < c_flap_window
     AND v_state.pages_in_window >= c_flap_threshold
     AND v_now - v_state.last_paged_at < c_flap_cooldown;
  IF v_dampened THEN
    v_page := false;
  END IF;

  -- A_STOPPED_GAME_IS_LIMITED_ON_ITS_OWN_20261231. A stopped table or a held
  -- day is limited per game, like a frozen tournament: another table or
  -- tournament pages at once, whatever was said about the rest. The same game
  -- is a new episode after three quiet hours and is said again after twelve,
  -- as before, and three pages about it in 24 hours put the next six hours
  -- off. All alerts about the whole floor are one subject.
  -- THE SAME TOURNAMENT NOT STARTING IS ONE ISSUE (OWNER_ALERT_NAMES_ITS_GAME_20261225).
  -- Every engine cutover cleared and re-raised that alert, so one stuck event
  -- waits for the 12 hour reminder; a different event is a different issue.
  IF v_kind IN ('dealing', 'stage_held') THEN
    v_subject_key := CASE WHEN NEW.alertname = 'TournamentNeverStarted' THEN v_subject ->> 'key' END;
    BEGIN
      v_keys := smarter_private.ca_owner_dealing_game_keys(v_kind, NEW.alertname, v_subject, v_table_id, v_tournament_id);
      SELECT m.may_page, m.told_before, m.pages INTO v_may_page, v_told_before, v_game_pages
        FROM smarter_private.ca_owner_games_may_page(v_kind, v_keys, v_now, c_reminder,
               CASE WHEN NEW.alertname = 'TournamentNeverStarted' THEN NULL ELSE c_new_episode END) m;
      v_page := v_may_page;
      v_same_subject := v_told_before;
    EXCEPTION WHEN OTHERS THEN
      IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN
        RAISE;
      END IF;
      v_page := true;
      RAISE WARNING 'owner page % could not read the limit of its game: %', NEW.id, SQLERRM;
    END;
    BEGIN
      PERFORM smarter_private.ca_owner_games_fired(v_kind, v_keys, v_now);
    EXCEPTION WHEN OTHERS THEN
      IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN
        RAISE;
      END IF;
      RAISE WARNING 'owner page % could not remember that its game fired: %', NEW.id, SQLERRM;
    END;
    IF NEW.alertname = 'TableStoppedDealing' THEN
      BEGIN
        v_subject := COALESCE(smarter_private.ca_owner_tournament_tables_subject(split_part(v_keys[1], ':', 2), NEW.payload -> 'facts'), v_subject);
      EXCEPTION WHEN OTHERS THEN
        IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN
          RAISE;
        END IF;
        RAISE WARNING 'owner page % could not count the tables of its tournament: %', NEW.id, SQLERRM;
      END;
    END IF;
  END IF;

  -- A_FROZEN_TOURNAMENT_REACHES_THE_OWNER_20261230 (owner order 2026-12-30:
  -- a tournament frozen even five minutes is not acceptable). One tournament
  -- frozen is one issue: its restart loop, its starved database lane and its
  -- unrecorded busts are the same event seen three ways, so the same
  -- tournament is sent again after 30 minutes at the earliest. Another
  -- tournament is another issue and is sent at once.
  IF v_kind = 'tournament_frozen' THEN
    -- A_FROZEN_TOURNAMENT_IS_IN_HIS_OWN_CLUBS_20261230 (owner order 2026-12-30
    -- 21:53 Chicago: "do not give me random notification's from random clubs
    -- I am not a part of"). A tournament whose club the owner neither owns nor
    -- belongs to, and that is in no union he owns, stops here: no bell, no
    -- Messenger, and the page state is untouched, so it cannot hold back a
    -- tournament that is his. A tournament or club that cannot be read is
    -- treated as his: a page is never lost to a missing row. The alert row
    -- itself stays recorded for the agents.
    IF v_tournament_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      -- A_FINISHED_TOURNAMENT_IS_NOT_FROZEN_20261231 (owner, 2026-12-31 01:59
      -- Chicago, paged "frozen" for PLO4 Heads-Up 2, which had completed and
      -- paid six minutes earlier). A tournament that has COMPLETED or been
      -- CANCELLED has no table left to freeze, whatever a signal still says
      -- about it: nothing is sent and the page state is untouched. A
      -- tournament that is running, or that cannot be read, is paged as before.
      IF EXISTS (
        SELECT 1
          FROM public.tournaments t
         WHERE t.id = v_tournament_id::uuid
           AND t.status IN ('COMPLETED', 'CANCELLED')
      ) THEN
        RETURN NULL;
      END IF;
      IF EXISTS (
        SELECT 1
          FROM public.tournaments t
          JOIN public.clubs c ON c.id = t.club_id
         WHERE t.id = v_tournament_id::uuid
           AND NOT EXISTS (
             SELECT 1
               FROM public.ca_incident_recipients r
              WHERE r.scope = 'platform' AND r.active AND r.senior AND r.user_id IS NOT NULL
                AND (c.owner_id = r.user_id
                     OR EXISTS (SELECT 1 FROM public.club_members m
                                 WHERE m.club_id = c.id AND m.user_id = r.user_id
                                   AND m.status = 'active' AND m.departed_at IS NULL)
                     OR EXISTS (SELECT 1 FROM public.unions u
                                 WHERE u.owner_id = r.user_id AND u.id IN (c.union_id, t.union_id))))
      ) THEN
        RETURN NULL;
      END IF;
    END IF;
    v_subject_key := 'tournament_frozen:' || COALESCE(v_tournament_id, 'unknown');
    -- THE_LIMIT_IS_PER_GAME_20261231. The anti-flap limit counts this
    -- tournament's own pages, not the kind's: three pages about others can no
    -- longer hold the first page about this one for six hours. A page whose
    -- tournament was already over when it was sent counts toward nothing.
    v_keys := ARRAY[v_subject_key];
    BEGIN
      SELECT m.may_page, m.told_before, m.pages INTO v_may_page, v_told_before, v_game_pages
        FROM smarter_private.ca_owner_games_may_page(v_kind, v_keys, v_now) m;
      v_page := v_may_page;
      v_same_subject := v_told_before;
    EXCEPTION WHEN OTHERS THEN
      IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN
        RAISE;
      END IF;
      v_page := true;
      RAISE WARNING 'owner page % could not read the limit of its tournament: %', NEW.id, SQLERRM;
    END;
  END IF;

  -- A_BLOCKED_SETTLEMENT_REACHES_THE_OWNER_20261230 (owner order 2026-12-30:
  -- a tournament frozen even five minutes is not acceptable; and 21:53 the
  -- same night: only games in his own clubs). Hands whose results cannot be
  -- saved stop their tables. The games are read here, before the page state,
  -- so an alert that is about nobody of his writes nothing and cannot hold
  -- back one that is. It cleared and fired again six times in 36 minutes on
  -- 2026-12-30, so it is sent again after 30 minutes at the earliest.
  IF v_kind = 'settlement_blocked' THEN
    BEGIN
      v_subject := smarter_private.ca_owner_settlement_blocked_subject();
    EXCEPTION WHEN OTHERS THEN
      IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN
        RAISE;
      END IF;
      v_subject := NULL;
    END;
    IF v_subject ? 'outside_owners_clubs' THEN
      RETURN NULL;
    END IF;
    -- THE_LIMIT_IS_PER_GAME_20261231: each stopped tournament has its own 30
    -- minutes and its own limit, and his cash tables share one. When the table
    -- watch shows nothing stopped, every page of this kind counts.
    BEGIN
      v_keys := smarter_private.ca_owner_stopped_game_keys();
      SELECT m.may_page, m.told_before, m.pages INTO v_may_page, v_told_before, v_game_pages
        FROM smarter_private.ca_owner_games_may_page(v_kind, v_keys, v_now) m;
      v_page := v_may_page;
    EXCEPTION WHEN OTHERS THEN
      IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN
        RAISE;
      END IF;
      v_page := true;
      RAISE WARNING 'owner page % could not read the limit of the stopped games: %', NEW.id, SQLERRM;
    END;
  END IF;

  -- A_STORM_IS_ONE_SUMMARY_20261231. Forty tables that stop together were
  -- forty messages. After five pages of one kind in ten minutes he gets one
  -- summary with the count and the names. For the next ten minutes another
  -- game is added to that message; after them it pages like any other. When
  -- the summary cannot be read or changed the page goes out by itself.
  v_page := COALESCE(v_page, true);
  IF v_page AND v_kind IN ('tournament_frozen', 'settlement_blocked', 'dealing', 'stage_held') THEN
    v_games := COALESCE(NULLIF(v_keys, '{}'), ARRAY[v_kind || ':' || COALESCE(v_tournament_id, v_table_id, 'unknown')]);
    BEGIN
      v_storm := smarter_private.ca_owner_page_storm(v_kind, v_games, v_now);
      IF v_storm ? 'held_in' THEN
        v_page := NOT smarter_private.ca_owner_summary_adds((v_storm ->> 'held_in')::bigint, v_games);
      END IF;
    EXCEPTION WHEN OTHERS THEN
      IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN
        RAISE;
      END IF;
      v_page := true;
      v_storm := NULL;
      RAISE WARNING 'owner page % could not be put in a summary: %', NEW.id, SQLERRM;
    END;
  END IF;

  IF NOT v_page THEN
    v_held := true;
    -- A repeat of what he was already told does not restart the three hour
    -- quiet period: a different outage right after it must still reach him.
    UPDATE public.ca_owner_page_state
       SET last_firing_at = CASE WHEN v_same_subject THEN last_firing_at ELSE v_now END,
           held_since_page = held_since_page + 1
     WHERE kind = v_kind;
    RETURN NULL;
  END IF;

  IF v_kind = 'hand_delay' THEN
    v_raw_delay_kind := btrim(COALESCE(NEW.payload->'original_event'->'context'->>'kind', ''));
    v_raw_delay_shape := btrim(COALESCE(NEW.payload->'original_event'->'context'->>'shape', ''));
    v_delay_kind_label := CASE lower(v_raw_delay_kind)
      WHEN 'tournament' THEN 'Tournament'
      WHEN 'cash' THEN 'Cash'
      ELSE initcap(replace(v_raw_delay_kind, '_', ' '))
    END;
    v_delay_shape_label := CASE lower(v_raw_delay_shape)
      WHEN 'all_in_showdown' THEN 'All-In Showdown'
      WHEN 'showdown_river_chips' THEN 'Showdown River Chips'
      WHEN 'showdown_checked_river' THEN 'Showdown Checked River'
      WHEN 'cash_bust' THEN 'Cash Bust'
      WHEN 'rit' THEN 'Run-It-Twice'
      WHEN 'fold' THEN 'Fold'
      ELSE regexp_replace(initcap(replace(v_raw_delay_shape, '_', ' ')), '^All In(\M|\s)', 'All-In\1')
    END;
  END IF;

  -- OWNER ALERT SUMMARY NEVER TRUNCATES MID-WORD (20261215024000).
  v_summary := btrim(COALESCE(
      NULLIF(CASE WHEN v_kind = 'hand_delay' THEN format(
        '%s %s hands have been delayed for %s minutes (p95 +%s ms over the %s ms budget).%s',
        v_delay_kind_label, v_delay_shape_label,
        NEW.payload->'original_event'->'context'->>'sustained_minutes',
        NEW.payload->'original_event'->'context'->>'unintended_p95_ms',
        NEW.payload->'original_event'->'context'->>'budget_ms',
        COALESCE(' ' || NULLIF(NEW.payload->'original_event'->'context'->>'attribution', ''), '')) END, ''),
      -- A_KNOCKOUT_BACKLOG_REACHES_THE_OWNER_20261230: the knockout watch
      -- writes for an engineer, so its count, tournament and wait are said
      -- here in the owner's words.
      NULLIF(CASE WHEN v_kind = 'tournament_frozen' AND NEW.alertname = 'fn_ca_bust_backlog_page' THEN format(
        '%s knocked out of %s %s waited %s minutes to be recorded out. They still show at their tables with no chips, the player count and the payouts are behind, and tables cannot be combined until each one is recorded.',
        CASE WHEN NEW.payload->'original_event'->'context'->>'backlog' = '1' THEN '1 player'
             ELSE COALESCE(NEW.payload->'original_event'->'context'->>'backlog', 'Some') || ' players' END,
        COALESCE(NULLIF(btrim(NEW.payload->'original_event'->'context'->>'tournament_name'), ''), 'a tournament'),
        CASE WHEN NEW.payload->'original_event'->'context'->>'backlog' = '1' THEN 'has' ELSE 'have' END,
        COALESCE(NEW.payload->'original_event'->'context'->>'oldest_minutes', 'several')) END, ''),
      NULLIF(CASE WHEN v_kind IN ('releases', 'daily_window', 'migrations', 'cutover_readiness') THEN NEW.payload->>'summary' END, ''),
      NULLIF(NEW.payload->'alert'->'annotations'->>'summary', ''),
      NULLIF(NEW.payload->'original_event'->>'summary', ''),
      NULLIF(NEW.payload->>'summary', ''),
      NULLIF(btrim(NEW.payload->'original_notification'->>'message'), ''),
      NULLIF(NEW.payload->'original_notification'->>'title', ''),
      NEW.alertname));
  IF length(v_summary) > 500 THEN
    v_summary := regexp_replace(left(v_summary, 497), '\s+\S*$', '') || '...';
  END IF;

  IF v_state.window_started_at IS NULL OR v_now - v_state.window_started_at >= c_flap_window THEN
    v_next_window_start := v_now;
    v_next_pages_in_window := 1;
  ELSE
    v_next_window_start := v_state.window_started_at;
    v_next_pages_in_window := COALESCE(v_state.pages_in_window, 0) + 1;
  END IF;

  v_next_pages_in_window := COALESCE(v_game_pages + 1, v_next_pages_in_window);

  -- OWNER_ALERT_NAMES_ITS_GAME_20261225 (owner order 2026-12-25: "TELL ME WHAT
  -- THE ISSUE IS, WHAT TABLE OR TOURNAMENT IS EFFECTED IN THE MESSAGE"). The
  -- metric behind an alert carries a count and no name, so the name, the facts
  -- and the reason are read here. If that read fails the page still goes out
  -- with its original summary and id tags.
  BEGIN
    IF v_subject IS NULL THEN
      v_subject := smarter_private.ca_owner_alert_subject(NEW.alertname, v_table_id::uuid, v_tournament_id::uuid);
    END IF;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN
      RAISE;
    END IF;
    -- A slow hand's table is named only when it is known to be his.
    v_subject := CASE WHEN v_kind = 'hand_delay' THEN '{"outside_owners_clubs": 1}'::jsonb END;
    RAISE WARNING 'owner page % could not name its game: %', NEW.id, SQLERRM;
  END;
  -- A_SLOW_HAND_NAMES_ONLY_HIS_TABLES_20261231: the delay is about the whole
  -- floor and is still sent. The slowest table is named only when it is his.
  IF v_kind = 'hand_delay' AND v_subject ? 'outside_owners_clubs' THEN
    v_summary := regexp_replace(v_summary, ' +?Top (table|tournament): .*?(?= Slowest phase:|$)', '');
    v_table_id := NULL;
    v_tournament_id := NULL;
    v_subject := NULL;
  END IF;
  IF v_subject ? 'headline' THEN
    v_headline := v_subject ->> 'headline';
    v_summary := CASE
      WHEN COALESCE((v_subject ->> 'whole_floor')::boolean, false) OR COALESCE((v_subject ->> 'cleared')::boolean, false)
        THEN rtrim(v_summary, '. ') || '. ' || (v_subject ->> 'detail')
      ELSE v_subject ->> 'detail' END;
    v_tournament_id := COALESCE(v_tournament_id, v_subject ->> 'tournament_id');
    v_table_id := COALESCE(v_table_id, v_subject ->> 'table_id');
  ELSIF v_subject ? 'name' THEN
    IF position((v_subject ->> 'name') in v_summary) = 0 THEN
      v_summary := rtrim(v_summary, '. ') || '. ' || (v_subject ->> 'detail');
    END IF;
  ELSE
    v_entity_tag := concat_ws(' ',
      CASE WHEN v_table_id IS NOT NULL AND position(left(v_table_id, 8) in v_summary) = 0
           THEN format('[table %s]', left(v_table_id, 8)) END,
      CASE WHEN v_tournament_id IS NOT NULL AND position(left(v_tournament_id, 8) in v_summary) = 0
           THEN format('[tournament %s]', left(v_tournament_id, 8)) END);
    IF v_entity_tag <> '' THEN
      v_summary := left(v_summary || ' ' || v_entity_tag, 540);
    END IF;
  END IF;
  IF v_storm ? 'headline' THEN
    v_headline := v_storm ->> 'headline';
    v_summary := v_storm ->> 'detail';
    v_keys := ARRAY(SELECT jsonb_array_elements_text(v_storm -> 'told'));
    v_tournament_id := NULL;
    v_table_id := NULL;
  END IF;
  -- The bell keeps v_title: the push guard and the World Hub route by it.
  v_headline := COALESCE(v_headline, v_title);
  v_held_suffix := CASE
    WHEN v_state.held_since_page > 0 THEN
      CASE WHEN v_summary ~ '[.!?]$' THEN '' ELSE '.' END
      || format(' This kind of alert also fired %s more %s since the last message.', v_state.held_since_page,
                CASE WHEN v_state.held_since_page = 1 THEN 'time' ELSE 'times' END)
    ELSE '' END;

  v_action_url := CASE
    WHEN v_kind = 'money' THEN '/hub/club-arena/financial-incidents'
    WHEN v_tournament_id IS NOT NULL THEN '/hub/club-arena/tournaments/' || v_tournament_id
    WHEN v_table_id IS NOT NULL THEN '/hub/club-arena/table/' || v_table_id
    ELSE '/hub/club-arena'
  END;

  BEGIN
    FOR v_rec IN
      SELECT DISTINCT r.user_id FROM public.ca_incident_recipients r
       WHERE r.scope = 'platform' AND r.active AND r.senior AND r.user_id IS NOT NULL
    LOOP
      BEGIN
        PERFORM public.fn_raise_notification(
          v_rec, 'system', v_title,
          CASE WHEN v_headline = v_title THEN '' ELSE v_headline || E'\n' END || v_summary || v_held_suffix,
          v_action_url,
          jsonb_build_object(
            'source', 'owner-real-alert',
            'alert_source', NEW.source,
            'kind', v_kind,
            'alert', NEW.alertname,
            'inbox_id', NEW.id,
            'held_since_last_page', v_state.held_since_page,
            'pages_in_24h', v_next_pages_in_window,
            'table_id', v_table_id,
            'tournament_id', v_tournament_id,
            'action_url', v_action_url
          ));
        v_reached := true;
      EXCEPTION WHEN OTHERS THEN
        IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN
          RAISE;
        END IF;
        RAISE WARNING 'owner page % did not reach the bell: %', NEW.id, SQLERRM;
      END;
    END LOOP;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN
      RAISE;
    END IF;
    RAISE WARNING 'owner page % could not read who to tell: %', NEW.id, SQLERRM;
  END;

  -- OWNER_PAGE_REACHES_MESSENGER_20261225 (owner order 2026-12-25: "IF ITS A
  -- CRITICAL ISSUE, IT SHOULD BE SENT TO MY MESSENGER INSIDE OF SMARTER POKER").
  -- The page just sent to the bell also goes to the owner's Messenger, once per
  -- alert row, from the SmarterPokerOfficial sender. A failure here is a
  -- warning and never takes back the bell.
  BEGIN
    PERFORM public.fn_send_message_once(
      smarter_private.reliability_owner_conversation(),
      (SELECT rs.system_sender_id FROM smarter_private.reliability_settings rs WHERE rs.id),
      md5('owner-real-alert:' || NEW.id::text)::uuid,
      left(upper(v_headline) || E'\n' || left(v_summary, 1600)
           || v_held_suffix
           || E'\nOpen: https://smarter.poker' || v_action_url, 2000),
      'text',
      jsonb_build_object('kind', 'owner_critical_alert', 'alert_kind', v_kind, 'alert', NEW.alertname,
                         'inbox_id', NEW.id, 'action_url', v_action_url,
                         'table_id', v_table_id, 'tournament_id', v_tournament_id));
    v_reached := true;
    v_messaged := true;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN
      RAISE;
    END IF;
    RAISE WARNING 'owner page % did not reach Messenger: %', NEW.id, SQLERRM;
  END;

  -- Neither the bell nor Messenger took it: nothing was said, so nothing may
  -- be written down as said, and the plain page below is tried.
  IF NOT v_reached THEN
    RAISE EXCEPTION 'neither the bell nor Messenger took the page';
  END IF;

  -- EVERY_PAGE_IS_ON_THE_LEDGER_20261231: what he was told, about which game
  -- and when. The per game limit reads it.
  BEGIN
    v_issue := v_kind;
    BEGIN
      v_issue := smarter_private.ca_owner_alert_issue(v_kind, NEW.source, NEW.alertname, NEW.payload);
    EXCEPTION WHEN OTHERS THEN
      IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN
        RAISE;
      END IF;
      RAISE WARNING 'owner page % could not say what it is about: %', NEW.id, SQLERRM;
    END;
    INSERT INTO smarter_private.ca_owner_pages
      (inbox_id, kind, alert_source, alertname, issue, subject_keys, tournament_id, table_id, headline, games, in_messenger, paged_at)
    VALUES (NEW.id, v_kind, NEW.source, NEW.alertname, v_issue, COALESCE(v_keys, '{}'),
            CASE WHEN pg_input_is_valid(COALESCE(v_tournament_id, ''), 'uuid') THEN v_tournament_id::uuid END,
            CASE WHEN pg_input_is_valid(COALESCE(v_table_id, ''), 'uuid') THEN v_table_id::uuid END,
            v_headline, CASE WHEN v_storm ? 'games' THEN ARRAY(SELECT jsonb_array_elements_text(v_storm -> 'games')) END, v_messaged, v_now);
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN
      RAISE;
    END IF;
    RAISE WARNING 'owner page % is not on the ledger: %', NEW.id, SQLERRM;
  END;

  UPDATE public.ca_owner_page_state
     SET last_firing_at = v_now, last_paged_at = v_now, held_since_page = 0, last_subject_key = COALESCE(v_subject_key, v_state.last_subject_key),
         pages_sent = pages_sent + 1,
         window_started_at = v_next_window_start,
         pages_in_window = v_next_pages_in_window
   WHERE kind = v_kind;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN
    RAISE;
  END IF;
  v_error := SQLSTATE || ' ' || SQLERRM;
  RAISE WARNING 'fn_ca_a_real_alert_reaches_the_owner failed for %: %', NEW.id, v_error;
  -- A_BROKEN_ROUTE_NEVER_WAITS_LONG_20261231. One broken alert at a time, so
  -- each sees the plain pages before it, but another transaction that holds
  -- the lock may be long: after a second this alert goes on without it. From
  -- here on a lock that cannot be had is a warning and never an error, because
  -- an error would take the alert row with it.
  FOR i IN 1..20 LOOP
    v_locked := pg_try_advisory_xact_lock(hashtextextended('owner-plain-page', 0));
    EXIT WHEN v_locked;
    PERFORM pg_sleep(0.05);
  END LOOP;
  v_lock_timeout := CASE WHEN v_lock_timeout_before::interval > interval '0' AND v_lock_timeout_before::interval < interval '900 milliseconds'
                         THEN v_lock_timeout_before ELSE '900ms' END;

  -- The agents hear that the route is broken: one open alert, from a source
  -- that maps to no owner page kind. The next drill that passes resolves it.
  -- Only the holder of the lock writes it, and only when none is open, so no
  -- alert ever waits for another one's copy of this row.
  IF v_locked AND NEW.source <> 'alert-route-drill' THEN
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM public.operational_alert_events e
                      WHERE e.source = 'alert-route-drill' AND e.event_key = 'owner-alert-route-broken' AND e.status = 'firing') THEN
        PERFORM set_config('lock_timeout', v_lock_timeout, true);
        PERFORM public.fn_record_operational_alert(
          'alert-route-drill', 'owner-alert-route-broken', 'OwnerAlertRouteBroken', 'firing', 'critical',
          jsonb_build_object(
            'summary', format('The owner alert route failed on alert %s (%s) with "%s". Until it is fixed the owner gets plain pages with no game, no reason and no per game limit.', NEW.id, NEW.alertname, left(v_error, 300)),
            'inbox_id', NEW.id, 'error', left(v_error, 1000), 'runbook', 'docs/runbooks/alert-route-drill.md')
            || jsonb_build_object('target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca'));
        PERFORM set_config('lock_timeout', v_lock_timeout_before, true);
      END IF;
    EXCEPTION WHEN OTHERS THEN
      IF SQLSTATE IN ('40001', '57014', '53300') THEN
        RAISE;
      END IF;
      RAISE WARNING 'the agents were not told that the owner alert route is broken: %', SQLERRM;
    END;
  END IF;

  -- A_BROKEN_ROUTE_SENDS_A_PLAIN_PAGE_20261231. What the route wrote is undone,
  -- so nothing has been sent. Unless it had decided to hold this alert, the
  -- owner gets its title and its own summary. An alert about no game of his
  -- stays out. Every read has a block of its own: an error that left this
  -- handler would take the alert row with it.
  IF v_kind IS NULL OR v_held THEN RETURN NULL; END IF;
  BEGIN
    IF v_kind IN ('dealing', 'stage_held', 'tournament_frozen') AND EXISTS (
         SELECT 1 FROM public.tournaments t WHERE t.id = CASE WHEN pg_input_is_valid(COALESCE(v_tournament_id, ''), 'uuid') THEN v_tournament_id::uuid END
            AND NOT smarter_private.ca_club_is_the_owners(t.club_id, t.union_id)
         UNION ALL
         SELECT 1 FROM public.tables tb WHERE v_tournament_id IS NULL AND tb.id = CASE WHEN pg_input_is_valid(COALESCE(v_table_id, ''), 'uuid') THEN v_table_id::uuid END
            AND NOT smarter_private.ca_club_is_the_owners(tb.club_id, NULL)) THEN
      RETURN NULL;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE IN ('40001', '57014', '53300') THEN
      RAISE;
    END IF;
    RAISE WARNING 'plain owner page % could not read its club: %', NEW.id, SQLERRM;
  END;
  BEGIN
    v_subject := CASE WHEN v_kind = 'settlement_blocked' THEN smarter_private.ca_owner_settlement_blocked_subject()
                      WHEN v_kind IN ('dealing', 'stage_held', 'hand_delay')
                        THEN smarter_private.ca_owner_alert_subject(NEW.alertname, v_table_id::uuid, v_tournament_id::uuid) END;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE IN ('40001', '57014', '53300') THEN
      RAISE;
    END IF;
    v_subject := CASE WHEN v_kind = 'hand_delay' THEN '{"outside_owners_clubs": 1}'::jsonb END;
    RAISE WARNING 'plain owner page % could not read whose games it is about: %', NEW.id, SQLERRM;
  END;
  IF v_subject ? 'outside_owners_clubs' THEN
    -- A slow hand is about the whole floor: it is sent, with no table in it.
    IF v_kind <> 'hand_delay' THEN RETURN NULL; END IF;
    v_table_id := NULL;
    v_tournament_id := NULL;
  END IF;

  -- The bell and Messenger are both counted, each alone, because either may be
  -- what broke.
  -- One alert: at least 30 minutes apart and three in 24 hours. All of them:
  -- five in ten minutes.
  BEGIN
    SELECT COALESCE(jsonb_agg(jsonb_build_object('id', n.data ->> 'inbox_id', 'at', n.created_at, 'same',
             n.data ->> 'alert' = NEW.alertname AND n.data ->> 'table_id' IS NOT DISTINCT FROM v_table_id
             AND n.data ->> 'tournament_id' IS NOT DISTINCT FROM v_tournament_id)), '[]'::jsonb) INTO v_plain
      FROM public.notifications n
     WHERE n.user_id IN (SELECT r.user_id FROM public.ca_incident_recipients r
                          WHERE r.scope = 'platform' AND r.active AND r.senior AND r.user_id IS NOT NULL)
       AND n.created_at > clock_timestamp() - interval '24 hours'
       AND n.data ->> 'source' = 'owner-real-alert' AND n.data ->> 'plain' = 'true';
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE IN ('40001', '57014', '53300') THEN
      RAISE;
    END IF;
    RAISE WARNING 'plain owner page % could not count the bell: %', NEW.id, SQLERRM;
  END;
  BEGIN
    SELECT v_plain || COALESCE(jsonb_agg(jsonb_build_object('id', m.media_metadata ->> 'inbox_id', 'at', m.created_at, 'same',
             m.media_metadata ->> 'alert' = NEW.alertname AND m.media_metadata ->> 'table_id' IS NOT DISTINCT FROM v_table_id
             AND m.media_metadata ->> 'tournament_id' IS NOT DISTINCT FROM v_tournament_id)), '[]'::jsonb) INTO v_plain
      FROM public.social_messages m
     WHERE m.conversation_id = smarter_private.reliability_owner_conversation()
       AND m.sender_id = (SELECT rs.system_sender_id FROM smarter_private.reliability_settings rs WHERE rs.id)
       AND m.created_at > clock_timestamp() - interval '24 hours'
       AND m.media_metadata ->> 'plain' = 'true';
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE IN ('40001', '57014', '53300') THEN
      RAISE;
    END IF;
    RAISE WARNING 'plain owner page % could not count Messenger: %', NEW.id, SQLERRM;
  END;
  IF (SELECT count(DISTINCT x.id) FILTER (WHERE x.at > clock_timestamp() - interval '10 minutes') >= 5
             OR count(DISTINCT x.id) FILTER (WHERE x.same) >= 3
             OR COALESCE(bool_or(x.same AND x.at > clock_timestamp() - interval '30 minutes'), false)
        FROM jsonb_to_recordset(v_plain) AS x(id text, at timestamptz, same boolean)) THEN
    RETURN NULL;
  END IF;

  v_headline := COALESCE(v_title, 'Critical Alert');
  v_summary := btrim(COALESCE(
      NULLIF(NEW.payload #>> '{alert,annotations,summary}', ''), NULLIF(NEW.payload #>> '{original_event,summary}', ''),
      NULLIF(NEW.payload ->> 'summary', ''), NULLIF(btrim(NEW.payload #>> '{original_notification,message}'), ''), NEW.alertname));
  IF v_kind = 'hand_delay' AND v_subject ? 'outside_owners_clubs' THEN
    v_summary := regexp_replace(v_summary, ' +?Top (table|tournament): .*?(?= Slowest phase:|$)', '');
  END IF;
  v_summary := left(v_summary, 500)
    || concat_ws(' ', '', '[table ' || left(v_table_id, 8) || ']', '[tournament ' || left(v_tournament_id, 8) || ']');
  BEGIN
    FOR v_rec IN
      SELECT DISTINCT r.user_id FROM public.ca_incident_recipients r
       WHERE r.scope = 'platform' AND r.active AND r.senior AND r.user_id IS NOT NULL
    LOOP
      BEGIN
        PERFORM public.fn_raise_notification(v_rec, 'system', v_headline, v_summary, '/hub/club-arena',
          jsonb_build_object('source', 'owner-real-alert', 'alert_source', NEW.source, 'kind', v_kind, 'alert', NEW.alertname,
                             'inbox_id', NEW.id, 'plain', true, 'table_id', v_table_id, 'tournament_id', v_tournament_id,
                             'action_url', '/hub/club-arena'));
      EXCEPTION WHEN OTHERS THEN
        IF SQLSTATE IN ('40001', '57014', '53300') THEN
          RAISE;
        END IF;
        RAISE WARNING 'plain owner page % did not reach the bell: %', NEW.id, SQLERRM;
      END;
    END LOOP;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE IN ('40001', '57014', '53300') THEN
      RAISE;
    END IF;
    RAISE WARNING 'plain owner page % could not read who to tell: %', NEW.id, SQLERRM;
  END;
  BEGIN
    -- Every message to him updates his one conversation row, and a long
    -- transaction that sent one still holds it. The bell has this page too.
    PERFORM set_config('lock_timeout', v_lock_timeout, true);
    PERFORM public.fn_send_message_once(
      smarter_private.reliability_owner_conversation(),
      (SELECT rs.system_sender_id FROM smarter_private.reliability_settings rs WHERE rs.id),
      md5('owner-real-alert:' || NEW.id::text)::uuid,
      upper(v_headline) || E'\n' || v_summary || E'\nOpen: https://smarter.poker/hub/club-arena',
      'text',
      jsonb_build_object('kind', 'owner_critical_alert', 'alert_kind', v_kind, 'alert', NEW.alertname, 'inbox_id', NEW.id,
                         'plain', true, 'table_id', v_table_id, 'tournament_id', v_tournament_id, 'action_url', '/hub/club-arena'));
    PERFORM set_config('lock_timeout', v_lock_timeout_before, true);
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE IN ('40001', '57014', '53300') THEN
      RAISE;
    END IF;
    RAISE WARNING 'plain owner page % did not reach Messenger: %', NEW.id, SQLERRM;
  END;
  RETURN NULL;
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.fn_ca_a_real_alert_reaches_the_owner() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.fn_ca_alert_route_drill()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
 SET statement_timeout TO '10s'
 SET lock_timeout TO '3s'
AS $function$
DECLARE
  c_unwind CONSTANT text := 'ZD001';
  c_summary CONSTANT text := 'A tournament is stuck in a restart loop: the engine restarted it 3 times in 10 minutes and its tables freeze each time';
  v_stamp text := to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYYMMDD"T"HH24MISSUS');
  v_t0 timestamptz := clock_timestamp();
  v_results jsonb := '[]'::jsonb;
  v_failing text[] := '{}';
  v_ok boolean;
  v_note text;
  v_recipients integer;
  v_conversation uuid;
  v_sender uuid;
  v_event uuid := gen_random_uuid();
  v_event_2 uuid := gen_random_uuid();
  v_other uuid;
  v_id bigint;
  v_sent bigint;
  v_state public.ca_owner_page_state%ROWTYPE;
  v_before jsonb;
  v_bells integer;
  v_message text;
  v_subject jsonb;
  v_drill_id bigint;
  v_recent bigint;
  v_latest timestamptz;
  v_event_3 uuid := gen_random_uuid();
  v_event_4 uuid := gen_random_uuid();
  v_finished uuid;
  v_status text;
  v_checked integer := 0;
  v_stuck text;
  v_named record;
  v_storm_id bigint;
  v_storm_sent bigint;
  -- Read once: finding the mapped names takes a quarter of a second.
  v_mapped jsonb := (SELECT jsonb_agg(to_jsonb(a)) FROM smarter_private.ca_owner_page_alerts() a);
  -- One alert as World Hub's intake (/api/internal/alertmanager-page) records
  -- it: Alertmanager's own alert object, the receiver and the fleet's task.
  -- The intake's batch writer calls public.fn_record_operational_alert once
  -- per alert, and so does the drill. "drill": true marks it for any reader.
  v_alert jsonb;
BEGIN
  -- 1. Alertmanager's own traffic in the last 24 hours.
  SELECT count(*), max(e.last_received_at) INTO v_recent, v_latest
    FROM public.operational_alert_events e
   WHERE e.source = 'alertmanager' AND e.last_received_at > v_t0 - interval '24 hours';
  v_ok := v_recent > 0;
  v_results := v_results || jsonb_build_object('arm', 'alertmanager_delivered_recently', 'ok', v_ok,
    'note', CASE WHEN v_ok THEN format('%s alerts from Alertmanager in 24 hours, the latest at %s', v_recent, v_latest)
                 ELSE 'no alert from Alertmanager reached the inbox in 24 hours: Prometheus, Alertmanager or the intake endpoint is not delivering' END);
  IF NOT v_ok THEN v_failing := array_append(v_failing, 'alertmanager_delivered_recently'); END IF;

  -- 2. The names map to their kinds, and only at critical.
  v_ok := public.fn_ca_owner_page_kind('alertmanager', 'TournamentRestartLoop', 'critical') IS NOT DISTINCT FROM 'tournament_frozen'
      AND public.fn_ca_owner_page_kind('alertmanager', 'TournamentDatabaseLaneStarved', 'critical') IS NOT DISTINCT FROM 'tournament_frozen'
      AND public.fn_ca_owner_page_kind('alertmanager', 'TournamentBustsNotRecorded', 'critical') IS NOT DISTINCT FROM 'tournament_frozen'
      AND public.fn_ca_owner_page_kind('financial-alerts-backfill', 'fn_ca_bust_backlog_page', 'critical') IS NOT DISTINCT FROM 'tournament_frozen'
      AND public.fn_ca_owner_page_kind('alertmanager', 'PokerSettlementBlocked', 'critical') IS NOT DISTINCT FROM 'settlement_blocked'
      AND public.fn_ca_owner_page_kind('alertmanager', 'TournamentRestartLoop', 'warning') IS NULL
      AND public.fn_ca_owner_page_kind('alertmanager', 'TournamentDatabaseLaneStarvedDatabaseSilent', 'warning') IS NULL
      AND public.fn_ca_owner_page_kind('alert-route-drill', 'AlertRouteDrillFailed', 'critical') IS NULL;
  v_results := v_results || jsonb_build_object('arm', 'kinds_are_mapped', 'ok', v_ok,
    'note', CASE WHEN v_ok THEN 'five alert names map to their kinds; warnings and the drill''s own failure alert map to nothing'
                 ELSE 'fn_ca_owner_page_kind no longer maps the frozen tournament alerts as installed' END);
  IF NOT v_ok THEN v_failing := array_append(v_failing, 'kinds_are_mapped'); END IF;

  SELECT count(DISTINCT r.user_id) INTO v_recipients FROM public.ca_incident_recipients r
   WHERE r.scope = 'platform' AND r.active AND r.senior AND r.user_id IS NOT NULL;
  -- A conversation or sender that cannot be read is a failed check below,
  -- never an error that stops the drill.
  BEGIN
    v_conversation := smarter_private.reliability_owner_conversation();
    SELECT rs.system_sender_id INTO v_sender FROM smarter_private.reliability_settings rs WHERE rs.id;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN
      RAISE;
    END IF;
    v_conversation := NULL;
    v_sender := NULL;
  END;
  -- A tournament in a club that is not the owner's, if one exists.
  SELECT t.id INTO v_other
    FROM public.tournaments t
    JOIN public.clubs c ON c.id = t.club_id
   WHERE NOT EXISTS (
     SELECT 1 FROM public.ca_incident_recipients r
      WHERE r.scope = 'platform' AND r.active AND r.senior AND r.user_id IS NOT NULL
        AND (c.owner_id = r.user_id
             OR EXISTS (SELECT 1 FROM public.club_members m
                         WHERE m.club_id = c.id AND m.user_id = r.user_id
                           AND m.status = 'active' AND m.departed_at IS NULL)
             OR EXISTS (SELECT 1 FROM public.unions u
                         WHERE u.owner_id = r.user_id AND u.id IN (c.union_id, t.union_id))))
   ORDER BY t.created_at DESC
   LIMIT 1;

  v_alert := jsonb_build_object(
    'drill', true,
    'receiver', 'codex-inbox',
    'externalURL', 'https://engine.smarter.poker/alertmanager',
    'alert', jsonb_build_object(
      'status', 'firing',
      'startsAt', to_char(v_t0 AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'endsAt', '0001-01-01T00:00:00Z',
      'fingerprint', 'a1e27d7111000000',
      'labels', jsonb_build_object('alertname', 'TournamentRestartLoop', 'severity', 'critical', 'component', 'tournament',
                                   'tournament_id', v_event, 'app', 'club-arena-engine', 'environment', 'production'),
      'annotations', jsonb_build_object('summary', c_summary, 'runbook', 'docs/runbooks/tournament-frozen.md')));

  -- 3 to 7. Everything inside this block is unwound, pass or fail.
  BEGIN
    UPDATE public.ca_owner_page_state
       SET last_firing_at = NULL, last_paged_at = NULL, window_started_at = NULL, pages_in_window = 0,
           held_since_page = 0, last_subject_key = NULL
     WHERE kind IN ('tournament_frozen', 'settlement_blocked');
    DELETE FROM smarter_private.ca_owner_pages WHERE kind IN ('tournament_frozen', 'settlement_blocked');
    SELECT s.pages_sent INTO v_sent FROM public.ca_owner_page_state s WHERE s.kind = 'tournament_frozen';

    -- 3. The alert, through the function the intake's writer calls per alert.
    v_id := public.fn_record_operational_alert(
      'alertmanager', 'alert-route-drill:' || v_stamp || ':1', 'TournamentRestartLoop', 'firing', 'critical',
      v_alert || jsonb_build_object('target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca'));
    SELECT * INTO v_state FROM public.ca_owner_page_state s WHERE s.kind = 'tournament_frozen';
    -- created_at defaults to now(), when the transaction began: a row of this
    -- drill carries exactly that, and is always older than v_t0.
    SELECT count(DISTINCT n.user_id) INTO v_bells FROM public.notifications n
     WHERE n.created_at = now() AND n.title = 'Tournament Is Frozen'
       AND n.data->>'source' = 'owner-real-alert' AND n.data->>'inbox_id' = v_id::text
       AND strpos(n.message, c_summary) > 0;
    SELECT m.content INTO v_message FROM public.social_messages m
     WHERE m.conversation_id = v_conversation AND m.sender_id = v_sender
       AND m.request_id = md5('owner-real-alert:' || v_id::text)::uuid;
    v_note := concat_ws('; ',
      CASE WHEN v_id IS NULL THEN 'the alert was not recorded' END,
      CASE WHEN v_state.pages_sent IS DISTINCT FROM v_sent + 1 THEN 'the page state did not count a page' END,
      CASE WHEN v_state.last_subject_key IS DISTINCT FROM 'tournament_frozen:' || v_event::text THEN 'the page state does not name the tournament' END,
      CASE WHEN COALESCE(v_recipients, 0) = 0 THEN 'there is no senior platform recipient' END,
      CASE WHEN v_bells IS DISTINCT FROM v_recipients THEN format('the bell reached %s of %s recipients', COALESCE(v_bells, 0), COALESCE(v_recipients, 0)) END,
      CASE WHEN v_conversation IS NULL OR v_sender IS NULL THEN 'the owner conversation or the system sender is not set' END,
      CASE WHEN v_message IS NULL THEN 'no Messenger message was written to the owner''s conversation'
           WHEN left(v_message, 21) <> E'TOURNAMENT IS FROZEN\n' OR strpos(v_message, c_summary) = 0
             OR strpos(v_message, E'\nOpen: https://smarter.poker/hub/club-arena/tournaments/' || v_event::text) = 0
             THEN 'the Messenger message does not carry the headline, the summary and the link' END);
    v_ok := v_note = '';
    v_results := v_results || jsonb_build_object('arm', 'frozen_alert_pages_the_owner', 'ok', v_ok,
      'note', CASE WHEN v_ok THEN format('bell to %s recipient(s) and one Messenger message of %s characters, then unwound', v_recipients, length(v_message)) ELSE v_note END);
    IF NOT v_ok THEN v_failing := array_append(v_failing, 'frozen_alert_pages_the_owner'); END IF;

    -- 4. The same tournament again is held.
    PERFORM public.fn_record_operational_alert(
      'alertmanager', 'alert-route-drill:' || v_stamp || ':2', 'TournamentDatabaseLaneStarved', 'firing', 'critical',
      jsonb_set(v_alert, '{alert,labels,alertname}', '"TournamentDatabaseLaneStarved"') || jsonb_build_object('target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca'));
    SELECT * INTO v_state FROM public.ca_owner_page_state s WHERE s.kind = 'tournament_frozen';
    v_ok := v_state.pages_sent IS NOT DISTINCT FROM v_sent + 1 AND v_state.held_since_page = 1;
    v_results := v_results || jsonb_build_object('arm', 'repeat_is_held', 'ok', v_ok,
      'note', format('pages sent %s, held %s', v_state.pages_sent - v_sent, v_state.held_since_page));
    IF NOT v_ok THEN v_failing := array_append(v_failing, 'repeat_is_held'); END IF;

    -- 5. A warning, and a tournament of a club that is not his, write nothing.
    v_before := (SELECT to_jsonb(s) FROM public.ca_owner_page_state s WHERE s.kind = 'tournament_frozen');
    PERFORM public.fn_record_operational_alert(
      'alertmanager', 'alert-route-drill:' || v_stamp || ':3', 'TournamentRestartLoop', 'firing', 'warning',
      jsonb_set(jsonb_set(v_alert, '{alert,labels,severity}', '"warning"'), '{alert,labels,tournament_id}', to_jsonb(v_event_2))
        || jsonb_build_object('target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca'));
    v_ok := (SELECT to_jsonb(s) FROM public.ca_owner_page_state s WHERE s.kind = 'tournament_frozen') IS NOT DISTINCT FROM v_before;
    v_results := v_results || jsonb_build_object('arm', 'warning_is_not_paged', 'ok', v_ok, 'note',
      CASE WHEN v_ok THEN 'a warning left the page state untouched' ELSE 'a warning moved the page state' END);
    IF NOT v_ok THEN v_failing := array_append(v_failing, 'warning_is_not_paged'); END IF;

    IF v_other IS NULL THEN
      v_results := v_results || jsonb_build_object('arm', 'another_clubs_tournament_is_not_paged', 'ok', true,
        'note', 'not armed: every tournament on record is in one of the owner''s clubs');
    ELSE
      PERFORM public.fn_record_operational_alert(
        'alertmanager', 'alert-route-drill:' || v_stamp || ':4', 'TournamentRestartLoop', 'firing', 'critical',
        jsonb_set(v_alert, '{alert,labels,tournament_id}', to_jsonb(v_other)) || jsonb_build_object('target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca'));
      v_ok := (SELECT to_jsonb(s) FROM public.ca_owner_page_state s WHERE s.kind = 'tournament_frozen') IS NOT DISTINCT FROM v_before;
      v_results := v_results || jsonb_build_object('arm', 'another_clubs_tournament_is_not_paged', 'ok', v_ok, 'note',
        CASE WHEN v_ok THEN 'a tournament of another club left the page state untouched' ELSE 'a tournament of a club that is not the owner''s paged him' END);
      IF NOT v_ok THEN v_failing := array_append(v_failing, 'another_clubs_tournament_is_not_paged'); END IF;
    END IF;

    -- 6. The knockout watch's alert, in the owner's words. Another tournament
    --    is another issue, so it is sent at once.
    v_id := public.fn_record_operational_alert(
      'financial-alerts-backfill', 'alert-route-drill:' || v_stamp || ':5', 'fn_ca_bust_backlog_page', 'firing', 'critical',
      jsonb_build_object('drill', true, 'original_event', jsonb_build_object(
        'source', 'fn_ca_bust_backlog_page',
        'message', '6 busted player(s) in "Drill Event" have been waiting to be recorded for more than 20.5 minute(s).',
        'context', jsonb_build_object('tournament_id', v_event_2, 'tournament_name', 'Drill Event', 'backlog', 6,
                                      'oldest_minutes', 20.5, 'threshold_minutes', 4)))
        || jsonb_build_object('target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca'));
    SELECT m.content INTO v_message FROM public.social_messages m
     WHERE m.conversation_id = v_conversation AND m.sender_id = v_sender
       AND m.request_id = md5('owner-real-alert:' || v_id::text)::uuid;
    v_ok := COALESCE(strpos(v_message, '6 players knocked out of Drill Event have waited 20.5 minutes to be recorded out.') > 0
                     AND strpos(v_message, 'f06_movement_prior') = 0, false);
    v_results := v_results || jsonb_build_object('arm', 'knockout_backlog_is_said_plainly', 'ok', v_ok, 'note',
      CASE WHEN v_ok THEN 'the knockout backlog reached Messenger in plain words, then unwound'
           WHEN v_message IS NULL THEN 'the knockout backlog wrote no Messenger message'
           ELSE 'the knockout backlog message is not in the owner''s words' END);
    IF NOT v_ok THEN v_failing := array_append(v_failing, 'knockout_backlog_is_said_plainly'); END IF;

    -- 7. A blocked settlement names his games and pages, or is about nobody
    --    of his and writes nothing.
    v_subject := smarter_private.ca_owner_settlement_blocked_subject();
    v_before := (SELECT to_jsonb(s) FROM public.ca_owner_page_state s WHERE s.kind = 'settlement_blocked');
    SELECT s.pages_sent INTO v_sent FROM public.ca_owner_page_state s WHERE s.kind = 'settlement_blocked';
    PERFORM public.fn_record_operational_alert(
      'alertmanager', 'alert-route-drill:' || v_stamp || ':6', 'PokerSettlementBlocked', 'firing', 'critical',
      jsonb_build_object('drill', true, 'receiver', 'codex-inbox', 'alert', jsonb_build_object(
        'status', 'firing',
        'labels', jsonb_build_object('alertname', 'PokerSettlementBlocked', 'severity', 'critical', 'component', 'engine'),
        'annotations', jsonb_build_object('summary', '3 table settlement(s) remain blocked')))
        || jsonb_build_object('target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca'));
    IF v_subject ? 'outside_owners_clubs' THEN
      v_ok := (SELECT to_jsonb(s) FROM public.ca_owner_page_state s WHERE s.kind = 'settlement_blocked') IS NOT DISTINCT FROM v_before;
      v_note := CASE WHEN v_ok THEN 'no game of the owner''s is open or stopped, and nothing was written' ELSE 'a blocked settlement about nobody of his moved the page state' END;
    ELSE
      v_ok := (SELECT s.pages_sent FROM public.ca_owner_page_state s WHERE s.kind = 'settlement_blocked') IS NOT DISTINCT FROM v_sent + 1
          AND EXISTS (SELECT 1 FROM public.notifications n
                       WHERE n.created_at = now() AND n.title = 'Tables Are Stuck After A Hand'
                         AND strpos(n.message, 'settlement(s) remain blocked') = 0);
      v_note := CASE WHEN v_ok THEN 'his open games were named and the page was written, then unwound' ELSE 'a blocked settlement did not page in the owner''s words' END;
    END IF;
    v_results := v_results || jsonb_build_object('arm', 'blocked_settlement_is_his_or_silent', 'ok', v_ok, 'note', v_note);
    IF NOT v_ok THEN v_failing := array_append(v_failing, 'blocked_settlement_is_his_or_silent'); END IF;

    -- 8. THE_LIMIT_IS_PER_GAME_20261231. A tournament paged three times today
    --    is held; another tournament still pages at once.
    INSERT INTO smarter_private.ca_owner_pages
      (inbox_id, kind, alert_source, alertname, issue, subject_keys, tournament_id, headline, paged_at)
    SELECT -g, 'tournament_frozen', 'alertmanager', 'TournamentRestartLoop', 'tournament_frozen:' || v_event_3,
           ARRAY['tournament_frozen:' || v_event_3], v_event_3, 'Drill', v_t0 - make_interval(mins => 40 * g)
      FROM generate_series(1, 3) g;
    SELECT s.pages_sent INTO v_sent FROM public.ca_owner_page_state s WHERE s.kind = 'tournament_frozen';
    PERFORM public.fn_record_operational_alert(
      'alertmanager', 'alert-route-drill:' || v_stamp || ':7', 'TournamentRestartLoop', 'firing', 'critical',
      jsonb_set(v_alert, '{alert,labels,tournament_id}', to_jsonb(v_event_3)) || jsonb_build_object('target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca'));
    v_ok := (SELECT s.pages_sent FROM public.ca_owner_page_state s WHERE s.kind = 'tournament_frozen') IS NOT DISTINCT FROM v_sent;
    v_note := CASE WHEN NOT v_ok THEN 'a tournament already paged three times today paged again' END;
    PERFORM public.fn_record_operational_alert(
      'alertmanager', 'alert-route-drill:' || v_stamp || ':8', 'TournamentRestartLoop', 'firing', 'critical',
      jsonb_set(v_alert, '{alert,labels,tournament_id}', to_jsonb(v_event_4)) || jsonb_build_object('target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca'));
    IF (SELECT s.pages_sent FROM public.ca_owner_page_state s WHERE s.kind = 'tournament_frozen') IS DISTINCT FROM v_sent + 1 THEN
      v_note := concat_ws('; ', v_note, 'another tournament did not page at once');
    END IF;
    v_ok := v_note IS NULL;
    v_results := v_results || jsonb_build_object('arm', 'limit_is_per_tournament', 'ok', v_ok,
      'note', COALESCE(v_note, 'the fourth page about one tournament was held and another tournament paged at once'));
    IF NOT v_ok THEN v_failing := array_append(v_failing, 'limit_is_per_tournament'); END IF;

    -- 9. A_STORM_IS_ONE_SUMMARY_20261231. Three tournaments have paged in this
    --    drill. Two more page, the next is a summary, and two after it are
    --    added to the summary he already has.
    SELECT s.pages_sent INTO v_storm_sent FROM public.ca_owner_page_state s WHERE s.kind = 'tournament_frozen';
    FOR g IN 1..5 LOOP
      v_id := public.fn_record_operational_alert(
        'alertmanager', 'alert-route-drill:' || v_stamp || ':storm:' || g, 'TournamentRestartLoop', 'firing', 'critical',
        jsonb_set(v_alert, '{alert,labels,tournament_id}', to_jsonb(gen_random_uuid())) || jsonb_build_object('target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca'));
      IF g = 3 THEN v_storm_id := v_id; END IF;
    END LOOP;
    SELECT m.content INTO v_message FROM public.social_messages m
     WHERE m.conversation_id = v_conversation AND m.sender_id = v_sender
       AND m.request_id = md5('owner-real-alert:' || v_storm_id::text)::uuid;
    SELECT count(DISTINCT n.user_id) INTO v_bells FROM public.notifications n
     WHERE n.created_at = now() AND n.data->>'inbox_id' = v_storm_id::text AND strpos(n.message, '8 Tournaments Are Frozen') = 1;
    v_storm_sent := (SELECT s.pages_sent FROM public.ca_owner_page_state s WHERE s.kind = 'tournament_frozen') - v_storm_sent;
    v_ok := v_storm_sent = 3 AND v_bells = v_recipients AND COALESCE(strpos(v_message, '8 TOURNAMENTS ARE FROZEN') = 1, false);
    v_results := v_results || jsonb_build_object('arm', 'a_storm_is_one_summary', 'ok', v_ok,
      'note', format('five more tournaments were %s messages; the summary begins: %s', v_storm_sent, COALESCE(left(v_message, 40), 'no summary')));
    IF NOT v_ok THEN v_failing := array_append(v_failing, 'a_storm_is_one_summary'); END IF;

    -- 10. Every alert that names its game stays silent for one that has
    --    finished and one that was cancelled. The names come from the mapping.
    v_note := NULL;
    FOREACH v_status IN ARRAY ARRAY['COMPLETED', 'CANCELLED'] LOOP
      SELECT x.id INTO v_finished FROM (
        SELECT t.id, t.club_id, t.union_id FROM public.tournaments t
         WHERE t.status = v_status AND t.created_at > v_t0 - interval '7 days'
         ORDER BY t.created_at DESC LIMIT 200) x
       WHERE smarter_private.ca_club_is_the_owners(x.club_id, x.union_id) LIMIT 1;
      CONTINUE WHEN v_finished IS NULL;
      FOR v_named IN SELECT a.source, a.alertname, a.kind FROM jsonb_to_recordset(v_mapped) AS a(source text, alertname text, kind text)
                WHERE a.kind IN ('tournament_frozen', 'stage_held') OR (a.kind = 'dealing' AND a.source = 'ca-stall-watch')
      LOOP
        v_before := (SELECT to_jsonb(s) FROM public.ca_owner_page_state s WHERE s.kind = v_named.kind);
        PERFORM public.fn_record_operational_alert(
          v_named.source, 'alert-route-drill:' || v_stamp || ':' || v_status || ':' || v_named.alertname, v_named.alertname, 'firing', 'critical',
          jsonb_build_object('drill', true, 'tournament_id', v_finished, 'summary', 'drill')
            || jsonb_build_object('target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca'));
        v_checked := v_checked + 1;
        IF (SELECT to_jsonb(s) FROM public.ca_owner_page_state s WHERE s.kind = v_named.kind) IS DISTINCT FROM v_before THEN
          v_note := concat_ws('; ', v_note, format('%s paged for a %s tournament', v_named.alertname, lower(v_status)));
        END IF;
      END LOOP;
    END LOOP;
    v_ok := v_note IS NULL;
    v_results := v_results || jsonb_build_object('arm', 'a_finished_game_is_not_paged', 'ok', v_ok,
      'note', COALESCE(v_note, format('%s alerts about finished and cancelled tournaments wrote nothing', v_checked)));
    IF NOT v_ok THEN v_failing := array_append(v_failing, 'a_finished_game_is_not_paged'); END IF;

    RAISE EXCEPTION 'alert-route-drill-unwind' USING ERRCODE = c_unwind;
  EXCEPTION
    WHEN SQLSTATE 'ZD001' THEN NULL;
    WHEN OTHERS THEN
      IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN
        RAISE;
      END IF;
      v_results := v_results || jsonb_build_object('arm', 'route_ran', 'ok', false, 'note', left(SQLERRM, 400));
      v_failing := array_append(v_failing, 'route_ran');
  END;

  -- Nothing the route arms wrote may remain.
  IF EXISTS (SELECT 1 FROM public.operational_alert_events e
              WHERE e.source IN ('alertmanager', 'financial-alerts-backfill', 'ca-stall-watch')
                AND e.event_key >= 'alert-route-drill:' AND e.event_key < 'alert-route-drilm'
                AND e.event_key LIKE 'alert-route-drill:' || v_stamp || ':%') THEN
    v_results := v_results || jsonb_build_object('arm', 'drill_left_nothing', 'ok', false, 'note', 'a drill alert row was not unwound');
    v_failing := array_append(v_failing, 'drill_left_nothing');
  END IF;

  -- 11. A_NEW_ALERT_IS_TRIED_IN_SILENCE_20261231. A name on trial does not
  --     reach the owner, so somebody has to hear about a trial that is not
  --     moving: three days old, a verdict owed for a day, or a mapped name
  --     that has no trial record at all.
  SELECT string_agg(x.said, '; ' ORDER BY x.said) INTO v_stuck FROM (
    SELECT format('%s (%s) has been on trial since %s: %s false alarms, %s alerts waiting for a verdict', t.alertname, t.source,
                  to_char(t.first_started_at AT TIME ZONE 'America/Chicago', 'Mon FMDD'), t.false_alarms, t.unjudged) AS said
      FROM smarter_private.ca_owner_alert_trials t
     WHERE t.graduated_at IS NULL
       AND ((t.first_started_at < v_t0 - interval '3 days' AND (t.unjudged > 0 OR t.started_at > v_t0 - interval '24 hours'))
            OR (t.unjudged > 0 AND t.last_firing_at < v_t0 - interval '24 hours'))
    UNION ALL
    SELECT format('%s (%s) is mapped to the owner and has no trial record', a.alertname, a.source)
      FROM jsonb_to_recordset(v_mapped) AS a(source text, alertname text, kind text)
     WHERE NOT EXISTS (SELECT 1 FROM smarter_private.ca_owner_alert_trials t WHERE t.source = a.source AND t.alertname = a.alertname)) x;
  v_ok := v_stuck IS NULL;
  v_results := v_results || jsonb_build_object('arm', 'new_alert_trials_are_moving', 'ok', v_ok,
    'note', COALESCE(v_stuck, 'every alert mapped to the owner has a trial record and no trial is stuck'));
  IF NOT v_ok THEN v_failing := array_append(v_failing, 'new_alert_trials_are_moving'); END IF;

  INSERT INTO smarter_private.ca_alert_route_drills (pass, failing, results)
  VALUES (cardinality(v_failing) = 0, v_failing, v_results)
  RETURNING id INTO v_drill_id;

  IF cardinality(v_failing) > 0 THEN
    -- A real alert for the agents. This source maps to no owner page kind.
    PERFORM public.fn_record_operational_alert(
      'alert-route-drill', 'alert-route-drill-failed:' || to_char(v_t0 AT TIME ZONE 'America/Chicago', 'YYYY-MM-DD'),
      'AlertRouteDrillFailed', 'firing', 'critical',
      jsonb_build_object(
        'summary', format('The weekly drill of the owner alert route failed %s of %s checks: %s. A real frozen tournament alert may not reach the owner. Read smarter_private.ca_alert_route_drills run %s.',
                          cardinality(v_failing), jsonb_array_length(v_results), array_to_string(v_failing, ', '), v_drill_id),
        'failing', to_jsonb(v_failing), 'results', v_results, 'drill_run', v_drill_id,
        'runbook', 'docs/runbooks/alert-route-drill.md')
        || jsonb_build_object('target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca'));
  ELSE
    UPDATE public.operational_alert_events e
       SET status = 'resolved', last_received_at = clock_timestamp(),
           payload = e.payload || jsonb_build_object('resolved_at', clock_timestamp(),
                       'resolution', format('alert route drill run %s passed every check', v_drill_id))
     WHERE e.source = 'alert-route-drill' AND e.alertname IN ('AlertRouteDrillFailed', 'OwnerAlertRouteBroken') AND e.status = 'firing';
  END IF;

  RETURN jsonb_build_object('pass', cardinality(v_failing) = 0, 'failing', to_jsonb(v_failing),
                            'results', v_results, 'run', v_drill_id);
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_alert_route_drill() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_alert_route_drill() TO service_role;

-- @probe-for: public.fn_ca_alert_route_drill
-- @probe-for: smarter_private.ca_owner_page_alerts
-- @probe-for: smarter_private.ca_owner_games_may_page
-- @probe-for: smarter_private.ca_owner_stopped_game_keys
-- @probe-for: smarter_private.ca_owner_dealing_game_keys
-- @probe-for: smarter_private.ca_owner_games_fired
-- @probe-for: smarter_private.ca_owner_tournament_tables_subject
-- @probe-for: smarter_private.ca_owner_alert_game_at_rest
-- @probe-for: smarter_private.ca_owner_alert_issue
-- @probe-for: smarter_private.ca_owner_alert_trial_passed
-- @probe-for: smarter_private.ca_owner_alert_trial_verdict
-- @probe-for: smarter_private.ca_owner_storm_text
-- @probe-for: smarter_private.ca_owner_page_storm
-- @probe-for: smarter_private.ca_owner_summary_adds
-- @probe-for: smarter_private.ca_owner_alert_trial_watch
-- @probe-exempt: public.fn_ca_guard_defs_watch it raises a notice for every guard redefined in this transaction, so it is not run here; its one new line calls the trial watch the probe runs, and its text is pinned before and after
-- @probe-exempt: public.fn_ca_a_real_alert_reaches_the_owner trigger function on operational_alert_events, not callable directly; the drill below sends synthetic alerts through it and checks every page it writes
-- The drill runs once on the installed route and every route arm must pass.
-- Then one name goes through its trial. Everything unwinds.
DO $probe$
DECLARE
  v_run jsonb;
  v_bad text;
BEGIN
  -- The rows ca_owner_page_alerts() gave the grandfather insert above; the
  -- trial watch and the drill below each read the names once more.
  IF (SELECT count(*) FROM smarter_private.ca_owner_alert_trials t WHERE t.grandfathered) < 39 THEN
    RAISE EXCEPTION 'the mapped alert names were not all found';
  END IF;
  IF smarter_private.ca_owner_alert_game_at_rest(NULL, NULL) IS NOT NULL
     OR smarter_private.ca_owner_alert_game_at_rest(NULL, gen_random_uuid()::text) IS NOT NULL
     OR smarter_private.ca_owner_alert_issue('settlement_blocked', 'alertmanager', 'PokerSettlementBlocked', '{}') <> 'settlement_blocked'
     OR smarter_private.ca_owner_stopped_game_keys() IS NULL
     OR smarter_private.ca_owner_dealing_game_keys('dealing', 'EngineDown', '{"whole_floor": true}', NULL, NULL) <> ARRAY['dealing:floor']
     OR smarter_private.ca_owner_tournament_tables_subject(gen_random_uuid()::text, '{"sibling_tables_silent": 3}') IS NOT NULL
     OR NOT (SELECT m.may_page FROM smarter_private.ca_owner_games_may_page('tournament_frozen', ARRAY['tournament_frozen:probe'], clock_timestamp()) m) THEN
    RAISE EXCEPTION 'a game that cannot be read would not be paged';
  END IF;
  PERFORM smarter_private.ca_owner_games_fired('dealing', ARRAY['dealing:probe'], clock_timestamp());
  IF NOT EXISTS (SELECT 1 FROM smarter_private.ca_owner_game_firings f WHERE f.game = 'dealing:probe') THEN
    RAISE EXCEPTION 'an alert about a game was not remembered';
  END IF;
  -- Every name mapped today has finished its trial, so the watch says nothing.
  IF smarter_private.ca_owner_alert_trial_watch('financial-alerts-backfill') <> 0 THEN
    RAISE EXCEPTION 'the hourly watch named a trial that is over';
  END IF;
  IF smarter_private.ca_owner_page_storm('stage_held', ARRAY['stage_held:probe'], clock_timestamp()) ? 'held_in'
     OR smarter_private.ca_owner_summary_adds(-1, ARRAY['stage_held:probe'])
     OR smarter_private.ca_owner_storm_text('dealing', ARRAY['dealing:probe']) ->> 'headline' <> '1 Game Has Stopped' THEN
    RAISE EXCEPTION 'a page was put in a summary that does not exist';
  END IF;
  v_run := public.fn_ca_alert_route_drill();
  SELECT string_agg(f, ', ') INTO v_bad FROM jsonb_array_elements_text(v_run->'failing') f
   WHERE f <> 'alertmanager_delivered_recently';
  IF jsonb_array_length(v_run->'results') < 12 THEN
    RAISE EXCEPTION 'the alert route drill did not run every arm: %', v_run->'results';
  END IF;
  -- A copy of the schema with nobody to tell has no route to prove.
  IF v_bad IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.ca_incident_recipients r
                  WHERE r.scope = 'platform' AND r.active AND r.senior AND r.user_id IS NOT NULL)
     AND EXISTS (SELECT 1 FROM public.ca_owner_page_state s WHERE s.kind = 'tournament_frozen') THEN
    RAISE EXCEPTION 'the alert route drill does not pass on the installed route: % (%)', v_bad, v_run->'results';
  END IF;

  IF smarter_private.ca_owner_alert_trial_passed('probe-trial', 'ProbeTrial', 'dealing', -1, NULL, NULL) THEN
    RAISE EXCEPTION 'an alert name with no trial record reached the owner';
  END IF;
  PERFORM smarter_private.ca_owner_alert_trial_verdict('probe-trial', 'ProbeTrial', false, 'probe: the synthetic alert was right', 'migration probe');
  UPDATE smarter_private.ca_owner_alert_trials SET started_at = clock_timestamp() - interval '25 hours' WHERE source = 'probe-trial';
  IF NOT smarter_private.ca_owner_alert_trial_passed('probe-trial', 'ProbeTrial', 'dealing', -1, NULL, NULL) THEN
    RAISE EXCEPTION 'an alert name that finished its trial does not reach the owner';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $post$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_ca_a_real_alert_reaches_the_owner()', '91c50c3508f6fc698b2373d2f6244153'),
    ('public.fn_ca_alert_route_drill()', 'eb65d85bd07b2449238614797c147a19'),
    ('public.fn_ca_guard_defs_watch()', '7e3546f4cc52d41cb79cc6a660cf2fa6')
  ) AS installed(signature, post) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.post THEN
      RAISE EXCEPTION 'OWNER_ALERT_PER_GAME_20261231: post-image mismatch on %: %', r.signature, md5(pg_get_functiondef(r.signature::regprocedure));
    END IF;
  END LOOP;
END $post$;

COMMIT;
