-- 20261218051241_notification_snooze_phone_switch_and_ops_alert_switches.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
-- @live-proof: EXISTS (SELECT 1 FROM pg_catalog.pg_proc WHERE oid = 'public.set_notification_snooze(text,timestamptz,uuid)'::regprocedure) AND public.fn_notification_row_pref_key('system', '{"source":"owner-real-alert","kind":"hand_delay"}'::jsonb) = 'ops_hand_delay' AND md5(pg_get_functiondef('public.set_push_type_pref(text,boolean,uuid)'::regprocedure)) = '3d78d3657458603293b3c4e11b100ee1'
--
-- WHAT THIS CHANGES, AND WHY:
--
-- Dan, 2026-12-17, asked for these on top of "a type you turn off stops
-- arriving" (20261218015640, 20261218044832):
--
-- 1. OPERATIONS ALERT SWITCHES. Owner operations alerts ("Unintended Delay
--    Between Hands", "Merged Migration Not Installed") are type 'system' with
--    data.source = 'owner-real-alert' and data.kind (hand_delay, migrations,
--    ...). Turning "System And Security" off would also drop sign-in security
--    notices, so each alert kind gets its own switch: key 'ops_' || kind.
--    fn_notification_row_pref_key gives a row's key (the ops key when it is an
--    owner alert, otherwise fn_notification_type_pref_key(type)).
-- 2. SNOOZE. push_type_prefs[key] may hold a timestamp string: the type is off
--    until then, then on again by itself with nothing to clean up
--    (set_notification_snooze, at most 30 days ahead). Turning the type on or
--    off with set_push_type_pref replaces a snooze.
-- 3. PHONE OR BELL. push_type_prefs['phone:' || key] = false turns only the
--    phone push off and keeps the notification in the bell
--    (set_notification_phone_pref). The bell trigger ignores phone keys; the
--    push gate (World Hub src/lib/push/push-gate.js) reads them.
--
-- fn_notification_pref_off is the one answer to "is this value off now":
-- false, or a snooze that has not ended. The bell trigger, the switch stats and
-- the setters all use it. A malformed string is never off (fail open to
-- delivery, never to silence).
--
-- 4. WHICH SWITCHES PLAYERS USE. fn_notification_switch_stats() counts, per
--    key, how many players have it off, snoozed and phone-off, for the
--    operator view; service_role only.

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $guard$
BEGIN
  IF md5(pg_get_functiondef('public.set_push_type_pref(text,boolean,uuid)'::regprocedure))
      IS DISTINCT FROM 'fbb9bae85037f3a362acf884c0127e63' THEN
    RAISE EXCEPTION 'set_push_type_pref changed since 20261218044832; re-review required';
  END IF;
END
$guard$;

-- 5. Nine World Hub types the map lacked (home-game and trivia-challenge
--    kinds; World Hub src/lib/push/push-prefs.js), so their switches govern
--    them here too. Mirrors src/lib/notificationTypeMute.ts.
CREATE OR REPLACE FUNCTION public.fn_notification_type_pref_key(p_type text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = pg_catalog
AS $body$
  SELECT m.pref_key
  FROM (VALUES
      ('new_message', 'new_message'),
      ('incoming_call', 'incoming_call'),
      ('missed_call', 'missed_call'),
      ('friend_request', 'friend_request'),
      ('friend_accept', 'friend_accept'),
      ('new_follow', 'new_follow'),
      ('like', 'like'),
      ('comment', 'comment'),
      ('mention', 'mention'),
      ('live', 'live'),
      ('live_invite', 'live_invite'),
      ('live_gift', 'live_gift'),
      ('video_library_upload', 'video_library_upload'),
      ('home_game_new', 'home_game_new'),
      ('home_game_rsvp', 'home_game_rsvp'),
      ('home_game_reminder', 'home_game_reminder'),
      ('home_game_cancelled', 'home_game_cancelled'),
      ('home_group_announcement', 'home_group_announcement'),
      ('home_group_friend_joined', 'home_group_friend_joined'),
      ('home_group_request', 'home_group_request'),
      ('club_announcement', 'club_announcement'),
      ('table_invite', 'table_invite'),
      ('seat_open', 'seat_open'),
      ('tournament_starting', 'tournament_starting'),
      ('nightly_invites', 'nightly_invites'),
      ('trivia_challenges', 'trivia_challenges'),
      ('late_reg_closing', 'late_reg_closing'),
      ('venue_alert', 'venue_alert'),
      ('personal_assistant_audit_complete', 'personal_assistant_audit_complete'),
      ('personal_assistant_review_due', 'personal_assistant_review_due'),
      ('personal_assistant_weekly_digest', 'personal_assistant_weekly_digest'),
      ('diamond_received', 'diamond_received'),
      ('bonus', 'bonus'),
      ('achievement', 'achievement'),
      ('daily_challenge', 'daily_challenge'),
      ('academy_reminder', 'academy_reminder'),
      ('vip', 'vip'),
      ('venue_claim', 'venue_claim'),
      ('system', 'system'),
      ('cashier', 'cashier'),
      ('home_game_late', 'home_game_rsvp'),
      ('home_game_live', 'live'),
      ('home_game_new_followed', 'home_game_new'),
      ('home_game_seat', 'home_game_rsvp'),
      ('home_game_table', 'home_group_announcement'),
      ('home_game_waitlist_promoted', 'home_game_rsvp'),
      ('trivia_challenge_accepted', 'trivia_challenges'),
      ('trivia_challenge_received', 'trivia_challenges'),
      ('message', 'new_message'),
      ('dm', 'new_message'),
      ('messenger_message', 'new_message'),
      ('call_incoming', 'incoming_call'),
      ('call_missed', 'missed_call'),
      ('friend_accepted', 'friend_accept'),
      ('follow', 'new_follow'),
      ('follow_request', 'new_follow'),
      ('page_like', 'like'),
      ('post_like', 'like'),
      ('home_post_like', 'like'),
      ('page_comment', 'comment'),
      ('post_comment', 'comment'),
      ('reply', 'comment'),
      ('home_post_comment', 'comment'),
      ('page_mention', 'mention'),
      ('tag', 'mention'),
      ('reel_like', 'like'),
      ('reel_comment', 'comment'),
      ('live_started', 'live'),
      ('going_live', 'live'),
      ('home_game_rsvp_confirmed', 'home_game_rsvp'),
      ('home_game_new_follower', 'home_group_friend_joined'),
      ('home_game_host_broadcast', 'home_group_announcement'),
      ('home_group_announcement_followed', 'home_group_announcement'),
      ('home_group_approved', 'home_group_request'),
      ('home_group_pending_request', 'home_group_request'),
      ('home_group_banned', 'home_group_request'),
      ('home_group_hidden', 'home_group_request'),
      ('home_group_stale_warning', 'home_group_request'),
      ('home_badges_earned', 'achievement'),
      ('venue_claim_approved', 'venue_claim'),
      ('vip_lapse', 'vip'),
      ('vip_stipend', 'vip'),
      ('page_completion_nudge', 'system'),
      ('welcome_back_chips', 'bonus'),
      ('promo_play_through', 'bonus'),
      ('welcome_back_club_nudge', 'bonus'),
      ('welcome_back_play_nudge', 'bonus'),
      ('ticket_received', 'bonus'),
      ('ticket_cancelled', 'bonus'),
      ('late_reg', 'late_reg_closing'),
      ('game_threshold', 'venue_alert'),
      ('geofence_alert', 'venue_alert'),
      ('pnm_follow_update', 'venue_alert'),
      ('page_update', 'venue_alert'),
      ('waitlist_seat_open', 'seat_open'),
      ('waitlist_offer_expired', 'seat_open'),
      ('waitlist_ready', 'seat_open'),
      ('seat_available', 'seat_open'),
      ('cashout_request', 'cashier'),
      ('cashout_request_escrow', 'cashier'),
      ('cashout_overdue', 'cashier'),
      ('cashout_prebreach_warning', 'cashier'),
      ('cashout_approved', 'cashier'),
      ('cashout_cancelled', 'cashier'),
      ('cashout_denied', 'cashier'),
      ('cashout_expired_refund', 'cashier'),
      ('credit_request', 'cashier'),
      ('credit_approved', 'cashier'),
      ('credit_denied', 'cashier'),
      ('credit_cancelled', 'cashier'),
      ('settlement_dispute_filed', 'cashier'),
      ('dispute_resolved', 'cashier'),
      ('accounting_invoice', 'cashier'),
      ('weekly_rakeback_credit', 'cashier'),
      ('agent_weekly_statement', 'cashier'),
      ('invoice_reminder', 'cashier'),
      ('diamond_spin_settlement', 'cashier'),
      ('diamond_spin_owner_credit', 'cashier'),
      ('chip_request', 'cashier'),
      ('notice_board_mention', 'club_announcement'),
      ('notice_board_reply', 'club_announcement'),
      ('club_invite_joined', 'club_announcement'),
      ('club_join_request', 'club_announcement'),
      ('club_member_left', 'club_announcement'),
      ('club_role_changed', 'club_announcement'),
      ('member_joined', 'club_announcement'),
      ('club_security', 'system'),
      ('tournament_blinding_off', 'tournament_starting'),
      ('tournament_resumed', 'tournament_starting'),
      ('tournament_cash', 'tournament_starting'),
      ('tournament_reminder_15m', 'tournament_starting'),
      ('tournament_reminder_2m', 'tournament_starting'),
      ('trivia_nightly_reminder', 'tournament_starting'),
      ('trivia_round_open', 'tournament_starting'),
      ('trivia_nightly_invite', 'nightly_invites'),
      ('bankroll_challenge_ended', 'daily_challenge'),
      ('rakeback_received', 'cashier'),
      ('settlement', 'cashier'),
      ('financial_attestation', 'cashier'),
      ('accounting_invoice_detail', 'cashier'),
      ('financial_digest', 'cashier'),
      ('club_monthly_pnl', 'cashier'),
      ('financial_incident', 'cashier'),
      ('weekly_payout_report', 'cashier'),
      ('union_statements_issued', 'cashier'),
      ('weekly_horse_promo_report', 'cashier'),
      ('weekly_settlement_summary', 'cashier'),
      ('club_invite_signup', 'club_announcement'),
      ('club_invite_verified', 'club_announcement'),
      ('weekly_wire_published', 'system'),
      ('monthly_magazine_published', 'system'),
      -- Types main named on 2026-12-18 (#13733, #13752); the client map lists them,
      -- so the bell switch governs them here too.
      ('engine_break_failed', 'system'),
      ('engine_break_recovered', 'system'),
      ('estate_digest', 'system'),
      ('financial_incident_resolved', 'cashier'),
      ('guarantee_bank_short', 'cashier'),
      ('guarantee_bank_recovered', 'cashier'),
      ('accounting_correction', 'cashier'),
      ('cashier_cashout', 'cashier'),
      ('cashout_requested', 'cashier'),
      ('credit_limit_change', 'cashier'),
      ('commission_claimed', 'cashier'),
      ('union_invoice', 'cashier'),
      ('union_invoice_disputed', 'cashier'),
      ('relaunch_chips_landed', 'bonus'),
      ('announcement_chips_landed', 'bonus'),
      ('vip_renewal_chips', 'vip'),
      ('bankroll_challenge_completed', 'daily_challenge'),
      ('club_ownership_transferred', 'club_announcement'),
      ('player_announcement', 'club_announcement'),
      ('home_game_digest', 'home_group_announcement'),
      ('venue_claim_rejected', 'venue_claim'),
      ('your_turn', 'seat_open'),
      ('your_turn_reminder', 'seat_open'),
      ('time_bank_active', 'seat_open'),
      ('hand_won', 'achievement'),
      ('hand_of_the_day', 'achievement'),
      ('ban_appeal_approved', 'system'),
      ('ban_appeal_denied', 'system'),
      ('moderation_action', 'system'),
      ('moderation_auto_hide', 'system'),
      ('daily_login', 'bonus'),
      ('streak_reward', 'achievement'),
      ('trivia_entry', 'tournament_starting'),
      ('home_group_ownership_transferred', 'home_group_announcement'),
      ('home_invite_redeemed', 'home_group_friend_joined')
  ) AS m(notification_type, pref_key)
  WHERE m.notification_type = btrim(p_type)
$body$;

CREATE OR REPLACE FUNCTION public.fn_notification_pref_off(p_value jsonb, p_at timestamptz DEFAULT now())
RETURNS boolean
LANGUAGE plpgsql
STABLE
PARALLEL SAFE
SET search_path = pg_catalog
AS $body$
BEGIN
  IF p_value IS NULL THEN
    RETURN false;
  END IF;
  IF p_value = 'false'::jsonb THEN
    RETURN true;
  END IF;
  IF jsonb_typeof(p_value) = 'string'
     AND (p_value #>> '{}') ~ '^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}(:?\d{2})?)$' THEN
    BEGIN
      RETURN (p_value #>> '{}')::timestamptz > p_at;
    EXCEPTION WHEN OTHERS THEN
      -- Shaped like a time but not one ("2026-13-45T99:99Z"). This runs inside
      -- the BEFORE INSERT trigger, so raising would fail every notification
      -- for the player. A value that cannot be read is on, never silence.
      RETURN false;
    END;
  END IF;
  RETURN false;
END
$body$;

CREATE OR REPLACE FUNCTION public.fn_notification_row_pref_key(p_type text, p_data jsonb)
RETURNS text
LANGUAGE sql
STABLE
PARALLEL SAFE
SET search_path = pg_catalog, public
AS $body$
  SELECT CASE
    WHEN p_data ->> 'source' = 'owner-real-alert'
     AND (p_data ->> 'kind') ~ '^[a-z0-9_]{1,40}$'
      THEN 'ops_' || (p_data ->> 'kind')
    ELSE public.fn_notification_type_pref_key(p_type)
  END
$body$;

CREATE OR REPLACE FUNCTION public.fn_notification_type_turned_off_silences()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $body$
DECLARE
  v_key text;
BEGIN
  IF NEW.user_id IS NULL OR NEW.type IS NULL THEN
    RETURN NEW;
  END IF;
  v_key := public.fn_notification_row_pref_key(NEW.type, NEW.data);
  IF v_key IS NULL THEN
    RETURN NEW;
  END IF;
  IF EXISTS (
    SELECT 1
    FROM public.notification_preferences np
    WHERE np.user_id = NEW.user_id
      AND public.fn_notification_pref_off(np.push_type_prefs -> v_key)
  ) THEN
    -- Stored, never received: read on arrival and marked, so producers that
    -- read their row back stay whole (20261218015640 header).
    NEW.read := true;
    NEW.is_read := true;
    NEW.data := COALESCE(NEW.data, '{}'::jsonb) || jsonb_build_object('turned_off', true);
  END IF;
  RETURN NEW;
END
$body$;

REVOKE ALL ON FUNCTION public.fn_notification_type_turned_off_silences() FROM PUBLIC, anon, authenticated;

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
  IF p_key IS NULL OR p_key !~ '^[a-z0-9_]{1,64}$' THEN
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
       AND public.fn_notification_row_pref_key(n.type, n.data) = p_key;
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

CREATE OR REPLACE FUNCTION public.set_notification_snooze(
  p_key text,
  p_until timestamptz,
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
BEGIN
  IF v_uid IS NULL THEN
    v_uid := p_user_id;  -- trusted server context only (see 20260819225624)
  END IF;
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '28000';
  END IF;
  IF p_key IS NULL OR p_key !~ '^[a-z0-9_]{1,64}$' THEN
    RAISE EXCEPTION 'Invalid preference key';
  END IF;
  IF p_until IS NOT NULL AND (p_until <= now() OR p_until > now() + interval '30 days') THEN
    RAISE EXCEPTION 'A snooze ends between now and 30 days from now';
  END IF;

  INSERT INTO public.notification_preferences (user_id, push_type_prefs)
  VALUES (v_uid, CASE WHEN p_until IS NULL THEN '{}'::jsonb
                      ELSE jsonb_build_object(p_key, to_jsonb(to_char(p_until AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))) END)
  ON CONFLICT (user_id) DO UPDATE
    SET push_type_prefs = CASE
          WHEN p_until IS NULL THEN
            -- Ending a snooze clears only a snooze, never a plain "off".
            CASE WHEN jsonb_typeof(COALESCE(public.notification_preferences.push_type_prefs, '{}'::jsonb) -> p_key) = 'string'
                 THEN COALESCE(public.notification_preferences.push_type_prefs, '{}'::jsonb) - p_key
                 ELSE COALESCE(public.notification_preferences.push_type_prefs, '{}'::jsonb) END
          ELSE COALESCE(public.notification_preferences.push_type_prefs, '{}'::jsonb)
               || jsonb_build_object(p_key, to_jsonb(to_char(p_until AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')))
        END,
        updated_at = now()
  RETURNING push_type_prefs INTO v_next;
  RETURN v_next;
END;
$fn$;

REVOKE ALL ON FUNCTION public.set_notification_snooze(text, timestamptz, uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.set_notification_snooze(text, timestamptz, uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.set_notification_phone_pref(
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
  v_pk   text;
BEGIN
  IF v_uid IS NULL THEN
    v_uid := p_user_id;  -- trusted server context only (see 20260819225624)
  END IF;
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '28000';
  END IF;
  IF p_key IS NULL OR p_key !~ '^[a-z0-9_]{1,64}$' OR p_enabled IS NULL THEN
    RAISE EXCEPTION 'Invalid preference key';
  END IF;
  v_pk := 'phone:' || p_key;

  INSERT INTO public.notification_preferences (user_id, push_type_prefs)
  VALUES (v_uid, CASE WHEN p_enabled THEN '{}'::jsonb ELSE jsonb_build_object(v_pk, false) END)
  ON CONFLICT (user_id) DO UPDATE
    SET push_type_prefs = CASE
          WHEN p_enabled THEN COALESCE(public.notification_preferences.push_type_prefs, '{}'::jsonb) - v_pk
          ELSE COALESCE(public.notification_preferences.push_type_prefs, '{}'::jsonb) || jsonb_build_object(v_pk, false)
        END,
        updated_at = now()
  RETURNING push_type_prefs INTO v_next;
  RETURN v_next;
END;
$fn$;

REVOKE ALL ON FUNCTION public.set_notification_phone_pref(text, boolean, uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.set_notification_phone_pref(text, boolean, uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_notification_switch_stats()
RETURNS TABLE (pref_key text, players_off bigint, players_snoozed bigint, players_phone_off bigint)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $body$
  SELECT regexp_replace(e.key, '^phone:', '') AS pref_key,
         count(*) FILTER (WHERE e.key !~ '^phone:' AND e.value = 'false'::jsonb),
         count(*) FILTER (WHERE e.key !~ '^phone:' AND jsonb_typeof(e.value) = 'string' AND public.fn_notification_pref_off(e.value)),
         count(*) FILTER (WHERE e.key ~ '^phone:' AND e.value = 'false'::jsonb)
    FROM public.notification_preferences np
    CROSS JOIN LATERAL jsonb_each(COALESCE(np.push_type_prefs, '{}'::jsonb)) e
   GROUP BY 1
   ORDER BY 2 DESC, 3 DESC, 4 DESC, 1
$body$;

REVOKE ALL ON FUNCTION public.fn_notification_switch_stats() FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_notification_switch_stats() TO service_role;

-- @probe-for: public.set_push_type_pref
-- @probe-for: public.set_notification_snooze
-- @probe-for: public.set_notification_phone_pref
DO $probe$
DECLARE
  v_uid uuid;
  v_prefs jsonb;
BEGIN
  SELECT id INTO v_uid FROM public.profiles ORDER BY id LIMIT 1;
  IF v_uid IS NOT NULL THEN
    PERFORM public.set_notification_snooze('bonus', now() + interval '1 hour', v_uid);
    INSERT INTO public.notifications (user_id, type, title, message, data)
    VALUES (v_uid, 'bonus', 'probe', 'probe', jsonb_build_object('source', 'migration_probe_20261218051241'));
    IF NOT EXISTS (SELECT 1 FROM public.notifications n WHERE n.user_id = v_uid
                   AND n.data ->> 'source' = 'migration_probe_20261218051241' AND n.read AND n.data ->> 'turned_off' = 'true') THEN
      RAISE EXCEPTION 'a snoozed type was delivered unread' USING ERRCODE = 'P0001', HINT = 'not the sentinel';
    END IF;
    PERFORM public.set_notification_snooze('bonus', NULL, v_uid);
    PERFORM public.set_notification_phone_pref('ops_hand_delay', false, v_uid);
    PERFORM public.set_push_type_pref('ops_migrations', false, v_uid);
    SELECT push_type_prefs INTO v_prefs FROM public.notification_preferences WHERE user_id = v_uid;
    IF v_prefs ? 'bonus' OR v_prefs -> 'phone:ops_hand_delay' IS DISTINCT FROM 'false'::jsonb
       OR v_prefs -> 'ops_migrations' IS DISTINCT FROM 'false'::jsonb THEN
      RAISE EXCEPTION 'snooze, phone or ops switch did not store as written: %', v_prefs USING ERRCODE = 'P0001', HINT = 'not the sentinel';
    END IF;
    INSERT INTO public.notifications (user_id, type, title, message, data)
    VALUES (v_uid, 'system', 'probe', 'probe', jsonb_build_object('source', 'owner-real-alert', 'kind', 'migrations', 'probe', '20261218051241'));
    IF NOT EXISTS (SELECT 1 FROM public.notifications n WHERE n.user_id = v_uid
                   AND n.data ->> 'probe' = '20261218051241' AND n.data ->> 'turned_off' = 'true') THEN
      RAISE EXCEPTION 'a turned-off ops alert kind was delivered unread' USING ERRCODE = 'P0001', HINT = 'not the sentinel';
    END IF;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $assert$
BEGIN
  IF NOT public.fn_notification_pref_off('false'::jsonb)
    OR public.fn_notification_pref_off('"2000-01-01T00:00:00Z"'::jsonb)
    OR NOT public.fn_notification_pref_off(to_jsonb(to_char((now() + interval '1 hour') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')))
    OR public.fn_notification_pref_off('"not a time"'::jsonb)
    OR public.fn_notification_pref_off('"2026-13-45T99:99Z"'::jsonb)
    OR public.fn_notification_pref_off('true'::jsonb)
    OR public.fn_notification_row_pref_key('system', '{"source":"owner-real-alert","kind":"hand_delay"}'::jsonb) IS DISTINCT FROM 'ops_hand_delay'
    OR public.fn_notification_row_pref_key('system', '{}'::jsonb) IS DISTINCT FROM 'system' THEN
    RAISE EXCEPTION 'post-apply assertion failed: switch semantics';
  END IF;
END
$assert$;

COMMIT;
