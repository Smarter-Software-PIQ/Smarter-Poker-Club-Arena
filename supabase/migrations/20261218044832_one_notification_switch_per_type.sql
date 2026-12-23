-- 20261218044832_one_notification_switch_per_type.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
-- @live-proof: EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgname = 'ab_notification_legacy_prefs_follow' AND tgrelid = 'public.user_notification_preferences'::regclass AND NOT tgisinternal) AND public.fn_notification_legacy_pref_column('daily_challenge') = 'daily_mission_reminders' AND md5(pg_get_functiondef('public.set_push_type_pref(text,boolean,uuid)'::regprocedure)) = 'fbb9bae85037f3a362acf884c0127e63'
--
-- WHAT THIS CHANGES, AND WHY:
--
-- Dan, 2026-12-17, after turning Daily Missions off: a type you turn off must
-- stop arriving. 20261218015640 made the bell's switch
-- (notification_preferences.push_type_prefs, written by set_push_type_pref)
-- govern delivery. But a second, older set of switches still exists:
-- user_notification_preferences (daily_mission_reminders, club_updates,
-- friend_activity and the rest). Four screens write it directly (World Hub
-- Settings, the World Hub feed, Club Arena Settings, the daily-missions
-- service), the daily-missions producer reads it, and World Hub's push gate
-- reads it. So the same category could read "off" in Settings and "on" in the
-- bell, and the two answered different questions.
--
-- ONE SWITCH. From now on the two stores move together, whichever screen is
-- used, enforced in the database so no client can forget:
--   * set_push_type_pref (the bell) now writes the legacy column too. Turning
--     a type ON sets its column true (the push-types route already did this in
--     JavaScript; now every caller gets it). Turning a type OFF sets its column
--     false only when EVERY type that column covers is off (diamond_rewards
--     covers both Diamonds Received and Bonuses), so turning one off never
--     silently turns another off.
--   * ab_notification_legacy_prefs_follow, an AFTER UPDATE trigger on
--     user_notification_preferences, carries an explicit change of a legacy
--     column into push_type_prefs for every type it covers (false sets them
--     off and marks their unread rows read, true turns them back on).
--
-- WHY NOT A BACKFILL OF TODAY'S VALUES. Several legacy columns DEFAULT TO
-- FALSE (friend_activity, daily_mission_reminders, home_game_review_prompts),
-- so a stored false usually means "never touched", not "turned off". Copying
-- them would switch friend requests off in the bell for players who never
-- chose that. Only explicit changes from now on are carried across. A row is
-- never created in user_notification_preferences by this file: a missing row
-- means "everything allowed" to the World Hub gate, and a row with defaults
-- would block friend activity pushes.
--
-- Map: World Hub src/lib/push/push-prefs.js LEGACY_PREF_COLUMN (plus
-- daily_challenges, which its gate also reads for daily_challenge).

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $guard$
BEGIN
  IF md5(pg_get_functiondef('public.set_push_type_pref(text,boolean,uuid)'::regprocedure))
      IS DISTINCT FROM '92b6cfd08b3b9bf455bebd72cc04977d' THEN
    RAISE EXCEPTION 'set_push_type_pref changed since 20261218015640; re-review required';
  END IF;
END
$guard$;

CREATE OR REPLACE FUNCTION public.fn_notification_legacy_pref_map()
RETURNS TABLE (pref_key text, legacy_column text)
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = pg_catalog
AS $body$
  SELECT m.pref_key, m.legacy_column
  FROM (VALUES
      ('new_message', 'messenger_alerts'),
      ('incoming_call', 'messenger_alerts'),
      ('missed_call', 'messenger_alerts'),
      ('friend_request', 'friend_activity'),
      ('friend_accept', 'friend_activity'),
      ('new_follow', 'friend_activity'),
      ('mention', 'social_mentions'),
      ('like', 'home_game_post_likes'),
      ('comment', 'home_game_post_comments'),
      ('live', 'live_notifications'),
      ('live_invite', 'live_notifications'),
      ('live_gift', 'live_notifications'),
      ('home_game_new', 'home_game_new_game_posted'),
      ('home_game_rsvp', 'home_game_rsvp_confirmations'),
      ('home_game_reminder', 'home_game_reminders'),
      ('home_game_cancelled', 'home_game_cancellations'),
      ('home_group_announcement', 'home_game_announcements'),
      ('home_group_request', 'home_game_host_requests'),
      ('tournament_starting', 'tournament_reminders'),
      ('late_reg_closing', 'tournament_reminders'),
      ('venue_alert', 'venue_alerts'),
      ('club_announcement', 'club_updates'),
      ('diamond_received', 'diamond_rewards'),
      ('bonus', 'diamond_rewards'),
      ('daily_challenge', 'daily_mission_reminders'),
      ('daily_challenge', 'daily_challenges')
  ) AS m(pref_key, legacy_column)
$body$;

CREATE OR REPLACE FUNCTION public.fn_notification_legacy_pref_column(p_key text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = pg_catalog, public
AS $body$
  SELECT m.legacy_column FROM public.fn_notification_legacy_pref_map() m
  WHERE m.pref_key = p_key AND m.legacy_column <> 'daily_challenges'
$body$;

COMMENT ON FUNCTION public.fn_notification_legacy_pref_map() IS
  'Which user_notification_preferences column follows each notification switch key. Mirrors World Hub src/lib/push/push-prefs.js LEGACY_PREF_COLUMN.';

CREATE OR REPLACE FUNCTION public.set_push_type_pref(
  p_key text,
  p_enabled boolean,
  p_user_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $fn$
DECLARE
  v_uid  uuid := auth.uid();
  v_next jsonb;
  v_col  text;
BEGIN
  IF v_uid IS NULL THEN
    v_uid := p_user_id;  -- trusted server context only (see 20260819225624)
  END IF;

  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '28000';
  END IF;
  IF p_key IS NULL OR length(p_key) = 0 OR length(p_key) > 64 THEN
    RAISE EXCEPTION 'Invalid preference key';
  END IF;

  INSERT INTO public.notification_preferences (user_id, push_type_prefs)
  VALUES (v_uid, CASE WHEN p_enabled THEN '{}'::jsonb
                      ELSE jsonb_build_object(p_key, false) END)
  ON CONFLICT (user_id) DO UPDATE
    SET push_type_prefs = CASE
          -- DEFAULT-ON model: enabling DELETES the key rather than storing true,
          -- so a type added to the catalog later is on for everyone.
          WHEN p_enabled THEN COALESCE(public.notification_preferences.push_type_prefs, '{}'::jsonb) - p_key
          ELSE COALESCE(public.notification_preferences.push_type_prefs, '{}'::jsonb)
               || jsonb_build_object(p_key, false)
        END,
        updated_at = now()
  RETURNING push_type_prefs INTO v_next;

  IF NOT p_enabled THEN
    UPDATE public.notifications n
       SET read = true, is_read = true
     WHERE n.user_id = v_uid
       AND n.read = false
       AND public.fn_notification_type_pref_key(n.type) = p_key;
  END IF;

  -- One switch: the legacy column(s) follow (20261218044832). The trigger on
  -- user_notification_preferences is told this write is ours, so it does not
  -- echo it back into push_type_prefs.
  PERFORM set_config('ca.notif_pref_sync', 'on', true);
  FOR v_col IN
    SELECT m.legacy_column FROM public.fn_notification_legacy_pref_map() m WHERE m.pref_key = p_key
  LOOP
    IF p_enabled THEN
      EXECUTE format('UPDATE public.user_notification_preferences SET %I = true, updated_at = now() WHERE user_id = $1 AND %I IS DISTINCT FROM true', v_col, v_col)
        USING v_uid;
    ELSIF NOT EXISTS (
      SELECT 1 FROM public.fn_notification_legacy_pref_map() o
      WHERE o.legacy_column = v_col
        AND v_next -> o.pref_key IS DISTINCT FROM 'false'::jsonb
    ) THEN
      EXECUTE format('UPDATE public.user_notification_preferences SET %I = false, updated_at = now() WHERE user_id = $1 AND %I IS DISTINCT FROM false', v_col, v_col)
        USING v_uid;
    END IF;
  END LOOP;
  PERFORM set_config('ca.notif_pref_sync', 'off', true);

  RETURN v_next;
END;
$fn$;

REVOKE ALL ON FUNCTION public.set_push_type_pref(text, boolean, uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.set_push_type_pref(text, boolean, uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_notification_legacy_prefs_follow()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $body$
DECLARE
  v_old jsonb := to_jsonb(OLD);
  v_new jsonb := to_jsonb(NEW);
  v_off text[] := ARRAY[]::text[];
  v_on  text[] := ARRAY[]::text[];
BEGIN
  IF current_setting('ca.notif_pref_sync', true) = 'on' THEN
    RETURN NULL;  -- set_push_type_pref wrote this; it already updated the switch
  END IF;

  SELECT COALESCE(array_agg(DISTINCT m.pref_key) FILTER (WHERE v_new -> m.legacy_column = 'false'::jsonb), ARRAY[]::text[]),
         COALESCE(array_agg(DISTINCT m.pref_key) FILTER (WHERE v_new -> m.legacy_column = 'true'::jsonb), ARRAY[]::text[])
    INTO v_off, v_on
    FROM public.fn_notification_legacy_pref_map() m
   WHERE v_old -> m.legacy_column IS DISTINCT FROM v_new -> m.legacy_column;

  IF cardinality(v_off) = 0 AND cardinality(v_on) = 0 THEN
    RETURN NULL;
  END IF;

  INSERT INTO public.notification_preferences (user_id, push_type_prefs)
  SELECT NEW.user_id, '{}'::jsonb
  WHERE EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = NEW.user_id)
  ON CONFLICT (user_id) DO NOTHING;

  UPDATE public.notification_preferences np
     SET push_type_prefs = (COALESCE(np.push_type_prefs, '{}'::jsonb) - v_on)
           || COALESCE((SELECT jsonb_object_agg(k, false) FROM unnest(v_off) k), '{}'::jsonb),
         updated_at = now()
   WHERE np.user_id = NEW.user_id;

  IF cardinality(v_off) > 0 THEN
    UPDATE public.notifications n
       SET read = true, is_read = true
     WHERE n.user_id = NEW.user_id
       AND n.read = false
       AND public.fn_notification_type_pref_key(n.type) = ANY (v_off);
  END IF;
  RETURN NULL;
END
$body$;

REVOKE ALL ON FUNCTION public.fn_notification_legacy_prefs_follow() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS ab_notification_legacy_prefs_follow ON public.user_notification_preferences;
CREATE TRIGGER ab_notification_legacy_prefs_follow
  AFTER UPDATE ON public.user_notification_preferences
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_notification_legacy_prefs_follow();

-- @probe-for: public.set_push_type_pref
DO $probe$
DECLARE
  v_uid uuid;
BEGIN
  SELECT u.user_id INTO v_uid
    FROM public.user_notification_preferences u
    JOIN public.profiles p ON p.id = u.user_id
   ORDER BY u.user_id LIMIT 1;
  IF v_uid IS NOT NULL THEN
    UPDATE public.user_notification_preferences SET club_updates = true WHERE user_id = v_uid;
    PERFORM public.set_push_type_pref('club_announcement', false, v_uid);
    IF (SELECT club_updates FROM public.user_notification_preferences WHERE user_id = v_uid) IS DISTINCT FROM false THEN
      RAISE EXCEPTION 'the bell switch did not carry to club_updates' USING ERRCODE = 'P0001', HINT = 'not the sentinel';
    END IF;
    UPDATE public.user_notification_preferences SET club_updates = true WHERE user_id = v_uid;
    IF (SELECT push_type_prefs -> 'club_announcement' FROM public.notification_preferences WHERE user_id = v_uid) IS NOT NULL THEN
      RAISE EXCEPTION 'club_updates turned on did not turn the bell switch on' USING ERRCODE = 'P0001', HINT = 'not the sentinel';
    END IF;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $assert$
BEGIN
  IF public.fn_notification_legacy_pref_column('bonus') IS DISTINCT FROM 'diamond_rewards'
    OR public.fn_notification_legacy_pref_column('daily_challenge') IS DISTINCT FROM 'daily_mission_reminders'
    OR public.fn_notification_legacy_pref_column('cashier') IS NOT NULL THEN
    RAISE EXCEPTION 'post-apply assertion failed: legacy preference map';
  END IF;
END
$assert$;

COMMIT;
