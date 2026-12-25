/**
 * ═══ A HOLD'EM TOURNAMENT ALL-IN IS PRICED ON PRIZE EQUITY AGAINST THE PLAYERS INVOLVED (2026-12-13) ═══
 *
 * Option holdemTournamentAllInIsPricedOnPrizeAgainstThePlayersInvolved (default OFF, read `=== true`; lane lead-20
 * worker prize2). The pure arithmetic; HorseLogic.holdemTournamentAllInPrizeDecision wires it.
 *
 * WHAT WAS WRONG (lane audit nlh7-icm-code, Dec 13 2026, code 0c5d3fccf2a; every item reproduced from code):
 *   1. The bubble factor is measured against the LARGEST OTHER STACK IN THE FIELD, not the player in the pot
 *      (IcmModel.bubbleFactor; HorseLogic.realIcmInputs). On 15,254 real hero x opponent pairs at final tables the
 *      engine's factor was above the true pairwise factor in 66% and never below; a stack that covers its opponent
 *      was charged 1.586 where the true figure is 1.217 (n 7,627): covering stacks paid MORE prize pressure than
 *      covered ones, the opposite of the owner's "big stacks should pressure".
 *   2. That factor reaches decisions as an additive premium min(0.14, (factor - 1) x 0.04) on strength bars: about a
 *      third of the true shift of the required equity (0.022 against 0.069 on average, n 15,254), and on a bar, not
 *      on the price.
 *   3. The call of a lone open-jam (20 bb or less) and the open-jam (15 bb or less) read chip-only Nash tables at the
 *      bubble, in the money and at the final table, and a random roll decides the mixed hands.
 *   4. In PKO and mystery events the pay-jump factor is null on every all-in price; in flat knockouts the prize
 *      weight divides by every bounty ever collected (0.647 against 0.970 on the heads still in play, n 156).
 *   The engine's exact Malmuth-Harville is correct (3,054 of 3,054 evaluations equal an independent implementation)
 *   and its payouts match the places paid (567 of 567 final tables): the defect is what it is asked, not the model.
 *
 * THE PRICE. In the prize zone (from placesBeforeTheMoney(paid) = ceil(paid / 2) places before the money, through
 * the final table, three or more left) a preflop all-in decision is priced in prize equity on the real field, with
 * the players actually in the pot or still to act moved and every other stack at its context value:
 *   - each way the action can end (everybody folds; each opponent who can call is the caller, with his probability,
 *     the Horse's equity against his calling range, the chips the two contest and the dead money), and the fold,
 *     are valued with the engine's Malmuth-Harville estimator: exact at 10 alive or fewer, its seeded clock sampler
 *     above (IcmModel.createIcmEquityEstimator, never the table-shared population);
 *   - a bust is worth the place it pays (icmBustPaysPlace); every branch in which the Horse keeps chips is valued
 *     at its chips less the forced bets to the next pay jump (allInPrizeRunwayChips, the same arithmetic as
 *     holdemTournamentPrizePressureIsPricedPerDecision), so a stack the blinds would take cannot fold into the money;
 *   - the action is taken exactly when its prize value is above the fold's. The prize price IS the decision: no
 *     premium on a strength bar, no margin, no random draw. Where the forced bets to the next jump take the whole
 *     stack the fold keeps, the stack cannot fold into the money: no price, the engine's decision stands.
 * An opponent's call of a jam is read from the Nash caller table AT HIS OWN PAIRWISE FACTOR AGAINST THE HORSE
 * (pairwisePrizeFactor: what calling and losing costs him over what calling and winning gains him, in prize equity,
 * against folding; clamped to the tables' 1..3). A covered stack therefore calls a covering stack tighter, and the
 * covering stack's jam takes more pots than in chips: big stacks pressure because the price says so.
 *
 * BOUNTY EVENTS. Only the prize part is weighted (allInPrizeWeight: the regular prize pool over the prize pool plus
 * the bounty money still in play, i.e. the live heads; a mystery event before its chests open keeps today's weight);
 * the rest of the value is linear in chips. No bounty value is added here: #13367 (the committed-pool head) is not
 * merged, so the bounty term on these paths stays exactly what it is today (zero) and nothing is counted twice.
 *
 * COST. Nothing here caches a field: the field is built per decision from the context, and the only reuse is the
 * estimator LRU every live ICM read already shares. An opponent's own factor in a field over 10 alive is read on the
 * sampler with ALL_IN_PRIZE_OPPONENT_TRIALS trials (it moves only which Nash cell is read, rounded to 0.01).
 *
 * Off: nothing here is read; every decision is byte-identical.
 */
import { createIcmEquityEstimator, type IcmEquityEstimator } from './IcmModel.js';

export const ALL_IN_PRIZE_OPTION =
  'holdemTournamentAllInIsPricedOnPrizeAgainstThePlayersInvolved' as const;
/** The zone starts this share of the paid places before the money (ceil; at least one place). */
export const ALL_IN_PRIZE_ZONE_SHARE = 0.5;
/** Deepest effective stack priced (the Nash tables' depth). */
export const ALL_IN_PRIZE_MAX_DEPTH_BB = 25;
/** At or under this effective depth the first-in and re-jam decision is jam or fold in both directions (the engine's
 *  push/fold line, V71_PUSH_FOLD_MAX_BB); deeper, an engine jam can only be stopped. */
export const ALL_IN_PRIZE_PUSH_FOLD_MAX_BB = 15;
/** Sampler trials for an opponent's own factor in a field over 10 alive (a cost bound, not a poker input). */
export const ALL_IN_PRIZE_OPPONENT_TRIALS = 240;
/** Busts per table-hand near the money (trn-bubble development data; holdemTournamentPrizePressureIsPricedPerDecision). */
export const ALL_IN_PRIZE_BUSTS_PER_TABLE_HAND = 0.39;

const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Places before the money where the zone starts, from the event's own paid places. */
export function placesBeforeTheMoney(spotsPaid: number): number {
  return Math.max(1, Math.ceil(Math.max(0, spotsPaid) * ALL_IN_PRIZE_ZONE_SHARE));
}

/** From placesBeforeTheMoney places before the money through the final table, three or more left. */
export function inAllInPrizeZone(playersLeft: number, spotsPaid: number): boolean {
  if (!(playersLeft > 2) || !(spotsPaid > 0)) return false;
  return playersLeft <= spotsPaid + placesBeforeTheMoney(spotsPaid);
}

/** The prize part's share of the value. 1 in a regular event; in a bounty event the regular prize pool over the
 *  prize pool plus the bounty money still in play (the live heads; an active mystery event: chests left x mean
 *  chest); a mystery event before its chests open, or heads that cannot be read: prize / (prize + bounty pool). */
export function allInPrizeWeight(t: {
  isPko?: boolean;
  isBounty?: boolean;
  isMysteryBounty?: boolean;
  mysteryBountyStage?: string;
  mysteryChestsLeft?: number;
  mysteryMeanCents?: number;
  prizePoolCents?: number;
  bountyPoolCents?: number;
  bountyFactor?: number;
  bountyByUser?: Readonly<Record<string, number>>;
  stackByUser?: Readonly<Record<string, number>>;
}): number {
  const bountyEvent = t.isPko === true || t.isBounty === true || t.isMysteryBounty === true;
  if (!bountyEvent) return 1;
  const prize = Math.max(0, Number(t.prizePoolCents) || 0);
  const pooled = (): number => {
    const bounty = Math.max(0, Number(t.bountyPoolCents) || 0);
    if (prize + bounty > 0) return prize / (prize + bounty);
    return 1 - Math.max(0, Math.min(1, Number(t.bountyFactor) || 0));
  };
  let inPlay: number | null = null;
  if (t.isMysteryBounty === true) {
    if (t.mysteryBountyStage === 'complete') inPlay = 0;
    else if (
      t.mysteryBountyStage === 'active' &&
      fin(t.mysteryChestsLeft) &&
      fin(t.mysteryMeanCents)
    )
      inPlay = Math.max(0, t.mysteryChestsLeft) * Math.max(0, t.mysteryMeanCents);
  } else if (t.bountyByUser && t.stackByUser) {
    let sum = 0;
    let any = false;
    for (const [user, chips] of Object.entries(t.stackByUser)) {
      if (!(fin(chips) && chips > 0)) continue;
      const head = Object.hasOwn(t.bountyByUser, user) ? t.bountyByUser[user] : undefined;
      if (fin(head) && head > 0) {
        sum += head;
        any = true;
      }
    }
    if (any) inPlay = sum;
  }
  if (inPlay === null) return pooled();
  return prize + inPlay > 0 ? prize / (prize + inPlay) : 0;
}

/** The forced bets the Horse pays until the next pay jump (chips), from what the context knows. */
export function allInPrizeRunwayChips(args: {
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
  const hands = busts / (ALL_IN_PRIZE_BUSTS_PER_TABLE_HAND * tables);
  const n = Math.max(2, Math.floor(args.tablePlayers));
  const perHand =
    (Math.max(0, args.smallBlind) + args.bigBlind + Math.max(0, args.anteChipsPerHand)) / n;
  return hands * perHand;
}

/** One decision's field: built per decision, never cached. */
export interface AllInPrizeField {
  readonly reference: number[];
  readonly payouts: number[];
  readonly idxOf: ReadonlyMap<string, number>;
  readonly mutable: number[];
  /** Players alive in the field before this pot. */
  readonly alive: number;
  readonly estimators: Map<number, IcmEquityEstimator>;
  /** The user the estimators are built for (the seat that decides; the estimator LRU counts seats by it). */
  readonly seatOwner: string | undefined;
  /** Largest error bound an estimate reported (0 exact). */
  errorMax: number;
}

/**
 * The field with every table player placed by identity (his context stack matched exactly, within 0.005, as the
 * live ICM reads match the deciding Horse) and moved to his chips at the start of this hand. Null where a table
 * player cannot be placed or the context has no paid places.
 */
export function allInPrizeField(args: {
  stacks: readonly number[];
  stackByUser: Readonly<Record<string, number>>;
  payoutPct: readonly number[];
  table: readonly { userId: string; chips: number }[];
  seatOwner?: string;
}): AllInPrizeField | null {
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
  const payouts = args.payoutPct.map((v) => (fin(v) && v > 0 ? v : 0));
  if (!(payouts.reduce((a, b) => a + b, 0) > 0)) return null;
  return {
    reference,
    payouts,
    idxOf,
    mutable: [...used].sort((a, b) => a - b),
    alive: reference.filter((s) => s > 0).length,
    estimators: new Map(),
    seatOwner: args.seatOwner,
    errorMax: 0,
  };
}

/** The field vector with the given players' chips (idx -> chips); everyone else at the reference. */
export function allInPrizeVector(
  field: AllInPrizeField,
  chips: ReadonlyMap<number, number>
): number[] {
  const v = field.reference.slice();
  for (const [i, c] of chips) v[i] = Math.max(0, c);
  return v;
}

/**
 * Prize equity (percent of the prize pool) of idx at the vector. A player at 0 is worth the place he busts in (the
 * field's alive count before this pot). `heroIdx` decides the trial count above 10 alive: the deciding Horse's own
 * equity on the engine's full sampler, an opponent's on ALL_IN_PRIZE_OPPONENT_TRIALS.
 */
export function allInPrizeEquity(
  field: AllInPrizeField,
  idx: number,
  vector: number[],
  heroIdx: number
): number {
  if (!((vector[idx] ?? 0) > 0)) return field.payouts[field.alive - 1] ?? 0;
  let est = field.estimators.get(idx);
  if (!est) {
    est = createIcmEquityEstimator(
      field.reference,
      field.payouts,
      idx,
      field.mutable,
      idx === heroIdx || field.alive <= 10 ? undefined : ALL_IN_PRIZE_OPPONENT_TRIALS,
      field.seatOwner,
      false
    );
    field.estimators.set(idx, est);
  }
  const e = est.estimate(vector);
  if (fin(e.errorBound) && e.errorBound > field.errorMax) field.errorMax = e.errorBound;
  return e.equity;
}

/**
 * The PAIRWISE prize factor of `actorIdx` against `oppIdx` for `riskChips` contested with `deadChips` already in the
 * pot: (prize lost by calling and losing) / (prize won by calling and winning), each against keeping the `fold`
 * chips. Every other player stays as `base` says. Null where nothing can be won. With dead 0 and fold = base this is
 * the textbook pairwise bubble factor (a bust valued at the place it pays).
 */
export function pairwisePrizeFactor(args: {
  field: AllInPrizeField;
  actorIdx: number;
  oppIdx: number;
  base: ReadonlyMap<number, number>;
  riskChips: number;
  deadChips?: number;
  /** The two players' chips if the actor folds (default: base). */
  fold?: ReadonlyMap<number, number>;
  heroIdx: number;
}): number | null {
  const { field, actorIdx, oppIdx, base } = args;
  const actor = base.get(actorIdx) ?? field.reference[actorIdx] ?? 0;
  const opp = base.get(oppIdx) ?? field.reference[oppIdx] ?? 0;
  const risk = Math.min(Math.max(0, args.riskChips), actor, opp);
  if (!(risk > 0)) return null;
  const dead = Math.max(0, args.deadChips ?? 0);
  const at = (m: ReadonlyMap<number, number>) =>
    allInPrizeEquity(
      field,
      actorIdx,
      allInPrizeVector(field, new Map([...base, ...m])),
      args.heroIdx
    );
  const now = at(args.fold ?? new Map());
  const win = at(
    new Map([
      [actorIdx, actor + risk + dead],
      [oppIdx, opp - risk],
    ])
  );
  const lose = at(
    new Map([
      [actorIdx, actor - risk],
      [oppIdx, opp + risk + dead],
    ])
  );
  const gain = win - now;
  const loss = now - lose;
  if (!(gain > 1e-12)) return null;
  return Math.max(0, loss / gain);
}

/** One way the action (or the fold) can end: probability and the chips after it (idx -> chips; absent = base). */
export interface AllInPrizeOutcome {
  readonly p: number;
  readonly chips: ReadonlyMap<number, number>;
}

export interface AllInPrizeVerdict {
  /** 'tie' where the two are worth exactly the same: the engine's decision stands. */
  readonly choose: 'act' | 'fold' | 'tie';
  /** Prize value of the all-in action and of the fold (percent of the prize pool, weighted). */
  readonly act: number;
  readonly fold: number;
  /** Local prize value of one chip at the fold (the linear part's price in a bounty event). */
  readonly slope: number;
  readonly weight: number;
  readonly runwayChips: number;
  readonly errorMax: number;
}

/**
 * The verdict: the all-in action (outcomes `act`) against the fold (outcomes `fold`), each valued in prize equity
 * at the Horse's chips less the forced bets to the next pay jump, the prize part weighted by `weight` and the rest
 * linear in chips at the local slope. Null where a value cannot be formed.
 */
export function priceAllInOnPrize(args: {
  field: AllInPrizeField;
  heroIdx: number;
  base: ReadonlyMap<number, number>;
  act: readonly AllInPrizeOutcome[];
  fold: readonly AllInPrizeOutcome[];
  bigBlind: number;
  runwayChips: number;
  weight: number;
}): AllInPrizeVerdict | null {
  const { field, heroIdx, base } = args;
  const runway = Math.max(0, args.runwayChips);
  const heroChipsOf = (o: AllInPrizeOutcome | null): number =>
    o && o.chips.has(heroIdx) ? o.chips.get(heroIdx)! : (base.get(heroIdx) ?? 0);
  const mh = (chips: number, o: AllInPrizeOutcome | null): number => {
    const kept = chips > 0 ? chips - runway : 0;
    const merged = new Map(base);
    if (o) for (const [i, c] of o.chips) merged.set(i, c);
    merged.set(heroIdx, kept > 0 ? kept : 0);
    return allInPrizeEquity(field, heroIdx, allInPrizeVector(field, merged), heroIdx);
  };
  const w = Math.max(0, Math.min(1, args.weight));
  const foldMass = args.fold.reduce((a, o) => a + (o.p > 0 ? o.p : 0), 0);
  if (!(foldMass > 0)) return null;
  const anchor = args.fold.reduce((a, o) => a + (o.p > 0 ? o.p * heroChipsOf(o) : 0), 0) / foldMass;
  // the forced bets to the next pay jump take the whole stack the fold keeps: this stack cannot fold into the money,
  // the prize price has nothing to say and the engine's decision stands (a must-gamble stack is never stopped)
  if (!(anchor - runway > 0)) return null;
  let slope = 0;
  if (w < 1) {
    const at = Math.max(0, anchor - runway);
    const d = Math.max(args.bigBlind * 0.5, Math.min(at * 0.25, args.bigBlind * 4));
    slope =
      at - d > 0
        ? (mh(anchor + d, null) - mh(anchor - d, null)) / (2 * d)
        : (mh(anchor + d, null) - mh(anchor, null)) / d;
    if (!fin(slope)) return null;
    slope = Math.max(0, slope);
  }
  const valueOf = (outcomes: readonly AllInPrizeOutcome[]): number | null => {
    let v = 0;
    let mass = 0;
    for (const o of outcomes) {
      if (!(o.p > 0)) continue;
      const c = heroChipsOf(o);
      const lin = w < 1 ? slope * (c > 0 ? c - runway : 0) : 0;
      v += o.p * (w * mh(c, o) + (1 - w) * lin);
      mass += o.p;
    }
    return mass > 0 ? v / mass : null;
  };
  const a = valueOf(args.act);
  const f = valueOf(args.fold);
  if (a === null || f === null || !fin(a) || !fin(f)) return null;
  return {
    choose: a > f ? 'act' : a < f ? 'fold' : 'tie',
    act: a,
    fold: f,
    slope,
    weight: w,
    runwayChips: runway,
    errorMax: field.errorMax,
  };
}
