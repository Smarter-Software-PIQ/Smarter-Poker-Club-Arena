-- 20270101040856_a_jackpot_closure_is_promo_only_for_its_promo.sql
--
-- A JACKPOT CLOSURE COUNTS AS A PROMO SWEEP ONLY FOR ITS PROMO PART, WHOEVER
-- CLOSES IT (operational alerts 466928 and 466929).
--
-- WHAT WAS TRUE. When a club's jackpot pool is closed, its whole balance goes
-- back to the club bank as ONE chip_transactions row of type bbj_promo_sweep,
-- so the whole-pool check counts it as an outflow. Three closures do this:
-- union_join, welcome_package_reset and abandoned_club_closed. Since
-- 20261012113912 the two promo-only readers, fn_bbj_promo_bank_check and
-- fn_bbj_promo_facts, read a union_join row by its promo part. They read the
-- other two as if every chip were promo. By 2027-01-01 03:19 UTC that was 158
-- returned openings of 100.00 (15,800.00), and the check reported 18,259.96
-- over-swept with 162.42 unexplained. Without them the gap is 2,459.96, the
-- figure the March rows have explained since September. No chip is missing and
-- nobody is short.
--
-- WHAT THIS CHANGES
-- 1. smarter_private.bbj_promo_part_of_sweep is the one rule for how much of a
--    bbj_promo_sweep row is promo. Both readers ask it. A row with a reason it
--    does not know still counts in full, so a new closure raises the alert
--    instead of hiding.
-- 2. smarter_private.close_abandoned_club records bbj_main, bbj_backup and
--    bbj_promo, as the union join does. It is the only one of the two that can
--    close a pool holding promo; the welcome reset refuses unless promo is zero.
--
-- The four abandoned_club_closed rows written before this were 100.00 each, the
-- welcome opening, which is seeded into main only. No row is rewritten.
--
-- @replaces-md5: public.fn_bbj_promo_bank_check()=8061f898a2b966eda4c518851fd7e8b9
-- @replaces-md5: public.fn_bbj_promo_facts(uuid)=923e485da00a3f70a50a3311ba4ce7a0
-- @replaces-md5: smarter_private.close_abandoned_club(uuid)=a6e1e0dd1be0c7a4420a290660e098a4
-- @live-proof: md5(pg_get_functiondef('public.fn_bbj_promo_bank_check()'::regprocedure)) = 'f5034dc02acb4e1e0fbc4d648aec1e54' AND md5(pg_get_functiondef('public.fn_bbj_promo_facts(uuid)'::regprocedure)) = '9a1a8bc0da6d843affd258beb9005aed' AND md5(pg_get_functiondef('smarter_private.close_abandoned_club(uuid)'::regprocedure)) = '465824f6a4e2a03809ca5d51c2db985a'
-- @live-proof: smarter_private.bbj_promo_part_of_sweep(100, '{"reason":"welcome_package_reset"}'::jsonb) = 0 AND smarter_private.bbj_promo_part_of_sweep(100, NULL) = 100

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE FUNCTION smarter_private.bbj_promo_part_of_sweep(p_amount numeric, p_metadata jsonb)
 RETURNS numeric
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  /* HOW MUCH OF A bbj_promo_sweep ROW IS PROMO (2027-01-01). A closure moves
     main, backup and promo in one row and says its promo part in bbj_promo.
     The named closures that do not say it moved none. Everything else, a
     reason nobody listed here included, is promo in full: an unknown closure
     must raise the promo bank alert, never hide from it. */
  SELECT CASE
           WHEN p_metadata->>'reason' IN ('union_join', 'welcome_package_reset', 'abandoned_club_closed')
             THEN COALESCE((p_metadata->>'bbj_promo')::numeric, 0)
           ELSE p_amount
         END;
$function$;

REVOKE ALL ON FUNCTION smarter_private.bbj_promo_part_of_sweep(numeric, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.bbj_promo_part_of_sweep(numeric, jsonb)
  TO service_role;

CREATE FUNCTION pg_temp.ca_swap_once(p_fn regprocedure, p_md5 text, p_anchor text, p_new text)
RETURNS text LANGUAGE plpgsql AS $swap$
DECLARE v_def text := pg_get_functiondef(p_fn);
BEGIN
  IF md5(v_def) IS DISTINCT FROM p_md5 THEN
    RAISE EXCEPTION 'JACKPOT_CLOSURE_PROMO: % pre-image drift: %', p_fn, md5(v_def);
  END IF;
  IF (length(v_def) - length(replace(v_def, p_anchor, ''))) / length(p_anchor) <> 1 THEN
    RAISE EXCEPTION 'JACKPOT_CLOSURE_PROMO: the anchor in % did not match exactly once', p_fn;
  END IF;
  RETURN replace(v_def, p_anchor, p_new);
END
$swap$;

DO $patch$
BEGIN
  EXECUTE pg_temp.ca_swap_once('public.fn_bbj_promo_bank_check()'::regprocedure,
    '8061f898a2b966eda4c518851fd7e8b9',
    $a$      /* A UNION JOIN CLOSURE COUNTS ITS PROMO PART ONLY (2026-10-12): it closes
         main, backup and promo in one bbj_promo_sweep row. */
      (SELECT COALESCE(sum(CASE WHEN metadata->>'reason'='union_join'
                                THEN COALESCE((metadata->>'bbj_promo')::numeric,0) ELSE amount END),0)
$a$,
    $a$      /* A UNION JOIN CLOSURE COUNTS ITS PROMO PART ONLY (2026-10-12), and so
         does every other jackpot closure (2027-01-01): one rule, in
         smarter_private.bbj_promo_part_of_sweep. */
      (SELECT COALESCE(sum(smarter_private.bbj_promo_part_of_sweep(amount, metadata)),0)
$a$);
  EXECUTE pg_temp.ca_swap_once('public.fn_bbj_promo_facts(uuid)'::regprocedure,
    '923e485da00a3f70a50a3311ba4ce7a0',
    $a$  -- Swept to the purse. A union join closure counts its promo part only.
$a$,
    $a$  -- Swept to the purse. A jackpot closure counts its promo part only
  -- (smarter_private.bbj_promo_part_of_sweep, 2027-01-01).
$a$);
  EXECUTE pg_temp.ca_swap_once('public.fn_bbj_promo_facts(uuid)'::regprocedure,
    md5(pg_get_functiondef('public.fn_bbj_promo_facts(uuid)'::regprocedure)),
    $a$(SELECT sum(CASE WHEN t.metadata->>'reason' = 'union_join'
                                THEN COALESCE((t.metadata->>'bbj_promo')::numeric, 0) ELSE t.amount END)
$a$,
    $a$(SELECT sum(smarter_private.bbj_promo_part_of_sweep(t.amount, t.metadata))
$a$);
  EXECUTE pg_temp.ca_swap_once('smarter_private.close_abandoned_club(uuid)'::regprocedure,
    'a6e1e0dd1be0c7a4420a290660e098a4',
    $a$              jsonb_build_object('reason', 'abandoned_club_closed', 'operation_id', v_op, 'pool_id', v_pool.id));
$a$,
    $a$              jsonb_build_object('reason', 'abandoned_club_closed', 'operation_id', v_op, 'pool_id', v_pool.id,
                                 'bbj_main', COALESCE(v_pool.main_balance, 0), 'bbj_backup', COALESCE(v_pool.backup_balance, 0),
                                 'bbj_promo', COALESCE(v_pool.promo_balance, 0)));
$a$);
END
$patch$;

-- @probe-exempt: public.fn_bbj_promo_bank_check one call reads every jackpot contribution ever made, which an install must not do; it is plain SQL, so CREATE already resolved every name in it, and the hourly conservation sweep runs it
-- @probe-exempt: smarter_private.close_abandoned_club it retires a real club and moves its bank; the real PostgreSQL test runs the changed statement, and plpgsql_check reads the whole body
-- @probe-for: public.fn_bbj_promo_facts
-- Read as the owner of a club whose welcome opening was returned: none of it is promo.
DO $probe$
DECLARE v_pool uuid; v_owner uuid; v_row record;
BEGIN
  SELECT b.id, c.owner_id INTO v_pool, v_owner
    FROM public.bbj_pools b JOIN public.clubs c ON c.id = b.club_id
   WHERE b.status = 'retired' AND b.union_id IS NULL AND c.owner_id IS NOT NULL
     AND COALESCE(b.total_contributed, 0) = 0
   ORDER BY b.updated_at DESC LIMIT 1;
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', COALESCE(v_owner::text, ''), true);
  SELECT * INTO v_row FROM public.fn_bbj_promo_facts(COALESCE(v_pool, gen_random_uuid()));
  IF v_row.is_operator AND v_row.swept_all_time IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'JACKPOT_CLOSURE_PROMO: a returned opening still reads as % promo', v_row.swept_all_time;
  END IF;
  RAISE NOTICE 'promo facts probe: pool % operator %', v_pool, v_row.is_operator;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $post$
BEGIN
  IF md5(pg_get_functiondef('public.fn_bbj_promo_bank_check()'::regprocedure)) IS DISTINCT FROM 'f5034dc02acb4e1e0fbc4d648aec1e54'
     OR md5(pg_get_functiondef('public.fn_bbj_promo_facts(uuid)'::regprocedure)) IS DISTINCT FROM '9a1a8bc0da6d843affd258beb9005aed'
     OR md5(pg_get_functiondef('smarter_private.close_abandoned_club(uuid)'::regprocedure)) IS DISTINCT FROM '465824f6a4e2a03809ca5d51c2db985a' THEN
    RAISE EXCEPTION 'JACKPOT_CLOSURE_PROMO: post-image mismatch: % % %',
      md5(pg_get_functiondef('public.fn_bbj_promo_bank_check()'::regprocedure)),
      md5(pg_get_functiondef('public.fn_bbj_promo_facts(uuid)'::regprocedure)),
      md5(pg_get_functiondef('smarter_private.close_abandoned_club(uuid)'::regprocedure));
  END IF;
END $post$;

COMMIT;
