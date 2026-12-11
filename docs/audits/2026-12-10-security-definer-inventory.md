# SECURITY DEFINER inventory, 2026-12-10

Lane W1-A of the 2026-12-10 security swarm. Every `SECURITY DEFINER` function in
schema `public` (the schema the Data API serves; `smarter_private` is outside
`db-schemas`) that `anon` or `authenticated` could EXECUTE on 2026-12-10, read
from production's catalog with SELECT-only queries.

- Functions: 1175 (34 executable by `anon`, 1175 by `authenticated`).
- Migration: `supabase/migrations/20261211013933_browser_roles_lose_unreferenced_security_definer_functions.sql` revokes 210.
- Law: `tests/browser-roles-lose-unreferenced-security-definers.law.test.ts`.
- Native proof: `tests/sql/security-definer-review-2026-12-10/run.sh`.

## Method

1. **Mechanical.** Each body (`prosrc`) was classified:
   - **a**: consults `auth.uid()` / `auth.jwt()` / `auth.role()` / `request.jwt`, directly or through a helper that does (transitive closure over every function in `public` and `smarter_private`);
   - **b**: has a `*user*` / `player` / `member` / `owner` / `target` / `uid` / `agent` / `actor` style argument that never shares a statement with `auth.uid()`, a variable assigned from it, or a checking helper;
   - **c**: writes `club_members`, `chip_ledger`, `wallet*`, `table_seats`, `*_staff`, `*_roles`, `profiles`, `diamond*`, `promo*`, `union*`, `vip*`, `transactions` or `tournament_registrations` without a caller check;
   - **d**: returns rows that mention email, phone, hole cards, balances or similar columns without a caller check;
   - **e**: no browser caller.
2. **Callers.** Every tracked source file of Club Arena, World Hub and Commander (tests, docs, archives excluded) was scanned for each name as a quoted identifier or `/rpc/` path. Club Arena `src/`, World Hub `pages/` (non-API), `src/components|pages|hooks|stores`, Commander `pages/` (non-API) and `src/` count as browser; shared `lib` folders count as browser (conservative). Runtime-built names were added by hand: `statsRpcName` (`${base}_by_club`), `CashierDurableRecovery` (`fn_cashier_browser_recovery_${method}`), and engine calls made with a user token (`privateRecordGatewayAccess`, `horseDailyCorrectiveReview/transport`).
3. **Database readers.** RLS policies (public, realtime, storage), SECURITY INVOKER functions, views, column defaults and CHECK constraints that call a function make the browser role need EXECUTE, so those were kept.
4. **Manual.** Every function without a caller check (100), every **b** (93), **c** (1) and **d** (2) was read. No function was found acting on an arbitrary user, so no body changed.

## Counts

| class | count |
| --- | --- |
| a | 1075 |
| b | 93 |
| c | 1 |
| d | 2 |
| e | 406 |
| none of a-e | 33 |

| decision | count |
| --- | --- |
| KEEP: browser caller, checks caller | 730 |
| KEEP: browser caller, safe by design (read) | 39 |
| KEEP: first created after 2026-11-20 (possible in-flight client) | 5 |
| KEEP: pinned by the cashier successor contract | 4 |
| KEEP: reached by invoker_fn running as the browser role | 26 |
| KEEP: reached by invoker_fn, policy running as the browser role | 4 |
| KEEP: reached by invoker_fn, policy, view running as the browser role | 2 |
| KEEP: reached by policy running as the browser role | 40 |
| KEEP: reached by policy, view running as the browser role | 4 |
| KEEP: reached by view running as the browser role | 3 |
| KEEP: server route may forward a user JWT | 87 |
| KEEP: trigger function (not callable as RPC) | 21 |
| REVOKE anon+authenticated | 210 |

## Findings kept open (not changed by this lane)

- `fn_home_is_group_staff(p_caller, p_group_id)` is anon-executable and, without a session, answers for the `p_caller` it is given: an anonymous caller can ask whether a named user is staff of a named home group. RLS policies on the home-game tables call it as the browser role, so it cannot simply be revoked; the fix is a policy-side `auth.uid()` argument.
- Server routes in World Hub (`pages/api/geeves/ask.js`, `pages/api/public/live-games/*.js`, `pages/api/auth/ensure-profile.js`) fall back to the public anon key when `SUPABASE_SERVICE_ROLE_KEY` is missing, so their functions keep their anon/authenticated grants until those routes stop falling back.
- 21 trigger functions remain executable by browser roles; PostgREST cannot call a trigger function, so this is hygiene only.

## Inventory

| function | executable by | callers | class | decision | note |
| --- | --- | --- | --- | --- | --- |
| `accept_friendship(p_friendship_id uuid)` | authenticated | CA:browser WH:browser | a | KEEP: browser caller, checks caller |  |
| `assign_home_game_seat(p_game_id uuid, p_seat_number integer, p_user_id uuid, p_player_name text, p_caller_user_id uuid)` | authenticated | none | a,b,e | REVOKE anon+authenticated | target param p_user_id,p_player_name read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `atomic_table_buyin(p_user_id uuid, p_table_id uuid, p_seat_number integer, p_amount numeric, p_auto_rebuy boolean, p_club_id uuid, p_idempotency_key uuid)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `atomic_table_rebuy(p_user_id uuid, p_table_id uuid, p_amount numeric, p_idempotency_key uuid)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `block_user(p_blocked_user_id uuid, p_caller_user_id uuid, p_reason text)` | authenticated | none | a,b,e | REVOKE anon+authenticated | target param p_blocked_user_id read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `broadcast_to_home_game_rsvps(p_game_id uuid, p_message text, p_caller_user_id uuid, p_include_maybe boolean)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `broadcast_to_home_group_roster(p_group_id uuid, p_caller_user_id uuid, p_title text, p_body text, p_include_members boolean, p_include_followers boolean, p_link_path text)` | authenticated | CMD:server | a,b,e | KEEP: server route may forward a user JWT | target param p_caller_user_id read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `buy_streak_freeze(p_user_id uuid, p_cost integer, p_request_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `ca_brain_telemetry(p_days integer)` | authenticated | WH:browser | a | KEEP: browser caller, checks caller |  |
| `ca_can_oversee_union(p_union_id uuid)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `ca_can_read_club_production(p_club_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `ca_can_read_whole_club_production(p_club_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `ca_can_view_club(p_club_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `ca_can_view_club_finances(p_club_id uuid)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `ca_can_view_whole_club_report(p_club_id uuid)` | authenticated | CA:server | a,e | KEEP: server route may forward a user JWT |  |
| `ca_claim_active_login(p_device_id text, p_label text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `ca_club_activity(p_club_id uuid, p_limit integer)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `ca_club_chip_ledger(p_club_id uuid, p_limit integer, p_before timestamp with time zone, p_include_hand_rows boolean)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `ca_club_dashboard_stats(p_club_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `ca_club_data_export_cancel(p_export_id uuid)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `ca_club_data_export_page(p_export_id uuid, p_offset integer, p_limit integer)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `ca_club_data_player_search(p_club_id uuid, p_search text, p_limit integer)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `ca_club_data_player_totals(p_club_id uuid, p_start date, p_end date, p_game text, p_stakes text, p_search text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `ca_club_data_screen(p_club_id uuid, p_start date, p_end date, p_game text, p_stakes text, p_search text, p_limit integer)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `ca_club_data_snapshot(p_club_id uuid, p_start date, p_end date, p_game text, p_stakes text, p_search text, p_limit integer)` | authenticated | CA:server | a,e | KEEP: server route may forward a user JWT |  |
| `ca_club_data_snapshot_v2(p_club_id uuid, p_start date, p_end date, p_game text, p_stakes text, p_search text, p_limit integer)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `ca_club_data_union_weeks(p_club_id uuid, p_start date, p_end date)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `ca_club_financials(p_club_id uuid, p_start date, p_end date)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `ca_club_game_export_start(p_club_id uuid, p_start date, p_end date, p_game text, p_stakes text, p_search text, p_sort text, p_request_id uuid)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `ca_club_game_page(p_club_id uuid, p_start date, p_end date, p_game text, p_stakes text, p_search text, p_sort text, p_cursor jsonb, p_limit integer)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `ca_club_grantable_roles(p_club_id uuid, p_target_user_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `ca_club_hit_run_status(p_club_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `ca_club_insurance_report(p_club_id uuid, p_days integer)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `ca_club_live_seats(p_club_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `ca_club_member_detail(p_club_id uuid, p_user_id uuid, p_from date, p_to date)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `ca_club_member_downline(p_club_id uuid, p_user_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `ca_club_member_downline_in_range(p_club_id uuid, p_user_id uuid, p_from date, p_to date)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `ca_club_member_notes_update(p_club_id uuid, p_target_user_id uuid, p_nickname text, p_remark text, p_request_id text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `ca_club_member_search(p_club_id uuid, p_search text, p_limit integer)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `ca_club_member_statistics(p_club_id uuid, p_user_id uuid, p_variant text, p_from date, p_to date)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `ca_club_member_timeouts(p_club_id uuid, p_user_id uuid, p_days integer)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `ca_club_member_upline_chain(p_club_id uuid, p_user_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `ca_club_member_win_loss(p_club_id uuid, p_user_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `ca_club_members(p_club_id uuid, p_search text, p_since timestamp with time zone, p_limit integer, p_offset integer, p_sort text, p_role text)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `ca_club_members_export(p_club_id uuid, p_search text, p_filter text, p_sort text, p_user_ids uuid[])` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `ca_club_members_overview(p_club_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `ca_club_members_page(p_club_id uuid, p_search text, p_filter text, p_sort text, p_cursor jsonb, p_limit integer)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `ca_club_members_period_summary(p_club_id uuid, p_user_ids uuid[], p_period text)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `ca_club_members_summary(p_club_id uuid)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `ca_club_members_win_loss(p_club_id uuid, p_user_ids uuid[], p_period text)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `ca_club_my_downline(p_club_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `ca_club_operations_overview(p_club_id uuid)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `ca_club_overlay_pnl(p_club_id uuid, p_days integer)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `ca_club_player_breakdown(p_club_id uuid, p_start date, p_end date, p_limit integer)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `ca_club_player_export_start(p_club_id uuid, p_start date, p_end date, p_sort text, p_request_id uuid)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `ca_club_player_history(p_club_id uuid, p_target_user_id uuid, p_kind text, p_from date, p_to date, p_cursor jsonb, p_limit integer)` | authenticated | CA:browser | a,b | KEEP: browser caller, checks caller | target param p_target_user_id read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `ca_club_player_page(p_club_id uuid, p_start date, p_end date, p_sort text, p_search text, p_cursor jsonb, p_limit integer)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `ca_club_revenue(p_club_id uuid, p_days integer)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `ca_club_roster_can_subscribe(topic text)` | authenticated | CA:server | a,e | KEEP: reached by policy running as the browser role |  |
| `ca_club_tables(p_club_id uuid, p_limit integer)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `ca_club_top_players(p_club_id uuid, p_since timestamp with time zone, p_limit integer, p_sort text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `ca_club_tournaments(p_club_id uuid, p_limit integer, p_days integer)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `ca_club_union_invoices(p_club_id uuid, p_limit integer)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `ca_financial_admin_revenue_series(p_club_id uuid, p_days integer)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `ca_gto_v31_approve_input_bundle(p_bundle jsonb)` | authenticated | WH:browser WH:server | a | KEEP: browser caller, checks caller |  |
| `ca_gto_v31_certification_status(p_dataset_id uuid)` | authenticated | CA:server WH:browser WH:server | a | KEEP: browser caller, checks caller |  |
| `ca_gto_v31_revoke_input_bundle(p_input_bundle_id uuid, p_reason text)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `ca_heads_up_rematch_respond(p_source_tournament_id uuid, p_accept boolean)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `ca_heads_up_rematch_state(p_source_tournament_id uuid)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `ca_horse_audit_watch_status(p_days integer)` | authenticated | WH:browser | a | KEEP: browser caller, checks caller |  |
| `ca_horse_daily_audit(p_days integer)` | authenticated | WH:browser | a | KEEP: browser caller, checks caller |  |
| `ca_horse_data_ledger(p_day date)` | authenticated | WH:browser | a | KEEP: browser caller, checks caller |  |
| `ca_horse_frequency_card(p_days integer)` | authenticated | WH:browser | a | KEEP: browser caller, checks caller |  |
| `ca_horse_hand_reviews(p_horse uuid, p_variant text, p_format text, p_tag text, p_win boolean, p_from timestamp with time zone, p_to timestamp with time zone, p_limit integer, p_offset integer)` | authenticated | WH:browser | a | KEEP: browser caller, checks caller |  |
| `ca_horse_league_card(p_runs integer)` | authenticated | WH:browser | a | KEEP: browser caller, checks caller |  |
| `ca_horse_review_summary(p_days integer)` | authenticated | WH:browser | a | KEEP: browser caller, checks caller |  |
| `ca_horse_solver_agreement(p_runs integer)` | authenticated | WH:browser | a | KEEP: browser caller, checks caller |  |
| `ca_horse_solver_agreement_decisions(p_day date, p_reference text, p_limit integer)` | authenticated | WH:browser | a | KEEP: browser caller, checks caller |  |
| `ca_horse_solver_agreement_v31_decisions(p_day date, p_limit integer)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `ca_horse_tag_trends(p_days integer)` | authenticated | WH:browser | a | KEEP: browser caller, checks caller |  |
| `ca_horse_tournament_card(p_days integer)` | authenticated | WH:browser | a | KEEP: browser caller, checks caller |  |
| `ca_list_devices(p_device_id text)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `ca_member_record_can_subscribe(topic text)` | authenticated | CA:server | a,e | KEEP: reached by policy running as the browser role |  |
| `ca_own_hand_history_by_club(p_club_id uuid, p_table_id uuid, p_limit integer, p_offset integer)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `ca_own_hand_history_separated_by_club(p_club_id uuid, p_table_id uuid, p_limit integer, p_offset integer, p_game_mode text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `ca_player_cash_opportunity_stats(p_user uuid, p_days integer, p_tz text, p_asset text, p_club uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `ca_player_class_hands(p_user uuid, p_hand_class text, p_position text, p_variant text, p_days integer, p_limit integer, p_asset text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `ca_player_class_hands_by_club(p_user uuid, p_hand_class text, p_position text, p_variant text, p_days integer, p_limit integer, p_asset text, p_club_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `ca_player_ev_curve(p_user uuid, p_days integer, p_limit integer, p_asset text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `ca_player_ev_curve_by_club(p_user uuid, p_days integer, p_limit integer, p_asset text, p_club_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `ca_player_hand_grid(p_user uuid, p_position text, p_variant text, p_days integer, p_asset text)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `ca_player_hand_grid_by_club(p_user uuid, p_position text, p_variant text, p_days integer, p_asset text, p_club_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `ca_player_hand_rake_share(p_hand_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `ca_player_hands_separated(p_user uuid, p_mode text, p_limit integer, p_asset text, p_game_mode text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `ca_player_hands_separated_by_club(p_user uuid, p_mode text, p_limit integer, p_asset text, p_club_id uuid, p_game_mode text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `ca_player_hands_v2(p_user uuid, p_mode text, p_limit integer, p_asset text)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `ca_player_hands_v2_by_club(p_user uuid, p_mode text, p_limit integer, p_asset text, p_club_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `ca_player_history_can_read(p_club_id uuid)` | authenticated | none | a,e | KEEP: reached by policy running as the browser role |  |
| `ca_player_menu_cash_stats(p_table_id uuid, p_player_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `ca_player_nemesis(p_user uuid, p_days integer, p_min_hands integer, p_limit integer, p_asset text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `ca_player_nemesis_by_club(p_user uuid, p_days integer, p_min_hands integer, p_limit integer, p_asset text, p_club_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `ca_player_rake_stats(p_user uuid, p_days integer, p_asset text)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `ca_player_rake_stats_by_club(p_user uuid, p_days integer, p_asset text, p_club_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `ca_player_rake_stats_calendar(p_user uuid, p_days integer, p_asset text, p_tz text)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `ca_player_rake_stats_calendar_by_club(p_user uuid, p_days integer, p_asset text, p_club_id uuid, p_tz text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `ca_player_stats_cash_sessions(p_user uuid, p_club_id uuid, p_days integer, p_tz text, p_asset text, p_limit integer)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `ca_player_stats_club_comparison(p_user uuid, p_days integer, p_asset text, p_tz text)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `ca_player_stats_club_comparison_separated(p_user uuid, p_days integer, p_asset text, p_tz text, p_game_mode text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `ca_player_stats_financial_report(p_user uuid, p_club_id uuid, p_days integer, p_tz text, p_asset text)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `ca_player_stats_hand_evidence(p_user uuid, p_club_id uuid, p_asset text, p_variant text, p_position text, p_big_blind numeric, p_from timestamp with time zone, p_to timestamp with time zone, p_outcome text, p_showdown boolean, p_all_in boolean, p_big_pots boolean, p_noted boolean, p_hand_class text, p_tournament boolean, p_cash_metric text, p_cash_session_id uuid, p_cursor_played_at timestamp with time zone, p_cursor_hand_id uuid, p_limit integer)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `ca_player_stats_overview_separated(p_user uuid, p_days integer, p_tz text, p_asset text, p_game_mode text)` | authenticated | CA:browser WH:server | a | KEEP: browser caller, checks caller |  |
| `ca_player_stats_overview_separated_by_club(p_user uuid, p_days integer, p_tz text, p_asset text, p_club_id uuid, p_game_mode text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `ca_player_stats_overview_v2(p_user uuid, p_days integer, p_tz text, p_asset text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `ca_player_stats_overview_v2_by_club(p_user uuid, p_days integer, p_tz text, p_asset text, p_club_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `ca_player_stats_pulse(p_user uuid, p_asset text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `ca_player_stats_pulse_by_club(p_user uuid, p_asset text, p_club_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `ca_player_stats_shared_clubs(p_target_user uuid, p_asset text)` | authenticated | CA:browser | a,b | KEEP: browser caller, checks caller | target param p_target_user read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `ca_player_stats_shared_overview_v1(p_target_user uuid, p_club_id uuid, p_days integer, p_tz text, p_asset text)` | authenticated | none | a,b,e | REVOKE anon+authenticated | target param p_target_user read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `ca_player_stats_shared_separated(p_target_user uuid, p_club_id uuid, p_days integer, p_tz text, p_asset text, p_game_mode text)` | authenticated | CA:browser | a,b | KEEP: browser caller, checks caller | target param p_target_user read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `ca_promo_vault_buy(p_club_id uuid, p_item_key text, p_quantity integer)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `ca_promo_vault_catalog(p_club_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `ca_promo_vault_grant(p_club_id uuid, p_item_key text, p_recipient_user_id uuid, p_quantity integer, p_note text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `ca_promo_vault_grant(p_club_id uuid, p_item_key text, p_recipient_user_id uuid, p_quantity integer, p_note text, p_op_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `ca_promo_vault_records(p_club_id uuid, p_limit integer)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `ca_public_arena_record_separated(p_target_user uuid, p_game_mode text, p_asset text)` | authenticated | CA:browser | a,b | KEEP: browser caller, checks caller | target param p_target_user read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `ca_public_arena_record_v1(p_target_user uuid)` | authenticated | none | a,b,e | REVOKE anon+authenticated | target param p_target_user read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `ca_rake_export_start(p_scope_type text, p_scope_id uuid, p_start date, p_end date, p_agent_user_id uuid, p_search text, p_sort text, p_request_id uuid)` | authenticated | CA:browser CA:server | a,b | KEEP: browser caller, checks caller | target param p_agent_user_id read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `ca_rake_export_start_pacific_v2(p_scope_type text, p_scope_id uuid, p_start date, p_end date, p_agent_user_id uuid, p_search text, p_sort text, p_request_id uuid)` | authenticated | CA:browser | a,b | KEEP: browser caller, checks caller | target param p_agent_user_id read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `ca_rake_export_start_v2(p_scope_type text, p_scope_id uuid, p_start date, p_end date, p_agent_user_id uuid, p_search text, p_sort text, p_request_id uuid)` | authenticated | CA:browser CA:server | a,b | KEEP: browser caller, checks caller | target param p_agent_user_id read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `ca_rake_snapshot(p_scope text, p_club_id uuid, p_union_id uuid, p_start date, p_end date, p_agent_user_id uuid, p_limit integer, p_offset integer, p_search text, p_sort text)` | authenticated | CA:server | a,e | KEEP: server route may forward a user JWT |  |
| `ca_rake_snapshot_pacific_v2(p_scope text, p_club_id uuid, p_union_id uuid, p_start date, p_end date, p_agent_user_id uuid, p_limit integer, p_offset integer, p_search text, p_sort text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `ca_rake_snapshot_v2(p_scope text, p_club_id uuid, p_union_id uuid, p_start date, p_end date, p_agent_user_id uuid, p_limit integer, p_offset integer, p_search text, p_sort text)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `ca_record_device_sighting(p_device_id text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `ca_register_new_device(p_device_id text, p_label text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `ca_request_pairing(p_device_id text, p_target_device_id uuid, p_label text)` | authenticated | CA:browser | a,b | KEEP: browser caller, checks caller | target param p_target_device_id read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `ca_resolve_pairing(p_request_id uuid, p_approve boolean, p_caller_device_id text)` | authenticated | CA:browser | a,b | KEEP: browser caller, checks caller | target param p_caller_device_id read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `ca_solver_pipeline_liveness()` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `ca_table_review_hands(p_table_id uuid, p_hand_ids uuid[], p_before bigint, p_limit integer, p_game_mode text, p_offset integer)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `ca_touch_member_fee_rollup()` | authenticated | none | e | REVOKE anon+authenticated | no caller check and no reader |
| `ca_tournament_my_downline_ids(p_tournament_id uuid, p_club_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `ca_union_insurance_pnl(p_union_id uuid, p_days integer)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `ca_union_record_presettlement(p_union_id uuid, p_club_id uuid, p_amount numeric, p_method text, p_reference text, p_note text)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `ca_union_set_statement_paid(p_invoice_id uuid, p_paid boolean, p_amount numeric, p_note text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `ca_union_statement_board(p_union_id uuid, p_period_end date, p_history integer)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `ca_union_statement_payment_actions(p_invoice_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `ca_viewer_sees_certification_identities()` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `calculate_agent_settlement(p_period_id uuid, p_agent_id uuid)` | authenticated | none | a,b,e | REVOKE anon+authenticated | target param p_agent_id read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `calculate_agent_spread(p_agent_id uuid, p_period_id uuid)` | authenticated | CA:browser | a,b | KEEP: browser caller, checks caller | target param p_agent_id read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `cancel_home_game(p_game_id uuid, p_caller_user_id uuid, p_reason text)` | authenticated | WH:browser | a | KEEP: browser caller, checks caller |  |
| `check_username_available(p_username text)` | anon, authenticated | WH:lib | a | KEEP: browser caller, checks caller |  |
| `check_username_with_suggestions(p_username text)` | anon, authenticated | WH:server | a,e | KEEP: server route may forward a user JWT |  |
| `checkin_to_home_game(p_game_id uuid, p_member_user_id uuid, p_caller_user_id uuid)` | authenticated | none | a,b,e | REVOKE anon+authenticated | target param p_member_user_id read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `checkin_to_venue(p_venue_id integer, p_caller_user_id uuid, p_message text)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `claim_daily_challenges(p_user_id uuid, p_challenge_row_ids uuid[], p_request_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `claim_home_game_seat(p_game_id uuid, p_seat_number integer, p_caller_user_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `claim_social_profile(p_full_name text, p_username text, p_phone text)` | authenticated | WH:server | a,e | KEEP: server route may forward a user JWT |  |
| `clone_home_game(p_source_game_id uuid, p_new_scheduled_date date, p_caller_user_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `close_home_game_rsvps(p_game_id uuid, p_caller_user_id uuid, p_reopen boolean)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `commander_clock_write(p_tournament_id uuid, p_clock_state jsonb, p_updates jsonb)` | authenticated | CA:server CMD:server | a,e | KEEP: reached by invoker_fn running as the browser role |  |
| `complete_home_game(p_game_id uuid, p_caller_user_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `create_home_game_from_template(p_template_id uuid, p_scheduled_date date, p_caller_user_id uuid, p_title text, p_address text, p_address_visible_to text)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `create_home_game_template(p_group_id uuid, p_caller_user_id uuid, p_name text, p_description text, p_game_type text, p_stakes text, p_format text, p_buyin_min numeric, p_buyin_max numeric, p_default_start_time time without time zone, p_max_players integer, p_min_players integer, p_allow_guests boolean, p_guest_limit integer, p_food_drinks text, p_special_rules text, p_is_default boolean)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `create_home_group(p_caller_user_id uuid, p_name text, p_description text, p_is_private boolean, p_is_21_plus boolean, p_is_charity boolean, p_city text, p_state text, p_smoking_policy text, p_timezone text, p_profile_photo_url text)` | authenticated | none | a,b,e | REVOKE anon+authenticated | target param p_profile_photo_url read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `create_home_group_invite_token(p_group_id uuid, p_caller_user_id uuid, p_max_uses integer, p_expires_at timestamp with time zone, p_label text)` | authenticated | WH:server | a,e | KEEP: server route may forward a user JWT |  |
| `create_home_group_poll(p_group_id uuid, p_caller_user_id uuid, p_question text, p_options jsonb, p_poll_type text, p_closes_at timestamp with time zone)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `create_home_group_post(p_group_id uuid, p_caller_user_id uuid, p_content text, p_post_type text, p_image_urls text[], p_video_url text, p_is_pinned boolean, p_visible_to text)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `create_home_post_comment(p_post_id uuid, p_caller_user_id uuid, p_content text)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `create_venue_post(p_venue_id integer, p_caller_user_id uuid, p_content text, p_post_type text, p_image_urls text[], p_video_url text, p_is_pinned boolean)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `delete_home_group_post(p_post_id uuid, p_caller_user_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `delete_venue_post(p_post_id uuid, p_caller_user_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `detect_collusion_pairs(p_club_id uuid, p_threshold numeric, p_min_hands integer)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `detect_suspicious_plays(p_club_id uuid, p_limit integer)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `edit_home_game(p_game_id uuid, p_caller_user_id uuid, p_updates jsonb)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `edit_home_group(p_group_id uuid, p_caller_user_id uuid, p_updates jsonb)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `edit_home_group_post(p_post_id uuid, p_caller_user_id uuid, p_content text, p_image_urls text[], p_is_pinned boolean)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `edit_venue_post(p_post_id uuid, p_caller_user_id uuid, p_content text, p_post_type text, p_image_urls text[], p_video_url text)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `export_home_group_members_csv(p_group_id uuid, p_caller_user_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `find_live_games_nearby(p_lat double precision, p_lng double precision, p_radius_miles numeric, p_game_type text, p_stakes text)` | anon, authenticated | WH:server | e | KEEP: server route may forward a user JWT | public venue directory data |
| `find_similar_questions(search_query text, similarity_threshold numeric, max_results integer)` | anon, authenticated | WH:server | e | KEEP: server route may forward a user JWT | public training question bank (World Hub server route, service key) |
| `flag_venue_review(p_review_id uuid, p_caller_user_id uuid, p_reason text, p_detail text)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_accept_private_game_invite(p_tournament_id uuid, p_invite_token text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_accounting_party_users(p_kind text, p_id uuid)` | authenticated | none | a,e | KEEP: reached by policy running as the browser role |  |
| `fn_accounting_run_observation_v1(p_expected_actor_id uuid, p_scope_kind text, p_scope_id uuid, p_period_start timestamp with time zone, p_period_end timestamp with time zone)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_achievement_record_login()` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_achievement_record_progress(p_user_id uuid, p_achievement_id text, p_progress numeric, p_target numeric)` | authenticated | CA:browser | a,b | KEEP: browser caller, checks caller | target param p_user_id,p_target read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `fn_action_player_report(p_report_id uuid, p_status text, p_admin_notes text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_active_maintenance_release_boundary()` | anon, authenticated | CA:server | a,e | KEEP: reached by invoker_fn running as the browser role |  |
| `fn_actor_can_manage_club_treasury(p_club_id uuid)` | authenticated | CA:server | a,e | KEEP: server route may forward a user JWT |  |
| `fn_ad_campaign_list(p_club_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ad_campaign_report(p_campaign_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ad_campaign_review(p_campaign_id uuid, p_decision text, p_note text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_admin_horse_fleet_counts()` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_admin_platform_aggregates(p_since timestamp with time zone)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_admin_remove_player_chips(p_club_id uuid, p_player_id uuid, p_amount numeric, p_reason text, p_op_id uuid)` | authenticated | CA:server WH:server | a,e | KEEP: server route may forward a user JWT |  |
| `fn_admin_remove_tournament_player(p_tournament_id uuid, p_user_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_admin_update_agent(p_agent_id uuid, p_status text, p_role text, p_credit_limit numeric, p_commission_rate numeric, p_player_rakeback_rate numeric, p_assigned_by uuid, p_credit_reason text, p_is_prepaid boolean)` | authenticated | CA:browser | a,b | KEEP: browser caller, checks caller | target param p_agent_id read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `fn_agent_attach_player(p_club_id uuid, p_agent_user_id uuid, p_player_id uuid)` | authenticated | CA:browser | a,b | KEEP: browser caller, checks caller | target param p_agent_user_id read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `fn_agent_can_watch_table(p_table_id uuid, p_viewer_user_id uuid)` | authenticated | CA:server | a,e | KEEP: server route may forward a user JWT |  |
| `fn_agent_claim_commission(p_club_id uuid, p_op_id uuid, p_max_rows integer)` | authenticated | WH:server | a,e | KEEP: server route may forward a user JWT |  |
| `fn_agent_credit_reduction_receipt_v1(p_expected_actor_id uuid, p_operation_id uuid, p_club_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_agent_credit_reduction_snapshot_v1(p_expected_actor_id uuid, p_club_id uuid, p_target_user_id uuid)` | authenticated | CA:browser | a,b | KEEP: browser caller, checks caller | target param p_target_user_id read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `fn_agent_downline_commission(p_club_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_agent_downline_rake(p_agent_user_id uuid, p_club_id uuid, p_since timestamp with time zone, p_until timestamp with time zone, p_search text, p_limit integer)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_agent_downline_rake_summary(p_agent_user_id uuid, p_club_id uuid, p_since timestamp with time zone, p_until timestamp with time zone)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_agent_may_read_commission(p_club_id uuid, p_user_id uuid)` | authenticated | none | a,b,e | REVOKE anon+authenticated | target param p_user_id read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `fn_agent_player_breakdown(p_agent_user_id uuid, p_period_start timestamp with time zone, p_period_end timestamp with time zone)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_agent_roster_report(p_agent_user_id uuid, p_since timestamp with time zone, p_until timestamp with time zone)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_agent_roster_report(p_agent_user_id uuid, p_since timestamp with time zone, p_until timestamp with time zone, p_club_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_agent_set_player_rakeback(p_club_id uuid, p_rate numeric)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_agent_unsettled_commission(p_club_id uuid, p_user_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_agent_wallet_claim_back(p_club_id uuid, p_transaction_id uuid, p_amount numeric, p_reason text, p_op_id uuid)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_agent_wallet_reversible(p_club_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_agent_wallet_self_stake(p_club_id uuid, p_amount numeric, p_reason text, p_op_id uuid)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_agent_wallet_send(p_club_id uuid, p_to_user_id uuid, p_amount numeric, p_destination text, p_reason text, p_op_id uuid)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_agent_watch_table_metadata(p_table_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_agent_weekly_statement(p_agent_user_id uuid, p_period_start timestamp with time zone, p_period_end timestamp with time zone)` | authenticated | CA:browser WH:server | a | KEEP: browser caller, checks caller |  |
| `fn_agent_weekly_statement(p_agent_user_id uuid, p_period_start timestamp with time zone, p_period_end timestamp with time zone, p_club_id uuid)` | authenticated | CA:browser WH:server | a | KEEP: browser caller, checks caller |  |
| `fn_anonymize_hg_user_content(p_user_id uuid, p_requested_by uuid)` | authenticated | WH:server | a,e | KEEP: server route may forward a user JWT |  |
| `fn_apply_credit_payment(p_invoice_id uuid, p_amount numeric, p_method text)` | authenticated | WH:server | a,e | KEEP: server route may forward a user JWT |  |
| `fn_apply_mystery_bounty_config(p_tournament_id uuid, p_config jsonb)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_apply_reviewed_club_assignment(p_club_id uuid, p_member_user_ids uuid[], p_agent_user_id uuid, p_op_id uuid, p_review_token text, p_expected_agent_user_id uuid)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_assign_agent_to_super_agent(p_agent_user_id uuid, p_super_agent_user_id uuid, p_club_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_assign_player_to_agent(p_player_user_id uuid, p_agent_user_id uuid, p_club_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_bankroll_challenge_board()` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_bankroll_challenge_disqualify_chip_dumping(p_user_id uuid, p_detail text)` | authenticated | none | a,b,e | KEEP: first created after 2026-11-20 (possible in-flight client) | target param p_user_id read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `fn_bankroll_challenge_my_status()` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_bankroll_challenge_review(p_user_id uuid, p_decision text, p_note text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_batch_club_member_counts(p_club_ids uuid[])` | authenticated | CA:browser | - | KEEP: browser caller, safe by design (read) | read by hand: no per-user data or a public figure |
| `fn_batch_club_realtime_active_counts(p_club_ids uuid[])` | authenticated | CA:browser | - | KEEP: browser caller, safe by design (read) | read by hand: no per-user data or a public figure |
| `fn_batch_club_realtime_member_counts(p_club_ids uuid[])` | authenticated | CA:browser | - | KEEP: browser caller, safe by design (read) | read by hand: no per-user data or a public figure |
| `fn_batch_union_floor_players(p_union_ids uuid[])` | authenticated | CA:browser | - | KEEP: browser caller, safe by design (read) | read by hand: no per-user data or a public figure |
| `fn_batch_union_realtime_active_counts(p_union_ids uuid[])` | authenticated | CA:browser | - | KEEP: browser caller, safe by design (read) | read by hand: no per-user data or a public figure |
| `fn_batch_union_realtime_member_counts(p_union_ids uuid[])` | authenticated | CA:browser | - | KEEP: browser caller, safe by design (read) | read by hand: no per-user data or a public figure |
| `fn_bbj_allocation_policy(p_pool_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_bbj_analytics(p_pool_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_bbj_arm_drill(p_table_id uuid, p_note text, p_kind text)` | authenticated | CA:server | a,e | KEEP: server route may forward a user JWT |  |
| `fn_bbj_chip_rake_brackets()` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_bbj_contributions_by_day(p_union_id uuid, p_days integer)` | authenticated | WH:server | a,e | KEEP: server route may forward a user JWT |  |
| `fn_bbj_diamond_cash_rake_schedule()` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_bbj_drill_arms()` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_bbj_hand_detail(p_payout_id uuid)` | authenticated | CA:browser CA:server | d | KEEP: browser caller, safe by design (read) | public jackpot board by design; hand_history.hole_cards holds only showdown holdings (checked on the 8 newest BBJ hands) |
| `fn_bbj_mini_for_club(p_club_id uuid)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_bbj_my_contribution(p_pool_id uuid, p_days integer)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_bbj_near_miss_summary(p_pool_id uuid, p_days integer)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_bbj_pool_facts(p_pool_id uuid)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_bbj_pool_for_club(p_club_id uuid)` | authenticated | CA:browser WH:browser WH:server | - | KEEP: browser caller, safe by design (read) | read by hand: no per-user data or a public figure |
| `fn_bbj_promo_facts(p_pool_id uuid)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_bbj_recent_hits(p_pool_id uuid, p_limit integer, p_before timestamp with time zone, p_before_id uuid, p_kind text)` | authenticated | CA:browser CA:server | d | KEEP: browser caller, safe by design (read) | public jackpot board by design; only the two showdown holdings are returned |
| `fn_bbj_set_club_mini_enabled(p_club_id uuid, p_enabled boolean)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_bbj_set_club_mini_floor(p_club_id uuid, p_floor numeric)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_bbj_set_union_mini_enabled(p_union_id uuid, p_enabled boolean)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_bbj_set_union_mini_floor(p_union_id uuid, p_floor numeric)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_bump_friend_challenge_progress(p_challenge_type text, p_amount numeric)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_ack_player_notice(p_notice_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_agent_payables(p_club_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_balance_asof_admin(p_entity_type text, p_entity_id uuid, p_asof timestamp with time zone)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_ban_club_player(p_club_id uuid, p_user_id uuid, p_reason text, p_expires_at timestamp with time zone)` | authenticated | CA:browser | a,b | KEEP: browser caller, checks caller | target param p_user_id read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `fn_ca_called_river_mucked_cards(p_hand_ids uuid[])` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_can_manage_agents(p_club_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_ca_can_overwrite_club_card(p_object_name text, p_object_owner uuid)` | authenticated | none | a,e | KEEP: reached by policy running as the browser role |  |
| `fn_ca_can_read_table_chat(p_table_id uuid)` | authenticated | WH:server | a,e | KEEP: reached by policy running as the browser role |  |
| `fn_ca_can_read_tournament_roster(p_tournament_id uuid)` | anon, authenticated | none | a,e | KEEP: reached by policy, view running as the browser role |  |
| `fn_ca_can_review_integrity(p_club_id uuid)` | authenticated | none | a,e | KEEP: reached by invoker_fn running as the browser role |  |
| `fn_ca_can_view_drift_console()` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_can_write_club_art(p_object_name text)` | authenticated | none | a,e | KEEP: reached by policy running as the browser role |  |
| `fn_ca_cash_buyin_receipt(p_idempotency_key uuid, p_table_id uuid)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_ca_chat_table_hides_identity(p_table_id uuid)` | authenticated | none | e | KEEP: reached by policy running as the browser role | read by hand: no per-user data or a public figure |
| `fn_ca_chip_statement(p_scope text, p_club_id uuid, p_before timestamp with time zone, p_limit integer)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_ca_chip_statement_page(p_scope text, p_club_id uuid, p_cursor jsonb, p_limit integer)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_chip_store_declared()` | authenticated | CA:server | e | KEEP: trigger function (not callable as RPC) | read by hand: no per-user data or a public figure |
| `fn_ca_club_data_scope(p_club_id uuid)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_ca_club_gets_a_baseline()` | authenticated | none | e | KEEP: trigger function (not callable as RPC) | read by hand: no per-user data or a public figure |
| `fn_ca_club_hand_flags(p_club_id uuid, p_status text, p_limit integer)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_club_user_reporting_scope(p_club_id uuid, p_user_id uuid)` | authenticated | none | b,e | REVOKE anon+authenticated | no caller check and no reader |
| `fn_ca_commerce_activate_launch_cohort(p_effective_at timestamp with time zone)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_ca_commerce_activate_trial(p_scope_kind text, p_scope_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_commerce_admission(p_scope_kind text, p_scope_id uuid, p_action text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_commerce_admission_report(p_days integer)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_commerce_catalog(p_scope_kind text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_commerce_comparison_list(p_sku text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_commerce_comparison_record(p_sku text, p_source_name text, p_source_url text, p_observed_price numeric, p_observed_unit text, p_observed_at timestamp with time zone, p_conversion_note text, p_price_version_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_commerce_comparison_verify(p_evidence_id uuid, p_price_version_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_commerce_earnings_coverage(p_scope_kind text, p_scope_id uuid, p_days integer)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_commerce_metrics(p_days integer)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_commerce_policies(p_kind text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_commerce_price_draft(p_sku text, p_diamonds integer, p_price_rule text, p_cap_diamonds integer, p_price_authority text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_commerce_price_publish(p_price_version_id uuid, p_effective_from timestamp with time zone)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_commerce_price_retire(p_price_version_id uuid, p_effective_to timestamp with time zone)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_commerce_price_validate(p_price_version_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_commerce_price_versions(p_sku text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_commerce_product_support(p_sku text, p_supported boolean)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_commerce_purchase(p_quote_id uuid, p_request_key text, p_purchase_kind text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_commerce_quote(p_scope_kind text, p_scope_id uuid, p_lines jsonb, p_sponsorship_id uuid, p_renewal_max_diamonds integer, p_purchase_kind text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_commerce_receipts(p_scope_kind text, p_scope_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_commerce_refund(p_purchase_id uuid, p_line_index integer, p_amount integer, p_reason text, p_request_key text)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_ca_commerce_refund_decide(p_request_id uuid, p_approve boolean, p_amount integer, p_note text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_commerce_refund_queue(p_state text, p_limit integer)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_commerce_refund_request(p_purchase_id uuid, p_line_index integer, p_reason text, p_request_key text, p_details text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_commerce_scope_status(p_scope_kind text, p_scope_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_commerce_set_renewal(p_entitlement_id uuid, p_enabled boolean, p_max_diamonds integer, p_sku text, p_quantity integer)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_commerce_settings_set(p_checkout_enabled boolean, p_catalog_visible boolean, p_admission_enforced_from timestamp with time zone, p_clear_admission boolean)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_commerce_sponsorship_set(p_union_id uuid, p_club_id uuid, p_total_budget integer, p_per_club_budget integer, p_effective_to timestamp with time zone, p_sponsorship_id uuid, p_revoke boolean)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_commerce_trial_review_decide(p_review_id uuid, p_approve boolean, p_note text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_commerce_trial_review_request(p_scope_kind text, p_scope_id uuid, p_statement text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_commerce_trial_reviews(p_scope_kind text, p_scope_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_commerce_written_quote_decline(p_written_quote_id uuid, p_note text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_commerce_written_quote_offer(p_written_quote_id uuid, p_capacity integer, p_diamonds integer, p_valid_days integer, p_note text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_commerce_written_quote_request(p_scope_kind text, p_scope_id uuid, p_requested_capacity integer, p_note text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_commerce_written_quote_withdraw(p_written_quote_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_commerce_written_quotes(p_scope_kind text, p_scope_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_daily_bonus_claim(p_slot integer, p_request_id uuid, p_user_id uuid, p_bonus_date date, p_client jsonb)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_daily_bonus_claim_all(p_bonus_date date, p_request_id uuid, p_client jsonb)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_daily_bonus_mark_shown()` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_daily_bonus_status()` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_diamond_adjustment_approve(p_adjustment_id uuid, p_note text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_diamond_adjustment_propose(p_target_kind text, p_target_id uuid, p_amount numeric, p_reason text)` | authenticated | CA:browser | a,b | KEEP: browser caller, checks caller | target param p_target_kind read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `fn_ca_diamond_adjustment_reject(p_adjustment_id uuid, p_note text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_diamond_adjustment_settle(p_adjustment_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_diamond_incident_board(p_status text, p_rule text, p_severity text, p_before_id bigint, p_limit integer)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_diamond_incident_resolve_family(p_family text, p_severity text, p_filed_before timestamp with time zone, p_reason text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_diamond_incident_review(p_incident_id bigint, p_action text, p_note text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_diamond_incident_trail(p_incident_id bigint)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_diamond_staff_books(p_view text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_dismiss_collusion_pair(p_club_id uuid, p_player_a uuid, p_player_b uuid, p_note text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_drift_metrics()` | authenticated | CA:browser WH:server | a | KEEP: browser caller, checks caller |  |
| `fn_ca_flag_hand(p_hand_id uuid, p_note text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_free_buy_tickets()` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_ca_free_buy_tickets_for_event(p_tournament_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_frozen_baseline_needs_a_reason()` | authenticated | none | e | KEEP: trigger function (not callable as RPC) | read by hand: no per-user data or a public figure |
| `fn_ca_gate_panel()` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_guard_cash_cutover_not_ahead_of_settler()` | authenticated | none | e | KEEP: trigger function (not callable as RPC) | read by hand: no per-user data or a public figure |
| `fn_ca_hand_for_viewer(h hand_history)` | authenticated | none | a,e | KEEP: first created after 2026-11-20 (possible in-flight client) |  |
| `fn_ca_hand_is_anonymous(p_players jsonb, p_table_id uuid)` | authenticated | none | e | KEEP: reached by policy, view running as the browser role | read by hand: no per-user data or a public figure |
| `fn_ca_hand_json_for_viewer(p_hand_id uuid, p_players jsonb, p_table_id uuid, p_value jsonb)` | authenticated | none | a,e | KEEP: reached by view running as the browser role |  |
| `fn_ca_incident_action(p_incident_id uuid, p_action text, p_note text, p_assignee uuid, p_root_cause text, p_correction_ref text)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_ca_incident_dashboard(p_status text, p_limit integer)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_is_cert_account(p_user_id uuid)` | authenticated | none | b,e | KEEP: reached by invoker_fn running as the browser role | target param p_user_id read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `fn_ca_is_club_control(p_club_id uuid, p_user_id uuid)` | authenticated | none | b,e | KEEP: reached by invoker_fn running as the browser role | target param p_user_id read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `fn_ca_launch_accounting_accepts(p_club_id uuid, p_earned_at timestamp with time zone)` | authenticated | CA:server | e | KEEP: reached by invoker_fn, policy, view running as the browser role | read by hand: no per-user data or a public figure |
| `fn_ca_lightning_share_preview(p_cluster_id uuid)` | anon, authenticated | WH:lib | - | KEEP: browser caller, safe by design (read) | public lightning pools only |
| `fn_ca_live_session_id()` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_ca_members_promo_play_through(p_club_id uuid, p_user_ids uuid[])` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_mint_overview()` | authenticated | WH:server | a,e | KEEP: server route may forward a user JWT |  |
| `fn_ca_my_promo_play_through(p_club_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_my_tournament_payments(p_tournament_id uuid, p_club_id uuid, p_before_created_at timestamp with time zone, p_before_id uuid, p_limit integer)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_native_alert_capability(p_channel text)` | anon, authenticated | none | e | KEEP: reached by policy running as the browser role | compares a 64-hex vault capability; used by a realtime policy |
| `fn_ca_native_alert_pending(p_channel text, p_active uuid[])` | anon, authenticated | CA:other | e | KEEP: server route may forward a user JWT | requires the vault capability before reading anything |
| `fn_ca_new_tournament_is_unlimited(p_config jsonb)` | authenticated | CA:server | e | KEEP: reached by invoker_fn running as the browser role | read by hand: no per-user data or a public figure |
| `fn_ca_operator_has_permission(p_user_id uuid, p_permission text)` | authenticated | WH:server | a,e | KEEP: server route may forward a user JWT |  |
| `fn_ca_operator_read_hand(p_club_id uuid, p_hand_number bigint, p_reason text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_pending_player_notice()` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_private_record_gateway_session_live()` | authenticated | CA:server CA:usertoken | a | KEEP: browser caller, checks caller |  |
| `fn_ca_promo_integrity_read(p_club uuid, p_user uuid)` | authenticated | CA:browser | a,b | KEEP: browser caller, checks caller | target param p_user read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `fn_ca_promo_integrity_release(p_case uuid, p_reason text)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_ca_promo_play_through_override(p_club_id uuid, p_user_id uuid, p_note text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_realtime_club_member(p_topic text)` | authenticated | none | a,e | KEEP: reached by policy running as the browser role |  |
| `fn_ca_realtime_table_viewer(p_topic text)` | authenticated | none | a,e | KEEP: reached by policy running as the browser role |  |
| `fn_ca_realtime_tournament_viewer(p_topic text)` | authenticated | none | a,e | KEEP: reached by policy running as the browser role |  |
| `fn_ca_realtime_voice_member(p_topic text)` | authenticated | none | a,e | KEEP: reached by policy running as the browser role |  |
| `fn_ca_resolve_hand_flag(p_flag_id uuid, p_status text, p_operator_note text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_satellite_award_plan(p_tournament_id uuid)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_ca_satellite_projected_plan(p_tournament_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_seat_identity_visible(p_table_id uuid, p_user_id uuid)` | authenticated | none | a,e | KEEP: reached by policy running as the browser role |  |
| `fn_ca_shared_hand_count_view(p_token text)` | authenticated | CA:browser WH:lib | a | KEEP: browser caller, checks caller |  |
| `fn_ca_shared_hand_mark_sent(p_token text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_shared_hand_open(p_token text, p_count boolean)` | anon, authenticated | CA:browser WH:lib | - | KEEP: browser caller, safe by design (read) | 8-char share token gated, revocable |
| `fn_ca_shared_hand_reserve(p_payload text, p_invite_code text, p_preview jsonb)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_shared_hand_revoke(p_token text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_stats_workspace_alert_rule_save(p_rule_id uuid, p_name text, p_metric_key text, p_comparator text, p_threshold numeric, p_enabled boolean, p_cooldown_minutes integer)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_stats_workspace_alerts_evaluate(p_metric_values jsonb)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_stats_workspace_collection_save(p_collection_id uuid, p_name text, p_description text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_stats_workspace_goal_progress_add(p_goal_id uuid, p_measured_value numeric, p_evidence jsonb, p_measured_at timestamp with time zone)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_stats_workspace_goal_save(p_goal_id uuid, p_title text, p_metric_key text, p_direction text, p_baseline numeric, p_target numeric, p_status text, p_ends_at timestamp with time zone)` | authenticated | CA:browser | a,b | KEEP: browser caller, checks caller | target param p_target read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `fn_ca_stats_workspace_leak_save(p_leak_key text, p_title text, p_severity text, p_status text, p_snapshot jsonb, p_evidence_hand_ids uuid[], p_report_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_stats_workspace_preferences_save(p_dashboard_layout jsonb, p_privacy_presentation_mode boolean)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_ca_stats_workspace_report_save(p_idempotency_key text, p_title text, p_source_kind text, p_source_version text, p_body jsonb, p_evidence jsonb, p_club_id uuid, p_range_days integer)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_stats_workspace_study_add(p_collection_id uuid, p_hand_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_table_share_preview(p_table_id uuid)` | anon, authenticated | WH:lib | - | KEEP: browser caller, safe by design (read) | public tables only; private/VIP/password tables answer found=false |
| `fn_ca_tournament_felt_may_not_exceed_supply()` | authenticated | none | e | KEEP: trigger function (not callable as RPC) | read by hand: no per-user data or a public figure |
| `fn_ca_tournament_is_unlimited(p_tournament_id uuid)` | authenticated | none | e | KEEP: reached by invoker_fn running as the browser role | read by hand: no per-user data or a public figure |
| `fn_ca_tournament_prize_funding(p_tournament_id uuid)` | anon, authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ca_tournament_share_preview(p_tournament_id uuid)` | anon, authenticated | WH:lib | - | KEEP: browser caller, safe by design (read) | public events only |
| `fn_ca_union_promo_reverse_duplicate(p_ledger_id uuid, p_reason text, p_op_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_caller_can_moderate_user(p_user_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_caller_session_is_live()` | authenticated | none | a,e | KEEP: reached by invoker_fn running as the browser role |  |
| `fn_can_create_games(p_club_id uuid, p_user_id uuid)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_can_i_create_a_union()` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_can_i_operate_the_union_network()` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_can_manage_club_assignments(p_club_id uuid)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_can_manage_club_message(p_club_id uuid, p_user_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_can_manage_club_message_uid(p_club_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_can_manage_tournament_schedule(p_union_id uuid, p_club_id uuid, p_user_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_can_message_in_club(p_sender uuid, p_receiver uuid, p_club_id uuid)` | authenticated | none | b,e | KEEP: reached by invoker_fn running as the browser role | target param p_sender,p_receiver read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `fn_can_read_club_leaderboard(p_club_id uuid)` | authenticated | none | a,e | KEEP: first created after 2026-11-20 (possible in-flight client) |  |
| `fn_can_read_club_member_data(p_club_id uuid, p_user_id uuid)` | authenticated | none | a,e | KEEP: reached by policy running as the browser role |  |
| `fn_can_read_union_leaderboard(p_union_id uuid)` | authenticated | none | a,e | KEEP: first created after 2026-11-20 (possible in-flight client) |  |
| `fn_can_see_horse_flag(p_club_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_can_use_club_bank(p_club_id uuid)` | authenticated | CA:server | a,e | KEEP: server route may forward a user JWT |  |
| `fn_can_view_post(p_author_id uuid, p_audience_mode text, p_audience_list text[])` | anon, authenticated | none | a,e | KEEP: reached by policy running as the browser role |  |
| `fn_cancel_club_join_request(p_club_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_cancel_managed_game_schedule(p_schedule_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_cancel_owner_wallet_claim(p_op_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_cancel_private_game_hold(p_tournament_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_cancel_tournament_deal_review(p_tournament_id uuid, p_review_id uuid, p_expected_actor_id uuid)` | authenticated | CA:browser | a,b | KEEP: browser caller, checks caller | target param p_expected_actor_id read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `fn_cancel_tournament_ticket(p_ticket_id uuid)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_capability_available(p_capability_id text)` | authenticated | CA:browser CA:server | - | KEEP: browser caller, safe by design (read) | read by hand: no per-user data or a public figure |
| `fn_card_slide_adoption(p_days integer)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_cash_effective_buyin(p_table_id uuid)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_cash_game_create(p_club_id uuid, p_template text, p_variant text, p_sb numeric, p_bb numeric, p_handedness integer, p_overrides jsonb, p_name text, p_must_move boolean)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_cash_game_join(p_game_id uuid)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_cash_game_leave_waitlist(p_game_id uuid)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_cash_game_lobby(p_game_id uuid)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_cash_game_open_seats(p_table_id uuid)` | authenticated | none | e | REVOKE anon+authenticated | no caller check and no reader |
| `fn_cash_game_switch_off(p_game_id uuid, p_request_id uuid, p_reason text)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_cash_game_waiting_counts(p_game_ids uuid[])` | authenticated | CA:browser | - | KEEP: browser caller, safe by design (read) | read by hand: no per-user data or a public figure |
| `fn_cash_game_waitlist_position(p_game_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_cash_seat_change_cancel(p_game_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_cash_seat_change_request(p_game_id uuid, p_to_table_id uuid, p_user_id uuid)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_cash_seat_receipt(p_offer_id uuid, p_offered_at timestamp with time zone, p_stage text, p_reason text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_cash_vpip_status(p_table_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_cash_waitlist_heartbeat()` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_cashier_agent_ticket_batch(p_club_id uuid, p_kind text, p_items jsonb, p_batch_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_cashier_batch_transfer(p_club_id uuid, p_kind text, p_items jsonb, p_batch_id uuid)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_cashier_browser_recovery_ack(p_actor_id uuid, p_club_id uuid, p_kind text, p_intent_key text, p_identity uuid)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_cashier_browser_recovery_read(p_actor_id uuid, p_club_id uuid, p_kind text)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_cashier_browser_recovery_reserve(p_actor_id uuid, p_club_id uuid, p_kind text, p_intent_key text, p_envelope jsonb)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_cashier_browser_recovery_update(p_actor_id uuid, p_club_id uuid, p_kind text, p_intent_key text, p_identity uuid, p_envelope jsonb)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_cashier_conservation_report(p_club_id uuid)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_cashier_history_feed(p_club_id uuid, p_scope text, p_kind text, p_from timestamp with time zone, p_to timestamp with time zone, p_person uuid, p_search text, p_before_at timestamp with time zone, p_before_id uuid, p_limit integer)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_cashier_history_page(p_club_id uuid, p_scope text, p_kind text, p_from timestamp with time zone, p_to timestamp with time zone, p_limit integer, p_offset integer)` | authenticated | none | a,e | KEEP: pinned by the cashier successor contract |  |
| `fn_cashier_history_summary(p_club_id uuid, p_scope text, p_kind text, p_from timestamp with time zone, p_to timestamp with time zone, p_person uuid)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_cashier_history_totals(p_club_id uuid, p_kind text, p_from timestamp with time zone, p_to timestamp with time zone)` | authenticated | none | a,e | KEEP: pinned by the cashier successor contract |  |
| `fn_cashier_mint_scope(p_club_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_cashier_player_wallet_send(p_club_id uuid, p_to_user_id uuid, p_amount numeric, p_destination text, p_reason text, p_op_id uuid)` | authenticated | CA:server | a,e | KEEP: server route may forward a user JWT |  |
| `fn_cashier_promo_allowance(p_club_id uuid, p_user_ids uuid[])` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_cashier_promo_ticket_batch(p_club_id uuid, p_items jsonb, p_batch_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_cashier_promo_ticket_receipts(p_club_id uuid, p_ticket_keys text[])` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_cashier_promo_ticket_send(p_club_id uuid, p_holder_id uuid, p_value numeric, p_idempotency_key text)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_cashier_recipient_wallet_balances(p_club_id uuid, p_user_ids uuid[])` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_cashier_recovery_receipts(p_club_id uuid, p_operation_ids uuid[], p_ticket_keys text[])` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_cashier_roster_sort_keys(p_club_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_cashier_statement_export_cancel(p_export_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_cashier_statement_export_page(p_export_id uuid, p_offset integer, p_limit integer)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_cashier_statement_export_start(p_club_id uuid, p_from timestamp with time zone, p_to timestamp with time zone, p_filters jsonb, p_request_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_cashier_statement_page(p_club_id uuid, p_from timestamp with time zone, p_to timestamp with time zone, p_filters jsonb, p_cursor jsonb, p_limit integer)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_cashier_statement_scope(p_club_id uuid)` | authenticated | CA:server | a,e | KEEP: server route may forward a user JWT |  |
| `fn_cashier_statement_totals(p_club_id uuid, p_from timestamp with time zone, p_to timestamp with time zone, p_filters jsonb)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_cashier_ticketable_tournaments(p_club_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_cashier_transaction_history(p_club_id uuid, p_scope text, p_limit integer, p_offset integer)` | authenticated | none | a,e | KEEP: pinned by the cashier successor contract |  |
| `fn_cashout_approve_v2(p_cashout_id uuid, p_club_id uuid, p_amount numeric, p_expected_actor_id uuid, p_op_id uuid, p_note text)` | authenticated | CA:browser WH:browser WH:lib WH:server | a | KEEP: browser caller, checks caller |  |
| `fn_cashout_escalate_v2(p_cashout_id uuid, p_club_id uuid, p_expected_actor_id uuid, p_op_id uuid)` | authenticated | CA:browser WH:browser WH:server | a,b | KEEP: browser caller, checks caller | target param p_expected_actor_id read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `fn_cashout_operation_receipt_v2(p_expected_actor_id uuid, p_op_id uuid, p_action text, p_club_id uuid, p_amount numeric, p_cashout_id uuid, p_note text)` | authenticated | CA:browser WH:lib | a,b | KEEP: browser caller, checks caller | target param p_expected_actor_id read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `fn_cashout_queue(p_club_id uuid, p_status text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_cashout_queue_v2(p_club_id uuid, p_status text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_cashout_release_v2(p_cashout_id uuid, p_club_id uuid, p_amount numeric, p_expected_actor_id uuid, p_op_id uuid, p_note text)` | authenticated | CA:browser WH:browser WH:lib WH:server | a | KEEP: browser caller, checks caller |  |
| `fn_cashout_request_card(p_cashout_id uuid)` | authenticated | WH:browser WH:server | a | KEEP: browser caller, checks caller |  |
| `fn_cashout_request_v2(p_club_id uuid, p_amount numeric, p_expected_actor_id uuid, p_op_id uuid, p_note text)` | authenticated | CA:browser WH:lib WH:server | a | KEEP: browser caller, checks caller |  |
| `fn_cast_tournament_deal_vote(p_tournament_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_cast_tournament_deal_vote(p_tournament_id uuid, p_proposal_id uuid, p_expected_actor_id uuid)` | authenticated | CA:browser | a,b | KEEP: browser caller, checks caller | target param p_expected_actor_id read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `fn_check_heads_up_seat_invite(p_table_id uuid, p_invite_token text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_check_level_advancement(p_user_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_choice_act(p_round_id uuid, p_action text, p_cell integer, p_expected_step integer)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_choice_start(p_club_id uuid, p_game text, p_mode text, p_bet bigint, p_commit_id uuid, p_client_seed text, p_max_steps integer)` | authenticated | CA:server | a,e | KEEP: server route may forward a user JWT |  |
| `fn_choice_state(p_club_id uuid, p_game text, p_mode text, p_bet integer)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_claim_club_entry_news(p_club_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_claim_rakeback(p_club_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_claim_referral_milestone(p_milestone integer)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_close_private_seat_first_match(p_tournament_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_club_ad_cancel(p_campaign_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_club_ad_submit(p_club_id uuid, p_slot text, p_headline text, p_image_url text, p_target_url text, p_starts_at timestamp with time zone, p_days integer, p_scope text, p_poster_url text)` | authenticated | CA:browser | a,b | KEEP: browser caller, checks caller | target param p_target_url read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `fn_club_anti_cheat_flags(p_club_id uuid, p_status text, p_limit integer)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_club_assignment_history(p_club_id uuid, p_search text, p_before_at timestamp with time zone, p_before_id uuid, p_limit integer)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_club_bank_claim_back(p_club_id uuid, p_from_user_id uuid, p_amount numeric, p_source text, p_reason text, p_op_id uuid)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_club_bank_ledger(p_club_id uuid, p_limit integer, p_offset integer, p_types text[])` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_club_bank_reverse(p_transaction_id uuid, p_reason text, p_op_id uuid)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_club_bank_send(p_club_id uuid, p_to_user_id uuid, p_amount numeric, p_destination text, p_reason text, p_op_id uuid)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_club_bomb_pot_report(p_club_id uuid, p_days integer)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_club_bomb_pot_report_v2(p_club_id uuid, p_days integer)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_club_card_active_source(p_club_id uuid)` | authenticated | none | e | KEEP: first created after 2026-11-20 (possible in-flight client) | read by hand: no per-user data or a public figure |
| `fn_club_cashier_members(p_club_id uuid)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_club_cashier_members_page_v3(p_club_id uuid, p_after_role_rank integer, p_after_user_id uuid, p_limit integer)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_club_cashier_members_v2(p_club_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_club_chat_is_silenced(p_club_id uuid)` | authenticated | none | a,e | KEEP: reached by policy running as the browser role |  |
| `fn_club_commission_accrued(p_club_id uuid, p_since timestamp with time zone, p_until timestamp with time zone)` | authenticated | WH:server | a,e | KEEP: server route may forward a user JWT |  |
| `fn_club_deletion_impact(p_club_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_club_display_labeled_additions(p_club_ids uuid[])` | authenticated | none | e | REVOKE anon+authenticated | no caller check and no reader |
| `fn_club_grantable_roles(p_club_id uuid, p_actor_user_id uuid, p_target_user_id uuid)` | authenticated | none | a,b,e | REVOKE anon+authenticated | target param p_target_user_id read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `fn_club_hit_run_setting(p_club_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_club_invite_claim(p_code text, p_device_id text, p_first_clicked_at timestamp with time zone)` | authenticated | CA:browser CA:server WH:lib | a | KEEP: browser caller, checks caller |  |
| `fn_club_invite_club_stats(p_club_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_club_invite_link(p_club_id uuid, p_device_id text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_club_invite_my_stats(p_club_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_club_invite_pending()` | authenticated | CA:browser WH:lib | a | KEEP: browser caller, checks caller |  |
| `fn_club_invite_resolve(p_code text, p_count_click boolean)` | authenticated | CA:browser WH:lib | a | KEEP: browser caller, checks caller |  |
| `fn_club_is_staff(p_club_id uuid, p_user_id uuid)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_club_leaderboard_by_dates(p_club_id uuid, p_metric text, p_start_date date, p_end_date date, p_limit integer, p_offset integer)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_club_leaderboard_period(p_club_id uuid, p_metric text, p_period text, p_limit integer)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_club_leaderboard_period_v2(p_club_id uuid, p_metric text, p_period text, p_limit integer, p_offset integer)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_club_member_count(p_club_id uuid)` | authenticated | none | e | KEEP: reached by invoker_fn running as the browser role | read by hand: no per-user data or a public figure |
| `fn_club_member_counts(p_club_id uuid)` | authenticated | CA:browser | - | KEEP: browser caller, safe by design (read) | read by hand: no per-user data or a public figure |
| `fn_club_member_daily_profit_exact(p_club_id uuid, p_date date)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_club_money_panel(p_club_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_club_monthly_pnl(p_club_id uuid, p_months integer)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_club_name_available(p_name text)` | anon, authenticated | CA:browser | - | KEEP: browser caller, safe by design (read) | read by hand: no per-user data or a public figure |
| `fn_club_notice_access(p_club_id uuid)` | authenticated | none | a,e | KEEP: reached by policy running as the browser role |  |
| `fn_club_notice_is_manager(p_club uuid)` | authenticated | none | a,e | KEEP: reached by policy running as the browser role |  |
| `fn_club_opening_checklist_complete(p_club_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_club_opening_checklist_skip(p_club_id uuid, p_task_id text, p_skipped boolean)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_club_opening_checklist_state(p_club_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_club_promo_wallet_send(p_club_id uuid, p_to_user_id uuid, p_amount numeric, p_destination text, p_reason text, p_op_id uuid)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_club_rakeback_verified_so_far(p_club_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_club_retirement_impact(p_club_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_club_scope_ids(p_club_id uuid)` | authenticated | CA:server | e | KEEP: server route may forward a user JWT | read by hand: no per-user data or a public figure |
| `fn_club_set_member_role(p_club_id uuid, p_user_id uuid, p_role text, p_actor_user_id uuid, p_commission_rate numeric, p_player_rakeback_rate numeric, p_is_prepaid boolean, p_credit_limit numeric)` | authenticated | CA:browser CA:server | a,b | KEEP: browser caller, checks caller | target param p_player_rakeback_rate read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `fn_club_set_member_status(p_club_id uuid, p_user_id uuid, p_status text, p_reason text)` | authenticated | CA:browser CA:server | a,b | KEEP: browser caller, checks caller | target param p_user_id read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `fn_club_settlement_frozen(p_club_id uuid)` | authenticated | none | e | KEEP: reached by invoker_fn running as the browser role | read by hand: no per-user data or a public figure |
| `fn_club_tournament_leaderboard_folded(p_club_id uuid)` | authenticated | none | a,e | KEEP: reached by invoker_fn running as the browser role |  |
| `fn_club_trade_ledger(p_club_id uuid, p_limit integer, p_offset integer)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_club_union_context(p_club_id uuid)` | authenticated | CA:browser CA:server | - | KEEP: browser caller, safe by design (read) | read by hand: no per-user data or a public figure |
| `fn_club_viewer_bank_role(p_club_id uuid)` | authenticated | CA:server | a,e | KEEP: reached by policy running as the browser role |  |
| `fn_club_viewer_can_transact(p_club_id uuid, p_target uuid)` | authenticated | CA:server | a,e | KEEP: reached by policy running as the browser role |  |
| `fn_club_viewer_cashier_scope(p_club_id uuid)` | authenticated | CA:server | a,e | KEEP: reached by policy running as the browser role |  |
| `fn_club_viewer_is_in_downline(p_club_id uuid, p_target uuid)` | authenticated | CA:server | a,e | KEEP: reached by policy running as the browser role |  |
| `fn_club_wallet_claim_back(p_club_id uuid, p_from_user_id uuid, p_amount numeric, p_source text, p_destination text, p_reason text, p_op_id uuid, p_transaction_id uuid)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_club_weekly_accounting_summary(p_period_id uuid)` | authenticated | CA:server | a,e | KEEP: server route may forward a user JWT |  |
| `fn_community_overview()` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_community_search(p_query text, p_scope text, p_limit integer)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_complete_club_opening_setup(p_club_id uuid, p_operation_id uuid, p_tagline text, p_rake_percent numeric, p_rake_cap_bb numeric, p_bbj_enabled boolean, p_bbj_seed numeric, p_spins_enabled boolean, p_spin_seed numeric, p_spin_max_stake numeric, p_promo_enabled boolean, p_promo_type text, p_promo_name text, p_promo_description text, p_promo_budget numeric, p_leaderboard_rewards_enabled boolean, p_leaderboard_metric text, p_leaderboard_prize_budget numeric, p_leaderboard_overlay_enabled boolean)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_complete_media_upload(p_media_id uuid, p_width integer, p_height integer, p_duration_seconds numeric)` | authenticated | WH:lib | a | KEEP: browser caller, checks caller |  |
| `fn_consume_feature_use(p_user_id uuid, p_feature text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_count_content_engagement(p_content_id uuid, p_kind text, p_source text)` | authenticated | none | a,e | KEEP: reached by invoker_fn running as the browser role |  |
| `fn_crash_cashout(p_round_id uuid, p_multiplier_cents integer)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_crash_settle(p_round_id uuid, p_cashout boolean)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_crash_start(p_club_id uuid, p_commit_id uuid, p_client_seed text, p_bet_diamonds bigint, p_auto_cashout_cents integer)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_create_agent(p_user_id uuid, p_club_id uuid, p_role text, p_parent_agent_id uuid, p_commission_rate numeric, p_player_rakeback_rate numeric, p_credit_limit numeric, p_is_prepaid boolean)` | authenticated | CA:browser | a,b | KEEP: browser caller, checks caller | target param p_parent_agent_id,p_player_rakeback_rate read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `fn_create_club_atomic(p_request_id uuid, p_name text, p_description text, p_color_theme text, p_is_public boolean, p_requires_approval boolean, p_logo_url text)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_create_media_upload(p_user_id uuid, p_file_name text, p_mime_type text, p_file_size integer, p_media_type text)` | authenticated | WH:lib | a | KEEP: browser caller, checks caller |  |
| `fn_create_private_seat_first_match(p_source_tournament_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_create_social_post(p_author_id uuid, p_content text, p_content_type text, p_media_urls text[], p_visibility text, p_achievement_data jsonb, p_thumbnail_url text)` | authenticated | WH:browser WH:lib WH:server | a | KEEP: browser caller, checks caller |  |
| `fn_create_staged_tournament_request(p_club_id uuid, p_config jsonb, p_request_id uuid, p_actor_id uuid, p_plan jsonb)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_create_story(p_user_id uuid, p_content text, p_media_url text, p_media_type text, p_background_color text, p_link_url text)` | authenticated | WH:browser WH:lib | a | KEEP: browser caller, checks caller |  |
| `fn_create_tournament(p_club_id uuid, p_config jsonb)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_create_tournament_request(p_club_id uuid, p_config jsonb, p_request_id uuid, p_actor_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_create_tournament_schedule_request(p_schedule jsonb, p_request_id uuid, p_user_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_daily_window_entry_refusal(p_tournament_id uuid, p_at timestamp with time zone)` | authenticated | none | e | KEEP: reached by invoker_fn running as the browser role | read by hand: no per-user data or a public figure |
| `fn_daily_window_policy()` | authenticated | none | e | REVOKE anon+authenticated | no caller check and no reader |
| `fn_decline_cash_seat_offer(p_table_id uuid, p_reason text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_decline_tournament_rebuy(p_tournament_id uuid, p_user_id uuid)` | authenticated | CA:server | a,b,e | KEEP: server route may forward a user JWT | target param p_user_id read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `fn_delete_tournament_schedule(p_schedule_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_diamond_arena_counts()` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_diamond_arena_leaderboard_period(p_period text, p_limit integer, p_offset integer)` | authenticated | CA:browser | - | KEEP: browser caller, safe by design (read) | read by hand: no per-user data or a public figure |
| `fn_diamond_arena_players_playing(p_club_id uuid)` | authenticated | none | e | KEEP: reached by invoker_fn running as the browser role | read by hand: no per-user data or a public figure |
| `fn_diamond_arena_reconciliation(p_user_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_diamond_arena_roster(p_search text, p_filter text, p_cursor jsonb, p_limit integer)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_diamond_bonus_latest(p_club_id uuid, p_game text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_diamond_bonus_replay(p_bonus_id uuid)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_diamond_bonus_replays(p_club_id uuid, p_before timestamp with time zone, p_before_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_diamond_bonus_share(p_bonus_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_diamond_bonus_share_to_feed(p_share_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_diamond_bonus_start(p_club_id uuid, p_game text, p_base_diamonds integer, p_double boolean, p_commit_id uuid, p_client_seed text, p_mode text, p_denom integer, p_table_version integer, p_auto_cashout_cents integer, p_max_steps integer)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_diamond_bonus_state(p_club_id uuid, p_game text, p_total integer)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_diamond_flow_by_kind(p_user_id uuid)` | authenticated | CA:browser WH:browser WH:server | a | KEEP: browser caller, checks caller |  |
| `fn_diamond_game_commit(p_game text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_diamond_game_floor(p_club_id uuid, p_limit integer)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_diamond_game_fund_promo(p_club_id uuid, p_amount numeric, p_key text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_diamond_game_history(p_club_id uuid, p_game text, p_limit integer)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_diamond_game_lifetime(p_club_id uuid)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_diamond_game_metrics(p_club_id uuid, p_game text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_diamond_game_players(p_club_id uuid, p_limit integer)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_diamond_game_pnl(p_club_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_diamond_game_room(p_club_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_diamond_game_set_config(p_club_id uuid, p_game text, p_patch jsonb)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_diamond_game_state(p_club_id uuid, p_game text)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_diamond_games_entry(p_club_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_diamond_scene_health(p_days integer)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_diamond_spin_statements(p_before_day date)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_diamond_spins_earn_guide()` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_diamond_spins_owner_terms(p_club_id uuid, p_agree boolean)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_diamond_wallet_summary(p_user_id uuid)` | authenticated | CA:browser WH:server | a | KEEP: browser caller, checks caller |  |
| `fn_dismiss_club_message(p_club_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_dispute_escalate(p_dispute_id uuid, p_note text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_dispute_start_review(p_dispute_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_dispute_submit(p_target_type text, p_target_id text, p_club_id uuid, p_amount numeric, p_reason text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_dispute_withdraw(p_dispute_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_effective_rake_config(p_table_id uuid)` | authenticated | CA:server | e | KEEP: server route may forward a user JWT | read by hand: no per-user data or a public figure |
| `fn_ensure_club_wallet(p_user_id uuid, p_club_id uuid)` | authenticated | CA:server | b,e | KEEP: reached by invoker_fn running as the browser role | target param p_user_id read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `fn_execute_managed_game_command(p_command_id uuid, p_kind text, p_game_id uuid, p_action text, p_expected_version integer, p_payload jsonb)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_execute_union_rakeback(p_union_id uuid, p_period_start timestamp with time zone, p_period_end timestamp with time zone)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_f06_close_abandoned_manager_transfer(p_tournament_id uuid, p_transfer_id uuid, p_receipt_id uuid, p_reason text)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_find_tournament_entry_ticket(p_tournament_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_game_creation_access(p_club_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_game_management_feed(p_scope_kind text, p_scope_id uuid, p_limit integer)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_generate_credit_invoice(p_agent_id uuid, p_period_start timestamp with time zone, p_period_end timestamp with time zone, p_debt_owed numeric, p_due_date timestamp with time zone)` | authenticated | CA:browser WH:server | a,b | KEEP: browser caller, checks caller | target param p_agent_id read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `fn_get_agent_commission_summary(p_agent_id uuid, p_club_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_get_club_creation_eligibility()` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_get_club_entry_flags()` | authenticated | CA:browser WH:server | a | KEEP: browser caller, checks caller |  |
| `fn_get_club_entry_message(p_club_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_get_club_member_count(p_club_id uuid)` | authenticated | CA:browser | - | KEEP: browser caller, safe by design (read) | read by hand: no per-user data or a public figure |
| `fn_get_club_message_management(p_club_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_get_club_realtime_member_count(p_club_id uuid)` | authenticated | CA:browser | - | KEEP: browser caller, safe by design (read) | read by hand: no per-user data or a public figure |
| `fn_get_club_welcome_package(p_club_id uuid)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_get_club_welcome_package_reset_impact(p_club_id uuid)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_get_conversations(p_user_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_get_game_management_health(p_scope text, p_scope_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_get_game_management_scale_health(p_scope text, p_scope_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_get_game_ticker_settings(p_club_id uuid, p_union_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_get_game_ticker_settings_for_management(p_scope text, p_scope_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_get_home_games_onboarding_status(p_caller_user_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_get_home_games_onboarding_status_admin(p_caller_user_id uuid, p_target_user_id uuid)` | authenticated | WH:server | a,b,e | KEEP: server route may forward a user JWT | target param p_target_user_id read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `fn_get_home_group_dashboard(p_group_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_get_home_group_dashboard(p_group_id uuid, p_caller_user_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_get_leaderboard_reward_plan(p_club_id uuid, p_period text, p_period_start date)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_get_leaderboard_reward_setup(p_club_id uuid)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_get_leaderboard_settlement_status(p_club_id uuid, p_period text, p_period_start date)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_get_managed_game_command_receipt(p_command_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_get_managed_game_command_receipts(p_kind text, p_game_ids uuid[])` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_get_managed_game_contract_history(p_kind text, p_game_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_get_managed_game_contracts(p_kind text, p_game_ids uuid[])` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_get_my_guest_invite_code(p_stream_id uuid)` | authenticated | WH:browser WH:lib | a | KEEP: browser caller, checks caller |  |
| `fn_get_my_satellite_qualifier_result(p_tournament_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_get_or_create_conversation(p_user_id uuid, p_other_user_id uuid)` | authenticated | WH:browser WH:lib WH:server | a,b | KEEP: browser caller, checks caller | target param p_other_user_id read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `fn_get_or_create_conversation(p_user_id uuid, p_other_user_id uuid, p_context_entity_id uuid, p_context_entity_type text)` | authenticated | WH:browser WH:lib WH:server | a,b | KEEP: browser caller, checks caller | target param p_other_user_id read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `fn_get_player_search_preferences()` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_get_reactions_for_messages(p_message_ids uuid[])` | authenticated | WH:server | a,e | KEEP: server route may forward a user JWT |  |
| `fn_get_table_watch_access(p_table_id uuid, p_target_user_id uuid)` | authenticated | CA:browser | a,b | KEEP: browser caller, checks caller | target param p_target_user_id read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `fn_get_ticker_feed(p_sources jsonb, p_horizon_ms integer, p_rail_club_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_get_tournament_deal_proposal(p_tournament_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_get_tournament_deal_review(p_tournament_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_get_tournament_start_hold_status()` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_get_user_conversations(p_user_id uuid, p_context_entity_id uuid)` | authenticated | WH:lib WH:server | a | KEEP: browser caller, checks caller |  |
| `fn_global_leaderboard_by_dates(p_metric text, p_start_date date, p_end_date date, p_limit integer, p_offset integer)` | authenticated | CA:browser | - | KEEP: browser caller, safe by design (read) | read by hand: no per-user data or a public figure |
| `fn_global_leaderboard_period(p_metric text, p_period text, p_limit integer, p_offset integer)` | anon, authenticated | CA:browser | - | KEEP: browser caller, safe by design (read) | read by hand: no per-user data or a public figure |
| `fn_hand_clip_request(p_hand_id uuid, p_style text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_hand_rake_breakdown(p_hand_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_has_player_wallet(p_club_id uuid, p_user_id uuid)` | authenticated | none | b,e | REVOKE anon+authenticated | no caller check and no reader |
| `fn_heartbeat_live_viewer(p_stream_id uuid)` | authenticated | WH:lib | a | KEEP: browser caller, checks caller |  |
| `fn_home_assign_seat(p_caller uuid, p_game_id uuid, p_seat_number integer, p_user_id uuid, p_player_name text, p_note text)` | authenticated | none | a,b,e | REVOKE anon+authenticated | target param p_user_id,p_player_name read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `fn_home_game_unseated_confirmed(p_game_id uuid)` | authenticated | WH:server | a,e | KEEP: server route may forward a user JWT |  |
| `fn_home_init_seats(p_caller uuid, p_game_id uuid, p_max_players integer)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_home_is_group_staff(p_caller uuid, p_group_id uuid)` | anon, authenticated | none | a,e | KEEP: reached by policy, view running as the browser role | anon may ask whether a given user is staff of a home group (used by RLS on home-game tables); minor disclosure, kept for the policies |
| `fn_home_list_seats(p_game_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_home_move_seat(p_caller uuid, p_game_id uuid, p_from_seat integer, p_to_seat integer)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_home_randomize_seats(p_caller uuid, p_game_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_home_set_seat_status(p_caller uuid, p_game_id uuid, p_seat_number integer, p_status text)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_home_vacate_seat(p_caller uuid, p_game_id uuid, p_seat_number integer)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_increment_vip_usage(p_user_id uuid, p_feature text)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_invite_to_private_game(p_tournament_id uuid, p_seats_held integer)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_is_any_union_overseer(p_user_id uuid)` | authenticated | none | a,e | KEEP: reached by policy running as the browser role |  |
| `fn_is_club_admin_uid(p_club_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_is_club_member_uid(p_club_id uuid)` | authenticated | none | a,e | KEEP: reached by policy running as the browser role |  |
| `fn_is_horse_admin()` | authenticated | WH:server | a,e | KEEP: reached by policy running as the browser role |  |
| `fn_is_platform_admin()` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_is_public_video_playback_eligible(p_playback_type text, p_rights_status text, p_playback_url text, p_author_id uuid, p_youtube_video_id text, p_canonical_asset_key text)` | anon, authenticated | none | e | KEEP: reached by invoker_fn, policy running as the browser role | read by hand: no per-user data or a public figure |
| `fn_is_union_operator(p_union_id uuid, p_user_id uuid)` | authenticated | CA:browser | b | KEEP: browser caller, safe by design (read) | target param p_user_id read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `fn_is_union_overseer(p_union_id uuid, p_user_id uuid)` | authenticated | none | a,e | KEEP: reached by policy running as the browser role |  |
| `fn_is_video_library_asset_eligible(p_asset_id uuid)` | anon, authenticated | CA:server WH:server | e | KEEP: reached by invoker_fn, policy, view running as the browser role | read by hand: no per-user data or a public figure |
| `fn_is_video_library_lineage_eligible(p_asset_id uuid, p_youtube_video_id text, p_canonical_asset_key text, p_publication_key text, p_playback_url text)` | anon, authenticated | CA:server | e | KEEP: reached by invoker_fn, policy running as the browser role | read by hand: no per-user data or a public figure |
| `fn_issue_tournament_entry_ticket(p_club_id uuid, p_holder_id uuid, p_tournament_id uuid, p_note text, p_idempotency_key text, p_expected_price numeric)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_issue_tournament_ticket(p_club_id uuid, p_holder_id uuid, p_value numeric, p_note text, p_idempotency_key text)` | authenticated | none | a,e | KEEP: pinned by the cashier successor contract |  |
| `fn_issue_tournament_ticket_agent(p_club_id uuid, p_holder_id uuid, p_value numeric, p_note text, p_idempotency_key text)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_join_club(p_club_id uuid)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_join_club_atomic(p_identifier text, p_request_id uuid, p_referral_code text)` | authenticated | CA:browser CA:server WH:lib WH:server? | a | KEEP: browser caller, checks caller |  |
| `fn_kings_club_display_totals()` | authenticated | CA:browser | - | KEEP: browser caller, safe by design (read) | read by hand: no per-user data or a public figure |
| `fn_launch_table_from_template(p_template_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_leaderboard_reward_contexts()` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_league_pooled(p_day date, p_days integer)` | authenticated | none | e | REVOKE anon+authenticated | no caller check and no reader |
| `fn_leave_seat_and_refund(p_table_id uuid)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_leave_seat_and_refund(p_table_id uuid, p_request_id uuid)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_lightning_abandoned_instance_voids_its_hand()` | authenticated | none | e | KEEP: trigger function (not callable as RPC) | read by hand: no per-user data or a public figure |
| `fn_lightning_my_session(p_cluster_id uuid)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_lightning_my_sessions()` | authenticated | CA:browser WH:browser | a | KEEP: browser caller, checks caller |  |
| `fn_lightning_operator_cluster(p_cluster_id uuid, p_from timestamp with time zone, p_to timestamp with time zone)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_lightning_operator_control(p_cluster_id uuid, p_action text, p_reason text, p_args jsonb)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_lightning_operator_forensics(p_cluster_id uuid, p_from timestamp with time zone, p_to timestamp with time zone, p_limit integer)` | authenticated | CA:server | a,e | KEEP: server route may forward a user JWT |  |
| `fn_lightning_operator_hand_replay(p_cluster_id uuid, p_hand_id uuid)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_lightning_operator_overview(p_club_id uuid)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_lightning_operator_session_trail(p_cluster_id uuid, p_pool_session_id uuid)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_lightning_operator_signal_review(p_signal_id bigint, p_status text, p_note text)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_lightning_pool_status(p_cluster_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_lightning_recent_hands(p_limit integer, p_pool_session_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_lightning_reconnect_state(p_cluster_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_lightning_rejoin_seated(p_cluster_id uuid)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_lightning_resume_room_playing(p_cluster_id uuid, p_pool_session_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_lightning_rollout_readiness(p_cluster_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_lightning_session_hands_page(p_pool_session_id uuid, p_limit integer, p_before_hand_number bigint)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_lightning_session_stats(p_pool_session_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_lightning_session_summary(p_pool_session_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_lightning_stop_room_playing(p_cluster_id uuid, p_pool_session_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_lightning_stopped_leave_anchor(p_cluster_id uuid, p_pool_session_id uuid, p_occupancy_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_lightning_top_up_receipts(p_pool_session_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_list_managed_games(p_scope text, p_scope_id uuid, p_cursor timestamp with time zone, p_cursor_kind text, p_cursor_id uuid, p_limit integer, p_cursor_bucket integer, p_bucket integer, p_game_kind text, p_game_id uuid, p_closed_days integer)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_list_my_home_memberships()` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_list_my_home_memberships(p_caller_user_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_list_my_post_targets()` | authenticated | WH:browser | a | KEEP: browser caller, checks caller |  |
| `fn_list_pending_members(p_club_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_list_player_reports(p_status text, p_club_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_live_table_count(p_club_id uuid)` | authenticated | none | e | REVOKE anon+authenticated | no caller check and no reader |
| `fn_manage_club_announcement_versioned(p_action text, p_club_id uuid, p_announcement_id uuid, p_expected_revision bigint, p_title text, p_content text, p_is_pinned boolean, p_is_active boolean)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_member_leave_to_treasury(p_club_id uuid, p_user_id uuid)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_member_rakeback_terms(p_club_id uuid, p_user_id uuid, p_role text, p_rate numeric, p_expected_rate numeric)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_member_transaction_history(p_club_id uuid, p_scope text, p_person uuid, p_kind text, p_search text, p_from timestamp with time zone, p_to timestamp with time zone, p_before_at timestamp with time zone, p_before_id uuid, p_limit integer, p_before_source text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_merge_messenger_preferences(p_user_id uuid, p_key text, p_value jsonb)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_messenger_accounting_threads(p_user_id uuid, p_conversation_ids uuid[])` | authenticated | none | a,e | KEEP: reached by invoker_fn running as the browser role |  |
| `fn_messenger_caller_can_send(p_conversation_id uuid)` | authenticated | none | a,e | KEEP: reached by policy running as the browser role |  |
| `fn_messenger_invoice_visible_to(p_invoice_id uuid, p_user_id uuid)` | authenticated | none | a,e | KEEP: reached by policy running as the browser role |  |
| `fn_messenger_may_add_participant(p_conversation_id uuid)` | authenticated | none | a,e | KEEP: reached by policy running as the browser role |  |
| `fn_messenger_media_participant(p_name text)` | authenticated | none | a,e | KEEP: reached by policy running as the browser role |  |
| `fn_messenger_message_page(p_user_id uuid, p_conversation_id uuid, p_before timestamp with time zone, p_before_id uuid, p_limit integer)` | authenticated | none | a,e | KEEP: reached by invoker_fn running as the browser role |  |
| `fn_messenger_message_visible_to(p_message_id uuid, p_user_id uuid)` | authenticated | none | a,e | KEEP: reached by invoker_fn, policy running as the browser role |  |
| `fn_messenger_notification_visible_to(p_notification_id uuid, p_user_id uuid)` | authenticated | none | a,e | KEEP: reached by policy running as the browser role |  |
| `fn_messenger_private_weekly_summary(p_user_id uuid, p_club_id uuid, p_period_id uuid)` | authenticated | WH:lib | a | KEEP: browser caller, checks caller |  |
| `fn_messenger_search_messages(p_user_id uuid, p_conversation_ids uuid[], p_query text, p_limit integer)` | authenticated | none | a,e | KEEP: reached by invoker_fn running as the browser role |  |
| `fn_mint_chips_from_diamonds(p_club_id uuid, p_diamonds numeric, p_op_id uuid)` | authenticated | CA:browser CA:server WH:server | a | KEEP: browser caller, checks caller |  |
| `fn_mutate_table_studio_preferences(p_expected_user_id uuid, p_favorite_key text, p_favorite_enabled boolean, p_loadout_slot integer, p_loadout jsonb)` | authenticated | CA:browser | a,b | KEEP: browser caller, checks caller | target param p_expected_user_id read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `fn_my_age_gate_status()` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_my_agent_roles()` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_my_agent_statements(p_club_id uuid, p_limit integer)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_my_cash_session_baseline(p_table_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_my_club_ids()` | authenticated | none | a,e | KEEP: reached by policy running as the browser role |  |
| `fn_my_club_welcome_messages()` | authenticated | WH:lib | a | KEEP: browser caller, checks caller |  |
| `fn_my_diamond_cash_session_recap(p_table_id uuid, p_occupancy_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_my_game_session_hand_stats(p_table_id uuid, p_as_of timestamp with time zone)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_my_hit_run_status(p_table_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_my_lobby_favorites()` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_my_rakeback_week_so_far()` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_my_settled_chip_result(p_table_id uuid, p_occupancy_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_my_table_session_facts(p_table_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_my_wallet_ledger(p_club_id uuid, p_limit integer, p_offset integer)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_my_weekly_rakeback_receipt(p_ledger_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_mystery_bounty_awards(p_tournament_id uuid, p_limit integer, p_offset integer)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_mystery_bounty_inventory(p_tournament_id uuid)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_mystery_bounty_leaderboard(p_tournament_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_mystery_bounty_offer(p_award_id uuid)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_mystery_bounty_pick(p_award_id uuid, p_slot integer)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_mystery_bounty_reveal(p_award_id uuid, p_actor_user_id uuid, p_auto boolean)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_mystery_bounty_table_state(p_table_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_nit_check(p_table_id uuid, p_user_id uuid, p_since timestamp with time zone)` | authenticated | CA:server | a,e | KEEP: server route may forward a user JWT |  |
| `fn_notification_has_personal_destination(p_id uuid, p_user uuid)` | authenticated | none | b,e | KEEP: reached by policy, view running as the browser role | target param p_user read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `fn_notify_my_diamond_cash_session_recap(p_table_id uuid, p_occupancy_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_operator_reschedule_stage(p_tournament_id uuid, p_stage_no integer, p_new_start_utc timestamp with time zone, p_expected_generation bigint, p_reason text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_operator_seal_stage_plan(p_tournament_id uuid, p_plan jsonb)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ops_cash_floor_telemetry(p_club_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_ops_db_headroom_scorecard(p_club_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_owner_claim_wallet_search(p_club_id uuid, p_query text, p_union_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_owner_start_tournament_now(p_tournament_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_owner_wallet_claim_back(p_club_id uuid, p_from_user_id uuid, p_amount numeric, p_source text, p_destination text, p_reason text, p_op_id uuid, p_transaction_id uuid, p_union_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_owner_wallet_claims(p_club_id uuid, p_union_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_p7_answer_guard()` | authenticated | none | e | KEEP: trigger function (not callable as RPC) | read by hand: no per-user data or a public figure |
| `fn_patch_account_settings(p_expected_user_id uuid, p_mutation_id uuid, p_settings_patch jsonb, p_interface_theme text)` | authenticated | CA:browser | a,b | KEEP: browser caller, checks caller | target param p_expected_user_id read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `fn_patch_table_appearance(p_expected_user_id uuid, p_mutation_id uuid, p_game_type text, p_patch jsonb)` | authenticated | CA:browser | a,b | KEEP: browser caller, checks caller | target param p_expected_user_id read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `fn_pay_credit_invoice_from_wallet(p_invoice_id uuid, p_amount numeric)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_platform_capabilities()` | anon, authenticated | CA:browser | - | KEEP: browser caller, safe by design (read) | read by hand: no per-user data or a public figure |
| `fn_player_home_club(p_user_id uuid, p_club_hint uuid)` | authenticated | CA:server | b,e | KEEP: reached by invoker_fn running as the browser role | target param p_user_id read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `fn_player_hud_get_table_switch(p_key uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_player_hud_prefs_get()` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_player_hud_prefs_set(p_plate_stats jsonb)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_player_hud_report_problem(p_table_id uuid, p_hand_number bigint, p_opponent_id uuid, p_message text, p_context jsonb)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_player_hud_set_table_switch(p_key uuid, p_hud_off boolean)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_player_hud_staff_find_player(p_query text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_player_hud_staff_overview()` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_player_hud_staff_reports(p_limit integer)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_player_hud_staff_set_beta(p_user_id uuid, p_on boolean)` | authenticated | CA:browser | a,b | KEEP: browser caller, checks caller | target param p_user_id read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `fn_player_hud_staff_set_revoked(p_user_id uuid, p_revoked boolean, p_reason text)` | authenticated | CA:browser | a,b | KEEP: browser caller, checks caller | target param p_user_id read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `fn_player_spendable_balance(p_user_id uuid, p_club_id uuid, p_table_id uuid, p_tournament_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_player_throwable_favorites()` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_plinko_activate_table(p_version integer)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_plinko_drop(p_club_id uuid, p_commit_id uuid, p_client_seed text, p_table_version integer, p_bet_diamonds integer)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_poker_arena_context(p_club_key text)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_poker_can_read_games(p_club_id uuid)` | authenticated | CA:server | a,e | KEEP: reached by policy running as the browser role |  |
| `fn_poker_diamond_cancel_tournament(p_tournament_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_poker_diamond_cashout_receipt(p_table_id uuid, p_occupancy_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_poker_diamond_close_cash_table(p_table_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_poker_diamond_create_seat_first_board(p_config jsonb)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_poker_diamond_create_tournament(p_config jsonb)` | authenticated | CA:server | a,e | KEEP: server route may forward a user JWT |  |
| `fn_poker_diamond_custody_balance()` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_poker_diamond_edit_cash_table(p_table_id uuid, p_name text, p_small_blind integer, p_big_blind integer, p_min_buy_in integer, p_max_buy_in integer, p_max_players integer)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_poker_diamond_jackpot_for_club(p_club_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_poker_diamond_jackpot_hand_detail(p_payout_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_poker_diamond_open_cash_table(p_name text, p_small_blind integer, p_big_blind integer, p_min_buy_in integer, p_max_buy_in integer, p_max_players integer, p_game_variant text)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_poker_diamond_remove_tournament_player(p_tournament_id uuid, p_user_id uuid, p_request_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_poker_diamond_set_table_bomb_pot(p_table_id uuid, p_enabled boolean, p_ante_multiplier integer, p_board_count smallint)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_poker_diamond_set_table_run_it_twice(p_table_id uuid, p_enabled boolean)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_poker_diamond_set_table_straddle(p_table_id uuid, p_enabled boolean, p_auto_utg boolean)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_poker_diamond_spin_ceilings(p_tournament_ids uuid[])` | authenticated | CA:browser | - | KEEP: browser caller, safe by design (read) | read by hand: no per-user data or a public figure |
| `fn_preview_club_assignment(p_club_id uuid, p_member_user_ids uuid[], p_agent_user_id uuid, p_expected_agent_user_id uuid)` | authenticated | CA:browser CA:server | a,b | KEEP: browser caller, checks caller | target param p_member_user_ids,p_agent_user_id,p_expected_agent_user_id read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `fn_preview_club_join(p_identifier text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_private_game_hold_state(p_tournament_id uuid, p_invite_token text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_private_seat_first_lobby_state(p_club_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_process_credit_invoice_payment(p_invoice_id uuid, p_amount numeric, p_method text, p_operation_id uuid, p_reference text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_profile_presence(p_user_ids uuid[])` | authenticated | CA:browser WH:server | a | KEEP: browser caller, checks caller |  |
| `fn_promo_disburse(p_source_kind text, p_source_id uuid, p_target_kind text, p_target_id uuid, p_amount numeric, p_note text, p_club_id uuid, p_op_id uuid)` | authenticated | CA:browser CA:server WH:lib | a,b | KEEP: browser caller, checks caller | target param p_target_kind read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `fn_promo_vault_can_manage(p_club_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_promo_vault_visible(p_club_id uuid)` | authenticated | none | a,e | KEEP: reached by policy running as the browser role |  |
| `fn_promo_wallet_ledger(p_scope text, p_scope_id uuid, p_limit integer, p_offset integer, p_wallet text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_promo_wallet_send(p_club_id uuid, p_to_user_id uuid, p_amount numeric, p_destination text, p_reason text, p_op_id uuid)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_provision_first_club_welcome_package(p_club_id uuid, p_operation_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_purchase_feature(p_user_id uuid, p_feature text, p_cost integer)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_purchase_feature_v2(p_user_id uuid, p_feature text, p_request_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_purchase_time_banks_v2(p_quantity integer, p_request_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_push_health_snapshot(p_user_id uuid)` | authenticated | WH:server | a,e | KEEP: server route may forward a user JWT |  |
| `fn_rabbit_hunt_charge_preview()` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_rabbit_hunt_owned_runout(p_table_id uuid, p_hand_number bigint)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_rabbit_hunt_replay_status(p_table_id uuid, p_hand_number bigint)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_raise_financial_alert(p_severity text, p_source text, p_message text, p_context jsonb)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_rakeback_settlement_status()` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_reassign_club_members(p_club_id uuid, p_member_user_ids uuid[], p_agent_user_id uuid, p_op_id uuid, p_expected_agent_user_id uuid)` | authenticated | CA:browser CA:server | a,b | KEEP: browser caller, checks caller | target param p_member_user_ids read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `fn_record_card_slide_usage(p_started integer, p_committed integer, p_abandoned integer, p_keyboard integer)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_record_cashier_operation(p_club_id uuid, p_event text, p_operation text, p_duration_ms integer, p_item_count integer, p_page_number integer, p_success_count integer, p_failure_count integer, p_reason_code text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_record_diamond_scene(p_game text, p_device text, p_software boolean, p_end_tier integer, p_frames integer, p_ms integer, p_slow integer, p_failure text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_record_throw_target(p_request_id uuid, p_table_id uuid, p_target_seat integer)` | authenticated | CA:browser | a,b | KEEP: browser caller, checks caller | target param p_target_seat read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `fn_record_ticker_usage(p_counts jsonb)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_record_tos_acceptance(p_caller_user_id uuid, p_policy_key text, p_policy_version text, p_ip_address inet, p_user_agent text)` | authenticated | none | a,b,e | REVOKE anon+authenticated | target param p_user_agent read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `fn_redeem_club_invite_code(p_club_id uuid, p_user_id uuid, p_referral_code text)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_redeem_shop_item(p_inventory_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_redeem_tournament_ticket(p_ticket_id uuid)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_reduce_agent_credit_v1(p_expected_actor_id uuid, p_operation_id uuid, p_club_id uuid, p_agent_id uuid, p_target_user_id uuid, p_requested_reduction numeric, p_expected_credit_limit numeric, p_expected_credit_used numeric, p_expected_is_prepaid boolean, p_expected_revision bigint, p_reason text)` | authenticated | CA:browser | a,b | KEEP: browser caller, checks caller | target param p_target_user_id read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `fn_register_for_tournament_request(p_tournament_id uuid, p_request_id uuid)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_register_for_tournament_with_ticket(p_tournament_id uuid, p_ticket_id uuid)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_reliability_incident_for_owner(p_incident_id uuid)` | authenticated | CA:browser CA:server WH:lib WH:server | a | KEEP: browser caller, checks caller |  |
| `fn_remove_first_club_welcome_games(p_club_id uuid, p_operation_id uuid)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_remove_settled_club_member(p_club_id uuid, p_user_id uuid)` | authenticated | CA:browser CA:server | a,b | KEEP: browser caller, checks caller | target param p_user_id read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `fn_report_client_errors(p_events jsonb)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_report_lightning_join_timing(p_timing jsonb)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_request_chips(p_club_id uuid, p_amount numeric, p_note text, p_op_id uuid)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_request_manual_bomb_pot(p_table_id uuid)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_request_tournament_deal_review(p_tournament_id uuid, p_expected_actor_id uuid)` | authenticated | CA:browser | a,b | KEEP: browser caller, checks caller | target param p_expected_actor_id read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `fn_request_video_attribution_update(p_operation_id uuid, p_attribution_record_id uuid, p_creator_name text, p_attribution_url text)` | authenticated | WH:lib | a | KEEP: browser caller, checks caller |  |
| `fn_request_video_takedown(p_operation_id uuid, p_video_id uuid, p_reel_id uuid, p_reason_code text, p_detail text)` | authenticated | WH:lib | a | KEEP: browser caller, checks caller |  |
| `fn_resolve_ads(p_slot text, p_club_id uuid, p_limit integer, p_country text)` | anon, authenticated | CA:browser WH:lib | a | KEEP: browser caller, checks caller |  |
| `fn_resolve_dispute(p_dispute_id uuid, p_resolution text, p_adjustment_type text, p_adjustment_amount numeric)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_respond_chip_request(p_request_id uuid, p_action text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_respond_friend_challenge(p_challenge_id uuid, p_accept boolean)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_retire_agent_credit_reduction_v1(p_expected_actor_id uuid, p_operation_id uuid, p_club_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_retire_settled_club(p_club_id uuid, p_confirm_name text, p_reason text)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_review_anti_cheat_flag(p_club_id uuid, p_flag_id uuid, p_status text, p_notes text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_review_credit_request(p_request_id uuid, p_decision text, p_approved_amount numeric, p_notes text, p_expected_actor_id uuid)` | authenticated | CA:browser | a,b | KEEP: browser caller, checks caller | target param p_expected_actor_id read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `fn_review_join_request(p_club_id uuid, p_user_id uuid, p_approve boolean)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_rotate_guest_invite_code(p_stream_id uuid)` | authenticated | WH:server | a,e | KEEP: server route may forward a user JWT |  |
| `fn_run_pending_rakeback_settlement(p_max_clubs integer)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_save_club_identity_messages_versioned(p_club_id uuid, p_expected_revision bigint, p_tagline text, p_lobby_message text, p_description text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_save_club_owner_welcome_message(p_club_id uuid, p_content text, p_enabled boolean, p_expected_revision bigint, p_request_id uuid)` | authenticated | WH:lib | a | KEEP: browser caller, checks caller |  |
| `fn_save_club_welcome_message(p_club_id uuid, p_content text, p_enabled boolean, p_expected_revision bigint, p_request_id uuid)` | authenticated | WH:lib | a | KEEP: browser caller, checks caller |  |
| `fn_save_game_ticker_settings_versioned(p_scope text, p_scope_id uuid, p_expected_revision bigint, p_settings jsonb)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_save_leaderboard_reward_setup(p_club_id uuid, p_rewards_enabled boolean, p_metric text, p_weekly_prizes jsonb, p_monthly_prizes jsonb, p_suggestion_key text, p_expected_version integer, p_operation_id uuid, p_overlay_enabled boolean)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_save_lobby_preferences(p_club_id uuid, p_changes jsonb)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_save_page_preferences(p_changes jsonb)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_schedule_managed_game_close(p_kind text, p_game_id uuid, p_expected_version integer, p_execute_at timestamp with time zone)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_search_messages(p_conversation_id uuid, p_user_id uuid, p_query text)` | authenticated | WH:server | a,e | KEEP: server route may forward a user JWT |  |
| `fn_search_players(p_query text, p_limit integer, p_offset integer, p_scope text, p_presence text, p_sort text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_seat_club_for_user(p_user_id uuid, p_table_id uuid, p_preferred_club uuid)` | authenticated | CA:server | b,e | KEEP: reached by invoker_fn running as the browser role | target param p_user_id read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `fn_seed_table_studio_preferences(p_expected_user_id uuid, p_favorites text[], p_loadouts jsonb)` | authenticated | CA:browser | a,b | KEEP: browser caller, checks caller | target param p_expected_user_id read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `fn_send_game_invite(p_recipient_id uuid, p_kind text, p_table_id uuid, p_tournament_id uuid, p_cluster_id uuid, p_invite_code text, p_invite_token text)` | authenticated | CA:browser | a,b | KEEP: browser caller, checks caller | target param p_recipient_id read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `fn_set_capability_readiness(p_capability_id text, p_readiness text, p_rule_version text, p_expected_revision bigint, p_evidence jsonb)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_set_cash_game_kill_settings(p_game_id uuid, p_kill_mode text, p_kill_threshold_bb integer)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_set_club_card_active_source(p_club_id uuid, p_source text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_set_club_hit_run(p_club_id uuid, p_enabled boolean, p_hands integer)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_set_club_lobby_message(p_club_id uuid, p_message text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_set_club_rules(p_club_id uuid, p_rules text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_set_heads_up_wait_mode(p_table_id uuid, p_mode text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_set_interface_theme(p_expected_user_id uuid, p_mutation_id uuid, p_theme text)` | authenticated | CA:browser | a,b | KEEP: browser caller, checks caller | target param p_expected_user_id read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `fn_set_lobby_favorites(p_changes jsonb)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_set_my_birthday(p_birthday date)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_set_player_search_preferences(p_discoverable boolean, p_show_display_name boolean, p_show_presence boolean, p_show_current_table boolean)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_set_user_jurisdiction(p_caller_user_id uuid, p_country_code text, p_region text)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_shared_bonus_replay(p_share_id uuid)` | anon, authenticated | CA:browser | - | KEEP: browser caller, safe by design (read) | share-id gated replay |
| `fn_smarter_poker_pulse_cron_counts()` | authenticated | CA:server | e | KEEP: reached by invoker_fn running as the browser role | read by hand: no per-user data or a public figure |
| `fn_social_profile_post_count(p_author_id uuid)` | anon, authenticated | WH:lib | a | KEEP: browser caller, checks caller |  |
| `fn_sp_announce(p_slug text, p_title text, p_body text, p_chips numeric, p_requires_ok boolean, p_audience text, p_sms_body text)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_spin_leaderboards(p_days integer)` | authenticated | CA:browser | - | KEEP: browser caller, safe by design (read) | read by hand: no per-user data or a public figure |
| `fn_spin_owner_kind(p_owner_id uuid)` | authenticated | none | b,e | REVOKE anon+authenticated | no caller check and no reader |
| `fn_spin_owner_state(p_club_id uuid)` | authenticated | WH:server | e | KEEP: server route may forward a user JWT | read by hand: no per-user data or a public figure |
| `fn_spin_reserve_owner(p_club_id uuid)` | authenticated | none | e | KEEP: reached by view running as the browser role | read by hand: no per-user data or a public figure |
| `fn_spin_tier_availability()` | authenticated | none | a,e | KEEP: reached by view running as the browser role |  |
| `fn_sponsor_ad_submit(p_slot text, p_headline text, p_image_url text, p_poster_url text, p_external_url text, p_starts_at timestamp with time zone, p_days integer, p_goal_impressions integer, p_pacing text, p_countries text[])` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_sponsor_advertiser_handoff(p_advertiser_id uuid, p_email text)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_sponsor_advertiser_list()` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_sponsor_advertiser_mine()` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_sponsor_advertiser_upsert(p_name text, p_contact_email text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_sponsor_campaign_bill(p_campaign_id uuid, p_mark text)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_sponsor_campaign_create(p_advertiser_name text, p_headline text, p_slot text, p_image_url text, p_external_url text, p_starts_at timestamp with time zone, p_days integer, p_contact_email text, p_goal_impressions integer, p_pacing text, p_poster_url text, p_countries text[])` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_sponsor_campaign_list()` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_staff_correct_rabbit_hunt_charge(p_user_id uuid, p_table_id uuid, p_hand_number bigint, p_credit_id uuid, p_reason text)` | authenticated | CA:browser | a,b | KEEP: browser caller, checks caller | target param p_user_id read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `fn_staff_rabbit_hunt_receipts(p_player text)` | authenticated | CA:browser | a,b | KEEP: browser caller, checks caller | target param p_player read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `fn_staking_link_is_active(p_token uuid)` | anon, authenticated | WH:lib | - | KEEP: browser caller, safe by design (read) | capability-token gated |
| `fn_staking_statement(p_token uuid)` | anon, authenticated | WH:lib | - | KEEP: browser caller, safe by design (read) | capability-token gated (unexpired, unrevoked share link) |
| `fn_submit_video_content_report(p_operation_id uuid, p_video_id uuid, p_reel_id uuid, p_reason_code text, p_detail text)` | authenticated | WH:server | a,e | KEEP: server route may forward a user JWT |  |
| `fn_submit_video_creator_claim(p_operation_id uuid, p_content_source_id uuid, p_provider_channel_id text, p_evidence_kind text, p_evidence_reference text, p_evidence_sha256 text)` | authenticated | WH:lib | a | KEEP: browser caller, checks caller |  |
| `fn_submit_video_creator_clip_review(p_operation_id uuid, p_candidate_id uuid, p_expected_version integer, p_decision text, p_reason text)` | authenticated | WH:lib | a | KEEP: browser caller, checks caller |  |
| `fn_submit_video_creator_submission(p_operation_id uuid, p_source_claim_id uuid, p_video_id uuid, p_youtube_video_id text, p_upload_ticket_id uuid, p_title text, p_attribution_name text, p_attribution_url text, p_disclosure_kind text, p_sponsor_name text, p_rights_status text, p_permitted_uses text[], p_territories text[], p_valid_until timestamp with time zone)` | authenticated | WH:lib | a | KEEP: browser caller, checks caller |  |
| `fn_table_chat_is_silenced(p_table_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_table_waitlist_join(p_table_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_table_waitlist_leave(p_table_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_take_seat_and_buy_in(p_table_id uuid, p_seat_number integer)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_time_bank_allowance(p_user_ids uuid[])` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_time_bank_allowance_v2(p_user_ids uuid[])` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_toggle_message_reaction(p_message_id uuid, p_user_id uuid, p_reaction text)` | authenticated | WH:server | a,e | KEEP: server route may forward a user JWT |  |
| `fn_tournament_club_for_user(p_user_id uuid, p_tournament_id uuid, p_preferred_club uuid)` | authenticated | CA:server | b,e | KEEP: reached by invoker_fn running as the browser role | target param p_user_id read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `fn_tournament_entry_cap_reached(p_tournament_id uuid)` | authenticated | CA:server | e | KEEP: server route may forward a user JWT | read by hand: no per-user data or a public figure |
| `fn_tournament_fee_names_its_player()` | anon, authenticated | none | e | KEEP: trigger function (not callable as RPC) | read by hand: no per-user data or a public figure |
| `fn_tournament_primary_table(p_tournament_id uuid)` | authenticated | CA:browser CA:server | - | KEEP: browser caller, safe by design (read) | read by hand: no per-user data or a public figure |
| `fn_tournament_schedule_board_is_hard_coded()` | authenticated | none | a,e | KEEP: trigger function (not callable as RPC) |  |
| `fn_tournament_stage_view(p_tournament_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_track_club_entry_event(p_session_id uuid, p_flow text, p_event_name text, p_outcome text, p_duration_ms integer, p_metadata jsonb)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_union_admin_directory(p_union_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_union_agent_coverage(p_union_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_union_agent_risk_report(p_union_id uuid, p_since timestamp with time zone)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_union_apply_presettlements(p_union_id uuid, p_settlement_id uuid, p_club_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_union_clawback_from_club(p_union_id uuid, p_club_id uuid, p_amount numeric, p_notes text, p_op_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_union_clawback_promo_from_club(p_union_id uuid, p_club_id uuid, p_amount numeric, p_notes text, p_op_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_union_club_bank_balances(p_union_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_union_club_exit_blockers(p_union_id uuid, p_club_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_union_club_performance(p_union_id uuid, p_weeks integer)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_union_club_scope(p_union_id uuid)` | authenticated | none | e | REVOKE anon+authenticated | no caller check and no reader |
| `fn_union_club_statement_of_account(p_union_id uuid, p_club_id uuid, p_since timestamp with time zone)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_union_deposit_from_wallet(p_union_id uuid, p_amount numeric, p_notes text, p_op_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_union_dispute_invoice(p_invoice_id uuid, p_reason text)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_union_distribution_check(p_union_id uuid, p_since timestamp with time zone)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_union_eco_components(p_union_id uuid, p_start timestamp with time zone, p_end timestamp with time zone)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_union_eco_settings(p_union_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_union_expel_club(p_union_id uuid, p_club_id uuid, p_reason text, p_force boolean)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_union_integrity_sweep(p_union_id uuid, p_hours integer)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_union_issue_credit_note(p_invoice_id uuid, p_amount numeric, p_reason text, p_notify boolean)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_union_issue_weekly_invoices(p_union_id uuid, p_start timestamp with time zone, p_end timestamp with time zone, p_notify boolean)` | authenticated | WH:server | a,e | KEEP: server route may forward a user JWT |  |
| `fn_union_law_selftest()` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_union_law_selftest_status()` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_union_leaderboard_period(p_union_id uuid, p_metric text, p_period text, p_limit integer)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_union_leaderboard_period_v2(p_union_id uuid, p_metric text, p_period text, p_limit integer, p_offset integer)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_union_money_report(p_union_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_union_online_count(p_union_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_union_overseer_options()` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_union_oversees_club(p_club_id uuid, p_user_id uuid)` | authenticated | CA:server | a,e | KEEP: reached by policy running as the browser role |  |
| `fn_union_patch_settings(p_union_id uuid, p_settings jsonb, p_name text, p_description text)` | authenticated | WH:server | a,e | KEEP: server route may forward a user JWT |  |
| `fn_union_player_directory(p_union_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_union_rake_by_club(p_union_id uuid, p_days integer)` | authenticated | WH:server | a,e | KEEP: server route may forward a user JWT |  |
| `fn_union_rake_by_day(p_union_id uuid, p_days integer)` | authenticated | WH:server | a,e | KEEP: server route may forward a user JWT |  |
| `fn_union_rake_ledger_reconciliation(p_union_id uuid)` | authenticated | WH:server | a,e | KEEP: server route may forward a user JWT |  |
| `fn_union_rake_ledger_summary(p_union_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_union_reconciliation_report(p_union_id uuid, p_start timestamp with time zone, p_end timestamp with time zone)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_union_record_presettlement(p_union_id uuid, p_club_id uuid, p_amount numeric, p_method text, p_reference text, p_note text, p_operation_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_union_report_caller_ok(p_union_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_union_resolve_invoice_dispute(p_invoice_id uuid, p_resolution text, p_new_status text)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_union_send_to_member(p_union_id uuid, p_target_user_id uuid, p_kind text, p_amount numeric, p_source_wallet text, p_note text, p_op_id text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_union_settlement_preview(p_union_id uuid, p_period_start timestamp with time zone, p_period_end timestamp with time zone)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_union_shared_cost_allocation(p_union_id uuid, p_total_cost numeric, p_start timestamp with time zone, p_end timestamp with time zone)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_union_treasury_log(p_union_id uuid, p_wallet text, p_kind text, p_before timestamp with time zone, p_before_id bigint, p_limit integer, p_category text, p_search text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_union_wallet_acknowledge_intent(p_union_id uuid, p_wallet_key text, p_signature text, p_operation_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_union_wallet_reserve_intent(p_union_id uuid, p_wallet_key text, p_signature text, p_legacy_operation_id uuid, p_actor_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_union_weekly_agent_statements(p_union_id uuid, p_period_start timestamp with time zone)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_unregister_from_tournament(p_tournament_id uuid)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_unregister_from_tournament(p_tournament_id uuid, p_request_id uuid)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_update_table_bomb_settings(p_table_id uuid, p_settings jsonb)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_upsert_tournament_schedule(p_schedule jsonb)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_use_throwable(p_throwable_id text)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_use_throwable_v2(p_throwable_id text, p_request_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_user_in_conversation(p_conversation_id uuid)` | authenticated | none | a,e | KEEP: reached by policy running as the browser role |  |
| `fn_user_is_active_staff_at_venue(p_venue_id integer)` | authenticated | none | a,e | KEEP: reached by policy running as the browser role |  |
| `fn_user_is_conversation_admin(p_conversation_id uuid)` | authenticated | none | a,e | KEEP: reached by policy running as the browser role |  |
| `fn_user_is_venue_manager(p_venue_id integer)` | authenticated | none | a,e | KEEP: reached by policy running as the browser role |  |
| `fn_user_rank_by_dates(p_user_id uuid, p_club_id uuid, p_metric text, p_start_date date, p_end_date date)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_user_rank_global_by_dates(p_user_id uuid, p_metric text, p_start_date date, p_end_date date)` | authenticated | CA:browser | b | KEEP: browser caller, safe by design (read) | target param p_user_id read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `fn_user_rank_global_period(p_user_id uuid, p_metric text, p_period text)` | anon, authenticated | CA:browser | b | KEEP: browser caller, safe by design (read) | target param p_user_id read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `fn_user_rank_period(p_user_id uuid, p_club_id uuid, p_metric text, p_period text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_venue_games_from_pokeratlas_catalog()` | authenticated | none | e | KEEP: trigger function (not callable as RPC) | read by hand: no per-user data or a public figure |
| `fn_view_story(p_story_id uuid, p_viewer_id uuid)` | authenticated | WH:browser | a | KEEP: browser caller, checks caller |  |
| `fn_wheel_activate_segments(p_version integer)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_wheel_batch_begin(p_request_id uuid, p_client_seed text)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_wheel_batch_prepare(p_request_id uuid, p_club_id uuid, p_spins integer, p_entry_diamonds integer)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_wheel_batch_read(p_run_id uuid)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_wheel_bonus_start(p_award_id uuid, p_commit_id uuid, p_client_seed text, p_double boolean, p_mode text, p_denom bigint, p_table_version integer, p_auto_cashout_cents integer, p_max_steps integer)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_wheel_bonus_state(p_club_id uuid, p_game text, p_double boolean, p_mode text, p_award_id uuid)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_wheel_claim_chip_prize(p_club_id uuid, p_key text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_wheel_commit()` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_wheel_daily_bonus_spin(p_club_id uuid, p_commit_id uuid, p_client_seed text, p_ticket_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_wheel_daily_bonus_state(p_club_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_wheel_diamond_cards_pick(p_award_id uuid, p_card smallint)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_wheel_history(p_club_id uuid, p_limit integer)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_wheel_metrics(p_club_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_wheel_pending_chip_prizes(p_club_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `fn_wheel_plinko_begin(p_award_id uuid, p_commit_id uuid, p_client_seed text, p_double boolean, p_denom bigint, p_table_version integer, p_request_id uuid, p_all boolean)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_wheel_plinko_progress(p_award_id uuid, p_club_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_wheel_plinko_release(p_award_id uuid, p_request_id uuid, p_all boolean)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_wheel_run_begin(p_club_id uuid, p_spins integer)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_wheel_run_end(p_run_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_wheel_set_config(p_club_id uuid, p_patch jsonb)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_wheel_set_welcome_spin(p_club_id uuid, p_patch jsonb)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_wheel_spin(p_club_id uuid, p_commit_id uuid, p_client_seed text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_wheel_spin_v2(p_club_id uuid, p_commit_id uuid, p_client_seed text, p_entry_diamonds bigint, p_mode text, p_bonus_ticket_id uuid)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_wheel_spin_v5(p_club_id uuid, p_commit_id uuid, p_client_seed text, p_entry_diamonds bigint, p_mode text, p_bonus_ticket_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_wheel_spin_v6(p_club_id uuid, p_commit_id uuid, p_client_seed text, p_entry_diamonds bigint, p_mode text, p_bonus_ticket_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_wheel_state(p_club_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_wheel_state_v2(p_club_id uuid, p_entry_diamonds bigint)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `fn_wheel_welcome_spin(p_club_id uuid, p_commit_id uuid, p_client_seed text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `fn_wheel_welcome_state(p_club_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `follow_venue(p_venue_id integer, p_caller_user_id uuid, p_notify_posts boolean, p_notify_events boolean, p_notify_promotions boolean, p_notify_tournaments boolean)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `generate_home_group_ical(p_group_id uuid, p_days_ahead integer)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `get_active_leaks(p_user_id uuid)` | authenticated | WH:browser WH:lib | a | KEEP: browser caller, checks caller |  |
| `get_anti_cheat_stats(p_club_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `get_challenge_streak(p_user_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `get_club_agent_commission_history(p_club_id uuid, p_agent_user_id uuid, p_since timestamp with time zone, p_limit integer)` | authenticated | CA:browser | a,b | KEEP: browser caller, checks caller | target param p_agent_user_id read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `get_commander_access_details(p_user_id uuid)` | authenticated | WH:server | a,e | KEEP: server route may forward a user JWT |  |
| `get_daily_challenge()` | anon, authenticated | WH:lib WH:server | a | KEEP: browser caller, checks caller |  |
| `get_daily_challenge_dashboard(p_daily_key text, p_daily_ids text[], p_weekly_key text, p_weekly_ids text[], p_monthly_key text, p_monthly_ids text[])` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `get_daily_challenge_dashboard_v2(p_daily_key text, p_daily_ids text[], p_weekly_key text, p_weekly_ids text[], p_monthly_key text, p_monthly_ids text[])` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `get_daily_challenge_dashboard_v3()` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `get_friends_home_activity(p_caller_user_id uuid, p_limit integer)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `get_full_profiles_for_staff(p_user_ids uuid[])` | authenticated | none | a,b,e | REVOKE anon+authenticated | target param p_user_ids read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `get_home_content_report_detail(p_report_id uuid, p_caller_user_id uuid)` | authenticated | WH:server | a,e | KEEP: server route may forward a user JWT |  |
| `get_home_game_seat_map(p_game_id uuid, p_caller_user_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `get_home_group_analytics(p_group_id uuid, p_caller_user_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `get_home_group_feed(p_group_id uuid, p_caller_user_id uuid, p_limit integer, p_before timestamp with time zone)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `get_home_group_member_engagement(p_group_id uuid, p_caller_user_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `get_home_group_public_detail(p_slug_or_id text, p_viewer_id uuid, p_inactivity_days integer)` | anon, authenticated | none | a,e | REVOKE anon+authenticated |  |
| `get_home_group_roster(p_group_id uuid, p_caller_user_id uuid)` | authenticated | CMD:server | a,b,e | KEEP: server route may forward a user JWT | target param p_caller_user_id read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `get_home_group_unread_count(p_group_id uuid, p_caller_user_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `get_home_group_weekly_trends(p_group_id uuid, p_caller_user_id uuid, p_weeks integer)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `get_host_action_items(p_group_id uuid, p_caller_user_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `get_host_benchmarks(p_group_id uuid, p_caller_user_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `get_host_dashboard(p_group_id uuid, p_caller_user_id uuid, p_inactivity_days integer)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `get_host_group_deep_dashboard(p_group_id uuid, p_caller_user_id uuid, p_days integer)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `get_host_onboarding_checklist(p_group_id uuid, p_caller_user_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `get_host_weekly_digest_payload(p_host_id uuid, p_caller_user_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `get_live_home_game_state(p_game_id uuid, p_caller_user_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `get_max_player_number()` | authenticated | WH:server | e | KEEP: server route may forward a user JWT | read by hand: no per-user data or a public figure |
| `get_member_lifecycle_segments(p_group_id uuid, p_caller_user_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `get_mutual_friends(p_other_user_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `get_my_followed_home_groups(p_caller_user_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `get_my_followed_venues(p_caller_user_id uuid, p_limit integer, p_offset integer)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `get_my_full_profile()` | authenticated | CA:browser WH:browser WH:lib | a | KEEP: browser caller, checks caller |  |
| `get_my_home_groups(p_caller_user_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `get_or_assign_challenges(p_daily_key text, p_daily_ids text[], p_weekly_key text, p_weekly_ids text[], p_monthly_key text, p_monthly_ids text[])` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `get_pending_celebrations(p_user_id uuid)` | authenticated | WH:lib | a | KEEP: browser caller, checks caller |  |
| `get_platform_integrity_report(p_admin_user_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `get_profile_picture_history(p_user_id uuid)` | authenticated | WH:browser | a | KEEP: browser caller, checks caller |  |
| `get_public_profile_by_username(p_username text)` | anon, authenticated | WH:browser | - | KEEP: browser caller, safe by design (read) | public profile fields only (no email/phone) |
| `get_recommended_home_groups(p_caller_user_id uuid, p_limit integer)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `get_unified_user_activity(p_user_id uuid, p_limit integer)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `get_unified_user_profile(p_user_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `get_unread_leak_alerts(p_user_id uuid)` | authenticated | WH:lib WH:server | a | KEEP: browser caller, checks caller |  |
| `get_user_achievements(p_user_id uuid)` | authenticated | WH:browser | a | KEEP: browser caller, checks caller |  |
| `get_user_cross_product_summary(p_user_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `get_user_home_games_calendar(p_caller_user_id uuid, p_days_ahead integer)` | authenticated | WH:server | a,e | KEEP: server route may forward a user JWT |  |
| `get_venue_action_items(p_venue_id integer, p_caller_user_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `get_venue_claim_queue(p_admin_user_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `get_venue_manager_dashboard(p_venue_id integer, p_caller_user_id uuid, p_days integer)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `get_venue_manager_review_queue(p_venue_id integer, p_caller_user_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `get_venue_public_detail(p_venue_slug text, p_venue_id integer, p_caller_user_id uuid)` | anon, authenticated | none | a,e | REVOKE anon+authenticated |  |
| `get_visible_live_comments(p_stream_id uuid, p_limit integer, p_before timestamp with time zone)` | authenticated | WH:browser | a | KEEP: browser caller, checks caller |  |
| `get_visible_live_streams()` | authenticated | WH:lib | a | KEEP: browser caller, checks caller |  |
| `has_commander_access(p_user_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `increment_bonus_progress(p_bonus_id uuid, p_user_id uuid, p_amount integer)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `increment_promotion_claim_count(p_promotion_id uuid)` | authenticated | CA:browser | - | KEEP: browser caller, safe by design (read) | read by hand: no per-user data or a public figure |
| `is_admin()` | authenticated | CA:browser CA:server WH:browser WH:lib WH:server | a | KEEP: browser caller, checks caller |  |
| `is_club_admin(p_club_id uuid)` | authenticated | CA:server WH:server | a,e | KEEP: reached by invoker_fn, policy running as the browser role |  |
| `is_god_mode()` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `join_home_group(p_group_id uuid, p_caller_user_id uuid, p_invite_code text)` | authenticated | CMD:server WH:server | a,e | KEEP: server route may forward a user JWT |  |
| `leave_home_group(p_group_id uuid, p_caller_user_id uuid)` | authenticated | CMD:server | a,e | KEEP: server route may forward a user JWT |  |
| `legacy_transition_eligible(p_post social_posts)` | anon, authenticated | CA:server WH:lib WH:server WH:server? | - | KEEP: browser caller, safe by design (read) | read by hand: no per-user data or a public figure |
| `legacy_transition_eligible(p_reel social_reels)` | anon, authenticated | CA:server WH:lib WH:server WH:server? | - | KEEP: browser caller, safe by design (read) | read by hand: no per-user data or a public figure |
| `list_home_ban_appeals_admin(p_caller_user_id uuid, p_status text, p_group_id uuid, p_limit integer, p_offset integer)` | authenticated | WH:server | a,e | KEEP: server route may forward a user JWT |  |
| `list_home_ban_appeals_for_host(p_group_id uuid, p_status text, p_limit integer, p_offset integer)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `list_home_content_reports(p_caller_user_id uuid, p_status text, p_reported_type text, p_limit integer, p_offset integer)` | authenticated | WH:server | a,e | KEEP: server route may forward a user JWT |  |
| `list_home_group_reports_for_host(p_group_id uuid, p_status text, p_limit integer, p_offset integer)` | authenticated | WH:server | a,e | KEEP: server route may forward a user JWT |  |
| `manage_home_group_member(p_group_id uuid, p_member_user_id uuid, p_action text, p_caller_user_id uuid)` | authenticated | CMD:server WH:server | a,b,e | KEEP: server route may forward a user JWT | target param p_member_user_id read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `mark_all_home_notifications_read(p_caller_user_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `mark_home_game_seat_away(p_game_id uuid, p_seat_number integer, p_is_away boolean, p_caller_user_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `patch_video_library_preferences(p_expected_user_id uuid, p_patch jsonb)` | authenticated | WH:lib | a | KEEP: browser caller, checks caller |  |
| `pb_end_session(p_session_id uuid, p_final_stack numeric, p_notes text)` | authenticated | WH:lib | a | KEEP: browser caller, checks caller |  |
| `pb_log_hand(p_session_id uuid, p_hand_number integer, p_position text, p_hole_cards text[], p_board text[], p_game_type text, p_pot_size numeric, p_bet_to_call numeric, p_stack_size numeric, p_equity numeric, p_pot_odds numeric, p_decision text, p_raise_amount numeric, p_confidence numeric, p_reasoning text, p_detected_auto boolean, p_street_decisions jsonb, p_engine_suggestion text)` | authenticated | WH:lib | a | KEEP: browser caller, checks caller |  |
| `pb_save_profile(p_name text, p_slug text, p_regions jsonb, p_video_size jsonb)` | authenticated | WH:lib | a | KEEP: browser caller, checks caller |  |
| `pb_start_session(p_game_type text, p_player_count integer, p_capture_mode text, p_client_profile text, p_starting_stack numeric)` | authenticated | WH:lib | a | KEEP: browser caller, checks caller |  |
| `pnm_contribution_operation(p_request_id uuid)` | authenticated | WH:server | a,e | KEEP: server route may forward a user JWT |  |
| `pnm_mutate_player_plan(p_request_id uuid, p_payload jsonb)` | authenticated | WH:server | a,e | KEEP: server route may forward a user JWT |  |
| `pnm_mutate_venue_info(p_request_id uuid, p_venue_id integer, p_payload jsonb)` | authenticated | WH:server | a,e | KEEP: server route may forward a user JWT |  |
| `pnm_mutate_venue_schedule(p_request_id uuid, p_venue_id integer, p_payload jsonb)` | authenticated | WH:server | a,e | KEEP: server route may forward a user JWT |  |
| `pnm_patch_preferences(p_request_id uuid, p_patch jsonb)` | authenticated | WH:server | a,e | KEEP: server route may forward a user JWT |  |
| `pnm_player_plan_operation(p_request_id uuid)` | authenticated | WH:server | a,e | KEEP: server route may forward a user JWT |  |
| `pnm_submit_venue_claim(p_request_id uuid, p_venue_id integer, p_payload jsonb)` | authenticated | WH:server | a,e | KEEP: server route may forward a user JWT |  |
| `pnm_submit_venue_correction(p_request_id uuid, p_venue_id integer, p_payload jsonb)` | authenticated | WH:server | a,e | KEEP: server route may forward a user JWT |  |
| `pnm_venue_contribution_access(p_venue_id integer)` | authenticated | WH:server WH:server? | a,e | KEEP: server route may forward a user JWT |  |
| `process_tournament_rebuy(p_tournament_id uuid, p_user_id uuid, p_rebuy_type text, p_cost numeric, p_chips numeric, p_current_level integer, p_client_token text)` | authenticated | CA:browser CA:server | a | KEEP: browser caller, checks caller |  |
| `promote_home_game_waitlist(p_game_id uuid, p_caller_user_id uuid)` | authenticated | none | a,e | KEEP: reached by invoker_fn running as the browser role |  |
| `promote_member(p_club_id uuid, p_target_user_id uuid, p_new_role text, p_promoted_by uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `publish_user_video_reel(p_video_url text, p_topic text, p_topic_confirmed boolean, p_caption text, p_thumbnail_url text, p_visibility text)` | authenticated | CA:browser WH:browser WH:lib WH:server | a | KEEP: browser caller, checks caller |  |
| `recalculate_leaderboard_ranks(p_promotion_id uuid)` | authenticated | CA:browser | c | KEEP: browser caller, safe by design (read) | reviewed exception in definer-exposure-baseline.json: idempotent dense_rank of existing scores |
| `record_arena_session(p_user_id uuid, p_session_id uuid, p_level integer, p_mastery_rate numeric, p_questions_correct integer, p_questions_total integer)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `record_daily_mission_operation(p_event text, p_tier text, p_duration_ms integer, p_item_count integer, p_reason_code text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `record_home_game_photo(p_game_id uuid, p_caller_user_id uuid, p_photo_url text, p_caption text)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `record_video_watch_session(p_expected_user_id uuid, p_video_id text, p_additional_seconds integer, p_progress_seconds integer, p_video_title text, p_thumbnail_url text, p_duration_seconds integer)` | authenticated | WH:lib WH:server | a,b | KEEP: browser caller, checks caller | target param p_expected_user_id read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `redeem_home_group_invite_token(p_token text, p_caller_user_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `redeem_referral_code(p_referee_id uuid, p_code text)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `reject_venue_claim(p_claim_id uuid, p_admin_user_id uuid, p_rejection_reason text)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `release_own_home_game_seat(p_game_id uuid, p_caller_user_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `report_home_content(p_reported_type text, p_reported_id uuid, p_reason_category text, p_reason_text text, p_caller_user_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `report_live_game(p_venue_id integer, p_user_id uuid, p_game_type text, p_stakes text, p_seats_open integer, p_waitlist_size integer, p_table_count integer, p_notes text, p_game_quality text)` | authenticated | WH:server | a,e | KEEP: server route may forward a user JWT |  |
| `request_home_group_promotion(p_group_id uuid, p_caller_user_id uuid, p_reason text)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `request_public_home_game_seat(p_group_id uuid, p_game_id uuid, p_caller_user_id uuid, p_bringing_guests integer, p_guest_names text[], p_message text)` | authenticated | WH:server | a,e | KEEP: server route may forward a user JWT |  |
| `reroll_daily_challenge(p_user_id uuid, p_challenge_row_id uuid, p_expected_challenge_id text, p_cost integer)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `reroll_daily_challenge(p_user_id uuid, p_challenge_row_id uuid, p_expected_challenge_id text, p_cost integer, p_request_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `reset_home_member_strikes(p_group_id uuid, p_member_user_id uuid, p_caller_user_id uuid)` | authenticated | none | a,b,e | REVOKE anon+authenticated | target param p_member_user_id read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `resolve_home_content_report(p_report_id uuid, p_action text, p_moderator_note text, p_caller_user_id uuid)` | authenticated | WH:server | a,e | KEEP: server route may forward a user JWT |  |
| `resolve_home_report_as_host(p_report_id uuid, p_group_id uuid, p_action text, p_moderator_note text)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `respond_to_venue_review(p_review_id uuid, p_caller_user_id uuid, p_response text)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `review_home_ban_appeal(p_appeal_id uuid, p_decision text, p_reviewer_note text, p_caller_user_id uuid)` | authenticated | WH:server | a,e | KEEP: server route may forward a user JWT |  |
| `revive_home_group(p_group_id uuid, p_caller_user_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `rpc_hg_change_seat(p_reservation_id uuid, p_new_seat_number integer)` | authenticated | WH:server | a,e | KEEP: reached by invoker_fn running as the browser role |  |
| `rpc_hg_claim_seat(p_table_id uuid, p_seat_number integer, p_is_guest boolean)` | authenticated | CMD:lib WH:lib WH:server | a | KEEP: browser caller, checks caller |  |
| `rpc_hg_create_table(p_game_id uuid, p_game_type text, p_stakes text, p_format text, p_buyin_min integer, p_buyin_max integer, p_max_seats integer, p_name text)` | authenticated | WH:server | a,e | KEEP: server route may forward a user JWT |  |
| `rpc_hg_create_tournament(p_group_id uuid, p_name text, p_buy_in integer, p_starting_stack integer, p_structure text, p_scheduled_date date, p_scheduled_time time without time zone, p_entries_cap integer, p_description text, p_address text, p_address_visible_to text)` | authenticated | WH:browser WH:lib WH:server | a | KEEP: browser caller, checks caller |  |
| `rpc_hg_host_add_roster_member(p_group_id uuid, p_display_name text, p_phone text)` | authenticated | WH:server | a,e | KEEP: server route may forward a user JWT |  |
| `rpc_hg_host_claim_for_member(p_table_id uuid, p_seat_number integer, p_member_id uuid)` | authenticated | WH:server | a,b,e | KEEP: server route may forward a user JWT | target param p_member_id read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `rpc_hg_list_public_tournaments(p_group_id uuid)` | authenticated | WH:browser WH:server | a | KEEP: browser caller, checks caller |  |
| `rpc_hg_list_roster(p_group_id uuid)` | authenticated | WH:server | a,e | KEEP: server route may forward a user JWT |  |
| `rpc_hg_list_tables_and_reservations(p_game_id uuid)` | authenticated | WH:server | a,e | KEEP: server route may forward a user JWT |  |
| `rpc_hg_list_tournaments(p_group_id uuid, p_include_past boolean)` | authenticated | WH:browser | a | KEEP: browser caller, checks caller |  |
| `rpc_hg_release_seat(p_reservation_id uuid)` | authenticated | WH:server | a,e | KEEP: server route may forward a user JWT |  |
| `rpc_hg_start_table(p_table_id uuid)` | authenticated | WH:server | a,e | KEEP: reached by invoker_fn running as the browser role |  |
| `rpc_hg_update_tournament(p_tournament_id uuid, p_name text, p_buy_in integer, p_starting_stack integer, p_structure text, p_scheduled_date date, p_scheduled_time time without time zone, p_entries_cap integer, p_description text, p_clear_entries_cap boolean)` | authenticated | WH:browser | a | KEEP: browser caller, checks caller |  |
| `rpc_memory_dashboard(p_user_id uuid)` | authenticated | WH:server | a,e | KEEP: server route may forward a user JWT |  |
| `rpc_training_weekly_stats(p_user_id uuid)` | authenticated | WH:server | a,e | KEEP: server route may forward a user JWT |  |
| `rsvp_to_home_game(p_game_id uuid, p_response text, p_caller_user_id uuid, p_bringing_guests integer, p_message text)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `search_home_groups(p_search_text text, p_city text, p_state text, p_game_type text, p_stakes text, p_lat double precision, p_lng double precision, p_radius_miles numeric, p_exclude_joined boolean, p_viewer_user_id uuid, p_limit integer, p_inactivity_days integer)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `search_home_groups_v2(p_search_text text, p_city text, p_state text, p_game_type text, p_stakes text, p_tags text[], p_lat numeric, p_lng numeric, p_radius_miles integer, p_exclude_joined boolean, p_viewer_user_id uuid, p_limit integer, p_inactivity_days integer)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `send_stream_gift(p_stream_id uuid, p_amount integer, p_message text, p_reference_id text)` | authenticated | CA:server WH:server | a,e | KEEP: server route may forward a user JWT |  |
| `send_wallet_diamond_transfer(p_recipient_id uuid, p_amount integer, p_message text, p_reference_id text)` | authenticated | CA:browser CA:server WH:server | a,b | KEEP: browser caller, checks caller | target param p_recipient_id read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `set_active_avatar(p_user_id uuid, p_avatar_type text, p_preset_avatar_id text, p_custom_image_url text, p_custom_prompt text, p_image_url text)` | authenticated | WH:browser WH:lib | a | KEEP: browser caller, checks caller |  |
| `set_home_member_private_note(p_group_id uuid, p_member_user_id uuid, p_note text, p_caller_user_id uuid)` | authenticated | none | a,b,e | REVOKE anon+authenticated | target param p_member_user_id read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `set_home_member_regular(p_group_id uuid, p_member_user_id uuid, p_is_regular boolean, p_caller_user_id uuid)` | authenticated | none | a,b,e | REVOKE anon+authenticated | target param p_member_user_id read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `set_profile_picture(p_media_id uuid)` | authenticated | WH:browser | a | KEEP: browser caller, checks caller |  |
| `set_push_type_pref(p_key text, p_enabled boolean, p_user_id uuid)` | authenticated | WH:server | a,b,e | KEEP: server route may forward a user JWT | falls back to p_user_id only when auth.uid() is NULL; anon has no EXECUTE, so only service_role reaches the fallback |
| `set_venue_cover_photo(p_photo_id uuid, p_caller_user_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `set_video_learning_reel_saved(p_video_id uuid, p_reel_id uuid, p_saved boolean)` | authenticated | WH:server | a,e | KEEP: server route may forward a user JWT |  |
| `set_video_library_channel_follow(p_expected_user_id uuid, p_source_id uuid, p_following boolean, p_notifications_enabled boolean)` | authenticated | WH:server | a,b,e | KEEP: server route may forward a user JWT | target param p_expected_user_id read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `settle_club_rakeback(p_club_id uuid)` | authenticated | WH:server | a,e | KEEP: server route may forward a user JWT |  |
| `sp_daily_rewards_v1(p_lane text, p_action text, p_day date, p_item text, p_objective integer, p_answer text)` | authenticated | CA:browser WH:server | a | KEEP: browser caller, checks caller |  |
| `start_home_game_player_dm(p_game_id uuid, p_from_user_id uuid, p_to_user_id uuid, p_initial_message text)` | authenticated | CMD:server | a,e | KEEP: server route may forward a user JWT |  |
| `start_home_group_roster_dm(p_group_id uuid, p_from_user_id uuid, p_to_user_id uuid, p_initial_message text)` | authenticated | CMD:server | a,e | KEEP: server route may forward a user JWT |  |
| `submit_home_ban_appeal(p_group_id uuid, p_appeal_text text, p_caller_user_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `submit_venue_claim_request(p_venue_id integer, p_caller_user_id uuid, p_verification_method text, p_claimant_name text, p_claimant_title text, p_claimant_email text, p_claimant_phone text, p_claimant_notes text)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `submit_venue_review(p_venue_id integer, p_caller_user_id uuid, p_overall_rating integer, p_title text, p_content text, p_game_selection_rating integer, p_staff_rating integer, p_atmosphere_rating integer, p_food_rating integer, p_visit_date date, p_games_played text[])` | authenticated | none | a,b,e | REVOKE anon+authenticated | target param p_staff_rating read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `toggle_home_group_follow(p_group_id uuid, p_caller_user_id uuid, p_follow boolean)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `toggle_home_post_like(p_post_id uuid, p_caller_user_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `toggle_venue_post_pin(p_post_id uuid, p_caller_user_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `toggle_venue_review_helpful(p_review_id uuid, p_caller_user_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `track_home_group_share_click(p_group_id uuid, p_token_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `track_home_group_view(p_group_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `track_training_action(p_user_id uuid, p_action_type text, p_metadata jsonb)` | authenticated | WH:lib | a | KEEP: browser caller, checks caller |  |
| `training_dashboard_30day_stats(p_user_id uuid, p_game_id text)` | authenticated | WH:browser | a | KEEP: browser caller, checks caller |  |
| `training_dashboard_last_session(p_user_id uuid, p_game_id text)` | authenticated | WH:browser | a | KEEP: browser caller, checks caller |  |
| `training_dashboard_lifetime_stats(p_user_id uuid, p_game_id text)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `training_hand_replay_recent(p_limit integer)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `transfer_club_ownership(p_club_id uuid, p_new_owner_id uuid)` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `transfer_home_group_ownership(p_group_id uuid, p_new_owner_user_id uuid, p_caller_user_id uuid)` | authenticated | none | a,b,e | REVOKE anon+authenticated | target param p_new_owner_user_id read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `trg_ca_reporting_follows_a_changed_fact()` | authenticated | none | e | KEEP: trigger function (not callable as RPC) | read by hand: no per-user data or a public figure |
| `trg_fn_delete_club_social_page()` | authenticated | none | e | KEEP: trigger function (not callable as RPC) | read by hand: no per-user data or a public figure |
| `trgfn_award_daily_trivia()` | authenticated | none | e | KEEP: trigger function (not callable as RPC) | read by hand: no per-user data or a public figure |
| `trgfn_award_first_training_session()` | authenticated | none | e | KEEP: trigger function (not callable as RPC) | read by hand: no per-user data or a public figure |
| `trgfn_award_follow()` | authenticated | none | e | KEEP: trigger function (not callable as RPC) | read by hand: no per-user data or a public figure |
| `trgfn_award_reaction_interaction()` | authenticated | none | e | KEEP: trigger function (not callable as RPC) | read by hand: no per-user data or a public figure |
| `trgfn_award_reaction_like()` | authenticated | none | e | KEEP: trigger function (not callable as RPC) | read by hand: no per-user data or a public figure |
| `trgfn_award_share_content()` | authenticated | none | e | KEEP: trigger function (not callable as RPC) | read by hand: no per-user data or a public figure |
| `trgfn_award_social_post()` | authenticated | none | e | KEEP: trigger function (not callable as RPC) | read by hand: no per-user data or a public figure |
| `trgfn_award_strategy_comment()` | authenticated | none | e | KEEP: trigger function (not callable as RPC) | read by hand: no per-user data or a public figure |
| `unblock_user(p_blocked_user_id uuid, p_caller_user_id uuid)` | authenticated | none | a,b,e | REVOKE anon+authenticated | target param p_blocked_user_id read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `unfollow_venue(p_venue_id integer, p_caller_user_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `update_hub_preferences(p_user_id uuid, p_preferences jsonb)` | authenticated | WH:lib | a | KEEP: browser caller, checks caller |  |
| `update_live_metrics(p_stream_id uuid, p_viewer_count integer)` | authenticated | WH:lib | a,b | KEEP: browser caller, checks caller | target param p_viewer_count read by hand: the caller is checked separately (auth.uid(), expected-actor id or staff/role helper) |
| `update_page_preferences(p_user_id uuid, p_column_name text, p_preferences jsonb)` | authenticated | WH:lib | a | KEEP: browser caller, checks caller |  |
| `update_trivia_preferences_cas(p_expected_revision bigint, p_preferences jsonb)` | authenticated | WH:lib | a | KEEP: browser caller, checks caller |  |
| `upload_venue_photo(p_venue_id integer, p_caller_user_id uuid, p_url text, p_thumbnail_url text, p_caption text, p_category text, p_is_featured boolean)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `upsert_video_learning_progress(p_video_id uuid, p_position_seconds numeric, p_duration_seconds numeric, p_chapter_key text)` | authenticated | WH:server | a,e | KEEP: server route may forward a user JWT |  |
| `verify_ledger_totals()` | authenticated | CA:browser | a | KEEP: browser caller, checks caller |  |
| `vote_home_group_poll(p_poll_id uuid, p_caller_user_id uuid, p_option_ids text[])` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `withdraw_home_ban_appeal(p_appeal_id uuid, p_caller_user_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `withdraw_home_group_promotion(p_group_id uuid, p_caller_user_id uuid)` | authenticated | none | a,e | REVOKE anon+authenticated |  |
| `zz_closed_period_is_immutable()` | authenticated | none | a,e | KEEP: trigger function (not callable as RPC) |  |
