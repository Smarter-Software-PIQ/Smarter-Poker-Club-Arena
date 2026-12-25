-- @live-proof: NOT has_function_privilege('authenticated', 'public.fn_ca_club_user_reporting_scope(uuid, uuid)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.ca_touch_member_fee_rollup()', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.get_home_group_public_detail(text, uuid, integer)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.get_venue_public_detail(text, integer, uuid)', 'EXECUTE') AND has_function_privilege('service_role', 'public.fn_ca_club_user_reporting_scope(uuid, uuid)', 'EXECUTE')
-- 20261211013933_browser_roles_lose_unreferenced_security_definer_functions.sql
--
-- Version reserved by scripts/new-migration.mjs.
--
-- THE BROWSER ROLES LOSE 210 OWNER-RIGHTS FUNCTIONS NOTHING IN A BROWSER CALLS
-- (2026-12-10, security swarm lane W1-A: complete SECURITY DEFINER review).
--
-- Every fact below was read from production's catalog on 2026-12-10 through
-- SELECT-only queries (pg_proc.prosrc / proacl / proowner, pg_policy,
-- pg_attrdef, pg_constraint, view definitions; no user rows). The full
-- per-function inventory, classification and decision is
-- docs/audits/2026-12-10-security-definer-inventory.md.
--
-- WHAT WAS MEASURED:
--   public holds 4,785 SECURITY DEFINER functions; 1,175 are executable by
--   `authenticated` and 34 by `anon` through the Data API (smarter_private is
--   outside db-schemas; its 3 grants are unreachable over HTTP). Each of the
--   1,175 was classified mechanically, then every suspicious one read by hand:
--     (a) consults auth.uid()/auth.jwt()/auth.role() itself or through a
--         helper that does (transitive closure over 2,368 function names): 1,075
--     (b) takes a *_user_id / player / member / target style argument that is
--         never compared with the caller in the same statement: 93 flagged,
--         every one read - all either compare it to auth.uid() through a
--         second variable, or name the OTHER party of an action the caller is
--         separately authorised for (a ban target, a block target, a staff
--         subject). None acts on an arbitrary user. 0 fixes needed.
--     (c) writes a money / seat / role / membership table with no caller
--         check: 1 (recalculate_leaderboard_ranks, already a reviewed
--         exception in scripts/ci/definer-exposure-baseline.json: rewrites
--         dense_rank() of existing scores, idempotent, no input but an id).
--     (d) returns other people's sensitive columns with no caller filter: 2
--         (fn_bbj_hand_detail, fn_bbj_recent_hits). Read: hand_history.hole_cards
--         holds only the holdings revealed at showdown (8 most recent BBJ hands:
--         2 keys each, matching showdown), and the public jackpot board is a
--         deliberate everyone-reads surface (src/components/bbj/BBJHandDetail.tsx).
--         Confirmed safe.
--     (e) no browser caller at all: 406. Of those, 187 are kept because a
--         browser role still reaches them indirectly (RLS policies, realtime /
--         storage policies, SECURITY INVOKER functions and views, trigger
--         functions) or a server route may forward a user JWT; and 5 were
--         first created after 2026-11-20 (possibly in-flight client work), and
--         4 cashier functions stay out because the cashier successor contract
--         pins them (tests/config/cashierContractNamesItsSuccessors.test.ts):
--         fn_issue_tournament_ticket, fn_cashier_transaction_history,
--         fn_cashier_history_page, fn_cashier_history_totals.
--
-- WHAT THIS FILE DOES:
--   Revokes EXECUTE from PUBLIC, anon and authenticated on the remaining 210:
--   SECURITY DEFINER functions in public, owned by postgres, granted by
--   postgres (so a REVOKE by postgres takes effect), that
--     - no source file in Club Arena, World Hub or Commander names as a
--       quoted identifier or /rpc/ path (src/, server/, pages/, lib/, vendor/,
--       services/, scripts/, .github/, supabase/functions/, operations/,
--       tools/), including names a client builds at runtime
--       (statsRpcName's `${base}_by_club`, CashierDurableRecovery's
--       `fn_cashier_browser_recovery_${method}`), and no engine call made with
--       a user token (privateRecordGatewayAccess, horseDailyCorrectiveReview);
--     - no RLS policy (public, realtime, storage), SECURITY INVOKER function,
--       view, column default or CHECK constraint calls;
--     - are not trigger functions.
--   200 of the 210 already check their caller; closing them removes surface,
--   not a hole. The other 10 had no caller check and no reader:
--   fn_ca_club_user_reporting_scope and fn_has_player_wallet (any user's role
--   or wallet in any club), ca_touch_member_fee_rollup (lets any signed-in
--   account start the member-fee rollup refresh), fn_cash_game_open_seats,
--   fn_live_table_count, fn_club_display_labeled_additions,
--   fn_spin_owner_kind, fn_union_club_scope, fn_daily_window_policy and
--   fn_league_pooled.
--   service_role and the owner keep exactly what they had (asserted per
--   function; a service_role that held EXECUTE only through PUBLIC is granted
--   it by name - none of the 210 do on production, the proof covers it).
--   A function that no longer exists is skipped with a NOTICE, so a rename
--   landing first cannot fail this install.
--
-- COST: 210 catalog ACL updates, no table lock, no DDL that reloads the
-- PostgREST schema cache (GRANT/REVOKE are outside pgrst_ddl_watch). Measured
-- on PostgreSQL 16: tests/sql/security-definer-review-2026-12-10/run.sh.
--
-- PINNED BY tests/browser-roles-lose-unreferenced-security-definers.law.test.ts.

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '5s';

DO $browser_roles_lose_unreferenced_definers$
DECLARE
  v_sigs constant text[] := ARRAY[
    'public.assign_home_game_seat(uuid, integer, uuid, text, uuid)',
    'public.block_user(uuid, uuid, text)',
    'public.broadcast_to_home_game_rsvps(uuid, text, uuid, boolean)',
    'public.ca_can_read_club_production(uuid)',
    'public.ca_can_read_whole_club_production(uuid)',
    'public.ca_can_view_club(uuid)',
    'public.ca_club_data_union_weeks(uuid, date, date)',
    'public.ca_club_members_win_loss(uuid, uuid[], text)',
    'public.ca_club_overlay_pnl(uuid, integer)',
    'public.ca_gto_v31_revoke_input_bundle(uuid, text)',
    'public.ca_horse_solver_agreement_v31_decisions(date, integer)',
    'public.ca_list_devices(text)',
    'public.ca_player_hands_v2(uuid, text, integer, text)',
    'public.ca_player_hands_v2_by_club(uuid, text, integer, text, uuid)',
    'public.ca_player_rake_stats(uuid, integer, text)',
    'public.ca_player_rake_stats_by_club(uuid, integer, text, uuid)',
    'public.ca_player_stats_club_comparison(uuid, integer, text, text)',
    'public.ca_player_stats_shared_overview_v1(uuid, uuid, integer, text, text)',
    'public.ca_public_arena_record_v1(uuid)',
    'public.ca_solver_pipeline_liveness()',
    'public.ca_touch_member_fee_rollup()',
    'public.ca_union_record_presettlement(uuid, uuid, numeric, text, text, text)',
    'public.ca_viewer_sees_certification_identities()',
    'public.calculate_agent_settlement(uuid, uuid)',
    'public.checkin_to_home_game(uuid, uuid, uuid)',
    'public.checkin_to_venue(integer, uuid, text)',
    'public.claim_home_game_seat(uuid, integer, uuid)',
    'public.clone_home_game(uuid, date, uuid)',
    'public.close_home_game_rsvps(uuid, uuid, boolean)',
    'public.complete_home_game(uuid, uuid)',
    'public.create_home_game_from_template(uuid, date, uuid, text, text, text)',
    'public.create_home_game_template(uuid, uuid, text, text, text, text, text, numeric, numeric, time without time zone, integer, integer, boolean, integer, text, text, boolean)',
    'public.create_home_group(uuid, text, text, boolean, boolean, boolean, text, text, text, text, text)',
    'public.create_home_group_poll(uuid, uuid, text, jsonb, text, timestamp with time zone)',
    'public.create_home_group_post(uuid, uuid, text, text, text[], text, boolean, text)',
    'public.create_home_post_comment(uuid, uuid, text)',
    'public.create_venue_post(integer, uuid, text, text, text[], text, boolean)',
    'public.delete_home_group_post(uuid, uuid)',
    'public.delete_venue_post(uuid, uuid)',
    'public.edit_home_game(uuid, uuid, jsonb)',
    'public.edit_home_group(uuid, uuid, jsonb)',
    'public.edit_home_group_post(uuid, uuid, text, text[], boolean)',
    'public.edit_venue_post(uuid, uuid, text, text, text[], text)',
    'public.export_home_group_members_csv(uuid, uuid)',
    'public.flag_venue_review(uuid, uuid, text, text)',
    'public.fn_admin_remove_tournament_player(uuid, uuid)',
    'public.fn_agent_may_read_commission(uuid, uuid)',
    'public.fn_agent_player_breakdown(uuid, timestamp with time zone, timestamp with time zone)',
    'public.fn_apply_mystery_bounty_config(uuid, jsonb)',
    'public.fn_bbj_drill_arms()',
    'public.fn_ca_can_manage_agents(uuid)',
    'public.fn_ca_chip_statement(text, uuid, timestamp with time zone, integer)',
    'public.fn_ca_club_user_reporting_scope(uuid, uuid)',
    'public.fn_ca_commerce_activate_launch_cohort(timestamp with time zone)',
    'public.fn_ca_commerce_refund(uuid, integer, integer, text, text)',
    'public.fn_ca_free_buy_tickets()',
    'public.fn_ca_live_session_id()',
    'public.fn_ca_stats_workspace_preferences_save(jsonb, boolean)',
    'public.fn_ca_union_promo_reverse_duplicate(uuid, text, uuid)',
    'public.fn_caller_can_moderate_user(uuid)',
    'public.fn_can_manage_club_message(uuid, uuid)',
    'public.fn_can_manage_club_message_uid(uuid)',
    'public.fn_can_manage_tournament_schedule(uuid, uuid, uuid)',
    'public.fn_can_see_horse_flag(uuid)',
    'public.fn_cash_game_open_seats(uuid)',
    'public.fn_cash_game_switch_off(uuid, uuid, text)',
    'public.fn_cash_game_waitlist_position(uuid)',
    'public.fn_cashier_promo_ticket_send(uuid, uuid, numeric, text)',
    'public.fn_claim_rakeback(uuid)',
    'public.fn_club_bomb_pot_report(uuid, integer)',
    'public.fn_club_cashier_members_v2(uuid)',
    'public.fn_club_deletion_impact(uuid)',
    'public.fn_club_display_labeled_additions(uuid[])',
    'public.fn_club_grantable_roles(uuid, uuid, uuid)',
    'public.fn_club_leaderboard_period(uuid, text, text, integer)',
    'public.fn_club_member_daily_profit_exact(uuid, date)',
    'public.fn_daily_window_policy()',
    'public.fn_dismiss_club_message(uuid)',
    'public.fn_execute_union_rakeback(uuid, timestamp with time zone, timestamp with time zone)',
    'public.fn_f06_close_abandoned_manager_transfer(uuid, uuid, uuid, text)',
    'public.fn_get_conversations(uuid)',
    'public.fn_get_home_games_onboarding_status(uuid)',
    'public.fn_get_home_group_dashboard(uuid)',
    'public.fn_get_home_group_dashboard(uuid, uuid)',
    'public.fn_get_ticker_feed(jsonb, integer, uuid)',
    'public.fn_has_player_wallet(uuid, uuid)',
    'public.fn_home_assign_seat(uuid, uuid, integer, uuid, text, text)',
    'public.fn_home_init_seats(uuid, uuid, integer)',
    'public.fn_home_list_seats(uuid)',
    'public.fn_home_move_seat(uuid, uuid, integer, integer)',
    'public.fn_home_randomize_seats(uuid, uuid)',
    'public.fn_home_set_seat_status(uuid, uuid, integer, text)',
    'public.fn_home_vacate_seat(uuid, uuid, integer)',
    'public.fn_issue_tournament_ticket_agent(uuid, uuid, numeric, text, text)',
    'public.fn_league_pooled(date, integer)',
    'public.fn_list_my_home_memberships()',
    'public.fn_list_my_home_memberships(uuid)',
    'public.fn_live_table_count(uuid)',
    'public.fn_merge_messenger_preferences(uuid, text, jsonb)',
    'public.fn_pay_credit_invoice_from_wallet(uuid, numeric)',
    'public.fn_plinko_activate_table(integer)',
    'public.fn_poker_diamond_create_seat_first_board(jsonb)',
    'public.fn_promo_vault_can_manage(uuid)',
    'public.fn_provision_first_club_welcome_package(uuid, uuid)',
    'public.fn_record_ticker_usage(jsonb)',
    'public.fn_record_tos_acceptance(uuid, text, text, inet, text)',
    'public.fn_run_pending_rakeback_settlement(integer)',
    'public.fn_set_capability_readiness(text, text, text, bigint, jsonb)',
    'public.fn_set_user_jurisdiction(uuid, text, text)',
    'public.fn_sp_announce(text, text, text, numeric, boolean, text, text)',
    'public.fn_spin_owner_kind(uuid)',
    'public.fn_sponsor_advertiser_handoff(uuid, text)',
    'public.fn_sponsor_advertiser_list()',
    'public.fn_sponsor_campaign_bill(uuid, text)',
    'public.fn_union_admin_directory(uuid)',
    'public.fn_union_apply_presettlements(uuid, uuid, uuid)',
    'public.fn_union_club_performance(uuid, integer)',
    'public.fn_union_club_scope(uuid)',
    'public.fn_union_club_statement_of_account(uuid, uuid, timestamp with time zone)',
    'public.fn_union_dispute_invoice(uuid, text)',
    'public.fn_union_eco_components(uuid, timestamp with time zone, timestamp with time zone)',
    'public.fn_union_issue_credit_note(uuid, numeric, text, boolean)',
    'public.fn_union_law_selftest()',
    'public.fn_union_leaderboard_period(uuid, text, text, integer)',
    'public.fn_union_money_report(uuid)',
    'public.fn_union_rake_ledger_summary(uuid)',
    'public.fn_union_reconciliation_report(uuid, timestamp with time zone, timestamp with time zone)',
    'public.fn_union_report_caller_ok(uuid)',
    'public.fn_union_resolve_invoice_dispute(uuid, text, text)',
    'public.fn_union_shared_cost_allocation(uuid, numeric, timestamp with time zone, timestamp with time zone)',
    'public.fn_use_throwable(text)',
    'public.fn_wheel_activate_segments(integer)',
    'public.fn_wheel_pending_chip_prizes(uuid)',
    'public.follow_venue(integer, uuid, boolean, boolean, boolean, boolean)',
    'public.generate_home_group_ical(uuid, integer)',
    'public.get_challenge_streak(uuid)',
    'public.get_daily_challenge_dashboard(text, text[], text, text[], text, text[])',
    'public.get_daily_challenge_dashboard_v2(text, text[], text, text[], text, text[])',
    'public.get_friends_home_activity(uuid, integer)',
    'public.get_full_profiles_for_staff(uuid[])',
    'public.get_home_game_seat_map(uuid, uuid)',
    'public.get_home_group_analytics(uuid, uuid)',
    'public.get_home_group_feed(uuid, uuid, integer, timestamp with time zone)',
    'public.get_home_group_member_engagement(uuid, uuid)',
    'public.get_home_group_public_detail(text, uuid, integer)',
    'public.get_home_group_unread_count(uuid, uuid)',
    'public.get_home_group_weekly_trends(uuid, uuid, integer)',
    'public.get_host_action_items(uuid, uuid)',
    'public.get_host_benchmarks(uuid, uuid)',
    'public.get_host_dashboard(uuid, uuid, integer)',
    'public.get_host_group_deep_dashboard(uuid, uuid, integer)',
    'public.get_host_onboarding_checklist(uuid, uuid)',
    'public.get_host_weekly_digest_payload(uuid, uuid)',
    'public.get_live_home_game_state(uuid, uuid)',
    'public.get_member_lifecycle_segments(uuid, uuid)',
    'public.get_my_followed_home_groups(uuid)',
    'public.get_my_followed_venues(uuid, integer, integer)',
    'public.get_my_home_groups(uuid)',
    'public.get_or_assign_challenges(text, text[], text, text[], text, text[])',
    'public.get_platform_integrity_report(uuid)',
    'public.get_recommended_home_groups(uuid, integer)',
    'public.get_unified_user_activity(uuid, integer)',
    'public.get_unified_user_profile(uuid)',
    'public.get_user_cross_product_summary(uuid)',
    'public.get_venue_action_items(integer, uuid)',
    'public.get_venue_claim_queue(uuid)',
    'public.get_venue_manager_dashboard(integer, uuid, integer)',
    'public.get_venue_manager_review_queue(integer, uuid)',
    'public.get_venue_public_detail(text, integer, uuid)',
    'public.has_commander_access(uuid)',
    'public.increment_bonus_progress(uuid, uuid, integer)',
    'public.is_god_mode()',
    'public.list_home_ban_appeals_for_host(uuid, text, integer, integer)',
    'public.mark_all_home_notifications_read(uuid)',
    'public.mark_home_game_seat_away(uuid, integer, boolean, uuid)',
    'public.promote_member(uuid, uuid, text, uuid)',
    'public.record_home_game_photo(uuid, uuid, text, text)',
    'public.redeem_home_group_invite_token(text, uuid)',
    'public.reject_venue_claim(uuid, uuid, text)',
    'public.release_own_home_game_seat(uuid, uuid)',
    'public.report_home_content(text, uuid, text, text, uuid)',
    'public.request_home_group_promotion(uuid, uuid, text)',
    'public.reset_home_member_strikes(uuid, uuid, uuid)',
    'public.resolve_home_report_as_host(uuid, uuid, text, text)',
    'public.respond_to_venue_review(uuid, uuid, text)',
    'public.revive_home_group(uuid, uuid)',
    'public.rsvp_to_home_game(uuid, text, uuid, integer, text)',
    'public.search_home_groups(text, text, text, text, text, double precision, double precision, numeric, boolean, uuid, integer, integer)',
    'public.search_home_groups_v2(text, text, text, text, text, text[], numeric, numeric, integer, boolean, uuid, integer, integer)',
    'public.set_home_member_private_note(uuid, uuid, text, uuid)',
    'public.set_home_member_regular(uuid, uuid, boolean, uuid)',
    'public.set_venue_cover_photo(uuid, uuid)',
    'public.submit_home_ban_appeal(uuid, text, uuid)',
    'public.submit_venue_claim_request(integer, uuid, text, text, text, text, text, text)',
    'public.submit_venue_review(integer, uuid, integer, text, text, integer, integer, integer, integer, date, text[])',
    'public.toggle_home_group_follow(uuid, uuid, boolean)',
    'public.toggle_home_post_like(uuid, uuid)',
    'public.toggle_venue_post_pin(uuid, uuid)',
    'public.toggle_venue_review_helpful(uuid, uuid)',
    'public.track_home_group_share_click(uuid, uuid)',
    'public.track_home_group_view(uuid)',
    'public.training_dashboard_lifetime_stats(uuid, text)',
    'public.training_hand_replay_recent(integer)',
    'public.transfer_home_group_ownership(uuid, uuid, uuid)',
    'public.unblock_user(uuid, uuid)',
    'public.unfollow_venue(integer, uuid)',
    'public.upload_venue_photo(integer, uuid, text, text, text, text, boolean)',
    'public.vote_home_group_poll(uuid, uuid, text[])',
    'public.withdraw_home_ban_appeal(uuid, uuid)',
    'public.withdraw_home_group_promotion(uuid, uuid)'
  ];
  v_sig text;
  v_fn regprocedure;
  v_service boolean;
  v_closed integer := 0;
  v_absent integer := 0;
BEGIN
  FOREACH v_sig IN ARRAY v_sigs LOOP
    v_fn := to_regprocedure(v_sig);
    IF v_fn IS NULL THEN
      v_absent := v_absent + 1;
      RAISE NOTICE 'not present, skipped: %', v_sig;
      CONTINUE;
    END IF;
    v_service := has_function_privilege('service_role', v_fn, 'EXECUTE');
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated', v_fn);
    -- A service_role that held EXECUTE only through PUBLIC keeps it by name.
    IF v_service AND NOT has_function_privilege('service_role', v_fn, 'EXECUTE') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', v_fn);
    END IF;
    IF has_function_privilege('anon', v_fn, 'EXECUTE')
       OR has_function_privilege('authenticated', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION 'SECDEF_STILL_BROWSER_EXECUTABLE: %', v_fn USING ERRCODE = '55000';
    END IF;
    IF has_function_privilege('service_role', v_fn, 'EXECUTE') IS DISTINCT FROM v_service THEN
      RAISE EXCEPTION 'SECDEF_SERVICE_ROLE_CHANGED: %', v_fn USING ERRCODE = '55000';
    END IF;
    v_closed := v_closed + 1;
  END LOOP;
  RAISE NOTICE 'browser roles closed on % definers, % not present', v_closed, v_absent;
END
$browser_roles_lose_unreferenced_definers$;

COMMIT;
