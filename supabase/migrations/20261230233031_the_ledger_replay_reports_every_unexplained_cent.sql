-- The nightly replay wrote down an account that moved without a journal row but
-- filed it only at 100 chips, or when it happened two nights running. A one-time
-- loss of 99.99 was recorded and never reported. That patience was for readings
-- that overlapped; since they carry their own snapshot (2026-09-10) there is no
-- noise to wait out: 22,000 readings in the 21 days to 2026-12-30, every one exact.
-- One line of the live body changes, so the change is made to that exact body.
-- @replaces-md5: public.fn_ca_ledger_replay(integer)=90e4b668d1327645c6c704a444fe86bf
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_ledger_replay(integer)'::regprocedure)) = '8032b68f17c65c70be6edf464d4dcf99'
BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='8s';
DO $change$
DECLARE
  v_live text := pg_get_functiondef('public.fn_ca_ledger_replay(integer)'::regprocedure);
  v_old constant text := E'THEN v_cum\n                 ELSE 0\n';
  v_new constant text := E'THEN v_cum\n                 /* A FIRST NIGHT COUNTS (2026-12-30): one unexplained cent is filed the night it appears. */\n                 ELSE v_this\n';
BEGIN
  IF md5(v_live) <> '90e4b668d1327645c6c704a444fe86bf' OR array_length(string_to_array(v_live, v_old), 1) <> 2 THEN
    RAISE EXCEPTION 'fn_ca_ledger_replay is not the body this change was written for';
  END IF;
  EXECUTE replace(v_live, v_old, v_new);
END $change$;
DO $post$ BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_ledger_replay(integer)'::regprocedure)) <> '8032b68f17c65c70be6edf464d4dcf99' THEN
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
