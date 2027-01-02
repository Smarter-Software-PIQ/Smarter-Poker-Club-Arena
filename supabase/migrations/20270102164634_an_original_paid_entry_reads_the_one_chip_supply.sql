-- 20270102164634_an_original_paid_entry_reads_the_one_chip_supply.sql
--
-- AN ORIGINAL PAID ENTRY READS THE ONE CHIP SUPPLY (2027-01-02)
--
-- fn_ca_resume_original_paid_tournament_entry is the third function that added
-- up entries, rebuys and add-ons for itself (the rebuy seat was the second,
-- 20270102162944). It compares its sum with fn_ca_tournament_chip_supply and
-- refuses with ORIGINAL_PAID_SUPPLY_PROOF_CHANGED when they differ. Since
-- 20261230225908 the one supply counts the Early Bird bonus and this sum does
-- not, so a paid player in an event that gave the bonus could never be put back
-- in the chair. Nobody has met it: the function has run once, on 2026-09-18, in
-- an event without the bonus.
--
-- It now takes the funded supply from fn_ca_tournament_chip_supply, less the
-- chips a felt acknowledgement records, which its receipt keeps apart. In an
-- event without the bonus every number is what it was. The comparison goes with
-- the second sum it compared. No stack, wallet, ledger or receipt row is written.
--
-- Regression: tests/unit/theSeatDoorsAskTheOneQuestion.pg.test.ts.
--
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_resume_original_paid_tournament_entry(uuid,jsonb)'::regprocedure)) = 'c5282c87d4fc290705370582b664cd9a'

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $paid_entry$
DECLARE
  c_sig constant regprocedure := 'public.fn_ca_resume_original_paid_tournament_entry(uuid,jsonb)'::regprocedure;
  c_old1 constant text := $o1$ -- Funded scoring supply is the unchanged assignment owner's raw roster cap.
 -- A prior felt acknowledgement is separate evidence, never another purchase.
 SELECT (count(*)*COALESCE(tour.starting_chips,0))
       +(COALESCE(sum(p.rebuys),0)*COALESCE(tour.rebuy_chips,0))
       +(count(*) FILTER (WHERE p.add_on)*COALESCE(tour.addon_chips,0))
 INTO supply FROM public.tournament_players p WHERE p.tournament_id=t;
$o1$;
  c_new1 constant text := $n1$ -- The one chip supply (2027-01-02), never a count of its own: a second sum
 -- here left out the Early Bird bonus. A prior felt acknowledgement is separate
 -- evidence, never another purchase, so it is taken back out below.
$n1$;
  c_old2 constant text := $o2$ acknowledged_supply:=public.fn_ca_tournament_chip_supply(t);
$o2$;
  c_new2 constant text := $n2$ acknowledged_supply:=public.fn_ca_tournament_chip_supply(t);
 supply:=acknowledged_supply-COALESCE((acknowledgement->>'chips')::numeric,0);
$n2$;
  c_old3 constant text := $o3$ OR acknowledged_supply IS DISTINCT FROM supply+COALESCE((acknowledgement->>'chips')::numeric,0) THEN
$o3$;
  c_new3 constant text := $n3$ OR supply<=0 THEN
$n3$;
  v_def text := pg_get_functiondef(c_sig);
  v_before record;
BEGIN
  IF md5(v_def) <> '313a3447d93ec34b8720205a4d3b8a33' THEN
    RAISE EXCEPTION '% is not the pinned text (md5 %)', c_sig, md5(v_def);
  END IF;
  IF NOT ((length(v_def)-length(replace(v_def,c_old1,'')))/length(c_old1)=1 AND (length(v_def)-length(replace(v_def,c_old2,'')))/length(c_old2)=1 AND (length(v_def)-length(replace(v_def,c_old3,'')))/length(c_old3)=1) THEN
    RAISE EXCEPTION '% does not hold each edited line exactly once', c_sig;
  END IF;
  SELECT p.proacl::text AS acl, p.proowner, p.prosecdef, p.proconfig
    INTO v_before FROM pg_proc p WHERE p.oid = c_sig;

  EXECUTE replace(replace(replace(v_def, c_old1, c_new1), c_old2, c_new2), c_old3, c_new3);

  IF md5(pg_get_functiondef(c_sig)) <> 'c5282c87d4fc290705370582b664cd9a' THEN
    RAISE EXCEPTION '% does not read back as the postimage (md5 %)', c_sig, md5(pg_get_functiondef(c_sig));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = c_sig
                    AND p.proacl::text IS NOT DISTINCT FROM v_before.acl
                    AND p.proowner = v_before.proowner
                    AND p.prosecdef = v_before.prosecdef
                    AND p.proconfig IS NOT DISTINCT FROM v_before.proconfig) THEN
    RAISE EXCEPTION '% owner, security, settings or grants moved', c_sig;
  END IF;
END $paid_entry$;

COMMIT;
