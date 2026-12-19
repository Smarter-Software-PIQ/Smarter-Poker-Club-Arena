export const LONG_PRESS_MS = 500;
export const LONG_PRESS_MOVE_PX = 10;

export interface NotificationMuteTarget {
  key: string;
  label: string;
}

const LABELS: Record<string, string> = {
  new_message: 'New Messages',
  incoming_call: 'Incoming Calls',
  missed_call: 'Missed Calls',
  friend_request: 'Friend Requests',
  friend_accept: 'Friend Accepted',
  new_follow: 'New Followers',
  like: 'Post Likes',
  comment: 'Comments',
  mention: 'Mentions',
  live: 'Going Live',
  live_invite: 'Stream Invites',
  live_gift: 'Gifts Received',
  video_library_upload: 'Channel Videos',
  home_game_new: 'New Home Games',
  home_game_rsvp: 'Game RSVPs',
  home_game_reminder: 'Game Reminders',
  home_game_cancelled: 'Game Cancelled',
  home_group_announcement: 'Group Announcements',
  home_group_friend_joined: 'Friends Joining',
  home_group_request: 'Membership Requests',
  club_announcement: 'Club Announcements',
  table_invite: 'Table Invites',
  seat_open: 'Seat Available',
  tournament_starting: 'Tournament Starting',
  nightly_invites: 'Nightly Invites',
  late_reg_closing: 'Late Reg Closing',
  venue_alert: 'Venue Alerts',
  personal_assistant_audit_complete: 'Leak Finder Audits',
  personal_assistant_review_due: 'Study Reviews Due',
  personal_assistant_weekly_digest: 'Weekly Coaching Digest',
  diamond_received: 'Diamonds Received',
  bonus: 'Bonuses',
  achievement: 'Achievements',
  daily_challenge: 'Daily Challenges',
  academy_reminder: 'Poker Academy Reminders',
  vip: 'VIP Status',
  venue_claim: 'Venue Claims',
  system: 'System And Security',
  cashier: 'Cashier And Credit',
};

const ALIASES: Record<string, string> = {
  message: 'new_message',
  dm: 'new_message',
  messenger_message: 'new_message',
  call_incoming: 'incoming_call',
  call_missed: 'missed_call',
  friend_accepted: 'friend_accept',
  follow: 'new_follow',
  follow_request: 'new_follow',
  page_like: 'like',
  post_like: 'like',
  home_post_like: 'like',
  page_comment: 'comment',
  post_comment: 'comment',
  reply: 'comment',
  home_post_comment: 'comment',
  page_mention: 'mention',
  tag: 'mention',
  reel_like: 'like',
  reel_comment: 'comment',
  live_started: 'live',
  going_live: 'live',
  home_game_rsvp_confirmed: 'home_game_rsvp',
  home_game_new_follower: 'home_group_friend_joined',
  home_game_host_broadcast: 'home_group_announcement',
  home_group_announcement_followed: 'home_group_announcement',
  home_group_approved: 'home_group_request',
  home_group_pending_request: 'home_group_request',
  home_group_banned: 'home_group_request',
  home_group_hidden: 'home_group_request',
  home_group_stale_warning: 'home_group_request',
  home_badges_earned: 'achievement',
  venue_claim_approved: 'venue_claim',
  vip_lapse: 'vip',
  vip_stipend: 'vip',
  page_completion_nudge: 'system',
  welcome_back_chips: 'bonus',
  promo_play_through: 'bonus',
  welcome_back_club_nudge: 'bonus',
  welcome_back_play_nudge: 'bonus',
  ticket_received: 'bonus',
  ticket_cancelled: 'bonus',
  late_reg: 'late_reg_closing',
  game_threshold: 'venue_alert',
  geofence_alert: 'venue_alert',
  pnm_follow_update: 'venue_alert',
  page_update: 'venue_alert',
  waitlist_seat_open: 'seat_open',
  waitlist_offer_expired: 'seat_open',
  waitlist_ready: 'seat_open',
  seat_available: 'seat_open',
  cashout_request: 'cashier',
  cashout_request_escrow: 'cashier',
  cashout_overdue: 'cashier',
  cashout_prebreach_warning: 'cashier',
  cashout_approved: 'cashier',
  cashout_cancelled: 'cashier',
  cashout_denied: 'cashier',
  cashout_expired_refund: 'cashier',
  credit_request: 'cashier',
  credit_approved: 'cashier',
  credit_denied: 'cashier',
  credit_cancelled: 'cashier',
  settlement_dispute_filed: 'cashier',
  dispute_resolved: 'cashier',
  accounting_invoice: 'cashier',
  weekly_rakeback_credit: 'cashier',
  agent_weekly_statement: 'cashier',
  invoice_reminder: 'cashier',
  diamond_spin_settlement: 'cashier',
  diamond_spin_owner_credit: 'cashier',
  chip_request: 'cashier',
  notice_board_mention: 'club_announcement',
  notice_board_reply: 'club_announcement',
  club_invite_joined: 'club_announcement',
  club_join_request: 'club_announcement',
  club_member_left: 'club_announcement',
  club_role_changed: 'club_announcement',
  member_joined: 'club_announcement',
  club_security: 'system',
  tournament_blinding_off: 'tournament_starting',
  tournament_resumed: 'tournament_starting',
  tournament_cash: 'tournament_starting',
  tournament_reminder_15m: 'tournament_starting',
  tournament_reminder_2m: 'tournament_starting',
  trivia_nightly_reminder: 'tournament_starting',
  trivia_round_open: 'tournament_starting',
  trivia_nightly_invite: 'nightly_invites',
  bankroll_challenge_ended: 'daily_challenge',
  rakeback_received: 'cashier',
  settlement: 'cashier',
  financial_attestation: 'cashier',
  accounting_invoice_detail: 'cashier',
  financial_digest: 'cashier',
  club_monthly_pnl: 'cashier',
  financial_incident: 'cashier',
  weekly_payout_report: 'cashier',
  union_statements_issued: 'cashier',
  weekly_horse_promo_report: 'cashier',
  weekly_settlement_summary: 'cashier',
  club_invite_signup: 'club_announcement',
  club_invite_verified: 'club_announcement',
  weekly_wire_published: 'system',
  monthly_magazine_published: 'system',
  engine_break_failed: 'system',
  engine_break_recovered: 'system',
  estate_digest: 'system',
  financial_incident_resolved: 'cashier',
  guarantee_bank_short: 'cashier',
  guarantee_bank_recovered: 'cashier',
  accounting_correction: 'cashier',
  cashier_cashout: 'cashier',
  cashout_requested: 'cashier',
  credit_limit_change: 'cashier',
  commission_claimed: 'cashier',
  union_invoice: 'cashier',
  union_invoice_disputed: 'cashier',
  relaunch_chips_landed: 'bonus',
  announcement_chips_landed: 'bonus',
  vip_renewal_chips: 'vip',
  bankroll_challenge_completed: 'daily_challenge',
  club_ownership_transferred: 'club_announcement',
  player_announcement: 'club_announcement',
  home_game_digest: 'home_group_announcement',
  venue_claim_rejected: 'venue_claim',
  your_turn: 'seat_open',
  your_turn_reminder: 'seat_open',
  time_bank_active: 'seat_open',
  hand_won: 'achievement',
  hand_of_the_day: 'achievement',
  ban_appeal_approved: 'system',
  ban_appeal_denied: 'system',
  moderation_action: 'system',
  moderation_auto_hide: 'system',
  daily_login: 'bonus',
  streak_reward: 'achievement',
  trivia_entry: 'tournament_starting',
  home_game_waitlist_promoted: 'home_game_rsvp',
  home_group_ownership_transferred: 'home_group_announcement',
  home_invite_redeemed: 'home_group_friend_joined',
};

const UNGATED = new Set(['admin_test', 'self_test', 'diagnostic']);

export const NOTIFICATION_TYPE_CATALOG: readonly string[] = Object.freeze([
  ...Object.keys(LABELS),
  ...Object.keys(ALIASES),
  ...UNGATED,
]);

export function listMutedNotificationTargets(
  mutedKeys: Iterable<string> | null | undefined
): NotificationMuteTarget[] {
  if (!mutedKeys) return [];
  const keySet = mutedKeys instanceof Set ? mutedKeys : new Set(mutedKeys);
  if (keySet.size === 0) return [];
  return Object.entries(LABELS)
    .filter(([key]) => keySet.has(key))
    .map(([key, label]) => ({ key, label }));
}

export function resolveNotificationMuteTarget(
  notification: { type?: string | null } | null | undefined
): NotificationMuteTarget | null {
  const raw = typeof notification?.type === 'string' ? notification.type.trim() : '';
  if (!raw || UNGATED.has(raw)) return null;
  const key = LABELS[raw] ? raw : ALIASES[raw];
  if (!key || !LABELS[key]) return null;
  return { key, label: LABELS[key] };
}

export async function fetchMutedNotificationTypes(
  token: string,
  request: typeof fetch = fetch,
  signal?: AbortSignal
): Promise<Set<string>> {
  if (!token) return new Set();
  const res = await request('/api/notifications/push-types', {
    method: 'GET',
    headers: { Authorization: `Bearer ${token}` },
    cache: 'no-store',
    ...(signal ? { signal } : {}),
  });
  if (!res.ok) throw new Error('Could Not Load Notification Preferences');
  const data = (await res.json()) as { prefs?: Record<string, unknown> };
  const prefs = data?.prefs && typeof data.prefs === 'object' ? data.prefs : {};
  return new Set(
    Object.entries(prefs)
      .filter(([, enabled]) => enabled === false)
      .map(([key]) => key)
  );
}

export async function setNotificationTypeEnabled(
  key: string,
  enabled: boolean,
  token: string,
  request: typeof fetch = fetch,
  signal?: AbortSignal
): Promise<unknown> {
  if (!key || !token) throw new Error('Missing Notification Preference Key Or Sign In');
  const res = await request('/api/notifications/push-types', {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ key, enabled }),
    ...(signal ? { signal } : {}),
  });
  const data = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
  if (!res.ok || data?.ok === false || data?.error) {
    throw new Error(data?.error || 'Could Not Save Notification Preference');
  }
  return data;
}
