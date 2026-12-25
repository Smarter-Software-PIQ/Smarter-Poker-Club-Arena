import { runWithRequestDeadline } from '../utils/requestDeadline';
import { supabase } from '../lib/supabase';
import { isUUID, resolveClubUUID } from '../utils/clubIdResolver';

export interface PromoExpiringSoon48h {
  hasExpiring: boolean;
  amount: number;
  earliestExpiresAt: string | null;
  hoursRemaining: number | null;
  grantCount: number;
}

export interface PromoPlayThroughSummary {
  locked: number;
  wallet_locked?: number;
  agent_locked?: number;
  agent_wallet?: number | null;
  agent_cashable?: number | null;
  wallet_profit_locked?: number;
  agent_profit_locked?: number;
  profit_locked?: number;
  profit_fee_target?: number;
  profit_fee_progress?: number;
  profit_fee_remaining?: number;
  profit_percent?: number;
  /** Chips of the open promos already freed. */
  unlocked_so_far?: number;
  expired_locked?: number;
  integrity_available?: boolean;
  override_available?: boolean;
  integrity_review_available?: boolean;
  integrity_held?: number;
  agent_integrity_held?: number;
  integrity_total_held?: number;
  /** Fees left to the next quarter and the chips it frees; null when not sent. */
  next_unlock_fees?: number | null;
  next_unlock_chips?: number | null;
  open_grants: number;
  fee_target: number;
  fee_progress: number;
  fee_remaining: number;
  percent: number;
  wallet: number;
  cashable: number;
  next_expiry_at: string | null;
  refreshed_live?: boolean;
  computed_at?: string | null;
  expiring_soon_48h?: PromoExpiringSoon48h | null;
}

export interface CashoutTimelineItem {
  id: string;
  amount: number;
  status: string;
  playerNote: string | null;
  agentNote: string | null;
  createdAt: string;
  acknowledgedAt: string | null;
  completedAt: string | null;
  cancelledAt: string | null;
  updatedAt: string | null;
  payoutOpensAt?: string | null;
}

export interface PlayerCashoutTimeline {
  clubId: string;
  minCashout: number;
  cooldownHours: number;
  cooldownNextEligibleAt: string | null;
  lastApprovedAt: string | null;
  maxCashoutPerRequest: number | null;
  maxDailyCashout: number | null;
  used24h: number;
  pendingCount: number;
  hasPendingRequest: boolean;
  isPromoOnly?: boolean;
  accountCreatedAt?: string | null;
  accountAgeEligibleAt?: string | null;
  promoOnlyMaxCap?: number | null;
  promoOnlyRemainingCap?: number | null;
  /** A depositor holding unlocked promo money: what he can cash out on ordinary terms. */
  ownCashableNow?: number | null;
  promoPartOpensAt?: string | null;
  /** Net deposits that end the 10x limit, while it applies. */
  promoCapLiftsAtDeposit?: number | null;
  payoutSchedule?: '15th_of_month' | 'standard';
  payoutOpensAt?: string | null;
  items: CashoutTimelineItem[];
}

function parseOptionalFiniteNumber(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  if (
    (typeof value !== 'number' && typeof value !== 'string') ||
    (typeof value === 'string' && value.trim() === '')
  ) {
    return null;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function parseOptionalTimestamp(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) return null;
  return value;
}

export function parseExpiringSoon48h(raw: unknown): PromoExpiringSoon48h | null {
  if (!raw || typeof raw !== 'object') return null;
  const row = raw as Record<string, unknown>;
  const amount = parseOptionalFiniteNumber(row.amount);
  const grantCount = parseOptionalFiniteNumber(row.grant_count);
  if (amount === null || grantCount === null || !Number.isInteger(grantCount)) return null;
  const earliestExpiresAt = parseOptionalTimestamp(row.earliest_expires_at);
  const hoursRemaining = parseOptionalFiniteNumber(row.hours_remaining);
  const hasExpiring = row.has_expiring === true && amount > 0 && grantCount > 0;
  return {
    hasExpiring,
    amount,
    earliestExpiresAt,
    hoursRemaining,
    grantCount,
  };
}

/** Missing or malformed money is unavailable, never an invented zero. */
export function parsePromoPlayThrough(raw: unknown): PromoPlayThroughSummary {
  if (!raw || typeof raw !== 'object') throw new Error('Promo Progress Is Unavailable');
  const row = raw as Record<string, unknown>;
  if (row.success !== true) throw new Error('Promo Progress Could Not Be Read');
  const fields = [
    'locked',
    'open_grants',
    'fee_target',
    'fee_progress',
    'fee_remaining',
    'percent',
    'wallet',
    'cashable',
  ] as const;
  const result = {} as PromoPlayThroughSummary;
  for (const key of fields) {
    const value = row[key];
    if (
      (typeof value !== 'number' && typeof value !== 'string') ||
      (typeof value === 'string' && value.trim() === '') ||
      !Number.isFinite(Number(value)) ||
      Number(value) < 0
    ) {
      throw new Error('Promo Progress Is Unavailable');
    }
    result[key] = Number(value);
  }
  for (const key of ['next_unlock_fees', 'next_unlock_chips'] as const) {
    result[key] = parseOptionalFiniteNumber(row[key]);
  }
  for (const key of ['override_available', 'integrity_review_available'] as const) {
    if (row[key] !== undefined && typeof row[key] !== 'boolean')
      throw new Error('Promo Support Is Unavailable');
    result[key] = row[key] === true;
  }
  result.integrity_available =
    row.integrity_held !== undefined && row.agent_integrity_held !== undefined;
  for (const key of [
    'integrity_held',
    'agent_integrity_held',
    'integrity_total_held',
    'expired_locked',
    'wallet_locked',
    'agent_locked',
    'wallet_profit_locked',
    'agent_profit_locked',
    'profit_locked',
    'profit_fee_target',
    'profit_fee_progress',
    'profit_fee_remaining',
    'profit_percent',
    'unlocked_so_far',
  ] as const) {
    // Missing position-specific fields never borrow aggregate grant custody.
    const value = row[key] === undefined ? 0 : row[key];
    if (
      (typeof value !== 'number' && typeof value !== 'string') ||
      (typeof value === 'string' && value.trim() === '') ||
      !Number.isFinite(Number(value)) ||
      Number(value) < 0
    )
      throw new Error(
        key === 'expired_locked'
          ? 'Expired Promo Is Unavailable'
          : key.startsWith('integrity_') || key === 'agent_integrity_held'
            ? 'Review Hold Is Unavailable'
            : 'Promo Progress Is Unavailable'
      );
    result[key] = Number(value);
  }
  for (const key of ['agent_wallet', 'agent_cashable'] as const) {
    const value = row[key];
    if (value === undefined || value === null) {
      result[key] = null;
    } else if (
      (typeof value !== 'number' && typeof value !== 'string') ||
      (typeof value === 'string' && value.trim() === '') ||
      !Number.isFinite(Number(value)) ||
      Number(value) < 0
    ) {
      throw new Error('Agent Wallet Is Unavailable');
    } else result[key] = Number(value);
  }
  if (
    (result.agent_wallet === null) !== (result.agent_cashable === null) ||
    (result.agent_cashable ?? 0) > (result.agent_wallet ?? 0)
  )
    throw new Error('Agent Wallet Is Unavailable');
  if (
    (result.profit_percent ?? 0) > 100 ||
    (result.profit_fee_progress ?? 0) > (result.profit_fee_target ?? 0) ||
    result.percent > 100 ||
    !Number.isInteger(result.open_grants) ||
    result.cashable > result.wallet ||
    result.fee_progress > result.fee_target
  ) {
    throw new Error('Promo Progress Is Unavailable');
  }
  if (
    row.next_expiry_at !== null &&
    (typeof row.next_expiry_at !== 'string' || !Number.isFinite(Date.parse(row.next_expiry_at)))
  ) {
    throw new Error('Promo Expiry Is Unavailable');
  }
  result.next_expiry_at = row.next_expiry_at as string | null;
  if (typeof row.refreshed_live === 'boolean') {
    result.refreshed_live = row.refreshed_live;
  }
  if (row.computed_at !== undefined) {
    result.computed_at = parseOptionalTimestamp(row.computed_at);
  }
  if (row.expiring_soon_48h !== undefined) {
    result.expiring_soon_48h = parseExpiringSoon48h(row.expiring_soon_48h);
  }
  return result;
}

export function parsePlayerCashoutTimeline(raw: unknown): PlayerCashoutTimeline {
  if (!raw || typeof raw !== 'object') throw new Error('Cash-Out Timeline Is Unavailable');
  const row = raw as Record<string, unknown>;
  if (row.success !== true) throw new Error('Cash-Out Timeline Could Not Be Read');
  const clubId = typeof row.club_id === 'string' ? row.club_id : '';
  const minCashout = parseOptionalFiniteNumber(row.min_cashout);
  const cooldownHours = parseOptionalFiniteNumber(row.cooldown_hours);
  const used24h = parseOptionalFiniteNumber(row.used_24h);
  const pendingCount = parseOptionalFiniteNumber(
    row.pending_count ?? (row.has_pending_request ? 1 : 0)
  );
  if (
    !clubId ||
    minCashout === null ||
    cooldownHours === null ||
    used24h === null ||
    pendingCount === null ||
    !Number.isInteger(cooldownHours) ||
    !Number.isInteger(pendingCount)
  ) {
    throw new Error('Cash-Out Timeline Is Unavailable');
  }

  const rawItems = Array.isArray(row.items) ? row.items : [];
  const items: CashoutTimelineItem[] = [];
  for (const entry of rawItems) {
    if (!entry || typeof entry !== 'object') continue;
    const item = entry as Record<string, unknown>;
    const id = typeof item.id === 'string' ? item.id : '';
    const amount = parseOptionalFiniteNumber(item.amount);
    const status = typeof item.status === 'string' ? item.status : '';
    const createdAt = parseOptionalTimestamp(item.created_at);
    if (!id || amount === null || !status || !createdAt) continue;
    items.push({
      id,
      amount,
      status,
      playerNote: typeof item.player_note === 'string' ? item.player_note : null,
      agentNote: typeof item.agent_note === 'string' ? item.agent_note : null,
      createdAt,
      acknowledgedAt: parseOptionalTimestamp(item.acknowledged_at),
      completedAt: parseOptionalTimestamp(item.completed_at),
      cancelledAt: parseOptionalTimestamp(item.cancelled_at),
      updatedAt: parseOptionalTimestamp(item.updated_at),
      payoutOpensAt: parseOptionalTimestamp(item.payout_opens_at),
    });
  }

  const maxPerRequest = parseOptionalFiniteNumber(row.max_cashout_per_request);
  const maxDaily = parseOptionalFiniteNumber(row.max_daily_cashout);
  const isPromoOnly = row.is_promo_only === true;
  const accountCreatedAt = parseOptionalTimestamp(row.account_created_at);
  const accountAgeEligibleAt = parseOptionalTimestamp(row.account_age_eligible_at);
  const promoOnlyMaxCap = parseOptionalFiniteNumber(row.promo_only_max_cap);
  const promoOnlyRemainingCap = parseOptionalFiniteNumber(row.promo_only_remaining_cap);
  const payoutSchedule: '15th_of_month' | 'standard' =
    row.payout_schedule === '15th_of_month' ? '15th_of_month' : 'standard';

  return {
    clubId,
    minCashout,
    cooldownHours,
    cooldownNextEligibleAt: parseOptionalTimestamp(row.cooldown_next_eligible_at),
    lastApprovedAt: parseOptionalTimestamp(row.last_approved_at),
    maxCashoutPerRequest: maxPerRequest !== null && maxPerRequest > 0 ? maxPerRequest : null,
    maxDailyCashout: maxDaily !== null && maxDaily > 0 ? maxDaily : null,
    used24h,
    pendingCount,
    hasPendingRequest: row.has_pending_request === true || pendingCount > 0,
    isPromoOnly,
    accountCreatedAt,
    accountAgeEligibleAt,
    promoOnlyMaxCap,
    promoOnlyRemainingCap,
    ownCashableNow: parseOptionalFiniteNumber(row.own_cashable_now),
    promoPartOpensAt: parseOptionalTimestamp(row.promo_part_opens_at),
    promoCapLiftsAtDeposit: parseOptionalFiniteNumber(row.promo_cap_lifts_at_deposit),
    payoutSchedule,
    payoutOpensAt: parseOptionalTimestamp(row.payout_opens_at),
    items,
  };
}

export async function readMyPromoPlayThrough(
  clubId: string,
  signal?: AbortSignal
): Promise<PromoPlayThroughSummary> {
  const clubUUID = await resolveClubUUID(clubId);
  if (!isUUID(clubUUID)) throw new Error('That Club Could Not Be Resolved');
  const { data, error } = await runWithRequestDeadline(
    (requestSignal) =>
      supabase
        .rpc('fn_ca_my_promo_play_through', { p_club_id: clubUUID })
        .setHeader('x-ca-promo-request', 'explicit')
        .abortSignal(requestSignal),
    { signal }
  );
  if (error) throw error;
  return parsePromoPlayThrough(data);
}

/** Hands every locked promo in this club back to its fund. The server decides what that is. */
export async function giveUpMyPromo(clubId: string): Promise<void> {
  const clubUUID = await resolveClubUUID(clubId);
  if (!isUUID(clubUUID)) throw new Error('That Club Could Not Be Resolved');
  const { data, error } = await supabase.rpc('fn_ca_give_up_promo', { p_club_id: clubUUID });
  if (error) {
    throw new Error(
      error.hint === 'promo_in_play'
        ? error.message
        : 'The Promo Could Not Be Given Up. Refresh And Try Again.'
    );
  }
  const answer = (data ?? {}) as { success?: boolean; error?: string };
  if (answer.success !== true)
    throw new Error(answer.error ?? 'The Promo Could Not Be Given Up. Refresh And Try Again.');
}

/**
 * Rate-limited live refresh (max 1 live cache recomputation per 30s server-side).
 * Falls back cleanly to readMyPromoPlayThrough if the refresh RPC is unavailable.
 */
export async function refreshMyPromoPlayThrough(
  clubId: string,
  signal?: AbortSignal
): Promise<PromoPlayThroughSummary> {
  const clubUUID = await resolveClubUUID(clubId);
  if (!isUUID(clubUUID)) throw new Error('That Club Could Not Be Resolved');
  try {
    const { data, error } = await runWithRequestDeadline(
      (requestSignal) =>
        supabase
          .rpc('fn_ca_my_promo_play_through_refresh', { p_club_id: clubUUID })
          .setHeader('x-ca-promo-request', 'explicit')
          .abortSignal(requestSignal),
      { signal }
    );
    if (error) throw error;
    return parsePromoPlayThrough(data);
  } catch (err) {
    if (signal?.aborted) throw err;
    return readMyPromoPlayThrough(clubId, signal);
  }
}

export async function readMyCashoutTimeline(
  clubId: string,
  limit = 10,
  signal?: AbortSignal
): Promise<PlayerCashoutTimeline> {
  const clubUUID = await resolveClubUUID(clubId);
  if (!isUUID(clubUUID)) throw new Error('That Club Could Not Be Resolved');
  const clampedLimit = Math.min(25, Math.max(1, Math.trunc(Number(limit) || 10)));
  const { data, error } = await runWithRequestDeadline(
    (requestSignal) =>
      supabase
        .rpc('fn_ca_my_cashout_timeline', { p_club_id: clubUUID, p_limit: clampedLimit })
        .abortSignal(requestSignal),
    { signal }
  );
  if (error) throw error;
  return parsePlayerCashoutTimeline(data);
}

const POST_SESSION_REFRESH_THROTTLE_MS = 30_000;
const postSessionRefreshAt = new Map<string, number>();

export function resetPostSessionPromoRefreshThrottle(): void {
  postSessionRefreshAt.clear();
}

/**
 * Lightweight 30-second client-throttled non-blocking refresh fired on table exit
 * so the player's Cashier/Wallet progress is already warm before they open it.
 */
export function triggerPostSessionPromoRefresh(clubId: string | null | undefined): void {
  if (!clubId || typeof clubId !== 'string') return;
  const now = Date.now();
  const last = postSessionRefreshAt.get(clubId) ?? 0;
  if (now - last < POST_SESSION_REFRESH_THROTTLE_MS) return;
  postSessionRefreshAt.set(clubId, now);
  void refreshMyPromoPlayThrough(clubId).catch(() => {
    // Non-blocking best-effort warmup; never interrupt table exit.
  });
}

export async function readMemberPromoPlayThrough(
  clubId: string,
  userIds: readonly string[],
  signal?: AbortSignal
): Promise<Record<string, PromoPlayThroughSummary>> {
  if (userIds.length === 0) return {};
  if (userIds.length > 100 || userIds.some((id) => !isUUID(id)))
    throw new Error('Choose Up To 100 Members');
  const { data, error } = await runWithRequestDeadline(
    (requestSignal) =>
      supabase
        .rpc('fn_ca_members_promo_play_through', {
          p_club_id: clubId,
          p_user_ids: [...userIds],
        })
        .setHeader('x-ca-promo-request', 'explicit')
        .abortSignal(requestSignal),
    { signal }
  );
  if (error) throw error;
  if (data?.success !== true || !data.members || typeof data.members !== 'object') {
    throw new Error('Promo Progress Could Not Be Read');
  }
  const members: Record<string, PromoPlayThroughSummary> = {};
  for (const id of userIds) {
    if (data.members[id]) members[id] = parsePromoPlayThrough(data.members[id]);
  }
  return members;
}

/** Existing owner/admin door records its actor and required reason atomically. */
export async function overrideMemberPromoPlayThrough(
  clubId: string,
  userId: string,
  reason: string
) {
  if (!isUUID(clubId) || !isUUID(userId) || !reason.trim())
    throw new Error('A Member And An Unlock Reason Are Required');
  const { data, error } = await runWithRequestDeadline((signal) =>
    supabase
      .rpc('fn_ca_promo_play_through_override', {
        p_club_id: clubId,
        p_user_id: userId,
        p_note: reason.trim(),
      })
      .abortSignal(signal)
  );
  if (error) throw error;
  if (data?.success !== true) throw new Error(data?.error || 'Promo Unlock Could Not Be Confirmed');
  return data;
}
