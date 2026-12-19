-- @install-window: daily-maintenance
-- @locks: public.ca_club_data_pacific_cash_observations, public.horse_self_tune_log, public.trivia_question_revisions, public.tournament_bounties, public.ca_tournament_conservation_samples, public.commander_league_notification_prefs, public.share_streak_rewards
-- @live-proof: to_regclass('public.ca_club_data_pacific_cash_observations_prior_idx') IS NULL AND to_regclass('public.ca_club_data_pacific_cash_observations_utc_idx') IS NULL AND to_regclass('public.horse_self_tune_log_horse_idx') IS NULL AND to_regclass('public.trivia_question_revisions_question_idx') IS NULL AND to_regclass('public.idx_tournament_bounties_eliminated') IS NULL AND to_regclass('public.ix_ca_tourn_cons_recent') IS NULL AND to_regclass('public.idx_cmd_league_notif_prefs_league') IS NULL AND to_regclass('public.idx_share_streak_rewards_user') IS NULL
--
-- 20261219005925_phase2_drop_redundant_and_unused_indexes_in_maintenance_window.sql
--
-- FULL-STACK PERFORMANCE OVERHAUL PHASE 2 - DATABASE WAVE A2 (2026-12-19)
--
-- Reclaims ~302.5 MB of dead B-tree index footprint and eliminates per-write
-- WAL/shared_buffers churn during the 04:00 America/Chicago daily maintenance
-- break (when no hand is being written), following the exact installable window
-- pattern of 20261217193718:
--
-- 1. Six byte-for-byte duplicate non-constraint indexes whose exact key,
--    operator class, and predicate are already covered by an existing live
--    UNIQUE, PRIMARY KEY, or twin index on the same table:
--      * public.horse_self_tune_log_horse_idx (5.74 MB)
--        -> covered by public.horse_self_tune_log_once_per_day (UNIQUE)
--      * public.trivia_question_revisions_question_idx (3.85 MB)
--        -> covered by public.trivia_question_revisions_question_id_revision_no_key (UNIQUE)
--      * public.idx_tournament_bounties_eliminated (2.19 MB)
--        -> covered by public.idx_tourney_bounties_eliminated
--      * public.ix_ca_tourn_cons_recent (311 KB)
--        -> covered by public.ca_tournament_conservation_samples_pkey (PRIMARY KEY)
--      * public.idx_cmd_league_notif_prefs_league
--        -> covered by public.commander_league_notification_prefs_league_id_user_id_key (UNIQUE)
--      * public.idx_share_streak_rewards_user
--        -> covered by public.share_streak_rewards_user_id_reward_day_key (UNIQUE)
--
-- 2. Two superseded zero-scan (idx_scan = 0) non-constraint indexes on
--    public.ca_club_data_pacific_cash_observations (290.2 MB combined), where
--    every reader filters through ca_club_data_pacific_cash_current (stage > 0
--    AND old_club_id IS DISTINCT FROM club_id, served by
--    ca_club_data_pacific_cash_observations_old_delta_idx and
--    ca_club_data_pacific_cash_observations_source_idx) and zero queries or
--    views filter by utc_day or unfiltered old_club_id:
--      * public.ca_club_data_pacific_cash_observations_prior_idx (210.6 MB)
--      * public.ca_club_data_pacific_cash_observations_utc_idx (79.6 MB)

BEGIN;

SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

DO $verify_redundant_indexes$
DECLARE
  v_keep text;
  v_drop text;
  v_idx oid;
  v_rec record;
  v_keepers text[] := ARRAY[
    'ca_club_data_pacific_cash_observations_old_delta_idx',
    'ca_club_data_pacific_cash_observations_source_idx',
    'horse_self_tune_log_once_per_day',
    'trivia_question_revisions_question_id_revision_no_key',
    'idx_tourney_bounties_eliminated',
    'ca_tournament_conservation_samples_pkey',
    'commander_league_notification_prefs_league_id_user_id_key',
    'share_streak_rewards_user_id_reward_day_key'
  ];
  v_targets text[] := ARRAY[
    'public.ca_club_data_pacific_cash_observations_prior_idx',
    'public.ca_club_data_pacific_cash_observations_utc_idx',
    'public.horse_self_tune_log_horse_idx',
    'public.trivia_question_revisions_question_idx',
    'public.idx_tournament_bounties_eliminated',
    'public.ix_ca_tourn_cons_recent',
    'public.idx_cmd_league_notif_prefs_league',
    'public.idx_share_streak_rewards_user'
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
END $verify_redundant_indexes$;

DROP INDEX IF EXISTS public.ca_club_data_pacific_cash_observations_prior_idx;
DROP INDEX IF EXISTS public.ca_club_data_pacific_cash_observations_utc_idx;
DROP INDEX IF EXISTS public.horse_self_tune_log_horse_idx;
DROP INDEX IF EXISTS public.trivia_question_revisions_question_idx;
DROP INDEX IF EXISTS public.idx_tournament_bounties_eliminated;
DROP INDEX IF EXISTS public.ix_ca_tourn_cons_recent;
DROP INDEX IF EXISTS public.idx_cmd_league_notif_prefs_league;
DROP INDEX IF EXISTS public.idx_share_streak_rewards_user;

COMMIT;
