import { describe, expect, it } from 'vitest';
import {
  computeDiamondSpinFundingPreview,
  nextSpinPaysLabel,
  paidSplitLabel,
  payoutKindLabel,
  restrictedChips,
  spinPaysLabel,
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
      splitsByShare: null,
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
    // A third of a cent is a whole promo cent, never a regular one.
    expect(restrictedChips(10, 2999, 1)).toBe(0.01);
    expect(restrictedChips(10, 1000, 0)).toBe(0);
    expect(restrictedChips(10, 0, 1000)).toBe(10);
  });

  it('says the split in plain words', () => {
    expect(splitChipsLabel(10, 5)).toBe('10 Regular Chips And 5 Promo Chips');
    expect(splitChipsLabel(0.12, 0.13)).toBe('0.12 Regular Chips And 0.13 Promo Chips');
    expect(splitChipsLabel(15, 0)).toBe('15 Regular Chips');
    expect(splitChipsLabel(0, 15)).toBe('15 Promo Chips');
    expect(payoutKindLabel(1000, 500, true)).toBe('Regular And Promo Chips');
  });

  it('names a share only when the server has said that it splits', () => {
    const spin = (
      purchased: number,
      reward: number,
      splitsByShare: boolean | null,
      all = false
    ) => ({
      ...computeDiamondSpinFundingPreview(purchased, 5000, purchased + reward, false),
      payoutUnrestricted: all,
      splitsByShare,
    });
    expect(nextSpinPaysLabel(spin(1000, 500, true))).toBe(
      'Chip Prizes Pay 66.6% Regular Chips, 33.4% Promo Chips'
    );
    // No answer yet: nothing is promised.
    expect(nextSpinPaysLabel(spin(1000, 500, null))).toBeNull();
    expect(spinPaysLabel(spin(1000, 500, null))).toBeNull();
    // A server from before Ruling 27 pays a mixed spin in one kind, and says which.
    expect(nextSpinPaysLabel(spin(1000, 500, false, true))).toBe('Chip Prizes Pay Regular Chips');
    expect(nextSpinPaysLabel(spin(500, 1000, false, false))).toBe(
      'Chip Prizes Pay Promo Chips (4x Play-Through)'
    );
    // One kind of Diamonds wins one kind of chips under either.
    for (const splits of [true, false, null]) {
      expect(nextSpinPaysLabel(spin(1500, 0, splits, true))).toBe('Chip Prizes Pay Regular Chips');
      expect(nextSpinPaysLabel(spin(0, 1500, splits))).toBe(
        'Chip Prizes Pay Promo Chips (4x Play-Through)'
      );
    }
  });

  it('reads the split from a receipt, and says nothing for one that has none', () => {
    expect(paidSplitLabel({ regular: 10, restricted: 5 })).toBe(
      '10 Regular Chips And 5 Promo Chips'
    );
    for (const none of [undefined, null, 'x', {}, { regular: null, restricted: null }])
      expect(paidSplitLabel(none)).toBeNull();
  });
});
