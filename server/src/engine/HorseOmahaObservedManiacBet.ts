/**
 * AN OBSERVED MANIAC'S BET IS PRICED ON HIS OWN RECORD (omahaObservedManiacBetIsPricedOnHisOwnRecord; PLO lead-21
 * worker maniac21, 2026-12-17; default OFF, read `=== true`). Pure arithmetic: no telemetry, no memory of its own
 * (the caller passes the bettor's HUD reads), no draw.
 *
 * OWNER RULE (2026-10): "IN PLO WHEN AN AGGRESSIVE PLAYER IS PLAYING 75% + VPIP AND POTTING AND RAISING EVERY HAND"
 * the Horses must recognise it in real time, call off lighter and not raise a hand with the intention of folding.
 *
 * WHY (lane record plo-lead16-01BNteGa/maniac21/DIAGNOSIS.md). On Dec 16 2026 one person played 104 PLO4 hands at
 * 92% VPIP and won 939 bb without showdown. The engine's detector read him as an observed maniac raiser before the
 * flop (HorseOpponentExploit.maniacRaiseWidth on his own record) and widened its re-raises; after the flop nothing
 * read that evidence. Every turn and river fold was the exact-hand facing-bet price (omahaFacingBetEv) on PEOPLE'S
 * POOLED cell: his own shown-bet cell (72 hours, called-and-shown bets only) was empty at 13 of 22 turn folds and
 * 7 of 11 river folds, and his long-run record (the lifetime HUD packet of the decision) was never read there. The
 * model's win probability at the turn folds averaged 19.6%; the Horses' equity against his actual cards 38.3%.
 *
 * WHAT. For a bettor the caller has found to be an observed maniac on his own record with at least
 * OBSERVED_MANIAC_BET_MIN_HANDS lifetime hands, the non-value share of people's cell (q0, already moved by his
 * 72-hour cell when it holds a bet) is re-derived from his own measured numbers:
 *  1. HOW OFTEN HE BETS EACH STREET GIVEN THE ACTION. For every street of this hand on which he made the first
 *     wager (flop, turn, river up to the street decided), his own rate of that wager (HUD f.cbet / t.barrel /
 *     r.barrel when he was the street before's aggressor, else <s>.betCk; lifetime blended with recent, shrunk to
 *     people's rate by the statistic's own k) over PEOPLE'S rate of the same statistic (OBSERVED_MANIAC_BET_PEOPLE,
 *     measured on people only). The product over the streets is his chain. A bettor who gets to this bet `chain`
 *     times as often as people holds the value hands no more often than they do, so his value share is people's
 *     divided by the chain: qF = 1 - (1 - q0) / chain. A chain below 1 (he bets less often than people) lowers
 *     the non-value share the same way: two-way by construction.
 *  2. WHAT HE SHOWED WHEN CALLED. Only where his 72-hour cell is empty (otherwise q0 already holds his recent shown
 *     bets): his lifetime shown wagers of this street (HUD sd.strong.<s>: shown, and straight or better) against
 *     people's rate in the same unit, a Beta mean with OBSERVED_MANIAC_BET_SHOWN_PSEUDO pseudo-bets at people's
 *     rate. The ratio of not-strong rates multiplies qF. It can lower the share freely; it can raise it only as far
 *     as his frequency evidence does (at most max(1, chain)), so a record of weak-looking value hands alone never
 *     buys a call.
 * The result is returned as the multiplier of q0 the people prior already accepts (OmahaPeoplePriorInput.ratioScale),
 * so the turn share, the river regions and every cap of the price are the price's own.
 * Preflop width never enters: VPIP and PFR decide only whether the detector looks at him, never the share.
 * Identity never enters: the same arithmetic for every bettor.
 */

/** Lifetime hands in the decision's HUD packet below which the option does not act (a thin record prices nothing). */
export const OBSERVED_MANIAC_BET_MIN_HANDS = 40;
/** One street's own/people rate ratio is read inside these bounds. */
export const OBSERVED_MANIAC_BET_STREET_RATIO = Object.freeze({ min: 0.5, max: 2 });
/** The chain (product over the streets he bet) is read inside these bounds. */
export const OBSERVED_MANIAC_BET_CHAIN = Object.freeze({ min: 0.5, max: 2.5 });
/** Pseudo-bets of people's shown rate behind his lifetime shown wagers (the people prior's own record weight). */
export const OBSERVED_MANIAC_BET_SHOWN_PSEUDO = 8;

export type ObservedManiacGame = 'plo4' | 'plo5';
export type ObservedManiacStreet = 'flop' | 'turn' | 'river';
type Cell = readonly [hits: number, n: number];

/**
 * PEOPLE'S RATES, people only (no Horse action enters), PLO4/PLO5 cash, hands of 2026-11-20 06:00Z to 2026-12-17
 * (lane scripts maniac21/job/freq.py and shown.py over every hand a person was dealt into). `first` = he was the
 * aggressor of the street before and the street is unopened at his turn (HUD f.cbet / t.barrel / r.barrel);
 * `any` = the street is unopened at his first turn to act (HUD <s>.betCk); `strong` = his wagers of the street that
 * reached showdown unmucked and were a straight or better (HUD sd.strong.<s>). [hits, opportunities].
 */
export const OBSERVED_MANIAC_BET_PEOPLE: Readonly<
  Record<
    ObservedManiacGame,
    Readonly<Record<ObservedManiacStreet, { first: Cell; any: Cell; strong: Cell | null }>>
  >
> = Object.freeze({
  plo4: Object.freeze({
    flop: { first: [295, 461], any: [619, 1994], strong: null },
    turn: { first: [193, 274], any: [419, 1130], strong: [49, 118] },
    river: { first: [99, 164], any: [259, 740], strong: [44, 77] },
  }),
  plo5: Object.freeze({
    flop: { first: [2400, 4564], any: [3162, 8552], strong: null },
    turn: { first: [781, 1193], any: [2079, 4719], strong: [338, 698] },
    river: { first: [392, 677], any: [1001, 2721], strong: [245, 422] },
  }),
});

const rate = (c: Cell): number => (c[1] > 0 ? c[0] / c[1] : 0);
const clamp = (x: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, x));

/** One street of this hand on which the bettor made the first wager, and whether he was the aggressor before it. */
export interface ObservedManiacWager {
  street: ObservedManiacStreet;
  /** he was the aggressor of the street before (a continuation bet or a barrel) */
  continued: boolean;
}

/** The HUD statistic that counts this wager, and people's rate of it. */
export function observedManiacStatOf(
  game: ObservedManiacGame,
  w: ObservedManiacWager
): { stat: string; people: number } {
  const k = w.street[0];
  const cell = OBSERVED_MANIAC_BET_PEOPLE[game][w.street];
  return w.continued
    ? { stat: w.street === 'flop' ? 'f.cbet' : `${k}.barrel`, people: rate(cell.first) }
    : { stat: `${k}.betCk`, people: rate(cell.any) };
}

/**
 * The streets of this hand, up to and including `street`, on which the seat made the FIRST wager of the street, from
 * the public action history. Public actions only.
 */
export function observedManiacWagersOf(
  history: ReadonlyArray<{ stage: string; seat: number; action: string; isFullRaise?: boolean }>,
  seat: number,
  street: 'turn' | 'river'
): ObservedManiacWager[] {
  const order = ['preflop', 'flop', 'turn', 'river'];
  const upTo = order.indexOf(street);
  const lastAggressor: Record<string, number | null> = {};
  const first: Record<string, number | null> = {};
  for (const a of history ?? []) {
    const wager =
      a.action === 'bet' ||
      a.action === 'raise' ||
      (a.action === 'all_in' && a.isFullRaise !== undefined);
    if (!wager) continue;
    if (first[a.stage] === undefined) first[a.stage] = a.seat;
    lastAggressor[a.stage] = a.seat;
  }
  const out: ObservedManiacWager[] = [];
  for (let i = 1; i <= upTo; i++) {
    const st = order[i]!;
    if (first[st] !== seat) continue;
    out.push({
      street: st as ObservedManiacStreet,
      continued: lastAggressor[order[i - 1]!] === seat,
    });
  }
  return out;
}

export interface ObservedManiacBetInput {
  /** lifetime hands of the bettor in the decision's HUD packet */
  hands: number;
  /** the people prior's non-value share for this bet as served (people's cell, moved by his 72-hour cell) */
  share0: number;
  /** his own shrunk rate and people's rate for every street of this hand he bet first (the street decided last) */
  streets: ReadonlyArray<{ own: number | null; people: number }>;
  /** shown bets of his 72-hour cell the served share already read */
  cellShown: number;
  /** his lifetime shown wagers of the street decided (HUD sd.strong.<s>), and people's strong rate; null: none */
  shown: { n: number; strong: number; people: number } | null;
}
export interface ObservedManiacBetScale {
  /** the multiplier of share0 (OmahaPeoplePriorInput.ratioScale) */
  scale: number;
  /** the non-value share it asks for, before the price's own caps */
  share: number;
  chain: number;
  shownRatio: number;
}

/** The multiplier, or null when the record is too thin or the inputs cannot be read (the price stands as served). */
export function omahaObservedManiacBetScale(
  input: ObservedManiacBetInput
): ObservedManiacBetScale | null {
  if (!(input.hands >= OBSERVED_MANIAC_BET_MIN_HANDS)) return null;
  const q0 = input.share0;
  if (!Number.isFinite(q0) || !(q0 > 0) || !(q0 < 1)) return null;
  if (input.streets.length === 0) return null;
  let chain = 1;
  for (const s of input.streets) {
    if (s.own === null || !Number.isFinite(s.own) || !(s.people > 0)) return null;
    chain *= clamp(
      s.own / s.people,
      OBSERVED_MANIAC_BET_STREET_RATIO.min,
      OBSERVED_MANIAC_BET_STREET_RATIO.max
    );
  }
  chain = clamp(chain, OBSERVED_MANIAC_BET_CHAIN.min, OBSERVED_MANIAC_BET_CHAIN.max);
  // a chain of exactly 1 (no bet record of his own: every rate is people's) leaves the served share untouched
  const qF = chain === 1 ? q0 : Math.max(0, 1 - (1 - q0) / chain);
  let shownRatio = 1;
  const sh = input.shown;
  if (input.cellShown === 0 && sh && sh.n > 0 && sh.people > 0 && sh.people < 1) {
    const notStrongPeople = 1 - sh.people;
    const K = OBSERVED_MANIAC_BET_SHOWN_PSEUDO;
    const n = Math.max(0, sh.n);
    const notStrong = Math.max(0, n - Math.max(0, Math.min(n, sh.strong)));
    const own = (K * notStrongPeople + notStrong) / (K + n);
    shownRatio = Math.min(own / notStrongPeople, Math.max(1, chain));
  }
  const share = Math.max(0, Math.min(1, qF * shownRatio));
  return { scale: share / q0, share, chain, shownRatio };
}

/** People's strong rate of the street's shown wagers (null on the flop: not measured). */
export function observedManiacPeopleStrong(
  game: ObservedManiacGame,
  street: 'turn' | 'river'
): number | null {
  const c = OBSERVED_MANIAC_BET_PEOPLE[game][street].strong;
  return c ? rate(c) : null;
}
