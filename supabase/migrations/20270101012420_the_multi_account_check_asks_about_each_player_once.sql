-- THE MULTI-ACCOUNT CHECK ASKS ABOUT EACH PLAYER ONCE (2027-01-01, alerts 455851 to 462488).
--
-- WHAT BROKE. /cron/anti-cheat-multi-account runs every half hour and has an 18
-- second limit in the database. It failed six times in the ten days to December 31
-- and was getting slower: 4.9 s a call on December 23, about 10 s on December 31,
-- and 17.0 s at 02Z that day.
--
-- WHY. detect_multi_account_v3 makes a list of distinct players, then asks
-- fn_anti_cheat_never_flag about each. PostgreSQL moved that question below the
-- list, where it ran once for every sighting: 11,354 times for 3,157 players on
-- January 1. The cost grew with every sighting recorded.
--
-- WHAT CHANGES. The list is made first (MATERIALIZED), so the question is asked
-- once a player. Nothing else in the function changes, and nor do its limit, its
-- grants or its result.
--
-- PROOF, read-only on production at 01:24Z, a temporary copy beside the installed
-- function over the same 14 days: 35 rows from each, no difference. Installed 6.81 s
-- and new 1.96 s; in the other order, new 2.02 s and installed 3.46 s.
--
-- Regression: tests/unit/theMultiAccountCheckAsksAboutEachPlayerOnce.pg.test.ts.
--
-- @replaces-md5: public.detect_multi_account_v3(timestamp with time zone,timestamp with time zone)=6379f10332f0167b237c98414570826f
-- @live-proof: md5(pg_get_functiondef('public.detect_multi_account_v3(timestamptz,timestamptz)'::regprocedure)) = '24853af32950cc4ec168fcb14707d7a2'

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $edit_multi_account$
DECLARE
  c_fn constant regprocedure := 'public.detect_multi_account_v3(timestamptz,timestamptz)'::regprocedure;
  v_def text := pg_get_functiondef(c_fn);
  v_acl aclitem[] := (SELECT proacl FROM pg_proc WHERE oid = c_fn);
BEGIN
  IF md5(v_def) <> '6379f10332f0167b237c98414570826f' THEN
    RAISE EXCEPTION 'detect_multi_account_v3 is not the definition this was proved against';
  END IF;
  EXECUTE replace(v_def, '), users AS (', '), users AS MATERIALIZED (');
  IF md5(pg_get_functiondef(c_fn)) <> '24853af32950cc4ec168fcb14707d7a2' THEN
    RAISE EXCEPTION 'detect_multi_account_v3 is not the definition this expected to leave';
  END IF;
  IF (SELECT proacl FROM pg_proc WHERE oid = c_fn) IS DISTINCT FROM v_acl THEN
    RAISE EXCEPTION 'detect_multi_account_v3 changed who may call it';
  END IF;
END $edit_multi_account$;

COMMIT;
