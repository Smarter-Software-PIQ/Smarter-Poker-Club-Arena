-- 20261231201332_the_stats_rollup_skips_hands_already_written_and_trims_by_pl.sql
--
-- THE STATS ROLLUP DOES ONLY THE WORK THAT IS LEFT (2026-12-31)
--
-- ca_roll_hand_stats_forward() runs every 15 minutes with a 25 second budget.
-- pg_stat_statements: 1,588 runs, 32.5 s on average, 234 s at worst, about
-- 23,000 pages read from disk each time. Its caller gives up at 75 seconds;
-- two of the runs on December 31 did. Two causes, both measured that day:
--
--   1. The live projection already writes every hand's rows (0 of about 20,000
--      hands in six hours had none), and this job worked all of them out again
--      and threw them away on conflict, one asset lookup trigger per row.
--   2. The trim to 1,000 rows a player ranked players through a join the
--      planner answers by reading the whole 2.17 million row index: 241,930
--      pages and 6.2 s to find 6,748 rows. Asked player by player, the same
--      rows take 27,007 pages and 0.16 s.
--
-- Now a chunk whose every hand already has all its rows is passed over (1,009
-- hands proved complete in 18 ms), and a chunk with any hand missing or short
-- is written exactly as before. n_players is the number of rows a hand gets:
-- equal on 10,986 of 10,986 hands checked.
--
-- The trim keeps the same rows: the newest 1,000 per player and asset. It takes
-- at most 20,000 a run. In prime time (19:45 to 22:30 Chicago) the trim still
-- waits, as 20261224043000 decided. Runs used to fall hours behind in prime
-- time and so came back to those players later; they now keep up, so until 02:00
-- the trim looks back over the evening itself.
--
-- Same signature, owner, grants, settings, lock and cursor. An anchored edit:
-- the body it replaces is pinned by md5 and any other body is refused.
--
-- Regression: tests/unit/theStatsRollupDoesOnlyTheWorkLeft.pg.test.ts.
--
-- @replaces-md5: public.ca_roll_hand_stats_forward()=177492b3a75f5660742ff8e9bf24ac73
-- @probe-exempt: public.ca_roll_hand_stats_forward zero-arg background stats rollup mutating live ca_hand_player_stat_state cursor across committed hand_history
-- @live-proof: position('v_written' in pg_get_functiondef('public.ca_roll_hand_stats_forward()'::regprocedure)) > 0
-- @live-proof: md5(pg_get_functiondef('public.ca_roll_hand_stats_forward()'::regprocedure)) = '1989f34c823b55bf179f6bd643699f13'

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $edit_roll_hand_stats_forward$
DECLARE
  v_fn constant regprocedure := 'public.ca_roll_hand_stats_forward()'::regprocedure;
  v_def text := pg_get_functiondef(v_fn);
  v_acl text := (SELECT proacl::text FROM pg_proc WHERE oid = v_fn);
  v_anchor text;
  -- declarations
  c_declarations constant text := $old$  v_over_assets text[];
$old$;
  c_declarations_new constant text := $new$  v_over_hands uuid[];
  v_written int := 0;
  -- 22:30 to 02:00 Chicago: the trim looks back over the evening it sat out.
  v_after_prime boolean := (((clock_timestamp() AT TIME ZONE 'America/Chicago') - interval '22 hours 30 minutes')::time < time '03:30');
$new$;
  -- chunk counter
  c_chunk_counter constant text := $old$    v_i := v_i + 1;

    SELECT max(created_at) INTO v_last_hand_at
$old$;
  c_chunk_counter_new constant text := $new$    SELECT max(created_at) INTO v_last_hand_at
$new$;
  -- insert opens
  c_insert_opens constant text := $old$    INSERT INTO public.ca_hand_player_stat (
$old$;
  c_insert_opens_new constant text := $new$    -- The live projection writes a hand's rows when the hand is saved. Only a
    -- chunk holding a hand with no rows, or fewer than its players, is written.
    IF EXISTS (
      SELECT 1 FROM public.hand_history h
       WHERE h.created_at >= v_ceil AND h.created_at < v_end
         AND NOT EXISTS (
           SELECT 1 FROM public.ca_hand_player_stat s
            WHERE s.hand_id = h.id
           HAVING count(*) >= max(s.n_players))
    ) THEN
    v_i := v_i + 1;
    v_written := v_written + coalesce(v_hands, 0);
    INSERT INTO public.ca_hand_player_stat (
$new$;
  -- insert closes
  c_insert_closes constant text := $old$    ON CONFLICT (user_id, hand_id) DO NOTHING;
$old$;
  c_insert_closes_new constant text := $new$    ON CONFLICT (user_id, hand_id) DO NOTHING;
    END IF;
$new$;
  -- trim gate
  c_trim_gate constant text := $old$(NOT v_prime_time OR v_total < 300) THEN
$old$;
  c_trim_gate_new constant text := $new$(NOT v_prime_time OR (v_total < 300 AND v_written = 0)) THEN
$new$;
  -- trim
  c_trim constant text := $old$    WITH touched AS (
      SELECT DISTINCT t.user_id, t.asset
      FROM public.ca_hand_player_stat t
      WHERE t.created_at >= v_start AND t.created_at < v_ceil
    )
    SELECT array_agg(o.user_id), array_agg(o.asset)
      INTO v_over_users, v_over_assets
    FROM (
      SELECT s.user_id, s.asset
      FROM touched
      CROSS JOIN LATERAL (
        SELECT s1.user_id, s1.asset
        FROM public.ca_hand_player_stat s1
        WHERE s1.user_id = touched.user_id
          AND s1.asset = touched.asset
        GROUP BY s1.user_id, s1.asset
        HAVING count(*) > 1000
      ) s
    ) o;

    IF v_over_users IS NOT NULL THEN
      DELETE FROM public.ca_hand_player_stat s
      USING (
        SELECT s1.user_id, s1.hand_id,
               row_number() OVER (PARTITION BY s1.user_id, s1.asset ORDER BY s1.created_at DESC) AS rn
        FROM public.ca_hand_player_stat s1
        JOIN unnest(v_over_users, v_over_assets) AS o(user_id, asset)
          ON s1.user_id = o.user_id AND s1.asset = o.asset
      ) r
      WHERE r.rn > 1000 AND s.user_id = r.user_id AND s.hand_id = r.hand_id;
    END IF;
  END IF;

$old$;
  c_trim_new constant text := $new$    -- Player by player down the index, so only rows past the newest 1,000 are
    -- read. Ranking them through a join read the whole table's index.
    SELECT array_agg(o.user_id), array_agg(o.hand_id)
      INTO v_over_users, v_over_hands
    FROM (
      SELECT touched.user_id, past.hand_id
      FROM (
        SELECT DISTINCT t.user_id
        FROM public.ca_hand_player_stat t
        WHERE t.created_at >= v_start - CASE WHEN v_after_prime THEN interval '6 hours 30 minutes' ELSE interval '0' END
          AND t.created_at < v_ceil
      ) touched
      CROSS JOIN (VALUES ('chips'), ('diamonds')) AS a(asset)
      CROSS JOIN LATERAL (
        SELECT s1.hand_id
        FROM public.ca_hand_player_stat s1
        WHERE s1.user_id = touched.user_id AND s1.asset = a.asset
        ORDER BY s1.created_at DESC, s1.hand_id
        OFFSET 1000
      ) past
      LIMIT 20000
    ) o;

    IF v_over_users IS NOT NULL THEN
      DELETE FROM public.ca_hand_player_stat s
      USING unnest(v_over_users, v_over_hands) AS o(user_id, hand_id)
      WHERE s.user_id = o.user_id AND s.hand_id = o.hand_id;
    END IF;
  END IF;

$new$;
BEGIN
  IF md5(v_def) <> '177492b3a75f5660742ff8e9bf24ac73' THEN
    RAISE EXCEPTION 'ca_roll_hand_stats_forward is not the reviewed definition' USING ERRCODE = '55000';
  END IF;

  FOREACH v_anchor IN ARRAY ARRAY[c_declarations, c_chunk_counter, c_insert_opens, c_insert_closes, c_trim_gate, c_trim] LOOP
    IF (length(v_def) - length(replace(v_def, v_anchor, ''))) / length(v_anchor) <> 1 THEN
      RAISE EXCEPTION 'ca_roll_hand_stats_forward anchor mismatch: %', v_anchor USING ERRCODE = '55000';
    END IF;
  END LOOP;
  v_def := replace(v_def, c_declarations, c_declarations_new);
  v_def := replace(v_def, c_chunk_counter, c_chunk_counter_new);
  v_def := replace(v_def, c_insert_opens, c_insert_opens_new);
  v_def := replace(v_def, c_insert_closes, c_insert_closes_new);
  v_def := replace(v_def, c_trim_gate, c_trim_gate_new);
  v_def := replace(v_def, c_trim, c_trim_new);

  EXECUTE v_def;
  IF md5(pg_get_functiondef(v_fn)) IS DISTINCT FROM '1989f34c823b55bf179f6bd643699f13' THEN
    RAISE EXCEPTION 'ca_roll_hand_stats_forward is not the definition this expected to leave' USING ERRCODE = '55000';
  END IF;

  IF (SELECT proacl::text FROM pg_proc WHERE oid = v_fn) IS DISTINCT FROM v_acl THEN
    RAISE EXCEPTION 'ca_roll_hand_stats_forward acl changed' USING ERRCODE = '55000';
  END IF;
END $edit_roll_hand_stats_forward$;

COMMIT;
