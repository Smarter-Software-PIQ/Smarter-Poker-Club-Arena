-- 20261222011757_home_game_saved_searches_schema
-- @live-proof: to_regclass('public.hg_saved_searches') IS NOT NULL
-- @live-proof: EXISTS (SELECT 1 FROM public.hg_feature_switches WHERE key = 'saved_search_alerts' AND enabled)
-- @live-proof: (SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid = 'public.hg_saved_searches'::regclass)
--
-- TIER:         2
-- AUTHOR:       Home Games (saved search alerts).
-- AFFECTS:      new relation public.hg_saved_searches; public.hg_feature_switches
--               gains the key saved_search_alerts (one row, on). No live
--               relation is touched.
-- NEXT:         the functions file that follows this one
--               (home_game_saved_search_alerts).
-- IRREVERSIBLE: no.
--
-- WHY: in Poker Near Me, Home Games, a signed-in player can save a search.
-- The searches lived only in that browser's device storage, so no server
-- process could know they existed, they did not follow the player to another
-- device, and the original ask ("Notify me whenever a matching home game has an
-- opening") could never be met: the page only showed "N New Or Updated Matches"
-- when the player came back and reopened it.
--
-- HOW:
--  * public.hg_saved_searches holds at most eight searches per account (the
--    limit is enforced by the functions file, which serializes on the account).
--    One row is the name, the same value the screen already validates (search
--    text, sort, the four directory filters and the night filter choices), the
--    match fingerprints the player has seen or been told about, and whether the
--    player opted in to alerts.
--    baselined is false until the first alert check after an opt-in (or after
--    the search changes) has recorded what already matches, so turning alerts
--    on never announces games the player was just looking at.
--  * Location privacy. A search never stores where the player is, with one
--    exception the player opts in to: a radius search with alerts on keeps a
--    COARSE point. near_lat and near_lng are numeric with two decimals, so the
--    column type itself cannot hold anything finer than about a mile, and a
--    CHECK refuses any point on a search whose alerts are off. Turning alerts
--    off or removing the search deletes it.
--  * Account deletion: user_id references auth.users ON DELETE CASCADE, so a
--    saved search never blocks deleting an account and none outlives it. claim
--    is a random token of the alert sweep, not an account.
--  * The relation is private to the definer functions of the next file: RLS
--    on, a deny-all policy, and no grant to any role.
--  * saved_search_alerts joins the staff switches, on by default. Paused means
--    the sweep claims nothing and no alert is created or pushed; saving and
--    opening searches still works.
-- periodic-work: none added (the sweep rides the existing minute push dispatcher).
--
-- ROLLBACK (copy into a new migration): DROP TABLE public.hg_saved_searches;
-- DELETE FROM public.hg_feature_switches WHERE key = 'saved_search_alerts';
-- then restore the key CHECK to its previous six keys.

BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='10s';

DO $pre$
DECLARE def text;
BEGIN
  IF to_regclass('public.hg_feature_switches') IS NULL THEN
    RAISE EXCEPTION 'pre-flight failed: apply 20261218015901_home_game_feature_switches_schema first';
  END IF;
  IF to_regclass('public.hg_saved_searches') IS NOT NULL THEN
    RAISE EXCEPTION 'pre-flight failed: public.hg_saved_searches already exists';
  END IF;
  -- The key list this file widens is the one read from production on
  -- 2026-12-22: exactly these six keys. Anything else means another release
  -- changed it first, and this file would silently drop that key.
  SELECT pg_get_constraintdef(c.oid) INTO def FROM pg_catalog.pg_constraint c
   WHERE c.conrelid = 'public.hg_feature_switches'::regclass AND c.conname = 'hg_feature_switches_key_check';
  IF def IS NULL
     OR (SELECT count(*) FROM regexp_matches(def, '''[a-z_]+''', 'g')) <> 6
     OR NOT (def LIKE '%''fill_my_game''%' AND def LIKE '%''open_seats_nearby''%' AND def LIKE '%''stream_the_room''%'
       AND def LIKE '%''alert_email_fallback''%' AND def LIKE '%''new_groups''%' AND def LIKE '%''joins''%') THEN
    RAISE EXCEPTION 'pre-flight failed: the feature switch key list drifted: %', def;
  END IF;
END $pre$;

CREATE TABLE public.hg_saved_searches (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
 name text NOT NULL CHECK (length(name) BETWEEN 1 AND 40 AND name = btrim(name)),
 value jsonb NOT NULL CHECK (jsonb_typeof(value) = 'object' AND octet_length(value::text) <= 4000),
 seen text[] NOT NULL DEFAULT '{}' CHECK (cardinality(seen) <= 500),
 alerts boolean NOT NULL DEFAULT false,
 baselined boolean NOT NULL DEFAULT false,
 near_lat numeric(5,2) CHECK (near_lat BETWEEN -90 AND 90),
 near_lng numeric(6,2) CHECK (near_lng BETWEEN -180 AND 180),
 checked_at timestamptz,
 claim uuid,
 alerted_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE (user_id, name),
 CONSTRAINT hg_saved_searches_point_is_whole CHECK ((near_lat IS NULL) = (near_lng IS NULL)),
 CONSTRAINT hg_saved_searches_point_needs_alerts CHECK (alerts OR near_lat IS NULL)
);
-- The sweep reads the searches that are due, oldest check first.
CREATE INDEX hg_saved_searches_due ON public.hg_saved_searches (checked_at NULLS FIRST, id) WHERE alerts;
ALTER TABLE public.hg_saved_searches ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.hg_saved_searches FROM PUBLIC, anon, authenticated, service_role;
CREATE POLICY internal_only ON public.hg_saved_searches FOR ALL USING (false) WITH CHECK (false);

-- One more switch: pause saved search alerts.
ALTER TABLE public.hg_feature_switches DROP CONSTRAINT hg_feature_switches_key_check;
ALTER TABLE public.hg_feature_switches ADD CONSTRAINT hg_feature_switches_key_check
  CHECK (key IN ('fill_my_game','open_seats_nearby','stream_the_room','alert_email_fallback','new_groups','joins','saved_search_alerts')) NOT VALID;
ALTER TABLE public.hg_feature_switches VALIDATE CONSTRAINT hg_feature_switches_key_check;
INSERT INTO public.hg_feature_switches (key) VALUES ('saved_search_alerts') ON CONFLICT (key) DO NOTHING;

DO $post$
BEGIN
  IF has_table_privilege('authenticated', 'public.hg_saved_searches', 'SELECT')
     OR has_table_privilege('anon', 'public.hg_saved_searches', 'SELECT')
     OR has_table_privilege('service_role', 'public.hg_saved_searches', 'SELECT')
     OR NOT (SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid = 'public.hg_saved_searches'::regclass)
     OR NOT EXISTS (SELECT 1 FROM public.hg_feature_switches WHERE key = 'saved_search_alerts' AND enabled)
     OR (SELECT count(*) FROM public.hg_feature_switches) < 7 THEN
    RAISE EXCEPTION 'post-check failed: saved search storage or its switch';
  END IF;
END $post$;

COMMIT;
