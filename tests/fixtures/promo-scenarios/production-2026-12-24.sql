-- Production's own promo tables, triggers and functions, copied read-only on
-- 2026-12-24 19:30 UTC, so a test plays whole promo stories through the real
-- code. Only fees are simulated (lab_fees) and notices are left out.
set check_function_bodies=off;
create extension if not exists "uuid-ossp";
create schema if not exists auth; create schema if not exists smarter_private;
do $$ begin create role anon; create role authenticated; create role service_role; exception when others then null; end $$;
create table public."ca_promo_profit_ticket_sources" ("ledger_id" uuid not null, "ticket_id" uuid not null, "user_id" uuid not null, "amount" numeric not null, "source_lots" jsonb not null);
alter table public."ca_promo_profit_ticket_sources" add constraint "ca_promo_profit_ticket_sources_pkey" PRIMARY KEY (ledger_id);
create table public."ca_promo_profit_ticket_applications" ("ledger_id" uuid not null, "destination_kind" text not null, "destination_id" uuid not null, "club_id" uuid not null, "amount" numeric not null);
alter table public."ca_promo_profit_ticket_applications" add constraint "ca_promo_profit_ticket_applications_pkey" PRIMARY KEY (ledger_id);
create table public."ca_promo_profit_head_retirements" ("component_id" uuid not null, "reason" text not null, "operation_ref" text not null, "recorded_at" timestamp with time zone default clock_timestamp() not null);
alter table public."ca_promo_profit_head_retirements" add constraint "ca_promo_profit_head_retirements_pkey" PRIMARY KEY (component_id);
alter table public."ca_promo_profit_head_retirements" add constraint "ca_promo_profit_head_retirements_reason_check" CHECK ((reason = ANY (ARRAY['knockout'::text, 'residual'::text])));
create table public."ca_promo_profit_nonwallet_earning_intents" ("source_id" uuid not null, "destination" text not null, "entity_id" uuid not null, "registration_id" uuid, "payout_id" uuid, "transaction_id" xid8 default pg_current_xact_id() not null);
alter table public."ca_promo_profit_nonwallet_earning_intents" add constraint "ca_promo_profit_nonwallet_earning_intents_destination_check" CHECK ((destination = ANY (ARRAY['event'::text, 'ticket'::text])));
alter table public."ca_promo_profit_nonwallet_earning_intents" add constraint "ca_promo_profit_nonwallet_earning_intents_pkey" PRIMARY KEY (source_id);
create table public."ca_promo_profit_event_principal_returns" ("ledger_id" uuid not null, "earning_receipt_id" uuid not null, "grant_id" uuid not null, "charge_ledger_id" uuid not null, "amount" numeric not null);
alter table public."ca_promo_profit_event_principal_returns" add constraint "ca_promo_profit_event_principal_returns_amount_check" CHECK (((amount > (0)::numeric) AND (amount = round(amount, 2))));
alter table public."ca_promo_profit_event_principal_returns" add constraint "ca_promo_profit_event_principal_returns_pkey" PRIMARY KEY (ledger_id, earning_receipt_id, grant_id, charge_ledger_id);
create table public."ca_promo_profit_event_integrity_returns" ("ledger_id" uuid not null, "earning_receipt_id" uuid not null, "case_id" uuid not null, "charge_ledger_id" uuid not null, "source_club_id" uuid not null, "amount" numeric not null);
alter table public."ca_promo_profit_event_integrity_returns" add constraint "ca_promo_profit_event_integrity_returns_amount_check" CHECK (((amount > (0)::numeric) AND (amount = round(amount, 2))));
alter table public."ca_promo_profit_event_integrity_returns" add constraint "ca_promo_profit_event_integrity_returns_pkey" PRIMARY KEY (ledger_id, earning_receipt_id, case_id, charge_ledger_id);
create table public."ca_promo_source_observation_cutover" ("id" boolean not null, "observation_order" bigint not null, "writer_xid" xid8 not null, "visible_xids" pg_snapshot not null, "observed_at" timestamp with time zone not null);
alter table public."ca_promo_source_observation_cutover" add constraint "ca_promo_source_observation_cutover_id_check" CHECK (id);
alter table public."ca_promo_source_observation_cutover" add constraint "ca_promo_source_observation_cutover_observation_order_check" CHECK ((observation_order > 0));
alter table public."ca_promo_source_observation_cutover" add constraint "ca_promo_source_observation_cutover_observation_order_key" UNIQUE (observation_order);
alter table public."ca_promo_source_observation_cutover" add constraint "ca_promo_source_observation_cutover_observed_at_check" CHECK (isfinite(observed_at));
alter table public."ca_promo_source_observation_cutover" add constraint "ca_promo_source_observation_cutover_pkey" PRIMARY KEY (id);
create table public."agents" ("id" uuid, "user_id" uuid, "club_id" uuid, "membership_id" uuid, "role" text, "status" text, "parent_agent_id" uuid, "commission_rate" numeric(5,4), "player_rakeback_rate" numeric(5,4), "credit_limit" numeric(15,2), "credit_used" numeric(15,2), "is_prepaid" boolean, "business_balance" numeric(15,2), "player_balance" numeric(15,2), "promo_balance" numeric(15,2), "total_players" integer, "active_player_count" integer, "sub_agent_count" integer, "weekly_rake_generated" numeric(15,2), "lifetime_earnings" numeric(15,2), "joined_at" timestamp with time zone, "last_active_at" timestamp with time zone, "created_at" timestamp with time zone, "updated_at" timestamp with time zone, "auto_rakeback_enabled" boolean, "rakeback_percentage" numeric(5,4), "agent_wallet_balance" numeric(18,2), "player_wallet_balance" numeric(18,4), "promo_wallet_balance" numeric(18,2), "lifetime_rake_generated" numeric(18,4), "credit_control_revision" bigint);
alter table public."agents" add PRIMARY KEY (id);
create table public."ca_promo_event_terminal_loss_slices" ("tournament_id" uuid not null, "lot_id" uuid not null, "grant_id" uuid not null, "charge_ledger_id" uuid not null, "club_id" uuid not null, "user_id" uuid not null, "amount" numeric not null, "terminal_status" text not null, "recorded_at" timestamp with time zone default clock_timestamp() not null);
alter table public."ca_promo_event_terminal_loss_slices" add constraint "ca_promo_event_terminal_loss_slices_amount_check" CHECK (((amount > (0)::numeric) AND (amount = round(amount, 2))));
alter table public."ca_promo_event_terminal_loss_slices" add constraint "ca_promo_event_terminal_loss_slices_pkey" PRIMARY KEY (tournament_id, lot_id);
alter table public."ca_promo_event_terminal_loss_slices" add constraint "ca_promo_event_terminal_loss_slices_terminal_status_check" CHECK ((terminal_status = ANY (ARRAY['COMPLETED'::text, 'CANCELLED'::text, 'CANCELED'::text])));
create table public."ca_promo_ticket_principal_fee_returns" ("entitlement_id" uuid not null, "grant_id" uuid not null, "issue_ledger_id" uuid not null, "ticket_id" uuid not null, "charge_ledger_id" uuid not null, "amount" numeric not null, "fee_amount" numeric not null, "loss_amount" numeric not null, "active_amount" numeric not null, "recorded_txid" xid8 default pg_current_xact_id() not null, "funded_from_type" text not null, "funded_from_id" uuid not null, "return_ledger_id" uuid not null);
alter table public."ca_promo_ticket_principal_fee_returns" add constraint "ca_promo_ticket_principal_fee_returns_amount_check" CHECK (((amount > (0)::numeric) AND (amount = round(amount, 2))));
alter table public."ca_promo_ticket_principal_fee_returns" add constraint "ca_promo_ticket_principal_fee_returns_pkey" PRIMARY KEY (entitlement_id, grant_id);
alter table public."ca_promo_ticket_principal_fee_returns" add constraint "ca_promo_ticket_principal_fee_returns_return_ledger_id_key" UNIQUE (return_ledger_id);
create table public."ca_promo_entry_fee_funding" ("charge_ledger_id" uuid not null, "club_id" uuid not null, "user_id" uuid not null, "charge_amount" numeric not null, "promo_amount" numeric not null, "charged_at" timestamp with time zone not null);
alter table public."ca_promo_entry_fee_funding" add constraint "ca_promo_entry_fee_funding_charge_amount_check" CHECK ((charge_amount > (0)::numeric));
alter table public."ca_promo_entry_fee_funding" add constraint "ca_promo_entry_fee_funding_charge_amount_check1" CHECK (((charge_amount)::text <> ALL (ARRAY['NaN'::text, 'Infinity'::text, '-Infinity'::text])));
alter table public."ca_promo_entry_fee_funding" add constraint "ca_promo_entry_fee_funding_check" CHECK (((promo_amount >= (0)::numeric) AND (promo_amount <= charge_amount)));
alter table public."ca_promo_entry_fee_funding" add constraint "ca_promo_entry_fee_funding_pkey" PRIMARY KEY (charge_ledger_id);
alter table public."ca_promo_entry_fee_funding" add constraint "ca_promo_entry_fee_funding_promo_amount_check" CHECK (((promo_amount)::text <> ALL (ARRAY['NaN'::text, 'Infinity'::text, '-Infinity'::text])));
create table public."cashout_requests" ("id" uuid, "club_id" uuid, "player_id" uuid, "agent_id" uuid, "amount" numeric(15,2), "status" text, "player_note" text, "agent_note" text, "created_at" timestamp with time zone, "updated_at" timestamp with time zone, "acknowledged_at" timestamp with time zone, "completed_at" timestamp with time zone, "cancelled_at" timestamp with time zone);
alter table public."cashout_requests" add PRIMARY KEY (id);
create table public."ca_promo_profit_head_components" ("id" uuid default gen_random_uuid() not null, "operation_ref" text not null, "tournament_id" uuid not null, "user_id" uuid not null, "head_generation_id" uuid not null, "generation_id" uuid, "earning_club_id" uuid not null, "charge_ledger_ids" uuid[] not null, "amount" numeric not null, "source_kind" text not null, "source_bounty_obligation_id" uuid, "earned_at" timestamp with time zone not null);
alter table public."ca_promo_profit_head_components" add constraint "ca_promo_profit_head_components_amount_check" CHECK (((amount > (0)::numeric) AND (amount = round(amount, 2)) AND ((amount)::text <> ALL (ARRAY['NaN'::text, 'Infinity'::text, '-Infinity'::text]))));
alter table public."ca_promo_profit_head_components" add constraint "ca_promo_profit_head_components_operation_ref_key" UNIQUE (operation_ref);
alter table public."ca_promo_profit_head_components" add constraint "ca_promo_profit_head_components_pkey" PRIMARY KEY (id);
create table public."ca_promo_refund_keep_receipts" ("id" uuid default gen_random_uuid() not null, "grant_id" uuid not null, "operation_ref" text not null, "treatment" text not null, "grant_close_reason" text, "entitlement_id" uuid not null, "ledger_id" uuid not null, "ticket_id" uuid, "successor_grant_id" uuid, "holder_club_id" uuid not null, "user_id" uuid not null, "fee_amount" numeric not null, "loss_amount" numeric not null, "amount" numeric not null, "created_at" timestamp with time zone default clock_timestamp() not null);
alter table public."ca_promo_refund_keep_receipts" add constraint "ca_promo_refund_keep_receipts_amount_check" CHECK ((amount > (0)::numeric));
alter table public."ca_promo_refund_keep_receipts" add constraint "ca_promo_refund_keep_receipts_check" CHECK ((amount = (fee_amount + loss_amount)));
alter table public."ca_promo_refund_keep_receipts" add constraint "ca_promo_refund_keep_receipts_check1" CHECK (((treatment = 'successor'::text) = (successor_grant_id IS NOT NULL)));
alter table public."ca_promo_refund_keep_receipts" add constraint "ca_promo_refund_keep_receipts_check2" CHECK (((treatment = 'ticket_restore'::text) = (grant_close_reason IS NULL)));
alter table public."ca_promo_refund_keep_receipts" add constraint "ca_promo_refund_keep_receipts_check3" CHECK (((treatment <> 'ticket_restore'::text) OR (ticket_id IS NOT NULL)));
alter table public."ca_promo_refund_keep_receipts" add constraint "ca_promo_refund_keep_receipts_fee_amount_check" CHECK (((fee_amount >= (0)::numeric) AND (fee_amount = round(fee_amount, 2))));
alter table public."ca_promo_refund_keep_receipts" add constraint "ca_promo_refund_keep_receipts_grant_id_operation_ref_key" UNIQUE (grant_id, operation_ref);
alter table public."ca_promo_refund_keep_receipts" add constraint "ca_promo_refund_keep_receipts_loss_amount_check" CHECK (((loss_amount >= (0)::numeric) AND (loss_amount = round(loss_amount, 2))));
alter table public."ca_promo_refund_keep_receipts" add constraint "ca_promo_refund_keep_receipts_pkey" PRIMARY KEY (id);
alter table public."ca_promo_refund_keep_receipts" add constraint "ca_promo_refund_keep_receipts_treatment_check" CHECK ((treatment = ANY (ARRAY['ticket_restore'::text, 'released'::text, 'successor'::text])));
create table public."tables" ("id" uuid, "club_id" uuid, "name" text, "game_type" text, "stakes" text, "small_blind" numeric(15,2), "big_blind" numeric(15,2), "min_buy_in" numeric(15,2), "max_buy_in" numeric(15,2), "max_players" integer, "current_players" integer, "status" text, "is_private" boolean, "settings" jsonb, "created_at" timestamp with time zone, "updated_at" timestamp with time zone, "game_variant" text, "enable_straddle" boolean, "run_it_twice" boolean, "auto_muck" boolean, "ante" numeric(15,2), "allow_rabbit_hunt" boolean, "allow_run_it_twice" boolean, "allow_straddle" boolean, "game_mode" character varying(10), "is_vip_only" boolean, "is_anonymous" boolean, "ban_chat" boolean, "label_as_new" boolean, "is_featured" boolean, "hide_club_name" boolean, "is_template" boolean, "bomb_pot_enabled" boolean, "double_board" boolean, "triple_board" boolean, "pineapple_holdem" boolean, "seven_deuce_enabled" boolean, "nit_game" boolean, "cap_enabled" boolean, "no_rathole" boolean, "action_time_seconds" integer, "ante_bb" numeric(10,2), "career_percent_min" integer, "maintain_percent_min" integer, "maintain_hands" integer, "auto_start_players" integer, "game_length_hours" integer, "created_by" uuid, "calltime_enabled" boolean, "auto_extension" boolean, "auto_restart" boolean, "auto_create_table" boolean, "auto_utg_straddle" boolean, "voluntary_straddle" boolean, "insurance_enabled" boolean, "run_it_mode" character varying(20), "rake_percent" numeric(5,2), "rake_cap_bb" numeric(5,2), "agent_downline_limit" integer, "buy_in_authorization" boolean, "restrict_device" boolean, "restrict_observers" boolean, "gps_restriction" boolean, "ip_restriction" boolean, "pc_emulator_restriction" boolean, "photo_rotation_verification" boolean, "short_description" text, "accelerated_mtt" boolean, "all_in_or_fold" boolean, "custom_rebuy_reentry_cost" boolean, "number_of_rebuys_reentries" integer, "add_on_multiplier" numeric(3,1), "custom_add_on" boolean, "add_on_break_length_minutes" integer, "ko_bounty" boolean, "gtd_prize_pool" boolean, "final_table_deal" boolean, "big_blind_ante" boolean, "authorized_to_register" boolean, "late_registration_level" integer, "early_bird_registration" boolean, "bubble_protection" boolean, "featured_tournament" boolean, "min_players_mtt" integer, "max_players_mtt" integer, "multi_day_mtt" boolean, "save_start_time" boolean, "start_time" timestamp with time zone, "restart_tournament_every" boolean, "tournament_schedule" boolean, "synchronized_breaks" boolean, "sng_buy_in" numeric(10,2), "blind_structure" character varying(20), "payout_structure" character varying(50), "starting_chips" integer, "blinds_up_minutes" integer, "next_step_satellite" boolean, "sng_custom_buy_in" boolean, "sng_player_count" integer, "is_spins" boolean, "spins_multiplier" integer, "is_deleted" boolean, "deleted_at" timestamp with time zone, "deleted_by" uuid, "bbj_percent" numeric(5,2), "tournament_id" uuid, "live_state" jsonb, "union_id" uuid, "big_blind_ante_enabled" boolean, "straddle_enabled" boolean, "straddle_type" text, "max_straddles" integer, "run_it_twice_enabled" boolean, "auto_muck_enabled" boolean, "show_hand_enabled" boolean, "disconnect_timeout_seconds" integer, "max_consecutive_timeouts" integer, "prefer_check_over_fold" boolean, "time_bank_max_uses" integer, "time_bank_enabled" boolean, "ante_enabled" boolean, "bomb_pot_frequency" integer, "bomb_pot_ante_multiplier" integer, "wait_for_big_blind" boolean, "seven_deuce_amount" numeric, "hands_dealt" bigint, "avg_pot" numeric(14,2), "bomb_pot_double_board" boolean, "cap_bb" numeric(10,2), "bomb_pot_board_count" smallint, "bomb_pot_trigger_mode" text, "bomb_pot_interval_seconds" integer, "bomb_pot_min_players" smallint, "bomb_pot_ante_fixed" numeric, "first_button_seat" integer, "bomb_pot_variant" text, "bomb_pot_next_due_at" timestamp with time zone, "bomb_pot_sched_state" jsonb, "bomb_pot_manual_pending" boolean, "bomb_pot_button_policy" text, "bomb_pot_announce_seconds" integer, "min_buy_in_bb" integer generated always as (
CASE
    WHEN ((tournament_id IS NULL) AND (COALESCE(big_blind, (0)::numeric) > (0)::numeric) AND (min_buy_in IS NOT NULL)) THEN (ceil((min_buy_in / big_blind)))::integer
    ELSE NULL::integer
END) stored, "max_buy_in_bb" integer generated always as (
CASE
    WHEN ((tournament_id IS NULL) AND (COALESCE(big_blind, (0)::numeric) > (0)::numeric) AND (max_buy_in IS NOT NULL)) THEN (floor((max_buy_in / big_blind)))::integer
    ELSE NULL::integer
END) stored, "min_buyin" integer generated always as (
CASE
    WHEN ((tournament_id IS NULL) AND (COALESCE(big_blind, (0)::numeric) > (0)::numeric) AND (min_buy_in IS NOT NULL)) THEN (ceil((min_buy_in / big_blind)))::integer
    ELSE NULL::integer
END) stored, "max_buyin" integer generated always as (
CASE
    WHEN ((tournament_id IS NULL) AND (COALESCE(big_blind, (0)::numeric) > (0)::numeric) AND (max_buy_in IS NOT NULL)) THEN (floor((max_buy_in / big_blind)))::integer
    ELSE NULL::integer
END) stored, "cluster_id" uuid, "role" text, "main_index" integer, "lifecycle" text, "opened_at" timestamp with time zone, "live_at" timestamp with time zone, "break_started_at" timestamp with time zone, "break_eligible_since" timestamp with time zone, "promote_pending" boolean, "observer_show_cards" boolean, "terminal_closed_at" timestamp with time zone, "seat_game_scope" text, "seat_admission_key" text, "f06_lifecycle" bigint, "dealing_halted_at" timestamp with time zone, "dealing_halted_reason" text, "kill_mode" text, "kill_threshold_bb" smallint, "dealing_halt_observed_at" timestamp with time zone, "last_human_seen_at" timestamp with time zone);
alter table public."tables" add PRIMARY KEY (id);
create table public."chip_ledger" ("id" uuid default gen_random_uuid(), "performed_by" uuid, "from_type" text, "from_entity_id" uuid, "from_label" text, "to_type" text, "to_entity_id" uuid, "to_label" text, "amount" numeric(15,2), "category" text default 'transfer'::text, "description" text, "notes" text, "club_id" uuid, "union_id" uuid, "table_id" uuid, "hand_id" uuid, "tournament_id" uuid, "created_at" timestamp with time zone default now(), "idempotency_key" text, "correlation_id" uuid, "causation_id" uuid, "settlement_id" text, "epoch_id" integer, "actor_service" text, "db_role" text, "pre_from_balance" numeric, "post_from_balance" numeric, "pre_to_balance" numeric, "post_to_balance" numeric, "status" text default 'posted'::text, "metadata" jsonb, "chain_seq" bigint, "prev_hash" text, "row_hash" text);
alter table public."chip_ledger" add PRIMARY KEY (id);
create table public."ca_promo_cash_hand_funding" ("hand_id" uuid not null, "club_id" uuid not null, "user_id" uuid not null, "table_id" uuid not null, "principal_before" numeric not null, "contribution" numeric not null, "promo_contribution" numeric not null, "principal_lost" numeric not null);
alter table public."ca_promo_cash_hand_funding" add constraint "ca_promo_cash_hand_funding_check" CHECK (((promo_contribution >= (0)::numeric) AND (promo_contribution <= contribution)));
alter table public."ca_promo_cash_hand_funding" add constraint "ca_promo_cash_hand_funding_check1" CHECK (((principal_lost >= (0)::numeric) AND (principal_lost <= principal_before)));
alter table public."ca_promo_cash_hand_funding" add constraint "ca_promo_cash_hand_funding_contribution_check" CHECK ((contribution >= (0)::numeric));
alter table public."ca_promo_cash_hand_funding" add constraint "ca_promo_cash_hand_funding_pkey" PRIMARY KEY (hand_id, club_id, user_id);
alter table public."ca_promo_cash_hand_funding" add constraint "ca_promo_cash_hand_funding_principal_before_check" CHECK ((principal_before > (0)::numeric));
create table public."ca_promo_cash_hand_clocks" ("hand_id" uuid not null, "table_id" uuid not null, "hand_number" bigint not null, "accepted_at" timestamp with time zone not null, "profit_capture_version" smallint);
alter table public."ca_promo_cash_hand_clocks" add constraint "ca_promo_cash_hand_clocks_accepted_at_check" CHECK (isfinite(accepted_at));
alter table public."ca_promo_cash_hand_clocks" add constraint "ca_promo_cash_hand_clocks_pkey" PRIMARY KEY (hand_id);
alter table public."ca_promo_cash_hand_clocks" add constraint "ca_promo_cash_hand_clocks_profit_capture_version_check" CHECK ((profit_capture_version = 1));
create table public."ca_promo_funding_custody_receipts" ("ledger_id" uuid not null, "source_balance_before" numeric not null, "amount" numeric not null, "covered_amount" numeric default 0 not null, "wallet_funded_amount" numeric generated always as ((amount - covered_amount)) stored, "destination_kind" text not null, "destination_id" uuid not null, "principal_before" numeric not null, "principal_moved" numeric not null);
alter table public."ca_promo_funding_custody_receipts" add constraint "ca_promo_funding_custody_receipts_check" CHECK (((principal_moved >= (0)::numeric) AND (principal_moved <= principal_before)));
alter table public."ca_promo_funding_custody_receipts" add constraint "ca_promo_funding_custody_receipts_check1" CHECK (((amount > (0)::numeric) AND (covered_amount >= (0)::numeric) AND (covered_amount <= amount)));
alter table public."ca_promo_funding_custody_receipts" add constraint "ca_promo_funding_custody_receipts_pkey" PRIMARY KEY (ledger_id);
alter table public."ca_promo_funding_custody_receipts" add constraint "ca_promo_funding_custody_receipts_principal_before_check" CHECK ((principal_before >= (0)::numeric));
create table public."ca_promo_pending_custody_receipts" ("pending_addon_id" uuid not null, "principal_before" numeric not null, "principal_applied" numeric not null, "principal_refunded" numeric not null);
alter table public."ca_promo_pending_custody_receipts" add constraint "ca_promo_pending_custody_receipts_check" CHECK (((principal_applied >= (0)::numeric) AND (principal_refunded >= (0)::numeric) AND ((principal_applied + principal_refunded) = principal_before)));
alter table public."ca_promo_pending_custody_receipts" add constraint "ca_promo_pending_custody_receipts_pkey" PRIMARY KEY (pending_addon_id);
create table public."ca_promo_play_through_settings" ("id" boolean default true not null, "multiplier" numeric default 4 not null, "expiry_days" integer default 30 not null, "enforced_from" timestamp with time zone, "updated_at" timestamp with time zone default now() not null, "updated_by" uuid);
alter table public."ca_promo_play_through_settings" add constraint "ca_promo_play_through_settings_expiry_days_check" CHECK (((expiry_days >= 1) AND (expiry_days <= 3650)));
alter table public."ca_promo_play_through_settings" add constraint "ca_promo_play_through_settings_id_check" CHECK (id);
alter table public."ca_promo_play_through_settings" add constraint "ca_promo_play_through_settings_multiplier_check" CHECK (((multiplier > (0)::numeric) AND (multiplier <= (100)::numeric)));
alter table public."ca_promo_play_through_settings" add constraint "ca_promo_play_through_settings_pkey" PRIMARY KEY (id);
create table public."ca_promo_play_through_grants" ("id" uuid default gen_random_uuid() not null, "club_id" uuid not null, "user_id" uuid not null, "amount" numeric not null, "remaining" numeric not null, "multiplier" numeric not null, "fee_target" numeric generated always as (round((amount * multiplier), 4)) stored, "source_kind" text not null, "source_ref" text not null, "source_ledger_id" uuid, "funded_from_type" text, "funded_from_id" uuid, "cycle_started_at" timestamp with time zone not null, "granted_at" timestamp with time zone default now() not null, "expires_at" timestamp with time zone, "closed_at" timestamp with time zone, "close_reason" text, "closed_by" uuid, "close_note" text, "created_at" timestamp with time zone default now() not null);
alter table public."ca_promo_play_through_grants" add constraint "ca_promo_play_through_grants_amount_check" CHECK ((amount > (0)::numeric));
alter table public."ca_promo_play_through_grants" add constraint "ca_promo_play_through_grants_close_reason_check" CHECK ((close_reason = ANY (ARRAY['met'::text, 'expired'::text, 'returned'::text, 'override'::text, 'spent'::text, 'left_club'::text])));
alter table public."ca_promo_play_through_grants" add constraint "ca_promo_play_through_grants_closed_has_reason" CHECK (((closed_at IS NULL) = (close_reason IS NULL)));
alter table public."ca_promo_play_through_grants" add constraint "ca_promo_play_through_grants_cycle_not_after_grant" CHECK ((cycle_started_at <= granted_at));
alter table public."ca_promo_play_through_grants" add constraint "ca_promo_play_through_grants_multiplier_check" CHECK (((multiplier > (0)::numeric) AND (multiplier <= (100)::numeric)));
alter table public."ca_promo_play_through_grants" add constraint "ca_promo_play_through_grants_pkey" PRIMARY KEY (id);
alter table public."ca_promo_play_through_grants" add constraint "ca_promo_play_through_grants_remaining_check" CHECK ((remaining >= (0)::numeric));
alter table public."ca_promo_play_through_grants" add constraint "ca_promo_play_through_grants_remaining_within_amount" CHECK ((remaining <= amount));
alter table public."ca_promo_play_through_grants" add constraint "ca_promo_play_through_grants_source_kind_check" CHECK ((source_kind = ANY (ARRAY['union_promo'::text, 'club_promo'::text, 'agent_promo'::text, 'wheel_prize'::text, 'promo_ticket_prize'::text, 'promo_ticket_redeem'::text, 'other_promo'::text])));
alter table public."ca_promo_play_through_grants" add constraint "ca_promo_play_through_grants_source_once" UNIQUE (source_ref);
alter table public."ca_promo_play_through_grants" add constraint "ca_promo_principal_is_finite" CHECK ((((amount)::text <> ALL (ARRAY['NaN'::text, 'Infinity'::text, '-Infinity'::text])) AND ((remaining)::text <> ALL (ARRAY['NaN'::text, 'Infinity'::text, '-Infinity'::text])) AND ((multiplier)::text <> ALL (ARRAY['NaN'::text, 'Infinity'::text, '-Infinity'::text]))));
create table public."ca_promo_refund_restore_receipts" ("id" uuid default gen_random_uuid() not null, "grant_id" uuid not null, "operation_ref" text not null, "reason" text not null, "entitlement_id" uuid not null, "credit_ledger_id" uuid not null, "charge_ledger_id" uuid, "holder_club_id" uuid not null, "user_id" uuid not null, "amount" numeric not null, "grant_remaining_after" numeric not null, "created_at" timestamp with time zone default clock_timestamp() not null);
alter table public."ca_promo_refund_restore_receipts" add constraint "ca_promo_refund_restore_recei_grant_id_entitlement_id_reaso_key" UNIQUE (grant_id, entitlement_id, reason);
alter table public."ca_promo_refund_restore_receipts" add constraint "ca_promo_refund_restore_receipts_amount_check" CHECK (((amount > (0)::numeric) AND (amount = round(amount, 2))));
alter table public."ca_promo_refund_restore_receipts" add constraint "ca_promo_refund_restore_receipts_check" CHECK ((grant_remaining_after >= amount));
alter table public."ca_promo_refund_restore_receipts" add constraint "ca_promo_refund_restore_receipts_grant_id_operation_ref_key" UNIQUE (grant_id, operation_ref);
alter table public."ca_promo_refund_restore_receipts" add constraint "ca_promo_refund_restore_receipts_pkey" PRIMARY KEY (id);
alter table public."ca_promo_refund_restore_receipts" add constraint "ca_promo_refund_restore_receipts_reason_check" CHECK ((reason = ANY (ARRAY['fee_refund'::text, 'loss_refund'::text])));
create table public."cash_participant_funding_receipts" ("id" uuid default gen_random_uuid(), "recorded_at" timestamp with time zone default clock_timestamp(), "operation_kind" text, "operation_key" text, "user_id" uuid, "table_id" uuid, "seat_id" uuid, "occupancy_id" uuid, "seat_joined_at" timestamp with time zone, "source_ledger_id" uuid, "wallet_transaction_id" uuid, "account_type" text, "account_entity_id" uuid, "funding_club_id" uuid, "funding_union_id" uuid, "asset" text, "unit_scale" integer default 2, "amount" numeric, "balance_before" numeric, "balance_after" numeric, "pending_addon_id" uuid, "transaction_id" xid8 default pg_current_xact_id());
alter table public."cash_participant_funding_receipts" add PRIMARY KEY (id);
create table public."ca_promo_profit_sweep_state" ("club_id" uuid not null, "user_id" uuid not null, "last_swept_at" timestamp with time zone not null, "last_ms" integer, "last_error" text);
alter table public."ca_promo_profit_sweep_state" add constraint "ca_promo_profit_sweep_state_pkey" PRIMARY KEY (club_id, user_id);
create table public."table_seats" ("id" uuid default uuid_generate_v4(), "table_id" uuid, "seat_number" integer, "user_id" uuid, "player_id" integer, "member_id" uuid, "stack" numeric(15,2) default 0, "is_sitting_out" boolean default false, "is_away" boolean default false, "joined_at" timestamp with time zone default now(), "horse_id" uuid, "scheduled_leave_hands" integer, "left_at" timestamp with time zone, "status" text default 'active'::text, "leave_pending" boolean default false, "auto_rebuy" boolean default false, "time_bank_remaining" integer default 30, "time_bank_uses_remaining" integer default 4, "club_id" uuid, "sit_out_at" timestamp with time zone, "entry_hold" text, "entry_post_agreed" boolean default false, "occupancy_id" uuid default gen_random_uuid(), "active_game_scope" text, "active_parent_key" text, "terminal_closed_at" timestamp with time zone);
alter table public."table_seats" add PRIMARY KEY (id);
create table public."ca_promo_event_principal_lots" ("id" uuid default gen_random_uuid() not null, "grant_id" uuid not null, "tournament_id" uuid not null, "charge_ledger_id" uuid, "source_ref" text not null, "original_amount" numeric not null, "remaining" numeric not null);
alter table public."ca_promo_event_principal_lots" add constraint "ca_promo_event_principal_lots_check" CHECK (((remaining >= (0)::numeric) AND (remaining <= original_amount)));
alter table public."ca_promo_event_principal_lots" add constraint "ca_promo_event_principal_lots_grant_id_source_ref_key" UNIQUE (grant_id, source_ref);
alter table public."ca_promo_event_principal_lots" add constraint "ca_promo_event_principal_lots_original_amount_check" CHECK ((original_amount > (0)::numeric));
alter table public."ca_promo_event_principal_lots" add constraint "ca_promo_event_principal_lots_pkey" PRIMARY KEY (id);
create table public."ca_promo_event_realization_slices" ("ledger_id" uuid not null, "grant_id" uuid not null, "amount" numeric not null);
alter table public."ca_promo_event_realization_slices" add constraint "ca_promo_event_realization_slices_amount_check" CHECK ((amount > (0)::numeric));
alter table public."ca_promo_event_realization_slices" add constraint "ca_promo_event_realization_slices_pkey" PRIMARY KEY (ledger_id, grant_id);
create table public."ca_promo_event_realization_receipts" ("ledger_id" uuid not null, "tournament_id" uuid not null, "club_id" uuid not null, "user_id" uuid not null, "amount" numeric not null, "principal" numeric not null);
alter table public."ca_promo_event_realization_receipts" add constraint "ca_promo_event_realization_receipts_amount_check" CHECK ((amount > (0)::numeric));
alter table public."ca_promo_event_realization_receipts" add constraint "ca_promo_event_realization_receipts_check" CHECK (((principal >= (0)::numeric) AND (principal <= amount)));
alter table public."ca_promo_event_realization_receipts" add constraint "ca_promo_event_realization_receipts_pkey" PRIMARY KEY (ledger_id);
create table public."ca_promo_only_policy" ("id" boolean default true not null, "promo_only_min_account_age_days" integer default 14 not null, "promo_only_max_cashout_multiplier" numeric default 10 not null, "promo_only_max_big_blind" numeric default 0.50 not null, "promo_only_payout_day_of_month" integer default 15 not null, "promo_only_profit_inactivity_days" integer default 30 not null, "promo_only_heater_alert_multiplier" numeric default 10 not null, "profit_inactivity_counts_from" timestamp with time zone default now() not null);
alter table public."ca_promo_only_policy" add constraint "ca_promo_only_policy_id_check" CHECK (id);
alter table public."ca_promo_only_policy" add constraint "ca_promo_only_policy_pkey" PRIMARY KEY (id);
alter table public."ca_promo_only_policy" add constraint "ca_promo_only_policy_promo_only_heater_alert_multiplier_check" CHECK ((promo_only_heater_alert_multiplier > (0)::numeric));
alter table public."ca_promo_only_policy" add constraint "ca_promo_only_policy_promo_only_max_big_blind_check" CHECK ((promo_only_max_big_blind >= (0)::numeric));
alter table public."ca_promo_only_policy" add constraint "ca_promo_only_policy_promo_only_max_cashout_multiplier_check" CHECK ((promo_only_max_cashout_multiplier >= (0)::numeric));
alter table public."ca_promo_only_policy" add constraint "ca_promo_only_policy_promo_only_min_account_age_days_check" CHECK ((promo_only_min_account_age_days >= 0));
alter table public."ca_promo_only_policy" add constraint "ca_promo_only_policy_promo_only_payout_day_of_month_check" CHECK (((promo_only_payout_day_of_month >= 1) AND (promo_only_payout_day_of_month <= 28)));
alter table public."ca_promo_only_policy" add constraint "ca_promo_only_policy_promo_only_profit_inactivity_days_check" CHECK ((promo_only_profit_inactivity_days >= 1));
create table public."ca_promo_event_fee_consumption_slices" ("charge_ledger_id" uuid not null, "grant_id" uuid not null, "lot_id" uuid not null, "amount" numeric not null);
alter table public."ca_promo_event_fee_consumption_slices" add constraint "ca_promo_event_fee_consumption_slices_amount_check" CHECK ((amount > (0)::numeric));
alter table public."ca_promo_event_fee_consumption_slices" add constraint "ca_promo_event_fee_consumption_slices_pkey" PRIMARY KEY (charge_ledger_id, grant_id);
create table public."ca_promo_event_fee_source_links" ("fee_source_id" uuid not null, "charge_ledger_id" uuid not null);
alter table public."ca_promo_event_fee_source_links" add constraint "ca_promo_event_fee_source_links_charge_ledger_id_key" UNIQUE (charge_ledger_id);
alter table public."ca_promo_event_fee_source_links" add constraint "ca_promo_event_fee_source_links_pkey" PRIMARY KEY (fee_source_id);
create table public."ca_promo_event_fee_consumption_receipts" ("charge_ledger_id" uuid not null, "entitlement_id" uuid not null, "gross_fee" numeric not null, "original_promo" numeric not null, "charge_amount" numeric not null, "principal" numeric not null, "club_id" uuid not null, "player_id" uuid not null, "earned_at" timestamp with time zone default clock_timestamp() not null);
alter table public."ca_promo_event_fee_consumption_receipts" add constraint "ca_promo_event_fee_consumption_receipts_charge_amount_check" CHECK ((charge_amount > (0)::numeric));
alter table public."ca_promo_event_fee_consumption_receipts" add constraint "ca_promo_event_fee_consumption_receipts_check" CHECK (((principal >= (0)::numeric) AND (principal <= original_promo)));
alter table public."ca_promo_event_fee_consumption_receipts" add constraint "ca_promo_event_fee_consumption_receipts_earned_at_check" CHECK (isfinite(earned_at));
alter table public."ca_promo_event_fee_consumption_receipts" add constraint "ca_promo_event_fee_consumption_receipts_entitlement_id_key" UNIQUE (entitlement_id);
alter table public."ca_promo_event_fee_consumption_receipts" add constraint "ca_promo_event_fee_consumption_receipts_gross_fee_check" CHECK ((gross_fee >= (0)::numeric));
alter table public."ca_promo_event_fee_consumption_receipts" add constraint "ca_promo_event_fee_consumption_receipts_original_promo_check" CHECK ((original_promo >= (0)::numeric));
alter table public."ca_promo_event_fee_consumption_receipts" add constraint "ca_promo_event_fee_consumption_receipts_pkey" PRIMARY KEY (charge_ledger_id);
create table public."ca_promo_free_buy_exhaustions" ("registration_id" uuid not null, "candidate_id" uuid, "terminal_tournament_id" uuid);
alter table public."ca_promo_free_buy_exhaustions" add constraint "ca_promo_free_buy_exhaustions_check" CHECK (((candidate_id IS NOT NULL) OR (terminal_tournament_id IS NOT NULL)));
alter table public."ca_promo_free_buy_exhaustions" add constraint "ca_promo_free_buy_exhaustions_pkey" PRIMARY KEY (registration_id);
create table public."ca_promo_event_entry_loss_receipts" ("candidate_id" uuid not null, "registration_id" uuid not null, "tournament_id" uuid not null, "club_id" uuid not null, "user_id" uuid not null, "table_id" uuid not null, "hand_id" uuid not null, "hand_number" bigint not null, "seat_id" uuid, "seat_joined_at" timestamp with time zone, "operation_ref" text not null, "principal" numeric not null, "charge_ledger_ids" uuid[] not null, "recorded_at" timestamp with time zone default clock_timestamp() not null);
alter table public."ca_promo_event_entry_loss_receipts" add constraint "ca_promo_event_entry_loss_receipts_pkey" PRIMARY KEY (candidate_id);
alter table public."ca_promo_event_entry_loss_receipts" add constraint "ca_promo_event_entry_loss_receipts_principal_check" CHECK ((principal >= (0)::numeric));
create table public."ca_promo_event_entry_loss_slices" ("candidate_id" uuid not null, "lot_id" uuid not null, "grant_id" uuid not null, "charge_ledger_id" uuid, "amount" numeric not null);
alter table public."ca_promo_event_entry_loss_slices" add constraint "ca_promo_event_entry_loss_slices_amount_check" CHECK ((amount > (0)::numeric));
alter table public."ca_promo_event_entry_loss_slices" add constraint "ca_promo_event_entry_loss_slices_pkey" PRIMARY KEY (candidate_id, lot_id);
create table public."ca_promo_free_buy_funding_slices" ("ledger_id" uuid not null, "registration_id" uuid not null, "grant_id" uuid not null, "amount" numeric not null);
alter table public."ca_promo_free_buy_funding_slices" add constraint "ca_promo_free_buy_funding_slices_amount_check" CHECK (((amount > (0)::numeric) AND (amount <= (1)::numeric)));
alter table public."ca_promo_free_buy_funding_slices" add constraint "ca_promo_free_buy_funding_slices_pkey" PRIMARY KEY (ledger_id, registration_id);
create table public."ca_promo_principal_return_receipts" ("id" uuid default gen_random_uuid() not null, "grant_id" uuid not null, "operation_ref" text not null, "holder_club_id" uuid not null, "wallet" text not null, "reason" text not null, "fee_refund_entitlement_id" uuid, "fee_refund_credit_ledger_id" uuid, "fee_refund_charge_ledger_id" uuid, "requested_amount" numeric, "amount" numeric not null, "funded_from_type" text not null, "funded_from_id" uuid not null, "ledger_id" uuid not null, "created_at" timestamp with time zone default clock_timestamp() not null);
alter table public."ca_promo_principal_return_receipts" add constraint "ca_promo_principal_return_rec_grant_id_fee_refund_charge_le_key" UNIQUE (grant_id, fee_refund_charge_ledger_id, reason);
alter table public."ca_promo_principal_return_receipts" add constraint "ca_promo_principal_return_rec_grant_id_fee_refund_entitleme_key" UNIQUE (grant_id, fee_refund_entitlement_id, reason);
alter table public."ca_promo_principal_return_receipts" add constraint "ca_promo_principal_return_receipts_amount_check" CHECK ((amount > (0)::numeric));
alter table public."ca_promo_principal_return_receipts" add constraint "ca_promo_principal_return_receipts_grant_id_operation_ref_key" UNIQUE (grant_id, operation_ref);
alter table public."ca_promo_principal_return_receipts" add constraint "ca_promo_principal_return_receipts_ledger_id_key" UNIQUE (ledger_id);
alter table public."ca_promo_principal_return_receipts" add constraint "ca_promo_principal_return_receipts_pkey" PRIMARY KEY (id);
alter table public."ca_promo_principal_return_receipts" add constraint "ca_promo_principal_return_receipts_reason_check" CHECK ((reason = ANY (ARRAY['expired'::text, 'left_club'::text, 'returned'::text, 'fee_refund'::text, 'loss_refund'::text])));
alter table public."ca_promo_principal_return_receipts" add constraint "ca_promo_principal_return_receipts_wallet_check" CHECK ((wallet = ANY (ARRAY['player_wallet'::text, 'agent_wallet'::text])));
create table public."ca_promo_refund_notices" ("ledger_id" uuid not null, "entitlement_id" uuid, "user_id" uuid not null, "club_id" uuid not null, "tournament_id" uuid not null, "refund_kind" text not null, "refund_amount" numeric not null, "promo_kept_locked" numeric not null, "promo_kept_unlocked" numeric not null, "promo_returned_to_fund" numeric not null, "notification_id" uuid, "created_at" timestamp with time zone default clock_timestamp() not null);
alter table public."ca_promo_refund_notices" add constraint "ca_promo_refund_notices_check" CHECK ((((promo_kept_locked + promo_kept_unlocked) + promo_returned_to_fund) <= refund_amount));
alter table public."ca_promo_refund_notices" add constraint "ca_promo_refund_notices_notification_id_key" UNIQUE (notification_id);
alter table public."ca_promo_refund_notices" add constraint "ca_promo_refund_notices_pkey" PRIMARY KEY (ledger_id);
alter table public."ca_promo_refund_notices" add constraint "ca_promo_refund_notices_promo_kept_locked_check" CHECK (((promo_kept_locked >= (0)::numeric) AND (promo_kept_locked = round(promo_kept_locked, 2))));
alter table public."ca_promo_refund_notices" add constraint "ca_promo_refund_notices_promo_kept_unlocked_check" CHECK (((promo_kept_unlocked >= (0)::numeric) AND (promo_kept_unlocked = round(promo_kept_unlocked, 2))));
alter table public."ca_promo_refund_notices" add constraint "ca_promo_refund_notices_promo_returned_to_fund_check" CHECK (((promo_returned_to_fund >= (0)::numeric) AND (promo_returned_to_fund = round(promo_returned_to_fund, 2))));
alter table public."ca_promo_refund_notices" add constraint "ca_promo_refund_notices_refund_amount_check" CHECK (((refund_amount > (0)::numeric) AND (refund_amount = round(refund_amount, 2))));
alter table public."ca_promo_refund_notices" add constraint "ca_promo_refund_notices_refund_kind_check" CHECK ((refund_kind = ANY (ARRAY['wallet'::text, 'ticket'::text])));
create table public."ca_promo_integrity_event_lots" ("case_id" uuid not null, "charge_ledger_id" uuid not null, "tournament_id" uuid not null, "club_id" uuid not null, "user_id" uuid not null, "original_amount" numeric not null, "remaining" numeric not null);
alter table public."ca_promo_integrity_event_lots" add constraint "ca_promo_integrity_event_lots_check" CHECK (((remaining >= (0)::numeric) AND (remaining <= original_amount)));
alter table public."ca_promo_integrity_event_lots" add constraint "ca_promo_integrity_event_lots_original_amount_check" CHECK ((original_amount > (0)::numeric));
alter table public."ca_promo_integrity_event_lots" add constraint "ca_promo_integrity_event_lots_pkey" PRIMARY KEY (case_id, charge_ledger_id);
create table public."ca_promo_integrity_source_grants" ("hand_id" uuid not null, "grant_id" uuid not null, "club_id" uuid not null, "user_id" uuid not null, "source_kind" text not null, "funded_from_type" text, "funded_from_id" uuid, "principal_before" numeric not null, "amount" numeric not null);
alter table public."ca_promo_integrity_source_grants" add constraint "ca_promo_integrity_source_grants_check" CHECK (((amount > (0)::numeric) AND (amount <= principal_before)));
alter table public."ca_promo_integrity_source_grants" add constraint "ca_promo_integrity_source_grants_pkey" PRIMARY KEY (hand_id, grant_id);
create table public."ca_promo_integrity_cases" ("id" uuid default gen_random_uuid() not null, "hand_id" uuid not null, "source_club_id" uuid not null, "source_user_id" uuid not null, "club_id" uuid not null, "recipient_id" uuid not null, "amount" numeric not null, "evidence" jsonb not null, "created_at" timestamp with time zone default clock_timestamp() not null);
alter table public."ca_promo_integrity_cases" add constraint "ca_promo_integrity_cases_amount_check" CHECK (((amount >= (0)::numeric) AND (amount = round(amount, 2))));
alter table public."ca_promo_integrity_cases" add constraint "ca_promo_integrity_cases_amount_check1" CHECK (((amount)::text <> ALL (ARRAY['NaN'::text, 'Infinity'::text, '-Infinity'::text])));
alter table public."ca_promo_integrity_cases" add constraint "ca_promo_integrity_cases_hand_id_source_club_id_source_user_key" UNIQUE (hand_id, source_club_id, source_user_id, club_id, recipient_id);
alter table public."ca_promo_integrity_cases" add constraint "ca_promo_integrity_cases_pkey" PRIMARY KEY (id);
create table public."ca_promo_integrity_releases" ("case_id" uuid not null, "reviewed_by" uuid not null, "reason" text not null, "released_amount" numeric not null, "reviewed_at" timestamp with time zone default clock_timestamp() not null);
alter table public."ca_promo_integrity_releases" add constraint "ca_promo_integrity_releases_pkey" PRIMARY KEY (case_id);
alter table public."ca_promo_integrity_releases" add constraint "ca_promo_integrity_releases_reason_check" CHECK (((length(btrim(reason)) >= 1) AND (length(btrim(reason)) <= 500)));
alter table public."ca_promo_integrity_releases" add constraint "ca_promo_integrity_releases_released_amount_check" CHECK ((released_amount >= (0)::numeric));
create table public."ca_promo_integrity_funding" ("ledger_id" uuid not null, "principal_before" numeric not null, "principal_moved" numeric not null);
alter table public."ca_promo_integrity_funding" add constraint "ca_promo_integrity_funding_check" CHECK (((principal_before >= principal_moved) AND (principal_moved >= (0)::numeric)));
alter table public."ca_promo_integrity_funding" add constraint "ca_promo_integrity_funding_pkey" PRIMARY KEY (ledger_id);
create table public."ca_promo_integrity_hand_funding" ("hand_id" uuid not null, "club_id" uuid not null, "user_id" uuid not null, "table_id" uuid not null, "contribution" numeric not null, "held_contribution" numeric not null, "principal_before" numeric not null, "principal_lost" numeric not null);
alter table public."ca_promo_integrity_hand_funding" add constraint "ca_promo_integrity_hand_funding_check" CHECK (((held_contribution >= (0)::numeric) AND (held_contribution <= contribution)));
alter table public."ca_promo_integrity_hand_funding" add constraint "ca_promo_integrity_hand_funding_check1" CHECK (((principal_lost >= (0)::numeric) AND (principal_lost <= principal_before)));
alter table public."ca_promo_integrity_hand_funding" add constraint "ca_promo_integrity_hand_funding_contribution_check" CHECK ((contribution >= (0)::numeric));
alter table public."ca_promo_integrity_hand_funding" add constraint "ca_promo_integrity_hand_funding_pkey" PRIMARY KEY (hand_id, club_id, user_id);
alter table public."ca_promo_integrity_hand_funding" add constraint "ca_promo_integrity_hand_funding_principal_before_check" CHECK ((principal_before >= (0)::numeric));
create table public."ca_promo_integrity_hand_receipts" ("hand_id" uuid not null, "request" jsonb not null);
alter table public."ca_promo_integrity_hand_receipts" add constraint "ca_promo_integrity_hand_receipts_pkey" PRIMARY KEY (hand_id);
create table public."ca_promo_integrity_event_receipts" ("ledger_id" uuid not null, "principal" numeric not null);
alter table public."ca_promo_integrity_event_receipts" add constraint "ca_promo_integrity_event_receipts_pkey" PRIMARY KEY (ledger_id);
alter table public."ca_promo_integrity_event_receipts" add constraint "ca_promo_integrity_event_receipts_principal_check" CHECK ((principal >= (0)::numeric));
create table public."ca_promo_integrity_fee_spends" ("charge_ledger_id" uuid not null, "entitlement_id" uuid not null, "gross_fee" numeric not null, "held_fee" numeric not null);
alter table public."ca_promo_integrity_fee_spends" add constraint "ca_promo_integrity_fee_spends_check" CHECK (((held_fee >= (0)::numeric) AND (held_fee <= gross_fee)));
alter table public."ca_promo_integrity_fee_spends" add constraint "ca_promo_integrity_fee_spends_entitlement_id_key" UNIQUE (entitlement_id);
alter table public."ca_promo_integrity_fee_spends" add constraint "ca_promo_integrity_fee_spends_gross_fee_check" CHECK ((gross_fee >= (0)::numeric));
alter table public."ca_promo_integrity_fee_spends" add constraint "ca_promo_integrity_fee_spends_pkey" PRIMARY KEY (charge_ledger_id);
create table public."ca_promo_integrity_fee_slices" ("charge_ledger_id" uuid not null, "case_id" uuid not null, "amount" numeric not null);
alter table public."ca_promo_integrity_fee_slices" add constraint "ca_promo_integrity_fee_slices_amount_check" CHECK ((amount > (0)::numeric));
alter table public."ca_promo_integrity_fee_slices" add constraint "ca_promo_integrity_fee_slices_pkey" PRIMARY KEY (charge_ledger_id, case_id);
create table public."ca_promo_integrity_fee_refunds" ("entitlement_id" uuid not null, "charge_ledger_id" uuid not null, "restored" numeric not null);
alter table public."ca_promo_integrity_fee_refunds" add constraint "ca_promo_integrity_fee_refunds_charge_ledger_id_key" UNIQUE (charge_ledger_id);
alter table public."ca_promo_integrity_fee_refunds" add constraint "ca_promo_integrity_fee_refunds_pkey" PRIMARY KEY (entitlement_id);
alter table public."ca_promo_integrity_fee_refunds" add constraint "ca_promo_integrity_fee_refunds_restored_check" CHECK ((restored >= (0)::numeric));
create table public."ca_promo_integrity_event_loss_slices" ("charge_ledger_id" uuid not null, "case_id" uuid not null, "source_kind" text not null, "source_id" uuid not null, "amount" numeric not null);
alter table public."ca_promo_integrity_event_loss_slices" add constraint "ca_promo_integrity_event_loss_slices_amount_check" CHECK ((amount > (0)::numeric));
alter table public."ca_promo_integrity_event_loss_slices" add constraint "ca_promo_integrity_event_loss_slices_pkey" PRIMARY KEY (charge_ledger_id, case_id);
alter table public."ca_promo_integrity_event_loss_slices" add constraint "ca_promo_integrity_event_loss_slices_source_kind_check" CHECK ((source_kind = ANY (ARRAY['busted'::text, 'terminal'::text])));
create table public."ca_promo_integrity_custody" ("case_id" uuid not null, "club_id" uuid not null, "user_id" uuid not null, "kind" text not null, "entity_id" uuid not null, "amount" numeric not null);
alter table public."ca_promo_integrity_custody" add constraint "ca_promo_integrity_custody_amount_check" CHECK (((amount >= (0)::numeric) AND (amount = round(amount, 2))));
alter table public."ca_promo_integrity_custody" add constraint "ca_promo_integrity_custody_amount_check1" CHECK (((amount)::text <> ALL (ARRAY['NaN'::text, 'Infinity'::text, '-Infinity'::text])));
alter table public."ca_promo_integrity_custody" add constraint "ca_promo_integrity_custody_kind_check" CHECK ((kind = ANY (ARRAY['player_wallet'::text, 'agent_wallet'::text, 'table_stack'::text, 'pending_addon'::text, 'event'::text, 'ticket'::text])));
alter table public."ca_promo_integrity_custody" add constraint "ca_promo_integrity_custody_pkey" PRIMARY KEY (case_id, club_id, user_id, kind, entity_id);
create table public."ca_promo_notice_milestones" ("grant_id" uuid not null, "milestone" text not null, "notification_id" uuid, "principal_amount" numeric not null, "fee_progress" numeric not null, "fee_target" numeric not null, "created_at" timestamp with time zone default clock_timestamp() not null);
alter table public."ca_promo_notice_milestones" add constraint "ca_promo_notice_milestones_fee_progress_check" CHECK ((fee_progress >= (0)::numeric));
alter table public."ca_promo_notice_milestones" add constraint "ca_promo_notice_milestones_fee_target_check" CHECK ((fee_target > (0)::numeric));
alter table public."ca_promo_notice_milestones" add constraint "ca_promo_notice_milestones_milestone_check" CHECK ((milestone = ANY (ARRAY['received'::text, 'half'::text, 'near'::text, 'unlocked'::text, 'manual_release'::text, 'profit_unlocked'::text, 'support_override'::text])));
alter table public."ca_promo_notice_milestones" add constraint "ca_promo_notice_milestones_notification_id_key" UNIQUE (notification_id);
alter table public."ca_promo_notice_milestones" add constraint "ca_promo_notice_milestones_pkey" PRIMARY KEY (grant_id, milestone);
alter table public."ca_promo_notice_milestones" add constraint "ca_promo_notice_milestones_principal_amount_check" CHECK ((principal_amount >= (0)::numeric));
create table public."ca_promo_profit_overrides" ("grant_id" uuid not null, "reviewed_by" uuid not null, "reason" text not null, "overridden_at" timestamp with time zone default clock_timestamp() not null);
alter table public."ca_promo_profit_overrides" add constraint "ca_promo_profit_overrides_pkey" PRIMARY KEY (grant_id);
alter table public."ca_promo_profit_overrides" add constraint "ca_promo_profit_overrides_reason_check" CHECK (((length(btrim(reason)) >= 1) AND (length(btrim(reason)) <= 500)));
create table public."ca_promo_profit_fee_phases" ("id" uuid default gen_random_uuid() not null, "grant_id" uuid not null, "source_kind" text not null, "source_id" uuid not null, "activated_at" timestamp with time zone default clock_timestamp() not null, "closed_at" timestamp with time zone);
alter table public."ca_promo_profit_fee_phases" add constraint "ca_promo_profit_fee_phases_check" CHECK (((closed_at IS NULL) OR (closed_at >= activated_at)));
alter table public."ca_promo_profit_fee_phases" add constraint "ca_promo_profit_fee_phases_grant_id_source_kind_source_id_key" UNIQUE (grant_id, source_kind, source_id);
alter table public."ca_promo_profit_fee_phases" add constraint "ca_promo_profit_fee_phases_pkey" PRIMARY KEY (id);
alter table public."ca_promo_profit_fee_phases" add constraint "ca_promo_profit_fee_phases_source_kind_check" CHECK ((source_kind = ANY (ARRAY['gift'::text, 'cash_win'::text, 'tournament_win'::text, 'bbj'::text, 'stake_refund'::text])));
create table public."ca_promo_profit_integrity_overlap" ("grant_id" uuid not null, "case_id" uuid not null, "club_id" uuid not null, "user_id" uuid not null, "kind" text not null, "entity_id" uuid not null, "amount" numeric not null);
alter table public."ca_promo_profit_integrity_overlap" add constraint "ca_promo_profit_integrity_overlap_amount_check" CHECK (((amount >= (0)::numeric) AND (amount = round(amount, 2)) AND ((amount)::text <> ALL (ARRAY['NaN'::text, 'Infinity'::text, '-Infinity'::text]))));
alter table public."ca_promo_profit_integrity_overlap" add constraint "ca_promo_profit_integrity_overlap_pkey" PRIMARY KEY (grant_id, case_id, club_id, user_id, kind, entity_id);
create table public."ca_promo_profit_gates" ("grant_id" uuid not null, "unlocked_at" timestamp with time zone);
alter table public."ca_promo_profit_gates" add constraint "ca_promo_profit_gates_pkey" PRIMARY KEY (grant_id);
create table public."ca_promo_profit_custody" ("grant_id" uuid not null, "club_id" uuid not null, "user_id" uuid not null, "kind" text not null, "entity_id" uuid not null, "amount" numeric not null);
alter table public."ca_promo_profit_custody" add constraint "ca_promo_profit_custody_amount_check" CHECK (((amount >= (0)::numeric) AND (amount = round(amount, 2)) AND ((amount)::text <> ALL (ARRAY['NaN'::text, 'Infinity'::text, '-Infinity'::text]))));
alter table public."ca_promo_profit_custody" add constraint "ca_promo_profit_custody_kind_check" CHECK ((kind = ANY (ARRAY['player_wallet'::text, 'agent_wallet'::text, 'table_stack'::text, 'pending_addon'::text, 'event'::text, 'ticket'::text])));
alter table public."ca_promo_profit_custody" add constraint "ca_promo_profit_custody_pkey" PRIMARY KEY (grant_id, club_id, user_id, kind, entity_id);
create table public."ca_promo_profit_cash_investment" ("hand_id" uuid not null, "grant_id" uuid not null, "club_id" uuid not null, "user_id" uuid not null, "table_id" uuid not null, "phase_id" uuid not null, "principal_contribution" numeric not null, "profit_contribution" numeric not null, "eligible_contribution" numeric not null, "total_contribution" numeric not null);
alter table public."ca_promo_profit_cash_investment" add constraint "ca_promo_profit_cash_investment_check" CHECK (((eligible_contribution = (principal_contribution + profit_contribution)) AND (eligible_contribution <= total_contribution)));
alter table public."ca_promo_profit_cash_investment" add constraint "ca_promo_profit_cash_investment_eligible_contribution_check" CHECK ((eligible_contribution > (0)::numeric));
alter table public."ca_promo_profit_cash_investment" add constraint "ca_promo_profit_cash_investment_pkey" PRIMARY KEY (hand_id, grant_id);
alter table public."ca_promo_profit_cash_investment" add constraint "ca_promo_profit_cash_investment_principal_contribution_check" CHECK ((principal_contribution >= (0)::numeric));
alter table public."ca_promo_profit_cash_investment" add constraint "ca_promo_profit_cash_investment_profit_contribution_check" CHECK ((profit_contribution >= (0)::numeric));
create table public."ca_promo_profit_cash_positions" ("hand_id" uuid not null, "club_id" uuid not null, "user_id" uuid not null, "table_id" uuid not null, "stack_before" numeric not null, "stack_after" numeric not null, "contribution" numeric not null, "principal_before" numeric not null, "profit_before" numeric not null, "review_before" numeric not null, "overlap_before" numeric not null, "review_positions" jsonb not null, "profit_positions" jsonb not null, "overlap_positions" jsonb not null);
alter table public."ca_promo_profit_cash_positions" add constraint "ca_promo_profit_cash_positions_check" CHECK (((stack_before >= (0)::numeric) AND (stack_after >= (0)::numeric) AND (contribution >= (0)::numeric) AND (principal_before >= (0)::numeric) AND (profit_before >= (0)::numeric) AND (review_before >= overlap_before) AND (overlap_before >= (0)::numeric) AND (overlap_before <= profit_before)));
alter table public."ca_promo_profit_cash_positions" add constraint "ca_promo_profit_cash_positions_check1" CHECK (((((principal_before + profit_before) + review_before) - overlap_before) <= stack_before));
alter table public."ca_promo_profit_cash_positions" add constraint "ca_promo_profit_cash_positions_pkey" PRIMARY KEY (hand_id, club_id, user_id);
create table public."ca_promo_profit_realization_receipts" ("source_kind" text not null, "source_id" uuid not null, "grant_id" uuid not null, "club_id" uuid not null, "user_id" uuid not null, "kind" text not null, "entity_id" uuid not null, "amount" numeric not null, "restricted" numeric not null, "phase_id" uuid, "recorded_at" timestamp with time zone default clock_timestamp() not null);
alter table public."ca_promo_profit_realization_receipts" add constraint "ca_promo_profit_realization_receipts_amount_check" CHECK (((amount)::text <> ALL (ARRAY['NaN'::text, 'Infinity'::text, '-Infinity'::text])));
alter table public."ca_promo_profit_realization_receipts" add constraint "ca_promo_profit_realization_receipts_check" CHECK (((amount >= (0)::numeric) AND (restricted >= (0)::numeric) AND (restricted <= amount) AND (amount = round(amount, 2)) AND (restricted = round(restricted, 2))));
alter table public."ca_promo_profit_realization_receipts" add constraint "ca_promo_profit_realization_receipts_pkey" PRIMARY KEY (source_kind, source_id, grant_id);
alter table public."ca_promo_profit_realization_receipts" add constraint "ca_promo_profit_realization_receipts_source_kind_check" CHECK ((source_kind = ANY (ARRAY['cash_win'::text, 'tournament_win'::text, 'bbj'::text, 'stake_refund'::text])));
create table public."ca_promo_profit_cash_results" ("hand_id" uuid not null, "recognized_at" timestamp with time zone default clock_timestamp() not null, "completed_at" timestamp with time zone);
alter table public."ca_promo_profit_cash_results" add constraint "ca_promo_profit_cash_results_pkey" PRIMARY KEY (hand_id);
create table public."ca_promo_profit_cash_intersections" ("hand_id" uuid not null, "case_id" uuid not null, "grant_id" uuid not null, "amount" numeric not null);
alter table public."ca_promo_profit_cash_intersections" add constraint "ca_promo_profit_cash_intersections_amount_check" CHECK (((amount >= (0)::numeric) AND (amount = round(amount, 2))));
alter table public."ca_promo_profit_cash_intersections" add constraint "ca_promo_profit_cash_intersections_pkey" PRIMARY KEY (hand_id, case_id, grant_id);
create table public."ca_promo_profit_cash_loss_slices" ("hand_id" uuid not null, "grant_id" uuid not null, "phase_id" uuid not null, "club_id" uuid not null, "user_id" uuid not null, "table_id" uuid not null, "profit_before" numeric not null, "overlap_before" numeric not null, "profit_lost" numeric not null, "overlap_lost" numeric not null);
alter table public."ca_promo_profit_cash_loss_slices" add constraint "ca_promo_profit_cash_loss_slices_check" CHECK (((profit_before >= overlap_before) AND (overlap_before >= (0)::numeric) AND (profit_lost >= overlap_lost) AND (overlap_lost >= (0)::numeric) AND (profit_lost <= profit_before)));
alter table public."ca_promo_profit_cash_loss_slices" add constraint "ca_promo_profit_cash_loss_slices_pkey" PRIMARY KEY (hand_id, grant_id);
create table public."ca_promo_profit_entry_fee_spends" ("charge_ledger_id" uuid not null, "entitlement_id" uuid not null, "gross_fee" numeric not null, "profit_fee" numeric not null, "overlap_fee" numeric not null);
alter table public."ca_promo_profit_entry_fee_spends" add constraint "ca_promo_profit_entry_fee_spends_check" CHECK (((overlap_fee >= (0)::numeric) AND (overlap_fee <= profit_fee)));
alter table public."ca_promo_profit_entry_fee_spends" add constraint "ca_promo_profit_entry_fee_spends_entitlement_id_key" UNIQUE (entitlement_id);
alter table public."ca_promo_profit_entry_fee_spends" add constraint "ca_promo_profit_entry_fee_spends_pkey" PRIMARY KEY (charge_ledger_id);
alter table public."ca_promo_profit_entry_fee_spends" add constraint "ca_promo_profit_entry_fee_spends_profit_fee_check" CHECK ((profit_fee >= (0)::numeric));
create table public."ca_promo_profit_event_lots" ("grant_id" uuid not null, "charge_ledger_id" uuid not null, "tournament_id" uuid not null, "club_id" uuid not null, "user_id" uuid not null, "original_amount" numeric not null, "remaining" numeric not null);
alter table public."ca_promo_profit_event_lots" add constraint "ca_promo_profit_event_lots_check" CHECK (((remaining >= (0)::numeric) AND (remaining <= original_amount)));
alter table public."ca_promo_profit_event_lots" add constraint "ca_promo_profit_event_lots_original_amount_check" CHECK ((original_amount >= (0)::numeric));
alter table public."ca_promo_profit_event_lots" add constraint "ca_promo_profit_event_lots_pkey" PRIMARY KEY (grant_id, charge_ledger_id);
create table public."ca_promo_profit_event_overlap_lots" ("charge_ledger_id" uuid not null, "grant_id" uuid not null, "case_id" uuid not null, "original_amount" numeric not null, "remaining" numeric not null);
alter table public."ca_promo_profit_event_overlap_lots" add constraint "ca_promo_profit_event_overlap_lots_check" CHECK (((remaining >= (0)::numeric) AND (remaining <= original_amount)));
alter table public."ca_promo_profit_event_overlap_lots" add constraint "ca_promo_profit_event_overlap_lots_original_amount_check" CHECK ((original_amount >= (0)::numeric));
alter table public."ca_promo_profit_event_overlap_lots" add constraint "ca_promo_profit_event_overlap_lots_pkey" PRIMARY KEY (charge_ledger_id, grant_id, case_id);
create table public."ca_promo_profit_event_charge_receipts" ("charge_ledger_id" uuid not null, "club_id" uuid not null, "user_id" uuid not null, "original_profit" numeric not null, "original_overlap" numeric not null);
alter table public."ca_promo_profit_event_charge_receipts" add constraint "ca_promo_profit_event_charge_receipts_check" CHECK (((original_profit >= original_overlap) AND (original_overlap >= (0)::numeric)));
alter table public."ca_promo_profit_event_charge_receipts" add constraint "ca_promo_profit_event_charge_receipts_pkey" PRIMARY KEY (charge_ledger_id);
create table public."ca_promo_profit_entry_fee_slices" ("charge_ledger_id" uuid not null, "grant_id" uuid not null, "amount" numeric not null);
alter table public."ca_promo_profit_entry_fee_slices" add constraint "ca_promo_profit_entry_fee_slices_amount_check" CHECK ((amount > (0)::numeric));
alter table public."ca_promo_profit_entry_fee_slices" add constraint "ca_promo_profit_entry_fee_slices_pkey" PRIMARY KEY (charge_ledger_id, grant_id);
create table public."ca_promo_profit_entry_fee_overlap_slices" ("charge_ledger_id" uuid not null, "grant_id" uuid not null, "case_id" uuid not null, "amount" numeric not null);
alter table public."ca_promo_profit_entry_fee_overlap_slices" add constraint "ca_promo_profit_entry_fee_overlap_slices_amount_check" CHECK ((amount > (0)::numeric));
alter table public."ca_promo_profit_entry_fee_overlap_slices" add constraint "ca_promo_profit_entry_fee_overlap_slices_pkey" PRIMARY KEY (charge_ledger_id, grant_id, case_id);
create table public."ca_promo_profit_entry_loss_slices" ("candidate_id" uuid not null, "charge_ledger_id" uuid not null, "grant_id" uuid not null, "amount" numeric not null);
alter table public."ca_promo_profit_entry_loss_slices" add constraint "ca_promo_profit_entry_loss_slices_amount_check" CHECK ((amount > (0)::numeric));
alter table public."ca_promo_profit_entry_loss_slices" add constraint "ca_promo_profit_entry_loss_slices_pkey" PRIMARY KEY (candidate_id, charge_ledger_id, grant_id);
create table public."ca_promo_profit_entry_loss_overlap_slices" ("candidate_id" uuid not null, "charge_ledger_id" uuid not null, "grant_id" uuid not null, "case_id" uuid not null, "amount" numeric not null);
alter table public."ca_promo_profit_entry_loss_overlap_slices" add constraint "ca_promo_profit_entry_loss_overlap_slices_amount_check" CHECK ((amount > (0)::numeric));
alter table public."ca_promo_profit_entry_loss_overlap_slices" add constraint "ca_promo_profit_entry_loss_overlap_slices_pkey" PRIMARY KEY (candidate_id, charge_ledger_id, grant_id, case_id);
create table public."ca_promo_profit_entry_fee_refunds" ("entitlement_id" uuid not null, "charge_ledger_id" uuid not null, "amount" numeric not null);
alter table public."ca_promo_profit_entry_fee_refunds" add constraint "ca_promo_profit_entry_fee_refunds_amount_check" CHECK ((amount >= (0)::numeric));
alter table public."ca_promo_profit_entry_fee_refunds" add constraint "ca_promo_profit_entry_fee_refunds_charge_ledger_id_key" UNIQUE (charge_ledger_id);
alter table public."ca_promo_profit_entry_fee_refunds" add constraint "ca_promo_profit_entry_fee_refunds_pkey" PRIMARY KEY (entitlement_id);
create table public."ca_promo_profit_ticket_fee_returns" ("entitlement_id" uuid not null, "ledger_id" uuid not null, "charge_ledger_id" uuid not null, "fee" numeric not null);
alter table public."ca_promo_profit_ticket_fee_returns" add constraint "ca_promo_profit_ticket_fee_returns_fee_check" CHECK (((fee >= (0)::numeric) AND (fee = round(fee, 2))));
alter table public."ca_promo_profit_ticket_fee_returns" add constraint "ca_promo_profit_ticket_fee_returns_ledger_id_key" UNIQUE (ledger_id);
alter table public."ca_promo_profit_ticket_fee_returns" add constraint "ca_promo_profit_ticket_fee_returns_pkey" PRIMARY KEY (entitlement_id);
create table public."ca_promo_profit_funding_sources" ("ledger_id" uuid not null, "source_club_id" uuid not null, "user_id" uuid not null, "source_kind" text not null, "source_entity_id" uuid not null, "destination_kind" text not null, "destination_id" uuid not null, "destination_club_id" uuid not null, "source_balance_before" numeric not null, "amount" numeric not null, "covered_amount" numeric not null, "principal_before" numeric not null, "profit_before" numeric not null, "integrity_before" numeric not null, "overlap_before" numeric not null, "source_lots" jsonb not null);
alter table public."ca_promo_profit_funding_sources" add constraint "ca_promo_profit_funding_sources_pkey" PRIMARY KEY (ledger_id);
alter table public."ca_promo_profit_funding_sources" add constraint "ca_promo_profit_funding_sources_source_lots_check" CHECK ((jsonb_typeof(source_lots) = 'array'::text));
create table public."ca_promo_profit_funding_lots" ("ledger_id" uuid not null, "grant_id" uuid not null, "profit_before" numeric not null, "overlap_before" numeric not null, "profit_moved" numeric not null, "overlap_moved" numeric not null);
alter table public."ca_promo_profit_funding_lots" add constraint "ca_promo_profit_funding_lots_check" CHECK (((profit_before >= overlap_before) AND (overlap_before >= overlap_moved) AND (overlap_moved >= (0)::numeric) AND (profit_before >= profit_moved) AND (profit_moved >= overlap_moved)));
alter table public."ca_promo_profit_funding_lots" add constraint "ca_promo_profit_funding_lots_pkey" PRIMARY KEY (ledger_id, grant_id);
create table public."ca_promo_profit_pending_sources" ("pending_addon_id" uuid not null, "funding_receipt_id" uuid not null, "source_club_id" uuid not null, "user_id" uuid not null, "amount" numeric not null, "applied" numeric not null, "refunded" numeric not null, "applied_occupancy_id" uuid, "destination_id" uuid, "principal_before" numeric not null, "profit_before" numeric not null, "integrity_before" numeric not null, "overlap_before" numeric not null, "source_lots" jsonb not null);
alter table public."ca_promo_profit_pending_sources" add constraint "ca_promo_profit_pending_sources_check" CHECK (((applied + refunded) = amount));
alter table public."ca_promo_profit_pending_sources" add constraint "ca_promo_profit_pending_sources_pkey" PRIMARY KEY (pending_addon_id);
alter table public."ca_promo_profit_pending_sources" add constraint "ca_promo_profit_pending_sources_source_lots_check" CHECK ((jsonb_typeof(source_lots) = 'array'::text));
create table public."ca_promo_profit_pending_lots" ("pending_addon_id" uuid not null, "grant_id" uuid not null, "profit_before" numeric not null, "overlap_before" numeric not null, "profit_applied" numeric not null, "profit_refunded" numeric not null, "overlap_applied" numeric not null, "overlap_refunded" numeric not null);
alter table public."ca_promo_profit_pending_lots" add constraint "ca_promo_profit_pending_lots_check" CHECK ((((profit_applied + profit_refunded) = profit_before) AND ((overlap_applied + overlap_refunded) = overlap_before) AND (profit_applied >= overlap_applied) AND (profit_refunded >= overlap_refunded) AND (overlap_applied >= (0)::numeric) AND (overlap_refunded >= (0)::numeric)));
alter table public."ca_promo_profit_pending_lots" add constraint "ca_promo_profit_pending_lots_pkey" PRIMARY KEY (pending_addon_id, grant_id);
create table public."ca_promo_profit_event_generations" ("id" uuid not null, "registration_id" uuid not null, "tournament_id" uuid not null, "user_id" uuid not null, "earning_club_id" uuid not null, "candidate_id" uuid, "prior_generation_id" uuid, "operation_ref" text not null, "created_at" timestamp with time zone default clock_timestamp() not null);
alter table public."ca_promo_profit_event_generations" add constraint "ca_promo_profit_event_generat_registration_id_operation_ref_key" UNIQUE (registration_id, operation_ref);
alter table public."ca_promo_profit_event_generations" add constraint "ca_promo_profit_event_generations_candidate_id_key" UNIQUE (candidate_id);
alter table public."ca_promo_profit_event_generations" add constraint "ca_promo_profit_event_generations_pkey" PRIMARY KEY (id);
create table public."ca_promo_profit_earning_source_slices" ("source_id" uuid not null, "earning_receipt_id" uuid not null, "amount" numeric not null, "charge_ledger_ids" uuid[] not null, "generation_id" uuid);
alter table public."ca_promo_profit_earning_source_slices" add constraint "ca_promo_profit_earning_source_slices_amount_check" CHECK (((amount > (0)::numeric) AND (amount = round(amount, 2)) AND ((amount)::text <> ALL (ARRAY['NaN'::text, 'Infinity'::text, '-Infinity'::text]))));
alter table public."ca_promo_profit_earning_source_slices" add constraint "ca_promo_profit_earning_source_slices_pkey" PRIMARY KEY (source_id, earning_receipt_id);
create table public."ca_promo_profit_generation_heads" ("registration_id" uuid not null, "generation_id" uuid not null);
alter table public."ca_promo_profit_generation_heads" add constraint "ca_promo_profit_generation_heads_pkey" PRIMARY KEY (registration_id);
create table public."ca_promo_profit_charge_generations" ("charge_ledger_id" uuid not null, "registration_id" uuid not null, "generation_id" uuid not null, "recorded_at" timestamp with time zone default clock_timestamp() not null);
alter table public."ca_promo_profit_charge_generations" add constraint "ca_promo_profit_charge_generations_pkey" PRIMARY KEY (charge_ledger_id, registration_id);
create table public."ca_promo_profit_event_integrity_overlap_returns" ("ledger_id" uuid not null, "earning_receipt_id" uuid not null, "grant_id" uuid not null, "case_id" uuid not null, "charge_ledger_id" uuid not null, "amount" numeric not null);
alter table public."ca_promo_profit_event_integrity_overlap_returns" add constraint "ca_promo_profit_event_integrity_overlap_returns_amount_check" CHECK (((amount > (0)::numeric) AND (amount = round(amount, 2))));
alter table public."ca_promo_profit_event_integrity_overlap_returns" add constraint "ca_promo_profit_event_integrity_overlap_returns_pkey" PRIMARY KEY (ledger_id, earning_receipt_id, grant_id, case_id, charge_ledger_id);
create table public."ca_promo_profit_tournament_hand_clocks" ("hand_id" uuid not null, "table_id" uuid not null, "tournament_id" uuid not null, "hand_number" bigint not null, "earned_at" timestamp with time zone not null, "participant_ids" uuid[] not null, "participant_scope" jsonb not null);
alter table public."ca_promo_profit_tournament_hand_clocks" add constraint "ca_promo_profit_tournament_hand_clocks_pkey" PRIMARY KEY (hand_id);
create table public."ca_promo_profit_event_winnings_returns" ("ledger_id" uuid not null, "earning_receipt_id" uuid not null, "grant_id" uuid not null, "charge_ledger_id" uuid not null, "source_club_id" uuid not null, "amount" numeric not null);
alter table public."ca_promo_profit_event_winnings_returns" add constraint "ca_promo_profit_event_winnings_returns_amount_check" CHECK (((amount > (0)::numeric) AND (amount = round(amount, 2))));
alter table public."ca_promo_profit_event_winnings_returns" add constraint "ca_promo_profit_event_winnings_returns_pkey" PRIMARY KEY (ledger_id, earning_receipt_id, grant_id, charge_ledger_id);
create table public."ca_promo_profit_tournament_hand_sources" ("hand_id" uuid not null, "user_id" uuid not null, "earning_club_id" uuid not null, "generation_id" uuid not null, "charge_ledger_ids" uuid[] not null);
alter table public."ca_promo_profit_tournament_hand_sources" add constraint "ca_promo_profit_tournament_hand_sources_pkey" PRIMARY KEY (hand_id, user_id);
create table public."ca_promo_profit_obligation_earnings" ("id" uuid default gen_random_uuid() not null, "operation_ref" text, "obligation_id" uuid, "tournament_id" uuid not null, "user_id" uuid not null, "earning_club_id" uuid not null, "generation_id" uuid, "charge_ledger_ids" uuid[] not null, "amount_from" numeric not null, "amount_to" numeric not null, "source_kind" text not null, "source_bounty_obligation_id" uuid, "earned_at" timestamp with time zone not null);
alter table public."ca_promo_profit_obligation_earnings" add constraint "ca_promo_profit_obligation_earnin_obligation_id_amount_from_key" UNIQUE (obligation_id, amount_from);
alter table public."ca_promo_profit_obligation_earnings" add constraint "ca_promo_profit_obligation_earnings_check" CHECK (((amount_from >= (0)::numeric) AND (amount_to > amount_from) AND (amount_from = round(amount_from, 2)) AND (amount_to = round(amount_to, 2)) AND ((amount_from)::text <> ALL (ARRAY['NaN'::text, 'Infinity'::text, '-Infinity'::text])) AND ((amount_to)::text <> ALL (ARRAY['NaN'::text, 'Infinity'::text, '-Infinity'::text]))));
alter table public."ca_promo_profit_obligation_earnings" add constraint "ca_promo_profit_obligation_earnings_obligation_id_amount_to_key" UNIQUE (obligation_id, amount_to);
alter table public."ca_promo_profit_obligation_earnings" add constraint "ca_promo_profit_obligation_earnings_operation_ref_key" UNIQUE (operation_ref);
alter table public."ca_promo_profit_obligation_earnings" add constraint "ca_promo_profit_obligation_earnings_pkey" PRIMARY KEY (id);
create table public."ca_promo_profit_event_winnings_receipts" ("ledger_id" uuid not null, "source_id" uuid, "user_id" uuid not null, "club_id" uuid not null, "destination_kind" text not null, "destination_id" uuid not null, "returned" numeric not null, "new_winnings" numeric not null);
alter table public."ca_promo_profit_event_winnings_receipts" add constraint "ca_promo_profit_event_winnings_receipts_check" CHECK (((returned >= (0)::numeric) AND (new_winnings >= (0)::numeric)));
alter table public."ca_promo_profit_event_winnings_receipts" add constraint "ca_promo_profit_event_winnings_receipts_pkey" PRIMARY KEY (ledger_id);
create table public."ca_promo_profit_earning_sources" ("source_id" uuid default gen_random_uuid() not null, "operation_ref" text not null, "tournament_id" uuid not null, "user_id" uuid not null, "earning_club_id" uuid not null, "generation_id" uuid, "charge_ledger_ids" uuid[] not null, "amount" numeric not null, "source_kind" text not null, "source_obligation_id" uuid, "earned_at" timestamp with time zone not null);
alter table public."ca_promo_profit_earning_sources" add constraint "ca_promo_profit_earning_sources_amount_check" CHECK (((amount > (0)::numeric) AND (amount = round(amount, 2)) AND ((amount)::text <> ALL (ARRAY['NaN'::text, 'Infinity'::text, '-Infinity'::text]))));
alter table public."ca_promo_profit_earning_sources" add constraint "ca_promo_profit_earning_sources_operation_ref_key" UNIQUE (operation_ref);
alter table public."ca_promo_profit_earning_sources" add constraint "ca_promo_profit_earning_sources_pkey" PRIMARY KEY (source_id);
create table public."ca_promo_profit_earning_credit_links" ("ledger_id" uuid not null, "source_id" uuid not null);
alter table public."ca_promo_profit_earning_credit_links" add constraint "ca_promo_profit_earning_credit_links_pkey" PRIMARY KEY (ledger_id);
alter table public."ca_promo_profit_earning_credit_links" add constraint "ca_promo_profit_earning_credit_links_source_id_key" UNIQUE (source_id);
create table public."ca_promo_freeroll_payout_receipts" ("ledger_id" uuid not null, "grant_id" uuid not null, "tournament_id" uuid not null, "club_id" uuid not null, "user_id" uuid not null, "amount" numeric not null, "created_at" timestamp with time zone default clock_timestamp() not null);
alter table public."ca_promo_freeroll_payout_receipts" add constraint "ca_promo_freeroll_payout_receipts_amount_check" CHECK (((amount > (0)::numeric) AND (amount = round(amount, 2)) AND ((amount)::text <> ALL (ARRAY['NaN'::text, 'Infinity'::text, '-Infinity'::text]))));
alter table public."ca_promo_freeroll_payout_receipts" add constraint "ca_promo_freeroll_payout_receipts_pkey" PRIMARY KEY (ledger_id);
create table public."profiles" ("id" uuid, "full_name" text, "display_name" text, "first_name" text, "last_name" text, "username" text, "email" text, "phone" text, "bio" text, "city" text, "state" text, "alias" text, "avatar_url" text, "role" text, "status" text, "is_vip" boolean, "is_horse" boolean, "is_admin" boolean, "is_online" boolean, "player_number" text, "diamonds" bigint, "diamond_balance" bigint, "diamond_multiplier" numeric(3,2), "level" integer, "tier" text, "skill_tier" text, "login_streak" integer, "streak_days" integer, "settings" jsonb, "preferences" jsonb, "social_page_id" uuid, "favorite_venue" uuid, "home_poker_club" uuid, "referred_by" uuid, "friends_count" integer, "hendon_total_cashes" integer, "hendon_total_earnings" numeric, "email_verified" boolean, "phone_verified" boolean, "onboarding_complete" boolean, "last_login" timestamp with time zone, "last_login_date" date, "last_seen" timestamp with time zone, "created_at" timestamp with time zone, "updated_at" timestamp with time zone, "training_view_mode" text, "last_trivia_date" date, "trivia_streak" integer, "trivia_high_score" integer, "total_hands_played" integer, "notification_token" text, "referral_code" text, "horse_status" character varying, "horse_profile" jsonb, "sounds_enabled" boolean, "vibrations_enabled" boolean, "show_stack_bb" boolean, "birth_year" integer, "favorite_hand_type" text, "card_back_preference" text, "country" text, "website" text, "twitter" text, "instagram" text, "hendon_url" text, "favorite_game" text, "favorite_hand" text, "home_casino" text, "cover_photo_url" text, "favorite_hand_plo" text, "app_settings" jsonb, "display_name_preference" text, "cover_photo_position" text, "tiktok" text, "telegram" text, "birthday" date, "hendon_biggest_cash" numeric, "use_real_name" boolean, "streak_count" integer, "access_tier" text, "vip_tier" text, "vip_expires_at" timestamp with time zone, "last_active" timestamp with time zone, "poker_near_me_preferences" jsonb, "can_review" boolean, "deleted_reviews_count" integer, "kyc_status" text, "kyc_provider" text, "kyc_inquiry_id" text, "kyc_completed_at" timestamp with time zone, "kyc_rejection_reason" text, "age_verified" boolean, "age_verified_at" timestamp with time zone, "jurisdiction_country" text, "mfa_required" boolean, "hub_preferences" jsonb, "friend_preferences" jsonb, "store_preferences" jsonb, "messenger_preferences" jsonb, "reels_preferences" jsonb, "over_18_attested_at" timestamp with time zone, "jurisdiction_region" text, "jurisdiction_acknowledged_at" timestamp with time zone, "home_games_onboarded_at" timestamp with time zone, "social_profile_completed" boolean, "is_farming_flagged" boolean, "stripe_customer_id" text, "club_arena_tos_accepted_at" timestamp with time zone, "bankroll_preferences" jsonb, "memory_games_preferences" jsonb, "news_preferences" jsonb, "video_library_preferences" jsonb, "memory_elo" integer, "arena_avatar_url" text, "equipped_frame" text, "equipped_aura" text, "use_avatar_as_profile_pic" boolean, "status_text" text, "player_tags" text[], "vip_lifetime_card_purchase_id" uuid, "lifetime_vip_since" timestamp with time zone, "trivia_preferences" jsonb, "trivia_preferences_revision" bigint, "vip_gift_id" uuid, "club_arena_tos_revision" text);
alter table public."profiles" add PRIMARY KEY (id);
create table public."ca_promo_expiry_reminders" ("grant_id" uuid not null, "window_kind" text not null, "notification_id" uuid, "sent_at" timestamp with time zone default clock_timestamp() not null);
alter table public."ca_promo_expiry_reminders" add constraint "ca_promo_expiry_reminders_notification_id_key" UNIQUE (notification_id);
alter table public."ca_promo_expiry_reminders" add constraint "ca_promo_expiry_reminders_pkey" PRIMARY KEY (grant_id, window_kind);
alter table public."ca_promo_expiry_reminders" add constraint "ca_promo_expiry_reminders_window_kind_check" CHECK ((window_kind = ANY (ARRAY['7d'::text, '24h'::text])));
create table public."ca_promo_fee_state_cache" ("club_id" uuid not null, "user_id" uuid not null, "computed_at" timestamp with time zone not null, "valid_until" timestamp with time zone not null, "signature" text not null, "state" jsonb not null);
alter table public."ca_promo_fee_state_cache" add constraint "ca_promo_fee_state_cache_pkey" PRIMARY KEY (club_id, user_id);
create table public."ca_promo_leak_audit_runs" ("id" uuid default gen_random_uuid() not null, "checked_at" timestamp with time zone default clock_timestamp() not null, "window_since" timestamp with time zone not null, "leak_count" integer not null, "total_leak_amount" numeric not null, "status" text not null, "sample" jsonb default '[]'::jsonb not null);
alter table public."ca_promo_leak_audit_runs" add constraint "ca_promo_leak_audit_runs_leak_count_check" CHECK ((leak_count >= 0));
alter table public."ca_promo_leak_audit_runs" add constraint "ca_promo_leak_audit_runs_pkey" PRIMARY KEY (id);
alter table public."ca_promo_leak_audit_runs" add constraint "ca_promo_leak_audit_runs_status_check" CHECK ((status = ANY (ARRAY['ok'::text, 'alert'::text])));
alter table public."ca_promo_leak_audit_runs" add constraint "ca_promo_leak_audit_runs_total_leak_amount_check" CHECK (((total_leak_amount >= (0)::numeric) AND ((total_leak_amount)::text <> ALL (ARRAY['NaN'::text, 'Infinity'::text, '-Infinity'::text]))));
create table public."club_members" ("club_id" uuid, "user_id" uuid, "role" text, "agent_id" uuid, "joined_at" timestamp with time zone, "parent_agent_id" uuid, "invited_by" uuid, "notes" text, "last_active_at" timestamp with time zone, "created_at" timestamp with time zone, "updated_at" timestamp with time zone, "is_bot" boolean, "status" text, "chip_balance" numeric(20,2), "diamonds" integer, "is_active" boolean, "orange_ball_status" text, "rank_level" integer, "credit_limit" numeric(15,2), "credit_used" numeric(15,2), "nickname" text, "last_active" timestamp with time zone, "tier" text, "trust_score" integer, "sessions_played" integer, "promo_balance" numeric(14,2), "chips_won" bigint, "chips_lost" bigint, "commission_rate" numeric(5,2), "rakeback_rate" numeric(5,2), "hands_played" integer, "total_rake_paid" bigint, "biggest_pot" bigint, "locked_chips" integer, "player_rakeback_pct" numeric(5,4), "held_chips" numeric, "display_name" text, "is_prepaid" boolean, "promo_received_total" numeric(14,2), "promo_wagered" numeric(14,2), "promo_playthrough_required" numeric(14,2), "missions_completed" integer, "membership_lifecycle_status" text, "departed_at" timestamp with time zone, "departed_by" uuid, "departure_reason" text, "player_rakeback_explicit" boolean);
alter table public."club_members" add PRIMARY KEY (club_id, user_id);
create table public."ca_promo_principal_custody" ("grant_id" uuid not null, "kind" text not null, "entity_id" uuid not null, "amount" numeric not null);
alter table public."ca_promo_principal_custody" add constraint "ca_promo_principal_custody_amount_check" CHECK (((amount >= (0)::numeric) AND ((amount)::text <> ALL (ARRAY['NaN'::text, 'Infinity'::text, '-Infinity'::text]))));
alter table public."ca_promo_principal_custody" add constraint "ca_promo_principal_custody_kind_check" CHECK ((kind = ANY (ARRAY['player_wallet'::text, 'agent_wallet'::text, 'table_stack'::text, 'pending_addon'::text, 'ticket'::text, 'event'::text])));
alter table public."ca_promo_principal_custody" add constraint "ca_promo_principal_custody_pkey" PRIMARY KEY (grant_id, kind, entity_id);

create table hand_atomic_commits(hand_id uuid,table_id uuid,hand_number bigint default 1,committed_at timestamptz default clock_timestamp());
create table lab_fees(club uuid,usr uuid,at timestamptz,credit numeric);
create table lightning_settlement_marker(hand_id uuid,player_id uuid,anchor_table_id uuid,txid xid8);
create table lightning_hand(hand_id uuid,formed_at timestamptz,settled_at timestamptz,voided_at timestamptz);
create table lightning_hand_player(hand_id uuid,player_id uuid,pool_slot_id uuid,net_result numeric,committed_at_fold numeric,folded_at timestamptz);
create function auth.uid() returns uuid language sql as 'select null::uuid';
create function fn_club_notice_role(uuid,uuid) returns text language sql as $$select 'agent'$$;
create function fn_caller_is_engine() returns boolean language sql as 'select true';
create function fn_platform_frozen() returns boolean language sql as 'select false';

CREATE OR REPLACE FUNCTION public.fn_ca_is_promo_only_player(p_club_id uuid, p_user_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT EXISTS (
    SELECT 1
      FROM public.ca_promo_play_through_grants g
     WHERE g.club_id = p_club_id
       AND g.user_id = p_user_id
  )
  AND NOT EXISTS (
    SELECT 1
      FROM public.chip_ledger l
     WHERE l.club_id = p_club_id
       AND l.to_type = 'player_wallet'
       AND l.to_entity_id = p_user_id
       AND l.category IN ('agent_send', 'club_bank_send', 'deposit', 'buyin_deposit')
       AND l.amount > 0
       AND COALESCE(l.status, 'posted') = 'posted'
  );
$function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_accept_cash_hand(p_hand uuid, p_table uuid, p_stacks jsonb, p_facts jsonb, p_places jsonb DEFAULT '{}'::jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE s jsonb;r record;before_promo numeric;investment numeric;loss numeric;unused numeric;place uuid;ids uuid[];promo_investment numeric;
BEGIN
 IF EXISTS(SELECT 1 FROM public.tables WHERE id=p_table AND tournament_id IS NOT NULL) THEN
  IF to_regprocedure('public.fn_ca_promo_profit_capture_tournament_hand(uuid,uuid,jsonb)') IS NOT NULL THEN
   EXECUTE 'SELECT public.fn_ca_promo_profit_capture_tournament_hand($1::uuid,$2::uuid,$3::jsonb)' USING p_hand,p_table,p_stacks;
  ELSIF EXISTS(SELECT 1 FROM public.ca_promo_play_through_settings WHERE id AND enforced_from IS NOT NULL AND enforced_from<=clock_timestamp()) THEN
   RAISE EXCEPTION 'original_tournament_earning_source_contract_missing';
  END IF;
 END IF;
 p_stacks:=public.fn_ca_promo_position_stacks(p_stacks,p_table,p_places);
 PERFORM public.fn_ca_promo_profit_capture_cash(p_hand,p_table,p_stacks,p_facts,p_places);
 PERFORM public.fn_ca_promo_capture_cash_hand_clock(p_hand,p_table);
 IF NOT EXISTS(SELECT 1 FROM public.ca_promo_principal_custody c WHERE c.kind='table_stack' AND c.amount>0
  AND (c.entity_id=p_table OR c.entity_id IN(SELECT value::uuid FROM jsonb_each_text(p_places)))) THEN RETURN; END IF;
 IF EXISTS(SELECT 1 FROM public.tables WHERE id=p_table AND tournament_id IS NOT NULL) THEN RETURN; END IF;
 FOR s IN SELECT value FROM jsonb_array_elements(p_stacks) ORDER BY value->>'user_id' LOOP
  place:=COALESCE((p_places->>(s->>'user_id'))::uuid,p_table);
  FOR r IN SELECT DISTINCT g.club_id,g.user_id FROM public.ca_promo_principal_custody c
   JOIN public.ca_promo_play_through_grants g ON g.id=c.grant_id
   WHERE c.kind='table_stack' AND c.entity_id=place AND c.amount>0 AND g.closed_at IS NULL
    AND g.user_id=(s->>'user_id')::uuid ORDER BY g.club_id,g.user_id LOOP
   -- The table's original money owner already holds its table mutex. Lock the
   -- member's grants in FIFO order before taking one fee snapshot, so another
   -- table cannot retire the same principal from a stale snapshot.
   PERFORM 1 FROM public.ca_promo_play_through_grants g WHERE g.club_id=r.club_id AND g.user_id=r.user_id
    AND g.closed_at IS NULL ORDER BY g.granted_at,g.id FOR UPDATE;
   IF EXISTS(SELECT 1 FROM public.ca_promo_cash_hand_funding WHERE hand_id=p_hand AND club_id=r.club_id AND user_id=r.user_id) THEN CONTINUE; END IF;
   SELECT array_agg(state.grant_id) INTO ids FROM public.fn_ca_promo_play_through_state(r.club_id,r.user_id) state
    WHERE state.state IN('locked','expired_pending');
   SELECT COALESCE(sum(c.amount),0) INTO before_promo FROM public.ca_promo_principal_custody c
    WHERE c.grant_id=ANY(ids) AND c.kind='table_stack' AND c.entity_id=place;
   IF before_promo<=0 THEN CONTINUE; END IF;
   investment:=GREATEST(COALESCE((p_facts->'contributions'->>r.user_id::text)::numeric,0),0);
   -- A win does not create more promo. A later loss first consumes the free
   -- winnings/own chips in this same position, so returning to the original
   -- fifty after winning fifty still holds the original fifty principal.
   loss:=LEAST(before_promo,GREATEST(before_promo-(s->>'stack')::numeric,0));
   promo_investment:=LEAST(before_promo,GREATEST(investment-GREATEST(public.fn_ca_promo_position_stack_before(r.user_id,place,(s->>'stack_before')::numeric)-before_promo,0),0));
   INSERT INTO public.ca_promo_cash_hand_funding VALUES(p_hand,r.club_id,r.user_id,place,before_promo,
    investment,promo_investment,loss);
   PERFORM public.fn_ca_promo_integrity_source_loss(p_hand,r.club_id,r.user_id,place,ids,loss);
   unused:=public.fn_ca_promo_move_selected_custody(r.club_id,r.user_id,'table_stack',place,NULL,NULL,loss,'spent',ids);
  END LOOP;
 END LOOP;
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_assert_stake_cap(p_club_id uuid, p_user_id uuid, p_table_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_big_blind numeric := 0;
  v_max_bb numeric := 0.50;
BEGIN
  IF p_club_id IS NULL OR p_user_id IS NULL OR p_table_id IS NULL THEN
    RETURN;
  END IF;

  SELECT COALESCE(s.promo_only_max_big_blind, 0.50) INTO v_max_bb
    FROM public.ca_promo_only_policy s
   LIMIT 1;
  v_max_bb := COALESCE(v_max_bb, 0.50);
  IF v_max_bb <= 0 THEN
    RETURN;
  END IF;

  SELECT COALESCE(t.big_blind, 0) INTO v_big_blind
    FROM public.tables t
   WHERE t.id = p_table_id;

  IF v_big_blind <= v_max_bb THEN
    RETURN;
  END IF;

  IF NOT public.fn_ca_is_promo_only_player(p_club_id, p_user_id) THEN
    RETURN;
  END IF;

  IF public.fn_ca_promo_locked_at(p_club_id, p_user_id, 'player_wallet', p_user_id) > 0
     OR public.fn_ca_promo_profit_locked_at(p_club_id, p_user_id, 'player_wallet', p_user_id) > 0 THEN
    RAISE EXCEPTION 'Promo-Only Accounts Are Limited To Stakes Up To % Big Blind Until Play-Through Is Cleared Or A Deposit Is Made.',
      trim(to_char(v_max_bb, 'FM999999999990.00'))
      USING ERRCODE = 'P0001', HINT = 'promo_only_stake_cap';
  END IF;
END;
$function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_capture_cash_hand_clock(p_hand uuid, p_table uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE h public.hand_atomic_commits%ROWTYPE;prior public.ca_promo_cash_hand_clocks%ROWTYPE;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.ca_promo_play_through_settings WHERE id AND enforced_from<=clock_timestamp()) THEN RETURN; END IF;
 IF EXISTS(SELECT 1 FROM public.tables WHERE id=p_table AND tournament_id IS NOT NULL) THEN RETURN; END IF;
 SELECT * INTO h FROM public.hand_atomic_commits WHERE hand_id=p_hand AND table_id=p_table;
 IF NOT FOUND OR h.committed_at IS NULL OR NOT isfinite(h.committed_at) THEN
  RAISE EXCEPTION 'promo_cash_original_accepted_hand_missing' USING ERRCODE='23514'; END IF;
 INSERT INTO public.ca_promo_cash_hand_clocks VALUES(h.hand_id,h.table_id,h.hand_number,h.committed_at)
  ON CONFLICT(hand_id) DO NOTHING;
 SELECT * INTO STRICT prior FROM public.ca_promo_cash_hand_clocks WHERE hand_id=p_hand;
 IF ROW(prior.table_id,prior.hand_number,prior.accepted_at) IS DISTINCT FROM ROW(h.table_id,h.hand_number,h.committed_at) THEN
  RAISE EXCEPTION 'original_promo_cash_hand_clock_conflict' USING ERRCODE='23514'; END IF;
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_capture_entry_funding(p_charge_ledger_id uuid, p_promo_amount numeric)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE l public.chip_ledger%ROWTYPE;uid uuid;earning_club uuid;prior public.ca_promo_entry_fee_funding%ROWTYPE;starts timestamptz;
BEGIN
 SELECT enforced_from INTO starts FROM public.ca_promo_play_through_settings WHERE id;
 IF starts IS NULL THEN RETURN; END IF;
 p_promo_amount:=p_promo_amount+COALESCE((SELECT principal_moved FROM public.ca_promo_integrity_funding WHERE ledger_id=p_charge_ledger_id),0);
 SELECT * INTO l FROM public.chip_ledger WHERE id=p_charge_ledger_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'original_promo_entry_charge_missing' USING ERRCODE='23514'; END IF;
 IF l.created_at<starts THEN RETURN; END IF;
 IF l.to_type<>'prize_liability' OR l.club_id IS NULL OR COALESCE(l.status,'posted')<>'posted'
  OR l.amount<=0 OR l.amount::text IN('NaN','Infinity','-Infinity') OR p_promo_amount IS NULL
  OR p_promo_amount<0 OR p_promo_amount>l.amount OR p_promo_amount::text IN('NaN','Infinity','-Infinity') THEN
  RAISE EXCEPTION 'invalid_original_promo_entry_funding' USING ERRCODE='23514';
 END IF;
 IF NOT ((l.from_type='player_wallet' AND l.category IN('tournament_buyin','tournament_rebuy','rebuy','reentry','addon'))
  OR (l.from_type='escrow' AND l.category='ticket_redeem') OR (l.from_type='prize_liability' AND l.category='tournament_buyin')) THEN
  RAISE EXCEPTION 'promo_entry_original_payer_missing' USING ERRCODE='23514'; END IF;
 SELECT identity.club_id,identity.user_id INTO earning_club,uid FROM public.fn_ca_promo_entry_charge_identity(l.id) identity;
 IF earning_club IS NULL OR uid IS NULL THEN RAISE EXCEPTION 'promo_entry_original_payer_missing' USING ERRCODE='23514'; END IF;
 INSERT INTO public.ca_promo_entry_fee_funding VALUES(l.id,earning_club,uid,l.amount,p_promo_amount,l.created_at)
  ON CONFLICT(charge_ledger_id) DO NOTHING;
 SELECT * INTO STRICT prior FROM public.ca_promo_entry_fee_funding WHERE charge_ledger_id=l.id;
 IF prior.club_id IS DISTINCT FROM earning_club OR prior.user_id IS DISTINCT FROM uid
  OR prior.charge_amount IS DISTINCT FROM l.amount OR prior.promo_amount IS DISTINCT FROM p_promo_amount
  OR prior.charged_at IS DISTINCT FROM l.created_at THEN
  RAISE EXCEPTION 'original_promo_entry_funding_conflict' USING ERRCODE='23514';
 END IF;
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_cash_clock_is_immutable()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 IF TG_OP='UPDATE' AND OLD.profit_capture_version IS NULL AND NEW.profit_capture_version=1
  AND ROW(NEW.hand_id,NEW.table_id,NEW.hand_number,NEW.accepted_at) IS NOT DISTINCT FROM ROW(OLD.hand_id,OLD.table_id,OLD.hand_number,OLD.accepted_at) THEN RETURN NEW;END IF;
 RAISE EXCEPTION 'original_promo_cash_hand_clock_is_immutable' USING ERRCODE='23514';
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_cash_fee_clock_missing(p_hand uuid)
 RETURNS numeric
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN RAISE EXCEPTION 'promo_cash_fee_original_hand_clock_missing: %',p_hand USING ERRCODE='23514';END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_cashout_eligibility_guard(p_action text, p_club_id uuid, p_player_id uuid, p_actor_id uuid, p_amount numeric)
 RETURNS void
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_is_promo_only boolean := false;
  v_has_any_promo boolean := false;
  v_profile_created_at timestamptz;
  v_min_age_days integer := 14;
  v_max_mult numeric := 10;
  v_age_eligible_at timestamptz;
  v_promo_granted numeric := 0;
  v_promo_cap numeric := 0;
  v_already_cashed numeric := 0;
  v_actor_role text;
BEGIN
  IF p_club_id IS NULL OR p_player_id IS NULL THEN
    RETURN;
  END IF;

  SELECT COALESCE(s.promo_only_min_account_age_days, 14),
         COALESCE(s.promo_only_max_cashout_multiplier, 10)
    INTO v_min_age_days, v_max_mult
    FROM public.ca_promo_only_policy s
   LIMIT 1;
  v_min_age_days := COALESCE(v_min_age_days, 14);
  v_max_mult := COALESCE(v_max_mult, 10);

  v_is_promo_only := public.fn_ca_is_promo_only_player(p_club_id, p_player_id);

  IF p_action = 'hold' THEN
    SELECT EXISTS (
      SELECT 1 FROM public.ca_promo_play_through_grants g
       WHERE g.club_id = p_club_id AND g.user_id = p_player_id
    ) INTO v_has_any_promo;

    -- #2: 14-day minimum account age from signup for promo accounts.
    IF v_is_promo_only OR v_has_any_promo THEN
      SELECT p.created_at INTO v_profile_created_at
        FROM public.profiles p WHERE p.id = p_player_id;
      IF v_profile_created_at IS NOT NULL AND v_min_age_days > 0 THEN
        v_age_eligible_at := v_profile_created_at + make_interval(days => v_min_age_days);
        IF clock_timestamp() < v_age_eligible_at THEN
          RAISE EXCEPTION 'cashier_promo_account_age_min'
            USING ERRCODE = '23514',
                  DETAIL = to_char(v_age_eligible_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
                  HINT = 'cashier_promo_account_age_min';
        END IF;
      END IF;
    END IF;

    -- #6: 10x max lifetime cashout cap on zero-deposit Promo-Only runs.
    IF v_is_promo_only AND v_max_mult > 0 THEN
      SELECT COALESCE(sum(g.amount), 0) INTO v_promo_granted
        FROM public.ca_promo_play_through_grants g
       WHERE g.club_id = p_club_id AND g.user_id = p_player_id;
      v_promo_cap := round(v_promo_granted * v_max_mult, 2);
      IF v_promo_cap > 0 THEN
        SELECT COALESCE(sum(cr.amount), 0) INTO v_already_cashed
          FROM public.cashout_requests cr
         WHERE cr.club_id = p_club_id
           AND cr.player_id = p_player_id
           AND cr.status IN ('approved', 'completed', 'pending');
        IF v_already_cashed + p_amount > v_promo_cap THEN
          RAISE EXCEPTION 'cashier_promo_only_max_cap'
            USING ERRCODE = '23514',
                  DETAIL = round(GREATEST(v_promo_cap - v_already_cashed, 0), 2)::text,
                  HINT = 'cashier_promo_only_max_cap';
        END IF;
      END IF;
    END IF;
  ELSIF p_action = 'approval' THEN
    -- #3 & #7: every Promo-Only cashout, clustered or not, needs Club Owner/Admin
    -- approval. The card names the cluster so the owner can judge it.
    IF v_is_promo_only THEN
      v_actor_role := COALESCE(public.fn_club_notice_role(p_club_id, p_actor_id), '');
      IF v_actor_role NOT IN ('owner', 'co_owner', 'admin') THEN
        RAISE EXCEPTION 'Promo-Only Cashouts Require Club Owner Or Admin Approval (Paid On The 15th Of Every Month).'
          USING ERRCODE = '42501', HINT = 'cashier_promo_only_owner_required';
      END IF;
    END IF;
  END IF;
END;
$function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_cashout_requests_trigger()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF TG_OP = 'INSERT' AND NEW.status = 'pending' THEN
    PERFORM public.fn_ca_promo_cashout_eligibility_guard(
      'hold', NEW.club_id, NEW.player_id, COALESCE(auth.uid(), NEW.player_id), NEW.amount
    );
  ELSIF TG_OP = 'UPDATE' AND OLD.status = 'pending' AND NEW.status = 'approved' THEN
    PERFORM public.fn_ca_promo_cashout_eligibility_guard(
      'approval', NEW.club_id, NEW.player_id, COALESCE(auth.uid(), NEW.agent_id), NEW.amount
    );
  END IF;
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_clear_closed_event_lots()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 IF NEW.closed_at IS NOT NULL THEN
  UPDATE public.ca_promo_event_principal_lots SET remaining=0 WHERE grant_id=NEW.id AND remaining>0;
 END IF;
 RETURN NULL;
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_close_busted_dust_grants(p_limit integer DEFAULT 100)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- PROMO_P2_20261221
  v_limit  integer := GREATEST(1, LEAST(COALESCE(p_limit, 100), 100));
  v_closed integer := 0;
  r        record;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'service_role_required' USING ERRCODE = '42501';
  END IF;
  IF public.fn_platform_frozen() THEN
    RETURN 0;
  END IF;

  FOR r IN
    SELECT g.id, g.club_id, g.user_id
      FROM public.ca_promo_play_through_grants g
      JOIN public.club_members cm
        ON cm.club_id = g.club_id AND cm.user_id = g.user_id
     WHERE g.closed_at IS NULL
       AND g.remaining > 0
       AND g.granted_at <= clock_timestamp() - interval '1 hour'
       AND COALESCE(cm.chip_balance, 0) <= 0.01
       AND NOT EXISTS (
         SELECT 1 FROM public.table_seats ts
          WHERE ts.user_id = g.user_id
            AND ts.left_at IS NULL
            AND COALESCE(ts.stack, 0) > 0
       )
       AND NOT EXISTS (
         SELECT 1 FROM public.tournament_players tp
          JOIN public.tournaments t ON t.id = tp.tournament_id
          WHERE tp.user_id = g.user_id
            AND t.status IN ('registering', 'running', 'late_reg', 'paused', 'break')
            AND COALESCE(tp.status, 'registered') NOT IN ('eliminated', 'busted', 'cancelled', 'refunded')
       )
       AND NOT EXISTS (
         SELECT 1 FROM public.cashout_requests cr
          WHERE cr.club_id = g.club_id
            AND cr.player_id = g.user_id
            AND cr.status = 'pending'
       )
       AND NOT EXISTS (
         SELECT 1 FROM public.ca_promo_principal_custody c
          WHERE c.grant_id = g.id
            AND c.amount > 0
            AND c.kind = 'agent_wallet'
       )
     ORDER BY g.granted_at ASC, g.id ASC
     LIMIT v_limit
  LOOP
    CONTINUE WHEN NOT pg_try_advisory_xact_lock(
      hashtextextended('ca_promo_play_through:' || r.club_id::text || ':' || r.user_id::text, 0)
    );
    BEGIN
      PERFORM 1
        FROM public.ca_promo_play_through_grants g
       WHERE g.id = r.id AND g.closed_at IS NULL
       FOR UPDATE NOWAIT;
      IF NOT FOUND THEN
        CONTINUE;
      END IF;
      -- Re-verify wallet balance under lock before closing as spent.
      IF EXISTS (
        SELECT 1 FROM public.club_members cm
         WHERE cm.club_id = r.club_id AND cm.user_id = r.user_id
           AND COALESCE(cm.chip_balance, 0) > 0.01
      ) THEN
        CONTINUE;
      END IF;

      UPDATE public.ca_promo_principal_custody
         SET amount = 0
       WHERE grant_id = r.id
         AND amount <> 0;

      UPDATE public.ca_promo_play_through_grants
         SET remaining    = 0,
             closed_at    = clock_timestamp(),
             close_reason = 'spent',
             close_note   = 'Zero-wallet busted dust grant reconciled automatically (PROMO_P2_20261221)'
       WHERE id = r.id
         AND closed_at IS NULL;

      IF FOUND THEN
        v_closed := v_closed + 1;
      END IF;
    EXCEPTION WHEN lock_not_available THEN
      CONTINUE;
    END;
  END LOOP;

  RETURN v_closed;
END;
$function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_closed_grant_is_terminal()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 IF OLD.closed_at IS NOT NULL AND
  ROW(NEW.id,NEW.club_id,NEW.user_id,NEW.amount,NEW.remaining,NEW.multiplier,NEW.source_kind,NEW.source_ref,
   NEW.source_ledger_id,NEW.funded_from_type,NEW.funded_from_id,NEW.cycle_started_at,NEW.granted_at,NEW.expires_at,NEW.closed_at,NEW.close_reason)
  IS DISTINCT FROM
  ROW(OLD.id,OLD.club_id,OLD.user_id,OLD.amount,OLD.remaining,OLD.multiplier,OLD.source_kind,OLD.source_ref,
   OLD.source_ledger_id,OLD.funded_from_type,OLD.funded_from_id,OLD.cycle_started_at,OLD.granted_at,OLD.expires_at,OLD.closed_at,OLD.close_reason) THEN
  RAISE EXCEPTION 'promo_closed_grant_is_terminal' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_consume_entry_fee(p_charge_ledger_id uuid)
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE l public.chip_ledger%ROWTYPE;e public.tournament_refund_entitlements%ROWTYPE;
 lot record;original_p numeric;proved_p numeric;fee_p numeric;left_to_spend numeric;take numeric;earning_club uuid;entrant uuid;
BEGIN
 IF EXISTS(SELECT 1 FROM public.ca_promo_event_fee_consumption_receipts WHERE charge_ledger_id=p_charge_ledger_id) THEN
  RETURN(SELECT principal FROM public.ca_promo_event_fee_consumption_receipts WHERE charge_ledger_id=p_charge_ledger_id); END IF;
 SELECT * INTO l FROM public.chip_ledger WHERE id=p_charge_ledger_id;
 SELECT * INTO e FROM public.tournament_refund_entitlements WHERE source_ledger_id=l.id AND tournament_id=l.to_entity_id;
 IF e.id IS NULL THEN RETURN 0; END IF;
 SELECT scope.club_id,scope.user_id INTO earning_club,entrant FROM public.fn_ca_promo_entry_charge_identity(l.id) scope;
 IF e.gross IS DISTINCT FROM l.amount OR l.amount<=0 OR e.refund_fee<0 OR e.refund_fee>l.amount
  OR l.to_type<>'prize_liability' THEN RAISE EXCEPTION 'promo_fee_lost_original_charge'; END IF;
 SELECT COALESCE(sum(x.original_amount),0) INTO original_p FROM public.ca_promo_event_principal_lots x
  JOIN public.ca_promo_play_through_grants g ON g.id=x.grant_id
  WHERE x.charge_ledger_id=l.id AND g.club_id=earning_club AND g.user_id=entrant;
 -- A genuine zero-P entry is complete only after its actual funding receipt.
 -- Entitlement-first calls may precede the original custody allocator.
 SELECT principal_moved INTO proved_p FROM public.ca_promo_funding_custody_receipts
  WHERE ledger_id=l.id AND amount=l.amount AND destination_kind='event' AND destination_id=l.to_entity_id;
 IF proved_p IS NULL THEN SELECT principal INTO proved_p FROM public.ca_promo_event_realization_receipts
  WHERE ledger_id=l.id AND amount=l.amount AND club_id=earning_club AND user_id=entrant; END IF;
 IF original_p=0 AND proved_p IS NULL THEN RETURN 0; END IF;
 IF original_p>l.amount OR proved_p IS NOT NULL AND proved_p<>original_p THEN RAISE EXCEPTION 'promo_fee_original_funding_disagrees'; END IF;
 fee_p:=round(e.refund_fee*original_p/l.amount,2);
 INSERT INTO public.ca_promo_event_fee_consumption_receipts(charge_ledger_id,entitlement_id,gross_fee,original_promo,charge_amount,principal,club_id,player_id) VALUES(l.id,e.id,e.refund_fee,original_p,l.amount,fee_p,earning_club,entrant);
 left_to_spend:=fee_p;
 FOR lot IN SELECT x.id,x.grant_id,x.remaining,g.granted_at FROM public.ca_promo_event_principal_lots x
  JOIN public.ca_promo_play_through_grants g ON g.id=x.grant_id
  WHERE x.charge_ledger_id=l.id AND x.remaining>0 AND g.club_id=earning_club AND g.user_id=entrant AND g.closed_at IS NULL
  ORDER BY g.granted_at,g.id,x.id FOR UPDATE OF g,x LOOP
  EXIT WHEN left_to_spend<=0;take:=least(lot.remaining,left_to_spend);
  UPDATE public.ca_promo_principal_custody SET amount=amount-take WHERE grant_id=lot.grant_id AND kind='event' AND entity_id=e.tournament_id AND amount>=take;
  IF NOT FOUND THEN RAISE EXCEPTION 'promo_fee_original_event_custody_missing'; END IF;
  UPDATE public.ca_promo_event_principal_lots SET remaining=remaining-take WHERE id=lot.id;
  INSERT INTO public.ca_promo_event_fee_consumption_slices VALUES(l.id,lot.grant_id,lot.id,take);
  UPDATE public.ca_promo_play_through_grants SET remaining=remaining-take,
   closed_at=CASE WHEN remaining=take THEN clock_timestamp() ELSE NULL END,
   close_reason=CASE WHEN remaining=take THEN 'spent' ELSE NULL END WHERE id=lot.grant_id;
  left_to_spend:=left_to_spend-take;
 END LOOP;
 IF left_to_spend<>0 THEN RAISE EXCEPTION 'promo_fee_cannot_spend_missing_original_principal'; END IF;
 RETURN fee_p;
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_custody_is_conserved()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE gid uuid;held numeric;owed numeric;
BEGIN
 IF TG_TABLE_NAME='ca_promo_play_through_grants' THEN gid:=NEW.id; ELSE gid:=NEW.grant_id; END IF;
 SELECT remaining INTO owed FROM public.ca_promo_play_through_grants WHERE id=gid;
 SELECT COALESCE(sum(amount),0) INTO held FROM public.ca_promo_principal_custody WHERE grant_id=gid;
 IF held IS DISTINCT FROM owed THEN RAISE EXCEPTION 'promo_principal_custody_not_conserved' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_custody_on_ledger()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE uid uuid;dest text;dest_id uuid;debit jsonb;moved numeric:=0;
BEGIN
 IF NEW.amount<=0 OR NEW.club_id IS NULL OR COALESCE(NEW.status,'posted')<>'posted' THEN RETURN NULL; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.ca_promo_play_through_settings WHERE id AND enforced_from<=clock_timestamp()) THEN RETURN NULL; END IF;
 IF NEW.to_type='agent_wallet' AND (NEW.from_type='promo_wallet'
  OR (NEW.from_type='union_wallet' AND NEW.from_label='union_wallets.promo_wallet'))
  AND NEW.category NOT IN('settlement','reversal','refund','correction','adjustment') THEN
  PERFORM public.fn_ca_promo_play_through_record_grant(NEW.club_id,NEW.to_entity_id,NEW.amount,
   'agent_promo','chip_ledger:'||NEW.id,NEW.id,NEW.from_type,NEW.from_entity_id,NULL);
 END IF;
 IF NEW.from_type IN('player_wallet','agent_wallet') THEN
  uid:=NEW.from_entity_id;
  -- Own-wallet and cash-table admissions run at their original balance owner,
  -- which supplies exact source balance. Never guess it from this ledger hook.
  IF NEW.to_type='prize_liability' AND NEW.category IN('tournament_buyin','tournament_rebuy','rebuy','reentry','addon') THEN dest:='event';dest_id:=NEW.to_entity_id;
  END IF;
  IF dest IS NOT NULL THEN
   PERFORM public.fn_ca_promo_profit_prelock_source(NEW.club_id,uid,NEW.from_type,uid);
   -- 20261119175942: dest='event' delegates settle/state once to fn_ca_promo_fund_from_balance
   -- (and only when open-grant principal custody exists in the source wallet).
   IF dest<>'event' THEN
    PERFORM public.fn_ca_promo_play_through_settle(NEW.club_id,uid);
   END IF;
   IF dest='event' THEN
    debit:=NULLIF(current_setting('app.ca_promo_wallet_debit',true),'')::jsonb;
    IF debit->>'user_id' IS DISTINCT FROM uid::text OR debit->>'club_id' IS DISTINCT FROM NEW.club_id::text
     OR debit->>'category' IS DISTINCT FROM NEW.category OR debit->>'tournament_id' IS DISTINCT FROM NEW.to_entity_id::text
     OR (debit->>'amount')::numeric IS DISTINCT FROM NEW.amount
     OR COALESCE(NULLIF(debit->>'operation_key',''),NULLIF(debit->>'context_token','')) IS NULL THEN
     RAISE EXCEPTION 'original_tournament_promo_balance_required'; END IF;
    moved:=public.fn_ca_promo_fund_from_balance(NEW.id,(debit->>'balance_before')::numeric,dest,dest_id);
   ELSE
    moved:=public.fn_ca_promo_move_custody(NEW.club_id,uid,NEW.from_type,uid,dest,dest_id,NEW.amount);
   END IF;
   IF dest='event' THEN
    PERFORM public.fn_ca_promo_record_event_charge(NEW.id);
    PERFORM public.fn_ca_promo_capture_entry_funding(NEW.id,moved);
   END IF;
  END IF;
 ELSIF NEW.to_type='player_wallet' AND NEW.from_type IN('table_stack','prize_liability') THEN
  uid:=NEW.to_entity_id;
  dest:=CASE NEW.from_type WHEN 'table_stack' THEN 'table_stack' ELSE 'event' END;
  -- 20261119175941: tournament prize, bounty and refund credits (dest='event')
  -- never settle promo progress inside a payout; hourly sweep and live cash-out release.
  IF NEW.category='table_cashout' THEN
   PERFORM public.fn_ca_promo_profit_prelock_source(NEW.club_id,uid,'table_stack',NEW.from_entity_id);
   PERFORM public.fn_ca_promo_play_through_settle(NEW.club_id,uid);
  END IF;
  IF dest='event' THEN
   PERFORM public.fn_ca_promo_realize_event_principal(NEW.id);
   PERFORM public.fn_ca_promo_integrity_realize_event(NEW.id);
   IF NEW.category IN('refund','tournament_refund') THEN PERFORM public.fn_ca_promo_profit_realize_event(NEW.id,NULL,'player_wallet',NEW.to_entity_id);END IF;
   -- FREEROLL_WINNINGS_ARE_PROMO_CHIPS_20261219
   IF NEW.category IN('tournament_prize','bounty')
      AND public.fn_ca_promo_is_freeroll_tournament(COALESCE(NEW.from_entity_id,NEW.tournament_id)) THEN
    PERFORM public.fn_ca_promo_record_freeroll_winnings_grant(NEW.id,'player_wallet',NEW.to_entity_id,NEW.club_id,NEW.to_entity_id);
   END IF;
  ELSIF NEW.category='table_cashout' THEN
   PERFORM public.fn_ca_promo_profit_cashout(NEW.id);
   PERFORM public.fn_ca_promo_integrity_move(NEW.club_id,uid,'table_stack',NEW.from_entity_id,'player_wallet',uid,NEW.amount);
   PERFORM public.fn_ca_promo_move_custody(NEW.club_id,uid,dest,NEW.from_entity_id,'player_wallet',uid,NEW.amount);
  END IF;
 ELSIF NEW.to_type='player_wallet' AND NEW.from_type='leaderboard_round' AND NEW.category='leaderboard_payout' THEN
  -- PROMO_HARDENING_20261221
  PERFORM public.fn_ca_promo_record_leaderboard_winnings_grant(NEW.id,NEW.club_id,NEW.to_entity_id);
 END IF;
 RETURN NULL;
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_entry_charge_identity(p_charge uuid)
 RETURNS TABLE(club_id uuid, user_id uuid)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE l public.chip_ledger%ROWTYPE;v_club uuid;v_user uuid;registration uuid;
BEGIN
 IF EXISTS(SELECT 1 FROM public.ca_promo_event_fee_consumption_receipts WHERE charge_ledger_id=p_charge) THEN
  RETURN QUERY SELECT r.club_id,r.player_id FROM public.ca_promo_event_fee_consumption_receipts r WHERE r.charge_ledger_id=p_charge;RETURN; END IF;
 SELECT * INTO STRICT l FROM public.chip_ledger WHERE id=p_charge;
 IF l.from_type IN('player_wallet','agent_wallet') THEN v_club:=l.club_id;v_user:=l.from_entity_id;
 ELSE
  v_user:=NULLIF(l.metadata->>'user_id','')::uuid;
  registration:=NULLIF(l.metadata->>'registration_id','')::uuid;
  IF registration IS NULL THEN SELECT e.registration_id INTO registration FROM public.tournament_refund_entitlements e WHERE e.source_ledger_id=l.id; END IF;
  SELECT p.club_id INTO v_club FROM public.tournament_players p WHERE p.id=registration AND p.tournament_id=l.to_entity_id AND p.user_id=v_user;
 END IF;
 IF v_user IS NULL OR v_club IS NULL THEN RAISE EXCEPTION 'promo_entry_original_earning_identity_missing'; END IF;
 RETURN QUERY SELECT v_club,v_user;
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_entry_fee_is_immutable()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN RAISE EXCEPTION 'original_promo_entry_fee_is_immutable' USING ERRCODE='23514'; END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_entry_funding_is_immutable()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN RAISE EXCEPTION 'original_promo_entry_funding_is_immutable' USING ERRCODE='23514'; END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_expire_inactive_profits(p_limit integer DEFAULT 1)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_days integer;
  v_from timestamptz;
  v_cut timestamptz;
  v_club uuid;
  v_user uuid;
  v_grants uuid[];
  v_total numeric := 0;
  v_amount numeric;
  v_balance numeric;
  v_member_after numeric;
  v_fund_after numeric;
  v_kind text;
  v_label text;
  v_fund uuid;
  v_key text;
  v_ledger uuid;
  v_saved jsonb;
  v_context jsonb;
  v_name text;
  r record;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'service_role_required' USING ERRCODE = '42501';
  END IF;
  IF p_limit IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'one_player_per_call' USING ERRCODE = '22023';
  END IF;
  SELECT s.promo_only_profit_inactivity_days, s.profit_inactivity_counts_from
    INTO v_days, v_from FROM public.ca_promo_only_policy s WHERE s.id;
  IF v_days IS NULL OR v_from IS NULL
     OR clock_timestamp() < v_from + make_interval(days => v_days) THEN
    RETURN jsonb_build_object('returned', 0, 'reason', 'not_due');
  END IF;
  v_cut := clock_timestamp() - make_interval(days => v_days);

  WITH idle AS MATERIALIZED (
    SELECT c.club_id, c.user_id
      FROM public.ca_promo_profit_custody c
      JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id AND w.unlocked_at IS NULL
      JOIN public.ca_promo_play_through_grants g ON g.id = c.grant_id
     WHERE c.amount > 0
       AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = c.grant_id)
     GROUP BY c.club_id, c.user_id
    HAVING bool_and(c.kind = 'player_wallet' AND g.club_id = c.club_id) AND max(g.granted_at) < v_cut
       AND NOT EXISTS (
         SELECT 1 FROM public.chip_ledger l
          WHERE l.club_id = c.club_id AND l.from_entity_id = c.user_id
            AND l.from_type = 'player_wallet' AND l.created_at >= v_cut)
       AND NOT EXISTS (
         SELECT 1 FROM public.chip_ledger l
          WHERE l.club_id = c.club_id AND l.to_entity_id = c.user_id
            AND l.to_type = 'player_wallet' AND l.created_at >= v_cut)
       AND NOT EXISTS (
         SELECT 1 FROM public.ca_promo_integrity_custody k
          WHERE k.club_id = c.club_id AND k.user_id = c.user_id AND k.amount > 0
            AND NOT EXISTS (SELECT 1 FROM public.ca_promo_integrity_releases x WHERE x.case_id = k.case_id))
  )
  SELECT i.club_id, i.user_id INTO v_club, v_user
    FROM idle i
   WHERE public.fn_ca_is_promo_only_player(i.club_id, i.user_id)
   ORDER BY i.club_id, i.user_id
   LIMIT 1;
  IF v_club IS NULL THEN
    RETURN jsonb_build_object('returned', 0, 'reason', 'nobody_idle');
  END IF;

  -- The same order the principal expiry takes: club lanes, funds, wallet, grants.
  IF NOT pg_try_advisory_xact_lock(hashtextextended('agent-agreement:' || v_club::text, 0))
     OR NOT pg_try_advisory_xact_lock(hashtextextended('cashier-hierarchy:' || v_club::text, 0)) THEN
    RAISE EXCEPTION 'promo_cashier_lane_busy' USING ERRCODE = '55P03';
  END IF;
  SELECT array_agg(DISTINCT c.grant_id) INTO v_grants
    FROM public.ca_promo_profit_custody c
    JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id AND w.unlocked_at IS NULL
   WHERE c.club_id = v_club AND c.user_id = v_user AND c.kind = 'player_wallet' AND c.amount > 0;
  PERFORM public.fn_ca_promo_lock_grant_funds(v_grants);
  SELECT m.chip_balance INTO v_balance FROM public.club_members m
   WHERE m.club_id = v_club AND m.user_id = v_user FOR UPDATE;
  PERFORM public.fn_ca_promo_profit_prelock_source(v_club, v_user, 'player_wallet', v_user);
  -- Fees already paid may have met the target. Met winnings are the player's.
  PERFORM set_config('app.ca_promo_fee_state', 'live', true);
  PERFORM public.fn_ca_promo_profit_settle(v_club, v_user);
  IF public.fn_ca_promo_profit_locked_at(v_club, v_user, 'player_wallet', v_user) <= 0 THEN
    RETURN jsonb_build_object('returned', 0, 'reason', 'requirements_met', 'club_id', v_club, 'user_id', v_user);
  END IF;

  FOR r IN
    SELECT c.grant_id, c.entity_id, c.amount, g.funded_from_type, g.funded_from_id, g.club_id
      FROM public.ca_promo_profit_custody c
      JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id AND w.unlocked_at IS NULL
      JOIN public.ca_promo_play_through_grants g ON g.id = c.grant_id
     WHERE c.grant_id = ANY (v_grants) AND c.club_id = v_club AND c.user_id = v_user
       AND c.kind = 'player_wallet' AND c.entity_id = v_user AND c.amount > 0
       AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = c.grant_id)
     ORDER BY g.granted_at, c.grant_id
  LOOP
    v_amount := r.amount;
    IF v_balance IS NULL OR v_balance < v_amount THEN
      RAISE EXCEPTION 'promo_profit_exceeds_wallet' USING ERRCODE = '23514';
    END IF;
    v_fund := r.funded_from_id;
    IF r.funded_from_type = 'union_wallet' THEN
      v_kind := 'union_wallet'; v_label := 'union_wallets.promo_wallet';
      SELECT u.union_id INTO v_fund FROM public.union_wallets u
       WHERE u.union_id = r.funded_from_id OR u.id = r.funded_from_id LIMIT 1;
    ELSIF r.funded_from_type = 'promo_wallet' AND EXISTS (SELECT 1 FROM public.clubs WHERE id = v_fund) THEN
      v_kind := 'promo_wallet'; v_label := 'clubs.promo_balance';
    ELSIF r.funded_from_type = 'promo_wallet' THEN
      v_kind := 'promo_wallet'; v_label := 'agents.promo_wallet_balance';
    ELSE
      RAISE EXCEPTION 'promo_return_original_fund_type_unproven' USING ERRCODE = '23514';
    END IF;
    v_key := 'promo_profit_inactive:' || r.grant_id::text || ':' || gen_random_uuid()::text;

    v_saved := public.fn_ca_ledger_declaration_save(ARRAY['clubs', 'agents', 'club_members', 'union_wallets']);
    SELECT jsonb_object_agg(k, COALESCE(current_setting(k, true), '')) INTO v_context
      FROM unnest(ARRAY['app.ledger_idempotency_key', 'app.ledger_tournament', 'app.ledger_tournament_id',
                        'app.ledger_hand_id', 'app.ledger_settlement', 'app.ledger_correlation']) AS ctx(k);
    FOR v_name IN SELECT jsonb_object_keys(v_context) LOOP
      PERFORM set_config(v_name, '', true);
    END LOOP;
    PERFORM public.fn_ca_declare_ledger('reversal', v_kind, v_fund, NULL, v_key,
      ARRAY['clubs', 'agents', 'club_members', 'union_wallets']);
    PERFORM set_config('app.ledger_counterparty_label', v_label, true);

    UPDATE public.club_members SET chip_balance = chip_balance - v_amount, updated_at = now()
     WHERE club_id = v_club AND user_id = v_user RETURNING chip_balance INTO v_member_after;
    v_fund_after := NULL;
    IF v_label = 'union_wallets.promo_wallet' THEN
      UPDATE public.union_wallets SET promo_wallet = promo_wallet + v_amount, updated_at = now()
       WHERE union_id = v_fund RETURNING promo_wallet INTO v_fund_after;
    ELSIF v_label = 'clubs.promo_balance' THEN
      UPDATE public.clubs SET promo_balance = promo_balance + v_amount, updated_at = now()
       WHERE id = v_fund RETURNING promo_balance INTO v_fund_after;
    ELSE
      UPDATE public.agents SET promo_wallet_balance = promo_wallet_balance + v_amount, updated_at = now()
       WHERE club_id = r.club_id AND user_id = v_fund RETURNING promo_wallet_balance INTO v_fund_after;
    END IF;
    IF v_member_after IS NULL OR v_fund_after IS NULL OR v_member_after <> v_balance - v_amount THEN
      RAISE EXCEPTION 'promo_profit_return_landed_nowhere' USING ERRCODE = '23514';
    END IF;
    v_balance := v_member_after;
    PERFORM public.fn_ca_promo_profit_move_grant(r.grant_id, v_club, v_user, 'player_wallet', v_user,
      NULL, NULL, v_amount, NULL, NULL);
    INSERT INTO public.chip_ledger (performed_by, from_type, from_entity_id, to_type, to_entity_id,
      from_label, to_label, amount, category, club_id, description, idempotency_key)
    VALUES ('2d1cd6c3-5700-4af9-a271-d4863fdab20d'::uuid, 'player_wallet', v_user, v_kind, v_fund,
      'club_members.chip_balance', v_label, v_amount, 'reversal', v_club,
      'Locked Promo Winnings Returned After ' || v_days || ' Days Without Play', v_key)
    RETURNING id INTO v_ledger;
    PERFORM public.fn_ca_ledger_declaration_restore(v_saved);
    FOR v_name IN SELECT jsonb_object_keys(v_context) LOOP
      PERFORM set_config(v_name, v_context ->> v_name, true);
    END LOOP;
    INSERT INTO public.chip_transactions (club_id, from_user_id, amount, transaction_type, notes, metadata, balance_after)
    VALUES (v_club, v_user, v_amount, 'promo_reversal',
      'Locked Promo Winnings Returned After ' || v_days || ' Days Without Play',
      jsonb_build_object('grant_id', r.grant_id, 'reason', 'profit_inactive', 'ledger_id', v_ledger,
        'funded_from_type', v_kind, 'funded_from_id', v_fund), v_member_after);
    IF v_kind = 'union_wallet' THEN
      INSERT INTO public.union_wallet_transactions (union_id, club_id, wallet, direction, amount, balance_after, tx_type, notes)
      VALUES (v_fund, v_club, 'promo_wallet', 'credit', v_amount, v_fund_after, 'promo_reversal',
        'Locked Promo Winnings Returned After ' || v_days || ' Days Without Play');
    END IF;
    v_total := v_total + v_amount;
  END LOOP;

  RETURN jsonb_build_object('returned', v_total, 'club_id', v_club, 'user_id', v_user);
END;
$function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_expire_principal(p_limit integer DEFAULT 100)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- PROMO_HARDENING_20261221 / PROMO_P2_20261221
  r               record;
  n               integer := 0;
  amount_returned numeric := 0;
  reminders_sent  integer := 0;
  dust_closed     integer := 0;
  horse_purged    integer := 0;
  leak_audit      jsonb := '{}'::jsonb;
  heater_alerts   integer := 0;
  profit_expiry   jsonb := '{}'::jsonb;
  scope_club      uuid;
  grants          uuid[];
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'service_role_required' USING ERRCODE = '42501';
  END IF;
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 100 THEN
    RAISE EXCEPTION 'invalid_promo_expiry_batch';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.ca_promo_play_through_settings WHERE id AND enforced_from <= clock_timestamp()) THEN
    RETURN jsonb_build_object('enabled', false, 'wallets', 0, 'returned', 0, 'reminders', 0, 'dust_closed', 0, 'horse_purged', 0);
  END IF;
  IF NOT pg_try_advisory_xact_lock(hashtextextended('promo-principal-product-expiry', 0)) THEN
    RETURN jsonb_build_object('enabled', true, 'already_running', true);
  END IF;
  IF public.fn_platform_frozen() THEN
    RETURN jsonb_build_object('enabled', true, 'frozen', true);
  END IF;

  reminders_sent := public.fn_ca_promo_send_expiry_reminders(p_limit);
  dust_closed := public.fn_ca_promo_close_busted_dust_grants(p_limit);

  -- Bounded horse notification retention & hourly zero-leak watchdog ride the
  -- existing 15-minute promo-principal-product-expiry cron without adding new
  -- pg_cron slots (preserving docs/attestation/cron-roster.tsv).
  BEGIN
    horse_purged := public.fn_ca_purge_horse_notifications(1500);
  EXCEPTION WHEN OTHERS THEN
    horse_purged := 0;
  END;

  IF NOT EXISTS (
    SELECT 1 FROM public.ca_promo_leak_audit_runs lar
     WHERE lar.checked_at >= clock_timestamp() - interval '55 minutes'
  ) THEN
    BEGIN
      leak_audit := public.fn_ca_promo_run_scheduled_leak_audit(2);
    EXCEPTION WHEN OTHERS THEN
      leak_audit := jsonb_build_object('error', left(SQLERRM, 200));
    END;
  END IF;

  -- NEW: tell the owner about a Promo-Only run at 10x (#8).
  BEGIN
    heater_alerts := public.fn_ca_promo_only_heater_scan(25);
  EXCEPTION WHEN OTHERS THEN
    heater_alerts := -1;
    RAISE WARNING 'promo_only_heater_scan_failed: % %', SQLSTATE, SQLERRM;
  END;

  -- NEW: return one idle Promo-Only player's locked winnings (#9). It takes one
  -- club's money locks, so this tick then stops; principal expiry of another
  -- club waits for the next one and the lock order stays the same.
  BEGIN
    profit_expiry := public.fn_ca_promo_expire_inactive_profits(1);
  EXCEPTION WHEN OTHERS THEN
    profit_expiry := jsonb_build_object('error', left(SQLERRM, 200));
    RAISE WARNING 'promo_profit_inactive_expiry_failed: % %', SQLSTATE, SQLERRM;
  END;
  IF profit_expiry ? 'club_id' THEN
    RETURN jsonb_build_object('enabled', true, 'wallets', 0, 'returned', 0, 'reminders', reminders_sent,
      'dust_closed', dust_closed, 'horse_purged', horse_purged, 'leak_audit', leak_audit,
      'heater_alerts', heater_alerts, 'profit_expiry', profit_expiry);
  END IF;

  SELECT g.club_id INTO scope_club
    FROM public.ca_promo_play_through_grants g
   WHERE g.closed_at IS NULL
     AND g.expires_at <= clock_timestamp()
     AND EXISTS (
       SELECT 1 FROM public.ca_promo_principal_custody c
        WHERE c.grant_id = g.id AND c.amount > 0 AND c.kind IN ('player_wallet', 'agent_wallet')
     )
   ORDER BY g.expires_at, g.id
   LIMIT 1;

  IF scope_club IS NULL THEN
    RETURN jsonb_build_object(
      'enabled', true,
      'wallets', 0,
      'returned', 0,
      'reminders', reminders_sent,
      'dust_closed', dust_closed,
      'horse_purged', horse_purged,
      'leak_audit', leak_audit,
      'heater_alerts', heater_alerts,
      'profit_expiry', profit_expiry
    );
  END IF;

  -- One club per bounded transaction keeps the existing financial lock order.
  IF NOT pg_try_advisory_xact_lock(hashtextextended('agent-agreement:' || scope_club::text, 0))
     OR NOT pg_try_advisory_xact_lock(hashtextextended('cashier-hierarchy:' || scope_club::text, 0)) THEN
    RAISE EXCEPTION 'promo_cashier_lane_busy' USING ERRCODE = '55P03';
  END IF;

  SELECT array_agg(id) INTO grants
    FROM (
      SELECT g.id
        FROM public.ca_promo_play_through_grants g
       WHERE g.club_id = scope_club
         AND g.closed_at IS NULL
         AND g.expires_at <= clock_timestamp()
         AND EXISTS (
           SELECT 1 FROM public.ca_promo_principal_custody c
            WHERE c.grant_id = g.id AND c.amount > 0 AND c.kind IN ('player_wallet', 'agent_wallet')
         )
       ORDER BY g.expires_at, g.id
       LIMIT p_limit
    ) selected;

  PERFORM public.fn_ca_promo_lock_grant_funds(COALESCE(grants, ARRAY[]::uuid[]));

  FOR r IN
    SELECT g.id, g.club_id, g.user_id, g.remaining, c.kind
      FROM public.ca_promo_play_through_grants g
      JOIN public.ca_promo_principal_custody c ON c.grant_id = g.id
     WHERE g.id = ANY(grants)
       AND g.closed_at IS NULL
       AND g.expires_at <= clock_timestamp()
       AND c.amount > 0
       AND c.kind IN ('player_wallet', 'agent_wallet')
     ORDER BY g.user_id, g.granted_at, g.id, c.kind
  LOOP
    PERFORM public.fn_ca_promo_play_through_settle(r.club_id, r.user_id);
    amount_returned := amount_returned + public.fn_ca_promo_return_principal(
      r.id, r.kind, 'expired', NULL, 'expiry:' || r.kind || ':' || r.remaining::text
    );
    n := n + 1;
  END LOOP;

  RETURN jsonb_build_object(
    'enabled', true,
    'wallets', n,
    'returned', amount_returned,
    'reminders', reminders_sent,
    'dust_closed', dust_closed,
    'horse_purged', horse_purged,
    'leak_audit', leak_audit,
    'heater_alerts', heater_alerts,
    'profit_expiry', profit_expiry
  );
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_fee_events(p_club uuid, p_user uuid, p_from timestamp with time zone, p_to timestamp with time zone)
 RETURNS TABLE(earned_at timestamp with time zone, fee_credit numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 WITH cash AS MATERIALIZED (
  -- Choose between the member's own postings and the global clock window by
  -- measuring both, at every history size. Until 20261122 a member with 16,385
  -- lifetime fees was sent to the clock window unmeasured: 271 of 558 open
  -- accounts then probed every hand the platform accepted since their first
  -- grant (1,001,547 clocks for 1,483 of their own fees) and timed out inside
  -- hand post-commit envelopes (incident 9408cfd4).
  -- A fee is posted after its hand is accepted, never before it (70,590 of
  -- 70,590 measured; the latest clock trails its posting by 0.24 s), so the
  -- member's postings are read from one day before the earliest instant this
  -- reader can use: the interval start or the enforcement start, whichever is
  -- earlier. Older postings can neither fall in the interval nor be refused.
  WITH posting_floor AS MATERIALIZED (
    SELECT LEAST(p_from,(SELECT enforced_from FROM public.ca_promo_play_through_settings WHERE id))
           - interval '1 day' AS posted_from
  ), member_size AS MATERIALIZED (
    SELECT count(*) AS n FROM (
      SELECT 1 FROM public.rake_attributions
      WHERE player_id=p_user AND created_at>=(SELECT posted_from FROM posting_floor) LIMIT 16385
    ) probe
  ), route AS MATERIALIZED (
    SELECT CASE
      WHEN n<257 THEN false
      ELSE NOT EXISTS (
        SELECT 1 FROM public.hand_atomic_commits c WHERE c.committed_at>=p_from AND c.committed_at<p_to
        OFFSET (SELECT n FROM member_size) LIMIT 1
      ) AND NOT EXISTS (
        SELECT 1 FROM public.ca_promo_cash_hand_clocks c WHERE c.accepted_at>=p_from AND c.accepted_at<p_to
        OFFSET (SELECT n FROM member_size) LIMIT 1
      )
    END AS use_clock_window FROM member_size
  )
  SELECT COALESCE(h.accepted_at,CASE WHEN isfinite(original.committed_at) THEN original.committed_at END,a.created_at) AS earned_at,
    CASE WHEN h.hand_id IS NULL AND (original.committed_at IS NULL OR NOT isfinite(original.committed_at))
      AND a.rake_amount<>0 AND a.created_at>=(SELECT enforced_from FROM public.ca_promo_play_through_settings WHERE id)
      THEN public.fn_ca_promo_cash_fee_clock_missing(a.hand_id) ELSE a.rake_amount END AS fee_credit
  FROM public.rake_attributions a
  LEFT JOIN public.ca_promo_cash_hand_clocks h ON h.hand_id=a.hand_id
  LEFT JOIN LATERAL (
    SELECT o.committed_at FROM public.hand_atomic_commits o
    WHERE h.hand_id IS NULL AND o.hand_id=a.hand_id
    LIMIT 1
  ) original ON true
  WHERE NOT (SELECT use_clock_window FROM route) AND a.player_id=p_user AND a.club_id=p_club
    AND a.created_at>=(SELECT posted_from FROM posting_floor)
    AND (a.created_at<p_to OR h.accepted_at<p_to OR original.committed_at<p_to)
  UNION ALL
  SELECT by_clock.earned_at,by_clock.fee_credit FROM (
    -- A retained clock outranks the original commit, even if that commit is
    -- outside the interval or was pruned. Seek by the actual earned timestamp.
    SELECT clock.earned_at,a.rake_amount AS fee_credit
    FROM (
      SELECT h.hand_id,h.accepted_at AS earned_at
      FROM public.ca_promo_cash_hand_clocks h
      WHERE h.accepted_at>=p_from AND h.accepted_at<p_to
      UNION ALL
      SELECT original.hand_id,original.committed_at
      FROM public.hand_atomic_commits original
      WHERE original.committed_at>=p_from AND original.committed_at<p_to
        AND isfinite(original.committed_at)
        AND NOT EXISTS(SELECT 1 FROM public.ca_promo_cash_hand_clocks h
                       WHERE h.hand_id=original.hand_id)
      -- Visit adjacent B-tree keys together across the global time window.
      ORDER BY hand_id
    ) clock
    CROSS JOIN LATERAL (
      -- Probe the unique (hand_id,player_id) key for each clock in the window.
      -- Keep the parameterized lookup so a skewed player cardinality cannot
      -- pull that player's entire attribution history through both clock joins.
      SELECT r.rake_amount FROM public.rake_attributions r
      WHERE r.hand_id=clock.hand_id AND r.player_id=p_user AND r.club_id=p_club
      OFFSET 0
    ) a
    UNION ALL
    -- Without either clock the attribution timestamp is the legacy fallback.
    -- A nonzero post-enforcement fee with no clock must still refuse even
    -- when its posting predates this grant. Retain the materialization barrier
    -- so the caller's earned-at filter cannot erase the integrity check.
    SELECT a.created_at,
      CASE WHEN a.rake_amount<>0 AND a.created_at>=s.enforced_from
           THEN public.fn_ca_promo_cash_fee_clock_missing(a.hand_id)
           ELSE a.rake_amount END
    FROM public.rake_attributions a
    CROSS JOIN (SELECT (SELECT enforced_from FROM public.ca_promo_play_through_settings WHERE id) AS enforced_from) s
    WHERE a.player_id=p_user AND a.club_id=p_club
      AND a.created_at>=LEAST(p_from,s.enforced_from) AND a.created_at<p_to
      AND NOT EXISTS(SELECT 1 FROM public.ca_promo_cash_hand_clocks h WHERE h.hand_id=a.hand_id)
      AND NOT EXISTS(SELECT 1 FROM public.hand_atomic_commits original WHERE original.hand_id=a.hand_id
                     AND isfinite(original.committed_at))
    UNION ALL
    -- The old upper bound also admitted a missing clock with a minus-infinity
    -- original before p_to even when its attribution was posted later.
    SELECT a.created_at,public.fn_ca_promo_cash_fee_clock_missing(a.hand_id)
    FROM public.hand_atomic_commits original
    JOIN public.rake_attributions a ON a.hand_id=original.hand_id
    WHERE original.committed_at='-infinity'::timestamptz AND original.committed_at<p_to
      AND a.created_at>=p_to AND a.created_at>=(SELECT enforced_from FROM public.ca_promo_play_through_settings WHERE id)
      AND a.player_id=p_user AND a.club_id=p_club AND a.rake_amount<>0
      AND NOT EXISTS(SELECT 1 FROM public.ca_promo_cash_hand_clocks h WHERE h.hand_id=original.hand_id)
  ) by_clock WHERE (SELECT use_clock_window FROM route)
 ), sources AS MATERIALIZED (
  SELECT s.id,s.rake_record_id,s.tournament_id,s.charged_at,s.rake_credit
   FROM public.accounting_tournament_fee_sources s
   WHERE s.club_id=p_club AND s.player_id=p_user AND s.charged_at>=p_from AND s.charged_at<p_to AND NOT EXISTS(SELECT 1 FROM public.ca_promo_event_fee_consumption_receipts fee WHERE fee.charge_ledger_id=s.source_charge_ledger_id)
 ), unregistered AS MATERIALIZED (
  SELECT u.tournament_id,u.fee_source_rake_record_ids,r.metadata
   FROM public.tournament_unregistration_receipts u
   CROSS JOIN LATERAL unnest(u.fee_reversal_ids) n(id)
   JOIN public.rake_records r ON r.id=n.id
   WHERE u.user_id=p_user AND u.fees_reversed>0
    AND u.tournament_id IN(SELECT s.tournament_id FROM sources s)
    AND r.tournament_id=u.tournament_id AND r.is_tournament AND r.rake_amount<0
    AND r.source='fn_unregister_from_tournament' AND r.metadata->>'user_id'=p_user::text
 ), cancelled AS MATERIALIZED (
  SELECT c.tournament_id,r.metadata FROM public.tournament_cancellation_receipts c
   CROSS JOIN LATERAL unnest(c.fee_reversal_ids) n(id)
   JOIN public.rake_records r ON r.id=n.id
   WHERE c.total_rake_after=0 AND c.fees_reversed=c.total_rake_before
    AND c.tournament_id IN(SELECT s.tournament_id FROM sources s)
    AND r.tournament_id=c.tournament_id AND r.is_tournament AND r.rake_amount<0
    AND r.source IN('atomic_cancel_tournament','operator_abort_tournament')
    AND r.metadata->>'user_id'=p_user::text
 )
 SELECT c.earned_at,c.fee_credit FROM cash c WHERE c.earned_at>=p_from AND c.earned_at<p_to
 UNION ALL
 SELECT s.charged_at,s.rake_credit FROM sources s
  WHERE NOT EXISTS(SELECT 1 FROM unregistered u WHERE u.tournament_id=s.tournament_id
   AND s.rake_record_id=ANY(u.fee_source_rake_record_ids)
   AND (u.metadata->>'original_rake_record_id'=s.rake_record_id::text
    OR COALESCE((u.metadata->'original_rake_record_ids') ? s.rake_record_id::text,false)))
  AND NOT EXISTS(SELECT 1 FROM cancelled c WHERE c.tournament_id=s.tournament_id
   AND (c.metadata->>'original_rake_record_id'=s.rake_record_id::text
    OR COALESCE((c.metadata->'original_rake_record_ids') ? s.rake_record_id::text,false)))
 UNION ALL SELECT paid.earned_at,paid.fee_credit FROM public.fn_ca_promo_original_entry_fee_events(p_club,p_user,p_from,p_to) paid;
$function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_fee_state_ensure(p_club uuid, p_user uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 IF COALESCE(current_setting('app.ca_promo_fee_state',true),'')='live' THEN RETURN;END IF;
 IF public.fn_ca_promo_fee_state_is_current(p_club,p_user) THEN RETURN;END IF;
 PERFORM public.fn_ca_promo_fee_state_refresh(p_club,p_user);
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_fee_state_is_current(p_club uuid, p_user uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 SELECT COALESCE(current_setting('app.ca_promo_fee_state',true),'') IS DISTINCT FROM 'live'
  AND EXISTS(SELECT 1 FROM public.ca_promo_fee_state_cache k
   WHERE k.club_id=p_club AND k.user_id=p_user
    AND k.valid_until>clock_timestamp()
    AND k.computed_at>clock_timestamp()-interval '2 hours'
    AND k.signature=public.fn_ca_promo_fee_state_signature(p_club,p_user));
$function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_fee_state_refresh(p_club uuid, p_user uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_at timestamptz:=clock_timestamp();v_sig text;v_rows jsonb;v_until timestamptz;
BEGIN
 IF p_club IS NULL OR p_user IS NULL THEN RETURN false;END IF;
 -- One writer per account and never a queue: a second caller reads live.
 IF NOT pg_try_advisory_xact_lock(hashtextextended('ca_promo_fee_state_cache:'||p_club::text||':'||p_user::text,0)) THEN RETURN false;END IF;
 v_sig:=public.fn_ca_promo_fee_state_signature(p_club,p_user);
 SELECT COALESCE(jsonb_agg(to_jsonb(s)-'ord' ORDER BY s.ord),'[]'::jsonb) INTO v_rows
  FROM(SELECT x.*,row_number() OVER() ord FROM public.fn_ca_promo_shared_fee_state_live(p_club,p_user) x)s;
 SELECT COALESCE(min(g.expires_at),'infinity'::timestamptz) INTO v_until FROM public.ca_promo_play_through_grants g
  WHERE g.club_id=p_club AND g.user_id=p_user AND g.expires_at>v_at;
 INSERT INTO public.ca_promo_fee_state_cache AS k(club_id,user_id,computed_at,valid_until,signature,state)
  VALUES(p_club,p_user,v_at,v_until,v_sig,v_rows)
  ON CONFLICT(club_id,user_id) DO UPDATE SET computed_at=EXCLUDED.computed_at,valid_until=EXCLUDED.valid_until,
   signature=EXCLUDED.signature,state=EXCLUDED.state;
 RETURN true;
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_fee_state_signature(p_club uuid, p_user uuid)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 SELECT md5(
   'v2_4x_all_2x_profit|' ||
   COALESCE(
     (SELECT sum(c.amount)::text
        FROM public.ca_promo_profit_custody c
        JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id
       WHERE c.club_id = p_club
         AND c.user_id = p_user
         AND c.amount > 0
         AND w.unlocked_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = c.grant_id)),
     '0'
   ) || '|' ||
   COALESCE(string_agg(jsonb_build_array(
     g.id, g.amount, g.fee_target, g.closed_at, g.close_reason, g.expires_at,
     w.unlocked_at, o.overridden_at, p.id, p.source_kind, p.activated_at, p.closed_at,
     CASE WHEN g.expires_at <= clock_timestamp()
          THEN EXISTS(SELECT 1 FROM public.ca_promo_profit_custody c WHERE c.grant_id = g.id AND c.amount > 0)
     END)::text,
     ';' ORDER BY p.activated_at, p.id), '')
 )
 FROM public.ca_promo_profit_fee_phases p
 JOIN public.ca_promo_play_through_grants g ON g.id = p.grant_id
 JOIN public.ca_promo_profit_gates w ON w.grant_id = g.id
 LEFT JOIN public.ca_promo_profit_overrides o ON o.grant_id = g.id
 WHERE g.club_id = p_club AND g.user_id = p_user;
$function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_fund_from_balance(p_ledger uuid, p_before numeric, p_kind text, p_entity uuid, p_covered numeric DEFAULT 0)
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE ticket_receipt uuid; ticket_grant uuid;
 l public.chip_ledger%ROWTYPE;prior public.ca_promo_funding_custody_receipts%ROWTYPE;
 ids uuid[];active_ids uuid[];expired_ids uuid[];locked numeric:=0;expired numeric:=0;requested numeric;moved numeric:=0;
BEGIN
 SELECT * INTO STRICT l FROM public.chip_ledger WHERE id=p_ledger;
 IF l.from_type NOT IN('player_wallet','agent_wallet') OR l.amount<=0 OR l.club_id IS NULL
  OR COALESCE(l.status,'posted')<>'posted' OR p_before IS NULL OR p_before<l.amount
  OR p_before::text IN('NaN','Infinity','-Infinity') OR p_entity IS NULL
  OR p_covered IS NULL OR p_covered<0 OR p_covered>l.amount THEN
  RAISE EXCEPTION 'original_promo_funding_balance_required'; END IF;
 SELECT * INTO prior FROM public.ca_promo_funding_custody_receipts WHERE ledger_id=l.id;
 IF FOUND THEN
  IF prior.source_balance_before IS DISTINCT FROM p_before OR prior.destination_kind IS DISTINCT FROM p_kind
   OR prior.destination_id IS DISTINCT FROM p_entity OR prior.covered_amount IS DISTINCT FROM p_covered THEN RAISE EXCEPTION 'original_promo_funding_receipt_conflict'; END IF;
  RETURN prior.principal_moved;
 END IF;
 PERFORM public.fn_ca_promo_profit_prelock_source(l.club_id,l.from_entity_id,l.from_type,l.from_entity_id);
 -- 20261119175942: when the source wallet holds zero open-grant principal custody,
 -- locked = expired = moved = 0 identically; skip settle and fee-history scan.
 IF EXISTS(SELECT 1 FROM public.ca_promo_play_through_settings WHERE id AND enforced_from<=clock_timestamp())
  AND EXISTS(SELECT 1 FROM public.ca_promo_principal_custody c
   JOIN public.ca_promo_play_through_grants g ON g.id=c.grant_id
   WHERE g.club_id=l.club_id AND g.user_id=l.from_entity_id
    AND g.closed_at IS NULL AND c.kind=l.from_type
    AND c.entity_id=l.from_entity_id AND c.amount>0) THEN
  PERFORM public.fn_ca_promo_play_through_settle(l.club_id,l.from_entity_id);
  SELECT array_agg(s.grant_id),array_agg(s.grant_id) FILTER(WHERE s.state='locked'),
   array_agg(s.grant_id) FILTER(WHERE s.state='expired_pending') INTO ids,active_ids,expired_ids
   FROM public.fn_ca_promo_play_through_state(l.club_id,l.from_entity_id) s
   WHERE s.state IN('locked','expired_pending');
  SELECT COALESCE(sum(c.amount),0),COALESCE(sum(c.amount) FILTER(WHERE c.grant_id=ANY(expired_ids)),0)
   INTO locked,expired FROM public.ca_promo_principal_custody c
   WHERE c.grant_id=ANY(ids) AND c.kind=l.from_type AND c.entity_id=l.from_entity_id;
  -- Table exits remain unconditional. A new admission cannot renew expired
  -- principal while its original fund return awaits the bounded expiry tick.
  IF p_kind IN('table_stack','pending_addon','event') AND l.amount>p_before-expired THEN
   RAISE EXCEPTION 'Expired Promo Is Awaiting Return To Its Original Fund. Use Your Cashable Chips Or Unexpired Promo For A New Entry.'
    USING ERRCODE='P0001',HINT='expired_promo_cannot_fund_new_play';
  END IF;
  IF p_kind='event' AND l.category='tournament_buyin' THEN
   ticket_receipt:=NULLIF(current_setting('app.ca_promo_ticket_receipt',true),'')::uuid;
  END IF;
  IF ticket_receipt IS NOT NULL THEN
   -- A context value alone is never proof. Require the holder's exact admission
   -- receipt, its live grant and the escrow release for this ticket.
   SELECT g.id INTO STRICT ticket_grant FROM public.chip_transactions r
   JOIN public.ca_promo_play_through_grants g
     ON g.source_ref='promo_ticket_redeem:'||(r.metadata->>'ticket_id')
   JOIN public.chip_ledger x ON x.id=g.source_ledger_id
   WHERE r.id=ticket_receipt AND r.transaction_type='tournament_ticket_redeem'
    AND r.metadata->>'reason'='tournament_entry' AND r.metadata->>'promo_chip_buy_in'='true'
    AND r.metadata->>'target_tournament_id'=p_entity::text AND l.to_entity_id=p_entity
    AND r.club_id=l.club_id AND r.to_user_id=l.from_entity_id AND r.amount=l.amount
    AND l.from_type='player_wallet' AND l.to_type='prize_liability'
    AND g.user_id=r.to_user_id AND g.club_id=r.club_id AND g.amount=r.amount
    AND g.source_kind='promo_ticket_redeem' AND g.id=ANY(active_ids)
    AND x.category='ticket_redeem' AND x.from_type='escrow'
    AND x.from_entity_id::text=r.metadata->>'ticket_id' AND x.to_type=l.from_type
    AND x.to_entity_id=r.to_user_id AND x.club_id=r.club_id AND x.amount=l.amount;
   active_ids:=ARRAY[ticket_grant];
   requested:=l.amount;
  ELSE
   requested:=LEAST(locked,GREATEST(l.amount-GREATEST(p_before-locked,0),0));
  END IF;
  moved:=public.fn_ca_promo_move_selected_custody(l.club_id,l.from_entity_id,l.from_type,l.from_entity_id,p_kind,p_entity,requested,'spent',
   CASE WHEN p_kind IN('table_stack','pending_addon','event') THEN active_ids ELSE ids END);
 END IF;
 IF ticket_receipt IS NOT NULL AND moved IS DISTINCT FROM l.amount THEN
  RAISE EXCEPTION 'incomplete_promo_ticket_principal';
 END IF;
 INSERT INTO public.ca_promo_funding_custody_receipts(ledger_id,source_balance_before,amount,covered_amount,destination_kind,destination_id,principal_before,principal_moved)
  VALUES(l.id,p_before,l.amount,p_covered,p_kind,p_entity,locked,moved);
 RETURN moved;
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_integrity_consume_entry_fee(p_charge uuid)
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE paid public.ca_promo_event_fee_consumption_receipts%ROWTYPE;
 h numeric;needed numeric;leftover numeric;n numeric;r record;total numeric:=0;
BEGIN
 SELECT held_fee INTO total FROM public.ca_promo_integrity_fee_spends WHERE charge_ledger_id=p_charge;
 IF FOUND THEN RETURN total; END IF;total:=0;
 -- The original exact-entitlement owner freezes price, P, earner and gross
 -- fee independently of earning agreements. Its callback runs P before H.
 SELECT * INTO paid FROM public.ca_promo_event_fee_consumption_receipts WHERE charge_ledger_id=p_charge;
 IF NOT FOUND THEN RETURN 0; END IF;
 SELECT COALESCE(sum(original_amount),0) INTO h FROM public.ca_promo_integrity_event_lots WHERE charge_ledger_id=p_charge;
 IF h<=0 THEN RETURN 0; END IF;
 PERFORM 1 FROM public.tournament_refund_entitlements WHERE id=paid.entitlement_id FOR UPDATE;
 SELECT held_fee INTO total FROM public.ca_promo_integrity_fee_spends WHERE charge_ledger_id=p_charge;
 IF FOUND THEN RETURN total; END IF;total:=0;
 IF paid.original_promo+h>paid.charge_amount OR EXISTS(SELECT 1 FROM public.ca_promo_integrity_event_lots x
  WHERE x.charge_ledger_id=p_charge AND (x.club_id IS DISTINCT FROM paid.club_id OR x.user_id IS DISTINCT FROM paid.player_id)) THEN RAISE EXCEPTION 'integrity_original_entry_fee_funding_invalid'; END IF;
 needed:=LEAST(h,GREATEST(round(paid.gross_fee*(paid.original_promo+h)/paid.charge_amount,2)-round(paid.gross_fee*paid.original_promo/paid.charge_amount,2),0));
 PERFORM 1 FROM public.ca_promo_integrity_cases k WHERE k.id IN(SELECT case_id FROM public.ca_promo_integrity_event_lots WHERE charge_ledger_id=p_charge) ORDER BY k.id FOR UPDATE;
 leftover:=needed;
 FOR r IN SELECT x.* FROM public.ca_promo_integrity_event_lots x WHERE x.charge_ledger_id=p_charge
  ORDER BY x.case_id FOR UPDATE LOOP
  EXIT WHEN leftover<=0;n:=LEAST(r.remaining,leftover);
  IF n>0 THEN
   UPDATE public.ca_promo_integrity_custody SET amount=amount-n WHERE case_id=r.case_id AND club_id=r.club_id AND user_id=r.user_id AND kind='event' AND entity_id=r.tournament_id AND amount>=n;
   IF NOT FOUND THEN RAISE EXCEPTION 'integrity_fee_has_no_original_event_principal'; END IF;
   UPDATE public.ca_promo_integrity_event_lots SET remaining=remaining-n WHERE case_id=r.case_id AND charge_ledger_id=p_charge;
   INSERT INTO public.ca_promo_integrity_fee_slices VALUES(p_charge,r.case_id,n);
   total:=total+n;leftover:=leftover-n;
  END IF;
 END LOOP;
 IF leftover>0 AND EXISTS(SELECT 1 FROM public.ca_promo_integrity_event_lots x WHERE x.charge_ledger_id=p_charge
 ) THEN RAISE EXCEPTION 'integrity_entry_fee_exceeds_surviving_original_principal'; END IF;
 INSERT INTO public.ca_promo_integrity_fee_spends VALUES(p_charge,paid.entitlement_id,paid.gross_fee,total);
 RETURN total;
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_integrity_guard_exit(p_ledger uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE l public.chip_ledger%ROWTYPE;held numeric;promo numeric;balance numeric;
BEGIN
 SELECT * INTO STRICT l FROM public.chip_ledger WHERE id=p_ledger;
 IF l.from_type NOT IN('player_wallet','agent_wallet') THEN RETURN; END IF;
 held:=public.fn_ca_promo_integrity_locked_at(l.club_id,l.from_entity_id,l.from_type,l.from_entity_id);
 IF held<=0 THEN RETURN; END IF;
 promo:=public.fn_ca_promo_locked_at(l.club_id,l.from_entity_id,l.from_type,l.from_entity_id);
 IF l.from_type='agent_wallet' THEN
  SELECT agent_wallet_balance INTO balance FROM public.agents WHERE club_id=l.club_id AND user_id=l.from_entity_id;
 ELSE
  SELECT chip_balance INTO balance FROM public.club_members WHERE club_id=l.club_id AND user_id=l.from_entity_id;
 END IF;
 IF COALESCE(balance,0)<promo+held THEN
  RAISE EXCEPTION 'Integrity Review: % Chips Stay Held Until The Club Reviews Their Source.',trim(to_char(held,'FM999999999990.00'))
   USING ERRCODE='P0001',HINT='promo_integrity_review_hold';
 END IF;
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_integrity_immutable()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN RAISE EXCEPTION 'original_integrity_evidence_is_immutable' USING ERRCODE='23514';END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_integrity_is_conserved()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE original numeric;held numeric;
BEGIN
 SELECT amount INTO original FROM public.ca_promo_integrity_cases WHERE id=NEW.case_id;
 SELECT COALESCE(sum(amount),0) INTO held FROM public.ca_promo_integrity_custody WHERE case_id=NEW.case_id;
 IF original IS NULL OR held>original THEN RAISE EXCEPTION 'integrity_principal_is_not_conserved' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_integrity_locked_at(p_club uuid, p_user uuid, p_kind text, p_entity uuid)
 RETURNS numeric
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 SELECT COALESCE(sum(c.amount),0) FROM public.ca_promo_integrity_custody c
 WHERE c.club_id=p_club AND c.user_id=p_user AND c.kind=p_kind AND c.entity_id=p_entity AND c.amount>0
 AND NOT EXISTS(SELECT 1 FROM public.ca_promo_integrity_releases r WHERE r.case_id=c.case_id);
$function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_integrity_move(p_club uuid, p_user uuid, p_from text, p_from_id uuid, p_to text, p_to_id uuid, p_amount numeric, p_to_club uuid DEFAULT NULL::uuid, p_to_user uuid DEFAULT NULL::uuid)
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE r record;n numeric;leftover numeric:=p_amount;moved numeric:=0;
BEGIN
 IF p_amount IS NULL OR p_amount<0 OR p_amount::text IN('NaN','Infinity','-Infinity')
  OR (p_to IS NULL) IS DISTINCT FROM (p_to_id IS NULL) THEN RAISE EXCEPTION 'invalid_integrity_position_movement'; END IF;
 IF p_to=p_from AND p_to_id=p_from_id AND COALESCE(p_to_club,p_club)=p_club AND COALESCE(p_to_user,p_user)=p_user THEN RETURN 0; END IF;
 PERFORM 1 FROM public.ca_promo_integrity_cases k WHERE k.id IN(
  SELECT c.case_id FROM public.ca_promo_integrity_custody c WHERE c.club_id=p_club AND c.user_id=p_user
   AND c.kind=p_from AND c.entity_id=p_from_id AND c.amount>0) ORDER BY k.id FOR UPDATE;
 FOR r IN SELECT c.* FROM public.ca_promo_integrity_custody c WHERE c.club_id=p_club AND c.user_id=p_user
  AND c.kind=p_from AND c.entity_id=p_from_id AND c.amount>0
  AND NOT EXISTS(SELECT 1 FROM public.ca_promo_integrity_releases x WHERE x.case_id=c.case_id)
  ORDER BY c.case_id LOOP
  EXIT WHEN leftover<=0;n:=LEAST(r.amount,leftover);
  PERFORM public.fn_ca_promo_profit_follow_integrity(r.case_id,p_club,p_user,p_from,p_from_id,p_to,p_to_id,COALESCE(p_to_club,p_club),COALESCE(p_to_user,p_user),r.amount,n);
  UPDATE public.ca_promo_integrity_custody SET amount=amount-n
   WHERE case_id=r.case_id AND club_id=p_club AND user_id=p_user AND kind=p_from AND entity_id=p_from_id;
  IF p_to IS NOT NULL THEN
   INSERT INTO public.ca_promo_integrity_custody VALUES(r.case_id,COALESCE(p_to_club,p_club),COALESCE(p_to_user,p_user),p_to,p_to_id,n)
    ON CONFLICT(case_id,club_id,user_id,kind,entity_id) DO UPDATE SET amount=public.ca_promo_integrity_custody.amount+EXCLUDED.amount;
  END IF;
  moved:=moved+n;leftover:=leftover-n;
 END LOOP;
 RETURN moved;
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_integrity_on_entry_loss()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 PERFORM public.fn_ca_promo_integrity_retire_event_lots(NEW.tournament_id,NEW.club_id,NEW.user_id,NEW.charge_ledger_ids,'busted',NEW.candidate_id);
 RETURN NULL;
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_integrity_on_funding()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE l public.chip_ledger%ROWTYPE;held numeric;n numeric;
BEGIN
 PERFORM public.fn_ca_promo_profit_snapshot_funding(NEW.ledger_id);
 SELECT * INTO STRICT l FROM public.chip_ledger WHERE id=NEW.ledger_id;
 held:=public.fn_ca_promo_integrity_locked_at(l.club_id,l.from_entity_id,l.from_type,l.from_entity_id);
 IF held+NEW.principal_before>NEW.source_balance_before THEN RAISE EXCEPTION 'restricted_principal_exceeds_original_balance'; END IF;
 n:=LEAST(held,GREATEST(NEW.amount-GREATEST(NEW.source_balance_before-NEW.principal_before-held,0),0));
 -- Never allocate an unrelated integrity hold on top of a fully funded entry.
 IF NEW.destination_kind='event' AND NEW.principal_moved=NEW.amount THEN n:=0; END IF;
 n:=public.fn_ca_promo_integrity_move(l.club_id,l.from_entity_id,l.from_type,l.from_entity_id,
  NEW.destination_kind,NEW.destination_id,n);
 INSERT INTO public.ca_promo_integrity_funding VALUES(l.id,held,n);
 IF NEW.destination_kind='event' THEN PERFORM public.fn_ca_promo_integrity_record_event(l.id); END IF;
 RETURN NULL;
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_integrity_on_pending()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE f public.cash_participant_funding_receipts%ROWTYPE;a public.cash_funding_application_receipts%ROWTYPE;
 held numeric;n numeric;place uuid;unused numeric;
BEGIN
 PERFORM public.fn_ca_promo_profit_snapshot_pending(NEW.pending_addon_id);
 SELECT * INTO STRICT a FROM public.cash_funding_application_receipts WHERE pending_addon_id=NEW.pending_addon_id;
 SELECT * INTO STRICT f FROM public.cash_participant_funding_receipts WHERE id=a.funding_receipt_id;
 held:=public.fn_ca_promo_integrity_locked_at(f.funding_club_id,f.user_id,'pending_addon',NEW.pending_addon_id);
 IF held+NEW.principal_before>f.amount THEN RAISE EXCEPTION 'restricted_pending_principal_exceeds_original_funding'; END IF;
 n:=LEAST(held,GREATEST(a.applied-GREATEST(f.amount-NEW.principal_before-held,0),0));
 IF n>0 THEN
  SELECT s.table_id INTO STRICT place FROM public.table_seats s WHERE s.occupancy_id=a.applied_occupancy_id AND s.user_id=f.user_id;
  unused:=public.fn_ca_promo_integrity_move(f.funding_club_id,f.user_id,'pending_addon',NEW.pending_addon_id,'table_stack',place,n);
 END IF;
 unused:=public.fn_ca_promo_integrity_move(f.funding_club_id,f.user_id,'pending_addon',NEW.pending_addon_id,'player_wallet',f.user_id,held-n);
 RETURN NULL;
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_integrity_realize_event(p_ledger uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE source_club uuid;l public.chip_ledger%ROWTYPE;e public.tournament_refund_entitlements%ROWTYPE;r record;remaining_credit numeric;n numeric;total numeric:=0;refund_id text;
BEGIN
 SELECT * INTO STRICT l FROM public.chip_ledger WHERE id=p_ledger;
 source_club:=l.club_id;
 IF l.category IN('refund','tournament_refund') AND NULLIF(current_setting('app.ca_promo_refund_entitlement',true),'') IS NOT NULL THEN
  SELECT f.club_id INTO source_club FROM public.tournament_refund_entitlements original
   JOIN public.ca_promo_event_fee_consumption_receipts f ON f.entitlement_id=original.id AND f.charge_ledger_id=original.source_ledger_id
   WHERE original.id=NULLIF(current_setting('app.ca_promo_refund_entitlement',true),'')::uuid
    AND original.tournament_id=l.from_entity_id AND original.user_id=l.to_entity_id AND original.refund_wallet_club_id=l.club_id
    AND f.player_id=original.user_id AND f.charge_amount=original.gross;
  IF source_club IS NULL THEN
   IF EXISTS(SELECT 1 FROM public.ca_promo_integrity_event_lots x JOIN public.tournament_refund_entitlements original ON original.source_ledger_id=x.charge_ledger_id
    WHERE original.id=NULLIF(current_setting('app.ca_promo_refund_entitlement',true),'')::uuid AND original.tournament_id=l.from_entity_id AND original.user_id=l.to_entity_id AND x.remaining>0
     AND NOT EXISTS(SELECT 1 FROM public.ca_promo_integrity_releases z WHERE z.case_id=x.case_id)) THEN RAISE EXCEPTION 'original_H_refund_earning_scope_missing';END IF;
   source_club:=l.club_id;
  END IF;
 END IF;

 IF EXISTS(SELECT 1 FROM public.ca_promo_integrity_event_receipts WHERE ledger_id=l.id) THEN RETURN; END IF;
 IF l.from_type<>'prize_liability' OR l.to_type<>'player_wallet' OR l.amount<=0 THEN RAISE EXCEPTION 'original_integrity_event_credit_required'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.ca_promo_integrity_event_lots x WHERE x.tournament_id=l.from_entity_id AND x.club_id=source_club
  AND x.user_id=l.to_entity_id AND x.remaining>0 AND NOT EXISTS(SELECT 1 FROM public.ca_promo_integrity_releases z WHERE z.case_id=x.case_id)) THEN
  INSERT INTO public.ca_promo_integrity_event_receipts VALUES(l.id,0);RETURN; END IF;
 remaining_credit:=l.amount-(SELECT principal FROM public.ca_promo_event_realization_receipts WHERE ledger_id=l.id);
 IF remaining_credit IS NULL OR remaining_credit<0 THEN RAISE EXCEPTION 'original_promo_event_realization_required'; END IF;
 IF l.category IN('refund','tournament_refund') THEN
  refund_id:=NULLIF(current_setting('app.ca_promo_refund_entitlement',true),'');
  IF refund_id IS NULL THEN INSERT INTO public.ca_promo_integrity_event_receipts VALUES(l.id,0);RETURN; END IF;
  SELECT * INTO e FROM public.tournament_refund_entitlements WHERE id=refund_id::uuid;
  IF e.id IS NULL OR e.tournament_id IS DISTINCT FROM l.from_entity_id OR e.user_id IS DISTINCT FROM l.to_entity_id
   OR e.refund_wallet_club_id IS DISTINCT FROM l.club_id OR e.gross IS DISTINCT FROM l.amount THEN
   RAISE EXCEPTION 'integrity_refund_entitlement_does_not_match_credit'; END IF;
 END IF;
 PERFORM 1 FROM public.ca_promo_integrity_cases c WHERE c.id IN(
  SELECT x.case_id FROM public.ca_promo_integrity_event_lots x WHERE x.tournament_id=l.from_entity_id
   AND x.club_id=source_club AND x.user_id=l.to_entity_id AND x.remaining>0) ORDER BY c.id FOR UPDATE;
 FOR r IN SELECT x.* FROM public.ca_promo_integrity_event_lots x WHERE x.tournament_id=l.from_entity_id
  AND x.club_id=source_club AND x.user_id=l.to_entity_id AND x.remaining>0
  AND (e.id IS NULL OR x.charge_ledger_id=e.source_ledger_id)
  AND NOT EXISTS(SELECT 1 FROM public.ca_promo_integrity_releases z WHERE z.case_id=x.case_id)
  ORDER BY x.case_id,x.charge_ledger_id FOR UPDATE LOOP
  EXIT WHEN remaining_credit<=0;n:=LEAST(r.remaining,remaining_credit);
  UPDATE public.ca_promo_integrity_custody SET amount=amount-n WHERE case_id=r.case_id AND club_id=source_club
   AND user_id=l.to_entity_id AND kind='event' AND entity_id=l.from_entity_id AND amount>=n;
  IF NOT FOUND THEN RAISE EXCEPTION 'integrity_event_lot_has_no_original_principal'; END IF;
  INSERT INTO public.ca_promo_integrity_custody VALUES(r.case_id,l.club_id,l.to_entity_id,'player_wallet',l.to_entity_id,n)
   ON CONFLICT(case_id,club_id,user_id,kind,entity_id) DO UPDATE SET amount=public.ca_promo_integrity_custody.amount+EXCLUDED.amount;
  UPDATE public.ca_promo_integrity_event_lots SET remaining=remaining-n WHERE case_id=r.case_id AND charge_ledger_id=r.charge_ledger_id;
  total:=total+n;remaining_credit:=remaining_credit-n;
 END LOOP;
 INSERT INTO public.ca_promo_integrity_event_receipts VALUES(l.id,total);
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_integrity_record_event(p_ledger uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE l public.chip_ledger%ROWTYPE;r record;n numeric;uid uuid;scope_club uuid;captured numeric;prior numeric;total numeric:=0;
BEGIN
 SELECT * INTO STRICT l FROM public.chip_ledger WHERE id=p_ledger;
 SELECT identity.club_id,identity.user_id INTO scope_club,uid FROM public.fn_ca_promo_entry_charge_identity(l.id) identity;
 IF l.to_type<>'prize_liability' OR l.from_type NOT IN('player_wallet','agent_wallet','escrow','prize_liability')
  OR uid IS NULL OR scope_club IS NULL OR l.amount<=0 OR COALESCE(l.status,'posted')<>'posted' THEN RAISE EXCEPTION 'original_integrity_event_charge_required'; END IF;
 SELECT principal_moved INTO captured FROM public.ca_promo_integrity_funding WHERE ledger_id=l.id;
 IF captured IS NULL THEN RAISE EXCEPTION 'original_integrity_event_funding_required'; END IF;
 SELECT sum(original_amount) INTO prior FROM public.ca_promo_integrity_event_lots WHERE charge_ledger_id=l.id;
 IF prior IS NOT NULL THEN
  IF prior IS DISTINCT FROM captured THEN RAISE EXCEPTION 'original_integrity_event_slice_conflict'; END IF;PERFORM public.fn_ca_promo_integrity_consume_entry_fee(l.id);
 PERFORM public.fn_ca_promo_profit_finish_entry_fee(l.id);RETURN; END IF;
 FOR r IN SELECT c.* FROM public.ca_promo_integrity_custody c WHERE c.club_id=scope_club AND c.user_id=uid
  AND c.kind='event' AND c.entity_id=l.to_entity_id AND c.amount>0
  AND NOT EXISTS(SELECT 1 FROM public.ca_promo_integrity_releases x WHERE x.case_id=c.case_id) ORDER BY c.case_id LOOP
  SELECT r.amount-COALESCE(sum(x.remaining),0) INTO n FROM public.ca_promo_integrity_event_lots x
   WHERE x.case_id=r.case_id AND x.tournament_id=l.to_entity_id AND x.club_id=scope_club AND x.user_id=uid;
  IF n<0 THEN RAISE EXCEPTION 'integrity_event_lots_exceed_original_principal'; END IF;
  IF n>0 THEN INSERT INTO public.ca_promo_integrity_event_lots VALUES(r.case_id,l.id,l.to_entity_id,scope_club,uid,n,n);total:=total+n; END IF;
 END LOOP;
 IF total IS DISTINCT FROM captured OR total>l.amount THEN RAISE EXCEPTION 'original_integrity_event_slices_do_not_match_funding'; END IF;
 PERFORM public.fn_ca_promo_integrity_consume_entry_fee(l.id);
 PERFORM public.fn_ca_promo_profit_finish_entry_fee(l.id);
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_integrity_retire_event_lots(p_tournament uuid, p_club uuid, p_user uuid, p_charges uuid[], p_kind text, p_source uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE r record;
BEGIN
 IF p_kind NOT IN('busted','terminal') OR p_source IS NULL THEN RAISE EXCEPTION 'original_integrity_loss_receipt_required'; END IF;
 PERFORM 1 FROM public.ca_promo_integrity_cases k WHERE k.id IN(SELECT case_id FROM public.ca_promo_integrity_event_lots
  WHERE tournament_id=p_tournament AND club_id=p_club AND user_id=p_user AND charge_ledger_id=ANY(p_charges) AND remaining>0) ORDER BY k.id FOR UPDATE;
 FOR r IN SELECT x.* FROM public.ca_promo_integrity_event_lots x WHERE x.tournament_id=p_tournament AND x.club_id=p_club
  AND x.user_id=p_user AND x.charge_ledger_id=ANY(p_charges) AND x.remaining>0 ORDER BY x.case_id,x.charge_ledger_id FOR UPDATE LOOP
  IF NOT EXISTS(SELECT 1 FROM public.ca_promo_integrity_releases z WHERE z.case_id=r.case_id) THEN
   UPDATE public.ca_promo_integrity_custody SET amount=amount-r.remaining WHERE case_id=r.case_id AND club_id=p_club
    AND user_id=p_user AND kind='event' AND entity_id=p_tournament AND amount>=r.remaining;
   IF NOT FOUND THEN RAISE EXCEPTION 'integrity_lost_entry_has_no_original_principal'; END IF;
   INSERT INTO public.ca_promo_integrity_event_loss_slices VALUES(r.charge_ledger_id,r.case_id,p_kind,p_source,r.remaining);
  END IF;
  UPDATE public.ca_promo_integrity_event_lots SET remaining=0 WHERE case_id=r.case_id AND charge_ledger_id=r.charge_ledger_id;
 END LOOP;
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_integrity_source_loss(p_hand uuid, p_club uuid, p_user uuid, p_place uuid, p_ids uuid[], p_loss numeric)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 IF p_loss<=0 THEN RETURN; END IF;
 INSERT INTO public.ca_promo_integrity_source_grants
 SELECT p_hand,q.id,p_club,p_user,q.source_kind,q.funded_from_type,q.funded_from_id,q.amount,
  LEAST(q.amount,GREATEST(p_loss-q.preceding,0))
 FROM (SELECT g.id,g.source_kind,g.funded_from_type,g.funded_from_id,c.amount,
  COALESCE(sum(c.amount) OVER(ORDER BY g.granted_at,g.id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING),0) preceding
  FROM public.ca_promo_principal_custody c JOIN public.ca_promo_play_through_grants g ON g.id=c.grant_id
  WHERE c.grant_id=ANY(p_ids) AND g.club_id=p_club AND g.user_id=p_user AND c.kind='table_stack'
   AND c.entity_id=p_place AND c.amount>0) q WHERE p_loss>q.preceding;
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_is_freeroll_tournament(p_tournament_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- FREEROLL_WINNINGS_ARE_PROMO_CHIPS_20261219
  SELECT EXISTS (
    SELECT 1
      FROM public.tournaments t
     WHERE t.id = p_tournament_id
       AND (COALESCE(t.buy_in_amount, 0) <= 0
            OR COALESCE(t.free_buy, false) = true
            OR lower(COALESCE(t.tournament_type, '')) = 'freeroll')
  );
$function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_lock_grant_funds(p_grants uuid[])
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE f record;
BEGIN
 IF p_grants IS NULL OR cardinality(p_grants)>1000 THEN RAISE EXCEPTION 'invalid_promo_return_fund_scope'; END IF;
 FOR f IN SELECT DISTINCT g.funded_from_type,
   CASE WHEN g.funded_from_type='union_wallet'
        THEN COALESCE((SELECT uw.union_id FROM public.union_wallets uw
                        WHERE uw.union_id=g.funded_from_id OR uw.id=g.funded_from_id
                        LIMIT 1), g.funded_from_id)
        ELSE g.funded_from_id END AS funded_from_id,
   g.club_id
  FROM public.ca_promo_play_through_grants g WHERE g.id=ANY(p_grants)
  ORDER BY 1,2,3 LOOP
  IF f.funded_from_type='union_wallet' THEN
   PERFORM 1 FROM public.union_wallets WHERE union_id=f.funded_from_id FOR UPDATE;
  ELSIF f.funded_from_type='promo_wallet' AND EXISTS(SELECT 1 FROM public.clubs WHERE id=f.funded_from_id) THEN
   PERFORM 1 FROM public.clubs WHERE id=f.funded_from_id FOR UPDATE;
  ELSIF f.funded_from_type='promo_wallet' THEN
   PERFORM 1 FROM public.agents WHERE club_id=f.club_id AND user_id=f.funded_from_id FOR UPDATE;
  ELSE RAISE EXCEPTION 'promo_return_original_fund_type_unproven';
  END IF;
  IF NOT FOUND THEN RAISE EXCEPTION 'promo_return_original_fund_missing'; END IF;
 END LOOP;
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_locked_at(p_club uuid, p_user uuid, p_kind text, p_entity uuid)
 RETURNS numeric
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM public.ca_promo_principal_custody c
      JOIN public.ca_promo_play_through_grants g ON g.id = c.grant_id
     WHERE g.club_id = p_club
       AND g.user_id = p_user
       AND g.closed_at IS NULL
       AND c.kind = p_kind
       AND c.entity_id = p_entity
       AND c.amount > 0
  ) THEN
    RETURN 0;
  END IF;

  RETURN (
    SELECT COALESCE(sum(c.amount), 0)
      FROM public.ca_promo_principal_custody c
      JOIN public.fn_ca_promo_play_through_state(p_club, p_user) s ON s.grant_id = c.grant_id
     WHERE c.kind = p_kind
       AND c.entity_id = p_entity
       AND s.state IN ('locked', 'expired_pending')
  );
END;
$function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_move_custody(p_club uuid, p_user uuid, p_from text, p_from_id uuid, p_to text, p_to_id uuid, p_amount numeric, p_reason text DEFAULT 'spent'::text)
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  ids uuid[];
BEGIN
  IF p_amount IS NULL OR p_amount <= 0 OR p_from_id IS NULL THEN
    RETURN 0;
  END IF;

  -- Skip the potentially multi-second promo fee-history calculation whenever
  -- no open grant holds positive principal custody at the source location.
  IF NOT EXISTS (
    SELECT 1
      FROM public.ca_promo_play_through_grants g
      JOIN public.ca_promo_principal_custody c ON c.grant_id = g.id
     WHERE g.club_id = p_club
       AND g.user_id = p_user
       AND g.closed_at IS NULL
       AND c.kind = p_from
       AND c.entity_id = p_from_id
       AND c.amount > 0
  ) THEN
    RETURN 0;
  END IF;

  SELECT array_agg(s.grant_id) INTO ids
    FROM public.fn_ca_promo_play_through_state(p_club, p_user) s
   WHERE s.state IN ('locked', 'expired_pending');

  RETURN public.fn_ca_promo_move_selected_custody(
    p_club, p_user, p_from, p_from_id, p_to, p_to_id, p_amount, p_reason, ids
  );
END;
$function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_move_selected_custody(p_club uuid, p_user uuid, p_from text, p_from_id uuid, p_to text, p_to_id uuid, p_amount numeric, p_reason text, p_grants uuid[])
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE r record;take numeric;left_to_move numeric:=p_amount;moved numeric:=0;
BEGIN
 IF p_amount IS NULL OR p_amount<0 OR p_amount::text IN('NaN','Infinity','-Infinity')
  OR p_reason NOT IN('spent','returned','expired','left_club') THEN RAISE EXCEPTION 'invalid_promo_custody_move'; END IF;
 IF p_to=p_from AND p_to_id=p_from_id THEN RETURN 0; END IF;
 FOR r IN SELECT c.grant_id,c.amount FROM public.ca_promo_principal_custody c
  JOIN public.ca_promo_play_through_grants g ON g.id=c.grant_id
  WHERE g.club_id=p_club AND g.user_id=p_user AND g.closed_at IS NULL
   AND c.kind=p_from AND c.entity_id=p_from_id AND c.amount>0
   AND g.id=ANY(p_grants)
  ORDER BY g.granted_at,g.id FOR UPDATE OF g,c LOOP
  EXIT WHEN left_to_move<=0;
  take:=LEAST(r.amount,left_to_move);
  IF p_to IS NOT NULL THEN
   -- Both places change in one statement. This also conserves principal when
   -- an original money owner has SET CONSTRAINTS ALL IMMEDIATE in force.
   WITH departed AS (
    UPDATE public.ca_promo_principal_custody SET amount=amount-take
     WHERE grant_id=r.grant_id AND kind=p_from AND entity_id=p_from_id RETURNING grant_id
   ) INSERT INTO public.ca_promo_principal_custody(grant_id,kind,entity_id,amount)
    SELECT departed.grant_id,p_to,p_to_id,take FROM departed
    ON CONFLICT(grant_id,kind,entity_id) DO UPDATE SET amount=ca_promo_principal_custody.amount+EXCLUDED.amount;
  ELSE
   WITH departed AS (
    UPDATE public.ca_promo_principal_custody SET amount=amount-take
     WHERE grant_id=r.grant_id AND kind=p_from AND entity_id=p_from_id RETURNING grant_id
   ) UPDATE public.ca_promo_play_through_grants SET remaining=remaining-take,
    closed_at=CASE WHEN remaining=take THEN clock_timestamp() ELSE NULL END,
    close_reason=CASE WHEN remaining=take THEN p_reason ELSE NULL END WHERE id IN(SELECT grant_id FROM departed);
  END IF;
  moved:=moved+take;left_to_move:=left_to_move-take;
 END LOOP;
 RETURN moved;
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_only_heater_scan(p_limit integer DEFAULT 25)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_mult numeric;
  v_sent integer := 0;
  v_name text;
  r record;
BEGIN
  SELECT s.promo_only_heater_alert_multiplier INTO v_mult FROM public.ca_promo_only_policy s WHERE s.id;
  v_mult := COALESCE(v_mult, 10);

  FOR r IN
    WITH granted AS MATERIALIZED (
      SELECT g.club_id, g.user_id, sum(g.amount) AS promo
        FROM public.ca_promo_play_through_grants g
        JOIN public.profiles p ON p.id = g.user_id
       WHERE NOT COALESCE(p.is_horse, false)
       GROUP BY g.club_id, g.user_id
    ), held AS MATERIALIZED (
      SELECT x.club_id, x.user_id, x.promo,
             COALESCE(m.chip_balance, 0) + COALESCE((
               SELECT sum(ts.stack) FROM public.table_seats ts
                 JOIN public.tables t ON t.id = ts.table_id
                WHERE ts.user_id = x.user_id AND ts.club_id = x.club_id
                  AND ts.left_at IS NULL AND t.tournament_id IS NULL), 0) AS chips
        FROM granted x
        JOIN public.club_members m ON m.club_id = x.club_id AND m.user_id = x.user_id
    ), hot AS MATERIALIZED (
      SELECT h.* FROM held h WHERE h.chips >= GREATEST(h.promo * v_mult, 100)
    )
    SELECT h.club_id, h.user_id, h.promo, h.chips, c.owner_id,
           COALESCE(NULLIF(btrim(c.name), ''), 'Club') AS club_name
      FROM hot h
      JOIN public.clubs c ON c.id = h.club_id
     WHERE c.owner_id IS NOT NULL
       AND public.fn_ca_is_promo_only_player(h.club_id, h.user_id)
       AND NOT EXISTS (
         SELECT 1 FROM public.notifications n
          WHERE n.user_id = c.owner_id
            AND n.type = 'promo_heater_alert'
            AND n.created_at >= clock_timestamp() - interval '24 hours'
            AND n.data ->> 'player_id' = h.user_id::text
            AND n.data ->> 'club_id' = h.club_id::text)
     ORDER BY h.chips DESC
     LIMIT LEAST(GREATEST(COALESCE(p_limit, 25), 1), 100)
  LOOP
    v_name := public.fn_notify_display_name(r.user_id);
    INSERT INTO public.notifications (user_id, type, title, message, link, action_url, data)
    VALUES (
      r.owner_id,
      'promo_heater_alert',
      'Promo-Only Heater: ' || v_name,
      v_name || ' (0 Deposits) Has ' || trim(to_char(r.chips, 'FM999,999,990.00')) || ' Chips In '
        || r.club_name || ' From ' || trim(to_char(r.promo, 'FM999,999,990.00')) || ' Promo Chips.',
      '/hub/club-arena/club/' || r.club_id::text,
      '/hub/club-arena/club/' || r.club_id::text,
      jsonb_build_object('club_id', r.club_id, 'player_id', r.user_id,
                         'balance', round(r.chips, 2), 'promo_granted', round(r.promo, 2))
    );
    v_sent := v_sent + 1;
  END LOOP;
  RETURN v_sent;
END;
$function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_original_entry_fee_events(p_club uuid, p_user uuid, p_from timestamp with time zone, p_to timestamp with time zone)
 RETURNS TABLE(earned_at timestamp with time zone, fee_credit numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 SELECT fee.earned_at,greatest(0,fee.gross_fee-GREATEST(COALESCE((SELECT sum(tr.refund_fee) FROM public.tournament_refund_tranches tr
  WHERE tr.entitlement_id=e.id AND tr.tournament_id=e.tournament_id AND tr.user_id=e.user_id AND tr.source_wallet_club_id=e.refund_wallet_club_id),0),
  COALESCE((SELECT r.fee FROM public.ca_promo_profit_ticket_fee_returns r WHERE r.entitlement_id=e.id AND r.charge_ledger_id=fee.charge_ledger_id),0)))
 FROM (
  SELECT fee.player_id,fee.earned_at,fee.gross_fee,fee.entitlement_id,fee.charge_ledger_id
  FROM public.ca_promo_event_fee_consumption_receipts fee
  WHERE fee.club_id=p_club AND fee.player_id=p_user AND fee.earned_at>=p_from AND fee.earned_at<p_to
  ORDER BY fee.charge_ledger_id OFFSET 0
 ) fee JOIN (
  SELECT e.id,e.tournament_id,e.user_id,e.refund_wallet_club_id,e.source_ledger_id
  FROM public.tournament_refund_entitlements e WHERE e.user_id=p_user
  ORDER BY e.source_ledger_id OFFSET 0
 ) e ON e.id=fee.entitlement_id AND e.source_ledger_id=fee.charge_ledger_id AND e.user_id=fee.player_id;
$function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_play_through_on_exit()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  source record;
  locked numeric;
  profit_locked numeric;
  balance numeric;
  s jsonb;
  v_needed numeric;
BEGIN
  PERFORM set_config('app.ca_promo_fee_state', 'live', true);

  IF EXISTS (
    SELECT 1 FROM public.ca_promo_profit_custody c
    JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id AND w.unlocked_at IS NULL
    WHERE c.club_id = NEW.club_id AND c.user_id = NEW.from_entity_id
      AND c.kind = NEW.from_type AND c.entity_id = NEW.from_entity_id AND c.amount > 0
      AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = c.grant_id)
  ) THEN
    PERFORM public.fn_ca_promo_profit_prelock_source(NEW.club_id, NEW.from_entity_id, NEW.from_type, NEW.from_entity_id);
    FOR source IN
      SELECT DISTINCT g.club_id, g.user_id FROM public.ca_promo_profit_custody c
      JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id AND w.unlocked_at IS NULL
      JOIN public.ca_promo_play_through_grants g ON g.id = c.grant_id
      WHERE c.club_id = NEW.club_id AND c.user_id = NEW.from_entity_id
        AND c.kind = NEW.from_type AND c.entity_id = NEW.from_entity_id AND c.amount > 0
        AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = c.grant_id)
      ORDER BY g.club_id, g.user_id
    LOOP
      PERFORM public.fn_ca_promo_profit_settle(source.club_id, source.user_id);
    END LOOP;
  END IF;

  PERFORM public.fn_ca_promo_integrity_guard_exit(NEW.id);

  IF EXISTS (
    SELECT 1 FROM public.ca_promo_play_through_grants
     WHERE club_id = NEW.club_id AND user_id = NEW.from_entity_id AND closed_at IS NULL
  ) THEN
    PERFORM public.fn_ca_promo_play_through_settle(NEW.club_id, NEW.from_entity_id);
  END IF;

  -- Promo-Only: no cashout until 4x on all promo chips and 2x on profit are met.
  IF NEW.category = 'escrow_hold' AND NEW.from_type IN ('player_wallet', 'agent_wallet')
     AND public.fn_ca_is_promo_only_player(NEW.club_id, NEW.from_entity_id) THEN
    locked := public.fn_ca_promo_locked_at(NEW.club_id, NEW.from_entity_id, NEW.from_type, NEW.from_entity_id);
    profit_locked := public.fn_ca_promo_profit_locked_at(NEW.club_id, NEW.from_entity_id, NEW.from_type, NEW.from_entity_id);
    IF locked > 0 OR profit_locked > 0 THEN
      s := public.fn_ca_promo_play_through_summary(NEW.club_id, NEW.from_entity_id);
      v_needed := GREATEST(
        COALESCE((s ->> 'fee_remaining')::numeric, 0),
        COALESCE((s ->> 'profit_fee_remaining')::numeric, 0)
      );
      RAISE EXCEPTION 'Promo Play Through: Cashouts Are Locked Until 100%% Of Your Promo Requirements Are Met (% More Chips In Fees Needed).',
        trim(to_char(v_needed, 'FM999999999990.00'))
        USING ERRCODE = 'P0001', HINT = 'promo_play_through_locked';
    END IF;
  END IF;

  PERFORM public.fn_ca_promo_profit_guard_exit(NEW.id);

  IF NOT EXISTS (
    SELECT 1 FROM public.ca_promo_play_through_grants
     WHERE club_id = NEW.club_id AND user_id = NEW.from_entity_id AND closed_at IS NULL
  ) THEN
    RETURN NULL;
  END IF;

  locked := public.fn_ca_promo_locked_at(NEW.club_id, NEW.from_entity_id, NEW.from_type, NEW.from_entity_id);
  IF locked <= 0 THEN RETURN NULL; END IF;

  IF NEW.from_type = 'agent_wallet' THEN
    SELECT agent_wallet_balance INTO balance FROM public.agents WHERE club_id = NEW.club_id AND user_id = NEW.from_entity_id;
  ELSE
    SELECT chip_balance INTO balance FROM public.club_members WHERE club_id = NEW.club_id AND user_id = NEW.from_entity_id;
  END IF;

  IF COALESCE(balance, 0) >= locked THEN RETURN NULL; END IF;

  IF NEW.to_type IN ('club_treasury', 'union_wallet')
     OR (NEW.to_type = 'promo_wallet' AND (NEW.category = 'reversal' OR (NEW.category = 'club_bank_claim' AND NEW.to_entity_id = NEW.club_id))) THEN
    PERFORM public.fn_ca_promo_move_custody(
      NEW.club_id, NEW.from_entity_id, NEW.from_type, NEW.from_entity_id,
      NULL, NULL, locked - GREATEST(COALESCE(balance, 0), 0), 'returned'
    );
  ELSE
    s := public.fn_ca_promo_play_through_summary(NEW.club_id, NEW.from_entity_id);
    RAISE EXCEPTION 'Promo Play Through: % Promo Chips Stay Locked Until % More Chips In Fees Are Paid.',
      trim(to_char(locked, 'FM999999999990.00')),
      trim(to_char((s ->> 'fee_remaining')::numeric, 'FM999999999990.00'))
      USING ERRCODE = 'P0001', HINT = 'promo_play_through_locked';
  END IF;
  RETURN NULL;
END;
$function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_play_through_on_ledger()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- SIGNUP_AND_CHALLENGE_BONUS_EXEMPT_20261203
  -- SIGNUP_CHIPS_ARE_PROMO_CHIPS_20261217: only the 2,500 bankroll-challenge bonus is
  -- exempt now. The 25 VIP signup chips are promo chips with play-through (Dan).
  -- fn_promo_disburse writes its op id to chip_ledger.correlation_id.
  v_op text := COALESCE(NEW.correlation_id::text, NEW.metadata ->> 'op_id',
                        NULLIF(current_setting('app.ledger_correlation', true), ''));
BEGIN
  IF v_op IS NOT NULL AND NEW.to_entity_id IS NOT NULL
     AND v_op = md5('bankroll-challenge-bonus:' || NEW.to_entity_id::text)::uuid::text THEN
    RETURN NULL;
  END IF;
  PERFORM public.fn_ca_promo_play_through_record_grant(
    NEW.club_id,
    NEW.to_entity_id,
    NEW.amount,
    CASE
      WHEN NEW.category = 'wheel_prize' THEN 'wheel_prize'
      WHEN NEW.category LIKE '%\_prize' THEN 'other_promo'
      WHEN NEW.from_type = 'union_wallet' THEN 'union_promo'
      WHEN NEW.category = 'promo_send'
           AND COALESCE(NEW.metadata ->> 'actor_role', '') IN ('super_agent', 'agent', 'sub_agent')
        THEN 'agent_promo'
      ELSE 'club_promo'
    END,
    'chip_ledger:' || NEW.id::text,
    NEW.id,
    NEW.from_type,
    NEW.from_entity_id,
    NULL);
  RETURN NULL;
END;
$function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_play_through_record_grant(p_club_id uuid, p_user_id uuid, p_amount numeric, p_source_kind text, p_source_ref text, p_source_ledger_id uuid DEFAULT NULL::uuid, p_funded_from_type text DEFAULT NULL::text, p_funded_from_id uuid DEFAULT NULL::uuid, p_multiplier numeric DEFAULT NULL::numeric)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_settings public.ca_promo_play_through_settings%ROWTYPE;
  v_now      timestamptz := clock_timestamp();
  v_cycle    timestamptz;
  v_id       uuid;
  v_funded_from_id uuid := p_funded_from_id;
BEGIN
  IF p_club_id IS NULL OR p_user_id IS NULL
     OR p_amount IS NULL OR p_amount <= 0
     OR p_source_ref IS NULL OR btrim(p_source_ref) = '' THEN
    RAISE EXCEPTION 'promo play-through grant needs a club, a member, a positive amount and a source reference';
  END IF;

  SELECT * INTO v_settings FROM public.ca_promo_play_through_settings WHERE id;
  IF NOT FOUND OR v_settings.enforced_from IS NULL OR v_now < v_settings.enforced_from THEN
    RETURN NULL;
  END IF;

  SELECT g.id INTO v_id
    FROM public.ca_promo_play_through_grants g
   WHERE g.source_ref = p_source_ref;
  IF v_id IS NOT NULL THEN
    RETURN v_id;
  END IF;

  -- Takes the member's advisory lock and closes whatever is already met, so
  -- a finished cycle never lends its old fees to a new grant.
  PERFORM public.fn_ca_promo_play_through_settle(p_club_id, p_user_id);

  SELECT min(g.cycle_started_at) INTO v_cycle
    FROM public.ca_promo_play_through_grants g
   WHERE g.club_id = p_club_id
     AND g.user_id = p_user_id
     AND g.closed_at IS NULL;

  IF p_funded_from_type = 'union_wallet' AND p_funded_from_id IS NOT NULL THEN
    SELECT COALESCE(
      (SELECT uw.union_id FROM public.union_wallets uw
        WHERE uw.union_id = p_funded_from_id OR uw.id = p_funded_from_id
        LIMIT 1),
      p_funded_from_id)
      INTO v_funded_from_id;
  END IF;

  INSERT INTO public.ca_promo_play_through_grants (
    club_id, user_id, amount, remaining, multiplier, source_kind, source_ref,
    source_ledger_id, funded_from_type, funded_from_id,
    cycle_started_at, granted_at, expires_at
  ) VALUES (
    p_club_id, p_user_id, p_amount, p_amount,
    COALESCE(p_multiplier, v_settings.multiplier),
    p_source_kind, p_source_ref,
    p_source_ledger_id, p_funded_from_type, v_funded_from_id,
    COALESCE(v_cycle, v_now), v_now,
    v_now + make_interval(days => v_settings.expiry_days)
  )
  ON CONFLICT ON CONSTRAINT ca_promo_play_through_grants_source_once DO NOTHING
  RETURNING id INTO v_id;

  IF v_id IS NULL THEN
    SELECT g.id INTO v_id
      FROM public.ca_promo_play_through_grants g
     WHERE g.source_ref = p_source_ref;
  END IF;

  RETURN v_id;
END;
$function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_play_through_settle(p_club_id uuid, p_user_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_closed integer := 0;
  v_mode text := COALESCE(current_setting('app.ca_promo_fee_state', true), '');
BEGIN
  IF p_club_id IS NULL OR p_user_id IS NULL THEN
    RETURN 0;
  END IF;

  PERFORM 1 FROM public.club_members m
   WHERE m.club_id = p_club_id AND m.user_id = p_user_id
     FOR NO KEY UPDATE;

  -- Only an open grant can be met.
  IF NOT EXISTS (SELECT 1 FROM public.ca_promo_play_through_grants g
                  WHERE g.club_id = p_club_id AND g.user_id = p_user_id AND g.closed_at IS NULL) THEN
    RETURN 0;
  END IF;

  IF v_mode <> 'live' THEN
    PERFORM public.fn_ca_promo_fee_state_ensure(p_club_id, p_user_id);
    IF NOT EXISTS (SELECT 1 FROM public.fn_ca_promo_play_through_state(p_club_id, p_user_id) s
                    WHERE s.state = 'met_pending') THEN
      RETURN 0;
    END IF;
    PERFORM set_config('app.ca_promo_fee_state', 'live', true);
  END IF;

  UPDATE public.ca_promo_play_through_grants g
     SET closed_at = clock_timestamp(),
         close_reason = 'met',
         remaining = 0
    FROM public.fn_ca_promo_play_through_state(p_club_id, p_user_id) s
   WHERE g.id = s.grant_id
     AND s.state = 'met_pending'
     AND g.closed_at IS NULL;
  GET DIAGNOSTICS v_closed = ROW_COUNT;

  IF v_mode <> 'live' THEN
    PERFORM set_config('app.ca_promo_fee_state', v_mode, true);
  END IF;

  RETURN v_closed;
END;
$function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_play_through_state(p_club_id uuid, p_user_id uuid)
 RETURNS TABLE(grant_id uuid, amount numeric, remaining numeric, fee_target numeric, cum_target numeric, cycle_started_at timestamp with time zone, cycle_fees numeric, granted_at timestamp with time zone, expires_at timestamp with time zone, state text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 WITH shared AS MATERIALIZED (
   SELECT * FROM public.fn_ca_promo_shared_fee_state(p_club_id, p_user_id)
 ),
 current_principal AS MATERIALIZED (
   SELECT g.*, s.fees, s.principal_state, s.consumed_prefix
     FROM public.ca_promo_play_through_grants g
     JOIN shared s ON s.grant_id = g.id
    WHERE s.phase_kind = 'gift'
      AND g.club_id = p_club_id
      AND g.user_id = p_user_id
      AND g.closed_at IS NULL
 ),
 pool AS (
   SELECT COALESCE(max(c.consumed_prefix), 0) AS total_target,
          COALESCE(max(c.fees), 0) AS total_fees
     FROM current_principal c
 )
 SELECT c.id,
        c.amount,
        c.remaining,
        c.fee_target,
        CASE WHEN c.principal_state IN ('locked', 'met_pending', 'expired_pending')
             THEN pool.total_target ELSE 0 END,
        c.cycle_started_at,
        pool.total_fees,
        c.granted_at,
        c.expires_at,
        c.principal_state
   FROM current_principal c
   CROSS JOIN pool
  ORDER BY c.granted_at, c.id;
$function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_play_through_summary(p_club_id uuid, p_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_locked      numeric := 0;
  v_target      numeric := 0;
  v_fees        numeric := 0;
  v_open        integer := 0;
  v_next_expiry timestamptz;
  v_balance     numeric := 0;
  v_progress    numeric := 0;
  v_expired numeric := 0;
BEGIN
  SELECT COALESCE(sum(s.remaining) FILTER (WHERE s.state IN ('locked', 'expired_pending')), 0),
         COALESCE(max(s.cum_target), 0),
         COALESCE(max(s.cycle_fees), 0),
         count(*) FILTER (WHERE s.state IN ('locked', 'expired_pending')),
         COALESCE(sum(s.remaining) FILTER (WHERE s.state = 'expired_pending'),0),
         min(s.expires_at) FILTER (WHERE s.state = 'locked')
    INTO v_locked, v_target, v_fees, v_open, v_expired, v_next_expiry
    FROM public.fn_ca_promo_play_through_state(p_club_id, p_user_id) s;

  SELECT COALESCE(m.chip_balance, 0) INTO v_balance
    FROM public.club_members m
   WHERE m.club_id = p_club_id AND m.user_id = p_user_id;

  v_balance  := COALESCE(v_balance, 0);
  v_progress := LEAST(v_fees, v_target);

  RETURN public.fn_ca_promo_profit_summary(p_club_id,p_user_id)||jsonb_build_object(
    'locked',        v_locked,
    'open_grants',   v_open,
    'fee_target',    v_target,
    'fee_progress',  v_progress,
    'fee_remaining', GREATEST(v_target - v_progress, 0),
    'percent',       CASE WHEN v_locked <= 0 THEN 100
                          WHEN v_target <= 0 THEN 0
                          ELSE LEAST(99, floor(100 * v_progress / v_target)::integer) END,
    'wallet',        v_balance,
    'cashable', GREATEST(v_balance-public.fn_ca_promo_restricted_at(p_club_id,p_user_id,'player_wallet',p_user_id),0),
    'integrity_held',public.fn_ca_promo_integrity_locked_at(p_club_id,p_user_id,'player_wallet',p_user_id),
    'agent_integrity_held',public.fn_ca_promo_integrity_locked_at(p_club_id,p_user_id,'agent_wallet',p_user_id),
    'integrity_total_held',(SELECT COALESCE(sum(c.amount),0) FROM public.ca_promo_integrity_custody c WHERE c.club_id=p_club_id AND c.user_id=p_user_id AND c.amount>0 AND NOT EXISTS(SELECT 1 FROM public.ca_promo_integrity_releases r WHERE r.case_id=c.case_id)),
    'expired_locked',v_expired,
    'wallet_locked',public.fn_ca_promo_locked_at(p_club_id,p_user_id,'player_wallet',p_user_id),
    'agent_locked',public.fn_ca_promo_locked_at(p_club_id,p_user_id,'agent_wallet',p_user_id),
    'next_expiry_at', v_next_expiry
  );
END;
$function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_plinko_award(p_ledger uuid)
 RETURNS uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 SELECT split_part(l.idempotency_key,':',2)::uuid FROM public.chip_ledger l
  WHERE l.id=p_ledger AND l.category='plinko_prize' AND split_part(l.idempotency_key,':',1)='plinko-drop'
$function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_plinko_grants(p_award uuid)
 RETURNS SETOF ca_promo_play_through_grants
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 -- A game has at most one hundred balls; every step is a unique-index lookup.
 SELECT g.* FROM generate_series(1,100) n
  JOIN public.chip_ledger l ON l.idempotency_key='plinko-drop:'||p_award::text||':'||n::text
  JOIN public.ca_promo_play_through_grants g ON g.source_ref='chip_ledger:'||l.id::text
$function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_position_stack_before(p_user uuid, p_place uuid, p_stack_before numeric)
 RETURNS numeric
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 -- The promo position's stack before this hand. For a physical hand that is
 -- the hand's own stack_before. For a Lightning hand being settled in this
 -- transaction (its lightning_settlement_marker rows name it), the pool stack
 -- the hand was dealt with excludes chips the same player still has committed
 -- in EARLIER hands of the same sitting that have not settled and had not
 -- already been voided when this hand was formed (still running, or voided
 -- afterwards); those chips are on the anchor seat, and so is their promo
 -- custody. A settled earlier hand already charged its loss to the custody,
 -- and a hand voided before cur.formed_at already refunded its chips into
 -- cur's pool stack, so neither is counted twice.
 SELECT p_stack_before + COALESCE((
   SELECT sum(hp.committed_at_fold)
     FROM public.lightning_settlement_marker m
     JOIN public.lightning_hand cur ON cur.hand_id = m.hand_id
     JOIN public.lightning_hand_player me ON me.hand_id = m.hand_id AND me.player_id = m.player_id
     JOIN public.lightning_hand_player hp ON hp.pool_slot_id = me.pool_slot_id
                                        AND hp.player_id = m.player_id
                                        AND hp.hand_id <> m.hand_id
     JOIN public.lightning_hand lh ON lh.hand_id = hp.hand_id
    WHERE m.txid = pg_current_xact_id()
      AND m.player_id = p_user
      AND m.anchor_table_id = p_place
      AND lh.settled_at IS NULL
      AND (lh.voided_at IS NULL OR lh.voided_at > cur.formed_at)
      AND lh.formed_at < cur.formed_at
      AND hp.folded_at IS NOT NULL
      AND hp.committed_at_fold > 0), 0);
$function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_position_stacks(p_stacks jsonb, p_table uuid, p_places jsonb)
 RETURNS jsonb
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 -- A hand formed after this one, in the same sitting, that has already settled
 -- moved the anchor seat and the promo custody on it. This hand was dealt
 -- before that, so both its ends are carried forward by those results.
 SELECT CASE WHEN jsonb_typeof(p_stacks) IS DISTINCT FROM 'array'
   OR NOT EXISTS (SELECT 1 FROM public.lightning_settlement_marker m WHERE m.txid = pg_current_xact_id())
  THEN p_stacks
  ELSE COALESCE((
   SELECT jsonb_agg(CASE WHEN later.net = 0 THEN e.value
            ELSE e.value || jsonb_build_object(
              'stack_before', (e.value->>'stack_before')::numeric + later.net,
              'stack', (e.value->>'stack')::numeric + later.net) END ORDER BY e.ordinality)
     FROM jsonb_array_elements(p_stacks) WITH ORDINALITY e
     CROSS JOIN LATERAL (
       SELECT COALESCE(sum(hp.net_result), 0) AS net
         FROM public.lightning_settlement_marker m
         JOIN public.lightning_hand cur ON cur.hand_id = m.hand_id
         JOIN public.lightning_hand_player me ON me.hand_id = m.hand_id AND me.player_id = m.player_id
         JOIN public.lightning_hand_player hp ON hp.pool_slot_id = me.pool_slot_id
                                            AND hp.player_id = m.player_id
                                            AND hp.hand_id <> m.hand_id
         JOIN public.lightning_hand lh ON lh.hand_id = hp.hand_id
        WHERE m.txid = pg_current_xact_id()
          AND m.player_id = (e.value->>'user_id')::uuid
          AND m.anchor_table_id = COALESCE((p_places->>(e.value->>'user_id'))::uuid, p_table)
          AND lh.settled_at IS NOT NULL
          AND lh.formed_at > cur.formed_at) later), p_stacks) END;
$function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_profit_after_principal_close()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN PERFORM public.fn_ca_promo_profit_close_empty_phase(NEW.id);RETURN NULL;END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_profit_apply_generation(p_registration uuid, p_context jsonb DEFAULT NULL::jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE r public.tournament_players%ROWTYPE;prior uuid;gid uuid;existing public.ca_promo_profit_event_generations%ROWTYPE;
BEGIN
 PERFORM public.fn_ca_promo_profit_initial_generation(p_registration);
 SELECT * INTO STRICT r FROM public.tournament_players WHERE id=p_registration;
 SELECT generation_id INTO STRICT prior FROM public.ca_promo_profit_generation_heads WHERE registration_id=p_registration FOR UPDATE;
 IF p_context IS NULL THEN RETURN prior;END IF;
 IF p_context->>'registration_id' IS DISTINCT FROM r.id::text OR p_context->>'tournament_id' IS DISTINCT FROM r.tournament_id::text
 OR p_context->>'user_id' IS DISTINCT FROM r.user_id::text THEN RAISE EXCEPTION 'original_entry_generation_scope_mismatch';END IF;
 gid:=(p_context->>'candidate_id')::uuid;
 IF NOT EXISTS(SELECT 1 FROM public.tournament_knockout_candidates c WHERE c.id=gid AND c.tournament_id=r.tournament_id AND c.eliminated_user_id=r.user_id AND c.stack_after=0 AND c.state IN('pending','eliminated','rebought')) THEN RAISE EXCEPTION 'original_entry_generation_candidate_missing';END IF;
 SELECT * INTO existing FROM public.ca_promo_profit_event_generations WHERE id=gid;
 IF FOUND THEN
  IF ROW(existing.registration_id,existing.tournament_id,existing.user_id,existing.operation_ref) IS DISTINCT FROM ROW(r.id,r.tournament_id,r.user_id,p_context->>'operation_ref') THEN RAISE EXCEPTION 'original_entry_generation_identity_reused';END IF;
  IF prior<>gid THEN RAISE EXCEPTION 'original_entry_generation_replay_cannot_rewind';END IF;
  RETURN gid;
 END IF;
 INSERT INTO public.ca_promo_profit_event_generations(id,registration_id,tournament_id,user_id,earning_club_id,candidate_id,prior_generation_id,operation_ref)
 VALUES(gid,r.id,r.tournament_id,r.user_id,r.club_id,gid,prior,p_context->>'operation_ref');
 UPDATE public.ca_promo_profit_generation_heads SET generation_id=gid WHERE registration_id=r.id;
 RETURN gid;
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_profit_assign_charge()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN PERFORM public.fn_ca_promo_profit_record_charge_generation(NEW.charge_ledger_id);RETURN NULL;END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_profit_bind_earning_ledger(p_ledger uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE sid uuid:=NULLIF(current_setting('app.ca_promo_profit_earning_source',true),'')::uuid;s public.ca_promo_profit_earning_sources%ROWTYPE;l public.chip_ledger%ROWTYPE;o public.tournament_obligations%ROWTYPE;linked uuid;
BEGIN
 SELECT source_id INTO linked FROM public.ca_promo_profit_earning_credit_links WHERE ledger_id=p_ledger;
 IF FOUND THEN
  IF sid IS NOT NULL AND linked<>sid THEN RAISE EXCEPTION 'original_tournament_earning_ledger_reused';END IF;
  RETURN linked;
 END IF;
 SELECT * INTO STRICT l FROM public.chip_ledger WHERE id=p_ledger;
 IF l.from_type<>'prize_liability' OR l.to_type<>'player_wallet' OR l.category NOT IN('tournament_prize','bounty') THEN RETURN NULL;END IF;
 IF NOT EXISTS(SELECT 1 FROM public.ca_promo_play_through_settings WHERE id AND enforced_from IS NOT NULL) THEN RETURN NULL;END IF;
 SELECT * INTO STRICT s FROM public.ca_promo_profit_earning_sources WHERE source_id=sid;
 SELECT * INTO STRICT o FROM public.tournament_obligations WHERE id=s.source_obligation_id;
 IF ROW(l.from_entity_id,l.to_entity_id,l.amount) IS DISTINCT FROM ROW(s.tournament_id,s.user_id,s.amount)
 OR COALESCE(l.status,'posted')<>'posted' OR l.tournament_id IS DISTINCT FROM s.tournament_id
 OR (s.operation_ref IS DISTINCT FROM 'tourney:'||o.tournament_id||':obl:'||o.id||':'||round(o.amount_paid*100)::bigint
     AND NOT COALESCE(o.kind='satellite_remainder' AND o.source='engine.fn_settle_satellite_tournament'
       AND o.place>0 AND o.amount_paid=0 AND s.amount=o.amount_owed
       AND s.operation_ref='tourney:'||o.tournament_id||':satellite_remainder:place:'||o.place,false))
 OR NOT EXISTS(SELECT 1 FROM public.wallet_credit_idempotency k WHERE k.key=s.operation_ref AND k.user_id=s.user_id AND k.amount=s.amount)
 OR (SELECT sum(amount) FROM public.ca_promo_profit_earning_source_slices WHERE source_id=s.source_id) IS DISTINCT FROM s.amount THEN
  RAISE EXCEPTION 'original_tournament_earning_ledger_identity_mismatch';
 END IF;
 INSERT INTO public.ca_promo_profit_earning_credit_links VALUES(l.id,s.source_id);
 RETURN s.source_id;
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_profit_capture_cash(p_hand uuid, p_table uuid, p_stacks jsonb, p_facts jsonb, p_places jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE s jsonb;r record;club uuid;place uuid;investment numeric;principal numeric;profit numeric;review numeric;overlap numeric;
 clean numeric;profit_only_risk numeric;review_risk numeric;principal_risk numeric;scopes integer;base numeric;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.ca_promo_play_through_settings WHERE id AND enforced_from IS NOT NULL AND enforced_from<=clock_timestamp()) THEN RETURN;END IF;
 IF EXISTS(SELECT 1 FROM public.tables WHERE id=p_table AND tournament_id IS NOT NULL) THEN RETURN;END IF;
 PERFORM public.fn_ca_promo_capture_cash_hand_clock(p_hand,p_table);
 IF EXISTS(SELECT 1 FROM public.ca_promo_cash_hand_clocks WHERE hand_id=p_hand AND profit_capture_version=1) THEN RETURN;END IF;
 -- Existing original member advisory namespaces precede grant and case locks.
 FOR r IN SELECT DISTINCT g.club_id,g.user_id FROM public.ca_promo_play_through_grants g
 WHERE g.id IN(SELECT c.grant_id FROM public.ca_promo_principal_custody c WHERE c.kind='table_stack' AND c.amount>0 AND (c.entity_id=p_table OR c.entity_id IN(SELECT value::uuid FROM jsonb_each_text(p_places)))
 UNION SELECT c.grant_id FROM public.ca_promo_profit_custody c WHERE c.kind='table_stack' AND c.amount>0 AND (c.entity_id=p_table OR c.entity_id IN(SELECT value::uuid FROM jsonb_each_text(p_places)))) ORDER BY g.club_id,g.user_id LOOP
  IF NOT pg_try_advisory_xact_lock(hashtextextended('ca_promo_play_through:'||r.club_id::text||':'||r.user_id::text,0)) THEN RAISE EXCEPTION 'original_winnings_member_scope_busy' USING ERRCODE='55P03';END IF;
 END LOOP;
 PERFORM 1 FROM public.ca_promo_play_through_grants g WHERE (g.club_id,g.user_id) IN(
 SELECT x.club_id,x.user_id FROM public.ca_promo_play_through_grants x WHERE x.id IN(
 SELECT c.grant_id FROM public.ca_promo_principal_custody c WHERE c.kind='table_stack' AND c.amount>0 AND (c.entity_id=p_table OR c.entity_id IN(SELECT value::uuid FROM jsonb_each_text(p_places)))
 UNION SELECT c.grant_id FROM public.ca_promo_profit_custody c WHERE c.kind='table_stack' AND c.amount>0 AND (c.entity_id=p_table OR c.entity_id IN(SELECT value::uuid FROM jsonb_each_text(p_places))))) ORDER BY g.granted_at,g.id FOR UPDATE NOWAIT;
 PERFORM 1 FROM public.ca_promo_integrity_cases k WHERE k.id IN(SELECT h.case_id FROM public.ca_promo_integrity_custody h WHERE h.kind='table_stack' AND h.amount>0 AND (h.entity_id=p_table OR h.entity_id IN(SELECT value::uuid FROM jsonb_each_text(p_places)))) ORDER BY k.id FOR UPDATE NOWAIT;
 -- The original accepted owner validates the entire monetary participant set.
 -- Only the player's own tracked investments are needed for their W fraction;
 -- an uncertified legacy opponent never becomes a new hand-wide refusal.
 FOR s IN SELECT value FROM jsonb_array_elements(p_stacks) ORDER BY value->>'user_id' LOOP
  place:=COALESCE((p_places->>(s->>'user_id'))::uuid,p_table);
  PERFORM 1 FROM public.ca_promo_play_through_grants g WHERE g.id IN(
   SELECT c.grant_id FROM public.ca_promo_principal_custody c WHERE c.kind='table_stack' AND c.entity_id=place AND c.amount>0
   UNION SELECT c.grant_id FROM public.ca_promo_profit_custody c WHERE c.user_id=(s->>'user_id')::uuid AND c.kind='table_stack' AND c.entity_id=place AND c.amount>0)
  AND g.user_id=(s->>'user_id')::uuid ORDER BY g.granted_at,g.id FOR UPDATE;
  SELECT count(DISTINCT q.club_id),min(q.club_id::text)::uuid INTO scopes,club FROM(
   SELECT g.club_id FROM public.ca_promo_principal_custody c JOIN public.ca_promo_play_through_grants g ON g.id=c.grant_id
   WHERE g.user_id=(s->>'user_id')::uuid AND g.closed_at IS NULL AND c.kind='table_stack' AND c.entity_id=place AND c.amount>0
   UNION SELECT c.club_id FROM public.ca_promo_profit_custody c JOIN public.ca_promo_profit_gates w ON w.grant_id=c.grant_id
   WHERE c.user_id=(s->>'user_id')::uuid AND c.kind='table_stack' AND c.entity_id=place AND c.amount>0 AND w.unlocked_at IS NULL
   AND NOT EXISTS(SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id=c.grant_id))q;
  IF scopes=0 THEN CONTINUE;END IF;
  IF scopes<>1 THEN RAISE EXCEPTION 'original_restricted_funding_account_conflict';END IF;
  principal:=public.fn_ca_promo_locked_at(club,(s->>'user_id')::uuid,'table_stack',place);
  profit:=public.fn_ca_promo_profit_locked_at(club,(s->>'user_id')::uuid,'table_stack',place);
  IF principal+profit=0 THEN CONTINUE;END IF;
  base:=public.fn_ca_promo_position_stack_before((s->>'user_id')::uuid,place,(s->>'stack_before')::numeric);
  review:=public.fn_ca_promo_integrity_locked_at(club,(s->>'user_id')::uuid,'table_stack',place);
  overlap:=public.fn_ca_promo_profit_overlap_at(club,(s->>'user_id')::uuid,'table_stack',place);
  IF principal+profit+review-overlap>base THEN RAISE EXCEPTION 'original_winnings_sources_exceed_accepted_stack';END IF;
  investment:=GREATEST(COALESCE((p_facts->'contributions'->>(s->>'user_id'))::numeric,0),0);
  IF investment=0 AND (s->>'stack')::numeric>base AND base>0 THEN investment:=base;END IF;
  clean:=base-principal-profit-review+overlap;
  profit_only_risk:=LEAST(profit-overlap,GREATEST(investment-clean,0));
  review_risk:=LEAST(review,GREATEST(investment-clean-(profit-overlap),0));
  principal_risk:=LEAST(principal,GREATEST(investment-(base-principal),0));
  WITH p AS MATERIALIZED(
   SELECT c.grant_id,LEAST(c.amount,GREATEST(principal_risk-COALESCE(sum(c.amount) OVER(ORDER BY g.granted_at,g.id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING),0),0)) risk
   FROM public.ca_promo_principal_custody c JOIN public.ca_promo_play_through_grants g ON g.id=c.grant_id
   JOIN public.fn_ca_promo_play_through_state(club,(s->>'user_id')::uuid) st ON st.grant_id=g.id AND st.state IN('locked','expired_pending')
   WHERE g.club_id=club AND g.user_id=(s->>'user_id')::uuid AND c.kind='table_stack' AND c.entity_id=place AND c.amount>0
  ), overlap_rows AS MATERIALIZED(
   SELECT o.* FROM public.ca_promo_profit_integrity_overlap o JOIN public.ca_promo_profit_gates w ON w.grant_id=o.grant_id AND w.unlocked_at IS NULL
   WHERE o.club_id=club AND o.user_id=(s->>'user_id')::uuid AND o.kind='table_stack' AND o.entity_id=place AND o.amount>0
   AND NOT EXISTS(SELECT 1 FROM public.ca_promo_integrity_releases z WHERE z.case_id=o.case_id)
   AND NOT EXISTS(SELECT 1 FROM public.ca_promo_profit_overrides z WHERE z.grant_id=o.grant_id)
  ), w AS MATERIALIZED(
   SELECT c.grant_id,g.granted_at,c.amount-COALESCE((SELECT sum(o.amount) FROM overlap_rows o WHERE o.grant_id=c.grant_id),0) only_amount
   FROM public.ca_promo_profit_custody c JOIN public.ca_promo_play_through_grants g ON g.id=c.grant_id
   JOIN public.ca_promo_profit_gates gate ON gate.grant_id=c.grant_id AND gate.unlocked_at IS NULL
   WHERE c.club_id=club AND c.user_id=(s->>'user_id')::uuid AND c.kind='table_stack' AND c.entity_id=place AND c.amount>0
   AND NOT EXISTS(SELECT 1 FROM public.ca_promo_profit_overrides z WHERE z.grant_id=c.grant_id)
  ), only_risk AS(
   SELECT w.grant_id,LEAST(w.only_amount,GREATEST(profit_only_risk-COALESCE(sum(w.only_amount) OVER(ORDER BY w.granted_at,w.grant_id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING),0),0)) risk FROM w
  ), h AS MATERIALIZED(
   SELECT c.case_id,c.amount,COALESCE((SELECT sum(o.amount) FROM overlap_rows o WHERE o.case_id=c.case_id),0) overlap,
   LEAST(c.amount,GREATEST(review_risk-COALESCE(sum(c.amount) OVER(ORDER BY c.case_id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING),0),0)) risk
   FROM public.ca_promo_integrity_custody c WHERE c.club_id=club AND c.user_id=(s->>'user_id')::uuid AND c.kind='table_stack' AND c.entity_id=place AND c.amount>0
   AND NOT EXISTS(SELECT 1 FROM public.ca_promo_integrity_releases z WHERE z.case_id=c.case_id)
  ), overlap_risk AS(
   SELECT o.grant_id,LEAST(o.amount,GREATEST(LEAST(h.overlap,GREATEST(h.risk-(h.amount-h.overlap),0))-
    COALESCE(sum(o.amount) OVER(PARTITION BY o.case_id ORDER BY g.granted_at,g.id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING),0),0)) risk
   FROM overlap_rows o JOIN h ON h.case_id=o.case_id JOIN public.ca_promo_play_through_grants g ON g.id=o.grant_id
  ), amounts AS(
   SELECT x.grant_id,sum(x.p) principal,sum(x.w) profit FROM(
    SELECT p.grant_id,p.risk p,0::numeric w FROM p UNION ALL SELECT w.grant_id,0,w.risk FROM only_risk w
    UNION ALL SELECT o.grant_id,0,o.risk FROM overlap_risk o)x GROUP BY x.grant_id
  ) INSERT INTO public.ca_promo_profit_cash_investment
  SELECT p_hand,a.grant_id,club,(s->>'user_id')::uuid,place,phase.id,a.principal,a.profit,a.principal+a.profit,investment
  FROM amounts a JOIN public.ca_promo_profit_gates gate ON gate.grant_id=a.grant_id AND gate.unlocked_at IS NULL
  CROSS JOIN LATERAL(SELECT f.id FROM public.ca_promo_profit_fee_phases f WHERE f.grant_id=a.grant_id ORDER BY f.activated_at DESC,f.id DESC LIMIT 1)phase
  WHERE a.principal+a.profit>0 AND NOT EXISTS(SELECT 1 FROM public.ca_promo_profit_overrides z WHERE z.grant_id=a.grant_id);
  IF (SELECT COALESCE(sum(x.eligible_contribution),0) FROM public.ca_promo_profit_cash_investment x WHERE x.hand_id=p_hand AND x.club_id=club AND x.user_id=(s->>'user_id')::uuid)>investment THEN RAISE EXCEPTION 'original_winnings_investment_not_conserved';END IF;
  IF profit>0 OR EXISTS(SELECT 1 FROM public.ca_promo_profit_cash_investment x WHERE x.hand_id=p_hand AND x.club_id=club AND x.user_id=(s->>'user_id')::uuid) THEN
  INSERT INTO public.ca_promo_profit_cash_positions
  SELECT p_hand,club,(s->>'user_id')::uuid,place,base,(s->>'stack')::numeric,investment,principal,profit,review,overlap,
   (SELECT COALESCE(jsonb_agg(jsonb_build_object('case_id',c.case_id,'amount',c.amount) ORDER BY c.case_id),'[]')
    FROM public.ca_promo_integrity_custody c WHERE c.club_id=club AND c.user_id=(s->>'user_id')::uuid AND c.kind='table_stack' AND c.entity_id=place AND c.amount>0
    AND NOT EXISTS(SELECT 1 FROM public.ca_promo_integrity_releases z WHERE z.case_id=c.case_id)),
   (SELECT COALESCE(jsonb_agg(jsonb_build_object('grant_id',c.grant_id,'amount',c.amount,'phase_id',(SELECT f.id FROM public.ca_promo_profit_fee_phases f WHERE f.grant_id=c.grant_id ORDER BY f.activated_at DESC,f.id DESC LIMIT 1)) ORDER BY g.granted_at,g.id),'[]')
    FROM public.ca_promo_profit_custody c JOIN public.ca_promo_play_through_grants g ON g.id=c.grant_id
    JOIN public.ca_promo_profit_gates w ON w.grant_id=c.grant_id AND w.unlocked_at IS NULL
    WHERE c.club_id=club AND c.user_id=(s->>'user_id')::uuid AND c.kind='table_stack' AND c.entity_id=place AND c.amount>0
    AND NOT EXISTS(SELECT 1 FROM public.ca_promo_profit_overrides z WHERE z.grant_id=c.grant_id)),
   (SELECT COALESCE(jsonb_agg(jsonb_build_object('grant_id',o.grant_id,'case_id',o.case_id,'amount',o.amount) ORDER BY o.case_id,o.grant_id),'[]') FROM public.ca_promo_profit_integrity_overlap o
    JOIN public.ca_promo_profit_gates w ON w.grant_id=o.grant_id AND w.unlocked_at IS NULL WHERE o.club_id=club AND o.user_id=(s->>'user_id')::uuid AND o.kind='table_stack' AND o.entity_id=place AND o.amount>0
    AND NOT EXISTS(SELECT 1 FROM public.ca_promo_integrity_releases z WHERE z.case_id=o.case_id) AND NOT EXISTS(SELECT 1 FROM public.ca_promo_profit_overrides z WHERE z.grant_id=o.grant_id));
  END IF;
 END LOOP;
 UPDATE public.ca_promo_cash_hand_clocks SET profit_capture_version=1 WHERE hand_id=p_hand AND profit_capture_version IS NULL;
 IF NOT FOUND THEN RAISE EXCEPTION 'original_accepted_winnings_clock_missing';END IF;
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_profit_capture_is_open()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 IF EXISTS(SELECT 1 FROM public.ca_promo_cash_hand_clocks WHERE hand_id=NEW.hand_id AND profit_capture_version=1) THEN RAISE EXCEPTION 'original_winnings_capture_is_already_complete' USING ERRCODE='23514';END IF;
 RETURN NEW;
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_profit_capture_legacy_head(p_registration uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE r public.tournament_players%ROWTYPE;enabled timestamptz;total numeric;gid uuid;amount numeric;
BEGIN
 SELECT enforced_from INTO enabled FROM public.ca_promo_play_through_settings WHERE id;
 SELECT * INTO STRICT r FROM public.tournament_players WHERE id=p_registration;
 IF enabled IS NULL OR r.registered_at IS NULL OR r.registered_at>=enabled OR COALESCE(r.current_bounty,0)<=0 THEN RETURN;END IF;
 gid:=public.fn_ca_promo_profit_initial_generation(r.id);
 IF EXISTS(SELECT 1 FROM public.ca_promo_profit_generation_heads WHERE registration_id=r.id AND generation_id<>gid) THEN RETURN;END IF;
 SELECT COALESCE(sum(x.amount),0) INTO total FROM public.ca_promo_profit_head_components x WHERE x.head_generation_id=gid AND NOT EXISTS(SELECT 1 FROM public.ca_promo_profit_head_retirements z WHERE z.component_id=x.id);
 amount:=r.current_bounty-total;
 IF amount<=0 THEN RETURN;END IF;
 IF EXISTS(SELECT 1 FROM public.ca_promo_profit_head_components WHERE operation_ref='preprogramme_head:'||r.id) THEN RAISE EXCEPTION 'original_preprogramme_head_opening_changed';END IF;
 INSERT INTO public.ca_promo_profit_head_components(operation_ref,tournament_id,user_id,head_generation_id,generation_id,earning_club_id,charge_ledger_ids,amount,source_kind,earned_at)
 VALUES('preprogramme_head:'||r.id,r.tournament_id,r.user_id,gid,gid,r.club_id,'{}',amount,'preprogramme_head',r.registered_at);
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_profit_capture_tournament_hand(p_hand uuid, p_table uuid, p_stacks jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE h public.hand_atomic_commits%ROWTYPE;tournament uuid;s jsonb;r public.tournament_players%ROWTYPE;gid uuid;ids uuid[];participants uuid[];scope jsonb:='{}';active boolean;extra boolean;prior public.ca_promo_profit_tournament_hand_clocks%ROWTYPE;
BEGIN
 SELECT tournament_id INTO tournament FROM public.tables WHERE id=p_table;
 IF tournament IS NULL OR NOT EXISTS(SELECT 1 FROM public.ca_promo_play_through_settings WHERE id AND enforced_from IS NOT NULL) THEN RETURN;END IF;
 SELECT * INTO STRICT h FROM public.hand_atomic_commits WHERE hand_id=p_hand AND table_id=p_table;
 IF jsonb_typeof(p_stacks)<>'array' OR jsonb_typeof(h.stack_result->'written')<>'object' THEN RAISE EXCEPTION 'original_tournament_earning_hand_incomplete';END IF;
 SELECT array_agg((v->>'user_id')::uuid ORDER BY v->>'user_id') INTO participants FROM jsonb_array_elements(p_stacks) v;
 IF cardinality(participants)<>(SELECT count(DISTINCT x) FROM unnest(participants) x) OR cardinality(participants)=0
 OR EXISTS(SELECT 1 FROM jsonb_array_elements(p_stacks) v WHERE h.stack_result->'written'->>(v->>'user_id') IS NULL OR (h.stack_result->'written'->>(v->>'user_id'))::numeric IS DISTINCT FROM (v->>'stack')::numeric+COALESCE((h.stack_result->'rebased'->>(v->>'user_id'))::numeric,0)) THEN RAISE EXCEPTION 'original_tournament_earning_hand_players_mismatch';END IF;
 SELECT * INTO prior FROM public.ca_promo_profit_tournament_hand_clocks WHERE hand_id=p_hand;
 IF FOUND THEN
  IF ROW(prior.table_id,prior.tournament_id,prior.hand_number,prior.earned_at,prior.participant_ids) IS DISTINCT FROM ROW(p_table,tournament,h.hand_number,h.committed_at,participants) THEN RAISE EXCEPTION 'original_tournament_earning_hand_identity_reused';END IF;
  RETURN;
 END IF;
 FOR s IN SELECT value FROM jsonb_array_elements(p_stacks) ORDER BY value->>'user_id' LOOP
  SELECT * INTO STRICT r FROM public.tournament_players WHERE tournament_id=tournament AND user_id=(s->>'user_id')::uuid;
  gid:=public.fn_ca_promo_profit_apply_generation(r.id);
  PERFORM public.fn_ca_promo_profit_capture_legacy_head(r.id);
  scope:=scope||jsonb_build_object(r.user_id::text,jsonb_build_object('club_id',r.club_id,'generation_id',gid));
 END LOOP;
 INSERT INTO public.ca_promo_profit_tournament_hand_clocks VALUES(p_hand,p_table,tournament,h.hand_number,h.committed_at,participants,scope);
 FOR s IN SELECT value FROM jsonb_array_elements(p_stacks) ORDER BY value->>'user_id' LOOP
  gid:=(scope->(s->>'user_id')->>'generation_id')::uuid;
  SELECT COALESCE(array_agg(DISTINCT c.charge_ledger_id ORDER BY c.charge_ledger_id),'{}'::uuid[]) INTO ids FROM public.ca_promo_profit_charge_generations c WHERE c.generation_id=gid;
  active:=EXISTS(SELECT 1 FROM public.ca_promo_event_principal_lots lot JOIN public.ca_promo_play_through_grants g ON g.id=lot.grant_id
   WHERE lot.tournament_id=tournament AND g.user_id=(s->>'user_id')::uuid AND lot.charge_ledger_id=ANY(ids) AND lot.original_amount>0);
  IF to_regclass('public.ca_promo_integrity_event_lots') IS NOT NULL THEN
   EXECUTE 'SELECT EXISTS(SELECT 1 FROM public.ca_promo_integrity_event_lots WHERE tournament_id=$1 AND user_id=$2 AND charge_ledger_id=ANY($3) AND original_amount>0)' INTO extra USING tournament,(s->>'user_id')::uuid,ids;
   active:=active OR extra;
  END IF;
  IF to_regclass('public.ca_promo_profit_event_lots') IS NOT NULL THEN
   EXECUTE 'SELECT EXISTS(SELECT 1 FROM public.ca_promo_profit_event_lots WHERE tournament_id=$1 AND user_id=$2 AND charge_ledger_id=ANY($3) AND original_amount>0)' INTO extra USING tournament,(s->>'user_id')::uuid,ids;
   active:=active OR extra;
  END IF;
  IF active THEN INSERT INTO public.ca_promo_profit_tournament_hand_sources VALUES(p_hand,(s->>'user_id')::uuid,(scope->(s->>'user_id')->>'club_id')::uuid,gid,ids);END IF;
 END LOOP;
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_profit_cash_intersection_finality()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 IF TG_OP='DELETE' OR EXISTS(SELECT 1 FROM public.ca_promo_profit_cash_results WHERE hand_id=NEW.hand_id AND completed_at IS NOT NULL) THEN RAISE EXCEPTION 'original_cash_winnings_intersection_is_final' USING ERRCODE='23514';END IF;
 IF TG_OP='UPDATE' AND (ROW(NEW.hand_id,NEW.case_id,NEW.grant_id) IS DISTINCT FROM ROW(OLD.hand_id,OLD.case_id,OLD.grant_id) OR NEW.amount-OLD.amount<>.01) THEN RAISE EXCEPTION 'original_cash_winnings_intersection_changed' USING ERRCODE='23514';END IF;
 RETURN NEW;
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_profit_cash_result_finality()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 IF TG_OP='UPDATE' AND ROW(OLD.hand_id,OLD.recognized_at) IS NOT DISTINCT FROM ROW(NEW.hand_id,NEW.recognized_at)
 AND OLD.completed_at IS NULL AND NEW.completed_at IS NOT NULL AND isfinite(NEW.completed_at) AND NEW.completed_at>=OLD.recognized_at THEN RETURN NEW;END IF;
 RAISE EXCEPTION 'original_cash_winnings_result_is_final' USING ERRCODE='23514';
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_profit_cashout(p_ledger uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE l public.chip_ledger%ROWTYPE;r record;total numeric;unused numeric;
BEGIN
 SELECT * INTO STRICT l FROM public.chip_ledger WHERE id=p_ledger;
 IF l.category<>'table_cashout' OR l.from_type<>'table_stack' OR l.to_type<>'player_wallet' OR l.amount<=0 OR COALESCE(l.status,'posted')<>'posted' THEN RAISE EXCEPTION 'original_full_cashout_required';END IF;
 PERFORM public.fn_ca_promo_profit_prelock_source(l.club_id,l.to_entity_id,'table_stack',l.from_entity_id);
 PERFORM 1 FROM public.ca_promo_integrity_cases k WHERE k.id IN(SELECT c.case_id FROM public.ca_promo_integrity_custody c WHERE c.user_id=l.to_entity_id AND c.kind='table_stack' AND c.entity_id=l.from_entity_id AND c.amount>0) ORDER BY k.id FOR UPDATE OF k NOWAIT;
 SELECT COALESCE(sum(n),0) INTO total FROM(
  SELECT public.fn_ca_promo_restricted_at(c.club_id,l.to_entity_id,'table_stack',l.from_entity_id) n
  FROM(SELECT l.club_id club_id UNION SELECT club_id FROM public.ca_promo_profit_custody WHERE user_id=l.to_entity_id AND kind='table_stack' AND entity_id=l.from_entity_id AND amount>0
   UNION SELECT club_id FROM public.ca_promo_integrity_custody WHERE user_id=l.to_entity_id AND kind='table_stack' AND entity_id=l.from_entity_id AND amount>0)c)x;
 IF total>l.amount THEN RAISE EXCEPTION 'original_full_cashout_restricted_union_exceeds_credit';END IF;
 FOR r IN SELECT DISTINCT club_id FROM public.ca_promo_integrity_custody WHERE user_id=l.to_entity_id AND kind='table_stack' AND entity_id=l.from_entity_id AND amount>0 ORDER BY club_id LOOP
  unused:=public.fn_ca_promo_integrity_move(r.club_id,l.to_entity_id,'table_stack',l.from_entity_id,'player_wallet',l.to_entity_id,l.amount,l.club_id,l.to_entity_id);
 END LOOP;
 FOR r IN SELECT c.* FROM public.ca_promo_profit_custody c JOIN public.ca_promo_profit_gates g ON g.grant_id=c.grant_id AND g.unlocked_at IS NULL
 WHERE c.user_id=l.to_entity_id AND c.kind='table_stack' AND c.entity_id=l.from_entity_id AND c.amount>0
 AND NOT EXISTS(SELECT 1 FROM public.ca_promo_profit_overrides z WHERE z.grant_id=c.grant_id) ORDER BY c.grant_id,c.club_id LOOP
  PERFORM public.fn_ca_promo_profit_move_grant(r.grant_id,r.club_id,r.user_id,'table_stack',l.from_entity_id,'player_wallet',l.to_entity_id,r.amount,l.club_id,l.to_entity_id);
 END LOOP;
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_profit_charge_generation_complete()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 IF EXISTS(SELECT 1 FROM public.ca_promo_play_through_settings WHERE id AND enforced_from IS NOT NULL)
 AND NOT EXISTS(SELECT 1 FROM public.ca_promo_profit_charge_generations WHERE charge_ledger_id=NEW.charge_ledger_id) THEN
  RAISE EXCEPTION 'original_paid_charge_generation_not_recorded';
 END IF;
 RETURN NULL;
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_profit_close_empty_phase(p_grant uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 IF EXISTS(SELECT 1 FROM public.ca_promo_play_through_grants g WHERE g.id=p_grant AND g.remaining>0 AND g.closed_at IS NULL)
  OR EXISTS(SELECT 1 FROM public.ca_promo_profit_custody c WHERE c.grant_id=p_grant AND c.amount>0) THEN RETURN;END IF;
 UPDATE public.ca_promo_profit_fee_phases SET closed_at=clock_timestamp() WHERE grant_id=p_grant AND closed_at IS NULL;
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_profit_consume_entry_fee(p_charge uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE paid public.ca_promo_event_fee_consumption_receipts%ROWTYPE;source public.ca_promo_profit_event_charge_receipts%ROWTYPE;r record;o record;
 h numeric;w numeric;overlap numeric;needed numeric;leftover numeric;n numeric;case_overlap numeric;case_cost numeric;case_principal numeric;total numeric:=0;total_overlap numeric:=0;spent jsonb:='{}';
BEGIN
 SELECT * INTO paid FROM public.ca_promo_event_fee_consumption_receipts WHERE charge_ledger_id=p_charge;
 IF NOT FOUND THEN RETURN false;END IF;
 SELECT * INTO source FROM public.ca_promo_profit_event_charge_receipts WHERE charge_ledger_id=p_charge;
 IF NOT FOUND THEN RETURN false;END IF;
 IF ROW(source.club_id,source.user_id) IS DISTINCT FROM ROW(paid.club_id,paid.player_id) THEN RAISE EXCEPTION 'original_winnings_entry_earner_conflict';END IF;
 PERFORM 1 FROM public.tournament_refund_entitlements WHERE id=paid.entitlement_id FOR UPDATE;
 IF EXISTS(SELECT 1 FROM public.ca_promo_profit_entry_fee_spends WHERE charge_ledger_id=p_charge) THEN RETURN true;END IF;
 SELECT COALESCE(sum(original_amount),0) INTO w FROM public.ca_promo_profit_event_lots WHERE charge_ledger_id=p_charge;
 SELECT COALESCE(sum(original_amount),0) INTO overlap FROM public.ca_promo_profit_event_overlap_lots WHERE charge_ledger_id=p_charge;
 SELECT COALESCE(sum(original_amount),0) INTO h FROM public.ca_promo_integrity_event_lots WHERE charge_ledger_id=p_charge;
 IF w<>source.original_profit OR overlap<>source.original_overlap OR paid.original_promo+h+w-overlap>paid.charge_amount THEN RAISE EXCEPTION 'original_winnings_entry_funding_not_conserved';END IF;
 -- Existing H expense owns exact original case FIFO, including reviewed
 -- historical sources. Within each case, H-only capital precedes its W tag.
 FOR r IN SELECT f.case_id,f.amount,l.original_amount FROM public.ca_promo_integrity_fee_slices f JOIN public.ca_promo_integrity_event_lots l USING(case_id,charge_ledger_id) WHERE f.charge_ledger_id=p_charge ORDER BY f.case_id LOOP
  SELECT COALESCE(sum(original_amount),0) INTO case_overlap FROM public.ca_promo_profit_event_overlap_lots WHERE charge_ledger_id=p_charge AND case_id=r.case_id;
  leftover:=LEAST(case_overlap,GREATEST(r.amount-(r.original_amount-case_overlap),0));
  FOR o IN SELECT x.*,g.granted_at FROM public.ca_promo_profit_event_overlap_lots x JOIN public.ca_promo_play_through_grants g ON g.id=x.grant_id WHERE x.charge_ledger_id=p_charge AND x.case_id=r.case_id ORDER BY g.granted_at,g.id FOR UPDATE OF x LOOP
   EXIT WHEN leftover<=0;n:=LEAST(o.remaining,leftover);
   IF n>0 THEN
    UPDATE public.ca_promo_profit_event_overlap_lots SET remaining=remaining-n WHERE charge_ledger_id=p_charge AND grant_id=o.grant_id AND case_id=o.case_id;
    UPDATE public.ca_promo_profit_integrity_overlap x SET amount=x.amount-n FROM public.ca_promo_profit_event_lots l WHERE l.grant_id=o.grant_id AND l.charge_ledger_id=p_charge AND x.grant_id=o.grant_id AND x.case_id=o.case_id AND x.club_id=l.club_id AND x.user_id=l.user_id AND x.kind='event' AND x.entity_id=l.tournament_id AND x.amount>=n;
    IF NOT FOUND THEN RAISE EXCEPTION 'original_winnings_fee_overlap_missing';END IF;
    UPDATE public.ca_promo_profit_event_lots SET remaining=remaining-n WHERE grant_id=o.grant_id AND charge_ledger_id=p_charge AND remaining>=n;
    IF NOT FOUND THEN RAISE EXCEPTION 'original_winnings_fee_capital_missing';END IF;
    PERFORM public.fn_ca_promo_profit_move_grant(o.grant_id,source.club_id,source.user_id,'event',(SELECT tournament_id FROM public.ca_promo_profit_event_lots WHERE grant_id=o.grant_id AND charge_ledger_id=p_charge),NULL,NULL,n);
    spent:=jsonb_set(spent,ARRAY[o.grant_id::text],to_jsonb(COALESCE((spent->>o.grant_id::text)::numeric,0)+n));
    INSERT INTO public.ca_promo_profit_entry_fee_overlap_slices VALUES(p_charge,o.grant_id,o.case_id,n);
    total:=total+n;total_overlap:=total_overlap+n;leftover:=leftover-n;
   END IF;
  END LOOP;
  IF leftover<>0 THEN RAISE EXCEPTION 'original_winnings_case_fee_not_conserved';END IF;
 END LOOP;
 needed:=LEAST(w-overlap,GREATEST(round(paid.gross_fee*(paid.original_promo+h+w-overlap)/paid.charge_amount,2)-round(paid.gross_fee*(paid.original_promo+h)/paid.charge_amount,2),0));leftover:=needed;
 FOR r IN SELECT l.*,l.remaining-COALESCE((SELECT sum(x.remaining) FROM public.ca_promo_profit_event_overlap_lots x WHERE x.charge_ledger_id=l.charge_ledger_id AND x.grant_id=l.grant_id),0) only_remaining FROM public.ca_promo_profit_event_lots l JOIN public.ca_promo_play_through_grants g ON g.id=l.grant_id WHERE l.charge_ledger_id=p_charge ORDER BY g.granted_at,g.id FOR UPDATE OF l LOOP
  EXIT WHEN leftover<=0;n:=LEAST(r.only_remaining,leftover);
  IF n>0 THEN
   UPDATE public.ca_promo_profit_event_lots SET remaining=remaining-n WHERE grant_id=r.grant_id AND charge_ledger_id=p_charge;
   PERFORM public.fn_ca_promo_profit_move_grant(r.grant_id,r.club_id,r.user_id,'event',r.tournament_id,NULL,NULL,n);
   spent:=jsonb_set(spent,ARRAY[r.grant_id::text],to_jsonb(COALESCE((spent->>r.grant_id::text)::numeric,0)+n));
   total:=total+n;leftover:=leftover-n;
  END IF;
 END LOOP;
 IF leftover<>0 THEN RAISE EXCEPTION 'original_winnings_only_fee_not_conserved';END IF;
 INSERT INTO public.ca_promo_profit_entry_fee_spends VALUES(p_charge,paid.entitlement_id,paid.gross_fee,total,total_overlap);
 INSERT INTO public.ca_promo_profit_entry_fee_slices SELECT p_charge,key::uuid,value::numeric FROM jsonb_each_text(spent);
 RETURN true;
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_profit_credit_owned(p_source_kind text, p_source uuid, p_grant uuid, p_club uuid, p_user uuid, p_kind text, p_entity uuid, p_amount numeric)
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE g public.ca_promo_play_through_grants%ROWTYPE;prior public.ca_promo_profit_realization_receipts%ROWTYPE;
 phase uuid;restricted numeric:=0;
BEGIN
 IF p_source_kind NOT IN('cash_win','tournament_win','bbj','stake_refund') OR p_source IS NULL OR p_club IS NULL OR p_user IS NULL OR p_entity IS NULL
 OR p_kind NOT IN('player_wallet','agent_wallet','table_stack','pending_addon','event','ticket') OR p_amount IS NULL OR p_amount<0 OR p_amount<>round(p_amount,2)
 OR p_amount::text IN('NaN','Infinity','-Infinity') THEN RAISE EXCEPTION 'invalid_original_winnings_realization';END IF;
 SELECT * INTO STRICT g FROM public.ca_promo_play_through_grants WHERE id=p_grant FOR UPDATE;
 IF g.user_id IS DISTINCT FROM p_user THEN RAISE EXCEPTION 'original_winnings_recipient_mismatch';END IF;
 SELECT * INTO prior FROM public.ca_promo_profit_realization_receipts WHERE source_kind=p_source_kind AND source_id=p_source AND grant_id=p_grant;
 IF FOUND THEN
  IF ROW(prior.club_id,prior.user_id,prior.kind,prior.entity_id,prior.amount) IS DISTINCT FROM ROW(p_club,p_user,p_kind,p_entity,p_amount) THEN RAISE EXCEPTION 'original_winnings_realization_identity_reused';END IF;
  RETURN prior.restricted;
 END IF;
 -- 20261119053144: a credit adds no fee progress and decides on the gate as
 -- stored. The hourly sweep and the live cash-out settle release it; a
 -- payout never recomputes promo progress.
 IF p_amount>0 AND EXISTS(SELECT 1 FROM public.ca_promo_profit_gates w WHERE w.grant_id=p_grant AND w.unlocked_at IS NULL)
 AND NOT EXISTS(SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id=p_grant) THEN
  -- Expiry ends an empty original potential-W phase; a later exact original
  -- asset activates only now, behind all intervening gift blocks.
  IF g.expires_at<=clock_timestamp() AND NOT EXISTS(SELECT 1 FROM public.ca_promo_profit_custody c WHERE c.grant_id=p_grant AND c.amount>0) THEN
   UPDATE public.ca_promo_profit_fee_phases SET closed_at=g.expires_at WHERE grant_id=p_grant AND source_kind='gift' AND closed_at IS NULL;
  END IF;
  SELECT f.id INTO phase FROM public.ca_promo_profit_fee_phases f WHERE f.grant_id=p_grant AND f.closed_at IS NULL;
  IF phase IS NULL THEN
   INSERT INTO public.ca_promo_profit_fee_phases(grant_id,source_kind,source_id) VALUES(p_grant,p_source_kind,p_source) RETURNING id INTO phase;
  END IF;
  restricted:=p_amount;
  INSERT INTO public.ca_promo_profit_custody VALUES(p_grant,p_club,p_user,p_kind,p_entity,p_amount)
  ON CONFLICT(grant_id,club_id,user_id,kind,entity_id) DO UPDATE SET amount=public.ca_promo_profit_custody.amount+EXCLUDED.amount;
 END IF;
 INSERT INTO public.ca_promo_profit_realization_receipts(source_kind,source_id,grant_id,club_id,user_id,kind,entity_id,amount,restricted,phase_id)
 VALUES(p_source_kind,p_source,p_grant,p_club,p_user,p_kind,p_entity,p_amount,restricted,phase);
 RETURN restricted;
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_profit_earning_slices_conserved()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE sid uuid:=NEW.source_id;
BEGIN
 IF (SELECT amount FROM public.ca_promo_profit_earning_sources WHERE source_id=sid) IS DISTINCT FROM (SELECT sum(amount) FROM public.ca_promo_profit_earning_source_slices WHERE source_id=sid) THEN RAISE EXCEPTION 'original_tournament_earning_slices_not_conserved';END IF;
 RETURN NULL;
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_profit_event_cells(p_source uuid)
 RETURNS TABLE(earning_receipt_id uuid, charge_ledger_id uuid, grant_id uuid, case_id uuid, principal_amount numeric, profit_amount numeric, integrity_amount numeric, overlap_amount numeric, amount numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE src record;sl record;costs jsonb;cells jsonb;denominator numeric;gross_denominator numeric;use_gross boolean;
BEGIN
 IF p_source IS NULL THEN RETURN;END IF;
 SELECT * INTO STRICT src FROM public.ca_promo_profit_earning_sources WHERE source_id=p_source;
 IF (SELECT COALESCE(sum(x.amount),0) FROM public.ca_promo_profit_earning_source_slices x WHERE x.source_id=p_source)<>src.amount THEN RAISE EXCEPTION 'original_earning_slices_do_not_conserve_credit';END IF;
 FOR sl IN SELECT x.* FROM public.ca_promo_profit_earning_source_slices x WHERE x.source_id=p_source ORDER BY x.earning_receipt_id LOOP
  WITH charges AS(SELECT DISTINCT unnest(sl.charge_ledger_ids) id),priced AS(
   SELECT c.id,CASE WHEN p.charge_ledger_id IS NOT NULL THEN p.charge_amount WHEN a.ledger_id IS NOT NULL THEN l.amount ELSE COALESCE(f.amount,0) END gross,
    CASE WHEN p.charge_ledger_id IS NOT NULL THEN p.charge_amount-p.gross_fee WHEN a.ledger_id IS NOT NULL THEN l.amount ELSE COALESCE(f.amount,0) END risk
   FROM charges c LEFT JOIN public.chip_ledger l ON l.id=c.id
   LEFT JOIN public.ca_promo_event_fee_consumption_receipts p ON p.charge_ledger_id=c.id AND p.player_id=src.user_id
   LEFT JOIN public.ca_promo_event_realization_receipts a ON a.ledger_id=c.id AND a.user_id=src.user_id AND l.to_type='prize_liability' AND l.from_type IN('prize_liability','escrow')
   LEFT JOIN LATERAL(SELECT sum(x.amount) amount FROM public.ca_promo_free_buy_funding_slices x JOIN public.ca_promo_play_through_grants g ON g.id=x.grant_id AND g.user_id=src.user_id WHERE x.ledger_id=c.id)f ON true
  ) SELECT COALESCE(jsonb_agg(to_jsonb(x)),'[]'),COALESCE(sum(x.risk),0),COALESCE(sum(x.gross),0) INTO costs,denominator,gross_denominator FROM priced x;
  use_gross:=denominator=0;IF use_gross THEN denominator:=gross_denominator;END IF;
  IF denominator<=0 THEN
   IF EXISTS(SELECT 1 FROM public.ca_promo_event_principal_lots p JOIN public.ca_promo_play_through_grants g ON g.id=p.grant_id WHERE p.charge_ledger_id=ANY(sl.charge_ledger_ids) AND g.user_id=src.user_id)
   OR EXISTS(SELECT 1 FROM public.ca_promo_profit_event_lots w WHERE w.charge_ledger_id=ANY(sl.charge_ledger_ids) AND w.user_id=src.user_id) THEN RAISE EXCEPTION 'original_earning_investment_source_incomplete';END IF;
   CONTINUE;
  END IF;
  WITH price AS MATERIALIZED(SELECT x.id,CASE WHEN use_gross THEN x.gross ELSE x.risk END risk FROM jsonb_to_recordset(costs)x(id uuid,gross numeric,risk numeric)),p AS MATERIALIZED(
   SELECT x.charge_ledger_id,x.grant_id,sum(x.original_amount)-CASE WHEN use_gross THEN 0 ELSE COALESCE((SELECT sum(f.amount) FROM public.ca_promo_event_fee_consumption_slices f WHERE f.charge_ledger_id=x.charge_ledger_id AND f.grant_id=x.grant_id),0) END risk
   FROM public.ca_promo_event_principal_lots x JOIN public.ca_promo_play_through_grants g ON g.id=x.grant_id AND g.user_id=src.user_id WHERE x.charge_ledger_id=ANY(sl.charge_ledger_ids) GROUP BY x.charge_ledger_id,x.grant_id
  ),w AS MATERIALIZED(
   SELECT x.charge_ledger_id,x.grant_id,x.original_amount-CASE WHEN use_gross THEN 0 ELSE COALESCE((SELECT sum(f.amount) FROM public.ca_promo_profit_entry_fee_slices f WHERE f.charge_ledger_id=x.charge_ledger_id AND f.grant_id=x.grant_id),0) END risk
   FROM public.ca_promo_profit_event_lots x WHERE x.charge_ledger_id=ANY(sl.charge_ledger_ids) AND x.user_id=src.user_id
  ),h AS MATERIALIZED(
   SELECT x.charge_ledger_id,x.case_id,x.original_amount-CASE WHEN use_gross THEN 0 ELSE COALESCE((SELECT sum(f.amount) FROM public.ca_promo_integrity_fee_slices f WHERE f.charge_ledger_id=x.charge_ledger_id AND f.case_id=x.case_id),0) END risk
   FROM public.ca_promo_integrity_event_lots x WHERE x.charge_ledger_id=ANY(sl.charge_ledger_ids) AND x.user_id=src.user_id
  ),o AS MATERIALIZED(
   SELECT x.charge_ledger_id,x.grant_id,x.case_id,x.original_amount-CASE WHEN use_gross THEN 0 ELSE COALESCE((SELECT sum(f.amount) FROM public.ca_promo_profit_entry_fee_overlap_slices f WHERE f.charge_ledger_id=x.charge_ledger_id AND f.grant_id=x.grant_id AND f.case_id=x.case_id),0) END risk
   FROM public.ca_promo_profit_event_overlap_lots x JOIN public.ca_promo_profit_event_lots owner USING(grant_id,charge_ledger_id) WHERE x.charge_ledger_id=ANY(sl.charge_ledger_ids) AND owner.user_id=src.user_id
  ),components AS(
   SELECT x.charge_ledger_id,x.grant_id,NULL::uuid case_id,'p' kind,x.risk FROM p x
   UNION ALL SELECT x.charge_ledger_id,x.grant_id,NULL,'w',x.risk-COALESCE((SELECT sum(y.risk) FROM o y WHERE y.charge_ledger_id=x.charge_ledger_id AND y.grant_id=x.grant_id),0) FROM w x
   UNION ALL SELECT x.charge_ledger_id,x.grant_id,x.case_id,'o',x.risk FROM o x
   UNION ALL SELECT x.charge_ledger_id,NULL,x.case_id,'h',x.risk-COALESCE((SELECT sum(y.risk) FROM o y WHERE y.charge_ledger_id=x.charge_ledger_id AND y.case_id=x.case_id),0) FROM h x
   UNION ALL SELECT x.id,NULL,NULL,'c',x.risk-COALESCE((SELECT sum(y.risk) FROM p y WHERE y.charge_ledger_id=x.id),0)-COALESCE((SELECT sum(y.risk) FROM w y WHERE y.charge_ledger_id=x.id),0)-COALESCE((SELECT sum(y.risk) FROM h y WHERE y.charge_ledger_id=x.id),0)+COALESCE((SELECT sum(y.risk) FROM o y WHERE y.charge_ledger_id=x.id),0) FROM price x
  ) SELECT COALESCE(jsonb_agg(to_jsonb(x)),'[]') INTO cells FROM components x;
  IF EXISTS(SELECT 1 FROM jsonb_to_recordset(cells)x(risk numeric) WHERE x.risk<0)
  OR (SELECT COALESCE(sum(x.risk),0) FROM jsonb_to_recordset(cells)x(risk numeric))<>denominator THEN RAISE EXCEPTION 'original_earning_joint_sources_not_conserved';END IF;
  RETURN QUERY WITH raw AS(
   SELECT x.*,g.granted_at,sl.amount*x.risk/denominator exact FROM jsonb_to_recordset(cells)x(charge_ledger_id uuid,grant_id uuid,case_id uuid,kind text,risk numeric)
   LEFT JOIN public.ca_promo_play_through_grants g ON g.id=x.grant_id WHERE x.risk>0
  ),ranked AS(
   SELECT x.*,floor(x.exact*100)/100 base,row_number() OVER(ORDER BY x.exact*100-floor(x.exact*100) DESC,x.granted_at NULLS LAST,x.grant_id NULLS LAST,x.case_id NULLS LAST,x.charge_ledger_id,x.kind) rank,sum(floor(x.exact*100)/100) OVER() base_total FROM raw x
  ),allocated AS(SELECT x.*,x.base+CASE WHEN x.rank<=round((sl.amount-x.base_total)*100)::integer THEN .01 ELSE 0 END allocated FROM ranked x)
  SELECT sl.earning_receipt_id,x.charge_ledger_id,x.grant_id,x.case_id,
   CASE WHEN x.kind='p' THEN x.allocated ELSE 0 END,CASE WHEN x.kind IN('w','o') THEN x.allocated ELSE 0 END,
   CASE WHEN x.kind IN('h','o') AND NOT EXISTS(SELECT 1 FROM public.ca_promo_integrity_releases z WHERE z.case_id=x.case_id) THEN x.allocated ELSE 0 END,
   CASE WHEN x.kind='o' AND NOT EXISTS(SELECT 1 FROM public.ca_promo_integrity_releases z WHERE z.case_id=x.case_id) THEN x.allocated ELSE 0 END,x.allocated FROM allocated x;
 END LOOP;
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_profit_finish_cash(p_hand uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE p record;r record;k record;gain numeric;risk numeric;denominator numeric;total numeric;restricted numeric;incoming numeric;target numeric;leftover numeric;n numeric;active_risk numeric;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.ca_promo_profit_cash_positions WHERE hand_id=p_hand) THEN RETURN;END IF;
 INSERT INTO public.ca_promo_profit_cash_results(hand_id) VALUES(p_hand) ON CONFLICT(hand_id) DO NOTHING;
 IF NOT FOUND THEN RETURN;END IF;
 PERFORM public.fn_ca_promo_profit_retire_cash(p_hand);
 FOR p IN SELECT * FROM public.ca_promo_profit_cash_positions WHERE hand_id=p_hand AND stack_after>stack_before ORDER BY club_id,user_id LOOP
  gain:=p.stack_after-p.stack_before;
  SELECT sum(i.eligible_contribution),min(i.total_contribution) INTO risk,denominator FROM public.ca_promo_profit_cash_investment i WHERE i.hand_id=p_hand AND i.user_id=p.user_id;
  IF risk IS NULL THEN CONTINUE;END IF;
  IF denominator<=0 OR risk>denominator THEN RAISE EXCEPTION 'original_cash_profit_investment_invalid';END IF;
  total:=round(gain*risk/denominator,2);
  FOR r IN WITH raw AS(SELECT i.grant_id,g.granted_at,gain*i.eligible_contribution/denominator exact FROM public.ca_promo_profit_cash_investment i JOIN public.ca_promo_play_through_grants g ON g.id=i.grant_id WHERE i.hand_id=p_hand AND i.user_id=p.user_id),ranked AS(SELECT *,floor(exact*100)/100 base,row_number() OVER(ORDER BY exact*100-floor(exact*100) DESC,granted_at,grant_id) rank,sum(floor(exact*100)/100) OVER() base_total FROM raw)
   SELECT grant_id,base+CASE WHEN rank<=round((total-base_total)*100)::integer THEN .01 ELSE 0 END amount FROM ranked ORDER BY granted_at,grant_id LOOP
   IF r.amount>0 THEN restricted:=public.fn_ca_promo_profit_credit_owned('cash_win',p_hand,r.grant_id,p.club_id,p.user_id,'table_stack',p.table_id,r.amount);END IF;
  END LOOP;
  -- Each incoming source-review case receives the same frozen own-investment
  -- fraction. Row/column capacities keep cent rounding within actual W and H.
  SELECT COALESCE(sum(GREATEST(h.amount-COALESCE((SELECT (v->>'amount')::numeric FROM jsonb_array_elements(p.review_positions)v WHERE (v->>'case_id')::uuid=h.case_id),0),0)),0) INTO incoming
   FROM public.ca_promo_integrity_custody h WHERE h.club_id=p.club_id AND h.user_id=p.user_id AND h.kind='table_stack' AND h.entity_id=p.table_id AND h.amount>0 AND NOT EXISTS(SELECT 1 FROM public.ca_promo_integrity_releases z WHERE z.case_id=h.case_id);
  SELECT COALESCE(sum(i.eligible_contribution),0) INTO active_risk FROM public.ca_promo_profit_cash_investment i
   JOIN public.ca_promo_profit_realization_receipts paid ON paid.source_kind='cash_win' AND paid.source_id=p_hand AND paid.grant_id=i.grant_id AND paid.restricted>0 WHERE i.hand_id=p_hand AND i.user_id=p.user_id;
  target:=round(incoming*active_risk/denominator,2);
  -- Floor all exact cells first; largest fractional cells receive spare cents
  -- only while both the paid gain's W column and incoming H row have capacity.
  FOR r IN SELECT h.case_id,i.grant_id,GREATEST(h.amount-COALESCE((SELECT (v->>'amount')::numeric FROM jsonb_array_elements(p.review_positions)v WHERE (v->>'case_id')::uuid=h.case_id),0),0)*i.eligible_contribution/denominator exact
   FROM public.ca_promo_integrity_custody h CROSS JOIN public.ca_promo_profit_cash_investment i JOIN public.ca_promo_profit_realization_receipts paid ON paid.source_kind='cash_win' AND paid.source_id=p_hand AND paid.grant_id=i.grant_id AND paid.restricted>0
   WHERE i.hand_id=p_hand AND i.user_id=p.user_id AND h.club_id=p.club_id AND h.user_id=p.user_id AND h.kind='table_stack' AND h.entity_id=p.table_id AND h.amount>0 AND NOT EXISTS(SELECT 1 FROM public.ca_promo_integrity_releases z WHERE z.case_id=h.case_id) LOOP
   INSERT INTO public.ca_promo_profit_cash_intersections VALUES(p_hand,r.case_id,r.grant_id,floor(r.exact*100)/100);
  END LOOP;
  SELECT target-COALESCE(sum(x.amount),0) INTO leftover FROM public.ca_promo_profit_cash_intersections x JOIN public.ca_promo_play_through_grants g ON g.id=x.grant_id WHERE x.hand_id=p_hand AND g.user_id=p.user_id;
  -- An already earned/overridden source creates no W column or intersection.
  IF NOT EXISTS(SELECT 1 FROM public.ca_promo_profit_realization_receipts x WHERE x.source_kind='cash_win' AND x.source_id=p_hand AND x.user_id=p.user_id AND x.restricted>0) THEN CONTINUE;END IF;
  target:=LEAST(target,(SELECT COALESCE(sum(x.restricted),0) FROM public.ca_promo_profit_realization_receipts x WHERE x.source_kind='cash_win' AND x.source_id=p_hand AND x.user_id=p.user_id));
  SELECT target-COALESCE(sum(x.amount),0) INTO leftover FROM public.ca_promo_profit_cash_intersections x JOIN public.ca_promo_play_through_grants g ON g.id=x.grant_id WHERE x.hand_id=p_hand AND g.user_id=p.user_id;
  FOR r IN SELECT x.case_id,x.grant_id,(GREATEST(h.amount-COALESCE((SELECT (v->>'amount')::numeric FROM jsonb_array_elements(p.review_positions)v WHERE (v->>'case_id')::uuid=x.case_id),0),0)*i.eligible_contribution/denominator)*100-floor((GREATEST(h.amount-COALESCE((SELECT (v->>'amount')::numeric FROM jsonb_array_elements(p.review_positions)v WHERE (v->>'case_id')::uuid=x.case_id),0),0)*i.eligible_contribution/denominator)*100) remainder
   FROM public.ca_promo_profit_cash_intersections x JOIN public.ca_promo_integrity_custody h ON h.case_id=x.case_id AND h.club_id=p.club_id AND h.user_id=p.user_id AND h.kind='table_stack' AND h.entity_id=p.table_id JOIN public.ca_promo_profit_cash_investment i ON i.hand_id=p_hand AND i.grant_id=x.grant_id JOIN public.ca_promo_play_through_grants g ON g.id=x.grant_id WHERE x.hand_id=p_hand AND i.user_id=p.user_id ORDER BY remainder DESC,g.granted_at,g.id,x.case_id LOOP
   EXIT WHEN leftover<=0;
   IF (SELECT COALESCE(sum(amount),0) FROM public.ca_promo_profit_cash_intersections WHERE hand_id=p_hand AND grant_id=r.grant_id)+.01<=(SELECT paid.restricted FROM public.ca_promo_profit_realization_receipts paid WHERE source_kind='cash_win' AND source_id=p_hand AND grant_id=r.grant_id)
    AND (SELECT COALESCE(sum(amount),0) FROM public.ca_promo_profit_cash_intersections WHERE hand_id=p_hand AND case_id=r.case_id)+.01<=(SELECT GREATEST(h.amount-COALESCE((SELECT (v->>'amount')::numeric FROM jsonb_array_elements(p.review_positions)v WHERE (v->>'case_id')::uuid=r.case_id),0),0) FROM public.ca_promo_integrity_custody h WHERE h.case_id=r.case_id AND h.club_id=p.club_id AND h.user_id=p.user_id AND h.kind='table_stack' AND h.entity_id=p.table_id) THEN
    UPDATE public.ca_promo_profit_cash_intersections SET amount=amount+.01 WHERE hand_id=p_hand AND case_id=r.case_id AND grant_id=r.grant_id;leftover:=leftover-.01;
   END IF;
  END LOOP;
  IF leftover<>0 THEN RAISE EXCEPTION 'original_cash_winnings_intersection_not_conserved';END IF;
  INSERT INTO public.ca_promo_profit_integrity_overlap
   SELECT x.grant_id,x.case_id,p.club_id,p.user_id,'table_stack',p.table_id,x.amount FROM public.ca_promo_profit_cash_intersections x JOIN public.ca_promo_play_through_grants g ON g.id=x.grant_id WHERE x.hand_id=p_hand AND g.user_id=p.user_id AND x.amount>0
   ON CONFLICT(grant_id,case_id,club_id,user_id,kind,entity_id) DO UPDATE SET amount=public.ca_promo_profit_integrity_overlap.amount+EXCLUDED.amount;
  IF public.fn_ca_promo_restricted_at(p.club_id,p.user_id,'table_stack',p.table_id)>p.stack_after THEN RAISE EXCEPTION 'original_cash_restrictions_exceed_paid_stack';END IF;
 END LOOP;
 UPDATE public.ca_promo_profit_cash_results SET completed_at=clock_timestamp() WHERE hand_id=p_hand;
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_profit_finish_entry_fee(p_charge uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 -- 20261119053144 (restores 20261119001629 over 20261119002717): every entry
 -- fee, a satellite seat or a paid entry, is consumed exactly once and never
 -- settles promo progress. The hourly sweep and the live cash-out do.
 IF NOT public.fn_ca_promo_profit_consume_entry_fee(p_charge) THEN RETURN;END IF;
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_profit_follow_integrity(p_case uuid, p_club uuid, p_user uuid, p_from text, p_from_id uuid, p_to text, p_to_id uuid, p_to_club uuid, p_to_user uuid, p_case_before numeric, p_amount numeric)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE r record;overlap numeric;leftover numeric;n numeric;destination text;destination_id uuid;
BEGIN
 IF p_from=p_to AND p_from_id=p_to_id AND p_club=p_to_club AND p_user=p_to_user THEN RETURN;END IF;
 SELECT COALESCE(sum(o.amount),0) INTO overlap FROM public.ca_promo_profit_integrity_overlap o
 JOIN public.ca_promo_profit_gates g ON g.grant_id=o.grant_id AND g.unlocked_at IS NULL
 WHERE o.case_id=p_case AND o.club_id=p_club AND o.user_id=p_user AND o.kind=p_from AND o.entity_id=p_from_id AND NOT EXISTS(SELECT 1 FROM public.ca_promo_profit_overrides z WHERE z.grant_id=o.grant_id);
 IF overlap>p_case_before THEN RAISE EXCEPTION 'original_winnings_integrity_overlap_exceeds_case';END IF;
 leftover:=LEAST(overlap,GREATEST(p_amount-(p_case_before-overlap),0));
 -- A gambling recipient can inherit the original review case, but does not
 -- inherit the losing player's own two-times winnings gate.
 IF p_to IS NOT NULL AND p_to_user=p_user THEN destination:=p_to;destination_id:=p_to_id;END IF;
 FOR r IN SELECT o.* FROM public.ca_promo_profit_integrity_overlap o
 JOIN public.ca_promo_profit_gates g ON g.grant_id=o.grant_id AND g.unlocked_at IS NULL
 JOIN public.ca_promo_play_through_grants original ON original.id=o.grant_id
 WHERE o.case_id=p_case AND o.club_id=p_club AND o.user_id=p_user AND o.kind=p_from AND o.entity_id=p_from_id AND o.amount>0 AND NOT EXISTS(SELECT 1 FROM public.ca_promo_profit_overrides z WHERE z.grant_id=o.grant_id)
 ORDER BY original.granted_at,original.id FOR UPDATE OF o LOOP
  EXIT WHEN leftover<=0;n:=LEAST(r.amount,leftover);
  UPDATE public.ca_promo_profit_integrity_overlap SET amount=amount-n WHERE grant_id=r.grant_id AND case_id=p_case
  AND club_id=p_club AND user_id=p_user AND kind=p_from AND entity_id=p_from_id;
  IF destination IS NOT NULL THEN
   INSERT INTO public.ca_promo_profit_integrity_overlap VALUES(r.grant_id,p_case,p_to_club,p_user,destination,destination_id,n)
   ON CONFLICT(grant_id,case_id,club_id,user_id,kind,entity_id) DO UPDATE SET amount=public.ca_promo_profit_integrity_overlap.amount+EXCLUDED.amount;
  END IF;
  PERFORM public.fn_ca_promo_profit_move_grant(r.grant_id,p_club,p_user,p_from,p_from_id,destination,destination_id,n,p_to_club,CASE WHEN destination IS NULL THEN p_user ELSE p_to_user END);
  leftover:=leftover-n;
 END LOOP;
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_profit_gate_is_final()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 IF TG_OP='UPDATE' AND NEW.grant_id=OLD.grant_id AND OLD.unlocked_at IS NULL AND NEW.unlocked_at IS NOT NULL AND isfinite(NEW.unlocked_at) THEN RETURN NEW;END IF;
 RAISE EXCEPTION 'original_winnings_unlock_is_final' USING ERRCODE='23514';
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_profit_generation_immutable()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN RAISE EXCEPTION 'original_tournament_earning_evidence_is_immutable' USING ERRCODE='23514';END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_profit_guard_exit(p_ledger uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  l public.chip_ledger%ROWTYPE;
  restricted numeric;
  balance numeric;
BEGIN
  SELECT * INTO STRICT l FROM public.chip_ledger WHERE id = p_ledger;
  IF l.from_type NOT IN ('player_wallet', 'agent_wallet')
     OR public.fn_ca_promo_profit_locked_at(l.club_id, l.from_entity_id, l.from_type, l.from_entity_id) <= 0 THEN
    RETURN;
  END IF;
  restricted := public.fn_ca_promo_restricted_at(l.club_id, l.from_entity_id, l.from_type, l.from_entity_id);
  IF l.from_type = 'agent_wallet' THEN
    SELECT agent_wallet_balance INTO balance FROM public.agents WHERE club_id = l.club_id AND user_id = l.from_entity_id;
  ELSE
    SELECT chip_balance INTO balance FROM public.club_members WHERE club_id = l.club_id AND user_id = l.from_entity_id;
  END IF;
  IF COALESCE(balance, 0) < restricted THEN
    RAISE EXCEPTION 'Promo Winnings Stay Locked Until 4x Fees On All Promo Chips Plus 2x Fees On Profit Are Paid.'
      USING ERRCODE = 'P0001', HINT = 'promo_winnings_play_through_locked';
  END IF;
END;
$function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_profit_initial_generation(p_registration uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE r public.tournament_players%ROWTYPE;g public.ca_promo_profit_event_generations%ROWTYPE;
BEGIN
 SELECT * INTO g FROM public.ca_promo_profit_event_generations WHERE id=p_registration;
 IF FOUND THEN RETURN g.id;END IF;
 SELECT * INTO STRICT r FROM public.tournament_players WHERE id=p_registration;
 IF r.club_id IS NULL THEN RAISE EXCEPTION 'original_tournament_earning_club_missing';END IF;
 INSERT INTO public.ca_promo_profit_event_generations(id,registration_id,tournament_id,user_id,earning_club_id,operation_ref)
 VALUES(r.id,r.id,r.tournament_id,r.user_id,r.club_id,'registration:'||r.id) ON CONFLICT(id) DO NOTHING;
 INSERT INTO public.ca_promo_profit_generation_heads VALUES(r.id,r.id) ON CONFLICT(registration_id) DO NOTHING;
 RETURN r.id;
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_profit_locked_at(p_club uuid, p_user uuid, p_kind text, p_entity uuid)
 RETURNS numeric
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_raw numeric := 0;
  v_total_profit_held numeric := 0;
  v_pool_fees numeric := 0;
  v_principal_target numeric := 0;
  v_full_target numeric := 0;
  v_overlap numeric := 0;
BEGIN
  SELECT COALESCE(sum(c.amount), 0) INTO v_raw
    FROM public.ca_promo_profit_custody c
    JOIN public.ca_promo_profit_gates g ON g.grant_id = c.grant_id AND g.unlocked_at IS NULL
   WHERE c.club_id = p_club
     AND c.user_id = p_user
     AND c.kind = p_kind
     AND c.entity_id = p_entity
     AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = c.grant_id);

  IF v_raw <= 0 OR p_kind NOT IN ('player_wallet', 'agent_wallet') THEN
    RETURN v_raw;
  END IF;

  SELECT COALESCE(sum(c.amount), 0) INTO v_total_profit_held
    FROM public.ca_promo_profit_custody c
    JOIN public.ca_promo_profit_gates g ON g.grant_id = c.grant_id AND g.unlocked_at IS NULL
   WHERE c.club_id = p_club
     AND c.user_id = p_user
     AND c.amount > 0
     AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = c.grant_id);

  SELECT COALESCE(max(s.fees), 0),
         COALESCE(max(s.consumed_prefix), 0)
    INTO v_pool_fees, v_principal_target
    FROM public.fn_ca_promo_shared_fee_state(p_club, p_user) s
   WHERE s.consumed_prefix > 0;

  v_full_target := round(v_principal_target + v_total_profit_held * 2, 2);
  v_overlap := public.fn_ca_promo_profit_overlap_at(p_club, p_user, p_kind, p_entity);

  IF v_pool_fees >= v_full_target THEN
    RETURN GREATEST(v_overlap, 0);
  END IF;

  RETURN GREATEST(v_raw, v_overlap, 0);
END;
$function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_profit_move_grant(p_grant uuid, p_club uuid, p_user uuid, p_from text, p_from_id uuid, p_to text, p_to_id uuid, p_amount numeric, p_to_club uuid DEFAULT NULL::uuid, p_to_user uuid DEFAULT NULL::uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 IF p_amount IS NULL OR p_amount<0 OR p_amount<>round(p_amount,2) OR p_amount::text IN('NaN','Infinity','-Infinity')
 OR (p_to IS NULL) IS DISTINCT FROM (p_to_id IS NULL) THEN RAISE EXCEPTION 'invalid_original_winnings_movement';END IF;
 IF COALESCE(p_to_user,p_user)<>p_user THEN RAISE EXCEPTION 'winnings_cannot_transfer_to_another_player';END IF;
 IF p_amount=0 OR (p_from=p_to AND p_from_id=p_to_id AND COALESCE(p_to_club,p_club)=p_club) THEN RETURN;END IF;
 PERFORM 1 FROM public.ca_promo_play_through_grants WHERE id=p_grant FOR UPDATE;
 UPDATE public.ca_promo_profit_custody SET amount=amount-p_amount WHERE grant_id=p_grant AND club_id=p_club AND user_id=p_user
 AND kind=p_from AND entity_id=p_from_id AND amount>=p_amount;
 IF NOT FOUND THEN RAISE EXCEPTION 'original_winnings_position_missing';END IF;
 IF p_to IS NOT NULL THEN
 INSERT INTO public.ca_promo_profit_custody VALUES(p_grant,COALESCE(p_to_club,p_club),p_user,p_to,p_to_id,p_amount)
 ON CONFLICT(grant_id,club_id,user_id,kind,entity_id) DO UPDATE SET amount=public.ca_promo_profit_custody.amount+EXCLUDED.amount;
 ELSE PERFORM public.fn_ca_promo_profit_close_empty_phase(p_grant);END IF;
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_profit_movement_is_final()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN RAISE EXCEPTION 'original_winnings_movement_receipt_is_immutable';END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_profit_on_funding()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE h public.ca_promo_profit_funding_sources%ROWTYPE;r record;current_w numeric;current_o numeric;oh numeric;n numeric;leftover numeric;own_same boolean;
BEGIN
 SELECT * INTO STRICT h FROM public.ca_promo_profit_funding_sources WHERE ledger_id=NEW.ledger_id;
 own_same:=h.source_kind=h.destination_kind AND h.source_entity_id=h.destination_id AND h.source_club_id=h.destination_club_id;
 leftover:=CASE WHEN own_same THEN 0 ELSE LEAST(h.profit_before-h.overlap_before,GREATEST(h.amount-(h.source_balance_before-h.principal_before-h.profit_before-h.integrity_before+h.overlap_before),0)) END;
 -- Leave existing restricted winnings in place when principal paid the whole entry.
 IF NEW.destination_kind='event' AND NEW.principal_moved=NEW.amount THEN leftover:=0; END IF;
 FOR r IN SELECT x.* FROM jsonb_to_recordset(h.source_lots)x(grant_id uuid,profit_before numeric,overlap_before numeric,cases jsonb)
 JOIN public.ca_promo_play_through_grants g ON g.id=x.grant_id ORDER BY g.granted_at,g.id LOOP
  SELECT COALESCE(sum(o.amount),0) INTO current_o FROM public.ca_promo_profit_integrity_overlap o
   WHERE o.grant_id=r.grant_id AND o.club_id=h.source_club_id AND o.user_id=h.user_id AND o.kind=h.source_kind AND o.entity_id=h.source_entity_id
   AND o.case_id IN(SELECT (x->>'case_id')::uuid FROM jsonb_array_elements(r.cases)x);
  oh:=r.overlap_before-current_o;
  SELECT COALESCE(sum(c.amount),0) INTO current_w FROM public.ca_promo_profit_custody c WHERE c.grant_id=r.grant_id AND c.club_id=h.source_club_id AND c.user_id=h.user_id AND c.kind=h.source_kind AND c.entity_id=h.source_entity_id;
  IF oh<0 OR oh>r.overlap_before OR r.profit_before-current_w<>oh THEN RAISE EXCEPTION 'original_winnings_H_movement_incomplete';END IF;
  n:=LEAST(r.profit_before-r.overlap_before,leftover);
  PERFORM public.fn_ca_promo_profit_move_grant(r.grant_id,h.source_club_id,h.user_id,h.source_kind,h.source_entity_id,h.destination_kind,h.destination_id,n,h.destination_club_id,h.user_id);
  INSERT INTO public.ca_promo_profit_funding_lots VALUES(h.ledger_id,r.grant_id,r.profit_before,r.overlap_before,n+oh,oh);
  leftover:=leftover-n;
 END LOOP;
 IF leftover<>0 THEN RAISE EXCEPTION 'original_winnings_funding_lots_incomplete';END IF;
 IF h.destination_kind='event' THEN PERFORM public.fn_ca_promo_profit_record_event(h.ledger_id);END IF;
 RETURN NULL;
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_profit_on_pending()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE h public.ca_promo_profit_pending_sources%ROWTYPE;r record;oh_a numeric;oh_r numeric;current_w numeric;n numeric;leftover numeric;
BEGIN
 SELECT * INTO STRICT h FROM public.ca_promo_profit_pending_sources WHERE pending_addon_id=NEW.pending_addon_id;
 leftover:=LEAST(h.profit_before-h.overlap_before,GREATEST(h.applied-(h.amount-h.principal_before-h.profit_before-h.integrity_before+h.overlap_before),0));
 FOR r IN SELECT x.* FROM jsonb_to_recordset(h.source_lots)x(grant_id uuid,profit_before numeric,overlap_before numeric,cases jsonb)
 JOIN public.ca_promo_play_through_grants g ON g.id=x.grant_id ORDER BY g.granted_at,g.id LOOP
  SELECT COALESCE(sum(COALESCE((SELECT o.amount FROM public.ca_promo_profit_integrity_overlap o WHERE o.grant_id=r.grant_id AND o.case_id=(x->>'case_id')::uuid AND o.club_id=h.source_club_id AND o.user_id=h.user_id AND o.kind='table_stack' AND o.entity_id=h.destination_id),0)-(x->>'applied_before')::numeric),0),
   COALESCE(sum(COALESCE((SELECT o.amount FROM public.ca_promo_profit_integrity_overlap o WHERE o.grant_id=r.grant_id AND o.case_id=(x->>'case_id')::uuid AND o.club_id=h.source_club_id AND o.user_id=h.user_id AND o.kind='player_wallet' AND o.entity_id=h.user_id),0)-(x->>'refund_before')::numeric),0)
   INTO oh_a,oh_r FROM jsonb_array_elements(r.cases)x;
  SELECT COALESCE(sum(amount),0) INTO current_w FROM public.ca_promo_profit_custody WHERE grant_id=r.grant_id AND club_id=h.source_club_id AND user_id=h.user_id AND kind='pending_addon' AND entity_id=h.pending_addon_id;
  IF oh_a<0 OR oh_r<0 OR oh_a+oh_r<>r.overlap_before OR r.profit_before-current_w<>r.overlap_before THEN RAISE EXCEPTION 'original_pending_WH_split_incomplete';END IF;
  n:=LEAST(r.profit_before-r.overlap_before,leftover);
  IF n>0 THEN PERFORM public.fn_ca_promo_profit_move_grant(r.grant_id,h.source_club_id,h.user_id,'pending_addon',h.pending_addon_id,'table_stack',h.destination_id,n);END IF;
  PERFORM public.fn_ca_promo_profit_move_grant(r.grant_id,h.source_club_id,h.user_id,'pending_addon',h.pending_addon_id,'player_wallet',h.user_id,r.profit_before-r.overlap_before-n);
  INSERT INTO public.ca_promo_profit_pending_lots VALUES(h.pending_addon_id,r.grant_id,r.profit_before,r.overlap_before,n+oh_a,r.profit_before-r.overlap_before-n+oh_r,oh_a,oh_r);
  leftover:=leftover-n;
 END LOOP;
 IF leftover<>0 THEN RAISE EXCEPTION 'original_pending_W_split_incomplete';END IF;
 RETURN NULL;
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_profit_overlap_at(p_club uuid, p_user uuid, p_kind text, p_entity uuid)
 RETURNS numeric
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 SELECT COALESCE(sum(o.amount),0) FROM public.ca_promo_profit_integrity_overlap o
 JOIN public.ca_promo_profit_gates g ON g.grant_id=o.grant_id AND g.unlocked_at IS NULL
 WHERE o.club_id=p_club AND o.user_id=p_user AND o.kind=p_kind AND o.entity_id=p_entity
 AND NOT EXISTS(SELECT 1 FROM public.ca_promo_integrity_releases r WHERE r.case_id=o.case_id)
 AND NOT EXISTS(SELECT 1 FROM public.ca_promo_profit_overrides z WHERE z.grant_id=o.grant_id);
$function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_profit_phase_is_final()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 IF TG_OP='UPDATE' AND ROW(NEW.id,NEW.grant_id,NEW.source_kind,NEW.source_id,NEW.activated_at) IS NOT DISTINCT FROM ROW(OLD.id,OLD.grant_id,OLD.source_kind,OLD.source_id,OLD.activated_at)
 AND OLD.closed_at IS NULL AND NEW.closed_at IS NOT NULL AND isfinite(NEW.closed_at) AND NEW.closed_at>=OLD.activated_at THEN RETURN NEW;END IF;
 RAISE EXCEPTION 'original_winnings_fee_phase_is_final' USING ERRCODE='23514';
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_profit_prelock_source(p_club uuid, p_user uuid, p_kind text, p_entity uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE scopes jsonb;r record;
BEGIN
 SELECT jsonb_agg(jsonb_build_object('club_id',s.club_id,'user_id',s.user_id) ORDER BY s.club_id,s.user_id) INTO scopes
 FROM(SELECT p_club club_id,p_user user_id UNION
  SELECT g.club_id,g.user_id FROM public.ca_promo_profit_custody c
  JOIN public.ca_promo_profit_gates w ON w.grant_id=c.grant_id AND w.unlocked_at IS NULL
  JOIN public.ca_promo_play_through_grants g ON g.id=c.grant_id
  WHERE c.user_id=p_user AND c.kind=p_kind AND c.entity_id=p_entity AND c.amount>0
   AND (c.club_id=p_club OR p_kind='table_stack')
   AND NOT EXISTS(SELECT 1 FROM public.ca_promo_profit_overrides z WHERE z.grant_id=c.grant_id))s;
 FOR r IN SELECT * FROM jsonb_to_recordset(scopes)x(club_id uuid,user_id uuid) ORDER BY club_id,user_id LOOP
  IF NOT pg_try_advisory_xact_lock(hashtextextended('ca_promo_play_through:'||r.club_id::text||':'||r.user_id::text,0)) THEN
   RAISE EXCEPTION 'original_promo_scope_busy' USING ERRCODE='55P03';END IF;
 END LOOP;
 PERFORM 1 FROM public.ca_promo_play_through_grants g WHERE EXISTS(
  SELECT 1 FROM jsonb_to_recordset(scopes)x(club_id uuid,user_id uuid) WHERE g.club_id=x.club_id AND g.user_id=x.user_id)
 ORDER BY g.granted_at,g.id FOR UPDATE OF g NOWAIT;
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_profit_project_earning(p_ledger uuid, p_source uuid, p_destination text, p_destination_id uuid)
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE principal numeric;held numeric;
BEGIN
 principal:=public.fn_ca_promo_profit_return_event_principal(p_ledger,p_source,p_destination,p_destination_id);
 held:=public.fn_ca_promo_profit_return_event_integrity(p_ledger,p_source,p_destination,p_destination_id);
 -- W owner consumes exact P/H return receipts, moves existing W/WH capital,
 -- then aggregates new W once per original grant/actual ledger.
 PERFORM public.fn_ca_promo_profit_realize_event(p_ledger,p_source,p_destination,p_destination_id);
 RETURN principal;
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_profit_realize_event(p_ledger uuid, p_source uuid, p_destination text, p_destination_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE l public.chip_ledger%ROWTYPE;s record;b record;r record;o record;e public.tournament_refund_entitlements%ROWTYPE;v_user uuid;club uuid;earning uuid;source_charge uuid;
 only_before numeric;only_budget numeric;capital numeric;overlap_return numeric;principal_return numeric;n numeric;total numeric:=0;created numeric:=0;new_amount numeric;new_by_grant jsonb:='{}';dest_kind text:=p_destination;dest_id uuid:=p_destination_id;
 v_is_freeroll boolean:=false;
BEGIN
 SELECT * INTO STRICT l FROM public.chip_ledger WHERE id=p_ledger;
 IF EXISTS(SELECT 1 FROM public.ca_promo_profit_event_winnings_receipts WHERE ledger_id=l.id) THEN RETURN;END IF;
 IF l.from_type<>'prize_liability' OR l.amount<=0 OR dest_kind NOT IN('player_wallet','event','ticket') OR dest_id IS NULL THEN RAISE EXCEPTION 'original_winnings_event_credit_required';END IF;
 IF p_source IS NOT NULL THEN
  SELECT * INTO STRICT s FROM public.ca_promo_profit_earning_sources WHERE source_id=p_source;
  IF ROW(s.tournament_id,s.amount) IS DISTINCT FROM ROW(l.from_entity_id,l.amount) OR NOT EXISTS(SELECT 1 FROM public.ca_promo_profit_earning_credit_links x WHERE x.ledger_id=l.id AND x.source_id=p_source) THEN RAISE EXCEPTION 'original_winnings_earning_ledger_mismatch';END IF;
  v_user:=s.user_id;club:=CASE WHEN dest_kind='player_wallet' THEN l.club_id ELSE s.earning_club_id END;
  -- FREEROLL_WINNINGS_ARE_PROMO_CHIPS_20261219
  v_is_freeroll:=public.fn_ca_promo_is_freeroll_tournament(l.from_entity_id);
 ELSE
  source_charge:=NULL;
  IF dest_kind='ticket' AND l.metadata->>'kind'='tournament_entry_ticket_return' THEN
   SELECT * INTO e FROM public.tournament_refund_entitlements WHERE id=NULLIF(l.metadata->>'entitlement_id','')::uuid;
  ELSE
   SELECT * INTO e FROM public.tournament_refund_entitlements WHERE id=NULLIF(current_setting('app.ca_promo_refund_entitlement',true),'')::uuid;
  END IF;
  IF NOT EXISTS(SELECT 1 FROM public.ca_promo_profit_event_lots x JOIN public.ca_promo_profit_gates gate ON gate.grant_id=x.grant_id AND gate.unlocked_at IS NULL
   WHERE x.tournament_id=l.from_entity_id AND x.user_id=COALESCE(e.user_id,NULLIF(l.metadata->>'user_id','')::uuid,l.to_entity_id) AND (e.id IS NULL OR x.charge_ledger_id=e.source_ledger_id) AND x.remaining>0 AND NOT EXISTS(SELECT 1 FROM public.ca_promo_profit_overrides z WHERE z.grant_id=x.grant_id)) THEN
   INSERT INTO public.ca_promo_profit_event_winnings_receipts VALUES(l.id,NULL,COALESCE(e.user_id,NULLIF(l.metadata->>'user_id','')::uuid,l.to_entity_id),l.club_id,dest_kind,dest_id,0,0);RETURN;
  END IF;
  IF e.id IS NULL THEN RAISE EXCEPTION 'original_winnings_refund_identity_required';END IF;
  IF e.tournament_id<>l.from_entity_id OR e.gross<>l.amount OR (dest_kind='player_wallet' AND (l.to_entity_id<>e.user_id OR l.club_id<>e.refund_wallet_club_id)) THEN RAISE EXCEPTION 'original_winnings_refund_ledger_mismatch';END IF;
  v_user:=e.user_id;club:=CASE WHEN dest_kind='player_wallet' THEN l.club_id ELSE (SELECT p.club_id FROM public.ca_promo_event_fee_consumption_receipts p WHERE p.charge_ledger_id=e.source_ledger_id) END;source_charge:=e.source_ledger_id;
 END IF;
 IF (dest_kind='player_wallet' AND (l.to_type<>'player_wallet' OR dest_id<>l.to_entity_id OR v_user<>l.to_entity_id)) OR (dest_kind='event' AND (l.to_type<>'prize_liability' OR dest_id<>l.to_entity_id)) OR (dest_kind='ticket' AND (l.to_type<>'escrow' OR dest_id IS DISTINCT FROM COALESCE(NULLIF(l.metadata->>'ticket_id','')::uuid,l.to_entity_id))) THEN RAISE EXCEPTION 'original_winnings_event_destination_mismatch';END IF;
 FOR b IN SELECT x.earning_receipt_id,x.charge_ledger_id,x.grant_id,sum(x.principal_amount) principal_amount,sum(x.profit_amount-x.overlap_amount) only_amount,sum(x.profit_amount) profit_amount
  FROM public.fn_ca_promo_profit_event_cells(p_source)x WHERE p_source IS NOT NULL AND x.grant_id IS NOT NULL GROUP BY x.earning_receipt_id,x.charge_ledger_id,x.grant_id
  UNION ALL SELECT e.id,w.charge_ledger_id,w.grant_id,0,w.remaining,w.remaining FROM public.ca_promo_profit_event_lots w WHERE p_source IS NULL AND w.charge_ledger_id=source_charge AND w.user_id=e.user_id ORDER BY 1,2,3 LOOP
  SELECT * INTO r FROM public.ca_promo_profit_event_lots WHERE grant_id=b.grant_id AND charge_ledger_id=b.charge_ledger_id FOR UPDATE;
  capital:=0;
  IF FOUND AND r.remaining>0 THEN
   SELECT COALESCE(sum(x.remaining),0) INTO only_before FROM public.ca_promo_profit_event_overlap_lots x WHERE x.grant_id=r.grant_id AND x.charge_ledger_id=r.charge_ledger_id AND NOT EXISTS(SELECT 1 FROM public.ca_promo_integrity_releases z WHERE z.case_id=x.case_id);
   only_before:=r.remaining-only_before;
   IF only_before<0 THEN RAISE EXCEPTION 'original_event_winnings_overlap_exceeds_capital';END IF;
   IF p_source IS NULL THEN overlap_return:=r.remaining-only_before;ELSE SELECT COALESCE(sum(x.amount),0) INTO overlap_return FROM public.ca_promo_profit_event_integrity_overlap_returns x WHERE x.ledger_id=l.id AND x.earning_receipt_id=b.earning_receipt_id AND x.grant_id=b.grant_id AND x.charge_ledger_id=b.charge_ledger_id;END IF;
   capital:=LEAST(b.only_amount,only_before)+overlap_return;
   IF capital>r.remaining THEN RAISE EXCEPTION 'original_event_winnings_capital_return_exceeds_source';END IF;
   IF capital>0 THEN
    UPDATE public.ca_promo_profit_event_lots SET remaining=remaining-capital WHERE grant_id=r.grant_id AND charge_ledger_id=r.charge_ledger_id;
    PERFORM public.fn_ca_promo_profit_move_grant(r.grant_id,r.club_id,r.user_id,'event',r.tournament_id,dest_kind,dest_id,capital,club,v_user);
    INSERT INTO public.ca_promo_profit_event_winnings_returns VALUES(l.id,b.earning_receipt_id,r.grant_id,r.charge_ledger_id,r.club_id,capital);total:=total+capital;
   END IF;
   FOR o IN SELECT x.case_id,CASE WHEN p_source IS NULL THEN x.remaining ELSE COALESCE((SELECT y.amount FROM public.ca_promo_profit_event_integrity_overlap_returns y WHERE y.ledger_id=l.id AND y.earning_receipt_id=b.earning_receipt_id AND y.grant_id=x.grant_id AND y.case_id=x.case_id AND y.charge_ledger_id=x.charge_ledger_id),0) END amount
    FROM public.ca_promo_profit_event_overlap_lots x WHERE x.grant_id=r.grant_id AND x.charge_ledger_id=r.charge_ledger_id AND x.remaining>0 AND NOT EXISTS(SELECT 1 FROM public.ca_promo_integrity_releases z WHERE z.case_id=x.case_id) ORDER BY x.case_id LOOP
    IF o.amount<=0 THEN CONTINUE;END IF;
    UPDATE public.ca_promo_profit_event_overlap_lots SET remaining=remaining-o.amount WHERE grant_id=r.grant_id AND charge_ledger_id=r.charge_ledger_id AND case_id=o.case_id AND remaining>=o.amount;
    IF NOT FOUND THEN RAISE EXCEPTION 'original_event_winnings_overlap_return_missing';END IF;
    UPDATE public.ca_promo_profit_integrity_overlap SET amount=amount-o.amount WHERE grant_id=r.grant_id AND case_id=o.case_id AND club_id=r.club_id AND user_id=r.user_id AND kind='event' AND entity_id=r.tournament_id AND amount>=o.amount;
    IF NOT FOUND THEN RAISE EXCEPTION 'original_event_winnings_overlap_position_missing';END IF;
    INSERT INTO public.ca_promo_profit_integrity_overlap VALUES(r.grant_id,o.case_id,club,v_user,dest_kind,dest_id,o.amount) ON CONFLICT(grant_id,case_id,club_id,user_id,kind,entity_id) DO UPDATE SET amount=public.ca_promo_profit_integrity_overlap.amount+EXCLUDED.amount;
   END LOOP;
  END IF;
  IF p_source IS NOT NULL AND NOT v_is_freeroll THEN
   SELECT COALESCE(sum(x.amount),0) INTO principal_return FROM public.ca_promo_profit_event_principal_returns x WHERE x.ledger_id=l.id AND x.earning_receipt_id=b.earning_receipt_id AND x.grant_id=b.grant_id AND x.charge_ledger_id=b.charge_ledger_id;
   new_amount:=GREATEST(b.principal_amount+b.profit_amount-principal_return-capital,0);
   new_by_grant:=jsonb_set(new_by_grant,ARRAY[b.grant_id::text],to_jsonb(COALESCE((new_by_grant->>b.grant_id::text)::numeric,0)+new_amount));
  END IF;
 END LOOP;
 FOR b IN SELECT key::uuid grant_id,value::numeric amount FROM jsonb_each_text(new_by_grant) ORDER BY key LOOP
  IF b.amount>0 THEN n:=public.fn_ca_promo_profit_credit_owned('tournament_win',l.id,b.grant_id,club,v_user,dest_kind,dest_id,b.amount);created:=created+n;END IF;
 END LOOP;
 INSERT INTO public.ca_promo_profit_event_winnings_receipts VALUES(l.id,p_source,v_user,club,dest_kind,dest_id,total,created);
 IF dest_kind='event' THEN PERFORM public.fn_ca_promo_profit_record_nonwallet_event(l.id,v_user);END IF;
 IF dest_kind='player_wallet' AND public.fn_ca_promo_restrictions_exceed_capacity(club,v_user,dest_kind,dest_id,(SELECT chip_balance FROM public.club_members m WHERE m.club_id=club AND m.user_id=v_user)) THEN RAISE EXCEPTION 'original_event_winnings_restrictions_exceed_physical_wallet';END IF;
 IF dest_kind='ticket' AND public.fn_ca_promo_restrictions_exceed_capacity(club,v_user,dest_kind,dest_id,(SELECT CASE WHEN t.status='issued' THEN t.value ELSE 0 END FROM public.tournament_tickets t WHERE t.id=dest_id AND t.holder_id=v_user)) THEN RAISE EXCEPTION 'original_event_winnings_restrictions_exceed_physical_ticket';END IF;
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_profit_record_charge_generation(p_charge uuid, p_registration uuid DEFAULT NULL::uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE f public.ca_promo_event_fee_consumption_receipts%ROWTYPE;e public.tournament_refund_entitlements%ROWTYPE;r public.tournament_players%ROWTYPE;gid uuid;ctx jsonb;prior uuid;registration uuid:=p_registration;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.ca_promo_play_through_settings WHERE id AND enforced_from IS NOT NULL) THEN RETURN NULL;END IF;
 SELECT * INTO f FROM public.ca_promo_event_fee_consumption_receipts WHERE charge_ledger_id=p_charge;
 IF NOT FOUND THEN RETURN NULL;END IF;
 SELECT * INTO STRICT e FROM public.tournament_refund_entitlements WHERE id=f.entitlement_id AND source_ledger_id=f.charge_ledger_id;
 ctx:=NULLIF(current_setting('app.ca_promo_profit_admission',true),'')::jsonb;
 IF registration IS NOT NULL AND e.registration_id IS NOT NULL AND registration<>e.registration_id THEN RAISE EXCEPTION 'original_charge_registration_witness_conflicts';END IF;
 registration:=COALESCE(registration,e.registration_id,(ctx->>'registration_id')::uuid);
 IF registration IS NULL THEN SELECT tp.id INTO registration FROM public.tournament_players tp WHERE tp.tournament_id=e.tournament_id AND tp.user_id=e.user_id AND tp.club_id=f.club_id;END IF;
 IF registration IS NULL THEN
  SELECT p.registration_id INTO registration FROM public.tournament_participant_funding_receipts p WHERE p.ledger_id=p_charge AND p.entitlement_id=e.id;
 END IF;
 -- An initial wallet charge precedes its original registration/funding
 -- recorder. The other original rendezvous must complete this same charge.
 IF registration IS NULL THEN RETURN NULL;END IF;
 SELECT * INTO STRICT r FROM public.tournament_players WHERE id=registration AND tournament_id=e.tournament_id AND user_id=e.user_id AND club_id=f.club_id;
 SELECT generation_id INTO prior FROM public.ca_promo_profit_charge_generations WHERE charge_ledger_id=p_charge AND registration_id=registration;
 IF FOUND THEN
  IF ctx IS NOT NULL AND ctx->>'candidate_id' IS DISTINCT FROM prior::text THEN RAISE EXCEPTION 'original_charge_generation_intent_reused';END IF;
  RETURN prior;
 END IF;
 gid:=public.fn_ca_promo_profit_apply_generation(registration,ctx);
 INSERT INTO public.ca_promo_profit_charge_generations(charge_ledger_id,registration_id,generation_id) VALUES(p_charge,registration,gid);
 IF e.refund_bounty>0 THEN
  INSERT INTO public.ca_promo_profit_head_components(operation_ref,tournament_id,user_id,head_generation_id,generation_id,earning_club_id,charge_ledger_ids,amount,source_kind,earned_at)
  VALUES('bought_head:'||p_charge,e.tournament_id,e.user_id,gid,gid,f.club_id,ARRAY[p_charge],e.refund_bounty,'bought_head',f.earned_at);
 END IF;
 RETURN gid;
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_profit_record_event(p_ledger uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE f public.ca_promo_profit_funding_sources%ROWTYPE;l public.chip_ledger%ROWTYPE;r record;c jsonb;scope_club uuid;scope_user uuid;before_o numeric;after_o numeric;moved_o numeric;sum_o numeric;sum_w numeric;header public.ca_promo_profit_event_charge_receipts%ROWTYPE;
BEGIN
 SELECT * INTO STRICT l FROM public.chip_ledger WHERE id=p_ledger;
 SELECT * INTO f FROM public.ca_promo_profit_funding_sources WHERE ledger_id=p_ledger;
 IF NOT FOUND THEN RAISE EXCEPTION 'original_winnings_event_funding_source_missing';END IF;
 IF f.destination_kind<>'event' OR l.to_type<>'prize_liability' OR l.to_entity_id<>f.destination_id OR l.amount<>f.amount THEN RAISE EXCEPTION 'original_winnings_event_funding_identity_invalid';END IF;
 SELECT club_id,user_id INTO scope_club,scope_user FROM public.fn_ca_promo_entry_charge_identity(p_ledger);
 IF scope_user IS DISTINCT FROM f.user_id OR scope_club IS DISTINCT FROM f.destination_club_id THEN RAISE EXCEPTION 'original_winnings_event_earning_scope_conflict';END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(f.source_lots)x WHERE NOT EXISTS(SELECT 1 FROM public.ca_promo_profit_funding_lots w WHERE w.ledger_id=p_ledger AND w.grant_id=(x->>'grant_id')::uuid AND w.profit_before=(x->>'profit_before')::numeric AND w.overlap_before=(x->>'overlap_before')::numeric))
 OR (SELECT count(*) FROM public.ca_promo_profit_funding_lots WHERE ledger_id=p_ledger)<>jsonb_array_length(f.source_lots) THEN RAISE EXCEPTION 'original_winnings_event_funding_incomplete';END IF;
 SELECT COALESCE(sum(profit_moved),0),COALESCE(sum(overlap_moved),0) INTO sum_w,sum_o FROM public.ca_promo_profit_funding_lots WHERE ledger_id=p_ledger;
 SELECT * INTO header FROM public.ca_promo_profit_event_charge_receipts WHERE charge_ledger_id=p_ledger;
 IF FOUND THEN
  IF ROW(header.club_id,header.user_id,header.original_profit,header.original_overlap) IS DISTINCT FROM ROW(scope_club,scope_user,sum_w,sum_o) THEN RAISE EXCEPTION 'original_winnings_event_charge_reused';END IF;
  PERFORM public.fn_ca_promo_profit_finish_entry_fee(p_ledger);RETURN;
 END IF;
 FOR r IN SELECT w.*,x->'cases' cases FROM public.ca_promo_profit_funding_lots w JOIN LATERAL jsonb_array_elements(f.source_lots)x ON (x->>'grant_id')::uuid=w.grant_id WHERE w.ledger_id=p_ledger ORDER BY w.grant_id LOOP
  IF r.profit_moved>0 THEN INSERT INTO public.ca_promo_profit_event_lots VALUES(r.grant_id,p_ledger,f.destination_id,scope_club,scope_user,r.profit_moved,r.profit_moved);END IF;
  sum_o:=0;
  FOR c IN SELECT value FROM jsonb_array_elements(r.cases) LOOP
   before_o:=(c->>'amount')::numeric;
   SELECT COALESCE(sum(o.amount),0) INTO after_o FROM public.ca_promo_profit_integrity_overlap o WHERE o.grant_id=r.grant_id AND o.case_id=(c->>'case_id')::uuid AND o.club_id=f.source_club_id AND o.user_id=f.user_id AND o.kind=f.source_kind AND o.entity_id=f.source_entity_id;
   moved_o:=before_o-after_o;
   IF moved_o<0 OR moved_o>before_o THEN RAISE EXCEPTION 'original_winnings_event_case_movement_invalid';END IF;
   IF moved_o>0 THEN INSERT INTO public.ca_promo_profit_event_overlap_lots VALUES(p_ledger,r.grant_id,(c->>'case_id')::uuid,moved_o,moved_o);END IF;
   sum_o:=sum_o+moved_o;
  END LOOP;
  IF sum_o<>r.overlap_moved THEN RAISE EXCEPTION 'original_winnings_event_case_movement_incomplete';END IF;
 END LOOP;
 SELECT COALESCE(sum(profit_moved),0),COALESCE(sum(overlap_moved),0) INTO sum_w,sum_o FROM public.ca_promo_profit_funding_lots WHERE ledger_id=p_ledger;
 INSERT INTO public.ca_promo_profit_event_charge_receipts VALUES(p_ledger,scope_club,scope_user,sum_w,sum_o);
 PERFORM public.fn_ca_promo_profit_finish_entry_fee(p_ledger);
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_profit_record_nonwallet_event(p_ledger uuid, p_user uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE l public.chip_ledger%ROWTYPE;club uuid;entrant uuid;r record;o record;n numeric;oh numeric;total numeric:=0;overlap numeric:=0;
BEGIN
 SELECT * INTO STRICT l FROM public.chip_ledger WHERE id=p_ledger;
 IF l.from_type NOT IN('escrow','prize_liability') OR l.to_type<>'prize_liability' OR l.amount<=0 THEN RAISE EXCEPTION 'original_winnings_noncash_entry_required';END IF;
 SELECT x.club_id,x.user_id INTO club,entrant FROM public.fn_ca_promo_entry_charge_identity(l.id)x;
 IF entrant IS DISTINCT FROM p_user THEN RAISE EXCEPTION 'original_winnings_noncash_entrant_mismatch';END IF;
 IF EXISTS(SELECT 1 FROM public.ca_promo_profit_event_charge_receipts WHERE charge_ledger_id=l.id) THEN PERFORM public.fn_ca_promo_profit_finish_entry_fee(l.id);RETURN;END IF;
 FOR r IN SELECT c.grant_id,c.amount-COALESCE((SELECT sum(x.remaining) FROM public.ca_promo_profit_event_lots x WHERE x.grant_id=c.grant_id AND x.tournament_id=l.to_entity_id),0) extra
  FROM public.ca_promo_profit_custody c JOIN public.ca_promo_profit_gates gate ON gate.grant_id=c.grant_id AND gate.unlocked_at IS NULL
  WHERE c.club_id=club AND c.user_id=p_user AND c.kind='event' AND c.entity_id=l.to_entity_id AND c.amount>0 AND NOT EXISTS(SELECT 1 FROM public.ca_promo_profit_overrides z WHERE z.grant_id=c.grant_id) ORDER BY c.grant_id LOOP
  IF r.extra<0 THEN RAISE EXCEPTION 'original_winnings_event_lots_exceed_custody';END IF;
  IF r.extra=0 THEN CONTINUE;END IF;
  INSERT INTO public.ca_promo_profit_event_lots VALUES(r.grant_id,l.id,l.to_entity_id,club,p_user,r.extra,r.extra);total:=total+r.extra;
  FOR o IN SELECT x.case_id,x.amount-COALESCE((SELECT sum(y.remaining) FROM public.ca_promo_profit_event_overlap_lots y JOIN public.ca_promo_profit_event_lots a USING(grant_id,charge_ledger_id) WHERE y.grant_id=x.grant_id AND y.case_id=x.case_id AND a.tournament_id=l.to_entity_id),0) extra
   FROM public.ca_promo_profit_integrity_overlap x WHERE x.grant_id=r.grant_id AND x.club_id=club AND x.user_id=p_user AND x.kind='event' AND x.entity_id=l.to_entity_id AND x.amount>0 AND NOT EXISTS(SELECT 1 FROM public.ca_promo_integrity_releases z WHERE z.case_id=x.case_id) ORDER BY x.case_id LOOP
   IF o.extra<0 THEN RAISE EXCEPTION 'original_winnings_event_overlap_lots_exceed_custody';END IF;
   IF o.extra>0 THEN INSERT INTO public.ca_promo_profit_event_overlap_lots VALUES(l.id,r.grant_id,o.case_id,o.extra,o.extra);overlap:=overlap+o.extra;END IF;
  END LOOP;
 END LOOP;
 IF total>l.amount OR overlap>total THEN RAISE EXCEPTION 'original_winnings_noncash_entry_not_conserved';END IF;
 INSERT INTO public.ca_promo_profit_event_charge_receipts VALUES(l.id,club,p_user,total,overlap);
 PERFORM public.fn_ca_promo_profit_finish_entry_fee(l.id);
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_profit_retire_busted_entry()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE r record;o record;
BEGIN
 FOR r IN SELECT l.* FROM public.ca_promo_profit_event_lots l JOIN public.ca_promo_play_through_grants g ON g.id=l.grant_id
 WHERE l.charge_ledger_id=ANY(NEW.charge_ledger_ids) AND l.tournament_id=NEW.tournament_id AND l.user_id=NEW.user_id AND l.remaining>0 ORDER BY g.granted_at,g.id,l.charge_ledger_id FOR UPDATE OF l LOOP
  FOR o IN SELECT * FROM public.ca_promo_profit_event_overlap_lots WHERE charge_ledger_id=r.charge_ledger_id AND grant_id=r.grant_id AND remaining>0 ORDER BY case_id FOR UPDATE LOOP
   UPDATE public.ca_promo_profit_integrity_overlap SET amount=amount-o.remaining WHERE grant_id=r.grant_id AND case_id=o.case_id AND club_id=r.club_id AND user_id=r.user_id AND kind='event' AND entity_id=r.tournament_id AND amount>=o.remaining;
   IF NOT FOUND THEN RAISE EXCEPTION 'original_busted_winnings_overlap_missing';END IF;
   INSERT INTO public.ca_promo_profit_entry_loss_overlap_slices VALUES(NEW.candidate_id,r.charge_ledger_id,r.grant_id,o.case_id,o.remaining);
   UPDATE public.ca_promo_profit_event_overlap_lots SET remaining=0 WHERE charge_ledger_id=r.charge_ledger_id AND grant_id=r.grant_id AND case_id=o.case_id;
  END LOOP;
  INSERT INTO public.ca_promo_profit_entry_loss_slices VALUES(NEW.candidate_id,r.charge_ledger_id,r.grant_id,r.remaining);
  UPDATE public.ca_promo_profit_event_lots SET remaining=0 WHERE grant_id=r.grant_id AND charge_ledger_id=r.charge_ledger_id;
  PERFORM public.fn_ca_promo_profit_move_grant(r.grant_id,r.club_id,r.user_id,'event',r.tournament_id,NULL,NULL,r.remaining);
 END LOOP;
 RETURN NULL;
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_profit_retire_cash(p_hand uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE p record;w jsonb;before_overlap numeric;after_overlap numeric;only_before numeric;only_total numeric;only_survives numeric;preceding numeric;n numeric;overlap_loss numeric;h_after numeric;p_after numeric;
BEGIN
 FOR p IN SELECT * FROM public.ca_promo_profit_cash_positions WHERE hand_id=p_hand AND profit_before>0 ORDER BY club_id,user_id LOOP
  IF EXISTS(SELECT 1 FROM public.ca_promo_profit_cash_loss_slices WHERE hand_id=p_hand AND club_id=p.club_id AND user_id=p.user_id) THEN CONTINUE;END IF;
  p_after:=public.fn_ca_promo_locked_at(p.club_id,p.user_id,'table_stack',p.table_id);
  h_after:=public.fn_ca_promo_integrity_locked_at(p.club_id,p.user_id,'table_stack',p.table_id);
  only_total:=p.profit_before-p.overlap_before;
  only_survives:=LEAST(only_total,GREATEST(p.stack_after-p_after-h_after,0));preceding:=0;
  FOR w IN SELECT value FROM jsonb_array_elements(p.profit_positions) LOOP
   SELECT COALESCE(sum((x->>'amount')::numeric),0) INTO before_overlap FROM jsonb_array_elements(p.overlap_positions)x WHERE x->>'grant_id'=w->>'grant_id';
   SELECT COALESCE(sum(o.amount),0) INTO after_overlap FROM public.ca_promo_profit_integrity_overlap o WHERE o.grant_id=(w->>'grant_id')::uuid AND o.club_id=p.club_id AND o.user_id=p.user_id AND o.kind='table_stack' AND o.entity_id=p.table_id AND o.case_id IN(SELECT (x->>'case_id')::uuid FROM jsonb_array_elements(p.overlap_positions)x WHERE x->>'grant_id'=w->>'grant_id');
   overlap_loss:=before_overlap-after_overlap;
   IF overlap_loss<0 OR overlap_loss>before_overlap THEN RAISE EXCEPTION 'original_cash_overlap_loss_not_conserved';END IF;
   only_before:=(w->>'amount')::numeric-before_overlap;
   -- Loss allocation consumes earlier source lots first, preserving later ones.
   n:=LEAST(only_before,GREATEST(only_total-only_survives-preceding,0));preceding:=preceding+only_before;
   IF n>0 THEN PERFORM public.fn_ca_promo_profit_move_grant((w->>'grant_id')::uuid,p.club_id,p.user_id,'table_stack',p.table_id,NULL,NULL,n);END IF;
   INSERT INTO public.ca_promo_profit_cash_loss_slices VALUES(p_hand,(w->>'grant_id')::uuid,(w->>'phase_id')::uuid,p.club_id,p.user_id,p.table_id,(w->>'amount')::numeric,before_overlap,n+overlap_loss,overlap_loss);
  END LOOP;
 END LOOP;
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_profit_return_event_integrity(p_ledger uuid, p_source uuid, p_destination text, p_destination_id uuid)
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE l public.chip_ledger%ROWTYPE;s record;b record;r record;o record;n numeric;only_return numeric;overlap_total numeric;overlap_return numeric;total numeric:=0;before_total numeric;physical_club uuid;
BEGIN
 SELECT * INTO STRICT l FROM public.chip_ledger WHERE id=p_ledger;SELECT * INTO STRICT s FROM public.ca_promo_profit_earning_sources WHERE source_id=p_source;
 IF EXISTS(SELECT 1 FROM public.ca_promo_integrity_event_receipts WHERE ledger_id=l.id) THEN RETURN(SELECT principal FROM public.ca_promo_integrity_event_receipts WHERE ledger_id=l.id);END IF;
 physical_club:=CASE WHEN p_destination='player_wallet' THEN l.club_id ELSE s.earning_club_id END;
 SELECT COALESCE(sum(x.remaining),0) INTO before_total FROM public.ca_promo_integrity_event_lots x WHERE x.tournament_id=s.tournament_id AND x.user_id=s.user_id AND NOT EXISTS(SELECT 1 FROM public.ca_promo_integrity_releases z WHERE z.case_id=x.case_id);
 FOR b IN SELECT x.earning_receipt_id,x.case_id,x.charge_ledger_id,sum(x.integrity_amount-x.overlap_amount) only_amount FROM public.fn_ca_promo_profit_event_cells(s.source_id)x WHERE x.integrity_amount>0 GROUP BY x.earning_receipt_id,x.case_id,x.charge_ledger_id ORDER BY 1,2,3 LOOP
  PERFORM 1 FROM public.ca_promo_integrity_cases WHERE id=b.case_id FOR UPDATE NOWAIT;
  SELECT * INTO r FROM public.ca_promo_integrity_event_lots x WHERE x.tournament_id=s.tournament_id AND x.user_id=s.user_id AND x.case_id=b.case_id AND x.charge_ledger_id=b.charge_ledger_id AND x.remaining>0 FOR UPDATE NOWAIT;
  IF NOT FOUND THEN CONTINUE;END IF;
  SELECT COALESCE(sum(x.remaining),0) INTO overlap_total FROM public.ca_promo_profit_event_overlap_lots x WHERE x.charge_ledger_id=r.charge_ledger_id AND x.case_id=r.case_id;
  IF overlap_total>r.remaining THEN RAISE EXCEPTION 'original_event_H_overlap_exceeds_capital';END IF;
  only_return:=LEAST(b.only_amount,r.remaining-overlap_total);overlap_return:=0;
  FOR o IN SELECT x.grant_id,sum(x.overlap_amount) amount FROM public.fn_ca_promo_profit_event_cells(s.source_id)x WHERE x.earning_receipt_id=b.earning_receipt_id AND x.case_id=b.case_id AND x.charge_ledger_id=b.charge_ledger_id AND x.overlap_amount>0 GROUP BY x.grant_id ORDER BY x.grant_id LOOP
   SELECT LEAST(o.amount,x.remaining) INTO n FROM public.ca_promo_profit_event_overlap_lots x WHERE x.charge_ledger_id=r.charge_ledger_id AND x.case_id=r.case_id AND x.grant_id=o.grant_id;
   IF n>0 THEN INSERT INTO public.ca_promo_profit_event_integrity_overlap_returns VALUES(l.id,b.earning_receipt_id,o.grant_id,r.case_id,r.charge_ledger_id,n);overlap_return:=overlap_return+n;END IF;
  END LOOP;
  n:=only_return+overlap_return;
  IF n<=0 THEN CONTINUE;END IF;
  UPDATE public.ca_promo_integrity_custody SET amount=amount-n WHERE case_id=r.case_id AND club_id=r.club_id AND user_id=r.user_id AND kind='event' AND entity_id=r.tournament_id AND amount>=n;
  IF NOT FOUND THEN RAISE EXCEPTION 'original_event_H_capital_missing';END IF;
  INSERT INTO public.ca_promo_integrity_custody VALUES(r.case_id,physical_club,s.user_id,p_destination,p_destination_id,n) ON CONFLICT(case_id,club_id,user_id,kind,entity_id) DO UPDATE SET amount=public.ca_promo_integrity_custody.amount+EXCLUDED.amount;
  UPDATE public.ca_promo_integrity_event_lots SET remaining=remaining-n WHERE case_id=r.case_id AND charge_ledger_id=r.charge_ledger_id;
  INSERT INTO public.ca_promo_profit_event_integrity_returns VALUES(l.id,b.earning_receipt_id,r.case_id,r.charge_ledger_id,r.club_id,n);total:=total+n;
 END LOOP;
 INSERT INTO public.ca_promo_integrity_event_receipts VALUES(l.id,total);
 IF p_destination<>'player_wallet' THEN INSERT INTO public.ca_promo_integrity_funding VALUES(l.id,before_total,total);IF p_destination='event' THEN PERFORM public.fn_ca_promo_integrity_record_event(l.id);END IF;END IF;
 RETURN total;
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_profit_return_event_principal(p_ledger uuid, p_source uuid, p_destination text, p_destination_id uuid)
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE l public.chip_ledger%ROWTYPE;s record;b record;r record;prefix uuid[];leftover numeric;n numeric;total numeric:=0;scope_club uuid;
BEGIN
 SELECT * INTO STRICT l FROM public.chip_ledger WHERE id=p_ledger;
 SELECT * INTO STRICT s FROM public.ca_promo_profit_earning_sources WHERE source_id=p_source;
 IF ROW(l.from_type,l.from_entity_id,l.amount) IS DISTINCT FROM ROW('prize_liability'::text,s.tournament_id,s.amount)
 OR p_destination NOT IN('player_wallet','event','ticket') OR (p_destination<>'ticket' AND l.to_entity_id IS DISTINCT FROM p_destination_id) OR (p_destination='ticket' AND COALESCE(l.metadata->>'ticket_id',l.to_entity_id::text) IS DISTINCT FROM p_destination_id::text) OR (p_destination='player_wallet' AND p_destination_id IS DISTINCT FROM s.user_id) OR (p_destination<>'player_wallet' AND l.metadata->>'user_id' IS DISTINCT FROM s.user_id::text) THEN RAISE EXCEPTION 'original_event_P_source_identity_invalid';END IF;
 IF EXISTS(SELECT 1 FROM public.ca_promo_event_realization_receipts WHERE ledger_id=l.id) THEN RETURN(SELECT principal FROM public.ca_promo_event_realization_receipts WHERE ledger_id=l.id);END IF;
 INSERT INTO public.ca_promo_event_realization_receipts VALUES(l.id,s.tournament_id,CASE WHEN p_destination='player_wallet' THEN l.club_id ELSE s.earning_club_id END,s.user_id,l.amount,0);
 FOR b IN SELECT x.earning_receipt_id,x.grant_id,x.charge_ledger_id,sum(x.principal_amount) principal_amount,g.granted_at FROM public.fn_ca_promo_profit_event_cells(s.source_id) x JOIN public.ca_promo_play_through_grants g ON g.id=x.grant_id WHERE x.principal_amount>0 GROUP BY x.earning_receipt_id,x.grant_id,x.charge_ledger_id,g.granted_at ORDER BY x.earning_receipt_id,g.granted_at,x.grant_id,x.charge_ledger_id LOOP
  leftover:=b.principal_amount;
  SELECT charge_ledger_ids INTO STRICT prefix FROM public.ca_promo_profit_earning_source_slices WHERE source_id=s.source_id AND earning_receipt_id=b.earning_receipt_id;
  FOR r IN SELECT lot.*,g.club_id,g.user_id FROM public.ca_promo_event_principal_lots lot JOIN public.ca_promo_play_through_grants g ON g.id=lot.grant_id
   WHERE lot.tournament_id=s.tournament_id AND lot.grant_id=b.grant_id AND lot.charge_ledger_id=b.charge_ledger_id AND lot.remaining>0 AND g.closed_at IS NULL AND g.user_id=s.user_id
   ORDER BY lot.source_ref,lot.id FOR UPDATE OF lot,g NOWAIT LOOP
   EXIT WHEN leftover<=0;
   IF p_destination='player_wallet' AND r.club_id<>l.club_id THEN RAISE EXCEPTION 'original_event_P_physical_wallet_scope_mismatch';END IF;
   n:=LEAST(leftover,r.remaining);
   UPDATE public.ca_promo_principal_custody SET amount=amount-n WHERE grant_id=r.grant_id AND kind='event' AND entity_id=s.tournament_id AND amount>=n;
   IF NOT FOUND THEN RAISE EXCEPTION 'original_event_P_capital_missing';END IF;
   INSERT INTO public.ca_promo_principal_custody VALUES(r.grant_id,p_destination,p_destination_id,n)
   ON CONFLICT(grant_id,kind,entity_id) DO UPDATE SET amount=public.ca_promo_principal_custody.amount+EXCLUDED.amount;
   UPDATE public.ca_promo_event_principal_lots SET remaining=remaining-n WHERE id=r.id;
   INSERT INTO public.ca_promo_profit_event_principal_returns VALUES(l.id,b.earning_receipt_id,r.grant_id,r.charge_ledger_id,n);
   INSERT INTO public.ca_promo_event_realization_slices VALUES(l.id,r.grant_id,n) ON CONFLICT(ledger_id,grant_id) DO UPDATE SET amount=public.ca_promo_event_realization_slices.amount+EXCLUDED.amount;
   total:=total+n;leftover:=leftover-n;
  END LOOP;
 END LOOP;
 UPDATE public.ca_promo_event_realization_receipts SET principal=total WHERE ledger_id=l.id;
 RETURN total;
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_profit_seed()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 INSERT INTO public.ca_promo_profit_gates(grant_id) VALUES(NEW.id);
 INSERT INTO public.ca_promo_profit_fee_phases(grant_id,source_kind,source_id,activated_at) VALUES(NEW.id,'gift',NEW.id,NEW.granted_at);
 RETURN NULL;
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_profit_settle(p_club uuid, p_user uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  r record;
BEGIN
  PERFORM 1
    FROM public.ca_promo_play_through_grants g
   WHERE g.club_id = p_club AND g.user_id = p_user
   ORDER BY g.granted_at, g.id
   FOR UPDATE;

  IF NOT EXISTS (
    SELECT 1
      FROM public.ca_promo_play_through_grants g
      JOIN public.ca_promo_profit_gates w ON w.grant_id = g.id
     WHERE g.club_id = p_club
       AND g.user_id = p_user
       AND w.unlocked_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = g.id)
  ) THEN
    RETURN;
  END IF;

  IF COALESCE(current_setting('app.ca_promo_fee_state', true), '') <> 'live' THEN
    PERFORM public.fn_ca_promo_fee_state_ensure(p_club, p_user);
    IF NOT EXISTS (
      SELECT 1
        FROM public.fn_ca_promo_shared_fee_state(p_club, p_user) s
        JOIN public.ca_promo_profit_gates w ON w.grant_id = s.grant_id AND w.unlocked_at IS NULL
       WHERE s.profit_state = 'met_pending'
         AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = s.grant_id)
    ) THEN
      RETURN;
    END IF;
  END IF;

  FOR r IN
    SELECT DISTINCT s.grant_id
      FROM public.fn_ca_promo_shared_fee_state_live(p_club, p_user) s
     WHERE s.profit_state = 'met_pending'
  LOOP
    UPDATE public.ca_promo_profit_gates
       SET unlocked_at = clock_timestamp()
     WHERE grant_id = r.grant_id
       AND unlocked_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = r.grant_id);
  END LOOP;
END;
$function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_profit_snapshot_funding(p_ledger uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE l public.chip_ledger%ROWTYPE;f public.ca_promo_funding_custody_receipts%ROWTYPE;s jsonb;
 c public.cash_participant_funding_receipts%ROWTYPE;seat public.table_seats%ROWTYPE;restricted numeric;clean numeric;
BEGIN
 SELECT * INTO STRICT f FROM public.ca_promo_funding_custody_receipts WHERE ledger_id=p_ledger;
 SELECT * INTO STRICT l FROM public.chip_ledger WHERE id=p_ledger;
 s:=public.fn_ca_promo_profit_snapshot_position(l.club_id,l.from_entity_id,l.from_type,l.from_entity_id);
 restricted:=f.principal_before+(s->>'profit_before')::numeric+(s->>'integrity_before')::numeric-(s->>'overlap_before')::numeric;
 IF restricted>f.source_balance_before OR (s->>'overlap_before')::numeric>LEAST((s->>'profit_before')::numeric,(s->>'integrity_before')::numeric) THEN RAISE EXCEPTION 'original_restricted_union_exceeds_balance';END IF;
 clean:=f.source_balance_before-restricted;
 IF f.destination_kind IN('table_stack','pending_addon') AND f.amount>clean THEN
  SELECT * INTO STRICT c FROM public.cash_participant_funding_receipts WHERE source_ledger_id=l.id;
  SELECT * INTO STRICT seat FROM public.table_seats WHERE id=c.seat_id AND occupancy_id=c.occupancy_id AND user_id=c.user_id FOR UPDATE;
  IF seat.club_id IS NULL THEN
   IF f.destination_kind<>'table_stack' OR c.operation_kind<>'buyin' OR seat.stack IS DISTINCT FROM c.amount OR EXISTS(
    SELECT 1 FROM public.cash_participant_funding_receipts old WHERE old.occupancy_id=c.occupancy_id AND old.id<>c.id) THEN
    RAISE EXCEPTION 'restricted_cash_funding_requires_original_seat_club';END IF;
   UPDATE public.table_seats SET club_id=c.funding_club_id WHERE id=seat.id;
  ELSIF seat.club_id IS DISTINCT FROM c.funding_club_id THEN RAISE EXCEPTION 'restricted_cash_funding_club_conflict';END IF;
 END IF;
 INSERT INTO public.ca_promo_profit_funding_sources VALUES(l.id,l.club_id,l.from_entity_id,l.from_type,l.from_entity_id,f.destination_kind,f.destination_id,l.club_id,
 f.source_balance_before,f.amount,f.covered_amount,f.principal_before,(s->>'profit_before')::numeric,(s->>'integrity_before')::numeric,(s->>'overlap_before')::numeric,s->'source_lots');
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_profit_snapshot_pending(p_pending uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE a public.cash_funding_application_receipts%ROWTYPE;f public.cash_participant_funding_receipts%ROWTYPE;p public.ca_promo_pending_custody_receipts%ROWTYPE;s jsonb;place uuid;
BEGIN
 SELECT * INTO STRICT p FROM public.ca_promo_pending_custody_receipts WHERE pending_addon_id=p_pending;
 SELECT * INTO STRICT a FROM public.cash_funding_application_receipts WHERE pending_addon_id=p_pending;
 SELECT * INTO STRICT f FROM public.cash_participant_funding_receipts WHERE id=a.funding_receipt_id;
 IF a.applied>0 THEN SELECT table_id INTO STRICT place FROM public.table_seats WHERE occupancy_id=a.applied_occupancy_id AND user_id=f.user_id;END IF;
 s:=public.fn_ca_promo_profit_snapshot_position(f.funding_club_id,f.user_id,'pending_addon',p_pending,place);
 IF p.principal_before+(s->>'profit_before')::numeric+(s->>'integrity_before')::numeric-(s->>'overlap_before')::numeric>f.amount THEN RAISE EXCEPTION 'original_pending_restricted_union_exceeds_balance';END IF;
 INSERT INTO public.ca_promo_profit_pending_sources VALUES(p_pending,f.id,f.funding_club_id,f.user_id,f.amount,a.applied,a.refunded,a.applied_occupancy_id,place,p.principal_before,(s->>'profit_before')::numeric,(s->>'integrity_before')::numeric,(s->>'overlap_before')::numeric,s->'source_lots');
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_profit_snapshot_position(p_club uuid, p_user uuid, p_kind text, p_entity uuid, p_table uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE result jsonb;
BEGIN
 PERFORM 1 FROM public.ca_promo_integrity_cases k WHERE k.id IN(
  SELECT c.case_id FROM public.ca_promo_integrity_custody c WHERE c.club_id=p_club AND c.user_id=p_user AND c.kind=p_kind AND c.entity_id=p_entity AND c.amount>0)
 ORDER BY k.id FOR UPDATE OF k NOWAIT;
 WITH w AS MATERIALIZED(
  SELECT c.* FROM public.ca_promo_profit_custody c JOIN public.ca_promo_profit_gates g ON g.grant_id=c.grant_id AND g.unlocked_at IS NULL
  WHERE c.club_id=p_club AND c.user_id=p_user AND c.kind=p_kind AND c.entity_id=p_entity AND c.amount>0
  AND NOT EXISTS(SELECT 1 FROM public.ca_promo_profit_overrides z WHERE z.grant_id=c.grant_id)
 ), lots AS(
  SELECT w.grant_id,w.amount profit_before,COALESCE(o.amount,0) overlap_before,COALESCE(o.cases,'[]') cases FROM w LEFT JOIN LATERAL(
   SELECT sum(o.amount) amount,jsonb_agg(jsonb_build_object('case_id',o.case_id,'amount',o.amount,
    'applied_before',COALESCE((SELECT amount FROM public.ca_promo_profit_integrity_overlap d WHERE d.grant_id=w.grant_id AND d.case_id=o.case_id AND d.club_id=p_club AND d.user_id=p_user AND d.kind='table_stack' AND d.entity_id=p_table),0),
    'refund_before',COALESCE((SELECT amount FROM public.ca_promo_profit_integrity_overlap d WHERE d.grant_id=w.grant_id AND d.case_id=o.case_id AND d.club_id=p_club AND d.user_id=p_user AND d.kind='player_wallet' AND d.entity_id=p_user),0)) ORDER BY o.case_id) cases
   FROM public.ca_promo_profit_integrity_overlap o WHERE o.grant_id=w.grant_id AND o.club_id=p_club AND o.user_id=p_user AND o.kind=p_kind AND o.entity_id=p_entity AND o.amount>0
    AND NOT EXISTS(SELECT 1 FROM public.ca_promo_integrity_releases x WHERE x.case_id=o.case_id)
  )o ON true)
 SELECT jsonb_build_object('profit_before',COALESCE(sum(l.profit_before),0),'overlap_before',COALESCE(sum(l.overlap_before),0),
 'integrity_before',public.fn_ca_promo_integrity_locked_at(p_club,p_user,p_kind,p_entity),'source_lots',COALESCE(jsonb_agg(to_jsonb(l)),'[]')) INTO result FROM lots l;
 RETURN result;
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_profit_summary(p_club uuid, p_user uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_raw_held numeric := 0;
  v_pool_fees numeric := 0;
  v_principal_target numeric := 0;
  v_excess numeric := 0;
  v_allowance numeric := 0;
  held numeric := 0;
  target numeric := 0;
  progress numeric := 0;
  agent_balance numeric := 0;
  wallet_held numeric := 0;
  agent_held numeric := 0;
  override_available boolean := false;
BEGIN
  SELECT COALESCE(sum(c.amount), 0) INTO v_raw_held
    FROM public.ca_promo_profit_custody c
    JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id
   WHERE c.club_id = p_club
     AND c.user_id = p_user
     AND w.unlocked_at IS NULL
     AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = c.grant_id);

  SELECT COALESCE(max(s.fees), 0),
         COALESCE(max(s.consumed_prefix), 0)
    INTO v_pool_fees, v_principal_target
    FROM public.fn_ca_promo_shared_fee_state(p_club, p_user) s
   WHERE s.consumed_prefix > 0;

  IF v_raw_held > 0 THEN
    target := round(v_principal_target + v_raw_held * 2, 2);
    progress := LEAST(v_pool_fees, target);
    held := CASE WHEN v_pool_fees >= target THEN 0 ELSE v_raw_held END;
  ELSE
    target := 0;
    progress := 0;
    held := 0;
  END IF;

  override_available := (
    EXISTS (
      SELECT 1
        FROM public.ca_promo_play_through_grants original
       WHERE original.club_id = p_club
         AND original.user_id = p_user
         AND original.closed_at IS NULL
         AND original.remaining > 0
    )
    OR EXISTS (
      SELECT 1
        FROM public.ca_promo_play_through_grants original
        JOIN public.ca_promo_profit_gates w ON w.grant_id = original.id
       WHERE original.club_id = p_club
         AND original.user_id = p_user
         AND w.unlocked_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = original.id)
         AND EXISTS (SELECT 1 FROM public.ca_promo_profit_custody c WHERE c.grant_id = original.id AND c.amount > 0)
    )
  );

  SELECT COALESCE(a.agent_wallet_balance, 0) INTO agent_balance
    FROM public.agents a
   WHERE a.club_id = p_club AND a.user_id = p_user;

  wallet_held := public.fn_ca_promo_profit_locked_at(p_club, p_user, 'player_wallet', p_user);
  agent_held := public.fn_ca_promo_profit_locked_at(p_club, p_user, 'agent_wallet', p_user);
  held := GREATEST(held, wallet_held + agent_held);

  RETURN jsonb_build_object(
    'wallet_profit_locked', wallet_held,
    'agent_profit_locked', agent_held,
    'profit_locked', held,
    'profit_fee_target', target,
    'profit_fee_progress', progress,
    'profit_fee_remaining', GREATEST(target - progress, 0),
    'profit_percent', CASE
      WHEN held <= 0 THEN 100
      WHEN target <= 0 THEN 0
      ELSE LEAST(99.99, round(100 * progress / target, 2))
    END,
    'integrity_review_available', EXISTS (
      SELECT 1
        FROM public.ca_promo_integrity_cases k
       WHERE (
         (k.club_id = p_club AND k.recipient_id = p_user)
         OR EXISTS (
           SELECT 1
             FROM public.ca_promo_integrity_custody c
            WHERE c.case_id = k.id
              AND c.club_id = p_club
              AND c.user_id = p_user
              AND c.amount > 0
         )
       )
       AND NOT EXISTS (SELECT 1 FROM public.ca_promo_integrity_releases r WHERE r.case_id = k.id)
    ),
    'override_available', COALESCE(override_available, false),
    'agent_wallet', agent_balance,
    'agent_cashable', CASE
      WHEN agent_balance IS NULL THEN NULL
      ELSE GREATEST(agent_balance - public.fn_ca_promo_restricted_at(p_club, p_user, 'agent_wallet', p_user), 0)
    END
  );
END;
$function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_realize_event_principal(p_ledger_id uuid)
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE source_id uuid;l public.chip_ledger%ROWTYPE;e public.tournament_refund_entitlements%ROWTYPE;
 lot record;left_to_realize numeric;take numeric;realized numeric:=0;refund_id text;n integer;
BEGIN
 SELECT * INTO l FROM public.chip_ledger WHERE id=p_ledger_id;
 IF EXISTS(SELECT 1 FROM public.ca_promo_play_through_settings WHERE id AND enforced_from IS NOT NULL) AND l.category IN('tournament_prize','bounty') THEN
  EXECUTE 'SELECT public.fn_ca_promo_profit_bind_earning_ledger($1::uuid)' INTO source_id USING l.id;
  IF source_id IS NOT NULL THEN RETURN public.fn_ca_promo_profit_project_earning(l.id,source_id,'player_wallet',l.to_entity_id);END IF;
 END IF;
 IF l.id IS NULL OR l.from_type<>'prize_liability' OR l.to_type<>'player_wallet'
  OR l.amount<=0 OR COALESCE(l.status,'posted')<>'posted' THEN RAISE EXCEPTION 'invalid_promo_event_realization'; END IF;
 IF EXISTS(SELECT 1 FROM public.ca_promo_event_realization_receipts WHERE ledger_id=l.id) THEN
  RETURN (SELECT principal FROM public.ca_promo_event_realization_receipts WHERE ledger_id=l.id); END IF;
 IF NOT EXISTS(SELECT 1 FROM public.ca_promo_event_principal_lots x JOIN public.ca_promo_play_through_grants g ON g.id=x.grant_id WHERE x.tournament_id=l.from_entity_id AND x.remaining>0 AND g.closed_at IS NULL AND g.user_id=l.to_entity_id) THEN
  INSERT INTO public.ca_promo_event_realization_receipts VALUES(l.id,l.from_entity_id,l.club_id,l.to_entity_id,l.amount,0);RETURN 0;
 END IF;
 -- 20261119175941: prize/bounty/refund realization decides on stored grant state; hourly sweep and live cash-out release.
 IF l.category IN('refund','tournament_refund') THEN
  refund_id:=current_setting('app.ca_promo_refund_entitlement',true);
  IF COALESCE(refund_id,'')='' THEN
   -- A non-entry refund cannot take principal from another entry.
   INSERT INTO public.ca_promo_event_realization_receipts VALUES(l.id,l.from_entity_id,l.club_id,l.to_entity_id,l.amount,0);
   RETURN 0;
  END IF;
  SELECT * INTO e FROM public.tournament_refund_entitlements WHERE id=refund_id::uuid;
  IF e.id IS NULL OR e.tournament_id IS DISTINCT FROM l.from_entity_id OR e.user_id IS DISTINCT FROM l.to_entity_id
   OR e.refund_wallet_club_id IS DISTINCT FROM l.club_id OR e.gross IS DISTINCT FROM l.amount THEN
   RAISE EXCEPTION 'promo_refund_entitlement_does_not_match_credit'; END IF;
 END IF;
 INSERT INTO public.ca_promo_event_realization_receipts VALUES(l.id,l.from_entity_id,l.club_id,l.to_entity_id,l.amount,0);
 left_to_realize:=l.amount;
 FOR lot IN SELECT x.id,x.grant_id,x.remaining,g.granted_at FROM public.ca_promo_event_principal_lots x
  JOIN public.ca_promo_play_through_grants g ON g.id=x.grant_id
  WHERE x.tournament_id=l.from_entity_id AND x.remaining>0 AND g.closed_at IS NULL
   AND (g.club_id=l.club_id OR e.id IS NOT NULL AND EXISTS(SELECT 1 FROM public.ca_promo_event_fee_consumption_receipts fee WHERE fee.charge_ledger_id=e.source_ledger_id AND fee.club_id=g.club_id AND fee.player_id=g.user_id)) AND g.user_id=l.to_entity_id
   AND (e.id IS NULL OR x.charge_ledger_id=e.source_ledger_id)
  ORDER BY g.granted_at,g.id,x.source_ref,x.id FOR UPDATE OF g,x LOOP
  EXIT WHEN left_to_realize<=0;
  take:=LEAST(lot.remaining,left_to_realize);
  UPDATE public.ca_promo_principal_custody SET amount=amount-take
   WHERE grant_id=lot.grant_id AND kind='event' AND entity_id=l.from_entity_id AND amount>=take;
  GET DIAGNOSTICS n=ROW_COUNT;
  IF n<>1 THEN RAISE EXCEPTION 'promo_event_lot_has_no_matching_principal'; END IF;
  INSERT INTO public.ca_promo_principal_custody VALUES(lot.grant_id,'player_wallet',l.to_entity_id,take)
   ON CONFLICT(grant_id,kind,entity_id) DO UPDATE SET amount=ca_promo_principal_custody.amount+EXCLUDED.amount;
  UPDATE public.ca_promo_event_principal_lots SET remaining=remaining-take WHERE id=lot.id;
  INSERT INTO public.ca_promo_event_realization_slices VALUES(l.id,lot.grant_id,take)
   ON CONFLICT(ledger_id,grant_id) DO UPDATE SET amount=ca_promo_event_realization_slices.amount+EXCLUDED.amount;
  realized:=realized+take;left_to_realize:=left_to_realize-take;
 END LOOP;
 UPDATE public.ca_promo_event_realization_receipts SET principal=realized WHERE ledger_id=l.id;
 -- Expired winnings remain original locked principal here. The product's
 -- wallet expiry owner returns them using fund-before-member lock order;
 -- this ledger trigger already runs under the original prize wallet lock.
 RETURN realized;
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_record_event_charge(p_ledger_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE l public.chip_ledger%ROWTYPE;r record;extra numeric;total_extra numeric:=0;uid uuid;earning_club uuid;
BEGIN
 SELECT * INTO l FROM public.chip_ledger WHERE id=p_ledger_id;
 IF l.id IS NULL OR l.from_type NOT IN('player_wallet','agent_wallet','escrow','prize_liability') OR l.to_type<>'prize_liability'
  OR l.category NOT IN('tournament_buyin','tournament_rebuy','rebuy','reentry','addon','ticket_redeem') OR l.amount<=0 OR COALESCE(l.status,'posted')<>'posted' THEN
  RAISE EXCEPTION 'invalid_promo_event_charge'; END IF;
 SELECT scope.user_id,scope.club_id INTO uid,earning_club FROM public.fn_ca_promo_entry_charge_identity(l.id) scope;
 IF uid IS NULL THEN RAISE EXCEPTION 'promo_event_charge_has_no_original_player'; END IF;
 FOR r IN SELECT c.grant_id,c.amount,g.granted_at FROM public.ca_promo_principal_custody c
  JOIN public.ca_promo_play_through_grants g ON g.id=c.grant_id
  WHERE c.kind='event' AND c.entity_id=l.to_entity_id AND c.amount>0 AND g.closed_at IS NULL
   AND g.club_id=earning_club AND g.user_id=uid ORDER BY g.granted_at,g.id FOR UPDATE OF g,c LOOP
  SELECT r.amount-COALESCE(sum(lot.remaining),0) INTO extra FROM public.ca_promo_event_principal_lots lot
   WHERE lot.grant_id=r.grant_id AND lot.tournament_id=l.to_entity_id;
  IF extra<0 THEN RAISE EXCEPTION 'promo_event_lots_exceed_principal'; END IF;
  IF extra>0 THEN
   INSERT INTO public.ca_promo_event_principal_lots(grant_id,tournament_id,charge_ledger_id,source_ref,original_amount,remaining)
    VALUES(r.grant_id,l.to_entity_id,l.id,'charge:'||l.id,extra,extra);
   total_extra:=total_extra+extra;
  END IF;
 END LOOP;
 IF total_extra>l.amount THEN RAISE EXCEPTION 'promo_event_charge_principal_exceeds_charge'; END IF;
 PERFORM public.fn_ca_promo_consume_entry_fee(l.id);
 IF to_regprocedure('public.fn_ca_promo_integrity_consume_entry_fee(uuid)') IS NOT NULL THEN EXECUTE 'SELECT public.fn_ca_promo_integrity_consume_entry_fee($1::uuid)' USING l.id; END IF;
 PERFORM public.fn_ca_promo_profit_finish_entry_fee(l.id);
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_record_freeroll_winnings_grant(p_ledger_id uuid, p_dest_kind text, p_dest_id uuid, p_club_id uuid, p_user_id uuid)
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- FREEROLL_WINNINGS_ARE_PROMO_CHIPS_20261219
  -- PROMO_HARDENING_20261221
  v_settings           public.ca_promo_play_through_settings%ROWTYPE;
  v_ledger             public.chip_ledger%ROWTYPE;
  v_tournament_id      uuid;
  v_t_club_id          uuid;
  v_t_union_id         uuid;
  v_t_buy_in           numeric;
  v_t_free_buy         boolean;
  v_t_type             text;
  v_now                timestamptz := clock_timestamp();
  v_grant_ref          text;
  v_gid                uuid;
  v_existing_gid       uuid;
  v_receipt_inserted   uuid;
  v_returned_principal numeric := 0;
  v_returned_profit    numeric := 0;
  v_returned_integrity numeric := 0;
  v_returned_overlap   numeric := 0;
  v_already_restricted numeric := 0;
  v_grant_amount       numeric := 0;
  v_funded_from_type   text;
  v_funded_from_id     uuid;
  v_cycle_start        timestamptz;
BEGIN
  IF p_ledger_id IS NULL OR p_club_id IS NULL OR p_user_id IS NULL
     OR p_dest_kind IS NULL OR p_dest_kind NOT IN ('player_wallet', 'event', 'ticket')
     OR p_dest_id IS NULL THEN
    RETURN 0;
  END IF;

  SELECT * INTO v_settings FROM public.ca_promo_play_through_settings WHERE id;
  IF NOT FOUND OR v_settings.enforced_from IS NULL OR v_now < v_settings.enforced_from THEN
    RETURN 0;
  END IF;

  SELECT * INTO v_ledger FROM public.chip_ledger WHERE id = p_ledger_id;
  IF NOT FOUND
     OR v_ledger.from_type <> 'prize_liability'
     OR v_ledger.amount IS NULL
     OR v_ledger.amount <= 0
     OR COALESCE(v_ledger.status, 'posted') <> 'posted' THEN
    RETURN 0;
  END IF;

  v_tournament_id := COALESCE(v_ledger.from_entity_id, v_ledger.tournament_id);
  IF v_tournament_id IS NULL THEN
    RETURN 0;
  END IF;

  SELECT t.club_id, t.union_id, t.buy_in_amount, t.free_buy, t.tournament_type
    INTO v_t_club_id, v_t_union_id, v_t_buy_in, v_t_free_buy, v_t_type
    FROM public.tournaments t
   WHERE t.id = v_tournament_id;
  IF NOT FOUND THEN
    RETURN 0;
  END IF;

  IF NOT (COALESCE(v_t_buy_in, 0) <= 0
          OR COALESCE(v_t_free_buy, false) = true
          OR lower(COALESCE(v_t_type, '')) = 'freeroll') THEN
    RETURN 0;
  END IF;

  v_grant_ref := 'freeroll_win:' || v_ledger.id::text;
  IF EXISTS (SELECT 1 FROM public.ca_promo_freeroll_payout_receipts r WHERE r.ledger_id = v_ledger.id)
     OR EXISTS (SELECT 1 FROM public.ca_promo_play_through_grants g WHERE g.source_ref = v_grant_ref) THEN
    RETURN 0;
  END IF;

  SELECT COALESCE(r.principal, 0) INTO v_returned_principal
    FROM public.ca_promo_event_realization_receipts r
   WHERE r.ledger_id = v_ledger.id;
  v_returned_principal := COALESCE(v_returned_principal, 0);

  SELECT COALESCE(w.returned, 0) INTO v_returned_profit
    FROM public.ca_promo_profit_event_winnings_receipts w
   WHERE w.ledger_id = v_ledger.id;
  v_returned_profit := COALESCE(v_returned_profit, 0);

  IF p_dest_kind = 'player_wallet' THEN
    SELECT COALESCE(i.principal, 0) INTO v_returned_integrity
      FROM public.ca_promo_integrity_event_receipts i
     WHERE i.ledger_id = v_ledger.id;
  ELSE
    SELECT COALESCE(f.principal_moved, 0) INTO v_returned_integrity
      FROM public.ca_promo_integrity_funding f
     WHERE f.ledger_id = v_ledger.id;
  END IF;
  v_returned_integrity := COALESCE(v_returned_integrity, 0);

  SELECT COALESCE(sum(o.amount), 0) INTO v_returned_overlap
    FROM public.ca_promo_profit_event_integrity_overlap_returns o
   WHERE o.ledger_id = v_ledger.id;
  v_returned_overlap := COALESCE(v_returned_overlap, 0);

  v_already_restricted := GREATEST(
    v_returned_principal + v_returned_profit + v_returned_integrity - v_returned_overlap,
    0
  );
  v_grant_amount := trunc(GREATEST(v_ledger.amount - v_already_restricted, 0), 2);
  IF v_grant_amount <= 0 THEN
    RETURN 0;
  END IF;

  IF v_t_union_id IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.union_wallets uw WHERE uw.union_id = v_t_union_id) THEN
    v_funded_from_type := 'union_wallet';
    v_funded_from_id := v_t_union_id;
  ELSIF v_t_club_id IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = v_t_club_id) THEN
    v_funded_from_type := 'promo_wallet';
    v_funded_from_id := v_t_club_id;
  ELSIF EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = p_club_id) THEN
    v_funded_from_type := 'promo_wallet';
    v_funded_from_id := p_club_id;
  ELSE
    RAISE EXCEPTION 'freeroll_promo_funding_owner_missing';
  END IF;

  PERFORM 1 FROM public.club_members m
   WHERE m.club_id = p_club_id AND m.user_id = p_user_id
     FOR NO KEY UPDATE;

  -- Consolidate multiple player_wallet payouts (bounties + final prize) from the
  -- same freeroll into ONE open grant, keeping exact 4x/2x play-through and custody.
  IF p_dest_kind = 'player_wallet' THEN
    SELECT g.id INTO v_existing_gid
      FROM public.ca_promo_freeroll_payout_receipts r
      JOIN public.ca_promo_play_through_grants g ON g.id = r.grant_id
     WHERE r.club_id = p_club_id
       AND r.user_id = p_user_id
       AND r.tournament_id = v_tournament_id
       AND g.closed_at IS NULL
     ORDER BY g.granted_at ASC, g.id ASC
     LIMIT 1
       FOR UPDATE OF g;

    IF v_existing_gid IS NOT NULL THEN
      INSERT INTO public.ca_promo_freeroll_payout_receipts (
        ledger_id, grant_id, tournament_id, club_id, user_id, amount
      ) VALUES (
        v_ledger.id, v_existing_gid, v_tournament_id, p_club_id, p_user_id, v_grant_amount
      )
      ON CONFLICT (ledger_id) DO NOTHING
      RETURNING ledger_id INTO v_receipt_inserted;

      IF v_receipt_inserted IS NULL THEN
        RETURN 0;
      END IF;

      UPDATE public.ca_promo_play_through_grants
         SET amount = amount + v_grant_amount,
             remaining = remaining + v_grant_amount
       WHERE id = v_existing_gid
         AND closed_at IS NULL;

      INSERT INTO public.ca_promo_principal_custody (grant_id, kind, entity_id, amount)
      VALUES (v_existing_gid, 'player_wallet', p_user_id, v_grant_amount)
      ON CONFLICT (grant_id, kind, entity_id)
      DO UPDATE SET amount = public.ca_promo_principal_custody.amount + EXCLUDED.amount;

      RETURN v_grant_amount;
    END IF;
  END IF;

  SELECT min(g.cycle_started_at) INTO v_cycle_start
    FROM public.ca_promo_play_through_grants g
   WHERE g.club_id = p_club_id
     AND g.user_id = p_user_id
     AND g.closed_at IS NULL;

  INSERT INTO public.ca_promo_play_through_grants (
    club_id, user_id, amount, remaining, multiplier, source_kind, source_ref,
    source_ledger_id, funded_from_type, funded_from_id,
    cycle_started_at, granted_at, expires_at
  ) VALUES (
    p_club_id, p_user_id, v_grant_amount, v_grant_amount,
    v_settings.multiplier,
    'other_promo',
    v_grant_ref,
    v_ledger.id,
    v_funded_from_type,
    v_funded_from_id,
    LEAST(COALESCE(v_cycle_start, v_now), v_now),
    v_now,
    v_now + make_interval(days => v_settings.expiry_days)
  )
  ON CONFLICT ON CONSTRAINT ca_promo_play_through_grants_source_once DO NOTHING
  RETURNING id INTO v_gid;

  IF v_gid IS NULL THEN
    RETURN 0;
  END IF;

  IF p_dest_kind = 'player_wallet' THEN
    INSERT INTO public.ca_promo_freeroll_payout_receipts (
      ledger_id, grant_id, tournament_id, club_id, user_id, amount
    ) VALUES (
      v_ledger.id, v_gid, v_tournament_id, p_club_id, p_user_id, v_grant_amount
    )
    ON CONFLICT (ledger_id) DO NOTHING;
  ELSE
    UPDATE public.ca_promo_principal_custody
       SET kind = p_dest_kind,
           entity_id = p_dest_id
     WHERE grant_id = v_gid
       AND kind = 'player_wallet'
       AND entity_id = p_user_id;

    UPDATE public.ca_promo_event_realization_receipts
       SET principal = principal + v_grant_amount
     WHERE ledger_id = v_ledger.id;
  END IF;

  RETURN v_grant_amount;
END;
$function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_record_leaderboard_winnings_grant(p_ledger_id uuid, p_club_id uuid, p_user_id uuid)
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- PROMO_HARDENING_20261221
  v_settings           public.ca_promo_play_through_settings%ROWTYPE;
  v_ledger             public.chip_ledger%ROWTYPE;
  v_now                timestamptz := clock_timestamp();
  v_grant_ref          text;
  v_gid                uuid;
  v_grant_amount       numeric := 0;
  v_batch_owner_type   text;
  v_batch_union_id     uuid;
  v_club_union_id      uuid;
  v_funded_from_type   text;
  v_funded_from_id     uuid;
  v_cycle_start        timestamptz;
BEGIN
  IF p_ledger_id IS NULL OR p_club_id IS NULL OR p_user_id IS NULL THEN
    RETURN 0;
  END IF;

  SELECT * INTO v_settings FROM public.ca_promo_play_through_settings WHERE id;
  IF NOT FOUND OR v_settings.enforced_from IS NULL OR v_now < v_settings.enforced_from THEN
    RETURN 0;
  END IF;

  SELECT * INTO v_ledger FROM public.chip_ledger WHERE id = p_ledger_id;
  IF NOT FOUND
     OR v_ledger.from_type <> 'leaderboard_round'
     OR v_ledger.to_type <> 'player_wallet'
     OR v_ledger.category <> 'leaderboard_payout'
     OR v_ledger.amount IS NULL
     OR v_ledger.amount <= 0
     OR COALESCE(v_ledger.status, 'posted') <> 'posted' THEN
    RETURN 0;
  END IF;

  v_grant_ref := 'leaderboard_win:' || v_ledger.id::text;
  IF EXISTS (SELECT 1 FROM public.ca_promo_play_through_grants g WHERE g.source_ref = v_grant_ref) THEN
    RETURN 0;
  END IF;

  v_grant_amount := trunc(GREATEST(v_ledger.amount, 0), 2);
  IF v_grant_amount <= 0 THEN
    RETURN 0;
  END IF;

  SELECT b.funding_owner_type, b.funding_union_id
    INTO v_batch_owner_type, v_batch_union_id
    FROM public.leaderboard_payout_batches b
   WHERE b.club_id = p_club_id
   ORDER BY b.settled_at DESC, b.id DESC
   LIMIT 1;

  IF v_batch_owner_type = 'union'
     AND v_batch_union_id IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.union_wallets uw WHERE uw.union_id = v_batch_union_id) THEN
    v_funded_from_type := 'union_wallet';
    v_funded_from_id := v_batch_union_id;
  ELSIF v_batch_owner_type = 'club'
     AND EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = p_club_id) THEN
    v_funded_from_type := 'promo_wallet';
    v_funded_from_id := p_club_id;
  ELSE
    SELECT c.union_id INTO v_club_union_id FROM public.clubs c WHERE c.id = p_club_id;
    IF v_club_union_id IS NOT NULL
       AND EXISTS (SELECT 1 FROM public.union_wallets uw WHERE uw.union_id = v_club_union_id) THEN
      v_funded_from_type := 'union_wallet';
      v_funded_from_id := v_club_union_id;
    ELSIF EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = p_club_id) THEN
      v_funded_from_type := 'promo_wallet';
      v_funded_from_id := p_club_id;
    ELSE
      RAISE EXCEPTION 'leaderboard_promo_funding_owner_missing';
    END IF;
  END IF;

  PERFORM 1 FROM public.club_members m
   WHERE m.club_id = p_club_id AND m.user_id = p_user_id
     FOR NO KEY UPDATE;

  SELECT min(g.cycle_started_at) INTO v_cycle_start
    FROM public.ca_promo_play_through_grants g
   WHERE g.club_id = p_club_id
     AND g.user_id = p_user_id
     AND g.closed_at IS NULL;

  INSERT INTO public.ca_promo_play_through_grants (
    club_id, user_id, amount, remaining, multiplier, source_kind, source_ref,
    source_ledger_id, funded_from_type, funded_from_id,
    cycle_started_at, granted_at, expires_at
  ) VALUES (
    p_club_id, p_user_id, v_grant_amount, v_grant_amount,
    v_settings.multiplier,
    'other_promo',
    v_grant_ref,
    v_ledger.id,
    v_funded_from_type,
    v_funded_from_id,
    LEAST(COALESCE(v_cycle_start, v_now), v_now),
    v_now,
    v_now + make_interval(days => v_settings.expiry_days)
  )
  ON CONFLICT ON CONSTRAINT ca_promo_play_through_grants_source_once DO NOTHING
  RETURNING id INTO v_gid;

  IF v_gid IS NULL THEN
    RETURN 0;
  END IF;

  RETURN v_grant_amount;
END;
$function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_restricted_at(p_club uuid, p_user uuid, p_kind text, p_entity uuid)
 RETURNS numeric
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE principal numeric;profit numeric;review numeric;overlap numeric;
BEGIN
 principal:=public.fn_ca_promo_locked_at(p_club,p_user,p_kind,p_entity);
 profit:=public.fn_ca_promo_profit_locked_at(p_club,p_user,p_kind,p_entity);
 review:=public.fn_ca_promo_integrity_locked_at(p_club,p_user,p_kind,p_entity);
 overlap:=public.fn_ca_promo_profit_overlap_at(p_club,p_user,p_kind,p_entity);
 IF overlap<0 OR overlap>LEAST(profit,review) THEN RAISE EXCEPTION 'winnings_review_intersection_not_conserved';END IF;
 RETURN principal+profit+review-overlap;
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_restrictions_exceed_capacity(p_club uuid, p_user uuid, p_kind text, p_entity uuid, p_capacity numeric)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
 principal_upper numeric;
 profit numeric;
 review numeric;
 overlap numeric;
 other_restrictions numeric;
BEGIN
 profit:=public.fn_ca_promo_profit_locked_at(p_club,p_user,p_kind,p_entity);
 review:=public.fn_ca_promo_integrity_locked_at(p_club,p_user,p_kind,p_entity);
 overlap:=public.fn_ca_promo_profit_overlap_at(p_club,p_user,p_kind,p_entity);
 other_restrictions:=profit+review-overlap;

 -- Only open grants can contribute locked or expired principal. Counting
 -- every positive original custody row also includes principal whose fees
 -- are already earned, giving a conservative bound without reading history.
 SELECT COALESCE(sum(c.amount),0) INTO principal_upper
 FROM public.ca_promo_principal_custody c
 JOIN public.ca_promo_play_through_grants g ON g.id=c.grant_id
 WHERE c.kind=p_kind AND c.entity_id=p_entity AND c.amount>0
   AND g.club_id=p_club AND g.user_id=p_user AND g.closed_at IS NULL;
 IF overlap BETWEEN 0 AND LEAST(profit,review)
    AND principal_upper+other_restrictions<=p_capacity THEN RETURN false;END IF;

 -- Original authority owns ambiguous balances and invalid overlap errors.
 RETURN public.fn_ca_promo_restricted_at(p_club,p_user,p_kind,p_entity)>p_capacity;
END
$function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_return_principal(p_grant_id uuid, p_wallet text, p_reason text, p_amount numeric DEFAULT NULL::numeric, p_operation_ref text DEFAULT NULL::text)
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
 g public.ca_promo_play_through_grants%ROWTYPE;
 prior public.ca_promo_principal_return_receipts%ROWTYPE;
 source_kind text;source_label text;source_id uuid;fund_balance numeric;wallet_balance numeric;holder_club uuid;refund_credit uuid;
 principal numeric;amount_to_return numeric;receipt_id uuid:=gen_random_uuid();ledger_id uuid;
 fee_mode boolean:=p_reason IN('fee_refund','loss_refund');fee_entitlement uuid;fee_credit uuid;fee_charge uuid;fee_principal numeric;
 operation text;saved jsonb;context_saved jsonb;context_key text;member_after numeric;fund_after numeric;state text;
BEGIN
 IF p_grant_id IS NULL OR p_wallet IS NULL OR p_wallet NOT IN('player_wallet','agent_wallet')
  OR p_reason IS NULL OR p_reason NOT IN('expired','left_club','returned','fee_refund','loss_refund')
  OR (p_amount IS NOT NULL AND (p_amount<=0 OR p_amount<>round(p_amount,2)
      OR p_amount::text IN('NaN','Infinity','-Infinity'))) THEN RAISE EXCEPTION 'invalid_promo_principal_return'; END IF;
 SELECT * INTO g FROM public.ca_promo_play_through_grants WHERE id=p_grant_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'promo_return_original_grant_missing'; END IF;
 holder_club:=g.club_id;
 operation:=COALESCE(NULLIF(btrim(p_operation_ref),''),p_reason||':'||p_wallet||':'||g.remaining::text);
 IF length(operation)>300 THEN RAISE EXCEPTION 'promo_return_operation_reference_too_long'; END IF;
 IF fee_mode THEN
  IF p_wallet<>'player_wallet' OR split_part(operation,':',1)<>p_reason OR p_amount IS NULL THEN RAISE EXCEPTION 'invalid_original_promo_fee_refund'; END IF;
  fee_credit:=split_part(operation,':',2)::uuid;fee_entitlement:=split_part(operation,':',3)::uuid;
  SELECT source_ledger_id,refund_wallet_club_id INTO fee_charge,holder_club FROM public.tournament_refund_entitlements WHERE id=fee_entitlement;
  IF p_reason='fee_refund' THEN
  SELECT sum(fs.amount) INTO fee_principal
   FROM public.tournament_refund_entitlements e JOIN public.tournament_refund_tranches tr ON tr.entitlement_id=e.id
   JOIN public.chip_ledger credit ON credit.id=tr.credit_ledger_id
   JOIN public.ca_promo_event_fee_consumption_receipts fee ON fee.charge_ledger_id=e.source_ledger_id AND fee.entitlement_id=e.id
   JOIN public.ca_promo_event_fee_consumption_slices fs ON fs.charge_ledger_id=fee.charge_ledger_id AND fs.grant_id=g.id
   WHERE e.id=fee_entitlement AND tr.credit_ledger_id=fee_credit
    AND e.user_id=g.user_id AND fee.club_id=g.club_id AND fee.player_id=g.user_id
    AND tr.user_id=e.user_id AND tr.source_wallet_club_id=e.refund_wallet_club_id
    AND tr.tournament_id=e.tournament_id AND tr.amount_paid_now=e.gross AND tr.refund_fee=e.refund_fee
    AND credit.from_type='prize_liability' AND credit.from_entity_id=e.tournament_id
    AND credit.to_type='player_wallet' AND credit.to_entity_id=e.user_id AND credit.club_id=e.refund_wallet_club_id
    AND credit.category IN('refund','tournament_refund') AND credit.amount=e.gross;
  ELSE
  SELECT sum(fs.amount) INTO fee_principal
   FROM public.tournament_refund_entitlements e JOIN public.tournament_refund_tranches tr ON tr.entitlement_id=e.id
   JOIN public.chip_ledger credit ON credit.id=tr.credit_ledger_id
   JOIN public.ca_promo_event_fee_consumption_receipts fee ON fee.charge_ledger_id=e.source_ledger_id AND fee.entitlement_id=e.id
   JOIN public.ca_promo_original_entry_loss_basis fs ON fs.charge_ledger_id=fee.charge_ledger_id AND fs.grant_id=g.id
   WHERE e.id=fee_entitlement AND tr.credit_ledger_id=fee_credit
    AND e.user_id=g.user_id AND fee.club_id=g.club_id AND fee.player_id=g.user_id
    AND tr.user_id=e.user_id AND tr.source_wallet_club_id=e.refund_wallet_club_id
    AND tr.tournament_id=e.tournament_id AND tr.amount_paid_now=e.gross AND tr.refund_fee=e.refund_fee
    AND credit.from_type='prize_liability' AND credit.from_entity_id=e.tournament_id
    AND credit.to_type='player_wallet' AND credit.to_entity_id=e.user_id AND credit.club_id=e.refund_wallet_club_id
    AND credit.category IN('refund','tournament_refund') AND credit.amount=e.gross;
  END IF;
  IF fee_principal IS NULL OR fee_principal<=0 OR fee_principal IS DISTINCT FROM p_amount
   OR fee_principal>(SELECT CASE WHEN p_reason='fee_refund' THEN refund_fee ELSE refund_prize+refund_bounty END FROM public.tournament_refund_entitlements WHERE id=fee_entitlement) THEN
   RAISE EXCEPTION 'promo_fee_refund_lost_original_source'; END IF;
 END IF;
 IF NOT fee_mode AND p_reason='returned' AND split_part(operation,':',1)='event_refund' THEN
  refund_credit:=split_part(operation,':',2)::uuid;
  SELECT tr.source_wallet_club_id INTO holder_club
   FROM public.tournament_refund_tranches tr JOIN public.tournament_refund_entitlements e ON e.id=tr.entitlement_id
   JOIN public.chip_ledger credit ON credit.id=tr.credit_ledger_id
   JOIN public.ca_promo_event_realization_slices slice ON slice.ledger_id=credit.id AND slice.grant_id=g.id
   WHERE credit.id=refund_credit AND credit.to_type='player_wallet' AND credit.to_entity_id=g.user_id
    AND credit.from_type='prize_liability' AND credit.from_entity_id=e.tournament_id AND credit.club_id=tr.source_wallet_club_id
    AND credit.amount=tr.amount_paid_now AND tr.entitlement_id=e.id AND e.source_ledger_id IN(SELECT lot.charge_ledger_id FROM public.ca_promo_event_principal_lots lot WHERE lot.grant_id=g.id)
    AND tr.user_id=g.user_id AND e.user_id=g.user_id AND slice.amount=p_amount;
  IF holder_club IS NULL THEN RAISE EXCEPTION 'promo_refund_return_lost_original_wallet'; END IF;
 END IF;
 SELECT * INTO prior FROM public.ca_promo_principal_return_receipts WHERE grant_id=p_grant_id AND operation_ref=operation;
 IF FOUND THEN
  IF prior.wallet<>p_wallet OR prior.holder_club_id<>holder_club OR prior.reason<>p_reason OR prior.requested_amount IS DISTINCT FROM p_amount THEN
   RAISE EXCEPTION 'promo_return_retry_intent_changed' USING ERRCODE='22023';
  END IF;
  RETURN prior.amount;
 END IF;
 IF g.closed_at IS NOT NULL AND NOT fee_mode THEN RETURN 0; END IF;

 -- Match original disbursement ownership: the source promo fund is locked
 -- before the holder's wallet. Retired agent rows still own their promo fund.
 source_id:=g.funded_from_id;
 IF g.funded_from_type='union_wallet' THEN
  source_kind:='union_wallet';source_label:='union_wallets.promo_wallet';
  SELECT union_id,promo_wallet INTO source_id,fund_balance
    FROM public.union_wallets
   WHERE union_id=g.funded_from_id OR id=g.funded_from_id
   FOR UPDATE;
 ELSIF g.funded_from_type='promo_wallet' THEN
  source_kind:='promo_wallet';
  IF EXISTS(SELECT 1 FROM public.clubs WHERE id=source_id) THEN
   source_label:='clubs.promo_balance';
   SELECT promo_balance INTO fund_balance FROM public.clubs WHERE id=source_id FOR UPDATE;
  ELSE
   source_label:='agents.promo_wallet_balance';
   SELECT promo_wallet_balance INTO fund_balance FROM public.agents WHERE club_id=g.club_id AND user_id=source_id FOR UPDATE;
  END IF;
 ELSE RAISE EXCEPTION 'promo_return_original_fund_type_unproven';
 END IF;
 IF source_id IS NULL OR fund_balance IS NULL THEN RAISE EXCEPTION 'promo_return_original_fund_missing'; END IF;
 IF p_wallet='player_wallet' THEN
  SELECT chip_balance INTO wallet_balance FROM public.club_members WHERE club_id=holder_club AND user_id=g.user_id FOR UPDATE;
 ELSE
  SELECT agent_wallet_balance INTO wallet_balance FROM public.agents WHERE club_id=g.club_id AND user_id=g.user_id FOR UPDATE;
 END IF;
 IF wallet_balance IS NULL THEN RAISE EXCEPTION 'promo_return_holder_wallet_missing'; END IF;
 SELECT * INTO g FROM public.ca_promo_play_through_grants WHERE id=p_grant_id FOR UPDATE;
 SELECT * INTO prior FROM public.ca_promo_principal_return_receipts WHERE grant_id=p_grant_id AND operation_ref=operation;
 IF FOUND THEN
  IF prior.wallet<>p_wallet OR prior.holder_club_id<>holder_club OR prior.reason<>p_reason OR prior.requested_amount IS DISTINCT FROM p_amount THEN RAISE EXCEPTION 'promo_return_retry_intent_changed'; END IF;
  RETURN prior.amount;
 END IF;
 IF g.closed_at IS NOT NULL AND NOT fee_mode THEN RETURN 0; END IF;
 IF fee_mode THEN
  -- The actual original refund just credited this exact fee. Return it to
  -- its original fund even when that grant is already closed; never reopen
  -- the grant, manufacture custody, or take another deposit's principal.
  IF wallet_balance<fee_principal THEN RAISE EXCEPTION 'original_promo_fee_refund_credit_missing'; END IF;
  amount_to_return:=fee_principal;
 ELSE
 SELECT s.state INTO state FROM public.fn_ca_promo_play_through_state(g.club_id,g.user_id) s WHERE s.grant_id=g.id;
 IF state IS NULL OR state NOT IN('locked','expired_pending') THEN RETURN 0; END IF;
 IF p_reason='expired' AND state<>'expired_pending' THEN RETURN 0; END IF;
 SELECT amount INTO principal FROM public.ca_promo_principal_custody
  WHERE grant_id=g.id AND kind=p_wallet AND entity_id=g.user_id FOR UPDATE;
 amount_to_return:=LEAST(COALESCE(principal,0),COALESCE(p_amount,principal),wallet_balance);
 IF amount_to_return<=0 OR amount_to_return IS NULL THEN RETURN 0; END IF;

 END IF;

 saved:=public.fn_ca_ledger_declaration_save(ARRAY['clubs','agents','club_members','union_wallets']);
 -- The shared declaration saver deliberately excludes operation context.
 -- This nested reversal owns a fresh key and must restore the original
 -- departure/refund owner's key before that owner writes its next leg.
 SELECT jsonb_object_agg(k,COALESCE(current_setting(k,true),'')) INTO context_saved
  FROM unnest(ARRAY['app.ledger_idempotency_key','app.ledger_tournament',
   'app.ledger_tournament_id','app.ledger_hand_id',
   'app.ledger_settlement','app.ledger_correlation']) AS context(k);
 PERFORM set_config('app.ledger_tournament','',true);
 PERFORM set_config('app.ledger_tournament_id','',true);
 PERFORM set_config('app.ledger_hand_id','',true);
 PERFORM set_config('app.ledger_settlement','',true);
 PERFORM set_config('app.ledger_correlation','',true);
 PERFORM public.fn_ca_declare_ledger('reversal',source_kind,source_id,NULL,
  'promo_principal_return:'||receipt_id::text,ARRAY['clubs','agents','club_members','union_wallets']);
 PERFORM set_config('app.ledger_counterparty_label',source_label,true);
 IF p_wallet='player_wallet' THEN
  UPDATE public.club_members SET chip_balance=chip_balance-amount_to_return,updated_at=now()
   WHERE club_id=holder_club AND user_id=g.user_id RETURNING chip_balance INTO member_after;
 ELSE
  UPDATE public.agents SET agent_wallet_balance=agent_wallet_balance-amount_to_return,updated_at=now()
   WHERE club_id=g.club_id AND user_id=g.user_id RETURNING agent_wallet_balance INTO member_after;
 END IF;
 IF source_label='union_wallets.promo_wallet' THEN
  UPDATE public.union_wallets SET promo_wallet=promo_wallet+amount_to_return,updated_at=now()
   WHERE union_id=source_id RETURNING promo_wallet INTO fund_after;
 ELSIF source_label='clubs.promo_balance' THEN
  UPDATE public.clubs SET promo_balance=promo_balance+amount_to_return,updated_at=now()
   WHERE id=source_id RETURNING promo_balance INTO fund_after;
 ELSE
  UPDATE public.agents SET promo_wallet_balance=promo_wallet_balance+amount_to_return,updated_at=now()
   WHERE club_id=g.club_id AND user_id=source_id RETURNING promo_wallet_balance INTO fund_after;
 END IF;
 IF member_after IS NULL OR fund_after IS NULL THEN RAISE EXCEPTION 'promo_return_credit_landed_nowhere'; END IF;
 IF NOT fee_mode THEN
 WITH returned AS (
  UPDATE public.ca_promo_principal_custody SET amount=amount-amount_to_return
   WHERE grant_id=g.id AND kind=p_wallet AND entity_id=g.user_id RETURNING grant_id
 )
 UPDATE public.ca_promo_play_through_grants SET remaining=remaining-amount_to_return,
  closed_at=CASE WHEN remaining=amount_to_return THEN clock_timestamp() ELSE NULL END,
  close_reason=CASE WHEN remaining=amount_to_return THEN p_reason ELSE NULL END,
  close_note=CASE WHEN remaining=amount_to_return THEN 'Original Principal Returned: '||operation ELSE close_note END
  WHERE id=g.id AND EXISTS(SELECT 1 FROM returned);
 END IF;
 -- The general nine-argument post helper cannot name a union wallet column.
 -- Post the same single original journal leg with both explicit labels,
 -- through all existing enrichment, epoch, tally and conservation guards.
 INSERT INTO public.chip_ledger(performed_by,from_type,from_entity_id,to_type,to_entity_id,
  from_label,to_label,amount,category,club_id,description,idempotency_key)
 VALUES(COALESCE(auth.uid(),'2d1cd6c3-5700-4af9-a271-d4863fdab20d'::uuid),p_wallet,g.user_id,source_kind,source_id,
  CASE p_wallet WHEN 'player_wallet' THEN 'club_members.chip_balance' ELSE 'agents.agent_wallet_balance' END,
  source_label,round(amount_to_return,2),'reversal',holder_club,'Promo Principal Returned To Original Fund',
  'promo_principal_return:'||receipt_id::text) RETURNING id INTO ledger_id;
 PERFORM public.fn_ca_ledger_declaration_restore(saved);
 FOR context_key IN SELECT jsonb_object_keys(context_saved) LOOP
  PERFORM set_config(context_key,context_saved->>context_key,true);
 END LOOP;
 INSERT INTO public.ca_promo_principal_return_receipts(id,grant_id,operation_ref,holder_club_id,wallet,reason,requested_amount,amount,funded_from_type,funded_from_id,ledger_id,fee_refund_entitlement_id,fee_refund_credit_ledger_id,fee_refund_charge_ledger_id)
 VALUES(receipt_id,g.id,operation,holder_club,p_wallet,p_reason,p_amount,amount_to_return,source_kind,source_id,ledger_id,fee_entitlement,fee_credit,fee_charge);
 INSERT INTO public.chip_transactions(club_id,from_user_id,amount,transaction_type,notes,metadata,balance_after)
 VALUES(holder_club,g.user_id,amount_to_return,'promo_reversal','Promo Principal Returned To Original Fund',
  jsonb_build_object('grant_id',g.id,'operation_ref',operation,'reason',p_reason,'source',p_wallet,
   'funded_from_type',source_kind,'funded_from_id',source_id,'ledger_id',ledger_id),member_after);
 IF source_kind='union_wallet' THEN
  INSERT INTO public.union_wallet_transactions(union_id,club_id,wallet,direction,amount,balance_after,tx_type,notes)
  VALUES(source_id,holder_club,'promo_wallet','credit',amount_to_return,fund_after,'promo_reversal','Promo Principal Returned To Original Fund');
 END IF;
 RETURN amount_to_return;
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_run_scheduled_leak_audit(p_lookback_hours integer DEFAULT 2)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- PROMO_P2_20261221
  -- PROMO_LEAK_ALERT_AUTORESOLVE_20261222
  v_hours       integer := GREATEST(1, LEAST(COALESCE(p_lookback_hours, 2), 168));
  v_since       timestamptz := clock_timestamp() - make_interval(hours => v_hours);
  v_report      jsonb;
  v_count       integer := 0;
  v_total       numeric := 0;
  v_sample      jsonb := '[]'::jsonb;
  v_run_id      uuid;
  v_status      text;
  v_owner_id    uuid;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'service_role_required' USING ERRCODE = '42501';
  END IF;
  IF NOT pg_try_advisory_xact_lock(hashtextextended('ca-promo-scheduled-leak-audit', 0)) THEN
    RETURN jsonb_build_object('skipped', true, 'reason', 'already_running');
  END IF;

  v_report := public.fn_ca_promo_untracked_leak_check(v_since);
  v_count := COALESCE((v_report ->> 'leak_count')::integer, 0);
  v_sample := COALESCE(v_report -> 'leaks', '[]'::jsonb);

  SELECT COALESCE(SUM(COALESCE((elem ->> 'amount')::numeric, 0)), 0)::numeric
    INTO v_total
    FROM jsonb_array_elements(v_sample) elem;

  v_status := CASE WHEN v_count > 0 THEN 'alert' ELSE 'ok' END;

  INSERT INTO public.ca_promo_leak_audit_runs (
    window_since, leak_count, total_leak_amount, status, sample
  ) VALUES (
    v_since, v_count, v_total, v_status, v_sample
  )
  RETURNING id INTO v_run_id;

  IF v_count > 0 THEN
    IF to_regprocedure('public.fn_record_operational_alert(text,text,text,text,text,jsonb)') IS NOT NULL THEN
      PERFORM public.fn_record_operational_alert(
        'promo-leak-watch',
        'promo_untracked_leak:active',
        'PromoUntrackedLeakDetected',
        'firing',
        'critical',
        jsonb_build_object(
          'audit_run_id', v_run_id,
          'leak_count', v_count,
          'total_leak_amount', round(v_total, 2),
          'window_since', v_since
        )
      );
    END IF;

    -- Emit a single deduplicated financial_incident alert to affected club/union owners.
    FOR v_owner_id IN
      SELECT DISTINCT u.owner_id
        FROM (
          SELECT c.owner_id
            FROM public.clubs c
           WHERE c.id IN (
             SELECT DISTINCT (elem ->> 'club_id')::uuid
               FROM jsonb_array_elements(v_sample) elem
              WHERE elem ->> 'club_id' IS NOT NULL
           )
          UNION
          SELECT un.owner_id
            FROM public.unions un
            JOIN public.clubs c ON c.union_id = un.id
           WHERE c.id IN (
             SELECT DISTINCT (elem ->> 'club_id')::uuid
               FROM jsonb_array_elements(v_sample) elem
              WHERE elem ->> 'club_id' IS NOT NULL
           )
        ) u
        JOIN public.profiles p ON p.id = u.owner_id
       WHERE u.owner_id IS NOT NULL
         AND COALESCE((to_jsonb(p) ->> 'is_horse')::boolean, false) = false
    LOOP
      IF NOT EXISTS (
        SELECT 1 FROM public.notifications n
         WHERE n.user_id = v_owner_id
           AND n.type = 'financial_incident'
           AND n.data ->> 'incident_kind' = 'promo_untracked_leak'
           AND n.created_at >= clock_timestamp() - interval '1 hour'
      ) THEN
        INSERT INTO public.notifications (
          user_id, type, title, message, link, action_url, data
        ) VALUES (
          v_owner_id,
          'financial_incident',
          'Untracked Promo Credit Detected',
          format(
            'Promo Leak Watchdog Detected %s Untracked Credit(s) Totaling %s Chips In The Last %s Hours.',
            v_count,
            trim(to_char(round(v_total, 2), 'FM999,999,990.00')),
            v_hours
          ),
          '/hub/club-arena',
          '/hub/club-arena',
          jsonb_build_object(
            'incident_kind', 'promo_untracked_leak',
            'audit_run_id', v_run_id,
            'leak_count', v_count,
            'total_leak_amount', round(v_total, 2),
            'window_since', v_since
          )
        );
      END IF;
    END LOOP;
  ELSE
    IF to_regclass('public.operational_alert_events') IS NOT NULL THEN
      IF to_regprocedure('public.fn_record_operational_alert(text,text,text,text,text,jsonb)') IS NOT NULL
         AND EXISTS (
           SELECT 1
             FROM public.operational_alert_events e
            WHERE e.source = 'promo-leak-watch'
              AND e.status = 'firing'
         ) THEN
        PERFORM public.fn_record_operational_alert(
          'promo-leak-watch',
          'promo_untracked_leak:active:resolved',
          'PromoUntrackedLeakDetected',
          'resolved',
          'info',
          jsonb_build_object(
            'resolves', 'promo_untracked_leak:active',
            'audit_run_id', v_run_id,
            'resolved_at', clock_timestamp(),
            'resolution', 'scheduled promo leak audit clean'
          )
        );
      END IF;

      UPDATE public.operational_alert_events e
         SET status = 'resolved',
             payload = e.payload || jsonb_build_object(
               'resolved_at', clock_timestamp(),
               'resolution', 'scheduled promo leak audit clean',
               'audit_run_id', v_run_id
             )
       WHERE e.source IN ('owner-operational-notifications', 'owner-operational-push')
         AND e.status = 'firing'
         AND (
           e.payload ->> 'incident_kind' = 'promo_untracked_leak'
           OR e.payload -> 'data' ->> 'incident_kind' = 'promo_untracked_leak'
         );
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'run_id', v_run_id,
    'status', v_status,
    'leak_count', v_count,
    'total_leak_amount', round(v_total, 2),
    'window_since', v_since
  );
END;
$function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_seed_custody()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE place text;
BEGIN
 IF TG_OP='INSERT' THEN
  SELECT CASE WHEN l.to_type='agent_wallet' THEN 'agent_wallet' ELSE 'player_wallet' END
   INTO place FROM public.chip_ledger l WHERE l.id=NEW.source_ledger_id;
  INSERT INTO public.ca_promo_principal_custody VALUES(NEW.id,COALESCE(place,'player_wallet'),NEW.user_id,NEW.remaining);
 ELSIF NEW.closed_at IS NOT NULL THEN
  UPDATE public.ca_promo_principal_custody SET amount=0 WHERE grant_id=NEW.id AND amount<>0;
 END IF;
 RETURN NULL;
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_send_expiry_reminders(p_limit integer DEFAULT 100)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- PLINKO_ONE_NOTICE_20261223
  -- PROMO_HARDENING_20261221 / PROMO_PLAIN_WORDS_20261222
  v_now         timestamptz := clock_timestamp();
  v_sent        integer := 0;
  v_limit       integer := LEAST(GREATEST(COALESCE(p_limit, 100), 1), 100);
  v_notif_id    uuid;
  v_title       text;
  v_body        text;
  v_plinko      uuid;
  v_amount      numeric;
  v_claimed     integer;
  r             record;
BEGIN
  FOR r IN
    SELECT g.id AS grant_id,
           g.club_id,
           g.user_id,
           g.remaining,
           g.fee_target,
           g.source_ledger_id,
           g.expires_at,
           CASE
             WHEN g.expires_at <= v_now + interval '24 hours' THEN '24h'
             ELSE '7d'
           END AS window_kind
      FROM public.ca_promo_play_through_grants g
      JOIN public.profiles p ON p.id = g.user_id
     WHERE g.closed_at IS NULL
       AND g.remaining > 0
       AND g.expires_at > v_now
       AND g.expires_at <= v_now + interval '7 days'
       AND COALESCE((to_jsonb(p)->>'is_horse')::boolean, false) = false
       AND NOT EXISTS (
         SELECT 1
           FROM public.ca_promo_expiry_reminders rem
          WHERE rem.grant_id = g.id
            AND rem.window_kind = CASE
              WHEN g.expires_at <= v_now + interval '24 hours' THEN '24h'
              ELSE '7d'
            END
       )
     ORDER BY g.expires_at ASC, g.id ASC
     LIMIT v_limit
  LOOP
    v_notif_id := gen_random_uuid();
    INSERT INTO public.ca_promo_expiry_reminders (grant_id, window_kind, notification_id)
    VALUES (r.grant_id, r.window_kind, v_notif_id)
    ON CONFLICT (grant_id, window_kind) DO NOTHING;
    GET DIAGNOSTICS v_claimed = ROW_COUNT;

    IF v_claimed > 0 THEN
      v_amount := r.remaining;
      v_plinko := public.fn_ca_promo_plinko_award(r.source_ledger_id);
      IF v_plinko IS NOT NULL THEN
        -- The other balls of the same game share this one reminder.
        SELECT v_amount + COALESCE(sum(b.remaining), 0) INTO v_amount
          FROM public.fn_ca_promo_plinko_grants(v_plinko) b
         WHERE b.id <> r.grant_id AND b.closed_at IS NULL AND b.remaining > 0;
        INSERT INTO public.ca_promo_expiry_reminders (grant_id, window_kind, notification_id)
        SELECT b.id, r.window_kind, NULL
          FROM public.fn_ca_promo_plinko_grants(v_plinko) b
         WHERE b.id <> r.grant_id AND b.closed_at IS NULL AND b.remaining > 0
        ON CONFLICT (grant_id, window_kind) DO NOTHING;
      END IF;
      IF r.window_kind = '24h' THEN
        v_title := 'Promo Chips Expiring Within 24 Hours';
        v_body := regexp_replace(trim(to_char(v_amount, 'FM999999999999990.00')), '\.00$', '')
          || CASE WHEN v_plinko IS NULL THEN ' Free Chips Expire Within ' ELSE ' Free Chips From Plinko Start To Expire Within ' END
          || '24 Hours. Finish Paying The Fees To Keep Them.';
      ELSE
        v_title := 'Promo Chips Expiring Within 7 Days';
        v_body := regexp_replace(trim(to_char(v_amount, 'FM999999999999990.00')), '\.00$', '')
          || CASE WHEN v_plinko IS NULL THEN ' Free Chips Expire Within ' ELSE ' Free Chips From Plinko Start To Expire Within ' END
          || '7 Days. Finish Paying The Fees To Keep Them.';
      END IF;

      INSERT INTO public.notifications (id, user_id, type, title, message, link, action_url, data)
      VALUES (
        v_notif_id,
        r.user_id,
        'promo_play_through',
        v_title,
        v_body,
        '/hub/club-arena/wallet?club=' || r.club_id::text,
        '/hub/club-arena/wallet?club=' || r.club_id::text,
        jsonb_build_object(
          'club_id', r.club_id,
          'grant_id', r.grant_id,
          'milestone', 'expiry_' || r.window_kind,
          'principal', v_amount,
          'fee_target', r.fee_target,
          'expires_at', r.expires_at
        )
      );
      v_sent := v_sent + 1;
    END IF;
  END LOOP;

  RETURN v_sent;
END;
$function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_shared_fee_state(p_club uuid, p_user uuid)
 RETURNS TABLE(grant_id uuid, fee_start numeric, fees numeric, principal_target numeric, profit_target numeric, principal_state text, profit_state text, consumed_prefix numeric, phase_id uuid, phase_kind text, profit_earned numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 IF public.fn_ca_promo_fee_state_is_current(p_club,p_user) THEN
  RETURN QUERY SELECT x.grant_id,x.fee_start,x.fees,x.principal_target,x.profit_target,x.principal_state,x.profit_state,
    x.consumed_prefix,x.phase_id,x.phase_kind,x.profit_earned
   FROM public.ca_promo_fee_state_cache k
   CROSS JOIN LATERAL ROWS FROM(jsonb_to_recordset(k.state) AS (grant_id uuid,fee_start numeric,fees numeric,principal_target numeric,
    profit_target numeric,principal_state text,profit_state text,consumed_prefix numeric,phase_id uuid,phase_kind text,profit_earned numeric))
    WITH ORDINALITY AS x(grant_id,fee_start,fees,principal_target,profit_target,principal_state,profit_state,consumed_prefix,phase_id,phase_kind,profit_earned,ord)
   WHERE k.club_id=p_club AND k.user_id=p_user ORDER BY x.ord;
  RETURN;
 END IF;
 RETURN QUERY SELECT * FROM public.fn_ca_promo_shared_fee_state_live(p_club,p_user);
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_shared_fee_state_live(p_club uuid, p_user uuid)
 RETURNS TABLE(grant_id uuid, fee_start numeric, fees numeric, principal_target numeric, profit_target numeric, principal_state text, profit_state text, consumed_prefix numeric, phase_id uuid, phase_kind text, profit_earned numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  r record;
  observed jsonb;
  total numeric := 0;
  now_at timestamptz := clock_timestamp();
  from_at timestamptz;
  v_pool_start_at timestamptz;
  v_pool_start_fees numeric := 0;
  v_pool_fees numeric := 0;
  v_all_principal_target numeric := 0;
  v_total_profit_held numeric := 0;
  v_total_profit_target numeric := 0;
  v_excess_fees numeric := 0;
  v_principal_state text;
  v_profit_state text;
  v_is_active boolean;
  rows jsonb := '[]';
BEGIN
  SELECT min(p.activated_at) INTO from_at
    FROM public.ca_promo_profit_fee_phases p
    JOIN public.ca_promo_play_through_grants g ON g.id = p.grant_id
   WHERE g.club_id = p_club AND g.user_id = p_user;
  IF from_at IS NULL THEN
    RETURN;
  END IF;

  -- Sum all locked promo profit currently held by this player in this club.
  SELECT COALESCE(sum(c.amount), 0) INTO v_total_profit_held
    FROM public.ca_promo_profit_custody c
    JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id
   WHERE c.club_id = p_club
     AND c.user_id = p_user
     AND c.amount > 0
     AND w.unlocked_at IS NULL
     AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = c.grant_id);

  -- Compute active pool start time and combined 4x principal target across ALL
  -- open promo grants (or grants still carrying locked promo profit).
  SELECT min(p.activated_at),
         COALESCE(sum(g.fee_target) FILTER (WHERE p.source_kind = 'gift'), 0)
    INTO v_pool_start_at, v_all_principal_target
    FROM public.ca_promo_profit_fee_phases p
    JOIN public.ca_promo_play_through_grants g ON g.id = p.grant_id
    JOIN public.ca_promo_profit_gates w ON w.grant_id = g.id
    LEFT JOIN public.ca_promo_profit_overrides o ON o.grant_id = g.id
   WHERE g.club_id = p_club
     AND g.user_id = p_user
     AND (
       g.closed_at IS NULL
       OR (
         w.unlocked_at IS NULL
         AND o.overridden_at IS NULL
         AND EXISTS (SELECT 1 FROM public.ca_promo_profit_custody c WHERE c.grant_id = g.id AND c.amount > 0)
       )
     );

  WITH events AS MATERIALIZED (
    SELECT e.earned_at AS at, e.fee_credit AS credit
      FROM public.fn_ca_promo_fee_events(p_club, p_user, COALESCE(v_pool_start_at, from_at), now_at) e
  ), boundaries AS (
    SELECT now_at AS at, 'now'::text AS key
    UNION ALL
    SELECT COALESCE(v_pool_start_at, from_at), 'pool_start'::text
  ), observations AS (
    SELECT x.key, sum(x.credit) OVER (ORDER BY x.at, x.ordinal ROWS UNBOUNDED PRECEDING) AS value
      FROM (
        SELECT e.at, 1 AS ordinal, e.credit, NULL::text AS key FROM events e
        UNION ALL
        SELECT b.at, 0 AS ordinal, 0::numeric AS credit, b.key FROM boundaries b
      ) x
  )
  SELECT jsonb_object_agg(x.key, COALESCE(x.value, 0))
    INTO observed
    FROM observations x
   WHERE x.key IS NOT NULL;

  total := COALESCE((observed ->> 'now')::numeric, 0);
  v_pool_start_fees := COALESCE((observed ->> 'pool_start')::numeric, 0);
  v_pool_fees := GREATEST(total - v_pool_start_fees, 0);
  v_excess_fees := GREATEST(v_pool_fees - v_all_principal_target, 0);
  v_total_profit_target := round(v_total_profit_held * 2, 2);

  FOR r IN
    SELECT g.*,
           w.unlocked_at,
           o.overridden_at,
           p.id AS phase_id,
           p.source_kind AS phase_kind,
           p.activated_at,
           p.closed_at AS phase_closed_at,
           EXISTS (SELECT 1 FROM public.ca_promo_profit_custody c WHERE c.grant_id = g.id AND c.amount > 0) AS has_profit
      FROM public.ca_promo_profit_fee_phases p
      JOIN public.ca_promo_play_through_grants g ON g.id = p.grant_id
      JOIN public.ca_promo_profit_gates w ON w.grant_id = g.id
      LEFT JOIN public.ca_promo_profit_overrides o ON o.grant_id = g.id
     WHERE g.club_id = p_club AND g.user_id = p_user
     ORDER BY p.activated_at, p.id
  LOOP
    v_is_active := (
      r.closed_at IS NULL
      OR (r.unlocked_at IS NULL AND r.overridden_at IS NULL AND r.has_profit)
    );

    IF NOT v_is_active THEN
      v_principal_state := CASE WHEN r.close_reason = 'met' THEN 'met' ELSE 'closed' END;
      v_profit_state := CASE
        WHEN r.unlocked_at IS NOT NULL THEN 'met'
        WHEN r.overridden_at IS NOT NULL THEN 'override'
        ELSE 'lost'
      END;
      rows := rows || jsonb_build_array(jsonb_build_object(
        'grant_id', r.id,
        'fee_start', 0,
        'fees', 0,
        'principal_target', r.fee_target,
        'profit_target', 0,
        'principal_state', v_principal_state,
        'profit_state', v_profit_state,
        'consumed_prefix', 0,
        'phase_id', r.phase_id,
        'phase_kind', r.phase_kind,
        'profit_earned', 0
      ));
    ELSE
      IF r.phase_kind <> 'gift' THEN
        v_principal_state := 'closed';
      ELSIF r.closed_at IS NOT NULL THEN
        v_principal_state := CASE WHEN r.close_reason = 'met' THEN 'met' ELSE 'closed' END;
      ELSIF v_pool_fees >= v_all_principal_target THEN
        v_principal_state := 'met_pending';
      ELSIF r.expires_at <= now_at THEN
        v_principal_state := 'expired_pending';
      ELSE
        v_principal_state := 'locked';
      END IF;

      IF r.unlocked_at IS NOT NULL THEN
        v_profit_state := 'met';
      ELSIF r.overridden_at IS NOT NULL THEN
        v_profit_state := 'override';
      ELSIF v_pool_fees >= v_all_principal_target AND (v_total_profit_held <= 0 OR v_excess_fees >= v_total_profit_target) THEN
        v_profit_state := 'met_pending';
      ELSE
        v_profit_state := 'locked';
      END IF;

      rows := rows || jsonb_build_array(jsonb_build_object(
        'grant_id', r.id,
        'fee_start', v_pool_start_fees,
        'fees', v_pool_fees,
        'principal_target', r.fee_target,
        'profit_target', v_total_profit_target,
        'principal_state', v_principal_state,
        'profit_state', v_profit_state,
        'consumed_prefix', v_all_principal_target,
        'phase_id', r.phase_id,
        'phase_kind', r.phase_kind,
        'profit_earned', LEAST(v_excess_fees, v_total_profit_target)
      ));
    END IF;
  END LOOP;

  RETURN QUERY
  SELECT x.grant_id, x.fee_start, x.fees, x.principal_target, x.profit_target,
         x.principal_state, x.profit_state, x.consumed_prefix, x.phase_id, x.phase_kind, x.profit_earned
    FROM jsonb_to_recordset(rows) x(
      grant_id uuid, fee_start numeric, fees numeric, principal_target numeric, profit_target numeric,
      principal_state text, profit_state text, consumed_prefix numeric, phase_id uuid, phase_kind text, profit_earned numeric
    );
END;
$function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_untracked_leak_check(p_since timestamp with time zone DEFAULT (clock_timestamp() - '24:00:00'::interval))
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- PROMO_HARDENING_20261221
  v_since      timestamptz := COALESCE(p_since, clock_timestamp() - interval '24 hours');
  v_leaks      jsonb := '[]'::jsonb;
  v_leak_count integer := 0;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'service_role_required' USING ERRCODE = '42501';
  END IF;

  WITH candidate_credits AS (
    SELECT l.id AS ledger_id,
           l.created_at,
           l.club_id,
           l.to_entity_id AS user_id,
           l.from_type,
           l.category,
           l.amount,
           CASE
             WHEN l.from_type = 'leaderboard_round' AND l.category = 'leaderboard_payout' THEN 'leaderboard_payout'
             WHEN l.from_type = 'prize_liability' AND l.category IN ('tournament_prize', 'bounty')
                  AND public.fn_ca_promo_is_freeroll_tournament(COALESCE(l.from_entity_id, l.tournament_id))
               THEN 'freeroll_winnings'
             WHEN l.from_type = 'promo_wallet'
                  OR (l.from_type = 'union_wallet' AND l.from_label = 'union_wallets.promo_wallet')
               THEN 'direct_promo_wallet'
             ELSE NULL
           END AS leak_source
      FROM public.chip_ledger l
     WHERE l.created_at >= v_since
       AND l.to_type = 'player_wallet'
       AND l.amount > 0
       AND COALESCE(l.status, 'posted') = 'posted'
       AND l.category NOT IN ('settlement', 'reversal', 'refund', 'tournament_refund', 'correction', 'adjustment')
  ),
  untracked AS (
    SELECT c.ledger_id, c.created_at, c.club_id, c.user_id, c.from_type, c.category, c.amount, c.leak_source
      FROM candidate_credits c
     WHERE c.leak_source IS NOT NULL
       AND NOT EXISTS (
         SELECT 1 FROM public.ca_promo_play_through_grants g WHERE g.source_ledger_id = c.ledger_id
       )
       AND NOT EXISTS (
         SELECT 1 FROM public.ca_promo_freeroll_payout_receipts r WHERE r.ledger_id = c.ledger_id
       )
       AND NOT (
         c.leak_source = 'freeroll_winnings'
         AND (
           COALESCE((SELECT r.principal FROM public.ca_promo_event_realization_receipts r WHERE r.ledger_id = c.ledger_id), 0)
           + COALESCE((SELECT w.returned FROM public.ca_promo_profit_event_winnings_receipts w WHERE w.ledger_id = c.ledger_id), 0)
           + COALESCE((SELECT i.principal FROM public.ca_promo_integrity_event_receipts i WHERE i.ledger_id = c.ledger_id), 0)
           - COALESCE((SELECT sum(o.amount) FROM public.ca_promo_profit_event_integrity_overlap_returns o WHERE o.ledger_id = c.ledger_id), 0)
         ) >= c.amount
       )
     ORDER BY c.created_at DESC, c.ledger_id DESC
     LIMIT 50
  )
  SELECT count(*)::integer,
         COALESCE(jsonb_agg(to_jsonb(u)), '[]'::jsonb)
    INTO v_leak_count, v_leaks
    FROM untracked u;

  RETURN jsonb_build_object(
    'ok', (v_leak_count = 0),
    'since', v_since,
    'leak_count', v_leak_count,
    'leaks', v_leaks
  );
END;
$function$;

create or replace function fn_ca_promo_fee_events(p_club uuid,p_user uuid,p_from timestamptz,p_to timestamptz) returns table(earned_at timestamptz,fee_credit numeric) language sql stable as $$select at,credit from public.lab_fees where club=p_club and usr=p_user and at>=p_from and at<p_to$$;
create or replace function fn_ca_promo_fee_state_is_current(p_club uuid,p_user uuid) returns boolean language sql stable as 'select false';
create or replace function fn_ca_promo_fee_state_ensure(p_club uuid,p_user uuid) returns void language sql as 'select null::void';

CREATE TRIGGER original_ticket_w_source_immutable BEFORE DELETE OR UPDATE ON public.ca_promo_profit_ticket_sources FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER original_ticket_w_source_no_truncate BEFORE TRUNCATE ON public.ca_promo_profit_ticket_sources FOR EACH STATEMENT EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER original_ticket_w_application_immutable BEFORE DELETE OR UPDATE ON public.ca_promo_profit_ticket_applications FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER original_ticket_w_application_no_truncate BEFORE TRUNCATE ON public.ca_promo_profit_ticket_applications FOR EACH STATEMENT EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER original_head_retirement_immutable BEFORE DELETE OR UPDATE ON public.ca_promo_profit_head_retirements FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_profit_generation_immutable();
CREATE TRIGGER original_head_retirement_no_truncate BEFORE TRUNCATE ON public.ca_promo_profit_head_retirements FOR EACH STATEMENT EXECUTE FUNCTION fn_ca_promo_profit_generation_immutable();
CREATE TRIGGER original_nonwallet_intent_immutable BEFORE DELETE OR UPDATE ON public.ca_promo_profit_nonwallet_earning_intents FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_profit_generation_immutable();
CREATE TRIGGER original_nonwallet_intent_no_truncate BEFORE TRUNCATE ON public.ca_promo_profit_nonwallet_earning_intents FOR EACH STATEMENT EXECUTE FUNCTION fn_ca_promo_profit_generation_immutable();
CREATE TRIGGER original_event_p_returns_immutable BEFORE DELETE OR UPDATE ON public.ca_promo_profit_event_principal_returns FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER original_event_p_returns_no_truncate BEFORE TRUNCATE ON public.ca_promo_profit_event_principal_returns FOR EACH STATEMENT EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER original_event_h_returns_immutable BEFORE DELETE OR UPDATE ON public.ca_promo_profit_event_integrity_returns FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER original_event_h_returns_no_truncate BEFORE TRUNCATE ON public.ca_promo_profit_event_integrity_returns FOR EACH STATEMENT EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER ca_promo_source_cutover_immutable BEFORE DELETE OR UPDATE ON public.ca_promo_source_observation_cutover FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER ca_promo_source_cutover_no_truncate BEFORE TRUNCATE ON public.ca_promo_source_observation_cutover FOR EACH STATEMENT EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER original_terminal_p_loss_immutable BEFORE DELETE OR UPDATE ON public.ca_promo_event_terminal_loss_slices FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER original_terminal_p_loss_no_truncate BEFORE TRUNCATE ON public.ca_promo_event_terminal_loss_slices FOR EACH STATEMENT EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER original_ticket_principal_fee_return_immutable BEFORE DELETE OR UPDATE ON public.ca_promo_ticket_principal_fee_returns FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER original_ticket_principal_fee_return_no_truncate BEFORE TRUNCATE ON public.ca_promo_ticket_principal_fee_returns FOR EACH STATEMENT EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER ca_promo_entry_funding_immutable BEFORE DELETE OR UPDATE ON public.ca_promo_entry_fee_funding FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_entry_funding_is_immutable();
CREATE TRIGGER ca_promo_entry_funding_no_truncate BEFORE TRUNCATE ON public.ca_promo_entry_fee_funding FOR EACH STATEMENT EXECUTE FUNCTION fn_ca_promo_entry_funding_is_immutable();
CREATE TRIGGER trg_ca_promo_cashout_eligibility_guard BEFORE INSERT OR UPDATE ON public.cashout_requests FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_cashout_requests_trigger();
CREATE TRIGGER original_head_component_immutable BEFORE DELETE OR UPDATE ON public.ca_promo_profit_head_components FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_profit_generation_immutable();
CREATE TRIGGER original_head_component_no_truncate BEFORE TRUNCATE ON public.ca_promo_profit_head_components FOR EACH STATEMENT EXECUTE FUNCTION fn_ca_promo_profit_generation_immutable();
CREATE CONSTRAINT TRIGGER zz_ca_agent_promo_exit AFTER INSERT ON public.chip_ledger DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (((new.from_type = 'agent_wallet'::text) AND (new.amount > (0)::numeric) AND (new.club_id IS NOT NULL) AND (COALESCE(new.status, 'posted'::text) = 'posted'::text) AND (new.to_type = ANY (ARRAY['player_wallet'::text, 'agent_wallet'::text, 'club_treasury'::text, 'promo_wallet'::text, 'union_wallet'::text, 'escrow'::text, 'credit_facility'::text])))) EXECUTE FUNCTION fn_ca_promo_play_through_on_exit();
CREATE CONSTRAINT TRIGGER zz_ca_promo_play_through_exit AFTER INSERT ON public.chip_ledger DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (((new.from_type = 'player_wallet'::text) AND (new.amount > (0)::numeric) AND (new.club_id IS NOT NULL) AND (new.from_entity_id IS NOT NULL) AND (COALESCE(new.status, 'posted'::text) = 'posted'::text) AND (((new.to_type = 'escrow'::text) AND (new.category = 'escrow_hold'::text)) OR (new.to_type = 'agent_wallet'::text) OR ((new.to_type = 'player_wallet'::text) AND (new.category = 'transfer'::text) AND (new.to_entity_id IS DISTINCT FROM new.from_entity_id)) OR (new.to_type = ANY (ARRAY['club_treasury'::text, 'promo_wallet'::text, 'union_wallet'::text]))))) EXECUTE FUNCTION fn_ca_promo_play_through_on_exit();
CREATE TRIGGER zz_ca_promo_play_through_grant AFTER INSERT ON public.chip_ledger FOR EACH ROW WHEN (((new.to_type = 'player_wallet'::text) AND (new.amount > (0)::numeric) AND (new.club_id IS NOT NULL) AND (new.to_entity_id IS NOT NULL) AND (COALESCE(new.status, 'posted'::text) = 'posted'::text) AND ((new.from_type = 'promo_wallet'::text) OR ((new.from_type = 'union_wallet'::text) AND (new.from_label = 'union_wallets.promo_wallet'::text))) AND (new.category <> ALL (ARRAY['settlement'::text, 'reversal'::text, 'refund'::text, 'correction'::text, 'adjustment'::text])))) EXECUTE FUNCTION fn_ca_promo_play_through_on_ledger();
CREATE TRIGGER zzz_ca_promo_custody AFTER INSERT ON public.chip_ledger FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_custody_on_ledger();
CREATE TRIGGER ca_promo_cash_clock_immutable BEFORE DELETE OR UPDATE ON public.ca_promo_cash_hand_clocks FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_cash_clock_is_immutable();
CREATE TRIGGER ca_promo_cash_clock_no_truncate BEFORE TRUNCATE ON public.ca_promo_cash_hand_clocks FOR EACH STATEMENT EXECUTE FUNCTION fn_ca_promo_cash_clock_is_immutable();
CREATE TRIGGER integrity_original_funding AFTER INSERT ON public.ca_promo_funding_custody_receipts FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_integrity_on_funding();
CREATE TRIGGER zzz_profit_original_funding AFTER INSERT ON public.ca_promo_funding_custody_receipts FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_profit_on_funding();
CREATE TRIGGER integrity_original_pending AFTER INSERT ON public.ca_promo_pending_custody_receipts FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_integrity_on_pending();
CREATE TRIGGER zzz_profit_original_pending AFTER INSERT ON public.ca_promo_pending_custody_receipts FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_profit_on_pending();
CREATE TRIGGER ca_promo_clear_closed_event_lots AFTER UPDATE OF closed_at ON public.ca_promo_play_through_grants FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_clear_closed_event_lots();
CREATE TRIGGER ca_promo_closed_grant_is_terminal BEFORE UPDATE ON public.ca_promo_play_through_grants FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_closed_grant_is_terminal();
CREATE CONSTRAINT TRIGGER ca_promo_grant_custody_conserved AFTER INSERT OR UPDATE ON public.ca_promo_play_through_grants DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_custody_is_conserved();
CREATE TRIGGER ca_promo_profit_principal_close AFTER UPDATE OF closed_at ON public.ca_promo_play_through_grants FOR EACH ROW WHEN (((old.closed_at IS NULL) AND (new.closed_at IS NOT NULL))) EXECUTE FUNCTION fn_ca_promo_profit_after_principal_close();
CREATE TRIGGER ca_promo_profit_seed AFTER INSERT ON public.ca_promo_play_through_grants FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_profit_seed();
CREATE TRIGGER ca_promo_seed_custody AFTER INSERT OR UPDATE OF closed_at ON public.ca_promo_play_through_grants FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_seed_custody();
CREATE TRIGGER ca_promo_entry_fee_slices_immutable BEFORE DELETE OR UPDATE ON public.ca_promo_event_fee_consumption_slices FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_entry_fee_is_immutable();
CREATE TRIGGER ca_promo_entry_fee_slices_no_truncate BEFORE TRUNCATE ON public.ca_promo_event_fee_consumption_slices FOR EACH STATEMENT EXECUTE FUNCTION fn_ca_promo_entry_fee_is_immutable();
CREATE TRIGGER ca_promo_event_fee_source_links_immutable BEFORE DELETE OR UPDATE ON public.ca_promo_event_fee_source_links FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_entry_fee_is_immutable();
CREATE TRIGGER ca_promo_event_fee_source_links_no_truncate BEFORE TRUNCATE ON public.ca_promo_event_fee_source_links FOR EACH STATEMENT EXECUTE FUNCTION fn_ca_promo_entry_fee_is_immutable();
CREATE TRIGGER ca_promo_entry_fee_immutable BEFORE DELETE OR UPDATE ON public.ca_promo_event_fee_consumption_receipts FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_entry_fee_is_immutable();
CREATE TRIGGER ca_promo_entry_fee_no_truncate BEFORE TRUNCATE ON public.ca_promo_event_fee_consumption_receipts FOR EACH STATEMENT EXECUTE FUNCTION fn_ca_promo_entry_fee_is_immutable();
CREATE CONSTRAINT TRIGGER original_paid_charge_generation_complete AFTER INSERT ON public.ca_promo_event_fee_consumption_receipts DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_profit_charge_generation_complete();
CREATE TRIGGER zzzz_promo_original_entry_generation AFTER INSERT ON public.ca_promo_event_fee_consumption_receipts FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_profit_assign_charge();
CREATE TRIGGER ca_promo_event_entry_loss_receipts_immutable BEFORE DELETE OR UPDATE ON public.ca_promo_event_entry_loss_receipts FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_entry_fee_is_immutable();
CREATE TRIGGER ca_promo_event_entry_loss_receipts_no_truncate BEFORE TRUNCATE ON public.ca_promo_event_entry_loss_receipts FOR EACH STATEMENT EXECUTE FUNCTION fn_ca_promo_entry_fee_is_immutable();
CREATE TRIGGER integrity_original_entry_loss AFTER INSERT ON public.ca_promo_event_entry_loss_receipts FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_integrity_on_entry_loss();
CREATE TRIGGER zzzz_profit_original_entry_loss AFTER INSERT ON public.ca_promo_event_entry_loss_receipts FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_profit_retire_busted_entry();
CREATE TRIGGER ca_promo_event_entry_loss_slices_immutable BEFORE DELETE OR UPDATE ON public.ca_promo_event_entry_loss_slices FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_entry_fee_is_immutable();
CREATE TRIGGER ca_promo_event_entry_loss_slices_no_truncate BEFORE TRUNCATE ON public.ca_promo_event_entry_loss_slices FOR EACH STATEMENT EXECUTE FUNCTION fn_ca_promo_entry_fee_is_immutable();
CREATE TRIGGER integrity_evidence_immutable BEFORE DELETE OR UPDATE ON public.ca_promo_integrity_source_grants FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER integrity_evidence_no_truncate BEFORE TRUNCATE ON public.ca_promo_integrity_source_grants FOR EACH STATEMENT EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER integrity_evidence_immutable BEFORE DELETE OR UPDATE ON public.ca_promo_integrity_cases FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER integrity_evidence_no_truncate BEFORE TRUNCATE ON public.ca_promo_integrity_cases FOR EACH STATEMENT EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER integrity_evidence_immutable BEFORE DELETE OR UPDATE ON public.ca_promo_integrity_releases FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER integrity_evidence_no_truncate BEFORE TRUNCATE ON public.ca_promo_integrity_releases FOR EACH STATEMENT EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER integrity_evidence_immutable BEFORE DELETE OR UPDATE ON public.ca_promo_integrity_funding FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER integrity_evidence_no_truncate BEFORE TRUNCATE ON public.ca_promo_integrity_funding FOR EACH STATEMENT EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER integrity_evidence_immutable BEFORE DELETE OR UPDATE ON public.ca_promo_integrity_hand_funding FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER integrity_evidence_no_truncate BEFORE TRUNCATE ON public.ca_promo_integrity_hand_funding FOR EACH STATEMENT EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER integrity_evidence_immutable BEFORE DELETE OR UPDATE ON public.ca_promo_integrity_hand_receipts FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER integrity_evidence_no_truncate BEFORE TRUNCATE ON public.ca_promo_integrity_hand_receipts FOR EACH STATEMENT EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER integrity_evidence_immutable BEFORE DELETE OR UPDATE ON public.ca_promo_integrity_event_receipts FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER integrity_evidence_no_truncate BEFORE TRUNCATE ON public.ca_promo_integrity_event_receipts FOR EACH STATEMENT EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER integrity_evidence_immutable BEFORE DELETE OR UPDATE ON public.ca_promo_integrity_fee_spends FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER integrity_evidence_no_truncate BEFORE TRUNCATE ON public.ca_promo_integrity_fee_spends FOR EACH STATEMENT EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER integrity_evidence_immutable BEFORE DELETE OR UPDATE ON public.ca_promo_integrity_fee_slices FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER integrity_evidence_no_truncate BEFORE TRUNCATE ON public.ca_promo_integrity_fee_slices FOR EACH STATEMENT EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER integrity_evidence_immutable BEFORE DELETE OR UPDATE ON public.ca_promo_integrity_fee_refunds FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER integrity_evidence_no_truncate BEFORE TRUNCATE ON public.ca_promo_integrity_fee_refunds FOR EACH STATEMENT EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER integrity_evidence_immutable BEFORE DELETE OR UPDATE ON public.ca_promo_integrity_event_loss_slices FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER integrity_evidence_no_truncate BEFORE TRUNCATE ON public.ca_promo_integrity_event_loss_slices FOR EACH STATEMENT EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE CONSTRAINT TRIGGER integrity_principal_conserved AFTER INSERT OR UPDATE ON public.ca_promo_integrity_custody DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_integrity_is_conserved();
CREATE TRIGGER ca_promo_profit_override_immutable BEFORE DELETE OR UPDATE ON public.ca_promo_profit_overrides FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER ca_promo_profit_override_no_truncate BEFORE TRUNCATE ON public.ca_promo_profit_overrides FOR EACH STATEMENT EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER ca_promo_profit_phase_final BEFORE DELETE OR UPDATE ON public.ca_promo_profit_fee_phases FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_profit_phase_is_final();
CREATE TRIGGER ca_promo_profit_phase_no_truncate BEFORE TRUNCATE ON public.ca_promo_profit_fee_phases FOR EACH STATEMENT EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER ca_promo_profit_gate_final BEFORE DELETE OR UPDATE ON public.ca_promo_profit_gates FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_profit_gate_is_final();
CREATE TRIGGER ca_promo_profit_gate_no_truncate BEFORE TRUNCATE ON public.ca_promo_profit_gates FOR EACH STATEMENT EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER ca_promo_profit_investment_immutable BEFORE DELETE OR UPDATE ON public.ca_promo_profit_cash_investment FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER ca_promo_profit_investment_insert_before_complete BEFORE INSERT ON public.ca_promo_profit_cash_investment FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_profit_capture_is_open();
CREATE TRIGGER ca_promo_profit_investment_no_truncate BEFORE TRUNCATE ON public.ca_promo_profit_cash_investment FOR EACH STATEMENT EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER ca_promo_profit_cash_positions_immutable BEFORE DELETE OR UPDATE ON public.ca_promo_profit_cash_positions FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER ca_promo_profit_cash_positions_no_truncate BEFORE TRUNCATE ON public.ca_promo_profit_cash_positions FOR EACH STATEMENT EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER ca_promo_profit_positions_insert_before_complete BEFORE INSERT ON public.ca_promo_profit_cash_positions FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_profit_capture_is_open();
CREATE TRIGGER ca_promo_profit_realization_immutable BEFORE DELETE OR UPDATE ON public.ca_promo_profit_realization_receipts FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER ca_promo_profit_realization_no_truncate BEFORE TRUNCATE ON public.ca_promo_profit_realization_receipts FOR EACH STATEMENT EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER ca_promo_profit_cash_result_immutable BEFORE DELETE OR UPDATE ON public.ca_promo_profit_cash_results FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_profit_cash_result_finality();
CREATE TRIGGER ca_promo_profit_cash_result_no_truncate BEFORE TRUNCATE ON public.ca_promo_profit_cash_results FOR EACH STATEMENT EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER ca_promo_profit_cash_intersection_final BEFORE INSERT OR DELETE OR UPDATE ON public.ca_promo_profit_cash_intersections FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_profit_cash_intersection_finality();
CREATE TRIGGER ca_promo_profit_cash_intersection_no_truncate BEFORE TRUNCATE ON public.ca_promo_profit_cash_intersections FOR EACH STATEMENT EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER ca_promo_profit_cash_loss_immutable BEFORE DELETE OR UPDATE ON public.ca_promo_profit_cash_loss_slices FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER ca_promo_profit_cash_loss_no_truncate BEFORE TRUNCATE ON public.ca_promo_profit_cash_loss_slices FOR EACH STATEMENT EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER immutable_row BEFORE DELETE OR UPDATE ON public.ca_promo_profit_entry_fee_spends FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER immutable_table BEFORE TRUNCATE ON public.ca_promo_profit_entry_fee_spends FOR EACH STATEMENT EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER immutable_row BEFORE DELETE OR UPDATE ON public.ca_promo_profit_event_charge_receipts FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER immutable_table BEFORE TRUNCATE ON public.ca_promo_profit_event_charge_receipts FOR EACH STATEMENT EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER immutable_row BEFORE DELETE OR UPDATE ON public.ca_promo_profit_entry_fee_slices FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER immutable_table BEFORE TRUNCATE ON public.ca_promo_profit_entry_fee_slices FOR EACH STATEMENT EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER immutable_row BEFORE DELETE OR UPDATE ON public.ca_promo_profit_entry_fee_overlap_slices FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER immutable_table BEFORE TRUNCATE ON public.ca_promo_profit_entry_fee_overlap_slices FOR EACH STATEMENT EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER immutable_row BEFORE DELETE OR UPDATE ON public.ca_promo_profit_entry_loss_slices FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER immutable_table BEFORE TRUNCATE ON public.ca_promo_profit_entry_loss_slices FOR EACH STATEMENT EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER immutable_row BEFORE DELETE OR UPDATE ON public.ca_promo_profit_entry_loss_overlap_slices FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER immutable_table BEFORE TRUNCATE ON public.ca_promo_profit_entry_loss_overlap_slices FOR EACH STATEMENT EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER immutable_row BEFORE DELETE OR UPDATE ON public.ca_promo_profit_entry_fee_refunds FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER immutable_table BEFORE TRUNCATE ON public.ca_promo_profit_entry_fee_refunds FOR EACH STATEMENT EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER original_ticket_fee_return_immutable BEFORE DELETE OR UPDATE ON public.ca_promo_profit_ticket_fee_returns FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER original_ticket_fee_return_no_truncate BEFORE TRUNCATE ON public.ca_promo_profit_ticket_fee_returns FOR EACH STATEMENT EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER immutable_row BEFORE DELETE OR UPDATE ON public.ca_promo_profit_funding_sources FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_profit_movement_is_final();
CREATE TRIGGER immutable_table BEFORE TRUNCATE ON public.ca_promo_profit_funding_sources FOR EACH STATEMENT EXECUTE FUNCTION fn_ca_promo_profit_movement_is_final();
CREATE TRIGGER immutable_row BEFORE DELETE OR UPDATE ON public.ca_promo_profit_funding_lots FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_profit_movement_is_final();
CREATE TRIGGER immutable_table BEFORE TRUNCATE ON public.ca_promo_profit_funding_lots FOR EACH STATEMENT EXECUTE FUNCTION fn_ca_promo_profit_movement_is_final();
CREATE TRIGGER immutable_row BEFORE DELETE OR UPDATE ON public.ca_promo_profit_pending_sources FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_profit_movement_is_final();
CREATE TRIGGER immutable_table BEFORE TRUNCATE ON public.ca_promo_profit_pending_sources FOR EACH STATEMENT EXECUTE FUNCTION fn_ca_promo_profit_movement_is_final();
CREATE TRIGGER immutable_row BEFORE DELETE OR UPDATE ON public.ca_promo_profit_pending_lots FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_profit_movement_is_final();
CREATE TRIGGER immutable_table BEFORE TRUNCATE ON public.ca_promo_profit_pending_lots FOR EACH STATEMENT EXECUTE FUNCTION fn_ca_promo_profit_movement_is_final();
CREATE TRIGGER original_earning_immutable BEFORE DELETE OR UPDATE ON public.ca_promo_profit_event_generations FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_profit_generation_immutable();
CREATE TRIGGER original_earning_no_truncate BEFORE TRUNCATE ON public.ca_promo_profit_event_generations FOR EACH STATEMENT EXECUTE FUNCTION fn_ca_promo_profit_generation_immutable();
CREATE TRIGGER original_earning_immutable BEFORE DELETE OR UPDATE ON public.ca_promo_profit_earning_source_slices FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_profit_generation_immutable();
CREATE TRIGGER original_earning_no_truncate BEFORE TRUNCATE ON public.ca_promo_profit_earning_source_slices FOR EACH STATEMENT EXECUTE FUNCTION fn_ca_promo_profit_generation_immutable();
CREATE CONSTRAINT TRIGGER original_earning_slices_conserved AFTER INSERT ON public.ca_promo_profit_earning_source_slices DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_profit_earning_slices_conserved();
CREATE TRIGGER original_earning_no_truncate BEFORE TRUNCATE ON public.ca_promo_profit_generation_heads FOR EACH STATEMENT EXECUTE FUNCTION fn_ca_promo_profit_generation_immutable();
CREATE TRIGGER original_earning_immutable BEFORE DELETE OR UPDATE ON public.ca_promo_profit_charge_generations FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_profit_generation_immutable();
CREATE TRIGGER original_earning_no_truncate BEFORE TRUNCATE ON public.ca_promo_profit_charge_generations FOR EACH STATEMENT EXECUTE FUNCTION fn_ca_promo_profit_generation_immutable();
CREATE TRIGGER immutable_row BEFORE DELETE OR UPDATE ON public.ca_promo_profit_event_integrity_overlap_returns FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER immutable_table BEFORE TRUNCATE ON public.ca_promo_profit_event_integrity_overlap_returns FOR EACH STATEMENT EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER original_earning_immutable BEFORE DELETE OR UPDATE ON public.ca_promo_profit_tournament_hand_clocks FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_profit_generation_immutable();
CREATE TRIGGER original_earning_no_truncate BEFORE TRUNCATE ON public.ca_promo_profit_tournament_hand_clocks FOR EACH STATEMENT EXECUTE FUNCTION fn_ca_promo_profit_generation_immutable();
CREATE TRIGGER immutable_row BEFORE DELETE OR UPDATE ON public.ca_promo_profit_event_winnings_returns FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER immutable_table BEFORE TRUNCATE ON public.ca_promo_profit_event_winnings_returns FOR EACH STATEMENT EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER original_earning_immutable BEFORE DELETE OR UPDATE ON public.ca_promo_profit_tournament_hand_sources FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_profit_generation_immutable();
CREATE TRIGGER original_earning_no_truncate BEFORE TRUNCATE ON public.ca_promo_profit_tournament_hand_sources FOR EACH STATEMENT EXECUTE FUNCTION fn_ca_promo_profit_generation_immutable();
CREATE TRIGGER original_earning_immutable BEFORE DELETE OR UPDATE ON public.ca_promo_profit_obligation_earnings FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_profit_generation_immutable();
CREATE TRIGGER original_earning_no_truncate BEFORE TRUNCATE ON public.ca_promo_profit_obligation_earnings FOR EACH STATEMENT EXECUTE FUNCTION fn_ca_promo_profit_generation_immutable();
CREATE TRIGGER immutable_row BEFORE DELETE OR UPDATE ON public.ca_promo_profit_event_winnings_receipts FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE TRIGGER immutable_table BEFORE TRUNCATE ON public.ca_promo_profit_event_winnings_receipts FOR EACH STATEMENT EXECUTE FUNCTION fn_ca_promo_integrity_immutable();
CREATE CONSTRAINT TRIGGER original_earning_header_conserved AFTER INSERT ON public.ca_promo_profit_earning_sources DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_profit_earning_slices_conserved();
CREATE TRIGGER original_earning_immutable BEFORE DELETE OR UPDATE ON public.ca_promo_profit_earning_sources FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_profit_generation_immutable();
CREATE TRIGGER original_earning_no_truncate BEFORE TRUNCATE ON public.ca_promo_profit_earning_sources FOR EACH STATEMENT EXECUTE FUNCTION fn_ca_promo_profit_generation_immutable();
CREATE TRIGGER original_earning_immutable BEFORE DELETE OR UPDATE ON public.ca_promo_profit_earning_credit_links FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_profit_generation_immutable();
CREATE TRIGGER original_earning_no_truncate BEFORE TRUNCATE ON public.ca_promo_profit_earning_credit_links FOR EACH STATEMENT EXECUTE FUNCTION fn_ca_promo_profit_generation_immutable();
CREATE CONSTRAINT TRIGGER ca_promo_custody_conserved AFTER INSERT OR UPDATE ON public.ca_promo_principal_custody DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_custody_is_conserved();
insert into ca_promo_play_through_settings(id,multiplier,expiry_days,enforced_from) values(true,4,30,'2026-11-17');
insert into ca_promo_only_policy values(true,14,10,0.5,15,30,10,now());
