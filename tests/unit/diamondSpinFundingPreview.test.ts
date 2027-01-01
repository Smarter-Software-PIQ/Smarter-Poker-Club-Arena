import { describe, expect, it } from 'vitest';
import {
  computeDiamondSpinFundingPreview,
  nextSpinPaysLabel,
  paidSplitLabel,
  payoutKindLabel,
  restrictedChips,
  splitChipsLabel,
} from '../../src/utils/diamondSpinFunding';

describe('the page says what the server will do (Ruling 27)', () => {
  it('spends purchased Diamonds first, and promises regular chips only when they pay it all', () => {
    expect(computeDiamondSpinFundingPreview(200, 300, 100, false)).toEqual({
      entryDiamonds: 100,
      purchasedAvailable: 200,
      freeAvailable: 100,
      purchasedWillUse: 100,
      freeWillUse: 0,
      payoutUnrestricted: true,
    });
    expect(computeDiamondSpinFundingPreview(0, 200, 100, false).payoutUnrestricted).toBe(false);
    // 99 of 100 was regular chips under the December 30 rule.
    expect(computeDiamondSpinFundingPreview(99, 200, 100, false)).toMatchObject({
      purchasedWillUse: 99,
      freeWillUse: 1,
      payoutUnrestricted: false,
    });
  });

  it('a welcome spin or a daily ticket uses no purchased Diamonds', () => {
    expect(computeDiamondSpinFundingPreview(500, 500, 100, true)).toMatchObject({
      purchasedWillUse: 0,
      freeWillUse: 100,
      payoutUnrestricted: false,
    });
  });

  it('rounds the promo part up to the cent, as fn_diamond_restricted_chips does', () => {
    expect(restrictedChips(15, 1000, 500)).toBe(5);
    expect(restrictedChips(0.25, 25, 25)).toBe(0.13);
    expect(restrictedChips(10, 1, 999)).toBe(9.99);
    expect(restrictedChips(10, 1000, 0)).toBe(0);
    expect(restrictedChips(10, 0, 1000)).toBe(10);
  });

  it('says the split in plain words', () => {
    expect(splitChipsLabel(10, 5)).toBe('10 Regular Chips And 5 Promo Chips');
    expect(splitChipsLabel(0.12, 0.13)).toBe('0.12 Regular Chips And 0.13 Promo Chips');
    expect(splitChipsLabel(15, 0)).toBe('15 Regular Chips');
    expect(splitChipsLabel(0, 15)).toBe('15 Promo Chips');
    expect(payoutKindLabel(1000, 500)).toBe('Regular And Promo Chips');
    expect(nextSpinPaysLabel(1000, 500)).toBe(
      'Chip Prizes Pay 66.6% Regular Chips, 33.4% Promo Chips'
    );
    expect(nextSpinPaysLabel(0, 100)).toBe('Chip Prizes Pay Promo Chips (4x Play-Through)');
  });

  it('reads the split from a receipt, and says nothing for one that has none', () => {
    expect(paidSplitLabel({ regular: 10, restricted: 5 })).toBe(
      '10 Regular Chips And 5 Promo Chips'
    );
    for (const none of [undefined, null, 'x', {}, { regular: null, restricted: null }])
      expect(paidSplitLabel(none)).toBeNull();
  });
});
