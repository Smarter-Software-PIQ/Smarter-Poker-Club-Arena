-- 20261218015640_turned_off_notification_types_stop_arriving.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
-- @live-proof: EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgname = 'ab_notification_type_turned_off' AND tgrelid = 'public.notifications'::regclass AND NOT tgisinternal) AND public.fn_notification_type_pref_key('daily_challenge') = 'daily_challenge' AND md5(pg_get_functiondef('public.set_push_type_pref(text,boolean,uuid)'::regprocedure)) = '92b6cfd08b3b9bf455bebd72cc04977d'
--
-- WHAT THIS CHANGES, AND WHY:
--
-- Dan, 2026-12-17, after turning Daily Missions off: "notifications shouldn't
-- be shown as 'muted' if you shut one off, they should just stop being
-- received if the user doesn't want them."
--
-- ROOT CAUSE. Turning a notification type off (long-press or the row's "..."
-- sheet, Settings) writes { "<key>": false } into
-- notification_preferences.push_type_prefs through set_push_type_pref. Only
-- the push sender ever read that map. Nothing on the insert path into
-- public.notifications did, so every producer (enqueue_daily_mission_reset_
-- notifications and about two hundred others) kept writing the row, the bell
-- kept counting it, and the client could only paint a "Muted" pill on it.
--
-- THE FIX. One BEFORE INSERT trigger on public.notifications resolves the
-- row's type to its preference key with the SAME map the client uses
-- (src/lib/notificationTypeMute.ts LABELS + ALIASES, pinned equal by
-- tests/a-turned-off-notification-type-is-never-delivered.law.test.ts). When
-- that key is false for the recipient the row is stored already read and
-- marked data.turned_off = true: it is never counted by the bell, never
-- listed by the Notifications page or the dropdown (both hide a turned-off
-- type), and the push dispatcher already honours the same switch.
--
-- WHY NOT DROP THE ROW (RETURN NULL). Thirty-two producers read their row
-- back after inserting it. fn_send_message_once raises "Message Notification
-- Was Not Persisted" when its row is missing, so a dropped row would have
-- stopped the MESSAGE being sent to anyone who turned New Messages off, and
-- the accounting, cashier and invoice deliveries record the notification id as
-- their receipt. None of them checks read state (measured on production,
-- 2026-12-17), so a row stored read keeps every producer whole while the
-- player never receives it.
--
-- Turning a type off also marks that type's unread rows read
-- (set_push_type_pref), so what arrived before the switch stops counting.
-- Types outside the map (platform operational alerts, admin_test, self_test,
-- diagnostic) are never gated, exactly as the client offers no switch for
-- them. Turning a type back on deletes the key (default-on model), and new
-- rows arrive unread again. Nothing is deleted.
--
-- notifications is not one of the rule 10 hot tables; CREATE TRIGGER takes
-- SHARE ROW EXCLUSIVE for an instant, bounded by lock_timeout, as in
-- 20260914141405 and 20260916111614.

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $guard$
BEGIN
  IF md5(pg_get_functiondef('public.set_push_type_pref(text,boolean,uuid)'::regprocedure))
      IS DISTINCT FROM '2da1f5067a67897466bf901df03ac17a' THEN
    RAISE EXCEPTION 'set_push_type_pref changed since 20260819225624; re-review required';
  END IF;
END
$guard$;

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
      ('monthly_magazine_published', 'system')
  ) AS m(notification_type, pref_key)
  WHERE m.notification_type = btrim(p_type)
$body$;

COMMENT ON FUNCTION public.fn_notification_type_pref_key(text) IS
  'Maps a notification type to the preference key a player turns on or off. Mirrors src/lib/notificationTypeMute.ts (LABELS + ALIASES); NULL means the type has no switch and is always delivered.';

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
  v_key := public.fn_notification_type_pref_key(NEW.type);
  IF v_key IS NULL THEN
    RETURN NEW;
  END IF;
  IF EXISTS (
    SELECT 1
    FROM public.notification_preferences np
    WHERE np.user_id = NEW.user_id
      AND np.push_type_prefs -> v_key = 'false'::jsonb
  ) THEN
    -- Stored, never received: read on arrival and marked, so producers that
    -- read their row back stay whole (see header).
    NEW.read := true;
    NEW.is_read := true;
    NEW.data := COALESCE(NEW.data, '{}'::jsonb) || jsonb_build_object('turned_off', true);
  END IF;
  RETURN NEW;
END
$body$;

REVOKE ALL ON FUNCTION public.fn_notification_type_turned_off_silences() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS ab_notification_type_turned_off ON public.notifications;
CREATE TRIGGER ab_notification_type_turned_off
  BEFORE INSERT ON public.notifications
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_notification_type_turned_off_silences();

-- Turning a type off also settles what already arrived: the player's unread
-- rows of that type are marked read, so the bell stops counting notifications
-- the player has just said they do not want. Nothing is deleted. The body is
-- 20260819225624's, byte for byte, plus that one UPDATE.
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

  RETURN v_next;
END;
$fn$;

REVOKE ALL ON FUNCTION public.set_push_type_pref(text, boolean, uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.set_push_type_pref(text, boolean, uuid) TO authenticated, service_role;

-- Settle what is already there: a player who turned a type off before this
-- file still has that type's unread rows counting on the bell. Mark them read
-- once (nothing deleted). Bounded to the few players holding any switch off
-- (0 on 2026-12-17), through idx_notifications_user_unread.
UPDATE public.notifications n
   SET read = true, is_read = true
  FROM public.notification_preferences p
 WHERE p.user_id = n.user_id
   AND p.push_type_prefs <> '{}'::jsonb
   AND n.read = false
   AND p.push_type_prefs -> public.fn_notification_type_pref_key(n.type) = 'false'::jsonb;

-- @probe-for: public.set_push_type_pref
DO $probe$
DECLARE
  v_uid uuid;
  v_rows integer;
BEGIN
  SELECT id INTO v_uid FROM public.profiles ORDER BY id LIMIT 1;
  IF v_uid IS NOT NULL THEN
    PERFORM public.set_push_type_pref('daily_challenge', false, v_uid);
    INSERT INTO public.notifications (user_id, type, title, message, data)
    VALUES (v_uid, 'daily_challenge', 'probe', 'probe', jsonb_build_object('source', 'migration_probe_20261218015640'));
    SELECT count(*) INTO v_rows FROM public.notifications n
     WHERE n.user_id = v_uid AND n.type = 'daily_challenge'
       AND n.data ->> 'source' = 'migration_probe_20261218015640'
       AND n.read AND n.is_read AND n.data ->> 'turned_off' = 'true';
    IF v_rows <> 1 THEN
      RAISE EXCEPTION 'a turned-off type was still delivered unread' USING ERRCODE = 'P0001', HINT = 'not the sentinel';
    END IF;
    PERFORM public.set_push_type_pref('daily_challenge', true, v_uid);
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- POST-APPLY ASSERTIONS
DO $assert$
BEGIN
  IF public.fn_notification_type_pref_key('daily_challenge') IS DISTINCT FROM 'daily_challenge'
    OR public.fn_notification_type_pref_key('cashout_approved') IS DISTINCT FROM 'cashier'
    OR public.fn_notification_type_pref_key('admin_test') IS NOT NULL
    OR public.fn_notification_type_pref_key('not_a_real_type') IS NOT NULL THEN
    RAISE EXCEPTION 'notification type preference map is wrong';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid = 'public.notifications'::regclass
      AND tgname = 'ab_notification_type_turned_off'
      AND tgenabled = 'O'
  ) THEN
    RAISE EXCEPTION 'ab_notification_type_turned_off is not installed';
  END IF;
END
$assert$;

COMMIT;
