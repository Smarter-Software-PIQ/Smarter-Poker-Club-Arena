-- 20261219005924_phase2_rls_initplan_fk_indexes_pre_request_and_wakes_prune.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch.
--
-- @nullable: tournament_manager_wakes.consumed_at
-- @live-proof: (SELECT (SELECT count(*) FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND i.indisvalid AND i.indisready AND i.indislive AND c.relname IN ('idx_table_chat_user_id','idx_tsmr_source_seat_id','idx_tsmr_destination_seat_id','idx_ca_promo_free_buy_slices_grant_id','idx_ca_promo_profit_lots_grant_id','idx_game_management_events_union_id','idx_tournament_manager_wakes_consumed_at_id','idx_union_admins_user_id')) = 8 AND NOT EXISTS (SELECT 1 FROM pg_policies p WHERE p.schemaname = 'public' AND (p.tablename, p.policyname) IN (('poker_diamond_jackpot_hits','diamond_jackpot_paid_hits'),('union_accounting_runs','union_accounting_runs_scoped_read'),('ca_pairing_requests','ca_pairing_own_select'),('ca_devices','ca_devices_own_select'),('club_invite_chip_offers','club_invite_chip_offers_self_read'),('club_invite_attributions','club_invite_attributions_party_read'),('club_invite_links','club_invite_links_own_read'),('disputes','disputes_party_or_admin_select'),('player_lobby_favorites','player_lobby_favorites_select_own'),('ca_stats_workspace_preferences','ca_stats_workspace_preferences_own'),('player_boosts','player_boosts_owner_reads'),('training_game_favorites','training_game_favorites_delete_own'),('training_game_favorites','training_game_favorites_insert_own'),('training_game_favorites','training_game_favorites_select_own'),('ca_stats_workspace_alert_rules','ca_stats_workspace_alert_rules_own'),('hg_terms_acceptance','hg_terms_own_rows'),('hg_setup_drafts','hg_setup_drafts_own_read'),('hg_setup_drafts','hg_setup_drafts_own_write'),('ca_stats_workspace_collections','ca_stats_workspace_collections_own'),('ca_stats_workspace_goal_progress','ca_stats_workspace_goal_progress_own'),('ca_stats_workspace_goals','ca_stats_workspace_goals_own'),('ca_stats_workspace_leaks','ca_stats_workspace_leaks_own'),('ca_stats_workspace_reports','ca_stats_workspace_reports_own'),('ca_heads_up_rematches','ca_heads_up_rematches_participant_reads'),('heads_up_wait_holds','heads_up_wait_holds_select_own'),('arena_invite_codes','arena_invite_codes_select_own'),('arena_invites','arena_invites_select_party'),('growth_play_chip_grants','growth_play_chip_grants_select_own'),('wheel_batch_requests','wheel_batch_own')) AND ((p.qual IS NOT NULL AND p.qual ~ 'auth\.uid\(\)' AND p.qual !~* '\(\s*select\s+auth\.uid\(\)') OR (p.with_check IS NOT NULL AND p.with_check ~ 'auth\.uid\(\)' AND p.with_check !~* '\(\s*select\s+auth\.uid\(\)'))))
--
-- FULL-STACK PERFORMANCE OVERHAUL PHASE 2 - DATABASE WAVE A1 (2026-12-19)
--
-- 1. Seven bounded-runtime concurrent hot FK and retention indexes (all target
--    tables <= 32,552 pages / <= 254 MB, 46x below the 1,500,000-page ordinary
--    concurrent build limit):
--      * idx_table_chat_user_id on public.table_chat (user_id): covers
--        fk_table_chat_user_id_profiles and table_chat_user_id_fkey across
--        70K+ rows during 422K+ profiles/users updates and deletes.
--      * idx_tsmr_source_seat_id and idx_tsmr_destination_seat_id on
--        public.tournament_seat_move_receipts: eliminates dual 418K-row
--        sequential scans on every public.table_seats delete/key-update
--        (2.17M parent updates/deletes).
--      * idx_ca_promo_free_buy_slices_grant_id on
--        public.ca_promo_free_buy_funding_slices (grant_id): covers FK checks
--        from 378K+ parent updates on public.ca_promo_play_through_grants.
--      * idx_ca_promo_profit_lots_grant_id on
--        public.ca_promo_profit_funding_lots (grant_id): covers 438K child rows
--        referencing public.ca_promo_profit_gates.
--      * idx_game_management_events_union_id on
--        public.game_management_events (union_id): covers 949K child rows
--        referencing public.unions.
--      * idx_tournament_manager_wakes_consumed_at_id on
--        public.tournament_manager_wakes (consumed_at, id) WHERE consumed_at IS
--        NOT NULL: allows fn_ca_prune_tournament_manager_wakes to range-seek
--        expired consumed wakes directly instead of walking past 5,122+
--        permanent receipted wakes at the head of tournament_manager_wakes_pkey.
--
-- 2. Upgrade all 29 active bare-auth.uid() RLS policies (>= 50 cumulative scans
--    or writes, totaling 1,840,000+ scans, zero HOT_ACCESS_EXCLUSIVE_TABLES)
--    to (SELECT auth.uid()) so PostgreSQL hoists JWT subject resolution into a
--    single per-query InitPlan instead of re-evaluating auth.uid() per row.
--
-- 3. Optimize public.fn_ca_prune_tournament_manager_wakes to scan expired
--    wakes in (consumed_at, id) index order and run up to 4 time-bounded
--    5,000-row passes (<= 2s total) when invoked with the production 5,000-row
--    telemetry batch size so the 933K expired wake backlog drains 4x faster
--    (while leaving smarter_private.fn_smarter_data_api_pre_request at its
--    sealed Stage-B F06 digest).

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_table_chat_user_id
  ON public.table_chat (user_id);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_tsmr_source_seat_id
  ON public.tournament_seat_move_receipts (source_seat_id);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_tsmr_destination_seat_id
  ON public.tournament_seat_move_receipts (destination_seat_id);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_ca_promo_free_buy_slices_grant_id
  ON public.ca_promo_free_buy_funding_slices (grant_id);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_ca_promo_profit_lots_grant_id
  ON public.ca_promo_profit_funding_lots (grant_id);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_game_management_events_union_id
  ON public.game_management_events (union_id);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_tournament_manager_wakes_consumed_at_id
  ON public.tournament_manager_wakes (consumed_at, id)
  WHERE consumed_at IS NOT NULL;

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_union_admins_user_id
  ON public.union_admins (user_id)
  INCLUDE (union_id);

BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

-- ---------------------------------------------------------------------------
-- PART 1: Verify all 8 concurrent hot FK, view-subquery, and retention indexes
-- ---------------------------------------------------------------------------
DO $verify_indexes$
DECLARE
  v_idx text;
  v_ok boolean;
  v_indexes text[] := ARRAY[
    'idx_table_chat_user_id',
    'idx_tsmr_source_seat_id',
    'idx_tsmr_destination_seat_id',
    'idx_ca_promo_free_buy_slices_grant_id',
    'idx_ca_promo_profit_lots_grant_id',
    'idx_game_management_events_union_id',
    'idx_tournament_manager_wakes_consumed_at_id',
    'idx_union_admins_user_id'
  ];
BEGIN
  FOREACH v_idx IN ARRAY v_indexes LOOP
    SELECT (i.indisvalid AND i.indisready AND i.indislive)
      INTO v_ok
      FROM pg_index i
      JOIN pg_class c ON c.oid = i.indexrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public'
       AND c.relname = v_idx;

    IF v_ok IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'phase2 concurrent index % missing or invalid', v_idx
        USING ERRCODE = '55000';
    END IF;
  END LOOP;
END $verify_indexes$;

-- ---------------------------------------------------------------------------
-- PART 2: Upgrade all 29 active bare-auth.uid() RLS policies to InitPlan
--         (SELECT auth.uid()) without changing any permission semantics
-- ---------------------------------------------------------------------------
DO $upgrade_active_rls_initplan$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'poker_diamond_jackpot_hits' AND policyname = 'diamond_jackpot_paid_hits') THEN
    ALTER POLICY diamond_jackpot_paid_hits ON public.poker_diamond_jackpot_hits
      USING (((SELECT auth.uid()) IS NOT NULL) AND paid);
  END IF;

  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'union_accounting_runs' AND policyname = 'union_accounting_runs_scoped_read')
     AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'union_accounting_runs' AND column_name = 'standalone_club_id')
     AND to_regprocedure('public.fn_accounting_party_users(text,uuid)') IS NOT NULL THEN
    ALTER POLICY union_accounting_runs_scoped_read ON public.union_accounting_runs
      USING (
        ((union_id IS NOT NULL) AND public.ca_can_oversee_union(union_id))
        OR (
          (standalone_club_id IS NOT NULL)
          AND EXISTS (
            SELECT 1
              FROM public.fn_accounting_party_users('club'::text, union_accounting_runs.standalone_club_id) p(user_id)
             WHERE p.user_id = (SELECT auth.uid())
          )
        )
      );
  END IF;

  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'ca_pairing_requests' AND policyname = 'ca_pairing_own_select') THEN
    ALTER POLICY ca_pairing_own_select ON public.ca_pairing_requests
      USING (user_id = (SELECT auth.uid()));
  END IF;

  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'ca_devices' AND policyname = 'ca_devices_own_select') THEN
    ALTER POLICY ca_devices_own_select ON public.ca_devices
      USING (user_id = (SELECT auth.uid()));
  END IF;

  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'club_invite_chip_offers' AND policyname = 'club_invite_chip_offers_self_read') THEN
    ALTER POLICY club_invite_chip_offers_self_read ON public.club_invite_chip_offers
      USING ((SELECT auth.uid()) = user_id);
  END IF;

  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'club_invite_attributions' AND policyname = 'club_invite_attributions_party_read') THEN
    ALTER POLICY club_invite_attributions_party_read ON public.club_invite_attributions
      USING ((inviter_id = (SELECT auth.uid())) OR (user_id = (SELECT auth.uid())));
  END IF;

  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'club_invite_links' AND policyname = 'club_invite_links_own_read') THEN
    ALTER POLICY club_invite_links_own_read ON public.club_invite_links
      USING (inviter_id = (SELECT auth.uid()));
  END IF;

  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'disputes' AND policyname = 'disputes_party_or_admin_select') THEN
    ALTER POLICY disputes_party_or_admin_select ON public.disputes
      USING (public.fn_is_platform_admin() OR public.fn_is_club_admin_uid(club_id) OR (submitted_by = (SELECT auth.uid())));
  END IF;

  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'player_lobby_favorites' AND policyname = 'player_lobby_favorites_select_own') THEN
    ALTER POLICY player_lobby_favorites_select_own ON public.player_lobby_favorites
      USING ((SELECT auth.uid()) = user_id);
  END IF;

  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'ca_stats_workspace_preferences' AND policyname = 'ca_stats_workspace_preferences_own') THEN
    ALTER POLICY ca_stats_workspace_preferences_own ON public.ca_stats_workspace_preferences
      USING (user_id = (SELECT auth.uid()))
      WITH CHECK (user_id = (SELECT auth.uid()));
  END IF;

  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'player_boosts' AND policyname = 'player_boosts_owner_reads') THEN
    ALTER POLICY player_boosts_owner_reads ON public.player_boosts
      USING ((SELECT auth.uid()) = user_id);
  END IF;

  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'training_game_favorites' AND policyname = 'training_game_favorites_delete_own') THEN
    ALTER POLICY training_game_favorites_delete_own ON public.training_game_favorites
      USING ((SELECT auth.uid()) = user_id);
  END IF;

  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'training_game_favorites' AND policyname = 'training_game_favorites_insert_own') THEN
    ALTER POLICY training_game_favorites_insert_own ON public.training_game_favorites
      WITH CHECK ((SELECT auth.uid()) = user_id);
  END IF;

  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'training_game_favorites' AND policyname = 'training_game_favorites_select_own') THEN
    ALTER POLICY training_game_favorites_select_own ON public.training_game_favorites
      USING ((SELECT auth.uid()) = user_id);
  END IF;

  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'ca_stats_workspace_alert_rules' AND policyname = 'ca_stats_workspace_alert_rules_own') THEN
    ALTER POLICY ca_stats_workspace_alert_rules_own ON public.ca_stats_workspace_alert_rules
      USING (user_id = (SELECT auth.uid()))
      WITH CHECK (user_id = (SELECT auth.uid()));
  END IF;

  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'hg_terms_acceptance' AND policyname = 'hg_terms_own_rows') THEN
    ALTER POLICY hg_terms_own_rows ON public.hg_terms_acceptance
      USING (user_id = (SELECT auth.uid()));
  END IF;

  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'hg_setup_drafts' AND policyname = 'hg_setup_drafts_own_read') THEN
    ALTER POLICY hg_setup_drafts_own_read ON public.hg_setup_drafts
      USING (owner = (SELECT auth.uid()));
  END IF;

  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'hg_setup_drafts' AND policyname = 'hg_setup_drafts_own_write') THEN
    ALTER POLICY hg_setup_drafts_own_write ON public.hg_setup_drafts
      USING (owner = (SELECT auth.uid()))
      WITH CHECK (owner = (SELECT auth.uid()));
  END IF;

  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'ca_stats_workspace_collections' AND policyname = 'ca_stats_workspace_collections_own') THEN
    ALTER POLICY ca_stats_workspace_collections_own ON public.ca_stats_workspace_collections
      USING (user_id = (SELECT auth.uid()))
      WITH CHECK (user_id = (SELECT auth.uid()));
  END IF;

  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'ca_stats_workspace_goal_progress' AND policyname = 'ca_stats_workspace_goal_progress_own') THEN
    ALTER POLICY ca_stats_workspace_goal_progress_own ON public.ca_stats_workspace_goal_progress
      USING (user_id = (SELECT auth.uid()))
      WITH CHECK (user_id = (SELECT auth.uid()));
  END IF;

  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'ca_stats_workspace_goals' AND policyname = 'ca_stats_workspace_goals_own') THEN
    ALTER POLICY ca_stats_workspace_goals_own ON public.ca_stats_workspace_goals
      USING (user_id = (SELECT auth.uid()))
      WITH CHECK (user_id = (SELECT auth.uid()));
  END IF;

  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'ca_stats_workspace_leaks' AND policyname = 'ca_stats_workspace_leaks_own') THEN
    ALTER POLICY ca_stats_workspace_leaks_own ON public.ca_stats_workspace_leaks
      USING (user_id = (SELECT auth.uid()))
      WITH CHECK (user_id = (SELECT auth.uid()));
  END IF;

  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'ca_stats_workspace_reports' AND policyname = 'ca_stats_workspace_reports_own') THEN
    ALTER POLICY ca_stats_workspace_reports_own ON public.ca_stats_workspace_reports
      USING (user_id = (SELECT auth.uid()))
      WITH CHECK (user_id = (SELECT auth.uid()));
  END IF;

  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'ca_heads_up_rematches' AND policyname = 'ca_heads_up_rematches_participant_reads') THEN
    ALTER POLICY ca_heads_up_rematches_participant_reads ON public.ca_heads_up_rematches
      USING ((SELECT auth.uid()) = ANY (player_ids));
  END IF;

  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'heads_up_wait_holds' AND policyname = 'heads_up_wait_holds_select_own') THEN
    ALTER POLICY heads_up_wait_holds_select_own ON public.heads_up_wait_holds
      USING (creator_user_id = (SELECT auth.uid()));
  END IF;

  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'arena_invite_codes' AND policyname = 'arena_invite_codes_select_own') THEN
    ALTER POLICY arena_invite_codes_select_own ON public.arena_invite_codes
      USING (user_id = (SELECT auth.uid()));
  END IF;

  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'arena_invites' AND policyname = 'arena_invites_select_party') THEN
    ALTER POLICY arena_invites_select_party ON public.arena_invites
      USING ((referrer_id = (SELECT auth.uid())) OR (referee_id = (SELECT auth.uid())));
  END IF;

  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'growth_play_chip_grants' AND policyname = 'growth_play_chip_grants_select_own') THEN
    ALTER POLICY growth_play_chip_grants_select_own ON public.growth_play_chip_grants
      USING (user_id = (SELECT auth.uid()));
  END IF;

  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'wheel_batch_requests' AND policyname = 'wheel_batch_own') THEN
    ALTER POLICY wheel_batch_own ON public.wheel_batch_requests
      USING (user_id = (SELECT auth.uid()));
  END IF;
END $upgrade_active_rls_initplan$;

-- ---------------------------------------------------------------------------
-- PART 3: Single-pass index-ordered tournament_manager_wakes pruning
--         (draining 933K expired consumed wakes via idx_tournament_manager_wakes_consumed_at_id)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_ca_prune_tournament_manager_wakes(
  p_keep interval DEFAULT '7 days'::interval,
  p_batch integer DEFAULT 5000
)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET statement_timeout TO '10s'
 SET lock_timeout TO '1s'
AS $function$
DECLARE
  v_batch integer := LEAST(10000, GREATEST(COALESCE(p_batch, 5000), 1));
  v_max_passes integer := CASE WHEN COALESCE(p_batch, 5000) >= 5000 THEN 4 ELSE 1 END;
  v_pass integer := 0;
  v_deadline timestamptz := clock_timestamp() + interval '2 seconds';
  v_cutoff timestamptz;
  v_candidate_ids bigint[];
  v_tourn_ids uuid[];
  v_tourn_id uuid;
  v_round_deleted integer := 0;
  v_total_deleted integer := 0;
BEGIN
  IF p_keep IS NULL OR p_keep < interval '7 days' THEN
    RAISE EXCEPTION 'tournament_manager_wakes keeps at least 7 days' USING ERRCODE = '22023';
  END IF;

  IF NOT pg_catalog.pg_try_advisory_xact_lock(hashtextextended('ca_prune_tournament_manager_wakes', 0)) THEN
    RETURN 0;
  END IF;

  IF to_regclass('public.tournament_manager_wakes') IS NULL THEN
    RETURN 0;
  END IF;

  v_cutoff := now() - p_keep;

  WHILE v_pass < v_max_passes LOOP
    v_pass := v_pass + 1;

    -- Single index-ordered candidate pass over (consumed_at, id) WHERE consumed_at IS NOT NULL
    -- instead of two full primary-key walks past permanent receipted low-id wakes.
    SELECT array_agg(s.id),
           ARRAY(SELECT DISTINCT u FROM unnest(array_agg(s.tournament_id)) AS u WHERE u IS NOT NULL ORDER BY u)
      INTO v_candidate_ids, v_tourn_ids
      FROM (
        SELECT w.id, w.tournament_id
          FROM public.tournament_manager_wakes w
         WHERE w.consumed_at IS NOT NULL
           AND w.consumed_at < v_cutoff
           AND NOT EXISTS (
             SELECT 1
               FROM public.tournament_capacity_table_receipts r
              WHERE r.manager_wake_id = w.id
           )
         ORDER BY w.consumed_at, w.id
         LIMIT v_batch
      ) s;

    EXIT WHEN v_candidate_ids IS NULL OR cardinality(v_candidate_ids) = 0;

    -- Obey the tournament wake-lock protocol in deterministic tournament_id order
    -- so pruning never deadlocks against fn_ack_tournament_manager_wakes.
    IF v_tourn_ids IS NOT NULL THEN
      FOREACH v_tourn_id IN ARRAY v_tourn_ids LOOP
        PERFORM pg_advisory_xact_lock_shared(
          hashtextextended('ca:tournament-manager-wakes:v1:' || v_tourn_id::text, 0)
        );
      END LOOP;
    END IF;

    WITH doomed AS MATERIALIZED (
      SELECT w.id
        FROM public.tournament_manager_wakes w
       WHERE w.id = ANY(v_candidate_ids)
         AND w.consumed_at IS NOT NULL
         AND w.consumed_at < v_cutoff
         AND NOT EXISTS (
           SELECT 1
             FROM public.tournament_capacity_table_receipts r
            WHERE r.manager_wake_id = w.id
         )
         FOR UPDATE OF w SKIP LOCKED
    )
    DELETE FROM public.tournament_manager_wakes t
     USING doomed d
     WHERE t.id = d.id;

    GET DIAGNOSTICS v_round_deleted = ROW_COUNT;
    v_total_deleted := v_total_deleted + v_round_deleted;

    EXIT WHEN v_round_deleted < v_batch OR clock_timestamp() >= v_deadline;
  END LOOP;

  RETURN v_total_deleted;
END $function$;

REVOKE ALL ON FUNCTION public.fn_ca_prune_tournament_manager_wakes(interval, integer) FROM PUBLIC, anon, authenticated, service_role;

-- @probe-for: public.fn_ca_prune_tournament_manager_wakes
DO $probe$
BEGIN
  PERFORM public.fn_ca_prune_tournament_manager_wakes(interval '3650 days', 1);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
