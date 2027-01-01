import { expect, it } from 'vitest';
import { memberPromoTiming } from '../../src/services/memberPromoTiming';
const timing = (
  computed_at: string,
  account_age_eligible_at: string,
  payout_opens_at: string | null
) =>
  memberPromoTiming({
    computed_at,
    account_created_at: '2026-12-16T19:00:00Z',
    account_age_eligible_at,
    payout_opens_at,
  });
it('keeps signup age separate from the Chicago payout date across the year boundary', () => {
  expect(
    timing('2026-12-29T18:59:59Z', '2026-12-30T19:00:00Z', '2027-01-15T06:00:00Z')
  ).toMatchObject({ ageDays: 2, payoutDays: 17 });
});
it('counts the whole Chicago payout day, honors a later server date and rejects bad dates', () => {
  const now = '2027-01-16T05:59:59Z';
  expect(timing(now, '2026-12-15T00:00:00Z', '2027-01-15T06:00:00Z').payoutDays).toBe(0);
  expect(timing(now, '2027-01-16T06:00:00Z', '2027-02-15T06:00:00Z')).toMatchObject({
    ageDays: 1,
    payoutDays: 31,
  });
  expect(timing(now, now, null).payoutDays).toBeNull();
  expect(() => timing(now, 'bad', null)).toThrow();
});
