CREATE OR REPLACE FUNCTION public.fn_tournament_launch_lateness_metrics(p_late_seconds integer DEFAULT 120, p_headroom_seconds integer DEFAULT 120, p_window_minutes integer DEFAULT 15, p_lookback_hours integer DEFAULT 24)
 RETURNS TABLE(late_first_hands integer, late_waiting integer, worst_late_seconds integer)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH b AS (
    SELECT statement_timestamp() AS now_at,
           make_interval(secs => LEAST(86400, GREATEST(1, COALESCE(p_late_seconds, 120)))) AS late,
           make_interval(secs => LEAST(3600, GREATEST(0, COALESCE(p_headroom_seconds, 120)))) AS headroom,
           make_interval(mins => LEAST(1440, GREATEST(1, COALESCE(p_window_minutes, 15)))) AS win,
           make_interval(hours => LEAST(168, GREATEST(1, COALESCE(p_lookback_hours, 24)))) AS lookback
  ),
  c AS (
    SELECT t.start_time,
           GREATEST(public.fn_ca_tournament_demand_start(t.id, t.start_time), COALESCE(mw.thaw_at, t.start_time)) AS effective_start_time,
           t.status,
           f.first_created,
           f.first_started
      FROM public.tournaments t
     CROSS JOIN b
      LEFT JOIN LATERAL (
        -- A bounded (<= 12 minutes) completed platform maintenance freeze that
        -- covered t.start_time (allowing <= 5 seconds of timer jitter when the
        -- freeze starts on the exact :00:00 boundary, e.g. :00:00.001) prevents
        -- any table from dealing until the thaw. Measure launch lateness from
        -- that thaw boundary; unbounded freezes (> 12 m) and post-thaw delays
        -- > p_late_seconds still alert.
        SELECT max(w.freeze_end) AS thaw_at
          FROM (
            SELECT l.break_ended_at AS freeze_end
              FROM public.engine_maintenance_break_log l
             WHERE l.break_started_at > b.now_at - b.lookback - interval '1 hour'
               AND l.break_started_at <= t.start_time + interval '5 seconds'
               AND l.break_ended_at > t.start_time
               AND l.break_ended_at <= l.break_started_at + interval '12 minutes'
            UNION ALL
            SELECT th.release_target_at AS freeze_end
              FROM public.engine_maintenance_thaws th
             WHERE th.contract_version = 3
               AND COALESCE((th.shifted->>'complete')::boolean, false)
               AND th.freeze_started_at IS NOT NULL
               AND th.freeze_started_at > b.now_at - b.lookback - interval '1 hour'
               AND th.freeze_started_at <= t.start_time + interval '5 seconds'
               AND th.release_target_at > t.start_time
               AND th.release_target_at <= th.freeze_started_at + interval '12 minutes'
          ) w
      ) mw ON true
      LEFT JOIN LATERAL (
        -- The event's earliest recorded hands; the earliest deal among them is
        -- its first hand. Rows are written at hand end, so take a few.
        SELECT min(x.created_at) AS first_created, min(x.started_at) AS first_started
          FROM (SELECT h.created_at, h.started_at
                  FROM public.hand_history h
                 WHERE h.tournament_id = t.id
                 ORDER BY h.created_at ASC
                 LIMIT 20) x
      ) f ON true
     WHERE t.start_time > b.now_at - b.lookback
       AND t.start_time < b.now_at - b.late
       AND t.format_contract IN ('mtt-v1','mtt-v2')
       AND t.status <> 'CANCELLED'
  ),
  m AS (
    SELECT
      c.first_created IS NOT NULL
        AND c.first_created > b.now_at - b.win
        AND c.first_started > c.effective_start_time + b.late AS late_dealt,
      c.first_created IS NULL
        AND c.status IN ('ANNOUNCED','REGISTERING','RUNNING')
        AND c.effective_start_time < b.now_at - b.late - b.headroom AS late_waiting,
      CASE WHEN c.first_created IS NULL THEN b.now_at - c.effective_start_time
           ELSE c.first_started - c.effective_start_time END AS lateness
      FROM c CROSS JOIN b
  )
  SELECT count(*) FILTER (WHERE m.late_dealt)::integer,
         count(*) FILTER (WHERE m.late_waiting)::integer,
         COALESCE(max(extract(epoch FROM m.lateness))
                    FILTER (WHERE m.late_dealt OR m.late_waiting), 0)::integer
    FROM m;
$function$
