-- 20270102173733_a_closed_pool_stays_as_it_closed.sql
--
-- A CLOSED POOL STAYS AS IT CLOSED (2027-01-02)
--
-- When entry closes, tournament_entry_close_receipts records the final pool and
-- the payout ladder. Nothing then stopped a server write from changing the
-- ladder or reopening the pool while the event still ran. The trigger meant to,
-- zzzz_freeze_finalized_tournament_prize_pool, has been disabled since
-- 2026-09-08 and would refuse a cancellation that empties a closed pool.
--
-- fn_guard_registered_tournament_contract already runs on every tournament
-- update. It now refuses those two changes once the receipt exists, unless the
-- event is being cancelled. It does not judge the pool amount: the terminal
-- settlement already proves that against escrow, and satellites move it.
--
-- Read on production 2027-01-02. No function sets prize_pool_finalized back to
-- false. Four write payout_structure: the entry close itself, before it writes
-- the receipt; the provisional refresh, only while the pool is open; the Spin
-- draw, before the launch; and one settled September repair. Of 6,498 events
-- that closed entry in 45 days (1,054 MTTs, 1,384 Sit and Gos, 3,092 Spins, 968
-- satellites), none differs from its receipt and none was revised after it.
--
-- Nothing has gone wrong here; this closes a gap. No row is written.
--
-- Proof: tests/unit/aClosedPoolStaysAsItClosed.pg.test.ts
--
-- @live-proof: md5(pg_get_functiondef('public.fn_guard_registered_tournament_contract()'::regprocedure)) = '00198a254aef9e5f36d35d71f83e7a67'

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $closed_pool$
DECLARE
  c_sig constant regprocedure := 'public.fn_guard_registered_tournament_contract()'::regprocedure;
  c_old1 constant text := $o1$  v_old jsonb;
  v_new jsonb;
BEGIN
$o1$;
  c_new1 constant text := $n1$  v_old jsonb;
  v_new jsonb;
  v_closed jsonb;
BEGIN
  -- A CLOSED POOL STAYS AS IT CLOSED (2027-01-02). The entry-close receipt is
  -- the ladder players were shown and will be paid on. A cancellation is free to
  -- empty the event. The amount is proved against escrow when the event finishes.
  IF upper(COALESCE(NEW.status::text,'')) NOT IN ('CANCELLED','CANCELED')
     AND (NEW.payout_structure IS DISTINCT FROM OLD.payout_structure
       OR (COALESCE(OLD.prize_pool_finalized,false) AND NOT COALESCE(NEW.prize_pool_finalized,false))) THEN
    SELECT r.payout_structure_snapshot INTO v_closed
      FROM public.tournament_entry_close_receipts r
     WHERE r.tournament_id = OLD.id;
    IF FOUND THEN
      IF NOT COALESCE(NEW.prize_pool_finalized,false) THEN
        RAISE EXCEPTION 'tournament % entry has closed: its prize pool cannot be reopened', OLD.id
          USING ERRCODE = '55000';
      END IF;
      IF public.fn_safe_jsonb_array(NEW.payout_structure::text) IS DISTINCT FROM v_closed THEN
        RAISE EXCEPTION 'tournament % entry has closed: its payout ladder cannot change', OLD.id
          USING ERRCODE = '55000';
      END IF;
    END IF;
  END IF;

$n1$;
  v_def text := pg_get_functiondef(c_sig);
  v_before record;
BEGIN
  IF md5(v_def) <> '7f6a5e76c6dd71d4dae365ca67339a76' THEN
    RAISE EXCEPTION '% is not the pinned text (md5 %)', c_sig, md5(v_def);
  END IF;
  IF NOT ((length(v_def)-length(replace(v_def,c_old1,'')))/length(c_old1)=1) THEN
    RAISE EXCEPTION '% does not hold each edited line exactly once', c_sig;
  END IF;
  SELECT p.proacl::text AS acl, p.proowner, p.prosecdef, p.proconfig
    INTO v_before FROM pg_proc p WHERE p.oid = c_sig;

  EXECUTE replace(v_def, c_old1, c_new1);

  IF md5(pg_get_functiondef(c_sig)) <> '00198a254aef9e5f36d35d71f83e7a67' THEN
    RAISE EXCEPTION '% does not read back as the postimage (md5 %)', c_sig, md5(pg_get_functiondef(c_sig));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = c_sig
                    AND p.proacl::text IS NOT DISTINCT FROM v_before.acl
                    AND p.proowner = v_before.proowner
                    AND p.prosecdef = v_before.prosecdef
                    AND p.proconfig IS NOT DISTINCT FROM v_before.proconfig) THEN
    RAISE EXCEPTION '% owner, security, settings or grants moved', c_sig;
  END IF;
END $closed_pool$;

COMMENT ON TRIGGER zzzz_freeze_finalized_tournament_prize_pool ON public.tournaments IS
  'Keep DISABLED. SUPERSEDED 2027-01-02 by fn_guard_registered_tournament_contract, which holds the ladder and the closed pool once the entry-close receipt exists. Enabling this would refuse a cancellation that empties a closed pool.';

COMMIT;
