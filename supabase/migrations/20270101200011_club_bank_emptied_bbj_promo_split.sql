-- 20270101200011_club_bank_emptied_bbj_promo_split.sql
--
-- CLUB BANK EMPTYING STAMPS ITS BBJ BUCKET SPLIT AND REGISTERS ITS CLOSURE REASON (2027-01-01).
--
-- Root cause (caught by second-pass audit right after #15685 merged):
--   1. PR #15685 (`20270101091458_an_owner_empties_the_club_bank_before_a_union.sql`)
--      added `public.fn_club_empties_its_bank(uuid,text,numeric,uuid)`, which returns
--      a standalone club's entire jackpot (`main_balance + backup_balance + promo_balance`,
--      including the 100-chip opening `main_balance` seed) to `clubs.chip_treasury` in
--      one `chip_transactions` row with `transaction_type = 'bbj_promo_sweep'` and
--      `metadata = {'reason': 'club_bank_emptied', 'operation_id': ..., 'pool_id': ...}`.
--   2. Because it omitted `'bbj_main'`, `'bbj_backup'`, `'bbj_promo'` from metadata
--      and `'club_bank_emptied'` was not registered in
--      `smarter_private.bbj_promo_part_of_sweep`, the very first club owner who emptied
--      a club bank would have re-triggered `fn_bbj_promo_bank_check` promo drift
--      (incident 43ff9849-9727-47f9-a011-7a5c593f09dd).
--
-- Fix:
--   1. Register `'club_bank_emptied'` in `smarter_private.bbj_promo_part_of_sweep`.
--   2. Stamp `'bbj_main'`, `'bbj_backup'`, and `'bbj_promo'` in
--      `public.fn_club_empties_its_bank` when writing its `bbj_promo_sweep` row.
--   3. Permanently guarded by
--      `tests/every-bbj-promo-sweep-writer-registers-its-closure-reason.law.test.ts`.
--
-- @replaces-md5: smarter_private.bbj_promo_part_of_sweep(numeric,jsonb)=100f822af37c000c13b47570f0c6630b
-- @replaces-md5: public.fn_club_empties_its_bank(uuid,text,numeric,uuid)=0f815cda2bd4745385853f68ad2c2f0d
-- @live-proof: md5(pg_get_functiondef('smarter_private.bbj_promo_part_of_sweep(numeric,jsonb)'::regprocedure)) = '1d44f4e44a97f4b1ed66a3d0b0a0ef37' AND md5(pg_get_functiondef('public.fn_club_empties_its_bank(uuid,text,numeric,uuid)'::regprocedure)) = '01f6dab2164dd66d7450e12e53762e40'
-- @live-proof: smarter_private.bbj_promo_part_of_sweep(100, '{"reason":"club_bank_emptied"}'::jsonb) = 0 AND smarter_private.bbj_promo_part_of_sweep(100, '{"reason":"club_bank_emptied","bbj_promo":12.5}'::jsonb) = 12.5

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

DO $patch$
DECLARE
  v_part_def text := pg_get_functiondef('smarter_private.bbj_promo_part_of_sweep(numeric,jsonb)'::regprocedure);
  v_bank_def text := pg_get_functiondef('public.fn_club_empties_its_bank(uuid,text,numeric,uuid)'::regprocedure);
  v_part_old constant text := $a$             'played_club_closed'
           )$a$;
  v_part_new constant text := $a$             'played_club_closed',
             'club_bank_emptied'
           )$a$;
  v_bank_old constant text := $a$      INSERT INTO public.chip_transactions (id, club_id, amount, transaction_type, notes, balance_after, metadata)
      VALUES (gen_random_uuid(), c.id, v_jackpot, 'bbj_promo_sweep',
              'Jackpot returned to the club bank before its owner emptied it', v_after,
              jsonb_build_object('reason', 'club_bank_emptied', 'operation_id', v_op, 'pool_id', v_pool.id));$a$;
  v_bank_new constant text := $a$      INSERT INTO public.chip_transactions (id, club_id, amount, transaction_type, notes, balance_after, metadata)
      VALUES (gen_random_uuid(), c.id, v_jackpot, 'bbj_promo_sweep',
              'Jackpot returned to the club bank before its owner emptied it', v_after,
              jsonb_build_object('reason', 'club_bank_emptied', 'operation_id', v_op, 'pool_id', v_pool.id,
                                 'bbj_main', COALESCE(v_pool.main_balance, 0), 'bbj_backup', COALESCE(v_pool.backup_balance, 0),
                                 'bbj_promo', COALESCE(v_pool.promo_balance, 0)));$a$;
BEGIN
  IF md5(v_part_def) IS DISTINCT FROM '100f822af37c000c13b47570f0c6630b' THEN
    RAISE EXCEPTION 'CLUB_BANK_BBJ_PREIMAGE: bbj_promo_part_of_sweep got %', md5(v_part_def);
  END IF;
  IF (length(v_part_def) - length(replace(v_part_def, v_part_old, ''))) / length(v_part_old) <> 1 THEN
    RAISE EXCEPTION 'CLUB_BANK_BBJ_ANCHOR: bbj_promo_part_of_sweep';
  END IF;
  EXECUTE replace(v_part_def, v_part_old, v_part_new);

  IF md5(v_bank_def) IS DISTINCT FROM '0f815cda2bd4745385853f68ad2c2f0d' THEN
    RAISE EXCEPTION 'CLUB_BANK_BBJ_PREIMAGE: fn_club_empties_its_bank got %', md5(v_bank_def);
  END IF;
  IF (length(v_bank_def) - length(replace(v_bank_def, v_bank_old, ''))) / length(v_bank_old) <> 1 THEN
    RAISE EXCEPTION 'CLUB_BANK_BBJ_ANCHOR: fn_club_empties_its_bank';
  END IF;
  EXECUTE replace(v_bank_def, v_bank_old, v_bank_new);
END
$patch$;

DO $postimage$
BEGIN
  IF md5(pg_get_functiondef('smarter_private.bbj_promo_part_of_sweep(numeric,jsonb)'::regprocedure))
     IS DISTINCT FROM '1d44f4e44a97f4b1ed66a3d0b0a0ef37' THEN
    RAISE EXCEPTION 'CLUB_BANK_BBJ_POSTIMAGE: bbj_promo_part_of_sweep got %',
      md5(pg_get_functiondef('smarter_private.bbj_promo_part_of_sweep(numeric,jsonb)'::regprocedure));
  END IF;
  IF md5(pg_get_functiondef('public.fn_club_empties_its_bank(uuid,text,numeric,uuid)'::regprocedure))
     IS DISTINCT FROM '01f6dab2164dd66d7450e12e53762e40' THEN
    RAISE EXCEPTION 'CLUB_BANK_BBJ_POSTIMAGE: fn_club_empties_its_bank got %',
      md5(pg_get_functiondef('public.fn_club_empties_its_bank(uuid,text,numeric,uuid)'::regprocedure));
  END IF;
END
$postimage$;

-- @probe-for: smarter_private.bbj_promo_part_of_sweep
-- @probe-for: public.fn_club_empties_its_bank
DO $probe$
DECLARE
  v_res jsonb;
BEGIN
  IF smarter_private.bbj_promo_part_of_sweep(100, '{"reason":"club_bank_emptied"}'::jsonb) <> 0
     OR smarter_private.bbj_promo_part_of_sweep(112.5, '{"reason":"club_bank_emptied","bbj_promo":12.5}'::jsonb) <> 12.5
     OR smarter_private.bbj_promo_part_of_sweep(100, '{"reason":"unlisted_future_reason"}'::jsonb) <> 100 THEN
    RAISE EXCEPTION 'CLUB_BANK_BBJ_PROBE: bbj_promo_part_of_sweep failed';
  END IF;

  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  v_res := public.fn_club_empties_its_bank(gen_random_uuid(), 'Nobody', 1, gen_random_uuid());
  IF v_res ->> 'error' IS DISTINCT FROM 'Authentication Required' THEN
    RAISE EXCEPTION 'CLUB_BANK_BBJ_PROBE: fn_club_empties_its_bank returned %', v_res;
  END IF;

  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
