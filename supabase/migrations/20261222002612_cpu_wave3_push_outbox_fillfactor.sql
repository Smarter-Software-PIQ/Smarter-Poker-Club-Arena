-- Wave 3 metadata-only fillfactor = 80 on public.push_outbox (2026-12-22)
-- IRREVERSIBLE: no
--
-- Enables Heap-Only Tuple (HOT) updates on public.push_outbox (22,194 pages,
-- 101,274 updates at 0.0% HOT across 11 B-tree indexes). Kept in a standalone
-- migration so notification/referral PG17 chain harnesses replay it cleanly.
--
-- @live-proof: EXISTS (SELECT 1 FROM pg_class c WHERE c.oid = 'public.push_outbox'::regclass AND c.reloptions @> ARRAY['fillfactor=80'])

BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

ALTER TABLE public.push_outbox SET (fillfactor = 80);

COMMIT;
