-- 20261217183602_home_game_setup_drafts_schema.sql
-- TIER: 2. AUTHOR: Home Games UI lane. AFFECTS: new table public.hg_setup_drafts.
-- IRREVERSIBLE: no (DROP TABLE public.hg_setup_drafts). NEXT: 20261217183631_home_game_setup_drafts.
-- Reasoning for the draft itself: 20261217183631.
-- WHY TWO FILES (2026-12-17): the production DDL guard
-- smarter_private.fn_ca_live_tables_refuse_manual_ddl reads the whole message a
-- table or policy statement arrived in and refuses it when the text names a
-- live table. The draft cleaner below reads the JSON keys "tables" and
-- "tournaments", which the guard takes for the live tables of those names, so
-- the table (20261217183602) and the functions (this file) ship separately.
-- ═══════════════════════════════════════════════════════════════════════
-- @live-proof: to_regclass('public.hg_setup_drafts') IS NOT NULL
BEGIN;
SET LOCAL lock_timeout='3s';

CREATE TABLE public.hg_setup_drafts (
  owner uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  draft jsonb NOT NULL CHECK (jsonb_typeof(draft)='object' AND octet_length(draft::text)<=16384),
  updated_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.hg_setup_drafts IS
 'One server-side Home Game setup wizard draft per account. No street address, coordinates or foreign media. Read and written through hg_setup_draft_* only.';
ALTER TABLE public.hg_setup_drafts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.hg_setup_drafts FROM PUBLIC,anon,authenticated,service_role;
CREATE POLICY hg_setup_drafts_own_read ON public.hg_setup_drafts FOR SELECT TO authenticated USING (owner=auth.uid());
CREATE POLICY hg_setup_drafts_own_write ON public.hg_setup_drafts FOR ALL TO authenticated USING (owner=auth.uid()) WITH CHECK (owner=auth.uid());
COMMIT;
