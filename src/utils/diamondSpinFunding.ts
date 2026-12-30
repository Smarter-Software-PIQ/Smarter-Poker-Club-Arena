export interface DiamondSpinFundingPreview {
  entryDiamonds: number;
  purchasedAvailable: number;
  freeAvailable: number;
  purchasedWillUse: number;
  freeWillUse: number;
  payoutUnrestricted: boolean;
}

/**
 * Compute the exact strict-majority payout rule locally for instant UI feedback
 * while the authoritative server preview (`fn_ca_my_diamond_spin_funding_preview`)
 * loads. Welcome spins and daily bonus tickets always pay Promo Chips.
 */
export function computeDiamondSpinFundingPreview(
  purchasedAvailable: number,
  totalDiamonds: number,
  entryDiamonds: number,
  freeMode: boolean
): DiamondSpinFundingPreview {
  const safePurchased = Math.max(0, Math.floor(purchasedAvailable || 0));
  const safeTotal = Math.max(safePurchased, Math.floor(totalDiamonds || 0));
  const safeFree = Math.max(0, safeTotal - safePurchased);
  const safeEntry = Math.max(0, Math.floor(entryDiamonds || 0));
  if (freeMode) {
    return {
      entryDiamonds: safeEntry,
      purchasedAvailable: safePurchased,
      freeAvailable: safeFree,
      purchasedWillUse: 0,
      freeWillUse: safeEntry,
      payoutUnrestricted: false,
    };
  }
  const purchasedWillUse = Math.min(safeEntry, safePurchased);
  const freeWillUse = Math.max(0, safeEntry - purchasedWillUse);
  return {
    entryDiamonds: safeEntry,
    purchasedAvailable: safePurchased,
    freeAvailable: safeFree,
    purchasedWillUse,
    freeWillUse,
    payoutUnrestricted: purchasedWillUse > freeWillUse,
  };
}
