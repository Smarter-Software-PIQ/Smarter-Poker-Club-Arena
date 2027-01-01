-- Four minutes after replies were lost: is every table that can deal dealing?
-- A table can deal while it is open with two funded chairs. It is frozen when no
-- hand has finished there in the last 220 seconds. Of 138 tables of live Horse
-- play with nothing wrong (55,409 hands, December 25 and 26), 2.3 have finished
-- none in 100 seconds, 0.4 in 160 and 0.03 in 220: a long hand is not a stop.
-- One the event closed meanwhile is not in the count.
WITH open_table AS (
  SELECT tb.id
    FROM public.tables tb
   WHERE tb.tournament_id = :tournament
     AND lower(coalesce(tb.status, '')) <> 'closed' AND NOT coalesce(tb.is_deleted, false)
     AND (SELECT count(*) FROM public.table_seats s
           WHERE s.table_id = tb.id AND s.left_at IS NULL AND s.stack > 0) >= 2
), hand AS (
  SELECT h.table_id, h.created_at,
         h.started_at - lag(h.ended_at) OVER (PARTITION BY h.table_id ORDER BY h.created_at) AS wait
    FROM public.hand_history h
   WHERE h.tournament_id = :tournament AND h.created_at > to_timestamp(:stalled_at) - interval '3 minutes'
)
SELECT json_build_object(
  'stallTables', (SELECT count(*) FROM open_table),
  'stallFrozen', (SELECT count(*) FROM open_table t
                   WHERE NOT EXISTS (SELECT 1 FROM hand h
                                      WHERE h.table_id = t.id AND h.created_at > now() - interval '220 seconds')),
  'stallLongestWaitMs', (SELECT round(extract(epoch FROM max(wait)) * 1000) FROM hand
                          WHERE created_at > to_timestamp(:stalled_at)),
  -- Named, so that a refusal says which table to read about and not only how many.
  'stallFrozenTables', (SELECT coalesce(json_agg(json_build_object(
       'id', t.id, 'table', tb.name, 'status', tb.status, 'handsDealt', tb.hands_dealt,
       'lastHandSecondsAgo', (SELECT round(extract(epoch FROM now() - max(h.created_at))) FROM hand h WHERE h.table_id = t.id),
       'recovery', (SELECT json_agg(r.said) FROM (
          SELECT e.event || ': ' || e.detail || ' x' || count(*) AS said FROM public.engine_recovery_events e
           WHERE e.table_id = t.id GROUP BY e.event, e.detail ORDER BY count(*) DESC LIMIT 5) r),
       'stacks', (SELECT json_agg(s.stack ORDER BY s.seat_number) FROM public.table_seats s
                   WHERE s.table_id = t.id AND s.left_at IS NULL))), '[]'::json)
      FROM open_table t JOIN public.tables tb ON tb.id = t.id
     WHERE NOT EXISTS (SELECT 1 FROM hand h
                        WHERE h.table_id = t.id AND h.created_at > now() - interval '220 seconds')));
