/**
 * omahaFlopDrawRaiseRollIsPriced (PLO-OWNER lead-12 lane random 2026-12-01, default OFF, read `=== true`, scopable per
 * game with horse.omahaGameScope).
 *
 * Owner order (Dan, 2:12 PM CST Nov 29): Horse bluffs in qualified spots are never random. Facing a wager on the flop
 * a Horse with a drawing hand could reach a semi-bluff RAISE through three draws against a fixed frequency: the
 * flop/turn raise table (HorseFlopTurnBluffRange.flopTurnRaiseProbability), the generic / V53 semi-bluff raise
 * (bluffFreq x aggression x 0.5 x draw quality) and the V86 facing-bet nut combo-draw pump (a persona dial hashed on
 * the spot). None of them compares the raise with the call.
 *
 * With the option on, in PLO4/PLO5 cash heads-up on the flop facing a wager, the three sites do not roll: the raise is
 * made only where the flop raise price (HorseOmahaFlopRaisePriced.omahaFlopRaisePrice: the bettor's range from his own
 * shown record and people's play, the Horse's equity against each strength bin, the equilibrium fold share of every
 * raise size, realization and rake) puts the best raise above the best of the call and the fold by more than the
 * equity estimate's error; otherwise the site does not raise and the rest of the chain answers the bet (call or fold).
 * Deterministic (the sample's seed is the cards). It never lifts the owner bar on draws (never raised out of position,
 * in position only combo draws): the bar runs after it at every site, as before. Unpriceable spot: no raise.
 * Off, or outside the spot: null, and the site rolls exactly as before.
 */
import type { HorseDecision, SeatPlayer } from '../types.js';
import type { HorseGameStateV2 } from './HorseLogic.js';
import type { OmahaMeasuredRecord } from './HorseOmahaMeasuredBettorRange.js';
import { omahaFlopRaisePricedRule, omahaFlopRaiseSpot } from './HorseOmahaFlopRaisePriced.js';

export interface OmahaFlopDrawRaiseRollVerdict {
  /** The raise-to of the best-priced raise, or null: the site does not raise. */
  raiseTo: number | null;
  /** 'priced' when the price decided, 'unpriced' when no price could be made (no raise). */
  kind: 'priced' | 'unpriced';
  /** best raise EV minus the best of the call and the fold, chips (priced only) */
  edge?: number;
  margin?: number;
}

/** The three raise sites the option prices, as named in the receipts. */
export const OMAHA_FLOP_DRAW_RAISE_ROLL_SITES = Object.freeze(['ft', 'semibluff', 'pump'] as const);
export type OmahaFlopDrawRaiseRollSite = (typeof OMAHA_FLOP_DRAW_RAISE_ROLL_SITES)[number];

/**
 * The verdict at one raise site, or null when the option is off or the spot is not the heads-up PLO4/PLO5 cash flop
 * facing a wager (the site then rolls as before).
 */
export function omahaFlopDrawRaiseRollPriced(
  on: boolean,
  hero: SeatPlayer,
  gs: HorseGameStateV2,
  rake: number,
  realization: number,
  legalize: (d: HorseDecision) => HorseDecision,
  record: OmahaMeasuredRecord | null
): OmahaFlopDrawRaiseRollVerdict | null {
  if (!on) return null;
  if (gs.allInOrFold === true) return null;
  const spot = omahaFlopRaiseSpot(hero, gs);
  if (!spot) return null;
  try {
    const max = Number.isFinite(gs.maxRaiseTo) ? (gs.maxRaiseTo as number) : spot.hisIn + spot.pot;
    const probe: HorseDecision = { action: 'raise', amount: max, thinkTime: 0 };
    const res = omahaFlopRaisePricedRule(
      probe,
      hero,
      gs,
      true,
      rake,
      realization,
      legalize,
      record
    );
    const v = res.verdict;
    if (!v) return { raiseTo: null, kind: 'unpriced' };
    let bestRaise: (typeof v.rows)[number] | null = null;
    let other = v.rows[0];
    for (const row of v.rows) {
      if (row.action === 'raise') {
        if (!bestRaise || row.ev > bestRaise.ev) bestRaise = row;
      } else if (row.ev > other.ev) other = row;
    }
    if (!bestRaise) return { raiseTo: null, kind: 'priced', margin: v.margin };
    const edge = bestRaise.ev - other.ev;
    return {
      raiseTo: edge > v.margin ? bestRaise.to : null,
      kind: 'priced',
      edge,
      margin: v.margin,
    };
  } catch {
    return { raiseTo: null, kind: 'unpriced' };
  }
}
