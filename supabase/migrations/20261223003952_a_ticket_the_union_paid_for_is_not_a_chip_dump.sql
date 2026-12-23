-- @live-proof: (SELECT md5(pg_get_functiondef('public.fn_union_transfer_counts_as_dump(chip_transactions)'::regprocedure)) = 'bf290ea56f2bc2d7966eb44dcdf086d9')
-- 20261223003952_a_ticket_the_union_paid_for_is_not_a_chip_dump.sql
--
-- A TICKET THE UNION PAID FOR IS NOT A CHIP DUMP (2026-12-22).
--
-- On 2026-12-21 the Kings Club offer issued a 35 chip tournament ticket from the
-- union promo wallet. The ledger names the platform's own account as the sender, so
-- the hourly union check read it as one player dumping 35.00 on another and opened a
-- warning on two days (alerts 461981 and 462553).
--
-- fn_union_transfer_counts_as_dump now leaves out a ticket whose funding source is
-- the union promo wallet. In the last 60 days that is one of 849 issued tickets; the
-- 14 paid from a player's wallet and every other transfer are judged as before.
--
-- The check already closes an open warning when it re-reads its transfers and none is
-- a dump, so both warnings close on its next hourly run. Nothing is closed by hand,
-- no row is written and no chips move.
--
-- UNDO: a new migration that removes the added clause.
-- Native proof: scripts/ci/test-a-union-ticket-is-not-a-dump-postgres.py.

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

DO $edit$
DECLARE
  v_sig constant regprocedure := 'public.fn_union_transfer_counts_as_dump(chip_transactions)'::regprocedure;
  v_def text := pg_get_functiondef(v_sig);
  v_old constant text := $o$     -- An agent sending to a player is the agent route, not a dump.
$o$;
  v_new constant text := $n$     -- A TICKET THE UNION PAID FOR IS NOT A PLAYER'S CHIPS (20261223003952): the
     -- sender on it is the platform's own account. One paid from a player's or an
     -- agent's wallet is judged as before.
     AND NOT (p_ct.transaction_type = 'tournament_ticket_issue'
              AND p_ct.metadata->>'funding_source' IS NOT DISTINCT FROM 'union_promo_wallet')
     -- An agent sending to a player is the agent route, not a dump.
$n$;
  v_before text;
BEGIN
  IF md5(v_def) IS DISTINCT FROM 'fbabc2a934ea705f8e5bfcba0764238f' THEN
    RAISE EXCEPTION 'union_ticket_predecessor_changed:%', md5(v_def);
  END IF;
  SELECT concat_ws('|', p.proowner::regrole, p.prosecdef, p.provolatile,
                   array_to_string(p.proconfig, ','), array_to_string(p.proacl, ','))
    INTO v_before FROM pg_proc p WHERE p.oid = v_sig;
  EXECUTE replace(v_def, v_old, v_new);
  IF (SELECT concat_ws('|', p.proowner::regrole, p.prosecdef, p.provolatile,
                       array_to_string(p.proconfig, ','), array_to_string(p.proacl, ','))
        FROM pg_proc p WHERE p.oid = v_sig) IS DISTINCT FROM v_before THEN
    RAISE EXCEPTION 'union_ticket_security_changed';
  END IF;
  IF md5(pg_get_functiondef(v_sig)) IS DISTINCT FROM 'bf290ea56f2bc2d7966eb44dcdf086d9' THEN
    RAISE EXCEPTION 'union_ticket_postimage_refused:%', md5(pg_get_functiondef(v_sig));
  END IF;
END $edit$;

-- @probe-for: public.fn_union_transfer_counts_as_dump
DO $probe$
BEGIN
  PERFORM public.fn_union_transfer_counts_as_dump(ct) FROM public.chip_transactions ct LIMIT 1;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
