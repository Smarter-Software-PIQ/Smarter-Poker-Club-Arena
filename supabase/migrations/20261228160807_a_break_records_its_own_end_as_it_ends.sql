-- A BREAK RECORDS ITS OWN END AS IT ENDS (2026-12-28).
--
-- fn_ca_engine_live_minutes leaves declared maintenance out of every "stuck for
-- N minutes" watch. It reads the break row while the break is on, and
-- engine_maintenance_break_log after. The thaw deletes the row in one
-- transaction and the engine writes the log in the next. On 2026-12-28 the row
-- went at 16:05:00.12 UTC and the log came at 16:05:00.206; the bust watch ran
-- at 16:05:00.182, saw neither, read five frozen minutes as play, and paged
-- critical for two satellites whose players were recorded seconds later. It
-- did that after most three-hourly cycles, before and after 20261228023000.
--
-- The delete now leaves the break's start and end behind, in its own
-- transaction, and the reader reads that too. Overlap with the log is merged,
-- as overlapping ranges always were. One row, replaced at each break.
--
-- @live-proof: (SELECT position('smarter_private.engine_last_break' IN pg_get_functiondef('public.fn_ca_engine_live_minutes(timestamptz,timestamptz)'::regprocedure)) > 0)

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE TABLE smarter_private.engine_last_break (
  only_row boolean PRIMARY KEY DEFAULT true CHECK (only_row),
  break_started_at timestamptz NOT NULL,
  break_ended_at timestamptz NOT NULL
);
ALTER TABLE smarter_private.engine_last_break ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON smarter_private.engine_last_break FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON smarter_private.engine_last_break TO service_role;

CREATE FUNCTION smarter_private.fn_engine_break_leaves_its_end()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
BEGIN
  INSERT INTO smarter_private.engine_last_break AS k (break_started_at, break_ended_at)
  VALUES (coalesce(OLD.break_started_at, OLD.announced_at + interval '2 minutes'), clock_timestamp())
  ON CONFLICT (only_row) DO UPDATE
     SET break_started_at = excluded.break_started_at, break_ended_at = excluded.break_ended_at;
  RETURN NULL;
END
$function$;
REVOKE ALL ON FUNCTION smarter_private.fn_engine_break_leaves_its_end() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER zz_break_leaves_its_end
  AFTER DELETE ON public.engine_maintenance_break
  FOR EACH ROW WHEN (OLD.enforce_freeze)
  EXECUTE FUNCTION smarter_private.fn_engine_break_leaves_its_end();

DO $patch$
DECLARE
  v_src text := pg_get_functiondef('public.fn_ca_engine_live_minutes(timestamptz,timestamptz)'::regprocedure);
  v_old text := '       AND b.break_ended_at > b.break_started_at
    UNION ALL
';
  v_new text := '       AND b.break_ended_at > b.break_started_at
    UNION ALL
    /* The break that just ended, before its log row is written (20261228160807). */
    SELECT tstzrange(k.break_started_at, k.break_ended_at, ''[)'')
      FROM smarter_private.engine_last_break k
     WHERE k.break_started_at < p_to
       AND k.break_ended_at > p_from
       AND k.break_ended_at > k.break_started_at
    UNION ALL
';
BEGIN
  IF md5(v_src) IS DISTINCT FROM '0b9c8543e231cde8c13472d1d08856d1' THEN
    RAISE EXCEPTION 'fn_ca_engine_live_minutes changed: re-read before editing' USING ERRCODE = '55000';
  END IF;
  IF (length(v_src) - length(replace(v_src, v_old, ''))) / length(v_old) <> 1 THEN
    RAISE EXCEPTION 'the log branch was not found exactly once' USING ERRCODE = '55000';
  END IF;
  EXECUTE replace(v_src, v_old, v_new);
END
$patch$;

-- @probe-for: public.fn_ca_engine_live_minutes
-- @probe-for: smarter_private.fn_engine_break_leaves_its_end
DO $probe$
DECLARE
  v_far timestamptz := '2031-01-01 00:00+00';
BEGIN
  INSERT INTO smarter_private.engine_last_break (break_started_at, break_ended_at)
  VALUES (v_far, v_far + interval '5 minutes');
  IF public.fn_ca_engine_live_minutes(v_far - interval '2 minutes', v_far + interval '5 minutes') IS DISTINCT FROM 2.0 THEN
    RAISE EXCEPTION 'a break with no log row still counts as play';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $post$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_engine_live_minutes(timestamptz,timestamptz)'::regprocedure))
       IS DISTINCT FROM 'cb15f77e520e022d922917b0cea415df' THEN
    RAISE EXCEPTION 'fn_ca_engine_live_minutes is not the reviewed body' USING ERRCODE = '55000';
  END IF;
END $post$;

COMMIT;
