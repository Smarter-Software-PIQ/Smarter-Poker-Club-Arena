import { describe, expect, it } from 'vitest';
import {
  computeAutoRunFundingSplit,
  computeDiamondSpinFundingPreview,
  computeMaxUnrestrictedEntry,
} from '../../src/utils/diamondSpinFunding';

describe('diamondSpinFunding helpers (purchased vs free diamond spin payout rule)', () => {
  it('pays unrestricted regular chips when 100% funded by purchased diamonds', () => {
    const preview = computeDiamondSpinFundingPreview(200, 200, 100, false);
    expect(preview).toEqual({
      entryDiamonds: 100,
      purchasedAvailable: 200,
      freeAvailable: 0,
      purchasedWillUse: 100,
      freeWillUse: 0,
      payoutUnrestricted: true,
    });
  });

  it('pays promo chips when 100% funded by free/earned diamonds', () => {
    const preview = computeDiamondSpinFundingPreview(0, 200, 100, false);
    expect(preview).toEqual({
      entryDiamonds: 100,
      purchasedAvailable: 0,
      freeAvailable: 200,
      purchasedWillUse: 0,
      freeWillUse: 100,
      payoutUnrestricted: false,
    });
  });

  it('pays unrestricted regular chips on combined spin when purchased > free', () => {
    const preview = computeDiamondSpinFundingPreview(60, 100, 100, false);
    expect(preview.purchasedWillUse).toBe(60);
    expect(preview.freeWillUse).toBe(40);
    expect(preview.payoutUnrestricted).toBe(true);
  });

  it('pays promo chips on combined spin when free > purchased', () => {
    const preview = computeDiamondSpinFundingPreview(40, 100, 100, false);
    expect(preview.purchasedWillUse).toBe(40);
    expect(preview.freeWillUse).toBe(60);
    expect(preview.payoutUnrestricted).toBe(false);
  });

  it('fails safe to promo chips on an exact 50/50 tie', () => {
    const preview = computeDiamondSpinFundingPreview(50, 100, 100, false);
    expect(preview.purchasedWillUse).toBe(50);
    expect(preview.freeWillUse).toBe(50);
    expect(preview.payoutUnrestricted).toBe(false);
  });

  it('always pays promo chips for welcome spins and daily bonus tickets', () => {
    const preview = computeDiamondSpinFundingPreview(500, 500, 100, true);
    expect(preview.purchasedWillUse).toBe(0);
    expect(preview.freeWillUse).toBe(100);
    expect(preview.payoutUnrestricted).toBe(false);
  });

  it('computes exact max unrestricted entry snapped to entryStep to prevent wasting purchased diamonds', () => {
    // 80 purchased: 159 raw max, snapped to step 2 => 158 (80 purchased vs 78 free -> unrestricted)
    expect(computeMaxUnrestrictedEntry(80, 2)).toBe(158);
    expect(computeDiamondSpinFundingPreview(80, 200, 158, false).payoutUnrestricted).toBe(true);
    expect(computeDiamondSpinFundingPreview(80, 200, 160, false).payoutUnrestricted).toBe(false);
    // 0 purchased => 0
    expect(computeMaxUnrestrictedEntry(0, 2)).toBe(0);
  });

  it('simulates FIFO auto-run split across multi-spin runs accurately', () => {
    // 250 purchased + 250 free = 500 total; 5x100 spins:
    // Spin 1: 100P/0F -> unrestricted
    // Spin 2: 100P/0F -> unrestricted
    // Spin 3: 50P/50F -> promo (50/50 tie fails safe to promo)
    // Spin 4: 0P/100F -> promo
    // Spin 5: 0P/100F -> promo
    expect(computeAutoRunFundingSplit(250, 500, 100, 5)).toEqual({
      totalSpins: 5,
      unrestrictedSpins: 2,
      promoSpins: 3,
    });
    // 251 purchased + 249 free = 500 total; Spin 3 is 51P/49F -> unrestricted!
    expect(computeAutoRunFundingSplit(251, 500, 100, 5)).toEqual({
      totalSpins: 5,
      unrestrictedSpins: 3,
      promoSpins: 2,
    });
  });
});
