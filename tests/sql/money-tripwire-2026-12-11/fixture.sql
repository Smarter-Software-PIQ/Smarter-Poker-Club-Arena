-- Production's shape for the objects the money tripwire migration
-- (20261211213707) and the emergency freeze migration (20261211141935) touch.
-- Table DDL for chip_ledger, operational_alert_events and
-- reliability_alert_classes is copied by run.sh from the 2026-12-03 schema
-- capture (supabase/bootstrap/pokeriq-20261203.sql); the functions named in
-- run.sh are production's own bodies from the same capture. What is a stub
-- here says so. No user rows: the traffic is synthetic (seed.sql).

CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;
CREATE SCHEMA IF NOT EXISTS auth;
CREATE SCHEMA IF NOT EXISTS smarter_private;

-- Stub: Supabase's auth helpers read the request's JWT claims.
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
  $$ SELECT NULLIF(current_setting('request.jwt.claims', true)::jsonb ->> 'sub', '')::uuid $$;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS
  $$ SELECT NULLIF(current_setting('request.jwt.claims', true)::jsonb ->> 'role', '') $$;
GRANT USAGE ON SCHEMA auth, extensions TO anon, authenticated, service_role;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA auth TO anon, authenticated, service_role;

-- Stub: pg_cron's catalog and the two calls migrations make.
CREATE SCHEMA cron;
CREATE TABLE cron.job (jobid bigserial PRIMARY KEY, jobname text UNIQUE, schedule text NOT NULL, command text NOT NULL, active boolean NOT NULL DEFAULT true);
CREATE FUNCTION cron.schedule(p_name text, p_schedule text, p_command text) RETURNS bigint LANGUAGE sql AS
  $$ INSERT INTO cron.job (jobname, schedule, command) VALUES (p_name, p_schedule, p_command)
     ON CONFLICT (jobname) DO UPDATE SET schedule = EXCLUDED.schedule, command = EXCLUDED.command RETURNING jobid $$;
CREATE FUNCTION cron.unschedule(p_jobid bigint) RETURNS boolean LANGUAGE sql AS
  $$ DELETE FROM cron.job WHERE jobid = p_jobid RETURNING true $$;

-- Financial epochs and the chain sequence fn_ca_chip_ledger_enrich reads.
CREATE TABLE public.ca_financial_epochs (id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY, name text NOT NULL,
  description text, started_at timestamptz NOT NULL DEFAULT now(), ended_at timestamptz, is_current boolean NOT NULL DEFAULT false);
INSERT INTO public.ca_financial_epochs (name, is_current) VALUES ('epoch-3', true);
CREATE SEQUENCE public.chip_ledger_chain_seq;

-- Stub: the emergency freeze migration replaces fn_platform_frozen and reads
-- these; the scheduled-break half is production's shape with no break open.
CREATE TABLE public.engine_maintenance_break (id boolean DEFAULT true NOT NULL PRIMARY KEY, phase text NOT NULL,
  announced_at timestamptz DEFAULT now() NOT NULL, break_started_at timestamptz, break_ends_at timestamptz,
  enforce_freeze boolean DEFAULT false NOT NULL);
CREATE FUNCTION public.fn_active_maintenance_release_boundary() RETURNS timestamptz LANGUAGE sql STABLE AS 'SELECT NULL::timestamptz';
CREATE FUNCTION public.fn_platform_frozen() RETURNS boolean LANGUAGE sql SET search_path TO 'public', 'pg_temp' AS $$ SELECT false $$;
CREATE TABLE public.profiles (id uuid PRIMARY KEY, role text, is_horse boolean NOT NULL DEFAULT false);
CREATE TABLE public.financial_alerts (id uuid DEFAULT gen_random_uuid() NOT NULL PRIMARY KEY, severity text NOT NULL,
  source text NOT NULL, message text NOT NULL, context jsonb DEFAULT '{}'::jsonb, resolved boolean DEFAULT false NOT NULL,
  resolved_at timestamptz, created_at timestamptz DEFAULT now() NOT NULL, resolved_by uuid, resolution text);
