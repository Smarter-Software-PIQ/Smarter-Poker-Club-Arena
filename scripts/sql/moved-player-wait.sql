-- HOW LONG MOVED TOURNAMENT PLAYERS WAIT (2026-12-22). Read only.
--
-- One row per kind of move in ONE event (replace the id; a whole night over
-- every event times out). A break is four or more players leaving one table
-- together.
--   leave_late_*   first player's move minus the moment the old table's next
--                  hand was owed. Owed is the planned hold of the last hand
--                  (pot push, showdown reading time, all-in time, the rest),
--                  the same schedule fn_ca_hand_gap_unintended_delay uses.
--                  Subtracting hand_history.cadence hold+rest alone calls a
--                  showdown late when it is on time; do not go back to that.
--   wait_*         last hand at the old table ended -> first hand dealt in at
--                  the new one, for each player.
--   missed_*       hands the new table started after the player sat down that
--                  they were not dealt into.
WITH ev AS (SELECT '18f7c294-897b-4224-8197-113c054e0bc8'::uuid AS id),
r AS MATERIALIZED (
  SELECT m.*, moved_at - lag(moved_at) OVER (PARTITION BY source_table_id ORDER BY moved_at) AS since_last
    FROM public.tournament_seat_move_receipts m, ev
   WHERE m.tournament_id = ev.id AND m.source_mode = 'live_source'),
b AS (SELECT *, sum(CASE WHEN since_last IS NULL OR since_last > interval '20 seconds' THEN 1 ELSE 0 END)
               OVER (PARTITION BY source_table_id ORDER BY moved_at) AS burst FROM r),
g AS (SELECT *, count(*) OVER w AS n, min(moved_at) OVER w AS first_at, max(moved_at) OVER w AS last_at
        FROM b WINDOW w AS (PARTITION BY source_table_id, burst)),
h AS MATERIALIZED (
  SELECT hh.id, hh.table_id, hh.started_at, hh.ended_at, hh.engine_build,
         ARRAY(SELECT p->>'userId' FROM jsonb_array_elements(hh.players) p) AS dealt,
         CASE WHEN x.shown_n = 0 THEN 1850 + 1500
              ELSE least(1400 + 350 * greatest(x.shown_n - 1, 0), 2200)
                 + CASE WHEN x.all_in THEN 2000 ELSE 1500 END
                 + CASE WHEN x.river THEN 500 ELSE 0 END
                 + 1100 + 250 + 900 * (x.awards - 1) + 1500 END AS owed_ms
    FROM public.hand_history hh, ev,
    LATERAL (SELECT
      CASE WHEN jsonb_typeof(hh.showdown) = 'array' THEN jsonb_array_length(hh.showdown) ELSE 0 END AS shown_n,
      EXISTS (SELECT 1 FROM jsonb_array_elements(hh.actions) a WHERE a->>'action' = 'all_in') AS all_in,
      EXISTS (SELECT 1 FROM jsonb_array_elements(hh.actions) a
               WHERE a->>'stage' = 'river' AND coalesce((a->>'amount')::numeric, 0) > 0
                 AND a->>'action' <> 'return') AS river,
      greatest(1, (SELECT count(DISTINCT (coalesce(aw->>'board', '1'),
                          coalesce(aw->>'potIndex', p->>'index', '0'), coalesce(aw->>'low', 'false')))
                     FROM jsonb_array_elements(coalesce(hh.pots, '[]'::jsonb)) p,
                          jsonb_array_elements(coalesce(p->'awards', '[]'::jsonb)) aw
                    WHERE coalesce((aw->>'amount')::numeric, 0) > 0)) AS awards) x
   WHERE hh.tournament_id = ev.id),
j AS (
  SELECT g.*, o.ended_at AS old_ended, o.owed_ms, o.engine_build, f.started_at AS first_dealt,
         (SELECT count(*) FROM h m WHERE m.table_id = g.destination_table_id
             AND m.started_at > g.moved_at AND m.started_at < f.started_at) AS missed
    FROM g
    JOIN LATERAL (SELECT * FROM h WHERE h.table_id = g.source_table_id AND h.started_at < g.first_at
                   ORDER BY h.started_at DESC LIMIT 1) o ON true
    LEFT JOIN LATERAL (SELECT h.started_at FROM h WHERE h.table_id = g.destination_table_id
                   AND h.started_at > g.moved_at AND g.user_id::text = ANY (h.dealt)
                   ORDER BY h.started_at LIMIT 1) f ON true
   WHERE o.ended_at < g.first_at),
m AS (SELECT *, CASE WHEN n >= 4 THEN 'break' ELSE 'single seat' END AS kind,
             extract(epoch FROM first_at - old_ended) * 1000 - owed_ms AS leave_late,
             extract(epoch FROM last_at - first_at) * 1000 AS span,
             extract(epoch FROM first_dealt - old_ended) * 1000 AS wait FROM j)
SELECT left(engine_build, 8) AS build, kind, count(*) AS players,
       count(DISTINCT (source_table_id, burst)) AS tables,
       round(percentile_cont(0.5) WITHIN GROUP (ORDER BY leave_late)) AS leave_late_p50,
       round(percentile_cont(0.9) WITHIN GROUP (ORDER BY leave_late)) AS leave_late_p90,
       round(percentile_cont(0.5) WITHIN GROUP (ORDER BY span)) AS span_p50,
       round(percentile_cont(0.5) WITHIN GROUP (ORDER BY wait)) AS wait_p50,
       round(percentile_cont(0.9) WITHIN GROUP (ORDER BY wait)) AS wait_p90,
       count(*) FILTER (WHERE missed > 0) AS missed_players, sum(missed) AS missed_hands
  FROM m GROUP BY 1, 2 ORDER BY 1, 2;
