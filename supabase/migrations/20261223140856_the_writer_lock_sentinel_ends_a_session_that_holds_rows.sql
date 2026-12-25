-- 20261223140856_the_writer_lock_sentinel_ends_a_session_that_holds_rows.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- THE WRITER LOCK SENTINEL ENDS A SESSION THAT HOLDS ROWS
-- (2026-12-23, alerts 463186, 463187, 463188).
--
-- WHY IT BROKE. At 14:03:21 UTC a direct postgres session (mgmt-api, pid
-- 203314) ran a one-off money DO block. It locked a game's pool, paid a member
-- through fn_diamond_game_pay_chips, and then counted chip_ledger rows with
-- `idempotency_key = k OR idempotency_key LIKE k || ':%'`. That count did not
-- finish. The transaction kept its club and union wallet rows until its own
-- 120 s statement timeout at 14:05:21. Satellite b7b80771 could not pay its
-- qualifiers (union_wallets, 55P03) and dealt no hand from 14:03:39 until the
-- session ended; club joins and account cleanup failed behind the same rows.
--
-- fn_ca_writer_lock_sentinel exists to end such a session within 15 s (DDL
-- policy rule 9). It ran every five seconds throughout and saw nothing: it
-- reads locktype 'relation' in the four table modes, and a row lock is held
-- through the holder's transaction id.
--
-- THE FIX, at that guard: a second kind of holder. A session logged in as
-- postgres, with a transaction id, older than the same 15 s ceiling, that at
-- least one PostgREST request (authenticator: the engine and every player) is
-- waiting on, is ended and recorded like a table holder, with lock_mode
-- 'RowLocks'.
-- Not touched: pg_cron's own jobs, the engine's and Supabase's roles, a
-- session no live request waits on, and every rule for table locks. A
-- protected migration that holds rows live play waits on for over 15 s is
-- ended too, as one holding a table lock already is.
--
-- @replaces-md5: public.fn_ca_writer_lock_sentinel(integer)=fca81b72b4cb719438d397171c0cb420
-- @live-proof: position('RowLocks' IN pg_get_functiondef('public.fn_ca_writer_lock_sentinel(integer)'::regprocedure)) > 0 AND EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'ca-writer-lock-sentinel-5s' AND active)

BEGIN;

SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '10s';

CREATE OR REPLACE FUNCTION public.fn_ca_writer_lock_sentinel(p_max_xact_seconds integer DEFAULT 15)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog', 'pg_temp'
 SET statement_timeout TO '4s'
 SET lock_timeout TO '1s'
AS $function$
DECLARE
  v_max  interval := make_interval(secs => GREATEST(COALESCE(p_max_xact_seconds, 15), 5));
  r      record;
  v_blk  integer;
  v_ok   boolean;
  v_sent text;
  v_n    integer := 0;
BEGIN
  FOR r IN
    WITH table_holders AS (
    SELECT DISTINCT ON (a.pid)
           a.pid, a.usename::text AS usename, a.application_name,
           l.mode, format('%I.%I', n.nspname, c.relname) AS rel,
           now() - a.xact_start AS age, NOT l.granted AS waiting,
           COALESCE(a.state, '') LIKE 'idle in transaction%' AS idle_in_xact,
           left(a.query, 500) AS query
      FROM pg_catalog.pg_locks l
      JOIN pg_catalog.pg_stat_activity a ON a.pid = l.pid
      JOIN pg_catalog.pg_class c ON c.oid = l.relation
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
     WHERE l.locktype = 'relation'
       AND l.mode IN ('ShareLock','ShareRowExclusiveLock','ExclusiveLock','AccessExclusiveLock')
       AND pg_catalog.pg_has_role('postgres', n.nspowner, 'MEMBER')
       AND c.relpersistence = 'p'
       AND a.backend_type = 'client backend'
       AND a.pid <> pg_backend_pid()
       AND a.usename IS DISTINCT FROM 'authenticator'
       AND a.xact_start < now() - v_max
     ORDER BY a.pid, (NOT l.granted) DESC, l.mode DESC
    )
    SELECT * FROM table_holders
    UNION ALL
    -- A session that has written, or read FOR UPDATE, holds its rows through
    -- its own transaction id: pg_locks never lists a row by its table.
    SELECT a.pid, a.usename::text, a.application_name, 'RowLocks', 'rows it wrote or locked',
           now() - a.xact_start, false,
           COALESCE(a.state, '') LIKE 'idle in transaction%',
           left(a.query, 500)
      FROM pg_catalog.pg_stat_activity a
     WHERE a.backend_xid IS NOT NULL
       AND a.backend_type = 'client backend'
       AND a.pid <> pg_backend_pid()
       AND a.usename = 'postgres'
       AND a.application_name IS DISTINCT FROM 'pg_cron'
       AND a.xact_start < now() - v_max
       AND NOT EXISTS (SELECT 1 FROM table_holders t WHERE t.pid = a.pid)
  LOOP
    SELECT count(*) INTO v_blk
      FROM pg_catalog.pg_stat_activity b
     WHERE b.wait_event_type = 'Lock'
       AND b.pid <> r.pid
       AND (r.mode <> 'RowLocks' OR b.usename = 'authenticator')
       AND r.pid = ANY (pg_catalog.pg_blocking_pids(b.pid));

    CONTINUE WHEN NOT r.waiting AND v_blk = 0;

    -- A cancel only reaches a running statement. A holder that is idle in
    -- transaction keeps its lock through any number of cancels, so it is
    -- terminated; its transaction rolls back either way.
    v_sent := CASE WHEN r.idle_in_xact AND NOT r.waiting THEN 'terminated' ELSE 'cancelled' END;
    BEGIN
      IF v_sent = 'terminated' THEN
        v_ok := pg_catalog.pg_terminate_backend(r.pid);
      ELSE
        v_ok := pg_catalog.pg_cancel_backend(r.pid);
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_ok := false;
    END;

    INSERT INTO public.ca_writer_lock_sentinel_cancels
      (pid, usename, application_name, lock_mode, relation, xact_age, waiting, blocked, cancelled, query)
    VALUES (r.pid, r.usename, r.application_name, r.mode, r.rel, r.age, r.waiting, v_blk, COALESCE(v_ok, false),
            CASE WHEN v_sent = 'terminated' THEN '[terminated: idle in transaction] ' ELSE '' END || r.query);

    INSERT INTO public.financial_alerts (severity, source, message, context)
    VALUES ('warning', 'fn_ca_writer_lock_sentinel',
            format('A %s session (pid %s, %s, transaction open %s) was %s for %s on %s while %s live request(s) waited behind it. '
                   || CASE WHEN r.mode = 'RowLocks'
                           THEN 'A direct session may not hold rows that live play needs: read first, then write in one short transaction with a short statement_timeout.'
                           ELSE 'A migration may not hold the live tables: apply it again outside the :50-:03 break, after its lock can be taken in one short try.' END,
                   COALESCE(NULLIF(r.application_name, ''), 'database'), r.pid, COALESCE(r.usename, '?'),
                   date_trunc('second', r.age),
                   CASE WHEN COALESCE(v_ok, false) THEN v_sent ELSE 'NOT ' || v_sent || ' (signal refused)' END,
                   CASE WHEN r.waiting THEN 'queueing ' ELSE 'holding ' END || r.mode, r.rel, v_blk),
            jsonb_build_object('pid', r.pid, 'usename', r.usename, 'application_name', r.application_name,
                               'lock_mode', r.mode, 'relation', r.rel, 'xact_age_s', extract(epoch FROM r.age)::int,
                               'waiting', r.waiting, 'blocked', v_blk, 'cancelled', COALESCE(v_ok, false),
                               'signal', v_sent));
    v_n := v_n + 1;
  END LOOP;

  RETURN jsonb_build_object('ok', true, 'checked_at', now(), 'cancelled', v_n);
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_writer_lock_sentinel(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_writer_lock_sentinel(integer) TO service_role;

-- Post-image: the body this file installed is the every-schema body.
DO $postimage$
DECLARE
  v_def text := pg_get_functiondef('public.fn_ca_writer_lock_sentinel(integer)'::regprocedure);
BEGIN
  IF position($$n.nspname = 'public'$$ IN v_def) > 0
     OR position($$pg_catalog.pg_has_role('postgres', n.nspowner, 'MEMBER')$$ IN v_def) = 0
     OR position('pg_catalog.pg_terminate_backend(r.pid)' IN v_def) = 0 THEN
    RAISE EXCEPTION 'public.fn_ca_writer_lock_sentinel is not the every-schema body' USING ERRCODE = '55000';
  END IF;
END
$postimage$;

-- The new body runs once before COMMIT, exactly as the 5 s job runs it. Its
-- record and alert rows are undone with the subtransaction.
-- @probe-for: public.fn_ca_writer_lock_sentinel
DO $probe$
BEGIN
  PERFORM public.fn_ca_writer_lock_sentinel(15);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
