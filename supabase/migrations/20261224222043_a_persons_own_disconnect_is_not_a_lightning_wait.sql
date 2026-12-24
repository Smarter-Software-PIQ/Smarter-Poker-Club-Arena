-- @live-proof: (SELECT to_regprocedure('public.fn_cash_lightning_excused_ms(uuid,uuid,timestamp with time zone,timestamp with time zone)') IS NOT NULL AND position('fn_cash_lightning_excused_ms(ph.game_id, ph.player_id' IN prosrc) > 0 AND position('fn_cash_lightning_excused_ms(ps.game_id, ps.player_id' IN prosrc) > 0 FROM pg_proc WHERE oid = 'public.fn_cash_lightning_experience_rollup(integer)'::regprocedure)
-- 20261224222043_a_persons_own_disconnect_is_not_a_lightning_wait.sql
--
-- A PERSON'S OWN DISCONNECT IS NOT A LIGHTNING WAIT (2026-12-24, alert 463741).
--
-- "People are not getting Lightning: p95 wait 65683 ms over 12 hands." One
-- person made that number. They folded at 21:54:35 UTC, their connection
-- dropped at 21:54:47 and came back at 21:56:49, and they were dealt in 3.8 s
-- later. The matcher rightly does not deal to somebody who is not there, but
-- waited_ms runs from the last hand, so the whole absence read as our delay:
-- 137 s. From 16:00 to 22:15 UTC on December 24 every wait over 50 s, outside
-- the scheduled breaks, was a person's own disconnect.
--
-- fn_cash_lightning_experience_rollup already takes our own scheduled break off
-- a wait (20261223001325). It now also takes off the time the person was
-- disconnected, read from the player_disconnected and player_reconnected events
-- the engine records. Overlapping time is taken off once.
--
-- WHAT IT CHANGES, recomputed read-only from production at 22:21 UTC: the
-- alert at 21:58 would have read 10955 ms, not 65683, and still fired, just over
-- the 10000 limit; by 22:19 the reading is 6828 ms where the old one is 96421,
-- so the alert closes instead of standing on a wait nobody was there for.
--
-- STILL COUNTED: every second the person was connected, before the drop and
-- after the return. No threshold moves and the recorded waited_ms is unchanged.
-- The waits of 10 to 15 s that raised the day's other person_experience alerts
-- have no disconnect in them and still count. If our own servers drop everybody
-- at once, the session and engine alarms report it; this reading never could.
--
-- SHAPE: one new read-only helper, one function edited by anchored replacement,
-- pinned to production's text (read 2026-12-24 22:20 UTC). No table, index,
-- trigger, job or chip is touched. The helper runs only for a wait over 10 s
-- and for sessions of the last hour, on the (game_id, at) index.
--
-- UNDO: put the two fn_cash_lightning_stoppage_ms calls back, drop the helper.
--
-- Native proof: scripts/ci/test-three-monitors-postgres.py.

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

CREATE FUNCTION public.fn_cash_lightning_excused_ms(p_game uuid, p_player uuid, p_from timestamp with time zone, p_to timestamp with time zone)
 RETURNS numeric
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  -- Our breaks inside the wait, plus the person's absences less any break
  -- inside them, so shared time is taken off once. An absence that began up to
  -- ten minutes before the wait is found too.
  WITH ev AS (
    SELECT e.kind,
           coalesce((e.payload ->> 'at')::timestamptz, e.at) AS at
      FROM public.cash_cluster_events e
     WHERE e.game_id = p_game
       AND e.at >= p_from - interval '10 minutes' AND e.at <= p_to + interval '1 minute'
       AND e.kind IN ('player_disconnected', 'player_reconnected')
       AND e.payload -> 'players' @> jsonb_build_array(jsonb_build_object('player_id', p_player))
  ), gone AS (
    SELECT unnest(range_agg(tstzrange(greatest(d.at, p_from), least(coalesce(b.at, p_to), p_to)))) AS span
      FROM ev d
      LEFT JOIN LATERAL (
        SELECT min(r.at) AS at FROM ev r WHERE r.kind = 'player_reconnected' AND r.at >= d.at
      ) b ON true
     WHERE d.kind = 'player_disconnected'
       AND d.at < p_to AND coalesce(b.at, p_to) > p_from AND p_from < p_to
  )
  SELECT public.fn_cash_lightning_stoppage_ms(p_from, p_to)
         + coalesce(sum(extract(epoch FROM upper(g.span) - lower(g.span)) * 1000
                        - public.fn_cash_lightning_stoppage_ms(lower(g.span), upper(g.span))), 0)::numeric
    FROM gone g;
$function$;
REVOKE ALL ON FUNCTION public.fn_cash_lightning_excused_ms(uuid, uuid, timestamp with time zone, timestamp with time zone) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_lightning_excused_ms(uuid, uuid, timestamp with time zone, timestamp with time zone) TO service_role;
COMMENT ON FUNCTION public.fn_cash_lightning_excused_ms(uuid, uuid, timestamp with time zone, timestamp with time zone) IS
  'Milliseconds of one person''s Lightning wait that were not the game keeping them waiting: a scheduled break (fn_cash_lightning_stoppage_ms) or their own disconnect (20261224222043). Reporting only.';

DO $edit$
DECLARE
  c_sig CONSTANT regprocedure := 'public.fn_cash_lightning_experience_rollup(integer)'::regprocedure;
  e record;
  v_def text := pg_get_functiondef(c_sig);
BEGIN
  IF md5(v_def) IS DISTINCT FROM '1d347939589863d994f85431c2923039' THEN
    RAISE EXCEPTION 'lightning_wait_predecessor_changed' USING ERRCODE = '55000';
  END IF;
  FOR e IN
    SELECT * FROM (VALUES
      ('- public.fn_cash_lightning_stoppage_ms(ps.entered_at, u.until_at) AS first_ms',
       '- public.fn_cash_lightning_excused_ms(ps.game_id, ps.player_id, ps.entered_at, u.until_at) AS first_ms'),
      ('THEN ph.waited_ms - public.fn_cash_lightning_stoppage_ms(',
       'THEN ph.waited_ms - public.fn_cash_lightning_excused_ms(ph.game_id, ph.player_id,'),
      ('-- OUR OWN BREAK IS NOT A WAIT (20261223001325): fn_cash_lightning_stoppage_ms.',
       '-- OUR OWN BREAK IS NOT A WAIT (20261223001325, fn_cash_lightning_stoppage_ms), AND' || chr(10)
       || '      -- NEITHER IS THE PERSON''S OWN DISCONNECT (20261224222043).')
    ) AS v(old, new)
  LOOP
    IF length(v_def) - length(replace(v_def, e.old, '')) <> length(e.old) THEN
      RAISE EXCEPTION 'lightning_wait_anchor_changed: %', e.old USING ERRCODE = '55000';
    END IF;
    v_def := replace(v_def, e.old, e.new);
  END LOOP;
  EXECUTE v_def;
END
$edit$;

-- What this leaves installed, for the next migration that pins it.
DO $post$
BEGIN
  IF md5(pg_get_functiondef('public.fn_cash_lightning_experience_rollup(integer)'::regprocedure))
       IS DISTINCT FROM 'c5f0509e4499a9b2c172e04072f03af5' THEN
    RAISE EXCEPTION 'lightning_wait_postimage_changed' USING ERRCODE = '55000';
  END IF;
END
$post$;

-- Both functions run once before COMMIT, and are undone.
-- @probe-for: public.fn_cash_lightning_excused_ms
DO $probe$
BEGIN
  IF public.fn_cash_lightning_excused_ms(gen_random_uuid(), gen_random_uuid(), '2000-01-01 00:00+00', '2000-01-01 01:00+00') <> 0 THEN
    RAISE EXCEPTION 'probe expected nothing to excuse in 2000';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_cash_lightning_experience_rollup
DO $probe$
BEGIN
  PERFORM public.fn_cash_lightning_experience_rollup(1);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
