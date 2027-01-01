import type { PromoStatus } from '../services/PromoStatusService';
import { formatWalletChips } from './format';
import { chipCents } from './cashierAmount';
import { sourceReviewHeld } from './promoPlayThroughVisibility';

import { DAY, centralDay, memberPromoTiming } from '../services/memberPromoTiming';
const zone = 'America/Chicago';
export const dateLabel = (s: string | null) =>
  s
    ? new Date(s).toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        timeZone: zone,
      })
    : 'None';
export const daysLabel = (n: number) => (n === 1 ? '1 Day' : n + ' Days');
export const chips = (v: number | null | undefined) =>
  v == null ? 'Unavailable' : formatWalletChips(v);

export function promoFacts(s: PromoStatus) {
  const { now, ageDays, agePercent, payout, payoutDays } = memberPromoTiming(s);
  const cooldown = !!s.cooldown_next_eligible_at && Date.parse(s.cooldown_next_eligible_at) > now;
  const held = sourceReviewHeld(s);
  const available = s.available_now;
  const checks = [
    { name: 'Promo Fees', met: s.fee_remaining === 0, info: chips(s.fee_remaining) + ' Left' },
    {
      name: 'Winnings Fees',
      met: s.total_fees_remaining <= s.fee_remaining,
      info: chips(chipCents(s.total_fees_remaining - s.fee_remaining)) + ' Left',
    },
    { name: 'Account Age', met: ageDays === 0, info: dateLabel(s.account_age_eligible_at) },
    { name: 'Cash Out Cooldown', met: !cooldown, info: dateLabel(s.cooldown_next_eligible_at) },
    { name: 'Pending Requests', met: s.pending_count === 0, info: String(s.pending_count) },
    {
      name: 'Minimum Cash Out',
      met: s.cashable >= s.min_cashout && s.cashable > 0,
      info: chips(s.min_cashout),
    },
    { name: 'Review Holds', met: held === 0, info: chips(held) },
    {
      name: 'Cashier Available',
      met: s.cashier_available,
      info: s.cashier_available ? 'Yes' : 'No',
    },
    {
      name: 'Lifetime Allowance',
      met:
        s.promo_remaining == null || (s.promo_remaining > 0 && s.promo_remaining >= s.min_cashout),
      info: s.promo_remaining == null ? 'No Active Cap' : chips(s.promo_remaining) + ' Left',
    },
    {
      name: 'Daily Allowance',
      met:
        !s.max_daily_cashout ||
        (s.max_daily_cashout > s.used_24h &&
          chipCents(s.max_daily_cashout - s.used_24h) >= s.min_cashout),
      info: s.max_daily_cashout
        ? chips(Math.max(0, chipCents(s.max_daily_cashout - s.used_24h))) + ' Left'
        : 'No Daily Cap',
    },
    {
      name: 'Per Request',
      met: !s.max_cashout_per_request || s.max_cashout_per_request >= s.min_cashout,
      info: s.max_cashout_per_request ? chips(s.max_cashout_per_request) : 'No Request Cap',
    },
    { name: 'Promo Payout Window', met: !payoutDays, info: dateLabel(s.payout_opens_at) },
  ];
  const title =
    !s.verified || available == null
      ? 'Verification Required'
      : available > 0
        ? 'Eligible To Request ' + chips(available) + ' Chips'
        : held > 0
          ? 'Restricted · Review Required'
          : s.fee_remaining > 0
            ? 'Fees Remaining'
            : ageDays || cooldown
              ? 'Waiting Period'
              : s.pending_count
                ? 'Request Pending'
                : s.total_fees_remaining > 0
                  ? 'Winnings Fees Remaining'
                  : 'Cash Out Unavailable';
  const rate = s.fee_days_30d && s.fee_credit_30d ? s.fee_credit_30d / s.fee_days_30d : 0;
  const estimate =
    rate > 0 && s.total_fees_remaining > 0 ? Math.ceil(s.total_fees_remaining / rate) : null;
  let estimatedPayout: string | null = null;
  if (estimate && payout && estimate < 36500) {
    const finish = new Date(centralDay(now) + estimate * DAY);
    const scheduled = new Date(payout);
    const next = Date.UTC(
      finish.getUTCFullYear(),
      finish.getUTCMonth() + Number(finish.getUTCDate() > scheduled.getUTCDate()),
      scheduled.getUTCDate()
    );
    estimatedPayout = new Date(Math.max(next, payout)).toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      timeZone: 'UTC',
    });
  }
  return {
    title,
    checks,
    ageDays,
    agePercent,
    payoutDays,
    rate,
    estimate,
    estimatedPayout,
    neededPerDay: payoutDays ? Math.ceil((s.total_fees_remaining * 100) / payoutDays) / 100 : null,
  };
}

export function promoDraft(s: PromoStatus) {
  const f = promoFacts(s);
  return [
    'Your promo status as of ' + dateLabel(s.computed_at) + ':',
    chips(s.promo_received) + ' chips received, ' + chips(s.locked) + ' still restricted.',
    chips(s.fee_remaining) +
      ' in fees left on promo chips and ' +
      chips(chipCents(s.total_fees_remaining - s.fee_remaining)) +
      ' on winnings (' +
      chips(s.total_fees_remaining) +
      ' total).',
    'Available to request now: ' + chips(s.available_now) + ' chips.',
    ...f.checks
      .filter(
        (c) => !c.met && !['Promo Fees', 'Winnings Fees', 'Promo Payout Window'].includes(c.name)
      )
      .map((c) => c.name + ': ' + c.info + '.'),
    s.payout_opens_at
      ? 'Earliest promo payout: ' +
        dateLabel(s.payout_opens_at) +
        ', if all requirements are met and the request is approved.'
      : 'Check Cashier for current availability.',
  ].join('\n');
}
