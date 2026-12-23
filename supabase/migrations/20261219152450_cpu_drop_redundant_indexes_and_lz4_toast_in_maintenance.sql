-- @install-window: daily-maintenance
-- @locks: public.solved_spots_gold, public.rake_attributions, public.chip_ledger, public.agent_commission_settlements, public.hand_history, public.hand_atomic_commits, public.hand_state_snapshots, public.horse_adaptive_observation_batches, smarter_private.hand_submissions, smarter_private.hand_continuations
-- @live-proof: COALESCE(to_regclass('public.idx_god_mode_hash') IS NULL AND to_regclass('public.idx_rake_attributions_hand_id') IS NULL AND to_regclass('public.idx_rake_attributions_rake_record_id') IS NULL AND to_regclass('public.idx_chip_ledger_to_entity') IS NULL AND to_regclass('public.agent_commission_settlements_pair_idx') IS NULL AND COALESCE((SELECT bool_and(a.attcompression = 'l') FROM pg_attribute a WHERE (a.attrelid, a.attname) IN ((to_regclass('public.hand_history'), 'actions'), (to_regclass('public.hand_history'), 'players'), (to_regclass('public.hand_atomic_commits'), 'post_commit_payload'), (to_regclass('public.hand_state_snapshots'), 'state_json'), (to_regclass('public.horse_adaptive_observation_batches'), 'canonical_payload'), (to_regclass('public.solved_spots_gold'), 'strategy_matrix'), (to_regclass('smarter_private.hand_submissions'), 'request'), (to_regclass('smarter_private.hand_continuations'), 'payload'))), false), false)
--
-- 20261219152450_cpu_drop_redundant_indexes_and_lz4_toast_in_maintenance.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch.
--
-- SUPABASE CPU REDUCTION - DAILY MAINTENANCE WINDOW WAVE (2026-12-19)
--
-- 1. Reclaims ~1.96 GB of redundant non-constraint B-tree index footprint and
--    eliminates per-hand / per-ledger write amplification during the 04:00
--    America/Chicago maintenance break, after verifying each superset keeper
--    index is valid, ready, and live:
--      * public.idx_god_mode_hash (609 MB on solved_spots_gold)
--        -> covered by public.idx_solved_spots_gold_hash_checksum_cover
--           USING btree (scenario_hash) INCLUDE (source_artifact_checksum)
--      * public.idx_rake_attributions_hand_id (487 MB on rake_attributions)
--        -> covered by public.uq_rake_attributions_hand_player (UNIQUE) and
--           public.rake_attributions_member_fact_club_cover
--      * public.idx_rake_attributions_rake_record_id (476 MB on rake_attributions)
--        -> covered by public.rake_attributions_whole_hand_cover
--           USING btree (rake_record_id) INCLUDE (id, hand_id, player_id, club_id, weighted_rake_credit)
--      * public.idx_chip_ledger_to_entity (384 MB on chip_ledger)
--        -> covered by public.idx_chip_ledger_to_entity_created
--           USING btree (to_entity_id, created_at DESC)
--      * public.agent_commission_settlements_pair_idx (168 KB on agent_commission_settlements)
--        -> covered by public.agent_commission_settlements_club_id_user_id_period_start_p_key (UNIQUE)
--
-- 2. Switches hot JSONB/TEXT TOAST columns across 7 high-write gameplay,
--    continuation, Horse observation, and solver tables from default pglz to
--    metadata-only PostgreSQL 17 lz4 compression (zero table rewrite, ~4-8x
--    lower compression/decompression CPU on every new TOAST write and read).

BEGIN;

SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

DO $verify_redundant_index_keepers$
DECLARE
  v_keep text;
  v_drop text;
  v_idx oid;
  v_rec record;
  v_keepers text[] := ARRAY[
    'idx_solved_spots_gold_hash_checksum_cover',
    'uq_rake_attributions_hand_player',
    'rake_attributions_whole_hand_cover',
    'idx_chip_ledger_to_entity_created',
    'agent_commission_settlements_club_id_user_id_period_start_p_key'
  ];
  v_targets text[] := ARRAY[
    'public.idx_god_mode_hash',
    'public.idx_rake_attributions_hand_id',
    'public.idx_rake_attributions_rake_record_id',
    'public.idx_chip_ledger_to_entity',
    'public.agent_commission_settlements_pair_idx'
  ];
BEGIN
  FOREACH v_keep IN ARRAY v_keepers LOOP
    IF to_regclass('public.' || v_keep) IS NOT NULL THEN
      IF NOT EXISTS (
        SELECT 1
          FROM pg_index i
          JOIN pg_class c ON c.oid = i.indexrelid
         WHERE c.relnamespace = 'public'::regnamespace
           AND c.relname = v_keep
           AND i.indisvalid
           AND i.indisready
           AND i.indislive
      ) THEN
        RAISE EXCEPTION 'keeper_index_invalid: refusing to drop redundant peer while % is invalid', v_keep
          USING ERRCODE = '55000';
      END IF;
    END IF;
  END LOOP;

  FOREACH v_drop IN ARRAY v_targets LOOP
    v_idx := to_regclass(v_drop);
    IF v_idx IS NOT NULL THEN
      SELECT i.indrelid, i.indisunique, i.indisprimary, i.indisreplident
        INTO v_rec
        FROM pg_index i
       WHERE i.indexrelid = v_idx;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_an_index: %', v_drop USING ERRCODE = '55000';
      END IF;

      IF v_rec.indisunique OR v_rec.indisprimary OR v_rec.indisreplident
         OR EXISTS (SELECT 1 FROM pg_constraint WHERE conindid = v_idx) THEN
        RAISE EXCEPTION 'refusing_to_drop_constraint_or_identity_index: %', v_drop
          USING ERRCODE = '55000';
      END IF;
    END IF;
  END LOOP;
END $verify_redundant_index_keepers$;

DROP INDEX IF EXISTS public.idx_god_mode_hash;
DROP INDEX IF EXISTS public.idx_rake_attributions_hand_id;
DROP INDEX IF EXISTS public.idx_rake_attributions_rake_record_id;
DROP INDEX IF EXISTS public.idx_chip_ledger_to_entity;
DROP INDEX IF EXISTS public.agent_commission_settlements_pair_idx;

-- Metadata-only LZ4 TOAST compression on high-churn gameplay and solver columns
ALTER TABLE public.hand_history
  ALTER COLUMN actions SET COMPRESSION lz4,
  ALTER COLUMN players SET COMPRESSION lz4,
  ALTER COLUMN hole_cards SET COMPRESSION lz4,
  ALTER COLUMN pots SET COMPRESSION lz4,
  ALTER COLUMN showdown SET COMPRESSION lz4;

ALTER TABLE public.hand_atomic_commits
  ALTER COLUMN stack_result SET COMPRESSION lz4,
  ALTER COLUMN post_commit_payload SET COMPRESSION lz4,
  ALTER COLUMN post_commit_result SET COMPRESSION lz4;

ALTER TABLE public.hand_state_snapshots
  ALTER COLUMN state_json SET COMPRESSION lz4,
  ALTER COLUMN config_json SET COMPRESSION lz4,
  ALTER COLUMN players_json SET COMPRESSION lz4;

ALTER TABLE public.horse_adaptive_observation_batches
  ALTER COLUMN canonical_payload SET COMPRESSION lz4,
  ALTER COLUMN rejected SET COMPRESSION lz4;

ALTER TABLE public.solved_spots_gold
  ALTER COLUMN strategy_matrix SET COMPRESSION lz4,
  ALTER COLUMN strategy_matrix_v2 SET COMPRESSION lz4;

ALTER TABLE smarter_private.hand_submissions
  ALTER COLUMN request SET COMPRESSION lz4;

ALTER TABLE smarter_private.hand_continuations
  ALTER COLUMN payload SET COMPRESSION lz4;

COMMIT;
