-- 20261225011619_the_feeder_question_reads_only_the_newest_fleet_heartbeat.sql
--
-- After every engine break the first pass that manages the cash tables was cancelled at the 8 second limit and all of
-- its work was thrown away (9 cancelled passes in the 7 breaks from 2026-12-24 04:10Z to 2026-12-25 01:10Z that show one).
--
-- fn_cash_hourly_feeder_admissible asks for the newest fleet heartbeat of the last 90 seconds. The age test was a
-- filter on clock_timestamp(), which is volatile, so the index on beat_at could order the rows but not stop at the
-- cutoff. While the fleet beats, the first row passes and the read ends. After a break nothing has beaten for minutes,
-- so every row fails and the whole table is read: 83,593 rows and 68,558 pages, for each game asked. Direct calls took
-- 4.7 s at 01:10:30Z and 0.1 s once the fleet beat again at 01:11:00Z. The table grows, so each break got worse.
--
-- The newest row is now taken first and its age tested after: 4 pages, fresh or stale. The answer is the same, because
-- when the newest row is too old every other row is older. Nothing else in the function changes.
-- @replaces-md5: public.fn_cash_hourly_feeder_admissible(uuid)=858fff160e1a82dc1a95b1d3998dbff1
-- @live-proof: position('ORDER BY newest.beat_at DESC' in pg_get_functiondef('public.fn_cash_hourly_feeder_admissible(uuid)'::regprocedure)) > 0 AND position('WHERE h.beat_at > clock_timestamp() - interval ''90 seconds''' in pg_get_functiondef('public.fn_cash_hourly_feeder_admissible(uuid)'::regprocedure)) > 0 AND NOT has_function_privilege('authenticated', 'public.fn_cash_hourly_feeder_admissible(uuid)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_cash_hourly_feeder_admissible(uuid)', 'EXECUTE')
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

-- The body below is the live one with only the heartbeat read changed. Any other body is refused.
DO $predecessor$
BEGIN
  IF (SELECT md5(p.prosrc) FROM pg_proc p
       WHERE p.oid = 'public.fn_cash_hourly_feeder_admissible(uuid)'::regprocedure)
     IS DISTINCT FROM '858fff160e1a82dc1a95b1d3998dbff1' THEN
    RAISE EXCEPTION 'FEEDER_HEARTBEAT_PREDECESSOR_CHANGED' USING ERRCODE = '55000';
  END IF;
END $predecessor$;

CREATE OR REPLACE FUNCTION public.fn_cash_hourly_feeder_admissible(p_game uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
  -- THE RULED 1/2 GAMES ALWAYS RUN (20261207060332): the first table of a game
  -- fn_cash_hourly_ruled_games names is tier 0 here exactly as in the slot plan,
  -- so no other game's next table ever outranks a ruled table for its slot.
  -- EVERY PLAYED GAME GETS A TABLE BEFORE ANY GAME GETS TWO (20261205145812):
  -- the next table of p_game ranks by tier (ordinal when humans played the game
  -- in 30 days, ordinal + 1000 when not), and a 2nd+ Horse-only table (tier > 1)
  -- yields on BOTH free-slot and full-cap paths whenever a first table of
  -- another played game still needs a slot (FIRST-TABLE yield; it used to apply
  -- from the 4th table, 20261202174000 / 20261203014500).
  -- A real person waiting on cash_game_waitlist always bypasses the cap.
  WITH beat AS (
    SELECT h.detail -> 'variety_owed_games' AS owed,
           coalesce(h.detail ->> 'owed_starts_admitted_only', '') = 'true' AS ranked_engine
      -- THE NEWEST BEAT FIRST, ITS AGE AFTER (20261225011619): the clock is
      -- volatile, so as a filter under the LIMIT it read every beat ever kept
      -- whenever none was recent, which is what every engine break leaves.
      FROM (SELECT newest.beat_at, newest.detail
              FROM public.ca_horse_fleet_heartbeat newest
             ORDER BY newest.beat_at DESC
             LIMIT 1) h
     WHERE h.beat_at > clock_timestamp() - interval '90 seconds'
  ),
  owed AS (
    SELECT count(*) AS n
      FROM public.cash_games cg
     WHERE cg.id <> p_game
       AND coalesce(cg.enabled, false)
       AND cg.id::text IN (
         SELECT jsonb_array_elements_text(b.owed) FROM beat b WHERE jsonb_typeof(b.owed) = 'array')
       AND NOT EXISTS (
         SELECT 1 FROM public.tables tb
           JOIN public.table_seats ts ON ts.table_id = tb.id AND ts.left_at IS NULL
          WHERE tb.cluster_id = cg.id
            AND coalesce(tb.is_deleted, false) = false
            AND coalesce(tb.lifecycle, '') <> 'closed')
  ),
  opening AS (
    SELECT tb.id, tb.cluster_id FROM public.tables tb
     WHERE tb.cluster_id IS NOT NULL
       AND tb.role = 'feeder'
       AND tb.lifecycle = 'opening'
       AND tb.status IN ('waiting', 'running', 'active')
       AND coalesce(tb.is_deleted, false) = false
       AND tb.tournament_id IS NULL
       AND NOT coalesce(tb.is_spins, false)
       AND NOT EXISTS (
         SELECT 1 FROM public.table_seats ts
          WHERE ts.table_id = tb.id AND ts.left_at IS NULL)
  ),
  room AS (
    SELECT (SELECT count(*) FROM public.fn_cash_hourly_table_capacity_census())
           + (SELECT count(*) FROM opening) AS used,
           (SELECT r.table_cap FROM public.fn_cash_hourly_table_range() r) AS cap,
           EXISTS (SELECT 1 FROM public.cash_hourly_table_pacing p
                    WHERE p.scope = 'floor' AND p.next_open_at > clock_timestamp()) AS paced
  ),
  plan AS MATERIALIZED (SELECT * FROM public.fn_cash_hourly_slot_plan()),
  pop AS MATERIALIZED (SELECT * FROM public.fn_cash_game_popularity_ranked()),
  ruled AS MATERIALIZED (SELECT rg.game_id FROM public.fn_cash_hourly_ruled_games() rg),
  next_raw AS (
    SELECT (SELECT count(*) FROM public.fn_cash_hourly_table_census() c
              JOIN public.tables tb ON tb.id = c.table_id WHERE tb.cluster_id = p_game)
           + (SELECT count(*) FROM opening o WHERE o.cluster_id = p_game) + 1 AS ordinal,
           coalesce((SELECT pp.human_tables_7d FROM pop pp WHERE pp.game_id = p_game), 0)::bigint AS played,
           coalesce((SELECT pp.human_tables_30d FROM pop pp WHERE pp.game_id = p_game), 0)::bigint AS played_30d,
           coalesce((SELECT extract(epoch FROM pp.last_human_at) FROM pop pp WHERE pp.game_id = p_game), 0)::numeric AS last_played
  ),
  next_table AS (
    SELECT nr.*,
           CASE WHEN nr.ordinal = 1 AND EXISTS (SELECT 1 FROM ruled rg WHERE rg.game_id = p_game) THEN 0
                WHEN nr.played_30d > 0 THEN nr.ordinal ELSE nr.ordinal + 1000 END AS tier
      FROM next_raw nr
  ),
  worst_settled AS (
    SELECT pl.*,
           coalesce((SELECT pp.human_tables_30d FROM pop pp WHERE pp.game_id = pl.game_id), 0)::bigint AS played_30d,
           CASE WHEN pl.ordinal = 1 AND EXISTS (SELECT 1 FROM ruled rg WHERE rg.game_id = pl.game_id) THEN 0
                WHEN coalesce((SELECT pp.human_tables_30d FROM pop pp WHERE pp.game_id = pl.game_id), 0) > 0
                THEN pl.ordinal ELSE pl.ordinal + 1000 END AS tier
      FROM plan pl
     WHERE pl.occupied AND pl.settled
     ORDER BY pl.n DESC
     LIMIT 1
  ),
  deep_yields_to_first_three AS (
    -- Name kept from 20261202174000; the rule is now FIRST-TABLE yield: a 2nd+
    -- Horse-only table yields to another played game's unoccupied first table.
    SELECT (SELECT nt.tier > 1 FROM next_table nt)
       AND EXISTS (
         SELECT 1 FROM plan c
           JOIN public.cash_games cg_c ON cg_c.id = c.game_id
           JOIN public.cash_games cg_p ON cg_p.id = p_game
          WHERE NOT c.occupied AND NOT c.deep AND c.game_id <> p_game
            AND coalesce(cg_c.union_id, cg_c.club_id) IS NOT DISTINCT FROM coalesce(cg_p.union_id, cg_p.club_id)
            AND (
              (
                (SELECT rm.used FROM room rm) + (SELECT o.n FROM owed o) >= (SELECT rm.cap FROM room rm)
                AND c.yields
              )
              OR (
                (SELECT rm.used FROM room rm) + (SELECT o.n FROM owed o) < (SELECT rm.cap FROM room rm)
                AND (
                  (SELECT o.n FROM owed o) > 0
                  OR EXISTS (SELECT 1 FROM public.cash_hourly_table_pacing pc
                              WHERE pc.scope = 'floor'
                                AND pc.next_open_at > clock_timestamp() - interval '45 seconds')
                  OR extract(epoch FROM (clock_timestamp() - date_trunc('hour', clock_timestamp()))) < 45
                )
              )
            )
       ) AS blocked
  )
  SELECT NOT public.fn_cash_hourly_table_enabled()
      -- LIGHTNING PRIME TIME REACHES ITS CROWD (20261218142726): a game whose
      -- Lightning pool needs its ring opens its next table, as the pool door
      -- (fn_lightning_open_next_table) and both seat doors already answer.
      OR public.fn_ca_lightning_pool_needs_ring(p_game)
      OR (
        (SELECT rm.used FROM room rm) + (SELECT o.n FROM owed o) < (SELECT rm.cap FROM room rm)
        AND NOT (SELECT rm.paced FROM room rm)
        AND NOT (SELECT dy.blocked FROM deep_yields_to_first_three dy)
      )
      OR (
        coalesce((SELECT b.ranked_engine FROM beat b), false)
        AND NOT (SELECT rm.paced FROM room rm)
        AND (SELECT rm.used <= rm.cap FROM room rm)
        AND NOT (SELECT dy.blocked FROM deep_yields_to_first_three dy)
        AND EXISTS (
          SELECT 1 FROM worst_settled wt, next_table nt
           WHERE ROW(wt.tier, -wt.played, -wt.played_30d, -wt.last_played)
               > ROW(nt.tier, -nt.played, -nt.played_30d, -nt.last_played))
      )
      OR EXISTS (SELECT 1 FROM public.cash_game_waitlist w
                   JOIN public.profiles pr ON pr.id = w.user_id
                  WHERE w.game_id = p_game AND w.status IN ('waiting', 'notified')
                    AND NOT coalesce(pr.is_horse, false));
$function$;

REVOKE ALL ON FUNCTION public.fn_cash_hourly_feeder_admissible(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_hourly_feeder_admissible(uuid) TO service_role;

-- @probe-for: public.fn_cash_hourly_feeder_admissible
DO $probe$
BEGIN
  IF public.fn_cash_hourly_feeder_admissible('00000000-0000-0000-0000-000000000000'::uuid) IS NULL THEN
    RAISE EXCEPTION 'fn_cash_hourly_feeder_admissible answered null';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
