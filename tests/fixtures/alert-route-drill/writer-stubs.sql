-- What an alert touches inside the transaction that raised it, cut to the columns
-- the installed bodies use. Loaded after game-stubs.sql.
ALTER TABLE public.operational_alert_events ADD COLUMN delivery_count bigint DEFAULT 1, ADD COLUMN investigation_status text DEFAULT 'new', ADD COLUMN investigation jsonb DEFAULT '{}';
CREATE TABLE public.ca_detector_registry (source text PRIMARY KEY, owner text, sla_hours integer, note text, status text DEFAULT 'active');
CREATE TABLE public.ca_drift_incidents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), detected_at timestamptz NOT NULL DEFAULT now(), deadline_at timestamptz NOT NULL DEFAULT now() + interval '20 minutes',
  classification text NOT NULL DEFAULT 'unknown', severity text NOT NULL DEFAULT 'critical', layer text NOT NULL DEFAULT 'unknown', status text NOT NULL DEFAULT 'open',
  source text NOT NULL, dedupe_key text NOT NULL, union_id uuid, club_id uuid, entity_type text, entity_id uuid, table_id uuid, tournament_id uuid, hand_id uuid, settlement_id text,
  wallet_ids uuid[], transaction_ids uuid[], currency text NOT NULL DEFAULT 'club_chips', expected_amount numeric, actual_amount numeric, discrepancy_amount numeric NOT NULL DEFAULT 0,
  ledger_balanced boolean, suspected_cause text, auto_repair_status text NOT NULL DEFAULT 'manual_needed', escalation_level integer NOT NULL DEFAULT 0, past_target boolean NOT NULL DEFAULT false,
  occurrences integer NOT NULL DEFAULT 1, last_seen_at timestamptz NOT NULL DEFAULT now(), root_cause text, correction_ref text, resolution text, resolved_by uuid, resolved_at timestamptz,
  metadata jsonb NOT NULL DEFAULT '{}', created_at timestamptz NOT NULL DEFAULT now(), closure_basis text);
CREATE UNIQUE INDEX ux_ca_drift_incidents_open_dedupe ON public.ca_drift_incidents (dedupe_key) WHERE status <> 'resolved';
CREATE TABLE public.ca_incident_events (id bigserial PRIMARY KEY, incident_id uuid NOT NULL, at timestamptz NOT NULL DEFAULT now(), kind text NOT NULL, actor uuid, actor_label text, detail jsonb NOT NULL DEFAULT '{}');
CREATE TABLE public.ca_incident_file_failures (source text, dedupe_key text, classification text, severity text, discrepancy numeric, sqlstate text, message text);
CREATE TABLE public.financial_alerts (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), severity text NOT NULL, source text NOT NULL, message text NOT NULL,
  context jsonb DEFAULT '{}', resolved boolean NOT NULL DEFAULT false, resolved_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(), resolved_by uuid, resolution text);
-- One row per person and finding, held to the end of the writer's transaction.
CREATE TABLE public.ca_incident_notify_ledger (recipient_id uuid NOT NULL, finding_key text NOT NULL, state_hash text NOT NULL, last_kind text, last_incident_id uuid,
  last_sent_at timestamptz NOT NULL DEFAULT now(), send_count integer NOT NULL DEFAULT 1, PRIMARY KEY (recipient_id, finding_key));
ALTER TABLE public.ca_incident_recipients ADD COLUMN scope_id uuid;
ALTER TABLE public.unions ADD COLUMN name text;
ALTER TABLE public.notifications ADD COLUMN id uuid NOT NULL DEFAULT gen_random_uuid(), ADD COLUMN type text, ADD COLUMN action_url text, ADD COLUMN read boolean DEFAULT false,
  ADD COLUMN is_read boolean DEFAULT false, ADD COLUMN read_at timestamptz, ADD COLUMN updated_at timestamptz DEFAULT now();
CREATE TABLE public.operational_notification_destinations (notification_id uuid PRIMARY KEY, recipient_user_id uuid NOT NULL,
  target_task_id uuid NOT NULL DEFAULT '01a09b86-5ba8-7290-8657-1041f13dd3ca', original_notification jsonb NOT NULL, inbox_event_id bigint,
  captured_at timestamptz NOT NULL DEFAULT clock_timestamp(), last_attempt_at timestamptz, last_error text);
CREATE TABLE smarter_private.operational_alert_conditions (source text, problem_key text, event_id bigint, episodes integer DEFAULT 0, opened_at timestamptz, PRIMARY KEY (source, problem_key));
CREATE FUNCTION public.fn_ca_is_cert_account(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
CREATE FUNCTION public.fn_ca_is_midway_scope(uuid, uuid, uuid, uuid, jsonb) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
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
