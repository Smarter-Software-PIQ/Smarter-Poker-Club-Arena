import { supabase } from '../lib/supabase';
import { isUUID, resolveClubUUID } from '../utils/clubIdResolver';
import { runWithRequestDeadline } from '../utils/requestDeadline';
import { chipCents, sumChips } from '../utils/cashierAmount';
import { parsePromoPlayThrough, type PromoPlayThroughSummary } from './PromoPlayThroughService';

const figures = [
  'fee_times',
  'qualifying_fees',
  'principal_fee_credit',
  'promo_received',
  'total_fees_remaining',
  'min_cashout',
  'pending_count',
  'used_24h',
] as const;
const optional = [
  'ordinary_cashable',
  'promo_cleared_due',
  'max_cashout_per_request',
  'max_daily_cashout',
  'promo_cap',
  'promo_used',
  'promo_remaining',
  'cap_lifts_at_deposit',
  'net_deposits',
  'deposit_balance',
  'unrestricted_winnings',
  'available_now',
  'after_promo_fees',
  'after_all_fees',
  'after_all_restrictions',
  'fee_credit_30d',
  'fee_days_30d',
] as const;
const dates = [
  'account_created_at',
  'account_age_eligible_at',
  'cooldown_next_eligible_at',
  'payout_opens_at',
] as const;
export type PromoStatus = PromoPlayThroughSummary &
  Record<(typeof figures)[number], number> &
  Record<(typeof optional)[number], number | null> &
  Record<(typeof dates)[number], string | null> & {
    verified: boolean;
    cashier_available: boolean;
    computed_at: string;
    clubId: string;
    userId: string;
  };

function figure(raw: unknown) {
  if (
    (typeof raw !== 'number' && (typeof raw !== 'string' || !/^\d+(?:\.\d+)?$/.test(raw))) ||
    !Number.isFinite(Number(raw)) ||
    Number(raw) < 0
  )
    throw new Error('Verification Required');
  return Number(raw);
}
export function parsePromoStatus(raw: unknown, clubId: string, userId: string): PromoStatus {
  const base = parsePromoPlayThrough(raw);
  const row = raw as Record<string, unknown>;
  if (
    !base.computed_at ||
    !Number.isFinite(Date.parse(base.computed_at)) ||
    typeof row.cashier_available !== 'boolean'
  )
    throw new Error('Verification Required');
  const result = {
    ...base,
    clubId,
    userId,
    verified: row.verified === true,
    cashier_available: row.cashier_available,
  } as PromoStatus;
  for (const k of figures) result[k] = figure(row[k]);
  for (const k of optional) result[k] = row[k] == null ? null : figure(row[k]);
  for (const k of dates) {
    const value = row[k];
    if (value !== null && (typeof value !== 'string' || !Number.isFinite(Date.parse(value))))
      throw new Error('Verification Required');
    result[k] = value;
  }
  // profit_fee_remaining in older summaries includes principal. Never add it twice.
  const separate = base.winnings_fee_remaining;
  const total =
    separate == null
      ? Math.max(base.fee_remaining, base.profit_fee_remaining ?? 0)
      : sumChips([base.fee_remaining, separate]);
  if (
    base.winnings_fee_remaining == null ||
    base.winnings_fee_progress == null ||
    base.winnings_fee_target == null ||
    sumChips([base.winnings_fee_progress, base.winnings_fee_remaining]) !==
      chipCents(base.winnings_fee_target) ||
    result.ordinary_cashable == null ||
    result.promo_cleared_due == null ||
    sumChips([result.ordinary_cashable, result.promo_cleared_due]) !== chipCents(base.cashable) ||
    chipCents(total) !== chipCents(result.total_fees_remaining) ||
    chipCents(base.fee_target) !== sumChips([base.fee_progress, base.fee_remaining]) ||
    (result.available_now ?? 0) > base.cashable ||
    !Number.isInteger(result.pending_count) ||
    (result.promo_remaining != null &&
      result.promo_cap != null &&
      result.promo_remaining > result.promo_cap) ||
    (result.promo_received > 0 && (!result.account_created_at || !result.account_age_eligible_at))
  )
    result.verified = false;
  return result;
}

export async function readPromoStatus(
  clubId: string,
  userId: string,
  signal?: AbortSignal
): Promise<PromoStatus> {
  const id = isUUID(clubId) ? clubId : await resolveClubUUID(clubId);
  if (!id || !isUUID(id) || !isUUID(userId)) throw new Error('Choose A Club Member');
  const { data, error } = await runWithRequestDeadline(
    (request) =>
      supabase
        .rpc('fn_ca_member_promo_status', { p_club_id: id, p_user_id: userId })
        .setHeader('x-ca-promo-request', 'explicit')
        .abortSignal(request),
    { signal }
  );
  if (error) throw error;
  return parsePromoStatus(data, id, userId);
}
