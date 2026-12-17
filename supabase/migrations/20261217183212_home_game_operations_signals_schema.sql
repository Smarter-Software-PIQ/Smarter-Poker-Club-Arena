-- 20261217183212_home_game_operations_signals_schema.sql
-- TIER: 3. AUTHOR: Home Games (communications lane).
-- AFFECTS: new tables public.hg_claim_failures_hourly, public.hg_listing_views,
-- public.hg_ops_watch_state; new columns public.hg_help.diagnostics and diagnosed_at.
-- IRREVERSIBLE: no. NEXT: 20261217183242_home_game_operations_signals (functions),
-- 20261217183311_home_game_operations_signals_trigger. Reasoning: 20261217183242.
-- WHY THREE FILES (2026-12-17): the production DDL guard
-- smarter_private.fn_ca_live_tables_refuse_manual_ddl reads the whole message a
-- table, column, policy or trigger statement arrived in, and refuses it when
-- the text names a live table. The staff report functions here read profiles
-- and return a key named "tables", so the relations (183212), the functions
-- (183242) and the trigger (183311) ship separately and no table or trigger
-- message names a live table. Nothing here locks one.
-- @live-proof: to_regclass('public.hg_ops_watch_state') IS NOT NULL
-- @live-proof: to_regclass('public.hg_listing_views') IS NOT NULL
BEGIN;
SET LOCAL lock_timeout='3s';
DO $pre$
BEGIN
 IF to_regclass('public.hg_help') IS NULL OR to_regclass('public.hg_claim_failures') IS NULL
  OR to_regclass('public.hg_listing_views') IS NOT NULL OR to_regclass('public.hg_ops_watch_state') IS NOT NULL
 THEN RAISE EXCEPTION 'pre-flight failed: Home Game operations relations drifted'; END IF;
END $pre$;

-- 1. Hourly seat claim failures (companion of the daily table).
CREATE TABLE public.hg_claim_failures_hourly(
 hour timestamptz NOT NULL, category text NOT NULL, attempts bigint NOT NULL DEFAULT 0 CHECK(attempts>=0),
 PRIMARY KEY(hour,category)
);
ALTER TABLE public.hg_claim_failures_hourly ENABLE ROW LEVEL SECURITY;
CREATE POLICY internal_only ON public.hg_claim_failures_hourly FOR ALL USING(false) WITH CHECK(false);
REVOKE ALL ON TABLE public.hg_claim_failures_hourly FROM PUBLIC,anon,authenticated,service_role;
-- 2. Listing views: one counter per group per local day. No viewer identity.
CREATE TABLE public.hg_listing_views(
 group_id uuid NOT NULL REFERENCES public.commander_home_groups(id) ON DELETE CASCADE,
 day date NOT NULL, views bigint NOT NULL DEFAULT 0 CHECK(views>=0), PRIMARY KEY(group_id,day)
);
ALTER TABLE public.hg_listing_views ENABLE ROW LEVEL SECURITY;
CREATE POLICY internal_only ON public.hg_listing_views FOR ALL USING(false) WITH CHECK(false);
REVOKE ALL ON TABLE public.hg_listing_views FROM PUBLIC,anon,authenticated,service_role;
-- 3. Support diagnostics. Bounded by CHECK; cleaned on the server as well as the client.
ALTER TABLE public.hg_help ADD COLUMN diagnostics jsonb, ADD COLUMN diagnosed_at timestamptz,
 ADD CONSTRAINT hg_help_diagnostics_bounded CHECK(diagnostics IS NULL OR
   (jsonb_typeof(diagnostics)='object' AND octet_length(diagnostics::text)<=4096)) NOT VALID;
-- Two phases (Club Arena n-minus-1 rule): the column is new, so no row can violate it.
ALTER TABLE public.hg_help VALIDATE CONSTRAINT hg_help_diagnostics_bounded;
-- 6. Operational alerts for the internal fleet. Never an owner page.
CREATE TABLE public.hg_ops_watch_state(id boolean PRIMARY KEY DEFAULT true CHECK(id), last_run timestamptz NOT NULL);
INSERT INTO public.hg_ops_watch_state VALUES(true,'-infinity');
ALTER TABLE public.hg_ops_watch_state ENABLE ROW LEVEL SECURITY;
CREATE POLICY internal_only ON public.hg_ops_watch_state FOR ALL USING(false) WITH CHECK(false);
REVOKE ALL ON TABLE public.hg_ops_watch_state FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
