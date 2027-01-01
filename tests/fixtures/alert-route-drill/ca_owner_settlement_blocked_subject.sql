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
           s.stopped, s.worst_ms
      FROM public.tournaments t
      LEFT JOIN public.clubs c ON c.id = t.club_id
     CROSS JOIN LATERAL (
       SELECT count(*)::integer AS stopped, max(w.ms_since_progress) AS worst_ms
         FROM smarter_private.ca_table_stall_watch w
         JOIN public.tables tb ON tb.id = w.table_id
        WHERE w.intended_reason IS NULL AND COALESCE(w.tournament_id, tb.tournament_id) = t.id) s
     WHERE t.status = 'RUNNING'
       AND (c.id IS NULL OR c.id IN (SELECT h.id FROM his h) OR t.union_id IN (SELECT hu.id FROM his_unions hu))
    UNION ALL
    SELECT 'cash', tb.id, tb.name, c.name, 0,
           CASE WHEN w.table_id IS NULL THEN 0 ELSE 1 END, w.ms_since_progress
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
                      CASE WHEN r.stopped = 1 THEN '1 table' ELSE r.stopped || ' tables' END,
                      CASE WHEN r.worst_ms IS NULL THEN ''
                           ELSE ', the longest for ' || smarter_private.ca_plain_duration(make_interval(secs => r.worst_ms / 1000.0)) END)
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
$function$

