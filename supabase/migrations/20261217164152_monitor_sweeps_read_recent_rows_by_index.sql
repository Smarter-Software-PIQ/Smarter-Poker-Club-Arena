-- 20261217164152_monitor_sweeps_read_recent_rows_by_index
-- @live-proof: (SELECT count(*) = 3 FROM pg_catalog.pg_index i JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname IN ('idx_tournaments_created_at', 'idx_tournament_payouts_created_at', 'idx_tournament_knockout_candidates_resolved_at') AND i.indisvalid AND i.indisready AND i.indislive)
--
-- MONITOR SWEEPS READ RECENT ROWS BY INDEX
--
-- Second half of the 2026-12-17 incident ("Unintended Delay Between Hands",
-- p95 +1,464 ms; see 20261217161515). On the 2XL disk (150 MiB/s) every full
-- scan by a watch or sweep competes with the hand commits and seat writes.
-- pg_stat_user_tables over four live minutes (16:10-16:14 UTC) counted five
-- full scans of tournaments (1.6 GB heap) and six of tournament_payouts
-- (422 MB), and EXPLAIN of every statement reachable from the hourly sweeps
-- found these with no index to use:
--
--   tournaments WHERE created_at > now() - interval    no created_at index
--   (fn_spin_ladder_drift_check, the recent-tournament monitors)
--   tournament_payouts WHERE created_at > now() - ...  no created_at index
--   fn_ca_knockout_door_stalled (hourly, inside fn_ca_conservation_sweep):
--     aggregate over all 2.19M knockout candidates with a correlated
--     tournaments lookup per row, cost 5,874,472.
--
-- Changes: three plain btree indexes built CONCURRENTLY (each under the
-- 1.5M-page ordinary bound: tournaments ~205k pages, tournament_payouts ~52k,
-- tournament_knockout_candidates ~52k), and fn_ca_knockout_door_stalled reads
-- the newest resolution and the open rows by the new resolved_at index. Its
-- answer is unchanged: max(resolved_at) was always taken over every resolved
-- row, and the counts were always over unresolved rows of running events.
--
-- Hardening: tests/monitor-sweeps-read-recent-rows-by-index.law.test.ts.

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_tournaments_created_at
  ON public.tournaments (created_at);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_tournament_payouts_created_at
  ON public.tournament_payouts (created_at);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_tournament_knockout_candidates_resolved_at
  ON public.tournament_knockout_candidates (resolved_at);

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

DO $verify$
DECLARE v_name text;
BEGIN
  FOREACH v_name IN ARRAY ARRAY['idx_tournaments_created_at',
    'idx_tournament_payouts_created_at','idx_tournament_knockout_candidates_resolved_at'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid
                    WHERE c.relname=v_name AND c.relnamespace='public'::regnamespace
                      AND i.indisvalid AND i.indisready) THEN
      RAISE EXCEPTION 'index % is missing or invalid', v_name;
    END IF;
  END LOOP;
END
$verify$;

CREATE OR REPLACE FUNCTION public.fn_ca_knockout_door_stalled(p_stall_minutes integer DEFAULT 15)
 RETURNS TABLE(last_resolved_at timestamp with time zone, stalled_minutes numeric, pending_candidates bigint, pending_past_prompt bigint, oldest_expired_prompt_minutes numeric, detail text)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- READ BY INDEX, NOT BY SCAN (2026-12-17). This CTE used to aggregate the
  -- whole table (2.19M rows, 426 MB heap) with a correlated tournaments
  -- lookup per row, every hour inside fn_ca_conservation_sweep: EXPLAIN cost
  -- 5,874,472 on the 2XL disk. The same three facts, read by index:
  -- the newest resolution (max over resolved rows, which the old filter
  -- always admitted), and the unresolved rows of events still running.
  WITH open_rows AS MATERIALIZED (
    SELECT c.rebuy_prompt_until, c.created_at
      FROM public.tournament_knockout_candidates c
     WHERE c.resolved_at IS NULL
       AND upper(COALESCE((SELECT t.status FROM public.tournaments t
                            WHERE t.id = c.tournament_id), ''))
           NOT IN ('COMPLETED', 'CANCELLED', 'CANCELED')
  ), k AS (
    SELECT (SELECT max(r.resolved_at)
              FROM public.tournament_knockout_candidates r
             WHERE r.resolved_at IS NOT NULL) AS last_resolved_at,
           (SELECT count(*) FROM open_rows) AS pending,
           (SELECT count(*) FROM open_rows o
             WHERE o.rebuy_prompt_until IS NULL
                OR o.rebuy_prompt_until < now()) AS past_prompt,
           (SELECT min(COALESCE(o.rebuy_prompt_until, o.created_at)) FROM open_rows o
             WHERE o.rebuy_prompt_until IS NULL
                OR o.rebuy_prompt_until < now()) AS oldest_prompt
  )
  SELECT k.last_resolved_at,
         round((extract(epoch FROM (now() - k.last_resolved_at)) / 60.0)::numeric, 1),
         k.pending, k.past_prompt,
         round((extract(epoch FROM (now() - k.oldest_prompt)) / 60.0)::numeric, 1),
         'the knockout door has not resolved a single candidate for '
           || round((extract(epoch FROM (now() - k.last_resolved_at)) / 60.0)::numeric, 1)
           || ' minute(s) while ' || k.past_prompt
           || ' candidate(s) are waiting with no open rebuy decision, '
           || 'the oldest for '
           || round((extract(epoch FROM (now() - k.oldest_prompt)) / 60.0)::numeric, 1)
           || ' minute(s). Healthy is a gap of 2.04s (p50) and 19.19s (p99): '
           || 'this is not a quiet door, it is a stopped one, and every player '
           || 'behind it is neither eliminated nor allowed to rebuy'
    FROM k
   WHERE k.past_prompt > 0
     AND (k.last_resolved_at IS NULL
          OR k.last_resolved_at < now() - make_interval(mins => GREATEST(p_stall_minutes, 1)))
$function$;

COMMIT;
