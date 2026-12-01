/**
 * THE RAISE OF THE HORSE'S OWN BET, PRICED ON THE RAISER'S OWN RECORD (omahaRaisedOwnBetReadsRaiserRecord; PLO-OWNER
 * lead-12 worker FACERAISE, 2026-12-01; default OFF, read `=== true`).
 *
 * WHY (plo-lead7-01TLQer8/l12-faceraise/BUILD.md, out/job1-tables.md, out/be-street.md; 30 days of PLO4/PLO5 cash with
 * people, public actions and shown cards only). People raise a Horse's first flop/turn wager 7.3% of the time; one
 * frequent player raises it 11.3%, and 18.9% when the bet is under 0.4 pot (people 9.1%). After a SMALL heads-up
 * Horse bet is raised the Horse folds 69.2% (n 406) against a zero-equity break-even of 52.7% (z +7.2); against
 * everybody else 65.9% against 49.1% (z +4.7): every raise of a small Horse bet profits before its cards are seen,
 * whoever makes it. The Horse folds the same share to a frequent raiser as to a rare one (56.8% vs 57.1%): the
 * decisions that fold (the V40 pressure cap on the flop, the turn facing-bet verdict) price the raise with one stated
 * raise row, never with how often THIS raiser raises a bet of this size.
 *
 * WHAT. PLO4/PLO5 cash, one board, high only, no bomb pot; the flop or the turn; HEADS-UP; the Horse made the
 * street's first wager and faces exactly one raise. When the decision every rule arrived at is a FOLD, the fold is
 * priced once more by the street's own facing-bet verdict (flop: omahaFlopFacingBetEvVerdict with its measured raise
 * range; turn: omahaFacingBetEvVerdict) against ONE raising range: the strongest W x rho of holdings, where
 *   rho  = the raiser's own lifetime public raise rate facing a first wager of the Horse's size band on this street
 *          (decision HUD statistic `${f|t}.rBet.${band}`), shrunk with the statistic's own k toward
 *   prior = people's measured raise rate in the same street x size band x board high-card class, heads-up
 *          (OMAHA_RAISED_OWN_BET_PEOPLE_RAISE; every person, 30 days; the anchor reader of the HUD replaces it when
 *          the equilibrium anchor is on),
 *   W    = the width of a raising range over its raise rate, fitted on people's SHOWN raises (mean beaten share of
 *          random holdings x 2 / rho; flop 4.41 +/- 0.38, turn 3.07 +/- 0.42; showdown-biased toward strength, so W
 *          is if anything too narrow).
 * The call is taken only where the verdict calls at the range one standard error toward the NARROW side (rho and W
 * each lowered by their own SE): inside the measurement error the fold the rules made stands. No constant margin,
 * no clamp of its own (the range share is bounded to [0.02, 0.95] as the sampler's top region is), no size rule.
 * It never turns a call into a fold and never makes a raise (the owner's nut-only turn raise and the out-of-position
 * draw raise rules are untouched). Identity never enters: the same arithmetic for every raiser, people's cells are
 * pooled over every person, his record is his own public record, no unshown card is read.
 */
import type { Card, HorseDecision, SeatPlayer } from '../types.js';
import type { HorseGameStateV2 } from './HorseLogic.js';
import { noteFire } from './BrainTelemetry.js';
import { omahaIsTournamentMode } from './HorseOmahaTournamentScope.js';
import { v81StreetWager } from './HorseOmahaBigBetCalls.js';
import {
  omahaFlopFacingBetEvSpot,
  omahaFlopFacingBetEvVerdict,
} from './HorseOmahaFlopFacingBetEv.js';
import { omahaFacingBetEvSpot, type OmahaFacingBetEvSpot } from './HorseOmahaFacingBetEv.js';
import { hudStat } from './opponentHud/OpponentHud.js';
import { OMAHA_RERAISED_FLOP_FOLD_RIVERS } from './HorseOmahaReraisedFlopFoldPriced.js';

export type OmahaRaisedOwnBetBand = 's' | 'm' | 'l';
export type OmahaRaisedOwnBetBoard = 'low' | 'mid' | 'high';

/** The HUD's size band of the Horse's own wager over the pot before it (s < 0.4, m < 0.75, l the rest). */
export function omahaRaisedOwnBetBandOf(frac: number): OmahaRaisedOwnBetBand {
  return frac < 0.4 ? 's' : frac < 0.75 ? 'm' : 'l';
}
/** The board's high card: low = nine or lower, mid = ten or jack, high = queen or higher. */
export function omahaRaisedOwnBetBoardOf(board: readonly Card[]): OmahaRaisedOwnBetBoard | null {
  const R = '23456789TJQKA';
  let hi = -1;
  for (const c of board) {
    const r = R.indexOf(
      String(c?.rank ?? '').toUpperCase() === '10' ? 'T' : String(c?.rank ?? '').toUpperCase()
    );
    if (r < 0) return null;
    hi = Math.max(hi, r);
  }
  if (hi < 0) return null;
  return hi <= 7 ? 'low' : hi <= 9 ? 'mid' : 'high';
}

/**
 * PEOPLE'S RAISE RATE facing the street's FIRST wager heads-up, [raises, faced], every person, PLO4 and PLO5 pooled,
 * 2026-11-01 .. 2026-12-01 15Z (l12-faceraise/out/people-cells.md; public actions only). Overbets read the 'l' row.
 */
export const OMAHA_RAISED_OWN_BET_PEOPLE_RAISE: Readonly<
  Record<
    'flop' | 'turn',
    Readonly<
      Record<
        OmahaRaisedOwnBetBand,
        Readonly<Record<OmahaRaisedOwnBetBoard, readonly [number, number]>>
      >
    >
  >
> = Object.freeze({
  flop: {
    s: { low: [80, 409], mid: [90, 468], high: [154, 1315] },
    m: { low: [60, 409], mid: [42, 397], high: [101, 1100] },
    l: { low: [35, 253], mid: [20, 235], high: [37, 605] },
  },
  turn: {
    s: { low: [22, 121], mid: [49, 230], high: [122, 730] },
    m: { low: [12, 151], mid: [30, 266], high: [75, 775] },
    l: { low: [15, 224], mid: [13, 359], high: [65, 1309] },
  },
});
/** W and its SE per street (l12-faceraise/out/wfit.md). */
export const OMAHA_RAISED_OWN_BET_RANGE_WIDTH: Readonly<
  Record<'flop' | 'turn', readonly [number, number]>
> = Object.freeze({ flop: [4.41, 0.38], turn: [3.07, 0.42] });

const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const wager = (a: unknown) => a === 'bet' || a === 'raise' || a === 'all_in';

/** The spot: the Horse's own first wager on this street raised once, heads-up; null outside it. */
export function omahaRaisedOwnBetSpotOf(
  player: SeatPlayer,
  gs: HorseGameStateV2
): {
  street: 'flop' | 'turn';
  raiserSeat: number;
  raiserId: string | null;
  band: OmahaRaisedOwnBetBand;
  board: OmahaRaisedOwnBetBoard;
  game: 'plo4' | 'plo5';
} | null {
  const variant = String(gs.gameVariant ?? '').toLowerCase();
  if (variant !== 'plo4' && variant !== 'plo5') return null;
  const hole = player.cards ?? [];
  if (hole.length !== (variant === 'plo5' ? 5 : 4)) return null;
  if (omahaIsTournamentMode(gs)) return null;
  if (gs.gameMode !== undefined && gs.gameMode !== 'cash') return null;
  if (gs.bombPot === true) return null;
  if (
    (gs.boardCount ?? 1) > 1 ||
    (gs.communityCards2?.length ?? 0) > 0 ||
    (gs.communityCards3?.length ?? 0) > 0
  )
    return null;
  if (gs.variantRules?.splitLow8OrBetter === true) return null;
  if (gs.bettingStructure === 'fixed_limit' || gs.allInOrFold === true || gs.wagersCapped === true)
    return null;
  const street = gs.stage === 'flop' ? 'flop' : gs.stage === 'turn' ? 'turn' : null;
  if (!street) return null;
  const board = gs.communityCards ?? [];
  if (board.length !== (street === 'flop' ? 3 : 4)) return null;
  const live = (gs.players ?? []).filter((p) => !p.is_folded && !p.is_sitting_out);
  if (live.length !== 2) return null;
  let level = 0;
  const w: { seat: number; amount: number }[] = [];
  for (const a of gs.actionHistory ?? []) {
    if (String(a.stage) !== street || !wager(a.action)) continue;
    const amt = fin(a.amount) ? Math.max(0, a.amount) : 0;
    if (amt <= level + 0.005) continue;
    level = amt;
    w.push({ seat: a.seat, amount: amt });
  }
  if (w.length !== 2 || w[0]!.seat !== player.seat || w[1]!.seat === player.seat) return null;
  const bets = new Map((gs.players ?? []).map((p) => [p.seat, p.bet]));
  const faced = v81StreetWager(gs.actionHistory, street, bets, gs.pot);
  if (!faced) return null;
  const potAtStreet = faced.potBefore - w[0]!.amount;
  if (!(potAtStreet > 0.005)) return null;
  const bd = omahaRaisedOwnBetBoardOf(board);
  if (!bd) return null;
  const raiser = live.find((p) => p.seat === w[1]!.seat);
  return {
    street,
    raiserSeat: w[1]!.seat,
    raiserId: raiser?.user_id ?? null,
    band: omahaRaisedOwnBetBandOf(w[0]!.amount / potAtStreet),
    board: bd,
    game: variant,
  };
}

/** rho for the raiser (his record over people's cell) with its SE, and the raising range share at the narrow side. */
export function omahaRaisedOwnBetRange(
  spot: NonNullable<ReturnType<typeof omahaRaisedOwnBetSpotOf>>,
  telemetry: boolean
): { rho: number; se: number; n: number; prior: number; share: number; shareNarrow: number } {
  const [raises, faced] = OMAHA_RAISED_OWN_BET_PEOPLE_RAISE[spot.street][spot.band][spot.board];
  const prior = raises / faced;
  const priorSe = Math.sqrt((prior * (1 - prior)) / faced);
  const stat = `${spot.street === 'flop' ? 'f' : 't'}.rBet.${spot.band}`;
  let rho = prior;
  let n = 0;
  let k = 0;
  if (spot.raiserId) {
    const r = hudStat(spot.raiserId, spot.game, stat, prior, telemetry);
    if (fin(r.p)) rho = Math.max(0, Math.min(1, r.p));
    n = fin(r.n) ? r.n : 0;
    k = fin(r.k) ? r.k : 0;
  }
  // the shrunk rate's SE: his binomial part over n + k, people's cell SE through the prior's weight k / (n + k)
  const w = n + k > 0 ? k / (n + k) : 1;
  const own = n + k > 0 ? Math.sqrt((rho * (1 - rho)) / (n + k)) : 0;
  const se = Math.sqrt(own * own + (w * priorSe) ** 2);
  const [W, seW] = OMAHA_RAISED_OWN_BET_RANGE_WIDTH[spot.street];
  const bound = (x: number) => Math.max(0.02, Math.min(0.95, x));
  return {
    rho,
    se,
    n,
    prior,
    share: bound(W * rho),
    shareNarrow: bound(Math.max(0, W - seW) * Math.max(0, rho - se)),
  };
}

/** What HorseLogic hands the rule: its own pricing inputs (the verdicts' context). */
export interface OmahaRaisedOwnBetRuleDeps {
  telemetry: boolean;
  rake: number;
  inPosition: boolean;
  /** the turn facing-bet verdict on a given spot (HorseLogic's own context: rake, realization); null if it cannot */
  turnVerdict: (spot: OmahaFacingBetEvSpot) => { call: boolean; ev: number } | null;
}

/**
 * The rule: a heads-up flop/turn fold facing a raise of the Horse's own first wager becomes a call where the street's
 * verdict calls against the raiser's measured range at its narrow side. Anything else returns the decision given.
 */
export function omahaRaisedOwnBetRule(
  decision: HorseDecision,
  player: SeatPlayer,
  gs: HorseGameStateV2,
  deps: OmahaRaisedOwnBetRuleDeps
): HorseDecision {
  if (decision.action !== 'fold') return decision;
  try {
    const spot = omahaRaisedOwnBetSpotOf(player, gs);
    if (!spot) return decision;
    const range = omahaRaisedOwnBetRange(spot, deps.telemetry);
    const hole = player.cards ?? [];
    const board = gs.communityCards ?? [];
    const dead = player.knownDeadCards ?? [];
    let paid = 0;
    let allIn = false;
    const callsAt = (share: number): boolean | null => {
      if (spot.street === 'flop') {
        const s = omahaFlopFacingBetEvSpot(player, gs);
        if (!s || !s.isRaise) return null;
        paid = s.paid;
        allIn = s.allIn;
        const v = omahaFlopFacingBetEvVerdict(
          { ...s, valueShare: share, priorBluff: 0 },
          hole,
          board,
          dead,
          null,
          {
            rake: deps.rake,
            inPosition: deps.inPosition,
            measuredRaiseRange: true,
            // the verdict runs once more on top of the decision every rule already made: the smaller river sample
            // measured for that use (OMAHA_RERAISED_FLOP_FOLD_RIVERS: 3 rivers per turn card, mean equity difference
            // 0.017 from the full count on 445 audited heads-up flop decisions) keeps it inside the cost law
            riversPerTurn: OMAHA_RERAISED_FLOP_FOLD_RIVERS,
          }
        );
        return v ? v.call : null;
      }
      const s = omahaFacingBetEvSpot(player, gs);
      if (!s || !s.isRaise || s.street !== 'turn') return null;
      paid = s.paid;
      allIn = s.allIn;
      const v = deps.turnVerdict({ ...s, valueShare: share, priorBluff: 0 });
      return v ? v.call : null;
    };
    const narrow = callsAt(range.shareNarrow);
    if (narrow === null) return decision;
    if (!narrow) {
      if (deps.telemetry) {
        const central = range.shareNarrow < range.share ? callsAt(range.share) : false;
        noteFire(
          central ? 'omaha_raised_own_bet_record_inside_error' : 'omaha_raised_own_bet_record_fold'
        );
      }
      return decision;
    }
    if (deps.telemetry) {
      noteFire('omaha_raised_own_bet_record_call');
      if (range.n > 0) noteFire('omaha_raised_own_bet_record_own_read');
    }
    const called: HorseDecision = allIn
      ? { ...decision, action: 'all_in' }
      : { ...decision, action: 'call', amount: paid };
    if (allIn) delete called.amount;
    delete called.continuationGuard;
    return called;
  } catch {
    if (deps.telemetry) noteFire('omaha_strategy_rule_failed');
    return decision;
  }
}
