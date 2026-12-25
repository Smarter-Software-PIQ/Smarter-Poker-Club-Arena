-- 20261224151102_a_bulk_history_read_gives_way_when_the_disk_is_starved.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- A BULK HISTORY READ GIVES WAY WHEN THE DISK IS STARVED
-- (2026-12-24, alerts 463633 to 463638, 463640 and 463648).
--
-- WHY IT BROKE. From 14:44 to 14:52 UTC several direct postgres sessions
-- (through the pooler) read hand_history (49 GB) for analysis at once. Each had
-- raised its own statement_timeout to 170-300 s over the role's 2 minutes. Two
-- single statements ran 218 s and 183 s and read 5.3 and 7.1 GB. The disk went
-- to 6,136 of its 6,000 provisioned IOPS and the CPU spent 54% of its time
-- waiting for it. In those minutes a tournament add-on purchase averaged 1.7 s
-- (about 0.15 s is usual) and four Horses missed theirs, a satellite dealt no
-- hand for 189 s, and scheduled jobs failed to start. 66 of the 1,390
-- five-minute readings of the previous five days breached the same limits; the
-- alerts raised for them name hand_history reads of this kind.
--
-- A role's statement_timeout cannot hold this: any session may raise its own.
--
-- THE FIX. smarter_private.fn_ca_bulk_read_gives_way(20) runs every ten
-- seconds. While the disk is starved it cancels a direct session's read of
-- hand_history or ca_horse_decision_records once that statement has run for 20
-- seconds. Starved means either:
--   * at least 5 OTHER active backends are waiting on a table read right now
--     (sampled 60 times in ordinary play on 2026-12-24: 0, 1 or 2; the 14:51
--     alert counted 12), or
--   * the newest disk reading, under 11 minutes old, breached its limits.
-- With a healthy disk nothing is cancelled, however long it runs.
--
-- Never touched: players, the engine and every PostgREST request
-- (authenticator), pg_cron's jobs, any session that has written (it has a
-- transaction id), any session holding more than a plain read lock on those
-- tables (CREATE INDEX CONCURRENTLY, ANALYZE, a migration), and COPY (pg_dump
-- and the Backup copy). Only a read is cancelled, so nothing is lost but the
-- read. Each cancel is recorded in smarter_private.bulk_read_cancels, kept for
-- 35 days. fn_ca_db_disk_wait_watch still raises the alert if the disk
-- saturates anyway.
--
-- periodic-work: a limit, not compensation. It moves no money and retries, repairs or backfills nothing. A read that is too long can only be noticed while it is running, so something has to look on a clock; the writer lock sentinel does the same for locks.
--
-- UNDO: SELECT cron.unschedule('ca-bulk-read-gives-way-10s');
--
-- @live-proof: to_regprocedure('smarter_private.fn_ca_bulk_read_gives_way(integer)') IS NOT NULL AND to_regclass('smarter_private.bulk_read_cancels') IS NOT NULL AND EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'ca-bulk-read-gives-way-10s' AND active AND schedule = '10 seconds')

BEGIN;

SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '10s';

CREATE TABLE IF NOT EXISTS smarter_private.bulk_read_cancels (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  cancelled_at     timestamptz NOT NULL DEFAULT now(),
  pid              integer     NOT NULL,
  usename          text,
  application_name text,
  relation         text        NOT NULL,
  ran_for          interval    NOT NULL,
  read_waiters     integer     NOT NULL,
  disk_breaching   boolean     NOT NULL,
  cancelled        boolean     NOT NULL,
  query            text
);
ALTER TABLE smarter_private.bulk_read_cancels ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON smarter_private.bulk_read_cancels FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON smarter_private.bulk_read_cancels TO service_role;

CREATE OR REPLACE FUNCTION smarter_private.fn_ca_bulk_read_gives_way(p_max_seconds integer DEFAULT 20)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
 SET statement_timeout TO '4s'
 SET lock_timeout TO '1s'
AS $function$
DECLARE
  c_waiters  constant integer  := 5;                      -- other backends waiting on a table read
  c_tick_age constant interval := interval '11 minutes';  -- two 5 minute readings
  c_keep     constant interval := interval '35 days';
  v_max      interval := make_interval(secs => GREATEST(COALESCE(p_max_seconds, 20), 5));
  v_history  oid[] := ARRAY[to_regclass('public.hand_history')::oid,
                            to_regclass('public.ca_horse_decision_records')::oid];
  v_readers  integer[];
  v_waiters  integer;
  v_breach   boolean;
  v_ok       boolean;
  v_n        integer := 0;
  r          record;
BEGIN
  -- Direct sessions whose running statement only reads the hand history.
  SELECT COALESCE(array_agg(a.pid), '{}') INTO v_readers
    FROM pg_stat_activity a
   WHERE a.backend_type = 'client backend'
     AND a.state = 'active'
     AND a.pid <> pg_backend_pid()
     AND a.usename IN ('postgres', 'supabase_read_only_user')
     AND a.application_name IS DISTINCT FROM 'pg_cron'
     AND a.backend_xid IS NULL
     AND a.query !~* '^\s*copy\s'
     AND EXISTS (SELECT 1 FROM pg_locks l
                  WHERE l.pid = a.pid AND l.locktype = 'relation' AND l.granted
                    AND l.relation = ANY (v_history))
     AND NOT EXISTS (SELECT 1 FROM pg_locks l
                      WHERE l.pid = a.pid AND l.locktype = 'relation'
                        AND l.relation = ANY (v_history)
                        AND l.mode <> 'AccessShareLock');

  IF NOT EXISTS (SELECT 1 FROM pg_stat_activity a
                  WHERE a.pid = ANY (v_readers) AND a.query_start < clock_timestamp() - v_max) THEN
    RETURN jsonb_build_object('ok', true, 'readers', cardinality(v_readers), 'cancelled', 0);
  END IF;

  -- The readers' own waits, and their parallel workers', are not live play's.
  SELECT count(*) INTO v_waiters
    FROM pg_stat_activity a
   WHERE a.state = 'active'
     AND a.wait_event_type = 'IO' AND a.wait_event LIKE 'DataFile%'
     AND a.pid <> ALL (v_readers)
     AND (a.leader_pid IS NULL OR a.leader_pid <> ALL (v_readers));

  SELECT t.breaching INTO v_breach
    FROM smarter_private.db_disk_wait_ticks t
   WHERE t.sampled_at > now() - c_tick_age
   ORDER BY t.sampled_at DESC LIMIT 1;
  v_breach := COALESCE(v_breach, false);

  IF v_waiters < c_waiters AND NOT v_breach THEN
    RETURN jsonb_build_object('ok', true, 'readers', cardinality(v_readers), 'cancelled', 0,
                              'read_waiters', v_waiters, 'disk_breaching', v_breach);
  END IF;

  FOR r IN
    SELECT a.pid, a.usename::text AS usename, a.application_name,
           clock_timestamp() - a.query_start AS ran_for, left(a.query, 500) AS query,
           (SELECT string_agg(DISTINCT l.relation::regclass::text, ', ') FROM pg_locks l
             WHERE l.pid = a.pid AND l.locktype = 'relation' AND l.relation = ANY (v_history)) AS rel
      FROM pg_stat_activity a
     WHERE a.pid = ANY (v_readers)
       AND a.query_start < clock_timestamp() - v_max
  LOOP
    BEGIN
      v_ok := pg_cancel_backend(r.pid);
    EXCEPTION WHEN OTHERS THEN
      v_ok := false;
    END;
    INSERT INTO smarter_private.bulk_read_cancels
      (pid, usename, application_name, relation, ran_for, read_waiters, disk_breaching, cancelled, query)
    VALUES (r.pid, r.usename, r.application_name, COALESCE(r.rel, 'hand history'), r.ran_for,
            v_waiters, v_breach, COALESCE(v_ok, false), r.query);
    IF v_ok THEN v_n := v_n + 1; END IF;
  END LOOP;

  DELETE FROM smarter_private.bulk_read_cancels WHERE cancelled_at < now() - c_keep;

  RETURN jsonb_build_object('ok', true, 'readers', cardinality(v_readers), 'cancelled', v_n,
                            'read_waiters', v_waiters, 'disk_breaching', v_breach);
END;
$function$;

REVOKE ALL ON FUNCTION smarter_private.fn_ca_bulk_read_gives_way(integer) FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION smarter_private.fn_ca_bulk_read_gives_way(integer) IS
  'While the disk is starved, cancels a direct session''s read of hand_history or ca_horse_decision_records that has run past the limit (20 s). Players, the engine, cron, writers and pg_dump are never touched. Read in short slices by created_at.';

SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = 'ca-bulk-read-gives-way-10s';
SELECT cron.schedule('ca-bulk-read-gives-way-10s', '10 seconds', 'SELECT smarter_private.fn_ca_bulk_read_gives_way(20)');

-- The body runs once before COMMIT, exactly as the job runs it. Its record is
-- undone with the subtransaction.
-- @probe-for: smarter_private.fn_ca_bulk_read_gives_way
DO $probe$
DECLARE v jsonb;
BEGIN
  v := smarter_private.fn_ca_bulk_read_gives_way(20);
  IF (v->>'ok')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION 'the bulk read guard did not answer: %', v USING ERRCODE = '55000';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
