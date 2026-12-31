-- A test club's cleanup fences only its own club (alert sweep, 2026-12-31).
--
-- WHY IT BROKE: fn_ca_retire_heads_up_fixture, which the post-deploy heads-up
-- certification calls, passed its CLUB id to smarter_private.cancellation_lane, which
-- reads its argument as an event. An id that is no plain event takes the platform lane,
-- so every hand on every table waited until the whole cleanup committed. Read from the
-- postgres log: 40 sessions waited up to 2.04 s at 02:30:27Z and 26 at 02:28:42Z on
-- December 31, ending in the same 100 ms as the cleanup call. There were nine such
-- pile-ups in the 24 hours to 03:10Z. 20261118171613 moved the functions it calls to the
-- club lane and moved only the pin in this one.
-- WHAT CHANGES: it takes the club lane, as fn_retire_settled_club does. A busy lane still
-- answers CANCELLATION_BARRIER_BUSY, which its caller already retries.
-- WHO HEARS NEXT TIME: rule 10 of the lane doctrine names any function that hands a club
-- to the cancellation lane. CI asks the live catalog on every push that adds a migration,
-- and a red main is recorded in the alert store.
-- @install-volume-ok: the required probe runs the lane doctrine once, and the doctrine's job is to read every function in the catalog; it reads no player table
-- @replaces-md5: public.fn_ca_retire_heads_up_fixture(uuid,text)=c6215d35774bce307e68bbd6b644e0cf
-- @replaces-md5: public.fn_ca_settlement_lane_doctrine()=a126112e3aaac1d293cef2df587dd86f
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_retire_heads_up_fixture(uuid,text)'::regprocedure)) = '5317d7454ec70d954ee78f4db7da5eec' AND position('a_club_never_takes_the_cancellation_lane' in pg_get_functiondef('public.fn_ca_settlement_lane_doctrine()'::regprocedure)) > 0
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $fixture$
DECLARE
  v_def text := pg_get_functiondef('public.fn_ca_retire_heads_up_fixture(uuid,text)'::regprocedure);
  v_old constant text := ' PERFORM smarter_private.cancellation_lane(p_club_id);';
  v_new constant text := $n$ -- 20261231: this work is one club's, so it takes that club's lane. The cancellation
 -- lane reads its argument as an event, and a club id sent it to the platform lane,
 -- which held every hand on every table for the whole cleanup (2.1 s).
 BEGIN
   PERFORM public.fn_ca_lock_settlement_lane_for_club(p_club_id);
 EXCEPTION WHEN lock_not_available THEN
   RAISE EXCEPTION 'CANCELLATION_BARRIER_BUSY' USING ERRCODE='55P03';
 END;$n$;
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_retire_heads_up_fixture(uuid,text)'::regprocedure)) IS DISTINCT FROM 'c6215d35774bce307e68bbd6b644e0cf' THEN
    RAISE EXCEPTION 'pre-image drift on fn_ca_retire_heads_up_fixture(uuid,text)';
  END IF;
  EXECUTE replace(v_def, v_old, v_new);
END $fixture$;

DO $fixture_post$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_retire_heads_up_fixture(uuid,text)'::regprocedure)) IS DISTINCT FROM '5317d7454ec70d954ee78f4db7da5eec' THEN
    RAISE EXCEPTION 'post-image mismatch on fn_ca_retire_heads_up_fixture(uuid,text)';
  END IF;
END $fixture_post$;

DO $doctrine$
DECLARE
  v_def text := pg_get_functiondef('public.fn_ca_settlement_lane_doctrine()'::regprocedure);
  v_old constant text := $o$  RETURN jsonb_build_object(
    'ok', jsonb_array_length(v_violations) = 0,$o$;
  v_new constant text := $n$  -- 10. The cancellation lane is given an event, never a club (20261231). An id
  --     that is no plain event falls back to the platform lane, so a club id
  --     pauses every table while that one club is cleaned up. Work on a club
  --     takes fn_ca_lock_settlement_lane_for_club. Name in pieces.
  SELECT string_agg(p.oid::regprocedure::text, ',' ORDER BY p.oid::regprocedure::text COLLATE "C")
    INTO v_set
    FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname IN ('public', 'smarter_private') AND p.prokind = 'f'
     AND p.prosrc LIKE '%cancellation_' || 'lane(%'
     AND p.prosrc ~* ('cancellation_' || 'lane\s*\(\s*[a-z_.]*club');
  IF v_set IS NOT NULL THEN
    v_violations := v_violations || jsonb_build_object('rule', 'a_club_never_takes_the_cancellation_lane', 'found', v_set);
  END IF;

  RETURN jsonb_build_object(
    'ok', jsonb_array_length(v_violations) = 0,$n$;
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_settlement_lane_doctrine()'::regprocedure)) IS DISTINCT FROM 'a126112e3aaac1d293cef2df587dd86f' THEN
    RAISE EXCEPTION 'pre-image drift on fn_ca_settlement_lane_doctrine()';
  END IF;
  EXECUTE replace(v_def, v_old, v_new);
END $doctrine$;

DO $doctrine_post$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_settlement_lane_doctrine()'::regprocedure)) IS DISTINCT FROM '6dfb551ae4ac7c7f150501a8e961c053' THEN
    RAISE EXCEPTION 'post-image mismatch on fn_ca_settlement_lane_doctrine()';
  END IF;
END $doctrine_post$;

-- @probe-for: public.fn_ca_retire_heads_up_fixture
DO $probe$
BEGIN
  -- A club that does not exist reaches the lane and stops at the club read.
  BEGIN
    PERFORM public.fn_ca_retire_heads_up_fixture(gen_random_uuid(), 'migration probe');
  EXCEPTION WHEN no_data_found THEN NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_settlement_lane_doctrine
DO $probe$
DECLARE v jsonb;
BEGIN
  v := public.fn_ca_settlement_lane_doctrine();
  IF v->'violations' @> '[{"rule":"a_club_never_takes_the_cancellation_lane"}]' THEN
    RAISE EXCEPTION 'the lane doctrine still reports %', v->'violations';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
