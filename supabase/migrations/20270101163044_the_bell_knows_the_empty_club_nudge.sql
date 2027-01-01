-- 20270101163044_the_bell_knows_the_empty_club_nudge.sql
--
-- THE BELL KNOWS THE EMPTY CLUB NUDGE (2027-01-01).
--
-- 20270101163046 tells an owner, once, that nobody has joined his club yet. Its
-- type is club_empty_nudge. This gives the type the Club Announcements switch,
-- the one that already governs who joined, who asked to join and who left, so an
-- owner who turned those off is not written to. Every other name keeps its
-- switch: this is the whole body 20270101040852 installed, with one line added.
-- Its own file because scripts/ci/test-recorded-referral-placement.py runs every
-- writer of this map, whole, in its chain. LOCKS: none. MONEY: none. ENGINE: not
-- used by it.
--
-- @replaces-md5: public.fn_notification_type_pref_key(text)=ef526ed1ea753b632324aa2a20b88123
-- @live-proof: md5(pg_get_functiondef('public.fn_notification_type_pref_key(text)'::regprocedure)) = '001511736d67ecf3a26662be011c1c09'
-- @live-proof: public.fn_notification_type_pref_key('club_empty_nudge') = 'club_announcement' AND public.fn_notification_type_pref_key('member_attention') = 'member_attention'

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.fn_notification_type_pref_key(text)'::regprocedure)) <> 'ef526ed1ea753b632324aa2a20b88123' THEN
    RAISE EXCEPTION 'fn_notification_type_pref_key is not the definition this was written against';
  END IF;
END $pre$;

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
      ('member_attention', 'member_attention'),
      ('club_empty_nudge', 'club_announcement'),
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
      ('invoice_payment_reported', 'cashier'),
      ('invoice_payment_corrected', 'cashier'),
      ('invoice_payment_not_received', 'cashier'),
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
      ('tournament_favorite', 'tournament_favorite'),
      ('tournament_favorite_3m', 'tournament_favorite'),
      ('tournament_favorite_changed', 'tournament_favorite'),
      ('tournament_favorite_registered_3m', 'tournament_starting'),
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
DO $probe$
BEGIN
  IF public.fn_notification_type_pref_key('club_empty_nudge') IS DISTINCT FROM 'club_announcement'
     OR public.fn_notification_type_pref_key('member_attention') IS DISTINCT FROM 'member_attention'
     OR public.fn_notification_type_pref_key('invoice_payment_reported') IS DISTINCT FROM 'cashier' THEN
    RAISE EXCEPTION 'the type map did not learn the empty club nudge or lost a name';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
