import { expect, it, vi } from 'vitest';
import { memberPromoTiming } from '../../src/services/memberPromoTiming';
vi.mock('../../src/lib/supabase', () => ({ supabase: {} }));
it('keeps signup age separate from the Chicago payout date across the year boundary', () => {
  expect(
    memberPromoTiming('2026-12-16T19:00:00Z', 14, 15, Date.parse('2026-12-29T18:59:59Z'))
  ).toEqual({ ageDays: 2, payoutDays: 17, payoutDate: 'Jan 15' });
});
it('counts the payout day itself and rolls forward if signup eligibility misses it', () => {
  const now = Date.parse('2027-01-16T05:59:59Z');
  expect(memberPromoTiming('2026-12-01T00:00:00Z', 14, 15, now)?.payoutDays).toBe(0);
  expect(memberPromoTiming('2027-01-02T06:00:00Z', 14, 15, now)).toEqual({
    ageDays: 1,
    payoutDays: 31,
    payoutDate: 'Feb 15',
  });
  expect(memberPromoTiming('bad', 14, 15, now)).toBeNull();
});
