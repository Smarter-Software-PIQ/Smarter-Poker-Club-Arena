-- What an alert touches inside the transaction that raised it, cut to the columns
-- the installed bodies use. Loaded after game-stubs.sql.
ALTER TABLE public.operational_alert_events ADD COLUMN delivery_count bigint DEFAULT 1, ADD COLUMN investigation_status text DEFAULT 'new';
CREATE TABLE public.ca_detector_registry (source text PRIMARY KEY, owner text, sla_hours integer, note text, status text DEFAULT 'active');
CREATE TABLE public.ca_drift_incidents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), classification text, severity text, layer text, source text, dedupe_key text,
  union_id uuid, club_id uuid, entity_type text, entity_id uuid, table_id uuid, tournament_id uuid, hand_id uuid, settlement_id text,
  wallet_ids uuid[], transaction_ids uuid[], expected_amount numeric, actual_amount numeric, discrepancy_amount numeric,
  ledger_balanced boolean, suspected_cause text, metadata jsonb, currency text, status text DEFAULT 'open', occurrences integer DEFAULT 1,
  last_seen_at timestamptz DEFAULT now(), created_at timestamptz DEFAULT now());
CREATE UNIQUE INDEX ux_ca_drift_incidents_open_dedupe ON public.ca_drift_incidents (dedupe_key) WHERE status <> 'resolved';
CREATE TABLE public.ca_incident_events (incident_id uuid, kind text, detail jsonb, at timestamptz DEFAULT now());
CREATE TABLE public.ca_incident_file_failures (source text, dedupe_key text, classification text, severity text, discrepancy numeric, sqlstate text, message text);
CREATE TABLE public.financial_alerts (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), source text, severity text);
CREATE FUNCTION public.fn_ca_is_midway_scope(uuid, uuid, uuid, uuid, jsonb) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
CREATE FUNCTION public.fn_ca_stable_dedupe_key(p text) RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT p $$;
CREATE FUNCTION public.fn_raise_server_financial_alert(text, text, text, jsonb) RETURNS uuid LANGUAGE sql AS $$ SELECT NULL::uuid $$;
CREATE FUNCTION public.fn_ca_incident_notify(uuid, text, text, boolean) RETURNS integer LANGUAGE sql AS $$ SELECT 0 $$;
-- The reliability intake, with the one lock every delivery of an incident takes.
CREATE TABLE smarter_private.reliability_intake_rejections (id bigserial PRIMARY KEY, inbox_event_id bigint, source text, alertname text, event_key text, operation text, reason text, sqlstate text);
CREATE TABLE smarter_private.reliability_taken (inbox_event_id bigint);
CREATE FUNCTION smarter_private.reliability_ingest_alert(p_id bigint, text, text, p_alertname text, text, text, jsonb, timestamptz, timestamptz, bigint, text, text)
  RETURNS uuid LANGUAGE plpgsql AS $$ BEGIN
    PERFORM pg_advisory_xact_lock(hashtextextended('reliability-incident-fingerprint:' || p_alertname, 0));
    INSERT INTO smarter_private.reliability_taken VALUES (p_id); RETURN NULL; END $$;
CREATE TABLE public.ca_promo_profit_sweep_state (club_id uuid, user_id uuid, last_error text);
-- A player's wallet: what a money write locks.
CREATE TABLE public.wallets (id integer PRIMARY KEY, chips numeric);
INSERT INTO public.wallets SELECT g, 100 FROM generate_series(1, 9) g;
CREATE FUNCTION smarter_private.fn_ca_bulk_read_gives_way(p_max_seconds integer) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{}'::jsonb $$;
