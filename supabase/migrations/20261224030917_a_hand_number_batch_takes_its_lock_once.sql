-- 20261224030917_a_hand_number_batch_takes_its_lock_once.sql
--
-- Two tables asking for hand numbers at the same moment deadlocked, and the
-- refused one got no hand (alert row 463447, DatabaseDeadlocksElevated).
--
-- fn_f06_allocate_hand_numbers_batch (20261223151500) called
-- smarter_private.f06_allocate_number_above once per number and raised the
-- floor to n + 1 each time. The first call takes the global hand-number lock
-- SHARED. nextval has then left the sequence AT n, one below the new floor, so
-- the second call went to the setval path and asked for the same lock
-- EXCLUSIVE while still holding it shared. Two batches doing that wait on each
-- other for ever. Between 02:00 and 03:09 UTC on 2026-12-24, 18 of 319 calls
-- ended in "deadlock detected", all just after the hourly tournament break,
-- when every table asks at once. A batch that met nobody still ran ALTER
-- SEQUENCE 31 times.
--
-- Now one call settles the floor and takes the lock, and the lock is held to
-- COMMIT. While it is held, shared or exclusive, no other session can run
-- setval, so every later nextval is above the one before it. The rest of the
-- batch is therefore plain nextval. The range guard stays, and a number that
-- does not rise is refused, never returned.
--
-- smarter_private.f06_allocate_number_above is not changed. No table is
-- touched. The engine needs no release: it calls the same function.
--
-- @replaces-md5: public.fn_f06_allocate_hand_numbers_batch(bigint,integer)=ecbad0fa1e02b4ee7e265ca1e0b16869
-- @live-proof: position('nextval(''public.global_hand_number_seq'')' in pg_get_functiondef('public.fn_f06_allocate_hand_numbers_batch(bigint,integer)'::regprocedure)) > 0
-- @live-proof: has_function_privilege('service_role', 'public.fn_f06_allocate_hand_numbers_batch(bigint,integer)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_f06_allocate_hand_numbers_batch(bigint,integer)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_f06_allocate_hand_numbers_batch(bigint,integer)', 'EXECUTE')

BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE OR REPLACE FUNCTION public.fn_f06_allocate_hand_numbers_batch(
  p_floor bigint DEFAULT 1000000,
  p_count integer DEFAULT 32
)
RETURNS bigint[]
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'smarter_private', 'pg_temp'
AS $fn_alloc_batch$
DECLARE
  v_floor bigint := GREATEST(1000000, COALESCE(p_floor, 1000000));
  v_limit integer := LEAST(GREATEST(COALESCE(p_count, 1), 1), 64);
  v_i integer;
  v_prev bigint;
  v_n bigint;
  v_out bigint[];
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'fn_f06_allocate_hand_numbers_batch is engine-only'
      USING ERRCODE = '28000';
  END IF;

  -- Settles the floor and takes the global hand-number lock to COMMIT. Asking
  -- it again in this transaction would upgrade that lock and can deadlock.
  v_prev := smarter_private.f06_allocate_number_above(v_floor);
  v_out := ARRAY[v_prev];

  FOR v_i IN 2 .. v_limit LOOP
    v_n := nextval('public.global_hand_number_seq');
    IF v_n <= v_prev OR v_n > 9007199254740991 THEN
      RAISE EXCEPTION 'F06_HAND_NUMBER_UNSAFE' USING ERRCODE = '22003';
    END IF;
    v_out := array_append(v_out, v_n);
    v_prev := v_n;
  END LOOP;

  RETURN v_out;
END;
$fn_alloc_batch$;

REVOKE ALL ON FUNCTION public.fn_f06_allocate_hand_numbers_batch(bigint, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_f06_allocate_hand_numbers_batch(bigint, integer)
  TO service_role;

-- @probe-for: public.fn_f06_allocate_hand_numbers_batch
DO $probe_f06_alloc_batch$
DECLARE
  v_nums bigint[];
BEGIN
  v_nums := public.fn_f06_allocate_hand_numbers_batch(1000000, 3);
  IF cardinality(v_nums) <> 3 OR v_nums[1] < 1000000
     OR v_nums[2] <= v_nums[1] OR v_nums[3] <= v_nums[2] THEN
    RAISE EXCEPTION 'fn_f06_allocate_hand_numbers_batch probe returned invalid array: %', v_nums;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe_f06_alloc_batch$;

COMMIT;
