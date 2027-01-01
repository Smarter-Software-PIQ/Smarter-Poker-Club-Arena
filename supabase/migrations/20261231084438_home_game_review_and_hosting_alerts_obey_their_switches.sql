-- 20261231084438_home_game_review_and_hosting_alerts_obey_their_switches.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- Three Home Games alerts have a switch in World Hub's Alert Settings that the
-- database did not know: the review request (Game Reviews), the local demand
-- alert and the invitation to host (Hosting Opportunities). Their sender,
-- smarter_private.hg_notice, reads the switch before it writes. Everything that
-- asks this map instead, the delivery trigger ab_notification_type_turned_off
-- first of all, got no answer for these types and treated them as always on.
--
-- WHAT THIS DOES: adds five names to public.fn_notification_type_pref_key, the two
-- switches and the three types under them. Every other name keeps its switch. The
-- whole body is written out, because the law that compares it with
-- src/lib/notificationTypeMute.ts reads the newest file that defines it, and
-- 20261223210607 changed it in place where that law could not see.
--
-- LOCKS: none on any table. MONEY: none moved. ENGINE: not used by the poker engine.
-- ROLLBACK: write the function again without the five names.
--
-- @replaces-md5: public.fn_notification_type_pref_key(text)=cc6bb0a198013e73fd747acd5d8d0a65
-- @produces-md5: public.fn_notification_type_pref_key(text)=ba36e16808966781ddefc4e1296ce8e8
-- @live-proof: public.fn_notification_type_pref_key('home_game_review_prompt') = 'home_game_review' AND public.fn_notification_type_pref_key('home_local_demand') = 'home_host_tips' AND public.fn_notification_type_pref_key('home_host_invite') = 'home_host_tips'

BEGIN;
SET LOCAL lock_timeout = '2s';

DO $preimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_notification_type_pref_key(text)'::regprocedure)) IS DISTINCT FROM 'cc6bb0a198013e73fd747acd5d8d0a65' THEN
    RAISE EXCEPTION 'home-game-alert-switches: fn_notification_type_pref_key changed, got %',
      md5(pg_get_functiondef('public.fn_notification_type_pref_key(text)'::regprocedure));
  END IF;
END $preimage$;

CREATE OR REPLACE FUNCTION public.fn_notification_type_pref_key(p_type text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
 SET search_path TO 'pg_catalog'
AS $function$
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
      ('home_game_review', 'home_game_review'),
      ('home_host_tips', 'home_host_tips'),
      ('home_game_review_prompt', 'home_game_review'),
      ('home_local_demand', 'home_host_tips'),
      ('home_host_invite', 'home_host_tips'),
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
      ('home_invite_redeemed', 'home_group_friend_joined'),
      ('referral_agent_goal_reached', 'club_announcement'),
      ('agent_upgrade_request', 'club_announcement'),
      ('agent_upgrade_approved', 'club_announcement'),
      ('agent_upgrade_declined', 'club_announcement')
  ) AS m(notification_type, pref_key)
  WHERE m.notification_type = btrim(p_type)
$function$;

-- @probe-for: public.fn_notification_type_pref_key
DO $verify$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('home_game_review', 'home_game_review'),
    ('home_host_tips', 'home_host_tips'),
    ('home_game_review_prompt', 'home_game_review'),
    ('home_local_demand', 'home_host_tips'),
    ('home_host_invite', 'home_host_tips'),
    ('home_group_request', 'home_group_request'),
    ('agent_upgrade_request', 'club_announcement')
  ) AS want(notification_type, pref_key) LOOP
    IF public.fn_notification_type_pref_key(r.notification_type) IS DISTINCT FROM r.pref_key THEN
      RAISE EXCEPTION 'verify: % is not under %', r.notification_type, r.pref_key;
    END IF;
  END LOOP;
  IF public.fn_notification_type_pref_key('admin_test') IS NOT NULL THEN
    RAISE EXCEPTION 'verify: a diagnostic event gained a switch';
  END IF;
  IF md5(pg_get_functiondef('public.fn_notification_type_pref_key(text)'::regprocedure)) IS DISTINCT FROM 'ba36e16808966781ddefc4e1296ce8e8' THEN
    RAISE EXCEPTION 'home-game-alert-switches: post-image mismatch, got %',
      md5(pg_get_functiondef('public.fn_notification_type_pref_key(text)'::regprocedure));
  END IF;
  -- Every role keeps the right to run it.
  IF NOT has_function_privilege('authenticated', 'public.fn_notification_type_pref_key(text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'verify: grants changed on fn_notification_type_pref_key';
  END IF;
END $verify$;

COMMIT;
