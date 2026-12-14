-- Maintenance admission waits up to 250 ms for the global writer lane instead of starving.
-- 2026-12-13 22:00 Chicago cutover missed: 18 non-queueing tries over 90 s all lost to overlapping shared holders.
-- A bounded queued exclusive request stops new shared entries for at most 250 ms; every shared taker waits at least 1 s.
-- Retention reservation, reentrancy, refusal message, permissions and the 32 s budget are unchanged.
-- @live-proof: EXISTS(SELECT 1 FROM pg_proc p WHERE p.oid=to_regprocedure('smarter_private.maintenance_write_admission()') AND md5(pg_get_functiondef(p.oid))='0b5c383cb511c5193850ab091a091749' AND p.proowner='postgres'::regrole AND NOT p.prosecdef AND p.proacl::text='{postgres=X/postgres}' AND p.proconfig=ARRAY['search_path=pg_catalog','lock_timeout=32s'])
BEGIN;
SET LOCAL lock_timeout='1s';
SET LOCAL statement_timeout='5s';
DO $pre$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_proc p WHERE p.oid=to_regprocedure('smarter_private.maintenance_write_admission()') AND md5(pg_get_functiondef(p.oid))='ba625775863dfd24847449c2bdeddf1b' AND p.proowner='postgres'::regrole AND NOT p.prosecdef AND p.proacl::text='{postgres=X/postgres}' AND p.proconfig=ARRAY['search_path=pg_catalog','lock_timeout=32s']) THEN
  RAISE EXCEPTION 'MAINTENANCE_WRITE_ADMISSION_PREIMAGE_CHANGED';
 END IF;
END $pre$;
CREATE OR REPLACE FUNCTION smarter_private.maintenance_write_admission()
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog'
 SET lock_timeout TO '32s'
AS $function$
DECLARE
 v_deadline timestamptz := clock_timestamp()+interval '32 seconds';
 v_remaining_ms integer;
BEGIN
 -- A thaw or already-admitted writer may invoke a nested maintenance door.
 -- Never invert its held global lane against a reservation waiting for it.
 IF EXISTS(SELECT 1 FROM pg_catalog.pg_locks
            WHERE pid=pg_catalog.pg_backend_pid() AND locktype='advisory'
              AND classid=530090 AND objid=1 AND objsubid=2
              AND mode='ExclusiveLock' AND granted) THEN RETURN; END IF;
 -- Reserve only retention's lane. Ordinary hand continuations do not use it.
 PERFORM smarter_private.certification_retention_admission();
 v_remaining_ms := floor(extract(epoch FROM (v_deadline-clock_timestamp()))*1000)::integer;
 IF v_remaining_ms<1 THEN
  RAISE EXCEPTION 'MAINTENANCE_WRITE_ADMISSION_BUDGET_EXHAUSTED' USING ERRCODE='55P03';
 END IF;
 IF pg_catalog.pg_try_advisory_xact_lock(530090,1) THEN RETURN; END IF;
 -- A pure try starves while shared entries overlap (2026-12-13 22:00 Chicago:
 -- 18 tries in 90 s, every one lost). A queued exclusive request makes new
 -- shared entries wait behind it, so the entries already inside drain. The
 -- wait is capped at 250 ms; no shared taker of this lane waits less than
 -- 1 s for it, so none is refused, and the function's own SET clause
 -- restores the caller's lock_timeout on exit. Bounded persistence handling
 -- still retries the same refusal message.
 PERFORM pg_catalog.set_config('lock_timeout',least(250,v_remaining_ms)::text||'ms',true);
 BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(530090,1);
 EXCEPTION WHEN lock_not_available THEN
  RAISE EXCEPTION 'maintenance writer lane lock_not_available' USING ERRCODE='55P03';
 END;
END $function$;
REVOKE ALL ON FUNCTION smarter_private.maintenance_write_admission() FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
