-- 20261231050858_the_promo_recount_reads_the_last_cent_050858.sql
-- THE PROMO RECOUNT READS THE LAST CENT (2026-12-30).
-- fn_ca_promo_recount_unlocks adds up the raw fees behind every promo unlock
-- and reported a shortage only above 0.01, so a shortage of exactly one cent
-- was stamped as agreed. Every figure it reads is in whole cents: the newest
-- 600 fee periods, replayed on production, hold no part of a cent and no
-- difference at all. The allowance covered nothing real.
-- Its six comparisons now treat one cent as a difference. A one-cent shortage
-- the unlock code itself cannot explain is critical, like any other.
-- @replaces-md5: public.fn_ca_promo_recount_unlocks(integer)=59f4e016ff7f75662e35eb639fce6f44
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_promo_recount_unlocks(integer)'::regprocedure)) = '11603140a5aef9d9693786951a24e665'

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $cent$
DECLARE
  v_def text := pg_get_functiondef('public.fn_ca_promo_recount_unlocks(integer)'::regprocedure);
BEGIN
  IF md5(v_def) <> '59f4e016ff7f75662e35eb639fce6f44' THEN
    RAISE EXCEPTION 'PROMO_RECOUNT_PREIMAGE_MISMATCH';
  END IF;
  v_def := replace(v_def, 'v_short > 0.01', 'v_short >= 0.01');
  v_def := replace(v_def, 'v_spent <= r.claimed + 0.01', 'v_spent < r.claimed + 0.01');
  v_def := replace(v_def, 'v_payer >= r.claimed - 0.01', 'v_payer > r.claimed - 0.01');
  v_def := replace(v_def, '<= 0.01', '< 0.01');
  IF md5(v_def) <> '11603140a5aef9d9693786951a24e665' THEN
    RAISE EXCEPTION 'PROMO_RECOUNT_PATCH_MISMATCH';
  END IF;
  EXECUTE v_def;
END $cent$;
ALTER FUNCTION public.fn_ca_promo_recount_unlocks(integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.fn_ca_promo_recount_unlocks(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_recount_unlocks(integer) TO service_role;

-- @probe-for: public.fn_ca_promo_recount_unlocks
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_recount_unlocks(1);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
