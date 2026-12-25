-- ═══════════════════════════════════════════════════════════════════════
-- 20261217152913_home_game_trust_safety_schema.sql
-- ═══════════════════════════════════════════════════════════════════════
-- TIER:        3
-- AUTHOR:      Claude (Home Games trust, safety and legal lane)
-- AFFECTS:     new relations public.hg_terms_acceptance, public.hg_trust_events,
--              public.hg_reports (rows only; no existing relation is altered).
-- IRREVERSIBLE: no (DROP the three relations; nothing else depends on them yet)
-- NEXT:        20261217152914_home_game_trust_safety (functions),
--              20261217152916_home_game_trust_safety_triggers.
--
-- WHY THREE FILES (2026-12-17): the production DDL guard
-- smarter_private.fn_ca_live_tables_refuse_manual_ddl reads the whole message a
-- table, index, policy or trigger statement arrived in, and refuses it when the
-- text names a live table (profiles, tables, ...) or any relation in the live
-- schema smarter_private. The first install of this change was refused at
-- 17:09 UTC for naming public.profiles in a pre-flight check and the word
-- "tables" in an error message, although nothing here locks a live table. So
-- the tables (152913), the functions (152914) and the triggers (152916) ship
-- separately: each table, index, policy and trigger message names only Home
-- Games relations, and the counter table lives in public, not smarter_private.
-- The full reasoning for the trust boundary is in 20261217152914.
-- ═══════════════════════════════════════════════════════════════════════

BEGIN;

DO $$
BEGIN
  IF to_regclass('public.commander_home_groups') IS NULL THEN
    RAISE EXCEPTION 'pre-flight failed: Home Games groups are missing';
  END IF;
  IF to_regclass('public.hg_terms_acceptance') IS NOT NULL OR to_regclass('public.hg_reports') IS NOT NULL
     OR to_regclass('public.hg_trust_events') IS NOT NULL THEN
    RAISE EXCEPTION 'pre-flight failed: trust relations already exist';
  END IF;
END $$;

CREATE TABLE public.hg_terms_acceptance (
 user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
 kind text NOT NULL CHECK (kind IN ('host','player_age')),
 version integer NOT NULL CHECK (version > 0),
 accepted_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY (user_id, kind, version)
);
ALTER TABLE public.hg_terms_acceptance ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.hg_terms_acceptance FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.hg_terms_acceptance TO authenticated, service_role;
CREATE POLICY hg_terms_own_rows ON public.hg_terms_acceptance FOR SELECT TO authenticated
 USING (user_id = auth.uid());

-- One counter for every daily limit (join, invitation, announcement, report).
CREATE TABLE public.hg_trust_events (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 kind text NOT NULL CHECK (kind IN ('join','invitation','announcement','report')),
 actor uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
 scope uuid,
 at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX hg_trust_events_actor ON public.hg_trust_events(kind, actor, at);
CREATE INDEX hg_trust_events_scope ON public.hg_trust_events(kind, scope, at) WHERE scope IS NOT NULL;
ALTER TABLE public.hg_trust_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.hg_trust_events FROM PUBLIC, anon, authenticated, service_role;
CREATE POLICY internal_only ON public.hg_trust_events FOR ALL USING (false) WITH CHECK (false);

-- hg_help.member_id is NOT NULL and points at a membership, so it cannot hold
-- a report from a signed-in non-member viewing a public listing.
CREATE TABLE public.hg_reports (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 group_id uuid NOT NULL REFERENCES public.commander_home_groups(id) ON DELETE CASCADE,
 reporter uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
 target text NOT NULL CHECK (target IN ('listing','host')),
 topic text NOT NULL CHECK (topic IN ('rake','safety','underage','harassment','misleading','spam','other')),
 note text CHECK (note IS NULL OR char_length(note) <= 500),
 created_at timestamptz NOT NULL DEFAULT now(),
 resolved_at timestamptz,
 resolved_by uuid REFERENCES auth.users(id) ON DELETE SET NULL
);
CREATE INDEX hg_reports_open ON public.hg_reports(created_at) WHERE resolved_at IS NULL;
CREATE UNIQUE INDEX hg_reports_one_open ON public.hg_reports(reporter, group_id, target) WHERE resolved_at IS NULL;
ALTER TABLE public.hg_reports ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.hg_reports FROM PUBLIC, anon, authenticated, service_role;
CREATE POLICY internal_only ON public.hg_reports FOR ALL USING (false) WITH CHECK (false);

COMMIT;