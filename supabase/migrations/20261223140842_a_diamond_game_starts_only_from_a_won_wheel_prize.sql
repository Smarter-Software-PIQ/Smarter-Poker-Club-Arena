-- 20261223140842_a_diamond_game_starts_only_from_a_won_wheel_prize.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- DIAMOND SPINS: A GAME STARTS ONLY FROM A WON WHEEL PRIZE
--
-- Plinko, Crash, Mines and Donkey Cross are prizes of the Diamond Spins wheel.
-- fn_diamond_game_admit, the one admission all four share, refused a game with
-- no won prize behind it ONLY WHILE diamond_wheel_release.enabled was true:
--
--   IF public.fn_wheel_v2_enabled() AND award.id IS NULL THEN
--
-- That one setting was all that stood between a signed-in caller and a game
-- bought directly. The active Plinko board (7) returns 1.059448 of the bet, by
-- design, because the wheel spin already paid for it; bought directly it pays
-- out more than it takes in. Read from production on 2026-12-23.
--
-- WHAT CHANGES
--   1. The refusal is unconditional. fn_plinko_drop, fn_crash_start,
--      fn_choice_start and fn_plinko_bonus_run all pass through it, so none of
--      them, and nothing that calls them, starts a game without a won prize.
--      With the release on (as it is) every answer is the one given today.
--      A game already played still replays: each door answers a known ticket
--      with its stored receipt before it asks for admission.
--   2. fn_plinko_drop, fn_crash_start and fn_choice_start lose EXECUTE for
--      browser roles. No page calls them; fn_wheel_bonus_start is SECURITY
--      DEFINER and still reaches the two it needs. fn_diamond_bonus_start keeps
--      its grant and is replay-only from here.
--   3. fn_wheel_card_values(integer,integer,smallint) and
--      fn_wheel_activate_segments(integer) are dropped. Nothing calls either:
--      the first was replaced by fn_wheel_card_values_wide (20261110023653),
--      the second activates tables of the first wheel, which starts no spin.
--
-- WHAT WAS ALREADY CLOSED, and is not touched: fn_wheel_spin,
-- fn_wheel_welcome_spin and fn_wheel_daily_bonus_spin (their core refuses every
-- new spin and only replays), fn_wheel_batch_prepare, fn_wheel_batch_begin and
-- fn_wheel_run_begin (each refuses anything new). fn_wheel_spin_v2 and _v5 carry
-- the live welcome, daily and saved spins; contract 7 makes them replay-only.
--
-- LAST ROUND STARTED WITHOUT A PRIZE: 2026-09-17. All are settled.
--
-- LOCKS: catalogue rows and one registry row. No round, balance or setting is
-- written.
-- ===========================================================================
-- @live-proof: md5(pg_get_functiondef('public.fn_diamond_game_admit(text,uuid,uuid,text,bigint)'::regprocedure)) = 'c1bbeaf57d624a18dab337e5ca3bc64e'
-- @live-proof: NOT has_function_privilege('authenticated','public.fn_plinko_drop(uuid,uuid,text,integer,integer)','EXECUTE') AND NOT has_function_privilege('authenticated','public.fn_crash_start(uuid,uuid,text,bigint,integer)','EXECUTE') AND NOT has_function_privilege('authenticated','public.fn_choice_start(uuid,text,text,bigint,uuid,text,integer)','EXECUTE')
-- @live-proof: to_regprocedure('public.fn_wheel_card_values(integer,integer,smallint)') IS NULL AND to_regprocedure('public.fn_wheel_activate_segments(integer)') IS NULL

BEGIN;

SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
DECLARE r record; v_bad text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
      ('public.fn_diamond_game_admit(text,uuid,uuid,text,bigint)', 'f559bb5dcd16513a42ce0354ed1abf80')) AS x(sig, m)
  LOOP
    IF md5(pg_get_functiondef(r.sig::regprocedure)) IS DISTINCT FROM r.m THEN
      RAISE EXCEPTION 'preimage: % is not the text read on 2026-12-23; re-read it before changing it', r.sig;
    END IF;
  END LOOP;

  SELECT string_agg(x.sig, ', ') INTO v_bad
    FROM (VALUES ('public.fn_plinko_drop(uuid,uuid,text,integer,integer)'),
                 ('public.fn_crash_start(uuid,uuid,text,bigint,integer)'),
                 ('public.fn_choice_start(uuid,text,text,bigint,uuid,text,integer)'),
                 ('public.fn_wheel_card_values(integer,integer,smallint)'),
                 ('public.fn_wheel_activate_segments(integer)')) AS x(sig)
   WHERE to_regprocedure(x.sig) IS NULL;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'preimage: % does not exist', v_bad;
  END IF;

  -- The two dead functions are still uncalled.
  SELECT string_agg(p.oid::regprocedure::text, ', ') INTO v_bad
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
     AND p.prokind IN ('f', 'p')
     AND p.prosrc ~ '\m(fn_wheel_card_values|fn_wheel_activate_segments)\M';
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'preimage: a caller of a dead function appeared: %', v_bad;
  END IF;
END $preimage$;

-- ---------------------------------------------------------------------------
-- 1. No won prize, no game, whatever the release switch says
-- ---------------------------------------------------------------------------
DO $patch$
DECLARE
  v_def text := pg_get_functiondef('public.fn_diamond_game_admit(text,uuid,uuid,text,bigint)'::regprocedure);
  v_old constant text := 'IF public.fn_wheel_v2_enabled() AND award.id IS NULL THEN';
  v_new constant text := 'IF award.id IS NULL THEN';
BEGIN
  IF (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 THEN
    RAISE EXCEPTION 'the switch condition does not occur exactly once in fn_diamond_game_admit';
  END IF;
  EXECUTE replace(v_def, v_old, v_new);
END $patch$;
REVOKE ALL ON FUNCTION public.fn_diamond_game_admit(text, uuid, uuid, text, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_diamond_game_admit(text, uuid, uuid, text, bigint) TO service_role;

-- Reaches the changed line with a real open game and a caller who won nothing.
-- @probe-for: public.fn_diamond_game_admit
DO $probe$
DECLARE v_club uuid; v_err jsonb;
BEGIN
  SELECT c.host_id INTO v_club FROM public.diamond_game_configs c
   WHERE c.game = 'mines' AND c.enabled AND c.host_kind = 'club'
     AND NOT EXISTS (SELECT 1 FROM public.ca_payout_freeze f WHERE f.scope = 'mines' AND f.cleared_at IS NULL)
     AND (SELECT h.host_id FROM public.fn_wheel_host(c.host_id) h) = c.host_id
   LIMIT 1;
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', gen_random_uuid(), 'role', 'authenticated')::text, true);
  SELECT a.err INTO v_err
    FROM public.fn_diamond_game_admit('mines', COALESCE(v_club, gen_random_uuid()), gen_random_uuid(), 'probe', 100) a;
  IF v_err IS NULL THEN
    RAISE EXCEPTION 'probe: a caller with no won prize was admitted';
  END IF;
  IF v_club IS NOT NULL AND NOT public.fn_platform_frozen()
     AND v_err ->> 'error' IS DISTINCT FROM 'Win This Bonus On Diamond Spins First' THEN
    RAISE EXCEPTION 'probe: a caller with no won prize was refused for another reason: %', v_err;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- ---------------------------------------------------------------------------
-- 2. The inner starts are not browser doors
-- ---------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.fn_plinko_drop(uuid, uuid, text, integer, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_crash_start(uuid, uuid, text, bigint, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_choice_start(uuid, text, text, bigint, uuid, text, integer) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. Two functions nothing calls (no CASCADE, no IF EXISTS)
-- ---------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.fn_wheel_card_values(integer, integer, smallint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_wheel_activate_segments(integer) FROM PUBLIC, anon, authenticated;
DROP FUNCTION public.fn_wheel_card_values(integer, integer, smallint);
DROP FUNCTION public.fn_wheel_activate_segments(integer);
UPDATE public.ca_money_rpc_registry
   SET status = 'retired', notes = notes || ' Dropped 2026-12-23: nothing called it and the first wheel starts no spin.'
 WHERE proname = 'fn_wheel_activate_segments' AND status = 'approved';

-- ---------------------------------------------------------------------------
-- 4. POSTIMAGE, read from the catalogue
-- ---------------------------------------------------------------------------
DO $postimage$
DECLARE r record; v_bad text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
      ('public.fn_diamond_game_admit(text,uuid,uuid,text,bigint)', 'c1bbeaf57d624a18dab337e5ca3bc64e')) AS x(sig, m)
  LOOP
    IF md5(pg_get_functiondef(r.sig::regprocedure)) IS DISTINCT FROM r.m THEN
      RAISE EXCEPTION 'postimage: % is not the intended text', r.sig;
    END IF;
  END LOOP;

  -- Every function a browser role can execute that opens a game round, or calls
  -- one that does, is a door that takes a won prize or only replays.
  SELECT string_agg(f.sig, ', ') INTO v_bad
    FROM (SELECT p.oid::regprocedure::text AS sig, p.proname,
                 regexp_replace(regexp_replace(p.prosrc, '/\*.*?\*/', '', 'gs'), '--[^\n]*', '', 'g') AS src
            FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
           WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
             AND p.prokind IN ('f', 'p')
             AND (has_function_privilege('authenticated', p.oid, 'EXECUTE')
                  OR has_function_privilege('anon', p.oid, 'EXECUTE'))) f
   WHERE f.src ~* '\mINSERT\s+INTO\s+(public\.)?(plinko_drops|crash_rounds|diamond_choice_rounds|diamond_bonus_entries)\M|\m(fn_plinko_drop|fn_plinko_bonus_run|fn_crash_start|fn_choice_start|fn_diamond_sealed_play)\s*\('
     AND f.proname NOT IN ('fn_wheel_bonus_start', 'fn_wheel_plinko_begin', 'fn_wheel_plinko_release',
                           'fn_diamond_bonus_start');
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'postimage: a signed-in caller can start a game outside a won prize through %', v_bad;
  END IF;
  IF NOT has_function_privilege('authenticated', 'public.fn_wheel_bonus_start(uuid,uuid,text,boolean,text,bigint,integer,integer,integer)', 'EXECUTE')
     OR NOT (SELECT p.prosecdef FROM pg_proc p WHERE p.oid = 'public.fn_wheel_bonus_start(uuid,uuid,text,boolean,text,bigint,integer,integer,integer)'::regprocedure) THEN
    RAISE EXCEPTION 'postimage: the prize door cannot reach the games any more';
  END IF;
END $postimage$;

COMMIT;
