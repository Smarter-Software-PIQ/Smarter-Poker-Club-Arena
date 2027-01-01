-- 20270101200926_a_stuck_hand_names_its_table.sql
--
-- A STUCK HAND NAMES ITS TABLE (frozen tables lane, 2027-01-01).
--
-- WHAT WAS TRUE. "Tables Are Stuck After A Hand" goes out about a hundred
-- seconds after a hand's result stops being saved. It names the tables that the
-- table watch counts as stopped, and the watch excuses a silent table for four
-- minutes while the rest of its event deals. So with one table stuck the
-- message said "The alert does not say which tables", and the ledger wrote it
-- down as being about no game: a later message about the same event was sent too.
--
-- WHAT THIS CHANGES (two read only functions; no chips, seats or tournaments).
-- When no table is counted as stopped, ca_owner_settlement_blocked_subject names
-- the silent tables that are excused only because others of their event deal, and
-- a single one by its own name. ca_owner_stopped_game_keys, the games the page is
-- limited by, reads the same rows. The engine lists such a table from the change
-- "one hand that cannot be saved waits at its own table"; before it, nothing here
-- changes a message.
--
-- Messenger: this file sends nothing.
--
-- @replaces-md5: smarter_private.ca_owner_settlement_blocked_subject()=ae3de621414f7850c5652fe8957ff2ec
-- @replaces-md5: smarter_private.ca_owner_stopped_game_keys()=878d3016b6e4dcb0b6674ffd07625070
-- @live-proof: md5(pg_get_functiondef('smarter_private.ca_owner_settlement_blocked_subject()'::regprocedure)) = 'e93d96942a8f86aa93df43c74e512601'
-- @live-proof: md5(pg_get_functiondef('smarter_private.ca_owner_stopped_game_keys()'::regprocedure)) = '79da612f19ad385d9e138a32b312bb9d'
-- @live-proof: NOT has_function_privilege('authenticated', 'smarter_private.ca_owner_settlement_blocked_subject()', 'EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('smarter_private.ca_owner_settlement_blocked_subject()'::regprocedure)) IS DISTINCT FROM 'ae3de621414f7850c5652fe8957ff2ec'
     OR md5(pg_get_functiondef('smarter_private.ca_owner_stopped_game_keys()'::regprocedure)) IS DISTINCT FROM '878d3016b6e4dcb0b6674ffd07625070' THEN
    RAISE EXCEPTION 'A_STUCK_HAND_NAMES_ITS_TABLE_20270101: pre-image drift';
  END IF;
END
$pre$;

CREATE OR REPLACE FUNCTION smarter_private.ca_owner_settlement_blocked_subject()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  c_shown CONSTANT integer := 5;
  c_what CONSTANT text := 'Hands are finishing but their results are not being saved, so those tables cannot deal the next hand. Players there see their table frozen after a hand ends.';
  v_lines text[] := ARRAY[]::text[];
  v_open text[] := ARRAY[]::text[];
  v_stopped_anywhere integer := 0;
  v_his_stopped integer := 0;
  v_his_games integer := 0;
  v_his_cash integer := 0;
  v_one_event uuid;
  v_events_stopped integer := 0;
  r record;
BEGIN
  -- A_BLOCKED_SETTLEMENT_IS_IN_HIS_OWN_CLUBS_20261230. His own: a club a
  -- senior platform recipient owns or is an active member of, or one in a
  -- union he owns (the test pull request #15319 states as
  -- ca_club_is_the_owners). A game whose club cannot be read is his.
  -- A_STUCK_HAND_NAMES_ITS_TABLE_20270101. The table watch excuses a silent
  -- table for four minutes while the rest of its event deals. This alert comes
  -- after about a hundred seconds, so until then it could name nothing. When no
  -- table is counted as stopped, the silent ones it excuses for that reason are
  -- named below. They never count here: a quiet table in somebody else's club
  -- must not keep this page from him.
  SELECT count(*) INTO v_stopped_anywhere
    FROM smarter_private.ca_table_stall_watch w WHERE w.intended_reason IS NULL;

  FOR r IN
    WITH his AS (
      SELECT c.id
        FROM public.clubs c
       WHERE EXISTS (
         SELECT 1 FROM public.ca_incident_recipients rc
          WHERE rc.scope = 'platform' AND rc.active AND rc.senior AND rc.user_id IS NOT NULL
            AND (c.owner_id = rc.user_id
                 OR EXISTS (SELECT 1 FROM public.club_members m
                             WHERE m.club_id = c.id AND m.user_id = rc.user_id
                               AND m.status = 'active' AND m.departed_at IS NULL)
                 OR EXISTS (SELECT 1 FROM public.unions u
                             WHERE u.owner_id = rc.user_id AND u.id = c.union_id)))
    ), his_unions AS (
      SELECT u.id FROM public.unions u
        JOIN public.ca_incident_recipients rc ON rc.user_id = u.owner_id
       WHERE rc.scope = 'platform' AND rc.active AND rc.senior
    )
    SELECT 'event'::text AS game, t.id, t.name, c.name AS club_name, COALESCE(t.current_players, 0) AS people,
           s.stopped, s.worst_ms, s.one_table
      FROM public.tournaments t
      LEFT JOIN public.clubs c ON c.id = t.club_id
     CROSS JOIN LATERAL (
       SELECT count(*)::integer AS stopped, max(w.ms_since_progress) AS worst_ms,
              min(replace(tb.name, t.name || ' - ', '')) AS one_table
         FROM smarter_private.ca_table_stall_watch w
         JOIN public.tables tb ON tb.id = w.table_id
        WHERE (w.intended_reason IS NULL OR (w.intended_reason = 'waiting_on_other_tables'
                 AND NOT EXISTS (SELECT 1 FROM smarter_private.ca_table_stall_watch n WHERE n.intended_reason IS NULL)))
          AND COALESCE(w.tournament_id, tb.tournament_id) = t.id) s
     WHERE t.status = 'RUNNING'
       AND (c.id IS NULL OR c.id IN (SELECT h.id FROM his h) OR t.union_id IN (SELECT hu.id FROM his_unions hu))
    UNION ALL
    SELECT 'cash', tb.id, tb.name, c.name, 0,
           CASE WHEN w.table_id IS NULL THEN 0 ELSE 1 END, w.ms_since_progress, NULL
      FROM public.tables tb
      LEFT JOIN public.clubs c ON c.id = tb.club_id
      LEFT JOIN smarter_private.ca_table_stall_watch w ON w.table_id = tb.id AND w.intended_reason IS NULL
     WHERE tb.status = 'running' AND tb.tournament_id IS NULL
       AND (c.id IS NULL OR c.id IN (SELECT h.id FROM his h))
     ORDER BY 6 DESC, 7 DESC NULLS LAST, 5 DESC, 3
     LIMIT 400
  LOOP
    v_his_games := v_his_games + 1;
    IF r.game = 'cash' THEN v_his_cash := v_his_cash + 1; END IF;
    IF r.stopped > 0 THEN
      v_his_stopped := v_his_stopped + r.stopped;
      IF r.game = 'event' THEN
        v_events_stopped := v_events_stopped + 1;
        v_one_event := r.id;
      END IF;
      IF COALESCE(array_length(v_lines, 1), 0) < c_shown THEN
        v_lines := v_lines || CASE WHEN r.game = 'event'
          THEN format('%s (%s): %s stopped%s.', r.name, COALESCE(r.club_name, 'unknown club'),
                      CASE WHEN r.stopped = 1 THEN COALESCE(r.one_table || ' has', '1 table') ELSE r.stopped || ' tables' END,
                      CASE WHEN r.worst_ms IS NULL THEN ''
                           ELSE CASE WHEN r.stopped = 1 AND r.one_table IS NOT NULL THEN ' for ' ELSE ', the longest for ' END || smarter_private.ca_plain_duration(make_interval(secs => r.worst_ms / 1000.0)) END)
          ELSE format('Cash table %s (%s) has stopped%s.', r.name, COALESCE(r.club_name, 'unknown club'),
                      CASE WHEN r.worst_ms IS NULL THEN ''
                           ELSE ' for ' || smarter_private.ca_plain_duration(make_interval(secs => r.worst_ms / 1000.0)) END) END;
      END IF;
    ELSIF r.game = 'event' AND COALESCE(array_length(v_open, 1), 0) < c_shown THEN
      v_open := v_open || format('%s (%s), %s players', r.name, COALESCE(r.club_name, 'unknown club'), r.people);
    END IF;
  END LOOP;

  -- He has no game open, or tables are stopped and none of them is his.
  IF v_his_games = 0 OR (v_stopped_anywhere > 0 AND v_his_stopped = 0) THEN
    RETURN jsonb_build_object('outside_owners_clubs', GREATEST(v_stopped_anywhere, 1));
  END IF;

  IF v_his_stopped > 0 THEN
    RETURN jsonb_build_object(
      'headline', 'Tables Are Stuck After A Hand',
      'detail', c_what || E'\nStopped right now:\n' || array_to_string(v_lines, E'\n'),
      'count', v_his_stopped,
      'tournament_id', CASE WHEN v_events_stopped = 1 THEN v_one_event END);
  END IF;
  -- The table watch shows nothing stopped at this second, so the games are
  -- named as the ones that are open and could be the ones affected.
  RETURN jsonb_build_object(
    'headline', 'Tables Are Stuck After A Hand',
    'detail', c_what || ' The alert does not say which tables. Your games open now: '
      || CASE WHEN COALESCE(array_length(v_open, 1), 0) > 0 THEN array_to_string(v_open, '; ') ELSE 'no tournament' END
      || CASE WHEN v_his_cash > 0 THEN format('; %s cash %s', v_his_cash, CASE WHEN v_his_cash = 1 THEN 'table' ELSE 'tables' END) ELSE '' END
      || '.',
    'count', 0);
END;
$function$;
REVOKE ALL ON FUNCTION smarter_private.ca_owner_settlement_blocked_subject() FROM PUBLIC, anon, authenticated;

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
   -- As ca_owner_settlement_blocked_subject: what the message names is what it was about.
   WHERE (w.intended_reason IS NULL OR (w.intended_reason = 'waiting_on_other_tables'
                 AND NOT EXISTS (SELECT 1 FROM smarter_private.ca_table_stall_watch n WHERE n.intended_reason IS NULL)))
     AND (t.id IS NULL OR t.status = 'RUNNING')
     AND smarter_private.ca_club_is_the_owners(COALESCE(t.club_id, tb.club_id), t.union_id);
$function$;
REVOKE ALL ON FUNCTION smarter_private.ca_owner_stopped_game_keys() FROM PUBLIC, anon, authenticated;

-- Both are run on the tables as they stand, and undone. They only read.
-- @probe-for: smarter_private.ca_owner_settlement_blocked_subject
DO $probe$
BEGIN
  PERFORM smarter_private.ca_owner_settlement_blocked_subject();
  PERFORM smarter_private.ca_owner_stopped_game_keys();
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $post$
BEGIN
  IF md5(pg_get_functiondef('smarter_private.ca_owner_settlement_blocked_subject()'::regprocedure)) IS DISTINCT FROM 'e93d96942a8f86aa93df43c74e512601'
     OR md5(pg_get_functiondef('smarter_private.ca_owner_stopped_game_keys()'::regprocedure)) IS DISTINCT FROM '79da612f19ad385d9e138a32b312bb9d' THEN
    RAISE EXCEPTION 'A_STUCK_HAND_NAMES_ITS_TABLE_20270101: post-image drift';
  END IF;
END
$post$;

COMMIT;
