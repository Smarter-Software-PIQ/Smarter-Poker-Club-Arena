/**
 * CHIPS FOLLOW THE DIAMONDS THAT PAID FOR THEM (Ruling 27, docs/DIAMOND-RULINGS.md).
 *
 * Purchased Diamonds win regular chips and reward Diamonds win promo chips, each in
 * the share it paid. The promo part is rounded up to the cent over the whole prize.
 * The server decides; this file only says the same thing while it answers.
 */
export interface DiamondSpinFundingPreview {
  entryDiamonds: number;
  purchasedAvailable: number;
  freeAvailable: number;
  purchasedWillUse: number;
  freeWillUse: number;
  /** True only when every chip of the prize is regular. */
  payoutUnrestricted: boolean;
}

const whole = (n: number) => Math.max(0, Math.floor(n || 0));
const chips = (n: number) =>
  n.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 });

export const PROMO_CHIPS = 'Promo Chips (4x Play-Through)';

/** The next spin's chips in one line: the share of each kind, cut to a tenth so it never overstates. */
export function nextSpinPaysLabel(purchased: number, reward: number): string {
  if (purchased <= 0 || reward <= 0) return `Chip Prizes Pay ${payoutKindLabel(purchased, reward)}`;
  const regular = Math.floor((purchased * 1000) / (purchased + reward)) / 10;
  return `Chip Prizes Pay ${regular}% Regular Chips, ${Math.round((100 - regular) * 10) / 10}% Promo Chips`;
}

/** The split of the next spin. Welcome spins and daily bonus tickets use no purchased Diamonds. */
export function computeDiamondSpinFundingPreview(
  purchasedAvailable: number,
  totalDiamonds: number,
  entryDiamonds: number,
  freeMode: boolean
): DiamondSpinFundingPreview {
  const purchased = whole(purchasedAvailable);
  const entry = whole(entryDiamonds);
  const purchasedWillUse = freeMode ? 0 : Math.min(entry, purchased);
  const freeWillUse = entry - purchasedWillUse;
  return {
    entryDiamonds: entry,
    purchasedAvailable: purchased,
    freeAvailable: Math.max(0, whole(totalDiamonds) - purchased),
    purchasedWillUse,
    freeWillUse,
    payoutUnrestricted: entry > 0 && freeWillUse === 0,
  };
}

/** The promo part of a prize in chips, the same sum as fn_diamond_restricted_chips. */
export function restrictedChips(prize: number, purchased: number, reward: number): number {
  if (purchased <= 0) return prize;
  const cents = Math.round(prize * 100);
  return Math.min(cents, Math.ceil((cents * reward) / (purchased + reward))) / 100;
}

/** "10 Regular Chips And 5 Promo Chips", or the one kind when there is only one. */
export function splitChipsLabel(regular: number, restricted: number): string {
  if (restricted <= 0) return `${chips(regular)} Regular Chips`;
  if (regular <= 0) return `${chips(restricted)} Promo Chips`;
  return `${chips(regular)} Regular Chips And ${chips(restricted)} Promo Chips`;
}

/** What a spin's chips are, before any are won. */
export function payoutKindLabel(purchased: number, reward: number): string {
  if (purchased <= 0) return PROMO_CHIPS;
  return reward <= 0 ? 'Regular Chips' : 'Regular And Promo Chips';
}

/** The one line a finished prize says about its chips, or null when its receipt holds no split. */
export function paidSplitLabel(value: unknown): string | null {
  if (!value || typeof value !== 'object') return null;
  const { regular, restricted } = value as Record<string, unknown>;
  if (regular == null || restricted == null) return null;
  const [own, promo] = [Number(regular), Number(restricted)];
  return Number.isFinite(own) && Number.isFinite(promo) ? splitChipsLabel(own, promo) : null;
}
