-- 20261215201459_wave3_thaw_index_sargability_and_rebuy_hot_path_indexes
--
-- Reserved by scripts/reserve-migration-version.sh on 2026-12-15 20:14:59 UTC.
--
-- WAVE 3C: SARGABLE THAW BOUNDARY PREDICATES + HOT-PATH REBUY/PROMO/CAPTURE INDEXES (2026-12-15).
--
-- Root causes measured on production Postgres 2XL (kuklfnapbkmacvwxktbh) after Wave 1 & Wave 2C:
--
--   1. public.fn_active_maintenance_release_boundary() & public.fn_ca_table_stall_watch_tick(bigint):
--      Wave 2C created idx_engine_maintenance_thaws_release_target ON
--      public.engine_maintenance_thaws (release_target_at) WHERE contract_version = 3,
--      and the stall-watch ingest function immediately switched to it (237,510 index scans).
--      However fn_active_maintenance_release_boundary() (called by fn_platform_frozen() on
--      every money write) still wrote `t.release_target_at > clock_timestamp()`. Because
--      clock_timestamp() is VOLATILE, Postgres could not turn it into an Index Cond:
--      EXPLAIN (ANALYZE, BUFFERS) live on production still scanned all 1,469 v3 thaw rows
--      with `Filter: (release_target_at > clock_timestamp())`, 218 heap fetches, 142 buffers,
--      and 1.312 ms per call. Binding `v_now := clock_timestamp();` in PL/pgSQL turns the
--      predicate into `Index Cond: (release_target_at > $1)` -> 0 rows filtered, 0 heap
--      fetches, 2 shared buffer hits, 0.022 ms (60x faster, 71x less I/O), while preserving
--      exact real-time wall-clock semantics (not transaction-start now()). Same fix applied
--      to both v3 thaw checks in fn_ca_table_stall_watch_tick(bigint) with post-HTTP refresh.
--
--   2. public.horse_observation_capture_work dequeue index mismatch:
--      fn_claim_horse_observation_capture filters `state NOT IN ('admitted','captured')`
--      including retryable `state = 'gap'` rows, ordered by `(created_at, request_key)`.
--      Wave 2C's idx_horse_capture_pending_order filtered `WHERE state IN ('queued','leased')`
--      and got only 1 scan while horse_capture_unfinished took 74,535 scans + in-memory sort.
--      Replace with idx_horse_capture_unfinished_order matching the exact predicate and order,
--      and drop idx_horse_capture_pending_order and unused idx_ca_promo_profit_head_components_tourn_user.
--
--   3. Missing hot-path tournament rebuy/promo/payout & covering messenger indexes:
--      - ca_promo_integrity_event_lots(charge_ledger_id)
--      - ca_promo_profit_event_lots(charge_ledger_id)
--      - ca_promo_event_principal_lots(charge_ledger_id) (unfiltered for zero-remaining lookups)
--      - tournament_paid_stack_custody_receipts(tournament_id, user_id, transaction_id) WHERE state = 'reserved'
--      - tournament_payouts(tournament_id, user_id) WHERE terminal_closed_at IS NULL AND paid_at IS NULL AND amount > 0
--      - accounting_conversations(conversation_id) INCLUDE (sender_id, recipient_id) for Index-Only Scans
--        (keeping idx_accounting_conversations_conversation_id intact).
--
-- @replaces-md5: public.fn_active_maintenance_release_boundary()=05b537b57c9f51a5164e20a1cd0e67e0
-- @replaces-md5: public.fn_ca_table_stall_watch_tick(bigint)=980cdfbbe5a92639073a394d8c824f56
-- @replaces-md5: smarter_private.original_inventory_proof_sources_match()=4c071fd9f434ab6ca1da7830dc997644
-- @probe-exempt: public.fn_ca_table_stall_watch_tick calls extensions.http_get('https://engine.smarter.poker/metrics') outside the transaction when not frozen
-- @live-proof: (SELECT (SELECT count(*) = 7 FROM pg_catalog.pg_index i JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND i.indisvalid AND i.indisready AND i.indislive AND c.relname IN ('idx_horse_capture_unfinished_order', 'idx_ca_promo_integrity_event_lots_charge', 'idx_ca_promo_profit_event_lots_charge', 'idx_ca_promo_event_principal_lots_charge_all', 'idx_tournament_paid_stack_custody_receipts_reserved', 'idx_tournament_payouts_tourn_user_unpaid', 'idx_accounting_conversations_conv_parties_cover')) AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname IN ('idx_horse_capture_pending_order', 'idx_ca_promo_profit_head_components_tourn_user')) AND md5(pg_get_functiondef('public.fn_active_maintenance_release_boundary()'::regprocedure)) = 'cfbf54996273ce2c33e29ebb8023520f' AND md5(pg_get_functiondef('public.fn_ca_table_stall_watch_tick(bigint)'::regprocedure)) = 'b9ea228e49fbe79328565997eb3a4d3f' AND md5(pg_get_functiondef('smarter_private.original_inventory_proof_sources_match()'::regprocedure)) = '42c261945f2b137a285ff3cfd57894ab' AND smarter_private.original_inventory_proof_sources_match() IS TRUE)

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_horse_capture_unfinished_order
  ON public.horse_observation_capture_work (created_at, request_key)
  WHERE state NOT IN ('admitted', 'captured');

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_ca_promo_integrity_event_lots_charge
  ON public.ca_promo_integrity_event_lots (charge_ledger_id);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_ca_promo_profit_event_lots_charge
  ON public.ca_promo_profit_event_lots (charge_ledger_id);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_ca_promo_event_principal_lots_charge_all
  ON public.ca_promo_event_principal_lots (charge_ledger_id);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_tournament_paid_stack_custody_receipts_reserved
  ON public.tournament_paid_stack_custody_receipts (tournament_id, user_id, transaction_id)
  WHERE state = 'reserved';

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_tournament_payouts_tourn_user_unpaid
  ON public.tournament_payouts (tournament_id, user_id)
  WHERE terminal_closed_at IS NULL AND paid_at IS NULL AND amount > 0;

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_accounting_conversations_conv_parties_cover
  ON public.accounting_conversations (conversation_id)
  INCLUDE (sender_id, recipient_id);

BEGIN;

SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

-- 1. Confirm all 7 concurrent indexes built cleanly and are valid, ready, and live.
DO $verify_indexes$
DECLARE
  v_valid_count integer;
BEGIN
  SELECT count(*)::integer
    INTO v_valid_count
    FROM pg_catalog.pg_index i
    JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public'
     AND i.indisvalid
     AND i.indisready
     AND i.indislive
     AND c.relname IN (
       'idx_horse_capture_unfinished_order',
       'idx_ca_promo_integrity_event_lots_charge',
       'idx_ca_promo_profit_event_lots_charge',
       'idx_ca_promo_event_principal_lots_charge_all',
       'idx_tournament_paid_stack_custody_receipts_reserved',
       'idx_tournament_payouts_tourn_user_unpaid',
       'idx_accounting_conversations_conv_parties_cover'
     );

  IF v_valid_count <> 7 THEN
    RAISE EXCEPTION 'wave3_thaw_and_rebuy_indexes invalid: expected 7 valid indexes, found %', v_valid_count;
  END IF;
END $verify_indexes$;

-- 2. Drop the 2 superseded/unused Wave 2C indexes after their replacements are live.
DROP INDEX IF EXISTS public.idx_horse_capture_pending_order;
DROP INDEX IF EXISTS public.idx_ca_promo_profit_head_components_tourn_user;

-- 3. Make public.fn_active_maintenance_release_boundary() sargable on
--    idx_engine_maintenance_thaws_release_target by binding clock_timestamp()
--    to local v_now instead of evaluating volatile clock_timestamp() per row.
DO $edit_release_boundary$
DECLARE
  v_sig constant regprocedure :=
    'public.fn_active_maintenance_release_boundary()'::regprocedure;
  v_def text := pg_get_functiondef(v_sig);
  v_old_decl constant text := $o1$  v_release_target timestamptz;$o1$;
  v_new_decl constant text := $n1$  v_release_target timestamptz;
  v_now timestamptz;$n1$;
  v_old_q constant text := $o2$  SELECT max(t.release_target_at) INTO v_release_target
    FROM (SELECT t.release_target_at, t.shifted
            FROM public.engine_maintenance_thaws t
           WHERE t.contract_version = 3
             AND t.release_target_at > clock_timestamp()
          OFFSET 0) t$o2$;
  v_new_q constant text := $n2$  -- PERF (2026-12-15, Wave 3C): bind clock_timestamp() into v_now so Postgres
  -- uses Index Cond (release_target_at > $1) on idx_engine_maintenance_thaws_release_target
  -- instead of evaluating volatile clock_timestamp() as a Filter across every v3 row.
  v_now := clock_timestamp();
  SELECT max(t.release_target_at) INTO v_release_target
    FROM (SELECT t.release_target_at, t.shifted
            FROM public.engine_maintenance_thaws t
           WHERE t.contract_version = 3
             AND t.release_target_at > v_now
          OFFSET 0) t$n2$;
  v_hits_decl integer;
  v_hits_q integer;
BEGIN
  IF md5(v_def) = 'cfbf54996273ce2c33e29ebb8023520f' THEN
    RETURN; -- already installed
  END IF;
  IF md5(v_def) IS DISTINCT FROM '05b537b57c9f51a5164e20a1cd0e67e0' THEN
    RAISE EXCEPTION 'preimage of fn_active_maintenance_release_boundary changed: got %', md5(v_def)
      USING ERRCODE = '55000';
  END IF;
  v_hits_decl := (length(v_def) - length(replace(v_def, v_old_decl, ''))) / length(v_old_decl);
  IF v_hits_decl <> 1 THEN
    RAISE EXCEPTION 'fn_active_maintenance_release_boundary decl anchor found %, expected 1', v_hits_decl
      USING ERRCODE = '55000';
  END IF;
  v_hits_q := (length(v_def) - length(replace(v_def, v_old_q, ''))) / length(v_old_q);
  IF v_hits_q <> 1 THEN
    RAISE EXCEPTION 'fn_active_maintenance_release_boundary query anchor found %, expected 1', v_hits_q
      USING ERRCODE = '55000';
  END IF;
  v_def := replace(v_def, v_old_decl, v_new_decl);
  v_def := replace(v_def, v_old_q, v_new_q);
  EXECUTE v_def;
END $edit_release_boundary$;

-- 4. Make both v3 thaw checks in public.fn_ca_table_stall_watch_tick(bigint)
--    sargable on idx_engine_maintenance_thaws_release_target using v_now,
--    refreshing v_now immediately after http_get before the second freeze check.
DO $edit_stall_watch$
DECLARE
  v_sig constant regprocedure :=
    'public.fn_ca_table_stall_watch_tick(bigint)'::regprocedure;
  v_def text := pg_get_functiondef(v_sig);
  v_old_post_http constant text := $o1$  IF v_status IS DISTINCT FROM 200 THEN
    RETURN public.fn_ca_table_stall_watch_failed(v_now, 'metrics returned HTTP ' || COALESCE(v_status::text, 'none'), v_status);
  END IF;
  IF public.fn_platform_frozen() AND ($o1$;
  v_new_post_http constant text := $n1$  IF v_status IS DISTINCT FROM 200 THEN
    RETURN public.fn_ca_table_stall_watch_failed(v_now, 'metrics returned HTTP ' || COALESCE(v_status::text, 'none'), v_status);
  END IF;
  v_now := clock_timestamp();
  IF public.fn_platform_frozen() AND ($n1$;
  v_old_thaw constant text := $o2$        AND t.freeze_started_at <= clock_timestamp()
        AND t.release_target_at > clock_timestamp()$o2$;
  v_new_thaw constant text := $n2$        AND t.freeze_started_at <= v_now
        AND t.release_target_at > v_now$n2$;
  v_hits_post integer;
  v_hits_thaw integer;
BEGIN
  IF md5(v_def) = 'b9ea228e49fbe79328565997eb3a4d3f' THEN
    RETURN; -- already installed
  END IF;
  IF md5(v_def) IS DISTINCT FROM '980cdfbbe5a92639073a394d8c824f56' THEN
    RAISE EXCEPTION 'preimage of fn_ca_table_stall_watch_tick changed: got %', md5(v_def)
      USING ERRCODE = '55000';
  END IF;
  v_hits_post := (length(v_def) - length(replace(v_def, v_old_post_http, ''))) / length(v_old_post_http);
  IF v_hits_post <> 1 THEN
    RAISE EXCEPTION 'fn_ca_table_stall_watch_tick post-http anchor found %, expected 1', v_hits_post
      USING ERRCODE = '55000';
  END IF;
  v_hits_thaw := (length(v_def) - length(replace(v_def, v_old_thaw, ''))) / length(v_old_thaw);
  IF v_hits_thaw <> 2 THEN
    RAISE EXCEPTION 'fn_ca_table_stall_watch_tick thaw anchor found %, expected 2', v_hits_thaw
      USING ERRCODE = '55000';
  END IF;
  v_def := replace(v_def, v_old_post_http, v_new_post_http);
  v_def := replace(v_def, v_old_thaw, v_new_thaw);
  EXECUTE v_def;
END $edit_stall_watch$;

-- 5. Move the pinned MD5 of public.fn_active_maintenance_release_boundary() inside
--    smarter_private.original_inventory_proof_sources_match() atomically in the
--    same transaction, preserving ACL and verifying the full 69-function seal.
DO $patch_proof_pins$
DECLARE
  v_oid constant regprocedure :=
    'smarter_private.original_inventory_proof_sources_match()'::regprocedure;
  v_def text;
  v_acl text;
  v_old_entry constant text :=
    $$('public.fn_active_maintenance_release_boundary()','05b537b57c9f51a5164e20a1cd0e67e0')$$;
  v_new_entry constant text :=
    $$('public.fn_active_maintenance_release_boundary()','cfbf54996273ce2c33e29ebb8023520f')$$;
  v_hits integer;
BEGIN
  SELECT pg_get_functiondef(p.oid), p.proacl::text
    INTO v_def, v_acl
    FROM pg_catalog.pg_proc p
   WHERE p.oid = v_oid;

  IF md5(v_def) = '42c261945f2b137a285ff3cfd57894ab' THEN
    RETURN; -- already installed
  END IF;
  IF md5(v_def) IS DISTINCT FROM '4c071fd9f434ab6ca1da7830dc997644' THEN
    RAISE EXCEPTION 'preimage of original_inventory_proof_sources_match changed: got %', md5(v_def)
      USING ERRCODE = '55000';
  END IF;
  v_hits := (length(v_def) - length(replace(v_def, v_old_entry, ''))) / length(v_old_entry);
  IF v_hits <> 1 THEN
    RAISE EXCEPTION 'proof_pin_anchor_not_unique: found %, expected 1', v_hits
      USING ERRCODE = '55000';
  END IF;
  EXECUTE replace(v_def, v_old_entry, v_new_entry);
  IF (SELECT p.proacl::text FROM pg_catalog.pg_proc p WHERE p.oid = v_oid) IS DISTINCT FROM v_acl THEN
    RAISE EXCEPTION 'proof_pin_acl_changed' USING ERRCODE = '55000';
  END IF;
  IF smarter_private.original_inventory_proof_sources_match() IS NOT TRUE THEN
    RAISE EXCEPTION 'original_inventory_proof_sources_match_failed_after_pin_move'
      USING ERRCODE = '55000';
  END IF;
END $patch_proof_pins$;

-- 6. Declare and assert the exact post-image MD5s left installed.
DO $post$
DECLARE
  v_boundary text := md5(pg_get_functiondef(
    'public.fn_active_maintenance_release_boundary()'::regprocedure
  ));
  v_stall text := md5(pg_get_functiondef(
    'public.fn_ca_table_stall_watch_tick(bigint)'::regprocedure
  ));
  v_proof text := md5(pg_get_functiondef(
    'smarter_private.original_inventory_proof_sources_match()'::regprocedure
  ));
BEGIN
  IF v_boundary IS DISTINCT FROM 'cfbf54996273ce2c33e29ebb8023520f' THEN
    RAISE EXCEPTION 'postimage of fn_active_maintenance_release_boundary drifted: got %', v_boundary
      USING ERRCODE = '55000';
  END IF;
  IF v_stall IS DISTINCT FROM 'b9ea228e49fbe79328565997eb3a4d3f' THEN
    RAISE EXCEPTION 'postimage of fn_ca_table_stall_watch_tick drifted: got %', v_stall
      USING ERRCODE = '55000';
  END IF;
  IF v_proof IS DISTINCT FROM '42c261945f2b137a285ff3cfd57894ab' THEN
    RAISE EXCEPTION 'postimage of original_inventory_proof_sources_match drifted: got %', v_proof
      USING ERRCODE = '55000';
  END IF;
END $post$;

-- 7. Execute both patched non-external functions before COMMIT in an unwound
--    subtransaction to prove the rewritten bodies run cleanly.
-- @probe-for: public.fn_active_maintenance_release_boundary
-- @probe-for: smarter_private.original_inventory_proof_sources_match
DO $probe$
DECLARE
  v_res timestamptz;
  v_ok boolean;
BEGIN
  v_res := public.fn_active_maintenance_release_boundary();
  v_ok := smarter_private.original_inventory_proof_sources_match();
  IF v_ok IS NOT TRUE THEN
    RAISE EXCEPTION 'original_inventory_proof_sources_match probe returned %', v_ok;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
