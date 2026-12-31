-- What the table stall watch reads and writes, cut to the columns it uses.
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA smarter_private;
CREATE TABLE smarter_private.ca_table_stall_watch_state (singleton boolean PRIMARY KEY, last_run_at timestamptz, last_ok_at timestamptz, last_http_status integer, last_error text, tables_silent integer, tables_stopped integer, tables_with_people integer, last_uptime_s numeric, last_instance text, first_failure_at timestamptz, blind_alert_id bigint, stop_alert_id bigint, last_note text, maint_since timestamptz);
INSERT INTO smarter_private.ca_table_stall_watch_state (singleton) VALUES (true);
CREATE TABLE smarter_private.ca_table_stall_watch (table_id uuid PRIMARY KEY, first_seen_at timestamptz, last_seen_at timestamptz, ms_since_progress bigint, intended_reason text, people_waiting boolean, tournament_id uuid, alert_id bigint, alerted_at timestamptz);
CREATE TABLE public.operational_alert_events (id bigserial PRIMARY KEY, source text, event_key text, alertname text, status text, severity text, payload jsonb, received_at timestamptz DEFAULT clock_timestamp(), last_received_at timestamptz, UNIQUE (source, event_key));
CREATE TABLE public.hand_history (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), table_id uuid, created_at timestamptz, started_at timestamptz);
CREATE TABLE public.tournaments (id uuid PRIMARY KEY, name text, club_id uuid, status text, started_at timestamptz, start_time timestamptz, on_break boolean, break_started_at timestamptz, break_ends_at timestamptz, addon_period_ends_at timestamptz);
CREATE TABLE public.tables (id uuid PRIMARY KEY, name text, club_id uuid, union_id uuid, tournament_id uuid, dealing_halted_at timestamptz, break_started_at timestamptz);
CREATE TABLE public.tournament_players (tournament_id uuid, user_id uuid, table_id uuid, status text);
CREATE TABLE public.profiles (id uuid PRIMARY KEY, is_horse boolean);
CREATE TABLE public.table_seats (table_id uuid, user_id uuid, left_at timestamptz, terminal_closed_at timestamptz, horse_id uuid);
CREATE TABLE public.ca_diamond_arena_owner_closure (club_id uuid, closed boolean);
CREATE FUNCTION public.fn_ca_operator_floor_park_holds(uuid, uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
CREATE TABLE smarter_private.tournament_abort_targets (tournament_id uuid, operation_id uuid, requested_at timestamptz, settled_at timestamptz);
CREATE TABLE public.tournament_final_table_deal_batches (tournament_id uuid, settled_at timestamptz, prepared_at timestamptz);
CREATE TABLE public.engine_maintenance_break_log (break_started_at timestamptz, break_ended_at timestamptz);
CREATE TABLE public.engine_maintenance_thaws (contract_version integer, shifted jsonb, freeze_started_at timestamptz, release_target_at timestamptz);
