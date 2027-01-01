-- PROMO LIMITS ARE THE SAME FOR EVERYONE, AND THE RETURN JOB ASKS ONLY ABOUT OLD PROMOS (2026-12-26)
--
-- 1. The 50 chip entry limit and the small stakes limit on promo chips skipped every Horse.
--    Nobody had decided that, and it breaks a standing rule (Dan, 2026-11-06: "HUMANS AND
--    HORSES NEED TO BE TREATED THE SAME"; CLAUDE.md 10.5: a Horse is subject to every limit).
--    Read on production first: 997 of 1,000 Horses hold deposits, and the smallest balance of
--    own chips is 6,865, so only three meet the entry limit, each refused on its own.
-- 2. The promo job asked, of every sent promo not yet played, whether it was due to go back,
--    and that reads the player's history: a second of work every 15 minutes, for promos that
--    could not be due. It now asks only about promos old enough.
--
-- @replaces-md5: public.fn_ca_promo_assert_entry_cap(uuid,uuid,numeric)=5a2e27a79de4e7b6192891340e9e66e8
-- @replaces-md5: public.fn_ca_promo_assert_table_funding(uuid,uuid,uuid,numeric,numeric)=83b0f617001a8852323d752fdc0b2068
-- @replaces-md5: public.fn_ca_promo_expire_principal(integer)=cec247946b84f8c9977d27aaa49aafcd
-- @live-proof: NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid IN ('public.fn_ca_promo_assert_entry_cap(uuid,uuid,numeric)'::regprocedure, 'public.fn_ca_promo_assert_table_funding(uuid,uuid,uuid,numeric,numeric)'::regprocedure) AND p.prosrc ~ 'is_horse') AND position('OLD_ENOUGH_20261226' in pg_get_functiondef('public.fn_ca_promo_expire_principal(integer)'::regprocedure)) > 0

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $migration$
DECLARE
  v_edit record; v_fn regprocedure; v_def text; v_before jsonb; v_after jsonb;
BEGIN
  FOR v_edit IN SELECT * FROM (VALUES
    (1, 'public.fn_ca_promo_assert_entry_cap(uuid,uuid,numeric)', '5a2e27a79de4e7b6192891340e9e66e8', 1,
     $o$  IF EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = p_user_id AND p.is_horse) THEN RETURN; END IF;
$o$, ''),
    (2, 'public.fn_ca_promo_assert_table_funding(uuid,uuid,uuid,numeric,numeric)', '83b0f617001a8852323d752fdc0b2068', 1,
     $o$     OR EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = p_user_id AND p.is_horse)
$o$, ''),
    (3, 'public.fn_ca_promo_expire_principal(integer)', 'cec247946b84f8c9977d27aaa49aafcd', 2,
     $o$             AND public.fn_ca_promo_unplayed_due_at(g.id) <= clock_timestamp())$o$,
     $n$             -- OLD_ENOUGH_20261226: only then is his play read, promo by promo.
             AND g.granted_at <= (SELECT clock_timestamp() - make_interval(days => s.promo_unplayed_return_days)
                                    FROM public.ca_promo_only_policy s WHERE s.id)
             AND g.granted_at >= (SELECT s.promo_unplayed_counts_from FROM public.ca_promo_only_policy s WHERE s.id)
             AND public.fn_ca_promo_unplayed_due_at(g.id) <= clock_timestamp())$n$)
  ) e(step, fn, preimage, times, old_text, new_text) ORDER BY step LOOP
    v_fn := v_edit.fn::regprocedure;
    v_def := pg_get_functiondef(v_fn);
    IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = v_fn) <> v_edit.preimage THEN
      RAISE EXCEPTION 'promo_limits_preimage_refused: %', v_edit.fn;
    END IF;
    IF (length(v_def) - length(replace(v_def, v_edit.old_text, ''))) / length(v_edit.old_text) <> v_edit.times THEN
      RAISE EXCEPTION 'promo_limits_anchor_refused: %', v_edit.fn;
    END IF;
    SELECT jsonb_build_array(pg_get_userbyid(p.proowner), p.prosecdef, p.provolatile, p.proacl::text, p.proconfig)
      INTO v_before FROM pg_proc p WHERE p.oid = v_fn;
    EXECUTE replace(v_def, v_edit.old_text, v_edit.new_text);
    SELECT jsonb_build_array(pg_get_userbyid(p.proowner), p.prosecdef, p.provolatile, p.proacl::text, p.proconfig)
      INTO v_after FROM pg_proc p WHERE p.oid = v_fn;
    IF v_after IS DISTINCT FROM v_before THEN
      RAISE EXCEPTION 'promo_limits_identity_changed: %', v_edit.fn;
    END IF;
  END LOOP;
END
$migration$;

-- @probe-for: public.fn_ca_promo_assert_entry_cap
-- @probe-for: public.fn_ca_promo_assert_table_funding
-- @probe-exempt: public.fn_ca_promo_expire_principal running it returns real players' chips; tests/promo-limits-are-the-same-for-everyone.law.test.ts plays it on PostgreSQL
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_assert_entry_cap(gen_random_uuid(), gen_random_uuid(), 100);
  PERFORM public.fn_ca_promo_assert_table_funding(gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 100, 100);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
