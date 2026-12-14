-- Scratch database: the surface the 2026-12-11 emergency money freeze touches.
-- PostgREST connects as authenticator and SETs ROLE; claims arrive in
-- request.jwt.claims. fn_platform_frozen, fn_refuse_while_frozen and
-- fn_freeze_bypass_active are production's own definitions, extracted by
-- run.sh from supabase/bootstrap/pokeriq-20261203.sql and loaded after this.
CREATE ROLE authenticator LOGIN NOINHERIT;
CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
GRANT anon, authenticated, service_role TO authenticator;
CREATE SCHEMA auth; CREATE SCHEMA smarter_private;
GRANT USAGE ON SCHEMA public, auth TO anon, authenticated, service_role;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $f$
  SELECT (NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid $f$;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $f$
  SELECT NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role' $f$;
GRANT EXECUTE ON FUNCTION auth.uid(), auth.role() TO PUBLIC;

CREATE TABLE public.profiles (id uuid PRIMARY KEY, role text);
INSERT INTO public.profiles VALUES
  ('00000000-0000-0000-0000-00000000000a', 'god'),
  ('00000000-0000-0000-0000-00000000000b', 'admin'),
  ('00000000-0000-0000-0000-00000000000c', 'player');

-- The maintenance break row fn_platform_frozen reads (columns it uses), empty: no break.
CREATE TABLE public.engine_maintenance_break (id int PRIMARY KEY, enforce_freeze boolean, announced_at timestamptz,
  phase text, break_started_at timestamptz, break_ends_at timestamptz);
GRANT SELECT ON public.engine_maintenance_break TO anon, authenticated, service_role;
-- Stub: no certified release boundary is active.
CREATE FUNCTION public.fn_active_maintenance_release_boundary() RETURNS timestamptz LANGUAGE sql STABLE AS 'SELECT NULL::timestamptz';
GRANT EXECUTE ON FUNCTION public.fn_active_maintenance_release_boundary() TO anon, authenticated, service_role;
-- Stub: production's weekly-payout capability reader answers false here.
CREATE FUNCTION smarter_private.weekly_payout_owned_money_write(text) RETURNS boolean LANGUAGE sql STABLE AS 'SELECT false';

-- Stub alert sink with production's signature; the cases read what was raised.
CREATE TABLE public.financial_alerts (id bigserial, severity text, source text, message text, context jsonb, dedupe text);
CREATE FUNCTION public.fn_raise_server_financial_alert(p_severity text, p_source text, p_message text, p_context jsonb,
  p_dedupe text, p_extra text DEFAULT NULL) RETURNS void LANGUAGE sql SECURITY DEFINER AS
  $f$ INSERT INTO public.financial_alerts (severity, source, message, context, dedupe) VALUES ($1, $2, $3, $4, $5) $f$;

-- A money table under production's guard, the way production installs it.
CREATE TABLE public.club_members (user_id uuid PRIMARY KEY, chip_balance numeric NOT NULL DEFAULT 0);
GRANT SELECT, INSERT, UPDATE ON public.club_members TO authenticated, service_role;
INSERT INTO public.club_members VALUES ('00000000-0000-0000-0000-00000000000c', 100);
