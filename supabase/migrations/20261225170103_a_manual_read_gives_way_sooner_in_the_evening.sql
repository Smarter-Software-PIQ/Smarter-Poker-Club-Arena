-- 20261225170103_a_manual_read_gives_way_sooner_in_the_evening.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- A MANUAL READ GIVES WAY SOONER IN THE EVENING (2026-12-25)
--
-- WHY IT WAS NOT ENOUGH. 20261224151102 ends a direct session's read of the hand
-- history after 20 seconds, and only while the disk is starved. Two gaps:
--   * Reads under 20 s passed. Two seen during a stall at 1:10 PM Chicago on
--     December 24 had run 14 s and 17 s.
--   * Two relations were guarded. In the evening of December 23 (7:45 to 10:30 PM
--     Chicago) production logged 39 direct statements of 10 s or more. At least
--     17 read a relation named below, for up to 97 s: ca_hand_facts (63 GB),
--     lightning_hand (5.8 GB, 18 to 24 s a scan), tournament_participant_funding_receipts.
-- The disk reading cannot cover the evening alone: it is taken every five
-- minutes and passed its limit once that evening, at 10:08 PM.
--
-- THE FIX, in the same function and the same job. A statement whose own text
-- reads one of the seven relations below gets 5 seconds instead of 20:
--   * always between 7:45 and 10:30 PM Chicago, and
--   * at any hour while the disk is starved (the two signals are unchanged).
-- The job looks every ten seconds, so such a read ends 5 to 15 seconds after it
-- started. Outside the evening, with a healthy disk, nothing is cancelled.
-- The earlier rule stays for a read that does not name the relation (inside a
-- function, a cursor fetch): 20 seconds, hand_history and
-- ca_horse_decision_records only, starved disk only.
--
-- NEVER CANCELLED, as before: the engine, players and every PostgREST request
-- (other roles), Supabase's own roles, pg_cron, a session that has a
-- transaction id, COPY (the Backup export). New here: a session holding more
-- than a plain read lock on ANY relation, so an UPDATE that has not reached its
-- first row is safe too; a text that starts any statement with a writing verb,
-- DO or CALL; the two migration installers by name; and a schema dump. pg_dump
-- keeps a read lock on every table while it reads the catalog, so under the
-- first rule a catalog query of over 20 s on a starved disk would have been
-- cancelled, and with it the Backup export or a CI migration rehearsal.
--
-- WHAT THE READER IS TOLD. PostgreSQL gives a cancelled statement one fixed
-- error, "canceling statement due to user request"; no other session can change
-- it. So the reason and the time to try again go in the record, where the
-- reader can fetch them with one short query:
--   SELECT message FROM smarter_private.bulk_read_cancels ORDER BY id DESC LIMIT 3;
--
-- periodic-work: a limit, not compensation, on the job 20261224151102 already schedules. It moves no money and retries, repairs or backfills nothing.
--
-- UNDO: re-create the function from 20261224151102. The columns can stay.
--
-- @replaces-md5: smarter_private.fn_ca_bulk_read_gives_way(integer)=d9ed39e587d77f4556c6e5d51c59235b
-- @live-proof: to_regprocedure('smarter_private.fn_ca_evening_play(timestamptz)') IS NOT NULL AND EXISTS (SELECT 1 FROM pg_proc WHERE oid = to_regprocedure('smarter_private.fn_ca_bulk_read_gives_way(integer)') AND prosrc LIKE '%fn_ca_evening_play%')

BEGIN;

SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '10s';

ALTER TABLE smarter_private.bulk_read_cancels
  ADD COLUMN IF NOT EXISTS reason      text,
  ADD COLUMN IF NOT EXISTS retry_after timestamptz,
  ADD COLUMN IF NOT EXISTS message     text;

CREATE OR REPLACE FUNCTION smarter_private.fn_ca_evening_play(p_at timestamptz)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT (p_at AT TIME ZONE 'America/Chicago')::time >= time '19:45'
     AND (p_at AT TIME ZONE 'America/Chicago')::time <  time '22:30'
$function$;

REVOKE ALL ON FUNCTION smarter_private.fn_ca_evening_play(timestamptz) FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION smarter_private.fn_ca_evening_play(timestamptz) IS
  'True from 7:45 PM up to 10:30 PM Chicago, when a manual read of a large hand relation gets 5 seconds.';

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
  c_dump     constant integer  := 200;                    -- relations one session holds; pg_dump locks every table
  c_named    constant interval := interval '5 seconds';   -- a statement that names the relation itself
  c_names    constant text := '\m(hand_history|ca_horse_decision_records|ca_hand_facts|lightning_hand|lightning_hand_player|horse_hand_reviews|tournament_participant_funding_receipts)\M';
  c_writes   constant text := '(^|;)\s*(insert|update|delete|merge|create|alter|drop|truncate|call|do|lock|vacuum|analyze|reindex|cluster|refresh|grant|revoke|comment)\M|\(\s*(insert\s+into|update|delete\s+from|merge\s+into)\M';
  v_max      interval := make_interval(secs => GREATEST(COALESCE(p_max_seconds, 20), 5));
  v_history  oid[] := ARRAY[to_regclass('public.hand_history')::oid,
                            to_regclass('public.ca_horse_decision_records')::oid];
  v_large    oid[] := v_history || ARRAY[to_regclass('public.ca_hand_facts')::oid,
                            to_regclass('public.lightning_hand')::oid,
                            to_regclass('public.lightning_hand_player')::oid,
                            to_regclass('public.horse_hand_reviews')::oid,
                            to_regclass('public.tournament_participant_funding_receipts')::oid];
  v_evening  boolean := smarter_private.fn_ca_evening_play(clock_timestamp());
  v_readers  integer[];
  v_named    integer[];
  v_waiters  integer;
  v_breach   boolean;
  v_starved  boolean;
  v_reason   text;
  v_retry    timestamptz;
  v_ok       boolean;
  v_n        integer := 0;
  r          record;
BEGIN
  -- Direct sessions whose running statement only reads. v_named: the statement's
  -- own text (comments removed) reads one of the large relations. The other
  -- readers hold a read lock on the hand history without naming it.
  SELECT COALESCE(array_agg(s.pid), '{}'), COALESCE(array_agg(s.pid) FILTER (WHERE s.named), '{}')
    INTO v_readers, v_named
    FROM (SELECT a.pid,
                 t.txt ~* c_names AS named
            FROM pg_stat_activity a
           CROSS JOIN LATERAL (SELECT regexp_replace(regexp_replace(a.query, '/\*.*?\*/', ' ', 'g'), '--[^\n]*', ' ', 'g') AS txt) t
           WHERE a.backend_type = 'client backend'
             AND a.state = 'active'
             AND a.pid <> pg_backend_pid()
             AND a.usename IN ('postgres', 'supabase_read_only_user')
             AND a.application_name IS DISTINCT FROM 'pg_cron'
             AND COALESCE(a.application_name, '') NOT IN ('apply-recorded-migration', 'install-window-migrations')
             AND a.backend_xid IS NULL
             AND a.query !~* '^\s*copy\s' AND t.txt !~* '(^|;)\s*copy\M'
             AND t.txt !~* c_writes
             AND EXISTS (SELECT 1 FROM pg_locks l
                          WHERE l.pid = a.pid AND l.locktype = 'relation' AND l.granted
                            AND l.relation = ANY (v_large))
             AND NOT EXISTS (SELECT 1 FROM pg_locks l
                              WHERE l.pid = a.pid AND l.locktype = 'relation'
                                AND l.mode <> 'AccessShareLock')
             AND (SELECT count(*) FROM pg_locks l
                   WHERE l.pid = a.pid AND l.locktype = 'relation') < c_dump) s
   WHERE s.named
      OR EXISTS (SELECT 1 FROM pg_locks l
                  WHERE l.pid = s.pid AND l.locktype = 'relation' AND l.granted
                    AND l.relation = ANY (v_history));

  IF NOT EXISTS (SELECT 1 FROM pg_stat_activity a
                  WHERE a.pid = ANY (v_readers)
                    AND a.query_start < clock_timestamp()
                        - CASE WHEN a.pid = ANY (v_named) THEN c_named ELSE v_max END) THEN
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
  v_starved := v_waiters >= c_waiters OR v_breach;

  IF NOT v_starved AND NOT v_evening THEN
    RETURN jsonb_build_object('ok', true, 'readers', cardinality(v_readers), 'cancelled', 0,
                              'read_waiters', v_waiters, 'disk_breaching', v_breach, 'evening', v_evening);
  END IF;

  IF v_evening THEN
    v_reason := 'evening';
    v_retry := ((clock_timestamp() AT TIME ZONE 'America/Chicago')::date + time '22:30') AT TIME ZONE 'America/Chicago';
  ELSE
    v_reason := 'disk_starved';
    v_retry := clock_timestamp() + interval '15 minutes';
  END IF;

  FOR r IN
    SELECT a.pid, a.usename::text AS usename, a.application_name, a.pid = ANY (v_named) AS named,
           clock_timestamp() - a.query_start AS ran_for, left(a.query, 500) AS query,
           (SELECT string_agg(DISTINCT l.relation::regclass::text, ', ') FROM pg_locks l
             WHERE l.pid = a.pid AND l.locktype = 'relation' AND l.relation = ANY (v_large)) AS rel
      FROM pg_stat_activity a
     WHERE a.pid = ANY (v_readers)
       AND (v_starved OR a.pid = ANY (v_named))
       AND a.query_start < clock_timestamp()
           - CASE WHEN a.pid = ANY (v_named) THEN c_named ELSE v_max END
  LOOP
    BEGIN
      v_ok := pg_cancel_backend(r.pid);
    EXCEPTION WHEN OTHERS THEN
      v_ok := false;
    END;
    INSERT INTO smarter_private.bulk_read_cancels
      (pid, usename, application_name, relation, ran_for, read_waiters, disk_breaching, cancelled, query,
       reason, retry_after, message)
    VALUES (r.pid, r.usename, r.application_name, COALESCE(r.rel, 'hand history'), r.ran_for,
            v_waiters, v_breach, COALESCE(v_ok, false), r.query,
            v_reason, v_retry,
            format('Your read of %s was cancelled after %s seconds because %s. Only the read ended; nothing was changed. '
                   'Try again after %s Chicago time, one read at a time, in created_at or played_at slices that each finish within %s seconds.',
                   COALESCE(r.rel, 'the hand history'), round(extract(epoch FROM r.ran_for)),
                   CASE v_reason WHEN 'evening'
                     THEN 'manual reads of large hand tables give way to live play from 7:45 to 10:30 PM Chicago time'
                     ELSE 'the database disk is short and live play needs it' END,
                   to_char(v_retry AT TIME ZONE 'America/Chicago', 'FMHH12:MI AM'),
                   CASE WHEN r.named THEN 5 ELSE extract(epoch FROM v_max)::integer END));
    IF v_ok THEN v_n := v_n + 1; END IF;
  END LOOP;

  DELETE FROM smarter_private.bulk_read_cancels WHERE cancelled_at < now() - c_keep;

  RETURN jsonb_build_object('ok', true, 'readers', cardinality(v_readers), 'cancelled', v_n,
                            'read_waiters', v_waiters, 'disk_breaching', v_breach, 'evening', v_evening);
END;
$function$;

REVOKE ALL ON FUNCTION smarter_private.fn_ca_bulk_read_gives_way(integer) FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION smarter_private.fn_ca_bulk_read_gives_way(integer) IS
  'Cancels a direct session''s read of the large hand relations: after 5 s from 7:45 to 10:30 PM Chicago and whenever the disk is starved, if the statement names the relation; after the given limit (20 s) while the disk is starved otherwise. Players, the engine, cron, writers, migrations and COPY are never touched. The reason and retry time are in smarter_private.bulk_read_cancels.message.';

-- Both bodies run once before COMMIT, the guard exactly as the job runs it. Its
-- record is undone with the subtransaction; a cancel it sent is not.
-- @probe-for: smarter_private.fn_ca_bulk_read_gives_way
-- @probe-for: smarter_private.fn_ca_evening_play
DO $probe$
DECLARE v jsonb;
BEGIN
  IF NOT smarter_private.fn_ca_evening_play('2026-12-25 20:00 America/Chicago')
     OR smarter_private.fn_ca_evening_play('2026-12-25 12:00 America/Chicago') THEN
    RAISE EXCEPTION 'the evening window is wrong' USING ERRCODE = '55000';
  END IF;
  v := smarter_private.fn_ca_bulk_read_gives_way(20);
  IF (v->>'ok')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION 'the bulk read guard did not answer: %', v USING ERRCODE = '55000';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
