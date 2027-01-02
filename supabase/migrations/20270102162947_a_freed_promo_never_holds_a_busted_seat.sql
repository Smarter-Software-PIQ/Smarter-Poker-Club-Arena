-- 20270102162947_a_freed_promo_never_holds_a_busted_seat.sql
--
-- A FREED PROMO NEVER HOLDS A BUSTED SEAT (2027-01-02)
--
-- On 2027-01-01 from 12:23 to 12:26 PM Chicago htownshane's chair at a KINGS
-- CLUB NLH 0.05/0.10 table (2bd24088) could not be given up: eight refusals
-- with promo_position_left_behind_by_seat_move, two of them his own Leave. He
-- had lost his last 6.12 in hand 64096701, so no chips were owed, and the chair
-- was released at 12:27 PM.
--
-- His 25.00 promo had been spent at 12:21 PM. Four small promos (8.21) were
-- left whose fees he had already paid, so their chips were free. Such a grant
-- stays open until the promo sweep closes it, which ran at 12:34 PM. The hand
-- commit asks fn_ca_promo_locked_at, which does not count a met grant, so it
-- rightly took nothing from them; this guard asked only "is the grant still
-- open", called the same free chips locked, and refused because he was also
-- seated at another table.
--
-- The guard now asks the question the hand commit asks: principal through
-- fn_ca_promo_locked_at, and winnings without the grants an override freed, as
-- fn_ca_promo_profit_locked_at reads them. A move that leaves a locked position
-- behind is refused exactly as before. No promo, wallet or seat row is written.
--
-- Regression: tests/unit/theSeatDoorsAskTheOneQuestion.pg.test.ts on real
-- PostgreSQL, the installed preimage refusing and the postimage releasing.
--
-- @live-proof: md5(pg_get_functiondef('smarter_private.fn_moved_seat_leaves_no_locked_promo_position()'::regprocedure)) = '4c6d050e2b38bd68cae990f822c6ab76'

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $freed_promo$
DECLARE
  c_sig constant regprocedure := 'smarter_private.fn_moved_seat_leaves_no_locked_promo_position()'::regprocedure;
  c_old1 constant text := $o1$  IF EXISTS (SELECT 1 FROM public.ca_promo_principal_custody c
               JOIN public.ca_promo_play_through_grants g ON g.id = c.grant_id
              WHERE g.user_id = u AND g.closed_at IS NULL
                AND c.kind = 'table_stack' AND c.entity_id = t AND c.amount > 0)
$o1$;
  c_new1 constant text := $n1$  -- Locked is what the hand commit calls locked (2027-01-02). A grant its fees
  -- have met is still open until the sweep closes it, and its chips are free.
  IF EXISTS (SELECT 1 FROM (SELECT DISTINCT g.club_id
                FROM public.ca_promo_principal_custody c
                JOIN public.ca_promo_play_through_grants g ON g.id = c.grant_id
               WHERE g.user_id = u AND g.closed_at IS NULL
                 AND c.kind = 'table_stack' AND c.entity_id = t AND c.amount > 0) q
              WHERE public.fn_ca_promo_locked_at(q.club_id, u, 'table_stack', t) > 0)
$n1$;
  c_old2 constant text := $o2$              WHERE c.user_id = u AND c.kind = 'table_stack' AND c.entity_id = t AND c.amount > 0)
  OR EXISTS (SELECT 1 FROM public.ca_promo_integrity_custody c
$o2$;
  c_new2 constant text := $n2$              WHERE c.user_id = u AND c.kind = 'table_stack' AND c.entity_id = t AND c.amount > 0
                AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = c.grant_id))
  OR EXISTS (SELECT 1 FROM public.ca_promo_integrity_custody c
$n2$;
  v_def text := pg_get_functiondef(c_sig);
  v_before record;
BEGIN
  IF md5(v_def) <> 'd204597ebed5d963b09b6871ef1da95b' THEN
    RAISE EXCEPTION '% is not the pinned text (md5 %)', c_sig, md5(v_def);
  END IF;
  IF NOT ((length(v_def)-length(replace(v_def,c_old1,'')))/length(c_old1)=1 AND (length(v_def)-length(replace(v_def,c_old2,'')))/length(c_old2)=1) THEN
    RAISE EXCEPTION '% does not hold each edited line exactly once', c_sig;
  END IF;
  SELECT p.proacl::text AS acl, p.proowner, p.prosecdef, p.proconfig
    INTO v_before FROM pg_proc p WHERE p.oid = c_sig;

  EXECUTE replace(replace(v_def, c_old1, c_new1), c_old2, c_new2);

  IF md5(pg_get_functiondef(c_sig)) <> '4c6d050e2b38bd68cae990f822c6ab76' THEN
    RAISE EXCEPTION '% does not read back as the postimage (md5 %)', c_sig, md5(pg_get_functiondef(c_sig));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = c_sig
                    AND p.proacl::text IS NOT DISTINCT FROM v_before.acl
                    AND p.proowner = v_before.proowner
                    AND p.prosecdef = v_before.prosecdef
                    AND p.proconfig IS NOT DISTINCT FROM v_before.proconfig) THEN
    RAISE EXCEPTION '% owner, security, settings or grants moved', c_sig;
  END IF;
END $freed_promo$;

COMMIT;
