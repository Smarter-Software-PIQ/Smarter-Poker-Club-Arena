-- 20261231203656_the_stall_watch_reads_a_small_page.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- THE STALL WATCH READS A SMALL PAGE (owner order, Dan, 2026-12-31).
--
-- WHAT WAS TRUE. fn_ca_table_stall_watch_tick runs every ten seconds. Each
-- run averaged 670 to 694 ms from 2026-12-24 on, and the Phase 7 indexes did
-- not move it: the time was the download. It asked the engine for the whole
-- of /metrics, 331 KB, to read eleven families out of it, and the engine
-- built that text on the one thread that deals every hand. The download
-- alone took 648 ms from the database (measured 2026-12-31 20:10 UTC).
--
-- WHAT THIS CHANGES. One statement in the tick: it asks for
-- /metrics/stall-watch, the page with those eleven families and nothing else
-- (server/src/observability/stallWatchExposition.ts), under the same five
-- second limit. An engine from before that page answers 404, and only then
-- does the same run ask for /metrics as before. So this file and the engine
-- release can land in either order, and a rollback of the engine needs
-- nothing here.
--
-- Every other answer keeps its meaning: a 502 or a timeout is still a failed
-- reading, never a reason to try the big page.
--
-- No chips, seats, rosters or tournament rows are read or written. No job,
-- table or grant changes.
--
-- @replaces-md5: public.fn_ca_table_stall_watch_tick(bigint)=c93fe942eb6a38deb1c4092ae18a664a
-- @live-proof: strpos(pg_get_functiondef('public.fn_ca_table_stall_watch_tick(bigint)'::regprocedure), 'https://engine.smarter.poker/metrics/stall-watch') > 0
-- @live-proof: strpos(pg_get_functiondef('public.fn_ca_table_stall_watch_tick(bigint)'::regprocedure), 'SAFETY_NET_COUNTERS_20261231') > 0
-- @probe-exempt: public.fn_ca_table_stall_watch_tick calls the engine over HTTP and is run by its own ten-second job; tests/unit/theStallWatchReadsASmallPage.pg.test.ts installs this file whole and runs it against a new engine, an old one and a failing one

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $patch$
DECLARE
  c_tick constant regprocedure := 'public.fn_ca_table_stall_watch_tick(bigint)'::regprocedure;
  c_old constant text := $o$    SELECT h.status, h.content INTO v_status, v_body FROM extensions.http_get('https://engine.smarter.poker/metrics') h;
$o$;
  c_new constant text := $n$    SELECT h.status, h.content INTO v_status, v_body FROM extensions.http_get('https://engine.smarter.poker/metrics/stall-watch') h;
    -- STALL_WATCH_PAGE_20261231. An engine from before that page answers 404.
    IF v_status = 404 THEN
      SELECT h.status, h.content INTO v_status, v_body FROM extensions.http_get('https://engine.smarter.poker/metrics') h;
    END IF;
$n$;
  v_def text := pg_get_functiondef(c_tick);
  n integer;
BEGIN
  IF md5(v_def) IS DISTINCT FROM 'c93fe942eb6a38deb1c4092ae18a664a' THEN
    RAISE EXCEPTION 'STALL_WATCH_PAGE_20261231: fn_ca_table_stall_watch_tick pre-image drift' USING ERRCODE = '55000';
  END IF;
  n := (length(v_def) - length(replace(v_def, c_old, ''))) / length(c_old);
  IF n <> 1 THEN
    RAISE EXCEPTION 'STALL_WATCH_PAGE_20261231: anchor found % times, expected once', n USING ERRCODE = '55000';
  END IF;
  EXECUTE replace(v_def, c_old, c_new);
  IF md5(pg_get_functiondef(c_tick)) IS DISTINCT FROM '4196163694dc55681104c1b9920c95db' THEN
    RAISE EXCEPTION 'STALL_WATCH_PAGE_20261231: post-image mismatch: %', md5(pg_get_functiondef(c_tick)) USING ERRCODE = '55000';
  END IF;
END
$patch$;

COMMIT;
