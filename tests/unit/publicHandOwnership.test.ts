import { describe, expect, it } from 'vitest';
import { handsTheTableOwes } from '../e2e/support/publicHandOwnership';

const hand = (receipt: string, at: number) => ({ receipt, at });
const owed = (landed: ReturnType<typeof hand>[], before: string[], now: string[]) =>
  handsTheTableOwes(landed, { tableOpenAt: 100, before, now }).map(({ receipt }) => receipt);

describe('the finished hands a table page must have counted', () => {
  it('does not owe a hand that ended before the page was open and was never counted', () => {
    expect(owed([hand('early', 99), hand('live', 100)], [], ['live'])).toEqual(['live']);
  });

  it('owes an early hand the page did count, because the totals include it', () => {
    expect(owed([hand('early', 99)], [], ['early'])).toEqual(['early']);
  });

  it('still owes every hand after the page opened, even one the page dropped', () => {
    expect(owed([hand('dropped', 100), hand('live', 200)], [], ['live'])).toEqual([
      'dropped',
      'live',
    ]);
  });

  it('owes a replayed hand once, and one already counted before the visit never', () => {
    expect(
      owed([hand('old', 150), hand('live', 160), hand('live', 170)], ['old'], ['old', 'live'])
    ).toEqual(['live']);
  });
});
