/**
 * ═══ A HOLD'EM TOURNAMENT STACK-OFF IS PRICED ON PRIZES, PER DECISION (2026-12-10) ═══
 *
 * Option holdemTournamentPrizePressureIsPricedPerDecision (default OFF, read `=== true`; lane lead-18 worker
 * trn-prize; owner order 2026-12-10 5:14 PM Chicago: "Horses must be situationally aware of the bubble, including
 * when it is getting close, and of the actual goal of making the money").
 *
 * WHAT WAS WRONG (trn-bubble, measured on 407,627 regular-event decisions since Nov 30, code f92efe312ee):
 *   1. icmRisk measured the risk against the LARGEST OTHER STACK IN THE FIELD, not the players in the hand or still
 *      to act, and turned the real Malmuth-Harville bubble factor into an additive premium min(0.14, (bf-1) x 0.04):
 *      a quarter to a seventh of the real price shift (prize-vs-chip price gap +0.15 to +0.24 near the bubble).
 *   2. bubblePressure, payJumpBubbleFactor and the near-bubble flag are STEPS (1.4x, 1.15x the paid places), not a
 *      distance; payJumpBubbleFactor returns nothing in PKO, mystery and satellite events.
 *   3. No postflop bet, raise or stack-off read a prize price.
 *   4. Nothing discounted the bubble while late registration or re-entry was open.
 *   5. The context carries no distance-to-bubble, next-pay-jump or stack-rank value.
 *   First-in jams approaching the bubble lost prize equity against keeping the stack (1.0-1.1x -0.106 +/- 0.016 % of
 *   the pool, n 207; bubble -0.834 +/- 0.133, n 218) while worth +0.5 to +0.85 big blinds in chips.
 *
 * THE PRICE (this module; HorseLogic.holdemTournamentPrizePriceDecision wires it). For a decision that puts the
 * Horse's stack at risk (a first-in jam or committing open, a re-jam, a call that commits the stack, a postflop
 * bet, raise or call for stacks) the module values, on the real field (the context's stack vector with every
 * table player placed by identity) and the real payout ladder:
 *   - every outcome of the action (everybody folds; each opponent who can call is the caller, with his
 *     probability, the Horse's equity against his calling range, the chips the two contest and the dead money),
 *   - and the alternative (fold, or check where a check is free),
 * in prize equity (Malmuth-Harville, IcmModel's estimator: exact to 10 alive, the shared Plackett-Luce clock
 * population above; ONE population per table per field snapshot, reused by every seat and every decision of the
 * hand) and in chips. The prize difference Psi and the chip difference X (scaled to prize units by the local
 * slope s of the Horse's prize equity in chips) give the decision; nothing else does:
 *   - an action the engine chose is stopped (fold, or check) where Psi < -m AND Psi - s X < -m: the prize price
 *     itself, not a disagreement about chips, makes it a loss;
 *   - a fold first in by a stack that covers every player still in the hand is turned into a jam where Psi > m AND
 *     Psi - s X > m (the prize price itself makes the jam worth more: the covered stacks' own prize price
 *     narrows their calls);
 *   - m = PRIZE_PRICE_MARGIN_BB big blinds of prize value (s x bb) plus a quarter of the estimator's error bound.
 * The opponents' calling ranges preflop are the Nash caller tables (HorseNashPushFoldV2) read AT EACH CALLER'S OWN
 * BUBBLE FACTOR against the Horse (clamped to the tables' 1..3): a covered stack calls tighter, so a covering
 * Horse's jam takes more pots in the prize world than in chips. In the chip world X the same callers call at a
 * factor of 1. Same arithmetic for every opponent: no identity, no randomness (seeded Monte Carlo only).
 *
 * CONTINUOUS. No step anywhere: distance to the money, every pay jump and the final table are only what the
 * stacks and the payout ladder say. Far from the money the prize equity is nearly linear in chips, so Psi equals
 * s X within the margin and nothing changes (chip stages untouched).
 *
 * THE BLINDS TO THE NEXT PAY JUMP (must-gamble stacks). A stack that folds pays the forced bets until the next pay
 * jump. Every branch in which the Horse keeps chips is valued at its chips less those forced bets
 * (runwayCostChips): busts still needed to the next jump (to the money outside it; to the next higher payout in
 * it) / (PRIZE_PRICE_BUSTS_PER_TABLE_HAND x tables) hands, each costing the table's forced bets per player. A stack
 * whose forced bets reach its chips is valued at its bust place: such a stack cannot fold into the money and keeps
 * gambling. PRIZE_PRICE_BUSTS_PER_TABLE_HAND: trn-bubble's NLH MTTs started Nov 30 - Dec 10 (development data)
 * lost 4,855 players in 12,444 table-hands within 1.5x the money (0.39).
 *
 * LATE REGISTRATION AND RE-ENTRY. While late registration, re-entry or rebuy is open the engine knows neither the
 * final field nor the final paid places, and a bust can buy back in: the prize share of the price is 0 (chips),
 * i.e. the option changes nothing. When they close, the full price applies. (The context carries open/closed only,
 * not the time left, so nothing finer can be known.)
 *
 * BOUNTIES. In a PKO, bounty or mystery event the Malmuth-Harville part is weighted by the prize pool's share of
 * the pools (payoutWeightOfPools); the rest is linear in chips; a covered opponent's bounty
 * (holdemTourneyBountyChipOverlay, as #13069's replay rebuilds the figures) is added to the branch in which the
 * Horse knocks him out, in both worlds.
 *
 * Off: nothing here is read; every decision is byte-identical.
 */
import { createIcmEquityEstimator, type IcmEquityEstimator } from './IcmModel.js';

export const PRIZE_PRICE_OPTION = 'holdemTournamentPrizePressureIsPricedPerDecision' as const;
/** Busts per table-hand near the money (development data, see the header). */
export const PRIZE_PRICE_BUSTS_PER_TABLE_HAND = 0.39;
/** The change must clear this many big blinds of prize value (and a quarter of the estimator error). */
export const PRIZE_PRICE_MARGIN_BB = 0.25;
/** Prize fields kept (one per table per hand). A cost bound, not a poker input. */
export const PRIZE_PRICE_FIELD_CACHE_MAX = 64;

const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** The forced bets the Horse pays until the next pay jump (chips), from what the context knows. */
export function runwayCostChips(args: {
  playersLeft: number;
  spotsPaid: number;
  payoutPct: readonly number[];
  seatsPerTable: number;
  tablePlayers: number;
  smallBlind: number;
  bigBlind: number;
  anteChipsPerHand: number;
}): number {
  const L = Math.max(0, Math.floor(args.playersLeft));
  const P = Math.max(0, Math.floor(args.spotsPaid));
  if (!(L > 1) || !(args.bigBlind > 0)) return 0;
  // busts until the next pay jump
  let busts: number;
  if (L > P) busts = L - P;
  else {
    const pay = args.payoutPct;
    const cur = fin(pay[L - 1]) ? pay[L - 1]! : 0;
    busts = 1;
    for (let place = L - 1; place >= 1; place--) {
      const p = fin(pay[place - 1]) ? pay[place - 1]! : 0;
      if (p > cur + 1e-12) break;
      busts++;
    }
  }
  const seats = Math.max(2, Math.floor(args.seatsPerTable > 1 ? args.seatsPerTable : 9));
  const tables = Math.max(1, Math.ceil(L / seats));
  const hands = busts / (PRIZE_PRICE_BUSTS_PER_TABLE_HAND * tables);
  const n = Math.max(2, Math.floor(args.tablePlayers));
  const perHand =
    (Math.max(0, args.smallBlind) + args.bigBlind + Math.max(0, args.anteChipsPerHand)) / n;
  return hands * perHand;
}

/** One table's prize field for one hand: the context's field with the table placed by identity. */
export interface PrizeField {
  readonly reference: number[];
  readonly idxOf: ReadonlyMap<string, number>;
  readonly payouts: number[];
  readonly mutable: number[];
  readonly estimators: Map<number, IcmEquityEstimator>;
}

const fieldCache = new Map<string, PrizeField>();
let fieldBuilds = 0;
/** Fields built since the process started (cost receipts and tests; read by nothing that decides). */
export function prizePriceFieldBuildCount(): number {
  return fieldBuilds;
}
export function resetPrizePriceFieldCacheForTest(): void {
  fieldCache.clear();
}

/**
 * The field: null where the context cannot place every listed table player by identity. `table` carries each
 * table player's chips behind now (they are written over the cached values; the rest of the field is as cached).
 */
export function prizeField(args: {
  key: string;
  stacks: readonly number[];
  stackByUser: Readonly<Record<string, number>>;
  payoutPct: readonly number[];
  table: readonly { userId: string; chips: number }[];
}): PrizeField | null {
  const cached = fieldCache.get(args.key);
  if (cached) {
    fieldCache.delete(args.key);
    fieldCache.set(args.key, cached);
    for (const p of args.table) if (!cached.idxOf.has(p.userId)) return null;
    return cached;
  }
  if (args.stacks.length < 2 || args.payoutPct.length < 1) return null;
  const reference = args.stacks.map((s) => (fin(s) && s > 0 ? s : 0));
  const used = new Set<number>();
  const idxOf = new Map<string, number>();
  for (const p of args.table) {
    const obs = Object.hasOwn(args.stackByUser, p.userId) ? args.stackByUser[p.userId] : undefined;
    if (!fin(obs) || !(obs > 0)) return null;
    let at = -1;
    for (let i = 0; i < reference.length; i++)
      if (!used.has(i) && Math.abs(reference[i]! - obs) <= 0.005) {
        at = i;
        break;
      }
    if (at < 0) return null;
    used.add(at);
    idxOf.set(p.userId, at);
  }
  for (const p of args.table) reference[idxOf.get(p.userId)!] = Math.max(0, p.chips);
  const field: PrizeField = {
    reference,
    idxOf,
    payouts: args.payoutPct.map((v) => (fin(v) && v > 0 ? v : 0)),
    mutable: [...used].sort((a, b) => a - b),
    estimators: new Map(),
  };
  fieldBuilds++;
  fieldCache.set(args.key, field);
  while (fieldCache.size > PRIZE_PRICE_FIELD_CACHE_MAX)
    fieldCache.delete(fieldCache.keys().next().value as string);
  return field;
}

/** A stack vector of the field: the reference with the given table players' chips. */
export function fieldVector(field: PrizeField, chips: ReadonlyMap<number, number>): number[] {
  const v = field.reference.slice();
  for (const [i, c] of chips) v[i] = Math.max(0, c);
  return v;
}

/** Prize equity of idx at the vector; a player at 0 is valued at the place he busts in (alive before the pot). */
export function prizeEquityOf(
  field: PrizeField,
  idx: number,
  vector: number[],
  aliveBefore: number,
  error: { max: number }
): number {
  if (!((vector[idx] ?? 0) > 0)) return field.payouts[aliveBefore - 1] ?? 0;
  let est = field.estimators.get(idx);
  if (!est) {
    est = createIcmEquityEstimator(
      field.reference,
      field.payouts,
      idx,
      field.mutable,
      undefined,
      undefined,
      true
    );
    field.estimators.set(idx, est);
  }
  const e = est.estimate(vector);
  if (fin(e.errorBound) && e.errorBound > error.max) error.max = e.errorBound;
  return e.equity;
}

/**
 * A caller's bubble factor against the Horse's jam: what calling and losing costs him over what calling and winning
 * gains him, against folding (Malmuth-Harville on the field; clamped to the Nash tables' 1..3).
 */
export function callerBubbleFactor(args: {
  field: PrizeField;
  callerIdx: number;
  base: ReadonlyMap<number, number>;
  fold: ReadonlyMap<number, number>;
  win: ReadonlyMap<number, number>;
  lose: ReadonlyMap<number, number>;
  aliveBefore: number;
  error: { max: number };
}): number {
  const at = (m: ReadonlyMap<number, number>) =>
    prizeEquityOf(
      args.field,
      args.callerIdx,
      fieldVector(args.field, new Map([...args.base, ...m])),
      args.aliveBefore,
      args.error
    );
  const now = at(args.fold);
  const gain = at(args.win) - now;
  const loss = now - at(args.lose);
  if (!(gain > 1e-12)) return 3;
  return Math.max(1, Math.min(3, loss / gain));
}

/** One way the action can end: probability and the Horse's and the table's chips after it. */
export interface PrizeOutcome {
  readonly p: number;
  /** idx -> chips after the hand (table players only; anyone absent keeps his base chips). */
  readonly chips: ReadonlyMap<number, number>;
  /** Bounty value won in this outcome, in chips (0 none). */
  readonly bountyChips?: number;
}

export interface PrizePriceVerdict {
  readonly verdict: 'stop' | 'add' | 'keep';
  /** Prize value of the action minus the alternative (prize units, payout curve). */
  readonly psi: number;
  /** Chip value of the action minus the alternative, chips. */
  readonly chipDiff: number;
  /** Local prize value of one chip. */
  readonly slope: number;
  readonly margin: number;
  readonly icmWeight: number;
  readonly runwayChips: number;
}

/**
 * The verdict for an action (prize-world outcomes `act`, chip-world outcomes `actChip`) against the alternative
 * `alt` (one or more outcomes, the same in both worlds). `mode` 'stop' judges an action the engine chose; 'add'
 * judges a jam the engine folded.
 */
export function priceStackOff(args: {
  field: PrizeField;
  heroIdx: number;
  base: ReadonlyMap<number, number>;
  aliveBefore: number;
  act: readonly PrizeOutcome[];
  actChip: readonly PrizeOutcome[];
  alt: readonly PrizeOutcome[];
  bigBlind: number;
  runwayChips: number;
  /** Share of the value that is prize equity (1 regular; the prize pool share in a bounty event; 0 while entry is open). */
  icmWeight: number;
  mode: 'stop' | 'add';
}): PrizePriceVerdict | null {
  const { field, heroIdx, base } = args;
  const error = { max: 0 };
  const heroChipsOf = (o: PrizeOutcome): number =>
    o.chips.has(heroIdx) ? o.chips.get(heroIdx)! : (base.get(heroIdx) ?? 0);
  const value = (chips: number, o: PrizeOutcome | null): number => {
    const kept = chips > 0 ? chips - args.runwayChips : 0;
    const merged = new Map(base);
    if (o) for (const [i, c] of o.chips) merged.set(i, c);
    merged.set(heroIdx, kept > 0 ? kept : 0);
    return prizeEquityOf(field, heroIdx, fieldVector(field, merged), args.aliveBefore, error);
  };
  const altChips = args.alt.reduce((a, o) => a + o.p * heroChipsOf(o), 0);
  const altMass = args.alt.reduce((a, o) => a + o.p, 0);
  if (!(altMass > 0)) return null;
  const anchor = altChips / altMass;
  // the local prize value of a chip, at the alternative's chips (less the forced bets to the jump)
  const at = Math.max(0, anchor - args.runwayChips);
  const d = Math.max(args.bigBlind * 0.5, Math.min(at * 0.25, args.bigBlind * 4));
  let slope: number;
  if (at - d > 0) {
    const hi = value(anchor + d, null);
    const lo = value(anchor - d, null);
    slope = (hi - lo) / (2 * d);
  } else {
    const hi = value(anchor + d, null);
    const lo = value(anchor, null);
    slope = (hi - lo) / d;
  }
  if (!fin(slope)) return null;
  if (!(slope > 0)) {
    // the forced bets to the next pay jump take the whole stack in every nearby valuation: this stack cannot fold
    // into the money and keeps gambling (never stopped, never added)
    return {
      verdict: 'keep',
      psi: 0,
      chipDiff: 0,
      slope: 0,
      margin: 0,
      icmWeight: Math.max(0, Math.min(1, args.icmWeight)),
      runwayChips: args.runwayChips,
    };
  }
  const w = Math.max(0, Math.min(1, args.icmWeight));
  const prizeOf = (outcomes: readonly PrizeOutcome[]): number | null => {
    let v = 0;
    let mass = 0;
    for (const o of outcomes) {
      if (!(o.p > 0)) continue;
      const c = heroChipsOf(o);
      const mh = value(c, o);
      const lin = slope * (c - args.runwayChips);
      v += o.p * (w * mh + (1 - w) * lin + slope * Math.max(0, o.bountyChips ?? 0));
      mass += o.p;
    }
    return mass > 0 ? v / mass : null;
  };
  const chipOf = (outcomes: readonly PrizeOutcome[]): number | null => {
    let v = 0;
    let mass = 0;
    for (const o of outcomes) {
      if (!(o.p > 0)) continue;
      v += o.p * (heroChipsOf(o) + Math.max(0, o.bountyChips ?? 0));
      mass += o.p;
    }
    return mass > 0 ? v / mass : null;
  };
  const pa = prizeOf(args.act);
  const pf = prizeOf(args.alt);
  const ca = chipOf(args.actChip);
  const cf = chipOf(args.alt);
  if (pa === null || pf === null || ca === null || cf === null) return null;
  const psi = pa - pf;
  const chipDiff = ca - cf;
  const margin = slope * PRIZE_PRICE_MARGIN_BB * args.bigBlind + 0.25 * error.max;
  const prizeOnly = psi - slope * chipDiff;
  let verdict: PrizePriceVerdict['verdict'] = 'keep';
  if (args.mode === 'stop' && psi < -margin && prizeOnly < -margin) verdict = 'stop';
  if (args.mode === 'add' && psi > margin && prizeOnly > margin) verdict = 'add';
  return {
    verdict,
    psi,
    chipDiff,
    slope,
    margin,
    icmWeight: w,
    runwayChips: args.runwayChips,
  };
}
