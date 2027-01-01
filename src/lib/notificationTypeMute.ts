import { supabase } from './supabase';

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
  home_game_review: 'Game Reviews',
  home_host_tips: 'Hosting Opportunities',
  club_announcement: 'Club Announcements',
  table_invite: 'Table Invites',
  seat_open: 'Seat Available',
  tournament_starting: 'Tournament Starting',
  tournament_favorite: 'Favorite Tournament Reminders',
  nightly_invites: 'Nightly Invites',
  trivia_challenges: 'Trivia Challenges',
  late_reg_closing: 'Late Reg Closing',
  venue_alert: 'Venue Alerts',
  personal_assistant_audit_complete: 'Leak Finder Audits',
  personal_assistant_review_due: 'Study Reviews Due',
  personal_assistant_weekly_digest: 'Weekly Coaching Digest',
  diamond_received: 'Diamonds Received',
  bonus: 'Bonuses',
  achievement: 'Achievements',
  daily_challenge: 'Daily Missions',
  academy_reminder: 'Poker Academy Reminders',
  vip: 'VIP Status',
  venue_claim: 'Venue Claims',
  system: 'System And Security',
  cashier: 'Cashier And Credit',
  member_attention: 'Member Attention Alerts',
};

const ALIASES: Record<string, string> = {
  home_game_late: 'home_game_rsvp',
  home_game_live: 'live',
  home_game_new_followed: 'home_game_new',
  home_game_seat: 'home_game_rsvp',
  home_game_table: 'home_group_announcement',
  home_game_waitlist_promoted: 'home_game_rsvp',
  trivia_challenge_accepted: 'trivia_challenges',
  trivia_challenge_received: 'trivia_challenges',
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
  invoice_payment_reported: 'cashier',
  invoice_payment_corrected: 'cashier',
  invoice_payment_not_received: 'cashier',
  diamond_spin_settlement: 'cashier',
  diamond_spin_owner_credit: 'cashier',
  chip_request: 'cashier',
  notice_board_mention: 'club_announcement',
  notice_board_reply: 'club_announcement',
  club_invite_joined: 'club_announcement',
  club_join_request: 'club_announcement',
  club_member_left: 'club_announcement',
  club_empty_nudge: 'club_announcement',
  club_role_changed: 'club_announcement',
  member_joined: 'club_announcement',
  club_security: 'system',
  tournament_blinding_off: 'tournament_starting',
  tournament_resumed: 'tournament_starting',
  tournament_cash: 'tournament_starting',
  tournament_reminder_15m: 'tournament_starting',
  tournament_reminder_2m: 'tournament_starting',
  tournament_favorite_3m: 'tournament_favorite',
  tournament_favorite_changed: 'tournament_favorite',
  tournament_favorite_registered_3m: 'tournament_starting',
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
  home_group_ownership_transferred: 'home_group_announcement',
  home_invite_redeemed: 'home_group_friend_joined',
  home_game_review_prompt: 'home_game_review',
  home_local_demand: 'home_host_tips',
  home_host_invite: 'home_host_tips',
  referral_agent_goal_reached: 'club_announcement',
  agent_upgrade_request: 'club_announcement',
  agent_upgrade_approved: 'club_announcement',
  agent_upgrade_declined: 'club_announcement',
};

const UNGATED = new Set(['admin_test', 'self_test', 'diagnostic']);

const SYSTEM_ALERT_ALIASES: Record<string, string> = {
  operational_alert: 'system',
  admin_alert: 'system',
};

/** Ops alert kinds that have a name of their own; any other kind is title-cased. */
const OPS_KIND_LABELS: Record<string, string> = {
  hand_delay: 'Delay Between Hands',
  migrations: 'Migrations Not Installed',
};

/** The words for a switch key, or null when the key has no switch the player can see. */
export function labelForNotificationKey(key: string): string | null {
  if (LABELS[key]) return LABELS[key];
  if (key.startsWith('ops_') && /^ops_[a-z0-9_]{1,40}$/.test(key)) {
    const kind = key.slice(4);
    const name =
      OPS_KIND_LABELS[kind] ??
      kind
        .split('_')
        .filter(Boolean)
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(' ');
    return `Ops Alerts: ${name}`;
  }
  return null;
}

export const NOTIFICATION_TYPE_CATALOG: readonly string[] = Object.freeze([
  ...Object.keys(LABELS),
  ...Object.keys(ALIASES),
  ...Object.keys(SYSTEM_ALERT_ALIASES),
  ...UNGATED,
]);

export function listMutedNotificationTargets(
  mutedKeys: Iterable<string> | null | undefined
): NotificationMuteTarget[] {
  if (!mutedKeys) return [];
  const keys = Array.from(mutedKeys instanceof Set ? mutedKeys : new Set(mutedKeys));
  if (keys.length === 0) return [];
  const known = Object.keys(LABELS).filter((key) => keys.includes(key));
  const ops = keys.filter((key) => key.startsWith('ops_')).sort();
  return [...known, ...ops]
    .map((key) => ({ key, label: labelForNotificationKey(key) }))
    .filter((t): t is NotificationMuteTarget => t.label !== null);
}

export function resolveNotificationMuteTarget(
  notification: { type?: string | null; data?: unknown } | null | undefined
): NotificationMuteTarget | null {
  // An owner operations alert has a switch per alert kind (database:
  // fn_notification_row_pref_key), so turning one kind off never silences
  // sign-in security notices that share the 'system' type.
  const data = notification?.data;
  if (data && typeof data === 'object') {
    const d = data as Record<string, unknown>;
    if (
      d.source === 'owner-real-alert' &&
      typeof d.kind === 'string' &&
      /^[a-z0-9_]{1,40}$/.test(d.kind)
    ) {
      const key = `ops_${d.kind}`;
      const label = labelForNotificationKey(key);
      return label ? { key, label } : null;
    }
  }
  const raw = typeof notification?.type === 'string' ? notification.type.trim() : '';
  if (!raw || UNGATED.has(raw)) return null;
  const key = LABELS[raw] ? raw : (ALIASES[raw] ?? SYSTEM_ALERT_ALIASES[raw]);
  if (!key || !LABELS[key]) return null;
  return { key, label: LABELS[key] };
}

/**
 * A type the player turned off is never received: the database stores its row
 * already read and marked data.turned_off (20261218015640; it is never
 * dropped, because producers read their row back). The client never shows
 * such a row, nor one of a type turned off now that arrived before the
 * switch: it is left out of the list and the unread count instead of being
 * painted "Muted".
 */
/**
 * PostgREST filter that leaves out rows the database stored as turned off
 * (data.turned_off = true). `not.eq` alone would also drop every row whose
 * data has no such key (NULL is not "not true"), so both arms are needed.
 * Combine with other `.or()` filters freely: separate `or` params are ANDed.
 */
export const TURNED_OFF_EXCLUSION_OR = 'data->>turned_off.is.null,data->>turned_off.neq.true';

export function isNotificationTypeTurnedOff(
  notification: { type?: string | null; data?: unknown } | null | undefined,
  turnedOffKeys: ReadonlySet<string>
): boolean {
  // Stored already read by the database because its type was off when it
  // arrived (ab_notification_type_turned_off): never shown, even after the
  // player turns the type back on.
  const data = notification?.data;
  if (data && typeof data === 'object' && (data as Record<string, unknown>).turned_off === true)
    return true;
  if (turnedOffKeys.size === 0) return false;
  const target = resolveNotificationMuteTarget(notification);
  return target !== null && turnedOffKeys.has(target.key);
}

/**
 * What the switches say right now, read exactly as the database reads them
 * (fn_notification_pref_off): `false` is off; an ISO timestamp is a snooze, off
 * until then; `phone:<key>` = false turns only the phone push off. Anything
 * else (true, a malformed string) is on.
 */
export interface NotificationSwitches {
  off: Set<string>;
  snoozedUntil: Map<string, string>;
  phoneOff: Set<string>;
}

const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}(:?\d{2})?)$/;

export function readNotificationSwitches(
  prefs: Record<string, unknown> | null | undefined,
  now: number = Date.now()
): NotificationSwitches {
  const off = new Set<string>();
  const snoozedUntil = new Map<string, string>();
  const phoneOff = new Set<string>();
  for (const [key, value] of Object.entries(prefs ?? {})) {
    if (key.startsWith('phone:')) {
      if (value === false) phoneOff.add(key.slice(6));
      continue;
    }
    if (value === false) {
      off.add(key);
    } else if (typeof value === 'string' && ISO_INSTANT.test(value)) {
      const t = Date.parse(value);
      if (Number.isFinite(t) && t > now) {
        off.add(key);
        snoozedUntil.set(key, value);
      }
    }
  }
  return { off, snoozedUntil, phoneOff };
}

export async function fetchNotificationSwitches(
  token: string,
  request: typeof fetch = fetch,
  signal?: AbortSignal
): Promise<NotificationSwitches> {
  if (!token) return { off: new Set(), snoozedUntil: new Map(), phoneOff: new Set() };
  const res = await request('/api/notifications/push-types', {
    method: 'GET',
    headers: { Authorization: `Bearer ${token}` },
    cache: 'no-store',
    ...(signal ? { signal } : {}),
  });
  if (!res.ok) throw new Error('Could Not Load Notification Preferences');
  const data = (await res.json()) as { prefs?: Record<string, unknown> };
  const prefs = data?.prefs && typeof data.prefs === 'object' ? data.prefs : {};
  return readNotificationSwitches(prefs);
}

export async function fetchMutedNotificationTypes(
  token: string,
  request: typeof fetch = fetch,
  signal?: AbortSignal
): Promise<Set<string>> {
  return (await fetchNotificationSwitches(token, request, signal)).off;
}

/** 8:00 the next morning, local time: "Snooze Until Tomorrow Morning". */
export function nextMorning(now: Date = new Date()): Date {
  const d = new Date(now);
  d.setDate(d.getDate() + 1);
  d.setHours(8, 0, 0, 0);
  return d;
}

async function callSwitchRpc(fn: string, args: Record<string, unknown>): Promise<unknown> {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw new Error('Could Not Save Notification Preference');
  return data;
}

/** Off until `until` (null ends a snooze). The database caps it at 30 days. */
export function snoozeNotificationType(key: string, until: Date | null): Promise<unknown> {
  if (!key) throw new Error('Missing Notification Preference Key');
  return callSwitchRpc('set_notification_snooze', {
    p_key: key,
    p_until: until ? until.toISOString() : null,
  });
}

/** Phone push off or on for a type; the bell keeps it either way. */
export function setNotificationPhoneEnabled(key: string, enabled: boolean): Promise<unknown> {
  if (!key) throw new Error('Missing Notification Preference Key');
  return callSwitchRpc('set_notification_phone_pref', { p_key: key, p_enabled: enabled });
}

export async function setNotificationTypeEnabled(
  key: string,
  enabled: boolean,
  token: string,
  request: typeof fetch = fetch,
  signal?: AbortSignal
): Promise<unknown> {
  if (!key || !token) throw new Error('Missing Notification Preference Key Or Sign In');
  // Ops alert kinds are not in World Hub's catalogue of push types, which the
  // push-types route checks; their switch is saved straight to the database.
  if (key.startsWith('ops_')) {
    return callSwitchRpc('set_push_type_pref', { p_key: key, p_enabled: enabled });
  }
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
