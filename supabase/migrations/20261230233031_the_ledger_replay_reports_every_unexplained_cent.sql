-- The nightly replay wrote down an account that moved without a journal row but
-- filed it only at 100 chips, or when it happened two nights running. A one-time
-- loss of 99.99 was recorded and never reported. That patience was for readings
-- that overlapped; since they carry their own snapshot (2026-09-10) there is no
-- noise to wait out: 22,000 readings in the 21 days to 2026-12-30, every one exact.
-- One rule of the live body changes, so the change is made to that exact body. It also
-- names its temp tables to the static check, which could not read this function before.
-- @replaces-md5: public.fn_ca_ledger_replay(integer)=90e4b668d1327645c6c704a444fe86bf
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_ledger_replay(integer)'::regprocedure)) = 'a1a6e267cd51d5c259f0320e673b0f18'
BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='8s';
DO $change$
DECLARE
  v_live text := pg_get_functiondef('public.fn_ca_ledger_replay(integer)'::regprocedure);
  v_old constant text := E'THEN v_cum\n                 ELSE 0\n';
  v_new constant text := E'THEN v_cum\n                 /* A FIRST NIGHT COUNTS (2026-12-30): one unexplained cent is filed the night it appears. */\n                 ELSE v_this\n';
  v_first constant text := E'    DROP TABLE IF EXISTS zz_replay_window;\n';
  v_shapes constant text := $shapes$    /* Tells the static check (plpgsql_check) the shape of this run's own temp tables. Never runs. */
    IF false THEN
      PERFORM extensions.plpgsql_check_pragma(
        'table: zz_replay_window(account_key text, account_type text, entity_id uuid, club_id uuid, column_name text, net numeric, legs bigint, unkeyable bigint)',
        'table: zz_replay_touched(account_key text, account_type text, entity_id uuid, club_id uuid, column_name text, net numeric, legs bigint, unkeyable bigint)',
        'table: zz_replay_prev(account_key text, prev_balance numeric, prev_at timestamptz, prev_unexplained numeric, prev_cum numeric, prev_basis text, prev_snapshot text)',
        'table: zz_replay_read(account_key text, prev_at timestamptz, prev_snapshot text, expected numeric, now_bal numeric, read_at timestamptz, read_snapshot text)');
    END IF;

$shapes$;
BEGIN
  IF md5(v_live) <> '90e4b668d1327645c6c704a444fe86bf' OR array_length(string_to_array(v_live, v_old), 1) <> 2
     OR array_length(string_to_array(v_live, v_first), 1) <> 2 THEN
    RAISE EXCEPTION 'fn_ca_ledger_replay is not the body this change was written for';
  END IF;
  EXECUTE replace(replace(v_live, v_old, v_new), v_first, v_shapes || v_first);
END $change$;
DO $post$ BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_ledger_replay(integer)'::regprocedure)) <> 'a1a6e267cd51d5c259f0320e673b0f18' THEN
    RAISE EXCEPTION 'fn_ca_ledger_replay was not left as this change intends';
  END IF;
END $post$;
REVOKE ALL ON FUNCTION public.fn_ca_ledger_replay(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_ledger_replay(integer) TO service_role;
-- @probe-for: public.fn_ca_ledger_replay
DO $probe$
BEGIN
  PERFORM public.fn_ca_ledger_replay(1);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
