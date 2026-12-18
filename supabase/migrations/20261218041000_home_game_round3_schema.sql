-- @live-proof: to_regclass('public.hg_address_views') IS NOT NULL AND to_regclass('public.hg_game_feedback') IS NOT NULL AND to_regclass('public.hg_safety_alerts') IS NOT NULL AND to_regclass('public.hg_age_flags') IS NOT NULL
-- @live-proof: (SELECT count(*) FROM public.hg_feature_switches WHERE key IN ('new_groups','joins')) = 2
--
-- TIER:    3
-- AFFECTS: new tables hg_address_views, hg_game_feedback, hg_safety_alerts,
--          hg_age_flags; hg_feature_switches gains the keys new_groups and
--          joins; hg_trust_events accepts the kinds safety, feedback and
--          age_flag.
-- NEEDS:   20261218015901_home_game_feature_switches_schema (hg_feature_switches).
--
-- WHAT WAS WRONG: before strangers join games at people's homes, nothing
-- recorded who saw a game's address, players could not rate a host or a host
-- a player, a player at a game had no urgent way to raise a safety problem,
-- a host could not flag someone who looked underage, and staff could not
-- pause new groups or new join requests without a release.
--
-- WHAT THIS CHANGES: the four tables below, each private to the definer
-- functions of 20261218041100 (RLS on, no browser grant). The two new feature
-- switch rows start on. The constraints are added NOT VALID and validated
-- separately, so neither scan holds the write lock.
-- periodic-work: none (hg_address_views is swept by hg_expire_old_rows).
--
-- UNDO: drop the four tables, delete the two switch rows and restore both
-- CHECK constraints to their previous lists.

BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='30s';

DO $pre$
BEGIN
  IF to_regclass('public.hg_feature_switches') IS NULL THEN
    RAISE EXCEPTION 'pre-flight failed: apply 20261218015901_home_game_feature_switches_schema first';
  END IF;
END $pre$;

-- Two more switches: pause new groups, pause new join requests.
ALTER TABLE public.hg_feature_switches DROP CONSTRAINT hg_feature_switches_key_check;
ALTER TABLE public.hg_feature_switches ADD CONSTRAINT hg_feature_switches_key_check
  CHECK (key IN ('fill_my_game','open_seats_nearby','stream_the_room','alert_email_fallback','new_groups','joins')) NOT VALID;
ALTER TABLE public.hg_feature_switches VALIDATE CONSTRAINT hg_feature_switches_key_check;
INSERT INTO public.hg_feature_switches (key) VALUES ('new_groups'), ('joins') ON CONFLICT (key) DO NOTHING;

-- Daily allowances for the new actions.
ALTER TABLE public.hg_trust_events DROP CONSTRAINT hg_trust_events_kind_check;
ALTER TABLE public.hg_trust_events ADD CONSTRAINT hg_trust_events_kind_check
  CHECK (kind IN ('join','invitation','announcement','report','safety','feedback','age_flag')) NOT VALID;
ALTER TABLE public.hg_trust_events VALIDATE CONSTRAINT hg_trust_events_kind_check;

-- Who saw a game's address or arrival details, once per viewer per day.
CREATE TABLE public.hg_address_views (
 game_id uuid NOT NULL REFERENCES public.commander_home_games(id) ON DELETE CASCADE,
 viewer uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
 day date NOT NULL DEFAULT current_date,
 source text NOT NULL CHECK (source IN ('planner','event','calendar','route')),
 viewed_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY (game_id, viewer, day)
);
CREATE INDEX hg_address_views_viewer ON public.hg_address_views (viewer);
CREATE INDEX hg_address_views_viewed_at ON public.hg_address_views (viewed_at);

-- One thumbs up or down per pair per finished game.
CREATE TABLE public.hg_game_feedback (
 game_id uuid NOT NULL REFERENCES public.commander_home_games(id) ON DELETE CASCADE,
 from_user uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
 to_user uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
 up boolean NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY (game_id, from_user, to_user),
 CHECK (from_user <> to_user)
);
CREATE INDEX hg_game_feedback_from_user ON public.hg_game_feedback (from_user);
CREATE INDEX hg_game_feedback_to_user ON public.hg_game_feedback (to_user);

-- A player's urgent report from a game night.
CREATE TABLE public.hg_safety_alerts (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 game_id uuid NOT NULL REFERENCES public.commander_home_games(id) ON DELETE CASCADE,
 user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
 kind text NOT NULL CHECK (kind IN ('unsafe','emergency','other')),
 note text CHECK (note IS NULL OR length(note) <= 500),
 alert_event_id bigint,
 created_at timestamptz NOT NULL DEFAULT now(),
 resolved_at timestamptz,
 resolved_by uuid REFERENCES auth.users(id) ON DELETE SET NULL
);
CREATE INDEX hg_safety_alerts_game_id ON public.hg_safety_alerts (game_id);
CREATE INDEX hg_safety_alerts_user_id ON public.hg_safety_alerts (user_id);
CREATE INDEX hg_safety_alerts_resolved_by ON public.hg_safety_alerts (resolved_by);

-- A host's report that a player looked underage, until staff review it.
CREATE TABLE public.hg_age_flags (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
 group_id uuid NOT NULL REFERENCES public.commander_home_groups(id) ON DELETE CASCADE,
 flagged_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
 note text CHECK (note IS NULL OR length(note) <= 500),
 alert_event_id bigint,
 created_at timestamptz NOT NULL DEFAULT now(),
 reviewed_at timestamptz,
 reviewed_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
 outcome text CHECK (outcome IS NULL OR outcome IN ('cleared','confirmed')),
 CHECK ((reviewed_at IS NULL) = (outcome IS NULL))
);
CREATE INDEX hg_age_flags_user_id ON public.hg_age_flags (user_id);
CREATE INDEX hg_age_flags_group_id ON public.hg_age_flags (group_id);
CREATE INDEX hg_age_flags_flagged_by ON public.hg_age_flags (flagged_by);
CREATE INDEX hg_age_flags_reviewed_by ON public.hg_age_flags (reviewed_by);
CREATE UNIQUE INDEX hg_age_flags_one_open ON public.hg_age_flags (user_id, group_id) WHERE reviewed_at IS NULL;

ALTER TABLE public.hg_address_views ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hg_game_feedback ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hg_safety_alerts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hg_age_flags ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.hg_address_views FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.hg_game_feedback FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.hg_safety_alerts FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.hg_age_flags FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.hg_address_views TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.hg_game_feedback TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.hg_safety_alerts TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.hg_age_flags TO service_role;

COMMIT;
