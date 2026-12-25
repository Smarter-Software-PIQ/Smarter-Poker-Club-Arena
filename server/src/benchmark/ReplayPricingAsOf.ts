/**
 * THE PRICING FIGURES OF A REPLAYED BOUNTY NODE, AS OF ITS DECISION (2026-12-24).
 *
 * The live decision context of a tournament carries four derived pricing figures beside the bounty figures
 * (TournamentBrainContext): committedPrizePoolCents, dueAddOnPricingPoolCents, dueAddOnChips and
 * finalPoolCentsPerChip. The three options that price a knockout head read them
 * (holdemTournamentBountyHeadIsPricedOnTheCommittedPool, ...OnTheDueAddOnPool,
 * holdemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole) and stand aside when a figure is null. A recorded public
 * node does not carry them (HorsePublicTournamentStage records the stage and the bounty block), and the committed
 * replay harness (scripts/audited-node-option-replay.ts) handed the brain none: every bounty-head option was inert on
 * it. On 2026-12-23 the Replay row of the knockout head option had to come from a lane-side copy of the harness that
 * installed the figures itself (lane bountymet27, disclosed in the option's authority file).
 *
 * This module is that installation in the committed path. The figures are computed by the engine's own pure
 * functions (committedPrizePoolOfRow, dueAddOnPricingOfRow, finalPoolPerChipOfRow), from the event's row and the
 * purchases counted strictly before the decision, which a read-only pull writes one record per hand. Nothing here
 * reads a database, and nothing is credited, paid or written: they are derived pricing figures.
 *
 * The file (`--pricing-asof <file>`):
 *   { "schema": "replay-pricing-asof/v1",
 *     "hands": { "<hand id>": { "row": <tournaments row terms>, "counts": { "entries", "recoveries", "addOns" },
 *                               "seated": { "seatedWithoutAddOn", "addOnOver" }, "format": "mtt",
 *                               "stacks": [<every live stack of the event at the decision>],
 *                               "avgStackChips": <chips in play at the decision / players left> } } }
 * `row` holds the columns the three functions read (TournamentRowLite): flags, buy_in_amount, bounty_amount,
 * rebuy_cost / rebuy_chips, addon_cost / addon_chips, add_on_available, starting_chips, guaranteed_prize, prize_pool,
 * prize_pool_finalized, free_buy, club_id, union_id, tournament_type, variant. No user id, no card.
 * `stacks` (bare numbers, no ids) or `avgStackChips` are the chips in play, which a head's chip value also needs and
 * a recorded stage lacks (the live context lists every stack of the event; a replay state lists none): they are
 * installed only where the state has neither, `stacks` first, as the head reads them.
 */
import {
  committedPrizePoolOfRow,
  dueAddOnPricingOfRow,
  finalPoolPerChipOfRow,
} from '../services/TournamentBrainContext.js';

export const REPLAY_PRICING_SCHEMA = 'replay-pricing-asof/v1';

type Row = Parameters<typeof committedPrizePoolOfRow>[0];
type Counts = Parameters<typeof committedPrizePoolOfRow>[1];
type Seated = Parameters<typeof dueAddOnPricingOfRow>[2];

export interface ReplayPricingRecord {
  row: Row;
  counts: Counts;
  seated: Seated;
  format?: string | null;
  /** Every live stack of the event at the decision (no ids); installed where the state lists no stacks. */
  stacks?: readonly number[] | null;
  /** Chips in play at the decision divided by the players left; installed where the state lists no stacks. */
  avgStackChips?: number | null;
}

export const PRICING_FIGURE_KEYS = [
  'committedPrizePoolCents',
  'dueAddOnPricingPoolCents',
  'dueAddOnChips',
  'finalPoolCentsPerChip',
] as const;
export type ReplayPricingFigures = Record<(typeof PRICING_FIGURE_KEYS)[number], number | null>;

/**
 * What a replayed node's state holds of the pricing figures:
 *  - not_bounty: the node is not in a PKO, bounty or mystery event; no head is priced there and nothing is installed
 *  - recorded: the node's own tournament stage carries all four as finite numbers (a node recorded with them)
 *  - reconstructed: computed from the hand's record in the file and installed
 *  - missing: a bounty-event node with neither; a head priced on these figures stands aside on it
 */
export type ReplayPricingState = 'not_bounty' | 'recorded' | 'reconstructed' | 'missing';

const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const count = (v: unknown): v is number => fin(v) && v >= 0 && Number.isInteger(v);

/** The four figures of one record, by the engine's own functions. A figure the terms cannot give is null. */
export function pricingFiguresOfRecord(rec: ReplayPricingRecord): ReplayPricingFigures {
  const format = rec.format ?? 'mtt';
  const due = dueAddOnPricingOfRow(rec.row, rec.counts, rec.seated, format);
  return {
    committedPrizePoolCents: committedPrizePoolOfRow(rec.row, rec.counts, format),
    dueAddOnPricingPoolCents: due.dueAddOnPricingPoolCents,
    dueAddOnChips: due.dueAddOnChips,
    finalPoolCentsPerChip: finalPoolPerChipOfRow(rec.row, rec.counts, rec.seated, format),
  };
}

/** The records of a pull, by hand. Throws on a file that is not one: a wrong file is never read as "no figures". */
export class ReplayPricingAsOf {
  private readonly hands: Map<string, ReplayPricingRecord>;

  constructor(file: unknown) {
    const f = file as { schema?: unknown; hands?: unknown } | null;
    if (!f || f.schema !== REPLAY_PRICING_SCHEMA || !f.hands || typeof f.hands !== 'object')
      throw new Error(`not a ${REPLAY_PRICING_SCHEMA} file`);
    this.hands = new Map();
    for (const [hand, raw] of Object.entries(f.hands as Record<string, unknown>)) {
      const r = raw as Partial<ReplayPricingRecord> | null;
      const c = r?.counts as Partial<Counts> | undefined;
      const s = r?.seated as Partial<Seated> | undefined;
      if (
        !r ||
        !r.row ||
        typeof r.row !== 'object' ||
        !c ||
        !count(c.entries) ||
        !count(c.recoveries) ||
        !count(c.addOns) ||
        !s ||
        !count(s.seatedWithoutAddOn) ||
        typeof s.addOnOver !== 'boolean'
      )
        throw new Error(`${REPLAY_PRICING_SCHEMA}: the record of hand ${hand} is malformed`);
      this.hands.set(hand, r as ReplayPricingRecord);
    }
  }

  get size(): number {
    return this.hands.size;
  }

  /** The figures of a hand, or null when the file has no record of it. */
  figuresOf(handId: string): ReplayPricingFigures | null {
    const rec = this.hands.get(handId);
    return rec ? pricingFiguresOfRecord(rec) : null;
  }

  /** Every live stack the record states (positive finite numbers only), or null. */
  stacksOf(handId: string): number[] | null {
    const v = this.hands.get(handId)?.stacks;
    if (!Array.isArray(v)) return null;
    const out = v.filter((x) => fin(x) && x > 0);
    return out.length > 0 ? out : null;
  }

  /** The average stack the record states, or null. */
  avgStackChipsOf(handId: string): number | null {
    const v = this.hands.get(handId)?.avgStackChips;
    return fin(v) && v > 0 ? v : null;
  }
}

type TournamentState = Record<string, unknown> & {
  isPko?: unknown;
  isBounty?: unknown;
  isMysteryBounty?: unknown;
};

/**
 * Installs the pricing figures on a replay state's tournament context and names what it holds. Call it on every state
 * handed to the brain (stateAt builds a fresh one each time). Recorded figures are never overwritten.
 */
export function installReplayPricing(
  state: { gs: unknown },
  source: ReplayPricingAsOf | null,
  handId: string
): ReplayPricingState {
  const t = (state.gs as { tournament?: TournamentState } | null)?.tournament;
  if (!t || !(t.isPko === true || t.isBounty === true || t.isMysteryBounty === true))
    return 'not_bounty';
  if (PRICING_FIGURE_KEYS.every((k) => fin(t[k]) && (t[k] as number) >= 0)) return 'recorded';
  const figures = source?.figuresOf(handId) ?? null;
  if (!figures || !PRICING_FIGURE_KEYS.some((k) => fin(figures[k]))) return 'missing';
  for (const k of PRICING_FIGURE_KEYS) t[k] = figures[k];
  const hasStacks =
    (Array.isArray(t.stacks) && t.stacks.length > 0) ||
    (fin(t.avgStackChips) && t.avgStackChips > 0);
  if (!hasStacks) {
    const stacks = source?.stacksOf(handId) ?? null;
    const avg = source?.avgStackChipsOf(handId) ?? null;
    if (stacks !== null) t.stacks = stacks;
    if (avg !== null) t.avgStackChips = avg;
  }
  return 'reconstructed';
}
