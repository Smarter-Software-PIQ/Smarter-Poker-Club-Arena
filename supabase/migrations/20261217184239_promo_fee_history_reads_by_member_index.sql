-- 20261217184239_promo_fee_history_reads_by_member_index
-- @live-proof: (SELECT count(*) = 3 FROM pg_catalog.pg_index i JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname IN ('idx_ca_promo_fee_receipts_member_earned_cover', 'idx_tournament_refund_entitlements_user_source_cover', 'idx_accounting_tournament_fee_sources_member_charged_full_cover') AND i.indisvalid AND i.indisready AND i.indislive)
--
-- PROMO FEE HISTORY READS BY MEMBER INDEX
--
-- Lane C of the 2026-12-17 "Unintended Delay Between Hands" incident (52% of
-- late tournament hands came right after a bust). process_tournament_rebuy
-- averaged 1,184 ms (max 29.8 s) with ~472 disk reads per call, and
-- fn_register_horse_for_tournament_to_target took 3-11 s in the pre-start ramp.
--
-- What the time was. Sampling pg_stat_activity every ~0.3 s for six minutes
-- (18:37-18:43 UTC) caught 316 samples of slow rebuys: 255 were in
-- IO/DataFileRead or IPC/BufferIo while holding the promo fee reader's tables
-- (accounting_tournament_fee_sources, ca_promo_event_fee_consumption_receipts,
-- tournament_refund_entitlements), 23 waited on the event's rebuy lane key
-- behind such a rebuy, and only ~30 were anywhere else. Registration samples
-- showed the same reader.
--
-- Why. 7,400 of the 7,813 open play-through grants belong to horses (66-85
-- grants each since 2026-11-17). Every horse rebuy / late entry changes the
-- grant signature, so the next one finds ca_promo_fee_state_cache stale and
-- fn_ca_promo_fee_state_refresh (or the live reader) recomputes the member's
-- fee history from the first phase (a month). That history is read through
-- narrow indexes and then one random heap page per row:
--
--   fn_ca_promo_original_entry_fee_events (one horse, 376 rows):
--     receipts by ca_promo_original_paid_fee_member     321 heap reads
--     entitlements by source_ledger_id (per row, uuid)  695 reads
--     10,176 ms
--   fn_ca_promo_fee_events sources CTE (169 rows):
--     accounting_tournament_member_charged_cover         172 heap reads
--     (the cover lacks id/rake_record_id/tournament_id/source_charge_ledger_id)
--     3,346 ms
--   whole fn_ca_promo_shared_fee_state_live: 13,997 ms, 1,345 reads.
--
-- On 4XL (64 GB) those month-old pages stayed in memory and the same work was
-- buffer hits. On 2XL (32 GB, shared_buffers 8 GB) they are evicted between
-- a horse's entries, so each refresh pays ~1,300 random reads at the
-- incident's 5-10 ms each, inside the rebuy RPC, and every other rebuy of the
-- same event queues on its lane key behind it.
--
-- Change: three covering btree indexes, built CONCURRENTLY, keyed by the
-- member the readers already filter on, carrying every column they read, so
-- one member's month of history is a handful of contiguous index leaf pages
-- read index-only:
--
--   ca_promo_event_fee_consumption_receipts (club_id, player_id, earned_at)
--     INCLUDE (charge_ledger_id, entitlement_id, gross_fee)
--   tournament_refund_entitlements (user_id, source_ledger_id)
--     INCLUDE (id, tournament_id, refund_wallet_club_id)
--   accounting_tournament_fee_sources (club_id, player_id, charged_at)
--     INCLUDE (rake_credit, id, rake_record_id, tournament_id,
--              source_charge_ledger_id)
--
-- EXPLAIN with hypothetical indexes (hypopg, rolled back) chose Index Only
-- Scan on all three for the production statements. No function, lock, lane,
-- grant or money rule changes; an index cannot change a result. Sizes are
-- under the 1.5M-page bound (heaps 6,839 / 74,543 / 459,518 pages). The older
-- narrower indexes stay: scripts/ci fixtures and other readers name them.
--
-- Hardening: tests/promo-fee-history-reads-by-member-index.law.test.ts.

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_ca_promo_fee_receipts_member_earned_cover
  ON public.ca_promo_event_fee_consumption_receipts (club_id, player_id, earned_at)
  INCLUDE (charge_ledger_id, entitlement_id, gross_fee);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_tournament_refund_entitlements_user_source_cover
  ON public.tournament_refund_entitlements (user_id, source_ledger_id)
  INCLUDE (id, tournament_id, refund_wallet_club_id);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_accounting_tournament_fee_sources_member_charged_full_cover
  ON public.accounting_tournament_fee_sources (club_id, player_id, charged_at)
  INCLUDE (rake_credit, id, rake_record_id, tournament_id, source_charge_ledger_id);

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

DO $verify$
DECLARE v_name text;
BEGIN
  FOREACH v_name IN ARRAY ARRAY['idx_ca_promo_fee_receipts_member_earned_cover',
    'idx_tournament_refund_entitlements_user_source_cover',
    'idx_accounting_tournament_fee_sources_member_charged_full_cover'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid
                    WHERE c.relname=v_name AND c.relnamespace='public'::regnamespace
                      AND i.indisvalid AND i.indisready) THEN
      RAISE EXCEPTION 'index % is missing or invalid', v_name;
    END IF;
  END LOOP;
END
$verify$;

COMMIT;
