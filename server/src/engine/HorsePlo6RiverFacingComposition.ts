/**
 * PLO6 RIVER FACING A BET IS PRICED ON A MEASURED COMPOSITION (option `plo6RiverFacingBetIsCompositionPriced`, default
 * OFF, read `=== true`; PLO lead-16 worker plo6-river-v2, 2026-12-08).
 *
 * Owner order 2026-12-08 2:44 PM CST: PLO6 Horse play is audited and improved fully (supersedes every earlier "PLO6
 * never" note). Lead ruling: the river only (the turn stays out until an exact turn evaluation is cheap enough); V58/V59
 * and the PLO6 paired-board fold are fixed rules that override the price, in scope to be replaced by priced decisions.
 *
 * ROOT CAUSE (docs/horse-root-causes.d/plo6-river-facing-bet-range-was-hand-set.md). v1 (plo6FacingBetIsLinePriced,
 * PR #12988) priced the call against a range whose value share and bluff weight were HAND-SET priors (plo6V2Spot): a
 * value-heavy range nobody had measured. It lost to bluffers (-51 bb per changed node), did not close the people river
 * over-fold and in the audited set fixed 12 while newly wrong 101. People's PLO6 river wagers could not be measured
 * directly either: every PLO6 cell is 49-80% one player.
 *
 * WHAT IT DOES. PLO6 cash (table, Lightning), one board, no bomb pot, no All-In-Or-Fold, no hi-lo, pot-limit, the RIVER,
 * HEADS-UP (the bettor is the only other live player), facing his bet or his raise of the Horse's bet:
 *  - his range is a MEASURED composition (HorsePlo6RiverFacingCompositionTables.json, scripts/ops/
 *    plo6-river-facing-composition-fit.mjs): the strength histogram (share of his own-size holdings that beat his shown
 *    hand, the river-opening bins) of people's shown river wagers by kind (bet / raise), line and size, EACH PLAYER
 *    COUNTED ONCE; cells merge until one passes the dominance rule (no player over 1/3 of its wagers, top three not
 *    over 2/3, at least 5 players): line+size -> size -> line -> all, sources PLO6 -> PLO4+PLO5 -> PLO4 -> PLO5. None
 *    qualifies -> no action. Today the PLO6 cells qualify only for small first bets and the agg line; elsewhere PLO4;
 *  - the Horse's equity against it is exact: six-card card removal over his holdings (omahaOpeningBinsOnBoard six),
 *    the Horse's share of each bin; its standard error is the spread of that equity over the cell's per-player
 *    histograms / sqrt(players);
 *  - it acts only when P(the alternative is better) >= 0.75 after that error, both ways: a fold becomes the call when
 *    equity - price >= 0.674 SE; a call becomes the fold when price - equity >= 0.674 SE. price = call / (pot + call),
 *    the pot including his wager. Inside the band the decision given stands. A raise is never made or removed.
 * When the call is priced, the paired-board fold stands aside for that decision. Node-pure: no RNG, no memory, no
 * identity, no unshown card.
 */
import type { Card, SeatPlayer } from '../types.js';
import type { HorseGameStateV2 } from './HorseLogic.js';
import { omahaOpeningBinsOnBoard } from './HorseOmahaRiverOpeningBet.js';
import { withSixCardCount } from './HorseOmahaFacingBetEv.js';
import { omahaIsTournamentMode } from './HorseOmahaTournamentScope.js';
import tables from './HorsePlo6RiverFacingCompositionTables.json' with { type: 'json' };

interface CompCell {
  wagers: number;
  players: number;
  top1: number;
  top3: number;
  refused: boolean;
  hist: number[];
  hists: number[][];
}
const T = tables as unknown as {
  version: string;
  refuse: { top1: number; top3: number; minPlayers: number };
  order: { sources: string[] };
  cells: Record<string, CompCell>;
};
export const PLO6_RIVER_FACING_COMPOSITION_VERSION: string = T.version;
/** One-sided 0.75 quantile of the normal. */
export const PLO6_RIVER_FACING_Z = 0.674;

const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const WAGER = new Set(['bet', 'raise', 'all_in']);

export type Plo6RiverFacingLine = 'agg' | 'vsAgg' | 'chk';
export interface Plo6RiverFacingSpot {
  bettor: SeatPlayer;
  kind: 'b' | 'r';
  line: Plo6RiverFacingLine;
  size: number;
  paid: number;
  price: number;
  allInCall: boolean;
}

/** The size cell of a wager of `x` x the pot before it (the fit's cells). */
export function plo6RiverFacingSizeCell(x: number): 's1' | 's2' | 's3' | 's4' {
  return x <= 0.35 ? 's1' : x <= 0.6 ? 's2' : x <= 0.85 ? 's3' : 's4';
}

/** The spot, or null: PLO6 cash heads-up river facing his bet or raise. */
export function plo6RiverFacingSpot(
  player: SeatPlayer,
  gs: HorseGameStateV2
): Plo6RiverFacingSpot | null {
  try {
    if (String(gs.gameVariant ?? '').toLowerCase() !== 'plo6') return null;
    if (String(gs.stage ?? '') !== 'river') return null;
    if (omahaIsTournamentMode(gs)) return null;
    if (
      gs.variantRules?.splitLow8OrBetter ||
      (gs.boardCount ?? 1) !== 1 ||
      gs.communityCards2?.length ||
      gs.communityCards3?.length ||
      gs.bombPot === true ||
      gs.allInOrFold ||
      gs.wagersCapped === true ||
      gs.bettingStructure === 'fixed_limit'
    )
      return null;
    if ((gs.communityCards ?? []).length !== 5) return null;
    if ((player.cards ?? []).length !== 6) return null;
    if (player.is_folded || player.is_all_in || !(player.stack > 0)) return null;
    const toCall = fin(gs.toCall)
      ? gs.toCall
      : Math.max(0, (gs.currentBet || 0) - (player.bet || 0));
    if (!(toCall > 0.005)) return null;
    if (!fin(gs.pot) || !(gs.pot > toCall)) return null;
    const live = (gs.players ?? []).filter(
      (p) => p.seat !== player.seat && !p.is_folded && !p.is_sitting_out
    );
    if (live.length !== 1) return null;
    const bettor = live[0];
    const history = Array.isArray(gs.actionHistory) ? gs.actionHistory : [];
    const river = history.filter((a) => String(a.stage) === 'river');
    const last = [...river].reverse().find((a) => WAGER.has(String(a.action)));
    if (!last || last.seat !== bettor.seat) return null;
    const kind = river.some((a) => a.seat === player.seat && WAGER.has(String(a.action)))
      ? 'r'
      : 'b';
    let turnLast: number | null = null;
    for (const a of history)
      if (String(a.stage) === 'turn' && WAGER.has(String(a.action))) turnLast = a.seat;
    const line: Plo6RiverFacingLine =
      turnLast === null ? 'chk' : turnLast === bettor.seat ? 'agg' : 'vsAgg';
    const stack = Math.max(0, player.stack);
    const paid = Math.min(toCall, stack);
    const price = paid / (gs.pot + paid);
    if (!fin(price) || !(price > 0) || !(price < 1)) return null;
    return {
      bettor,
      kind,
      line,
      size: toCall / (gs.pot - toCall),
      paid,
      price,
      allInCall: toCall >= stack - 0.005,
    };
  } catch {
    return null;
  }
}

/** True when the cell passes the dominance rule. */
export function plo6RiverFacingCellUsable(c: CompCell | undefined | null): c is CompCell {
  return (
    !!c &&
    !c.refused &&
    c.top1 <= T.refuse.top1 + 1e-9 &&
    c.top3 <= T.refuse.top3 + 1e-9 &&
    c.players >= T.refuse.minPlayers &&
    Array.isArray(c.hists) &&
    c.hists.length >= T.refuse.minPlayers
  );
}

/** The first usable cell for the spot (merging line+size -> size -> line -> all, sources in order), or null. */
export function plo6RiverFacingCell(
  kind: 'b' | 'r',
  line: Plo6RiverFacingLine,
  size: number
): { key: string; cell: CompCell } | null {
  const s = plo6RiverFacingSizeCell(size);
  for (const src of T.order.sources)
    for (const key of [
      `${src}|${kind}|${line}|${s}`,
      `${src}|${kind}|all|${s}`,
      `${src}|${kind}|${line}|all`,
      `${src}|${kind}|all|all`,
    ]) {
      const c = T.cells[key];
      if (plo6RiverFacingCellUsable(c)) return { key, cell: c };
    }
  return null;
}

interface Bins {
  mass0: number[];
  mass: number[];
  beat: number[];
  tie: number[];
}
/** The Horse's equity against a strength histogram, exact card removal (the river-opening arithmetic). */
export function plo6RiverFacingEquity(hist: readonly number[], bins: Bins): number | null {
  const nb = bins.mass0.length;
  if (hist.length !== nb) return null;
  const w0 = hist.map((h, b) => (bins.mass0[b] > 0 ? Math.max(0, h) : 0));
  const s0 = w0.reduce((a, b) => a + b, 0);
  if (!(s0 > 0)) return null;
  const w1 = w0.map((x, b) => (bins.mass0[b] > 0 ? ((x / s0) * bins.mass[b]) / bins.mass0[b] : 0));
  const s1 = w1.reduce((a, b) => a + b, 0);
  if (!(s1 > 0)) return null;
  let eq = 0;
  for (let b = 0; b < nb; b++) eq += (w1[b] / s1) * (bins.beat[b] + bins.tie[b] / 2);
  return eq;
}

export interface Plo6RiverFacingVerdict {
  equity: number;
  se: number;
  price: number;
  paid: number;
  allInCall: boolean;
  key: string;
  players: number;
  kind: 'b' | 'r';
  callPriced: boolean;
  foldPriced: boolean;
}

/** The verdict at this node, or null outside the scope or with no usable cell. Pure on the node. */
export function plo6RiverFacingVerdict(
  player: SeatPlayer,
  gs: HorseGameStateV2
): Plo6RiverFacingVerdict | null {
  try {
    const spot = plo6RiverFacingSpot(player, gs);
    if (!spot) return null;
    const pick = plo6RiverFacingCell(spot.kind, spot.line, spot.size);
    if (!pick) return null;
    const bins = withSixCardCount(() =>
      omahaOpeningBinsOnBoard(
        player.cards as Card[],
        gs.communityCards as Card[],
        (player.knownDeadCards ?? []) as Card[],
        undefined,
        true
      )
    );
    if (!bins) return null;
    const equity = plo6RiverFacingEquity(pick.cell.hist, bins);
    if (equity === null) return null;
    const per = pick.cell.hists
      .map((h) => plo6RiverFacingEquity(h, bins))
      .filter((x): x is number => x !== null);
    if (per.length < 2) return null;
    const m = per.reduce((a, b) => a + b, 0) / per.length;
    const sd = Math.sqrt(per.reduce((a, x) => a + (x - m) ** 2, 0) / (per.length - 1));
    const se = sd / Math.sqrt(per.length);
    const z = PLO6_RIVER_FACING_Z * se;
    return {
      equity,
      se,
      price: spot.price,
      paid: spot.paid,
      allInCall: spot.allInCall,
      key: pick.key,
      players: per.length,
      kind: spot.kind,
      callPriced: equity - spot.price >= z && equity > spot.price,
      foldPriced: spot.price - equity >= z && spot.price > equity,
    };
  } catch {
    return null;
  }
}

/**
 * Receipt validator seam (request-pure): may the rule have turned `before` into `after` here? A call only for the
 * exact chips of the call.
 */
export function plo6RiverFacingCompositionAdmits(
  player: SeatPlayer,
  gs: HorseGameStateV2,
  before: string,
  after: string,
  amount: number | null | undefined
): boolean {
  const v = plo6RiverFacingVerdict(player, gs);
  if (!v) return false;
  if (after === 'fold') return (before === 'call' || before === 'all_in') && v.foldPriced;
  if (after === 'call' && before === 'fold')
    return v.callPriced && fin(amount) && Math.abs(amount - v.paid) <= 0.011;
  if (after === 'all_in' && before === 'fold') return v.callPriced && v.allInCall;
  return false;
}
