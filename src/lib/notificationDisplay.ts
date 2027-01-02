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

export const CLUB_ARENA_BASE_PATH = '/hub/club-arena';

/**
 * Strips `/hub/club-arena` only on an exact segment boundary (`/hub/club-arena`
 * or `/hub/club-arena[/?#]`) so `/hub/club-arena/tournaments/1` becomes
 * `/tournaments/1` while sibling hub routes such as `/hub/club-arena-guide`
 * return `null` and leave for World Hub.
 */
export function stripClubArenaBasePrefix(rawPath: string): string | null {
  const path = rawPath.trim();
  if (
    path === CLUB_ARENA_BASE_PATH ||
    path.startsWith(`${CLUB_ARENA_BASE_PATH}/`) ||
    path.startsWith(`${CLUB_ARENA_BASE_PATH}?`) ||
    path.startsWith(`${CLUB_ARENA_BASE_PATH}#`)
  ) {
    return path.slice(CLUB_ARENA_BASE_PATH.length) || '/';
  }
  return null;
}

const IN_APP_CLUB_ARENA_TOP_ROUTES = new Set([
  'achievements',
  'admin',
  'advertise',
  'agent-dashboard',
  'agent-management',
  'agent-portal',
  'analytics',
  'anti-cheat',
  'bankroll-challenge',
  'bonus-replay',
  'bonuses',
  'cashier',
  'challenges',
  'chip-review',
  'clubs',
  'clubs-list',
  'commerce-desk',
  'community',
  'credit-admin',
  'data',
  'diamond-staff-desk',
  'disputes',
  'engine',
  'features',
  'financial-admin',
  'financial-alerts',
  'financial-health',
  'financial-incidents',
  'flash-pool',
  'friends',
  'h',
  'hand-history',
  'hands',
  'health',
  'help',
  'history',
  'house-ads',
  'hud-staff-desk',
  'i',
  'invite',
  'jackpot',
  'leaderboard',
  'legal',
  'lightning',
  'marketplace',
  'messages',
  'money-freeze',
  'notification-center',
  'notifications',
  'play',
  'player-sessions',
  'players',
  'profile',
  'promotions',
  'rabbit-hunt-desk',
  'rakeback',
  'rakeback-dashboard',
  'rate-audit',
  'replay',
  'report',
  'rewards',
  'search',
  'session-history',
  'settings',
  'settlement-dashboard',
  'settlement-history',
  'share',
  'smarter-hud',
  'stats',
  'table',
  'tournament',
  'tournament-health',
  'tournament-lobby',
  'tournament-results',
  'tournaments',
  'transactions',
  'union-dashboard',
  'union-games',
  'unions',
  'vip',
  'waitlist',
  'wallet',
  'welcome-messages',
  'xmtt',
]);

/**
 * True when `rawPath` is a relative in-app Club Arena route declared in
 * `src/App.tsx` (written without the `/hub/club-arena` basename).
 */
export function isInAppClubArenaRoute(rawPath: string): boolean {
  const path = rawPath.trim();
  if (!path.startsWith('/') || path.startsWith('//')) return false;
  const firstSegment = path.slice(1).split(/[/?#]/, 1)[0] ?? '';
  return firstSegment.length > 0 && IN_APP_CLUB_ARENA_TOP_ROUTES.has(firstSegment);
}

/**
 * Where a tapped notification goes inside this app, or null when World Hub serves it.
 *
 * A club has one address here, `/clubs/<id>`. The weekly rakeback notice and the promo heater alert were
 * written with `/club/<id>`. Under this app that is no page, and without the app's prefix it is World Hub's
 * page for a card room, which answers a club's id with "Venue Not Found". The notice names its club in
 * `data.club_id`, so the two are told apart by that.
 */
export function notificationArenaRoute(
  rawPath: string,
  data?: Record<string, unknown> | null
): string | null {
  const stripped = stripClubArenaBasePrefix(rawPath);
  const path = stripped ?? rawPath.trim();
  const club = /^\/club\/([^/?#]+)/.exec(path);
  if (club && (stripped !== null || club[1] === (data?.club_id ?? data?.clubId)))
    return path.replace('/club/', '/clubs/');
  return stripped !== null || isInAppClubArenaRoute(path) ? path : null;
}

/**
 * True when `hostname` belongs to the same Smarter.Poker app origin
 * (`currentHostname`, `smarter.poker`, or `www.smarter.poker`) so notification
 * taps keep navigation inside the Smarter.Poker SPA/Hub instead of opening an
 * external browser tab.
 */
export function isSameSmarterPokerHost(hostname: string, currentHostname?: string): boolean {
  const normalized = (hostname || '').trim().toLowerCase();
  if (!normalized) return false;
  const current = (
    currentHostname ?? (typeof window !== 'undefined' ? window.location.hostname : '')
  )
    .trim()
    .toLowerCase();
  return (
    (current.length > 0 && normalized === current) ||
    normalized === 'smarter.poker' ||
    normalized === 'www.smarter.poker'
  );
}

export type OperationalResolutionStatus = 'resolved' | 'open';

export function resolveOperationalResolutionStatus(
  input?: {
    operational_resolution?: { status?: unknown } | null;
    data?: Record<string, unknown> | null;
  } | null
): OperationalResolutionStatus | null {
  const directStatus = input?.operational_resolution?.status;
  const nested =
    input?.data &&
    typeof input.data === 'object' &&
    !Array.isArray(input.data) &&
    input.data.operational_resolution &&
    typeof input.data.operational_resolution === 'object' &&
    !Array.isArray(input.data.operational_resolution)
      ? (input.data.operational_resolution as { status?: unknown })
      : null;
  const raw = directStatus ?? nested?.status;
  if (typeof raw !== 'string') return null;
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'resolved') return 'resolved';
  if (normalized === 'open') return 'open';
  return null;
}

const SYSTEM_TYPES = new Set([
  'system',
  'operational_alert',
  'admin_alert',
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
  if (data && typeof data === 'object') {
    if (typeof data.source === 'string') {
      const source = data.source.trim();
      if (
        source === 'owner-real-alert' ||
        source === 'owner-route-reader-silence' ||
        source === 'owner-attention'
      ) {
        return true;
      }
    }
    if (typeof data.alert_store === 'string' && data.alert_store.trim().length > 0) {
      return true;
    }
    if (resolveOperationalResolutionStatus({ data }) !== null) {
      return true;
    }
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
    case 'home_game_review':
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
    case 'home_host_tips':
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
    t.startsWith('referral_rakeback') ||
    t === 'referral_verify_to_be_paid' ||
    t === 'referral_treasury_shortfall' ||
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
    t.startsWith('referral_') ||
    t.startsWith('agent_upgrade') ||
    t.startsWith('friend') ||
    t === 'member_joined' ||
    t === 'member_attention' ||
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

const PRESERVED_DOTTED_SUFFIX_RE =
  /\.(?:sql|ts|tsx|js|jsx|mjs|cjs|json|md|yml|yaml|css|html|sh|py|toml|csv|log|txt|com|net|org|io|dev|app|poker|gov|edu)$/i;
const REPO_PATH_PREFIX_RE = /^(?:src|server|supabase|tests|docs|scripts|public)\//;
const SNAKE_TOKEN_RE = /^[A-Za-z][A-Za-z0-9]*(?:_[A-Za-z0-9]+)+$/;

/**
 * Removes bracketed internal table/tournament UUID engineering tags
 * (`[table 7a8db697-...]`, `[tournament 18f7c294-...]`) from player/staff
 * notification copy while collapsing any leading space left behind.
 */
export function stripInternalEngineeringTokens(text: string): string {
  if (!text) return text;
  return text.replace(/\s*\[(?:table|tournament)\s+[0-9a-f-]{6,36}\]/gi, '').replace(/^\s+/, '');
}

function humaniseAtomicOrCompoundToken(core: string): string {
  if (SNAKE_TOKEN_RE.test(core)) {
    return humaniseSnakeToken(core);
  }
  // Handle `key=snake_value` or `snake_key=snake_value` telemetry pairs.
  if (core.includes('=')) {
    const eqParts = core.split('=');
    if (eqParts.some((part) => SNAKE_TOKEN_RE.test(part))) {
      return eqParts
        .map((part) => (SNAKE_TOKEN_RE.test(part) ? humaniseSnakeToken(part) : part))
        .join('=');
    }
    return core;
  }
  // Handle slash-separated telemetry compounds (`cash_bust/all_in_showdown`)
  // while preserving filesystem/repo paths (`server/src/hand_history.ts`).
  if (core.includes('/')) {
    if (REPO_PATH_PREFIX_RE.test(core) || PRESERVED_DOTTED_SUFFIX_RE.test(core)) {
      return core;
    }
    const slashParts = core.split('/');
    if (
      slashParts.every((part) => part.length > 0 && !part.includes('.')) &&
      slashParts.some((part) => SNAKE_TOKEN_RE.test(part))
    ) {
      return slashParts
        .map((part) => (SNAKE_TOKEN_RE.test(part) ? humaniseSnakeToken(part) : part))
        .join('/');
    }
    return core;
  }
  // Handle dotted module/telemetry identifiers (`Tournament.final_table_count_unavailable`)
  // while preserving `.sql` / code filenames and domain hostnames.
  if (core.includes('.')) {
    if (PRESERVED_DOTTED_SUFFIX_RE.test(core)) {
      return core;
    }
    const dotParts = core.split('.');
    if (dotParts.some((part) => SNAKE_TOKEN_RE.test(part))) {
      return dotParts
        .map((part) => (SNAKE_TOKEN_RE.test(part) ? humaniseSnakeToken(part) : part))
        .join('.');
    }
  }
  return core;
}

/**
 * Strips bracketed `[table ...]` / `[tournament ...]` engineering tokens and
 * formats raw telemetry snake_case tokens (`All_In_Showdown` -> `All-In Showdown`,
 * `ledger_imbalance` -> `Ledger Imbalance`, `fn_ca_hand_gap_watch` -> `Hand Gap Watch`,
 * plus `.` / `=` / `/`-adjacent telemetry tokens) on system and operational alerts
 * while preserving URLs, route/file paths, emails, `@handles`, `.sql` filenames,
 * internal-dot hostnames, trailing ellipses (`...`), and player/social copy verbatim.
 */
export function formatNotificationDisplayText(
  text: string | null | undefined,
  type: string | null | undefined,
  data?: Record<string, unknown> | null,
  operationalResolution?: { status?: unknown } | null
): string {
  if (typeof text !== 'string' || !text) return text ?? '';
  let cleaned = stripInternalEngineeringTokens(text);
  const resolutionStatus = resolveOperationalResolutionStatus({
    operational_resolution: operationalResolution,
    data,
  });
  if (resolutionStatus === 'resolved') {
    cleaned = cleaned.replace(
      /It is still open and waiting for your review\.?(\s*)$/i,
      (_match, trailingWs: string) => `Resolved.${trailingWs}`
    );
  }
  if (
    !cleaned.includes('_') ||
    (!isOperationalTelemetryNotification(type, data) && resolutionStatus === null)
  ) {
    return cleaned;
  }

  return cleaned.replace(/[^\s()[\]{}<>"',;]+/g, (word) => {
    if (
      word.includes('://') ||
      word.startsWith('/') ||
      word.startsWith('./') ||
      word.startsWith('../') ||
      word.includes('@')
    ) {
      return word;
    }
    const trailingPunctMatch = /[.!?:]+$/.exec(word);
    const trailingPunct = trailingPunctMatch ? trailingPunctMatch[0] : '';
    const core = trailingPunct ? word.slice(0, -trailingPunct.length) : word;
    if (!core.includes('_')) return word;
    const formatted = core
      .split(/([:?])/)
      .map((segment) =>
        segment === ':' || segment === '?' || !segment.includes('_')
          ? segment
          : humaniseAtomicOrCompoundToken(segment)
      )
      .join('');
    return formatted === core ? word : formatted + trailingPunct;
  });
}

/**
 * Resolves the display title for a bell notification.
 * Keeps DB `title = 'Tables Have Stopped Dealing'` intact for the World Hub
 * push guard, while showing `'Tournament Did Not Start'` in the Club Arena
 * bell when `data.alert === 'TournamentNeverStarted'`.
 */
export function resolveNotificationDisplayTitle(
  title: string | null | undefined,
  type: string | null | undefined,
  data?: Record<string, unknown> | null,
  operationalResolution?: { status?: unknown } | null
): string {
  if (
    title === 'Tables Have Stopped Dealing' &&
    data &&
    typeof data === 'object' &&
    data.alert === 'TournamentNeverStarted'
  ) {
    return 'Tournament Did Not Start';
  }
  return formatNotificationDisplayText(title, type, data, operationalResolution);
}

export interface GroupableBellNotification {
  id: string;
  type: string;
  title: string;
  message: string;
  data?: Record<string, any>;
  isRead: boolean;
  createdAt: string;
  groupedIds?: string[];
  groupedCount?: number;
}

const PROMO_RECEIVED_SOURCE_RE = /^You Received ([0-9]+(?:\.[0-9]+)?) Free Chips? From ([^.]+)\./i;

function extractPromoReceivedGroupInfo(
  n: GroupableBellNotification
): { source: string; amount: number } | null {
  if (n.type !== 'promo_play_through' || n.title !== 'Promo Chips Received') return null;
  const match = PROMO_RECEIVED_SOURCE_RE.exec(n.message || '');
  if (!match) return null;
  const parsedFromData = Number(n.data?.principal);
  const amount =
    Number.isFinite(parsedFromData) && parsedFromData > 0 ? parsedFromData : Number(match[1]);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const source = match[2].trim();
  if (!source) return null;
  return { source, amount };
}

function formatCompactChipAmount(amount: number): string {
  const rounded = Math.round(amount * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2).replace(/0$/, '');
}

/**
 * Collapses consecutive `promo_play_through` "Promo Chips Received" notifications
 * from the same source (for example repeated Diamond Spins wins) into a single
 * summary row in the bell dropdown, preserving every underlying id so marking
 * read or clicking marks the whole group read.
 */
export function groupConsecutivePromoNotifications<T extends GroupableBellNotification>(
  items: readonly T[]
): T[] {
  const out: T[] = [];
  let i = 0;
  while (i < items.length) {
    const first = items[i];
    const firstInfo = extractPromoReceivedGroupInfo(first);
    if (!firstInfo) {
      out.push(first);
      i++;
      continue;
    }
    let j = i + 1;
    let totalAmount = firstInfo.amount;
    const groupedIds = [first.id];
    let allRead = first.isRead;
    while (j < items.length) {
      const next = items[j];
      const nextInfo = extractPromoReceivedGroupInfo(next);
      if (!nextInfo || nextInfo.source.toLowerCase() !== firstInfo.source.toLowerCase()) break;
      totalAmount += nextInfo.amount;
      groupedIds.push(next.id);
      if (!next.isRead) allRead = false;
      j++;
    }
    if (groupedIds.length === 1) {
      out.push(first);
    } else {
      const totalStr = formatCompactChipAmount(totalAmount);
      const unit = Math.round(totalAmount * 100) === 100 ? 'Free Chip' : 'Free Chips';
      out.push({
        ...first,
        isRead: allRead,
        groupedIds,
        groupedCount: groupedIds.length,
        message: `${groupedIds.length} Wins From ${firstInfo.source} (+${totalStr} ${unit} Total). They Were Added To Your Wallet And You Can Play With Them Right Now.`,
      });
    }
    i = j;
  }
  return out;
}
