-- 20261220012922_an_earlier_settings_off_carries_into_the_bell_switch.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
-- @live-proof: NOT EXISTS (SELECT 1 FROM public.user_notification_preferences u CROSS JOIN public.fn_notification_legacy_pref_map() m LEFT JOIN public.notification_preferences np ON np.user_id = u.user_id WHERE to_jsonb(u) -> m.legacy_column = 'false'::jsonb AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = u.user_id) AND NOT public.fn_notification_pref_off(np.push_type_prefs -> m.pref_key))
--
-- WHAT THIS CHANGES, AND WHY:
--
-- A player who turned a kind of notification off on the old Settings page has
-- that choice in a user_notification_preferences column (daily_mission_reminders,
-- friend_activity, ...). The bell switch that 20261218015640 made the one
-- answer lives in notification_preferences.push_type_prefs, and
-- 20261218044832's trigger (ab_notification_legacy_prefs_follow) copies a
-- column into the switch only when the column CHANGES. Nobody copied the
-- columns that were already false before that trigger existed.
--
-- Measured 2026-12-20 01:20Z: 37 notification_preferences rows, none with a
-- switch saved, while 5 players held an older "off" in a column (Dan's KingFish
-- among them: daily_mission_reminders = false, the "Daily Missions" off from
-- 2026-12-17). Their bell kept showing what they had turned off; World Hub's
-- push gate still read the columns, so only the phone honoured it.
--
-- This copies every existing false column into its switches once, through the
-- same map the follow trigger uses (fn_notification_legacy_pref_map), and marks
-- the unread rows of those switches read, exactly as the follow trigger does
-- for a new off. A switch that is already off or snoozed is left as it is.
-- Players are only ever moved toward the choice they already made; nothing is
-- turned back on.

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $guard$
BEGIN
  IF to_regprocedure('public.fn_notification_legacy_pref_map()') IS NULL
     OR to_regprocedure('public.fn_notification_pref_off(jsonb,timestamp with time zone)') IS NULL
     OR to_regprocedure('public.fn_notification_type_pref_key(text)') IS NULL THEN
    RAISE EXCEPTION 'the bell switch functions from 20261218044832/20261218051241 are not installed';
  END IF;
END
$guard$;

CREATE TEMP TABLE _legacy_offs ON COMMIT DROP AS
SELECT u.user_id, array_agg(DISTINCT m.pref_key) AS keys
  FROM public.user_notification_preferences u
 CROSS JOIN public.fn_notification_legacy_pref_map() m
  LEFT JOIN public.notification_preferences np ON np.user_id = u.user_id
 WHERE to_jsonb(u) -> m.legacy_column = 'false'::jsonb
   AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = u.user_id)
   AND NOT public.fn_notification_pref_off(np.push_type_prefs -> m.pref_key)
 GROUP BY u.user_id;

-- The follow trigger skips its own work while this is on; this file writes the
-- switch directly and must not have it echoed back.
SELECT set_config('ca.notif_pref_sync', 'on', true);

INSERT INTO public.notification_preferences (user_id, push_type_prefs)
SELECT o.user_id, '{}'::jsonb FROM _legacy_offs o
ON CONFLICT (user_id) DO NOTHING;

UPDATE public.notification_preferences np
   SET push_type_prefs = COALESCE(np.push_type_prefs, '{}'::jsonb)
         || (SELECT jsonb_object_agg(k, false) FROM unnest(o.keys) k),
       updated_at = now()
  FROM _legacy_offs o
 WHERE np.user_id = o.user_id;

UPDATE public.notifications n
   SET read = true, is_read = true
  FROM _legacy_offs o
 WHERE n.user_id = o.user_id
   AND n.read = false
   AND public.fn_notification_type_pref_key(n.type) = ANY (o.keys);

DO $assert$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM public.user_notification_preferences u
     CROSS JOIN public.fn_notification_legacy_pref_map() m
      LEFT JOIN public.notification_preferences np ON np.user_id = u.user_id
     WHERE to_jsonb(u) -> m.legacy_column = 'false'::jsonb
       AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = u.user_id)
       AND NOT public.fn_notification_pref_off(np.push_type_prefs -> m.pref_key)
  ) THEN
    RAISE EXCEPTION 'post-apply assertion failed: an older Settings off is still not a bell switch';
  END IF;
END
$assert$;

COMMIT;
