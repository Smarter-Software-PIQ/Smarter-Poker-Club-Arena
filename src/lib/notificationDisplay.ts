import { resolveNotificationMuteTarget } from './notificationTypeMute';

export type NotificationGlyph =
  | 'bell'
  | 'seat'
  | 'money'
  | 'trophy'
  | 'chat'
  | 'person'
  | 'star'
  | 'megaphone';

export type NotificationDropdownIcon = '♠' | '◉' | 'T' | '★' | '◈' | '●' | '♛' | '◆' | '○';

export interface NotificationCategory {
  glyph: NotificationGlyph;
  bg: string;
  dropdownIcon: NotificationDropdownIcon;
  matchedByType: boolean;
}

/* #SmarterCasinoRealism palette: seat calls are the one red light on the
   desk, money is green felt, tournaments and distinctions are violet,
   conversation and people are broadcast blue, the house is steel. Brass was
   gold, and Dan's rule (2026-12-17) is no yellow or gold on smarter.poker. */
export const NOTIFICATION_PALETTE = {
  SEAT: '#c6303f',
  MONEY: '#1f8f55',
  VIOLET: '#6d4fc4',
  BLUE: '#1e7fd0',
  STEEL: '#4c5f6d',
} as const;

const SYSTEM_TYPES = new Set([
  'system',
  'club_security',
  'page_completion_nudge',
  'weekly_wire_published',
  'monthly_magazine_published',
  'engine_break_failed',
  'engine_break_recovered',
  'estate_digest',
  'admin_test',
  'self_test',
  'diagnostic',
]);

const OPERATIONAL_TELEMETRY_TYPES = new Set([
  ...SYSTEM_TYPES,
  'financial_incident',
  'financial_incident_resolved',
  'financial_attestation',
  'guarantee_bank_short',
  'guarantee_bank_recovered',
  'financial_digest',
  'weekly_payout_report',
  'weekly_horse_promo_report',
  'weekly_settlement_summary',
]);

export function isSystemAlertNotification(
  type: string | null | undefined,
  data?: Record<string, unknown> | null
): boolean {
  const t = (type || '').trim().toLowerCase();
  if (SYSTEM_TYPES.has(t)) return true;
  if (
    data &&
    typeof data.source === 'string' &&
    (data.source.trim() === 'owner-real-alert' ||
      data.source.trim() === 'owner-route-reader-silence')
  ) {
    return true;
  }
  return false;
}

export function isOperationalTelemetryNotification(
  type: string | null | undefined,
  data?: Record<string, unknown> | null
): boolean {
  if (isSystemAlertNotification(type, data)) return true;
  const t = (type || '').trim().toLowerCase();
  if (OPERATIONAL_TELEMETRY_TYPES.has(t)) return true;
  if (data && typeof data.alert === 'string' && data.alert.trim().length > 0) return true;
  return false;
}

function categoryFromCanonicalKey(key: string): Omit<NotificationCategory, 'matchedByType'> | null {
  const { SEAT, MONEY, VIOLET, BLUE, STEEL } = NOTIFICATION_PALETTE;
  switch (key) {
    case 'seat_open':
    case 'table_invite':
    case 'live':
    case 'live_invite':
      return { glyph: 'seat', bg: SEAT, dropdownIcon: '♠' };
    case 'cashier':
    case 'bonus':
    case 'diamond_received':
    case 'live_gift':
      return { glyph: 'money', bg: MONEY, dropdownIcon: '◉' };
    case 'tournament_starting':
    case 'late_reg_closing':
    case 'nightly_invites':
    case 'daily_challenge':
    case 'trivia_challenges':
      return { glyph: 'trophy', bg: VIOLET, dropdownIcon: 'T' };
    case 'achievement':
    case 'vip':
    case 'personal_assistant_audit_complete':
    case 'personal_assistant_review_due':
    case 'personal_assistant_weekly_digest':
    case 'academy_reminder':
      return { glyph: 'star', bg: VIOLET, dropdownIcon: '★' };
    case 'new_message':
    case 'incoming_call':
    case 'missed_call':
    case 'comment':
    case 'mention':
      return { glyph: 'chat', bg: BLUE, dropdownIcon: '◈' };
    case 'friend_request':
    case 'friend_accept':
    case 'new_follow':
    case 'like':
    case 'home_group_friend_joined':
    case 'home_group_request':
    case 'home_game_rsvp':
      return { glyph: 'person', bg: BLUE, dropdownIcon: '●' };
    case 'club_announcement':
    case 'home_group_announcement':
    case 'home_game_new':
    case 'home_game_reminder':
    case 'home_game_cancelled':
    case 'venue_alert':
    case 'venue_claim':
    case 'video_library_upload':
      return { glyph: 'megaphone', bg: VIOLET, dropdownIcon: '♛' };
    case 'system':
      return { glyph: 'bell', bg: STEEL, dropdownIcon: '◆' };
    default:
      return null;
  }
}

/**
 * Deterministic presentation category from notification type (and system-alert
 * metadata), falling back to message keywords ONLY when `type` is absent or
 * genuinely unrecognized. Presentation only — never routes navigation.
 */
export function categoriseNotification(
  type: string | null | undefined,
  message?: string | null,
  data?: Record<string, unknown> | null
): NotificationCategory {
  const { SEAT, MONEY, VIOLET, BLUE, STEEL } = NOTIFICATION_PALETTE;
  const t = (type || '').trim().toLowerCase();

  // 1. Operational and system alerts always wear the steel house bell, never a
  //    waitlist seat call or tournament trophy because their body names a seat or event.
  if (isSystemAlertNotification(t, data)) {
    return { glyph: 'bell', bg: STEEL, dropdownIcon: '◆', matchedByType: true };
  }

  // 2. Explicit type-prefix and historical type rules preserved from NotificationsPage & Dropdown.
  if (
    t.startsWith('waitlist') ||
    t === 'seat_open' ||
    t === 'seat_ready' ||
    t === 'seat_available' ||
    t === 'called_for_seat' ||
    t === 'table_invite' ||
    t === 'live' ||
    t === 'live_game'
  ) {
    return { glyph: 'seat', bg: SEAT, dropdownIcon: '♠', matchedByType: true };
  }

  if (
    t === 'settlement' ||
    t === 'weekly_settlement' ||
    t === 'settlement_hold' ||
    t === 'payout' ||
    t === 'refund' ||
    t === 'payment' ||
    t === 'cashier' ||
    t === 'bonus' ||
    t.startsWith('rakeback') ||
    t.startsWith('cashout') ||
    t.startsWith('credit_') ||
    t.startsWith('diamond')
  ) {
    return { glyph: 'money', bg: MONEY, dropdownIcon: '◉', matchedByType: true };
  }

  if (t.startsWith('tournament') || t.startsWith('late_reg') || t === 'nightly_invites') {
    return { glyph: 'trophy', bg: VIOLET, dropdownIcon: 'T', matchedByType: true };
  }

  if (
    t === 'achievement' ||
    t === 'level_up' ||
    t.startsWith('streak') ||
    t.startsWith('vip') ||
    t.startsWith('personal_assistant') ||
    t === 'academy_reminder'
  ) {
    return { glyph: 'star', bg: VIOLET, dropdownIcon: '★', matchedByType: true };
  }

  if (
    t === 'message' ||
    t === 'new_message' ||
    t === 'messenger_message' ||
    t === 'direct_message' ||
    t === 'dm' ||
    t === 'comment' ||
    t === 'mention' ||
    t === 'incoming_call' ||
    t === 'missed_call'
  ) {
    return { glyph: 'chat', bg: BLUE, dropdownIcon: '◈', matchedByType: true };
  }

  if (
    t.startsWith('friend') ||
    t === 'member_joined' ||
    t === 'new_follow' ||
    t === 'follow' ||
    t === 'follow_request' ||
    t === 'like'
  ) {
    return { glyph: 'person', bg: BLUE, dropdownIcon: '●', matchedByType: true };
  }

  if (t.endsWith('announcement') || t === 'club_updates' || t === 'club') {
    return { glyph: 'megaphone', bg: VIOLET, dropdownIcon: '♛', matchedByType: true };
  }

  // 3. Canonical mute-target taxonomy in notificationTypeMute.ts (covers every alias).
  const canonical = resolveNotificationMuteTarget({ type: t });
  if (canonical) {
    const mapped = categoryFromCanonicalKey(canonical.key);
    if (mapped) {
      return { ...mapped, matchedByType: true };
    }
  }

  // 4. Content fallback ONLY when `type` is empty or an unknown unenumerated string.
  const msg = (message || '').toLowerCase();
  if (msg.includes('seat')) {
    return { glyph: 'seat', bg: SEAT, dropdownIcon: '♠', matchedByType: false };
  }
  if (msg.includes('rake') || msg.includes('settlement')) {
    return { glyph: 'money', bg: MONEY, dropdownIcon: '◉', matchedByType: false };
  }
  if (msg.includes('tournament')) {
    return { glyph: 'trophy', bg: VIOLET, dropdownIcon: 'T', matchedByType: false };
  }

  return { glyph: 'bell', bg: STEEL, dropdownIcon: '○', matchedByType: false };
}

function humaniseSegment(segment: string): string {
  if (!segment) return segment;
  if (segment === segment.toLowerCase()) {
    return segment.charAt(0).toUpperCase() + segment.slice(1);
  }
  return segment;
}

function humaniseSnakeToken(token: string): string {
  const rawParts = token.split('_').filter(Boolean);
  if (rawParts.length < 2) return token;
  let parts = rawParts;
  if (parts[0]?.toLowerCase() === 'fn' && parts.length >= 3) {
    const second = parts[1]?.toLowerCase();
    parts =
      (second === 'ca' || second === 'sp') && parts.length >= 4 ? parts.slice(2) : parts.slice(1);
  }
  if (parts[0]?.toLowerCase() === 'all' && parts[1]?.toLowerCase() === 'in') {
    const rest = parts.slice(2).map(humaniseSegment);
    return ['All-In', ...rest].join(' ');
  }
  return parts.map(humaniseSegment).join(' ');
}

/**
 * Formats raw telemetry snake_case tokens (`All_In_Showdown` -> `All-In Showdown`,
 * `ledger_imbalance` -> `Ledger Imbalance`, `fn_ca_hand_gap_watch` -> `Hand Gap Watch`)
 * on system and operational alerts while preserving URLs, paths, internal-dot hostnames,
 * trailing ellipses (`...`), and all player or social notification copy verbatim.
 */
export function formatNotificationDisplayText(
  text: string | null | undefined,
  type: string | null | undefined,
  data?: Record<string, unknown> | null
): string {
  if (typeof text !== 'string' || !text) return text ?? '';
  if (!text.includes('_') || !isOperationalTelemetryNotification(type, data)) return text;

  return text.replace(/[^\s()[\]{}<>"',;:!?]+/g, (word) => {
    if (word.includes('/') || word.includes('://') || word.startsWith('@')) {
      return word;
    }
    const trailingDotsMatch = /\.+$/.exec(word);
    const trailingDots = trailingDotsMatch ? trailingDotsMatch[0] : '';
    const core = trailingDots ? word.slice(0, -trailingDots.length) : word;
    if (!/^[A-Za-z][A-Za-z0-9]*(?:_[A-Za-z0-9]+)+$/.test(core)) {
      return word;
    }
    return humaniseSnakeToken(core) + trailingDots;
  });
}
