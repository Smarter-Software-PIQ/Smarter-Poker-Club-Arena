-- 20261231211027_lightning_wait_minimum_pool_default_has_one_owner.sql
-- @replaces-md5: public.fn_lightning_config(uuid)=ea9d523a78c2569a81fa74489b5bd969
-- @live-proof: md5(pg_get_functiondef('public.fn_lightning_config(uuid)'::regprocedure)) = '469680066835b122b7b6c16efbc7a7cc'
--
-- THE LIGHTNING WAIT MINIMUM POOL HAS ONE DEFAULT (2026-12-31, alerts 466700, 466701).
--
-- WHY IT BROKE:
-- The default was written twice. 20261221174128 made fn_lightning_config send
-- alert_latency_wait_min_pool for every game, defaulting to 3 x the table size (18).
-- 20261229191500 then raised the default in fn_lightning_latency_wait_min_pool to
-- 4 x the table size (24), but that default is read only when the key is missing,
-- and the config always sends it. The raise never took effect, so a game with no
-- number of its own (NLH .25/.50 Lightning) was still judged at 18 players.
--
-- MEASURED (one-minute windows with 20 or more waits, the 40 hours to
-- 2026-12-31 21:10Z, idle_to_match p95 over its 5,000 ms ceiling, by pool held):
--   18 held   1,514 of 1,618 windows over (NLH .25/.50: 6 of 7)
--   24 held     342 of   454 windows over
-- At 18 being over the ceiling is the ordinary state, not a regression.
--
-- WHAT CHANGES:
-- fn_lightning_config asks fn_lightning_latency_wait_min_pool for the default
-- instead of holding its own copy. A game's own alert_latency_wait_min_pool still
-- wins (both .50/1 games keep 25, and 0 still judges every pool). No ceiling, no
-- server leg, no matcher rule and no seating rule changes.

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $patch$
DECLARE
  v_fn  constant regprocedure := 'public.fn_lightning_config(uuid)'::regprocedure;
  v_old constant text := $old$'alert_latency_wait_min_pool', 3 * v_size, 0, 1000, true);$old$;
  v_new constant text := $new$'alert_latency_wait_min_pool',
         -- THE DEFAULT HAS ONE OWNER (20261231211027): the rule the alert itself falls back to.
         public.fn_lightning_latency_wait_min_pool(jsonb_build_object('handedness', v_size)), 0, 1000, true);$new$;
  v_src text := pg_get_functiondef(v_fn);
BEGIN
  IF md5(v_src) = '469680066835b122b7b6c16efbc7a7cc' THEN
    RETURN;  -- already installed
  END IF;
  IF md5(v_src) IS DISTINCT FROM 'ea9d523a78c2569a81fa74489b5bd969' THEN
    RAISE EXCEPTION 'fn_lightning_config is not the body this file was written against: %', md5(v_src);
  END IF;
  EXECUTE replace(v_src, v_old, v_new);
  IF md5(pg_get_functiondef(v_fn)) IS DISTINCT FROM '469680066835b122b7b6c16efbc7a7cc' THEN
    RAISE EXCEPTION 'fn_lightning_config did not become the intended body: %', md5(pg_get_functiondef(v_fn));
  END IF;
END
$patch$;

COMMIT;
