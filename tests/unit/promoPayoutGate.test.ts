import { describe, expect, it } from 'vitest';
import {
  parsePayoutOpensAt,
  promoPayoutGate,
  promoPayoutLabel,
} from '../../src/utils/promoPayoutGate';

const NOW = Date.parse('2026-12-24T18:00:00Z');

describe('promo payout wording', () => {
  it('names the 15th whether the server stamps midnight in UTC or in Chicago', () => {
    for (const opens of [
      '2027-01-15T00:00:00Z',
      '2027-01-15T06:00:00Z',
      '2027-01-15T00:00:00-06:00',
    ])
      expect(promoPayoutLabel(opens, NOW)).toBe('Payout Opens January 15');
    expect(promoPayoutLabel('2026-12-15T06:00:00Z', NOW)).toBe('Payout Opened December 15');
  });

  it('never invents a date', () => {
    for (const bad of [undefined, null, '', 'soon', 15, {}])
      expect(parsePayoutOpensAt(bad)).toBeNull();
    expect(promoPayoutLabel('soon', NOW)).toBe('Pays 15th Of Month');
  });

  it('separates who decides from when it opens', () => {
    const later = '2027-01-15T06:00:00Z';
    expect(promoPayoutGate({ canDecide: false }, NOW).state).toBe('open');
    expect(promoPayoutGate({ isPromoOnly: true, canDecide: false }, NOW).state).toBe('owner');
    expect(promoPayoutGate({ canDecide: false, payoutOpensAt: later }, NOW).state).toBe('owner');
    expect(promoPayoutGate({ canDecide: true, payoutOpensAt: later }, NOW).state).toBe('waiting');
    expect(
      promoPayoutGate(
        { isPromoOnly: true, canDecide: true, payoutOpensAt: '2026-12-15T06:00:00Z' },
        NOW
      ).state
    ).toBe('open');
    expect(promoPayoutGate({ isPromoOnly: true, canDecide: true }, NOW).state).toBe('open');
  });
});
