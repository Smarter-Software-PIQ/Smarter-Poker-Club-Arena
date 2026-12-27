-- 20261227044853_the_open_promo_grants_rule_is_validated
--
-- WHAT THIS CHANGES, AND WHY:
--
-- 20261227002853 (#14655, owner direction 2026-12-26: promo chips never
-- expire) was refused at install on 2026-12-27 04:14Z with
-- migration_applier_claim_unrecorded: it ran as two transactions, and the
-- COMMIT between them fired the applier's deferred claim check before the
-- applier wrote its history row. It was split because its UPDATE of every open
-- grant queues one deferred ca_promo_grant_custody_conserved event per row,
-- and ALTER TABLE ... VALIDATE CONSTRAINT refuses a table with pending events.
--
-- 20261227002853 now adds ca_promo_open_grants_never_expire NOT VALID before
-- its UPDATE, in one transaction. This file, installed after that one is
-- recorded, validates the rule over every row in its own transaction.
--
-- Measured read-only on production 2026-12-27 04:50Z: the rule's scan over
-- ca_promo_play_through_grants reads the open-expiry index, 16,725 rows, 237 ms.
-- VALIDATE CONSTRAINT takes SHARE UPDATE EXCLUSIVE, which blocks neither reads
-- nor writes of the grants.
--
-- @live-proof: EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.ca_promo_play_through_grants'::regclass AND conname = 'ca_promo_open_grants_never_expire' AND convalidated)

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $requires$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.ca_promo_play_through_grants'::regclass
       AND conname = 'ca_promo_open_grants_never_expire'
  ) THEN
    RAISE EXCEPTION 'open-grants-rule-validated: 20261227002853 has not added ca_promo_open_grants_never_expire';
  END IF;
END $requires$;

ALTER TABLE public.ca_promo_play_through_grants
  VALIDATE CONSTRAINT ca_promo_open_grants_never_expire;

COMMIT;
