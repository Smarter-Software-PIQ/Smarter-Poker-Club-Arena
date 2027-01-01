-- 20261227023219_a_refund_of_spent_promo_chips_never_reads_a_date
--
-- @replaces-md5: public.fn_ca_promo_refund_successor_grant(uuid,numeric,text,text,uuid)=66d5c9a244aa7282b8e6e7d9a59fb4cc
-- @replaces-md5: public.fn_ca_promo_restore_refunded_entry_cost(uuid,text,numeric,uuid,uuid)=0d25b55e6dbe05807f1e7f8667081720
-- @replaces-md5: public.fn_ca_promo_returned_ticket_principal_fee(uuid,uuid,uuid)=63d4da240f397fc9899c18a898d2139a
-- @live-proof: SELECT count(*) = 3 AND bool_and(position('NO_DATE_20261226' IN p.prosrc) > 0) FROM pg_proc p WHERE p.oid IN ('public.fn_ca_promo_refund_successor_grant(uuid,numeric,text,text,uuid)'::regprocedure, 'public.fn_ca_promo_restore_refunded_entry_cost(uuid,text,numeric,uuid,uuid)'::regprocedure, 'public.fn_ca_promo_returned_ticket_principal_fee(uuid,uuid,uuid)'::regprocedure)
-- @probe-exempt: public.fn_ca_promo_refund_successor_grant moves promo custody inside a refund; played on an isolated PostgreSQL in tests/a-refund-of-spent-promo-chips-never-reads-a-date.law.test.ts
-- @probe-exempt: public.fn_ca_promo_restore_refunded_entry_cost needs a real refund credit; one CASE arm changes, pinned by the same law
-- @probe-exempt: public.fn_ca_promo_returned_ticket_principal_fee needs a real refund ticket; one CASE arm changes, pinned by the same law
--
-- THE RULE (owner, December 26, 2026, 8:29 PM Central): promo chips never used in
-- 7 days expire; one cent played and they never do. #14655 removes the 30-day date
-- and lets no open promo carry one.
--
-- WHAT WOULD BREAK. A player spends a promo on an entry, the promo closes as spent,
-- and the entry is refunded. The refund opens a new promo for those chips, and it
-- did two things with the old date:
--   1. copied it. About 40,000 spent promos still carry one, so the new promo would
--      be refused, and the whole refund with it;
--   2. asked whether it was still ahead. A blank date is not ahead, so the chips of
--      every promo from now on would go to the promo fund and not to the player.
--
-- WHAT THIS CHANGES. A spent promo was played, so its refund always goes back to the
-- player, under a promo with no date. Every other test before a new promo is written
-- is unchanged, and so are the grants. No chips move in this file. It is correct with
-- or without #14655 and installs first.

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $no_date$
DECLARE
  r record;
  v_def text;
  v_acl aclitem[];
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('public.fn_ca_promo_refund_successor_grant(uuid,numeric,text,text,uuid)', '66d5c9a244aa7282b8e6e7d9a59fb4cc',
       'g.close_reason IS DISTINCT FROM ''spent'' OR g.expires_at <= granted',
       'g.close_reason IS DISTINCT FROM ''spent'' /* NO_DATE_20261226: it was played, so it never expires */'),
      ('public.fn_ca_promo_refund_successor_grant(uuid,numeric,text,text,uuid)', NULL,
       'granted, g.expires_at)', 'granted, NULL)'),
      ('public.fn_ca_promo_restore_refunded_entry_cost(uuid,text,numeric,uuid,uuid)', '0d25b55e6dbe05807f1e7f8667081720',
       'WHEN g.close_reason = ''spent'' AND g.expires_at > clock_timestamp() THEN ''successor''',
       'WHEN g.close_reason = ''spent'' /* NO_DATE_20261226 */ THEN ''successor'''),
      ('public.fn_ca_promo_returned_ticket_principal_fee(uuid,uuid,uuid)', '63d4da240f397fc9899c18a898d2139a',
       'WHEN r.close_reason=''spent'' AND r.expires_at>clock_timestamp() THEN ''successor''',
       'WHEN r.close_reason=''spent'' /* NO_DATE_20261226 */ THEN ''successor''')
    ) AS edits(fn, preimage, was, becomes)
  LOOP
    SELECT pg_get_functiondef(p.oid), p.proacl INTO STRICT v_def, v_acl
      FROM pg_catalog.pg_proc p
     WHERE p.oid = r.fn::regprocedure AND (r.preimage IS NULL OR md5(p.prosrc) = r.preimage);
    IF length(v_def) - length(replace(v_def, r.was, '')) <> length(r.was) THEN
      RAISE EXCEPTION '% does not hold the words this migration read', r.fn USING ERRCODE = '55000';
    END IF;
    EXECUTE replace(v_def, r.was, r.becomes);
    IF (SELECT p.proacl FROM pg_catalog.pg_proc p WHERE p.oid = r.fn::regprocedure) IS DISTINCT FROM v_acl THEN
      RAISE EXCEPTION '% changed who may call it', r.fn USING ERRCODE = '55000';
    END IF;
  END LOOP;
END;
$no_date$;

COMMIT;
