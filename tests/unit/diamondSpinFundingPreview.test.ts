import { describe, expect, it } from 'vitest';
import { computeDiamondSpinFundingPreview } from '../../src/services/DiamondWheelService';

describe('computeDiamondSpinFundingPreview (purchased vs free diamond spin payout rule)', () => {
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
});
