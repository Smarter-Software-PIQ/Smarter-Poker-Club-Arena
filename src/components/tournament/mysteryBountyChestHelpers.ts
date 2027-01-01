/**
 * Pure leaf helpers & data types for MysteryBountyChest so TablePage can parse
 * chest offers and format tier labels without statically importing the heavy
 * MysteryBountyChest UI/animation/audio chunk.
 */

export interface MysteryChestChoice {
  slot: number;
  /** Whole currency units, like `MysteryChestData.amount`. */
  amount: number;
  tier?: string;
  tierLabel?: string;
  picked: boolean;
}

export interface MysteryChestData {
  knockerUserId: string;
  knockerName: string;
  eliminatedName: string;
  amount: number;
  awardId?: string;
  amountPending?: boolean;
  tier?: string;
  tierLabel?: string;
  isJackpot?: boolean;
  avgBounty?: number;
  currency?: string;
  queueIndex?: number;
  queueTotal?: number;
  recipients?: { userId: string; name: string; amount: number }[];
  offerSlots?: number;
  pickedSlot?: number | null;
  autoPicked?: boolean;
  chosen?: boolean;
  choices?: MysteryChestChoice[];
}

const SERVER_TIER_LABELS: Record<string, string> = {
  jackpot: 'Jackpot',
  mega: 'Mega Prize',
  major: 'Major Prize',
  large: 'Large Prize',
  medium: 'Medium Prize',
  small: 'Small Prize',
  base_plus: 'Bonus Prize',
  base: 'Standard Prize',
};

export function formatBountyTierLabel(tier: string | null | undefined): string | undefined {
  const key = String(tier ?? '')
    .trim()
    .toLowerCase();
  return SERVER_TIER_LABELS[key];
}

/**
 * Read `fn_mystery_bounty_offer`. Null for anything that is not a well-formed
 * answer, so a caller never shows chests the server did not describe.
 */
export function parseMysteryChestOffer(raw: unknown): {
  slots: number;
  pickedSlot: number | null;
  chosen?: boolean;
  revealed?: boolean;
  choices?: MysteryChestChoice[];
} | null {
  const o = (raw ?? {}) as Record<string, unknown>;
  if (o.ok !== true) return null;
  const slots = Math.floor(Number(o.slots));
  // server-limit-ok: the reveal is a picture of three chests, one slot each.
  if (!Number.isFinite(slots) || slots < 1 || slots > 3) return null;
  const pick = o.picked_slot == null ? null : Math.floor(Number(o.picked_slot));
  const pickedSlot = pick != null && pick >= 1 && pick <= slots ? pick : null;
  const raws = Array.isArray(o.choices) ? (o.choices as Array<Record<string, unknown>>) : [];
  const choices: MysteryChestChoice[] = raws
    .map((c) => ({
      slot: Math.floor(Number(c?.slot)),
      amount: Math.round(Number(c?.amount_cents)) / 100,
      tier: typeof c?.tier === 'string' ? c.tier : undefined,
      tierLabel: formatBountyTierLabel(typeof c?.tier === 'string' ? c.tier : null),
      picked: c?.picked === true,
    }))
    .filter((c) => c.slot >= 1 && c.slot <= slots && Number.isFinite(c.amount) && c.amount > 0)
    .sort((a, b) => a.slot - b.slot);
  return {
    slots,
    pickedSlot,
    ...(typeof o.chosen === 'boolean' ? { chosen: o.chosen } : {}),
    ...(typeof o.revealed === 'boolean' ? { revealed: o.revealed } : {}),
    choices: choices.length === slots ? choices : undefined,
  };
}
