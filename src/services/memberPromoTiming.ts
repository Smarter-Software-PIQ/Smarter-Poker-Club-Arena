const calendar = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Chicago',
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
});
export const DAY = 86_400_000;
export function centralDay(ms: number) {
  const [month, date, year] = calendar.format(ms).split('/').map(Number);
  return Date.UTC(year, month - 1, date);
}
// Age ends at an instant. Payment opens for a Chicago calendar day, even
// when a DST change makes the interval between midnights 23 or 25 hours.
export function memberPromoTiming(s: {
  computed_at: string;
  account_created_at: string | null;
  account_age_eligible_at: string | null;
  payout_opens_at: string | null;
}) {
  const now = Date.parse(s.computed_at);
  const ageEnd = s.account_age_eligible_at ? Date.parse(s.account_age_eligible_at) : now;
  const joined = s.account_created_at ? Date.parse(s.account_created_at) : ageEnd;
  const payout = s.payout_opens_at ? Date.parse(s.payout_opens_at) : null;
  if (![now, ageEnd, joined, payout ?? now].every(Number.isFinite))
    throw new Error('Verification Required');
  const ageDays = Math.max(0, Math.ceil((ageEnd - now) / DAY));
  const agePercent =
    ageDays === 0
      ? 100
      : Math.max(
          0,
          Math.min(99, Math.floor(((now - joined) / Math.max(1, ageEnd - joined)) * 100))
        );
  const payoutDays =
    payout == null ? null : Math.max(0, (centralDay(payout) - centralDay(now)) / DAY);
  return {
    now,
    ageDays,
    agePercent,
    payout: payout == null ? null : centralDay(payout),
    payoutDays,
  };
}
