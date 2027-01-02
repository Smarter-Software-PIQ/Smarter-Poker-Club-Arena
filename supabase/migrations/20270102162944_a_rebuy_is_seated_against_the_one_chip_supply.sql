-- 20270102162944_a_rebuy_is_seated_against_the_one_chip_supply.sql
--
-- A REBUY IS SEATED AGAINST THE ONE CHIP SUPPLY (2027-01-02)
--
-- On 2026-12-31 (Chicago) three players in two Alaska Aces events were refused
-- a rebuy, six tries in all, with "paid rebuy could not commit its chosen seat:
-- tournament_chip_conservation": jp88 in NEW YEARS EVE Bounty Hunter (d3d9039f,
-- 5:15 PM), Trickdog85 (6:53 PM) and robertwarren15 (7:17 and 7:18 PM) in
-- QUICKSHOP NEW YEARS TURBO (8f731583). Nobody was charged: the seat and the
-- purchase are one transaction and it rolled back. Each of them was out.
--
-- fn_ca_assign_tournament_player_seat_locked counted the chips bought in with a
-- sum of its own (entries, rebuys, add-ons) that left out the Early Bird bonus.
-- The Turbo had six entries of 10,000 and one 1,000 bonus: 61,000 on the felt,
-- and a 10,000 rebuy made 71,000 against a count of 70,000. Any rebuy that
-- opens a new chair in an event that paid a bonus was refused, by construction.
--
-- 20261230225908 taught the bonus to fn_ca_tournament_chip_supply, which the
-- felt guard, the purchase and the conservation check read. This door kept its
-- own copy of the sum, so the same defect stayed one call further on.
--
-- The copy is removed: the door reads fn_ca_tournament_chip_supply. That also
-- counts chips in tournament_felt_supply_acknowledgements, as the felt guard
-- does, so the original-purchase receipt is matched on the acknowledged supply
-- it recorded, the same comparison the felt guard makes. A chip nobody was
-- given is still refused. No stack, wallet, ledger or roster row is written.
--
-- Regression: tests/unit/theSeatDoorsAskTheOneQuestion.pg.test.ts on
-- real PostgreSQL, the installed preimage refusing and the postimage seating.
--
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_assign_tournament_player_seat_locked(uuid,uuid,uuid,integer)'::regprocedure)) = '113d27f92d9be673121c5b6484ca72f0'

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $one_supply$
DECLARE
  c_sig constant regprocedure := 'public.fn_ca_assign_tournament_player_seat_locked(uuid,uuid,uuid,integer)'::regprocedure;
  c_old1 constant text := $o1$    SELECT (count(*)*COALESCE(v_t.starting_chips,0))
           +(COALESCE(sum(tp2.rebuys),0)*COALESCE(v_t.rebuy_chips,0))
           +(count(*) FILTER (WHERE tp2.add_on)*COALESCE(v_t.addon_chips,0))
      INTO v_cap_chips
      FROM public.tournament_players tp2
     WHERE tp2.tournament_id=p_tournament_id;
$o1$;
  c_new1 constant text := $n1$    -- The one chip supply (2027-01-02): the felt guard and the purchase read
    -- this function too. A second count here left out the Early Bird bonus.
    v_cap_chips:=public.fn_ca_tournament_chip_supply(p_tournament_id);
$n1$;
  c_old2 constant text := $o2$r.funded_supply=v_cap_chips$o2$;
  c_new2 constant text := $n2$(r.expected->>'acknowledged_supply')::numeric=v_cap_chips$n2$;
  v_def text := pg_get_functiondef(c_sig);
  v_before record;
BEGIN
  IF md5(v_def) <> 'c83851e8368aac76fd055357943041a7' THEN
    RAISE EXCEPTION '% is not the pinned text (md5 %)', c_sig, md5(v_def);
  END IF;
  IF NOT ((length(v_def)-length(replace(v_def,c_old1,'')))/length(c_old1)=1 AND (length(v_def)-length(replace(v_def,c_old2,'')))/length(c_old2)=1) THEN
    RAISE EXCEPTION '% does not hold each edited line exactly once', c_sig;
  END IF;
  SELECT p.proacl::text AS acl, p.proowner, p.prosecdef, p.proconfig
    INTO v_before FROM pg_proc p WHERE p.oid = c_sig;

  EXECUTE replace(replace(v_def, c_old1, c_new1), c_old2, c_new2);

  IF md5(pg_get_functiondef(c_sig)) <> '113d27f92d9be673121c5b6484ca72f0' THEN
    RAISE EXCEPTION '% does not read back as the postimage (md5 %)', c_sig, md5(pg_get_functiondef(c_sig));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = c_sig
                    AND p.proacl::text IS NOT DISTINCT FROM v_before.acl
                    AND p.proowner = v_before.proowner
                    AND p.prosecdef = v_before.prosecdef
                    AND p.proconfig IS NOT DISTINCT FROM v_before.proconfig) THEN
    RAISE EXCEPTION '% owner, security, settings or grants moved', c_sig;
  END IF;
END $one_supply$;

COMMIT;
