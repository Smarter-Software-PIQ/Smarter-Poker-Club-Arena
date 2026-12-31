export interface DiamondSpinFundingPreview {
  entryDiamonds: number;
  purchasedAvailable: number;
  freeAvailable: number;
  purchasedWillUse: number;
  freeWillUse: number;
  payoutUnrestricted: boolean;
}

export interface AutoRunFundingSplit {
  totalSpins: number;
  unrestrictedSpins: number;
  promoSpins: number;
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
    payoutUnrestricted: safeEntry > 0 && purchasedWillUse > freeWillUse,
  };
}

/**
 * Maximum entry size (snapped down to `entryStep`) for which a player with
 * `purchasedAvailable` purchased diamonds will still satisfy strict majority
 * (`purchasedWillUse > freeWillUse`). Returns 0 when no purchased diamonds exist.
 */
export function computeMaxUnrestrictedEntry(
  purchasedAvailable: number,
  entryStep: number = 2
): number {
  const safePurchased = Math.max(0, Math.floor(purchasedAvailable || 0));
  if (safePurchased <= 0) return 0;
  const step = Math.max(1, Math.floor(entryStep || 1));
  const rawMax = safePurchased * 2 - 1;
  return Math.floor(rawMax / step) * step;
}

/**
 * Simulate FIFO purchased-lot consumption across a multi-spin Auto Run so the
 * player can see how many spins will pay Regular Unrestricted Chips vs Promo Chips.
 */
export function computeAutoRunFundingSplit(
  purchasedAvailable: number,
  totalDiamonds: number,
  entryDiamonds: number,
  spins: number
): AutoRunFundingSplit {
  const totalSpins = Math.max(0, Math.floor(spins || 0));
  const entry = Math.max(0, Math.floor(entryDiamonds || 0));
  let remainingPurchased = Math.max(0, Math.floor(purchasedAvailable || 0));
  let remainingTotal = Math.max(remainingPurchased, Math.floor(totalDiamonds || 0));
  let unrestrictedSpins = 0;
  let promoSpins = 0;

  for (let i = 0; i < totalSpins; i += 1) {
    if (entry <= 0 || remainingTotal < entry) break;
    const purchasedUsed = Math.min(entry, remainingPurchased);
    const freeUsed = entry - purchasedUsed;
    if (purchasedUsed > freeUsed) {
      unrestrictedSpins += 1;
    } else {
      promoSpins += 1;
    }
    remainingPurchased -= purchasedUsed;
    remainingTotal -= entry;
  }

  return { totalSpins, unrestrictedSpins, promoSpins };
}
