/**
 * omahaBombPotFacingBetIsPriced (default OFF, read === true; PLO-OWNER lead-14 worker BOMBPOT 2026-12-03,
 * plo-lead7-01TLQer8/l14-bombpot/BUILD.md, bars BARS.md sha256 b412832a...).
 *
 * Scope: PLO5 cash, high only, a bomb pot dealt on exactly two boards, flop/turn/river, the Horse facing a wager.
 * PLO4, PLO6 and single-board bomb pots are not gradeable on the people data (4 / 1 / 0 hands in 14 days) and are
 * untouched.
 *
 * Why: in a bomb pot every priced facing-bet option stands aside ("no bomb pot"), so the V38 verdict decided with the
 * equity against EVERY live opponent (players still to act counted as showdown contenders) priced against a heads-up
 * pot (the pot and the bet only), the V40 class cap read from one board, and the V36 / V86 raises were coin flips
 * (fastRandom() < 0.85 / 0.9 after a "lock" measured against the whole dealt range; a hash below 0.78).
 *
 * The price: contenders are the bettor and the players who matched the wager; each player still to act continues
 * with people's measured bomb-pot continue rate for the street and, when he does, the pot grows by his call. The
 * equity is the engine's correlated two-board sample against those contenders with the engine's own postflop bands
 * (the bettor narrowed by his action, no preflop filter: nobody chose to play a bomb pot).
 *   EV(call) = sum_k P(k) * R * E(in + k) * (pot + toCall * (1 + k)) * (1 - ded) - toCall
 * A fold becomes a call only when EV(call) > +SE, a call a fold only when EV(call) < -SE (SE = the sample's error);
 * inside the error the ruled action stands. A raise is never a roll: raise (a pot raise) only when EV(call) > 0 and
 * the equity against the contenders is at least 0.5 + SE (each further chip they put in is then worth more than it
 * costs); otherwise call or fold by the price. Deterministic given the sample; draws no decision roll.
 */
import type { Card, HorseDecision, SeatPlayer } from '../types.js';
import type { HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import {
  restoreFastRandom,
  saveFastRandom,
  simulateCorrelatedMultiBoardEquity,
  variantInfo,
  type OppPostflopRead,
} from './HorseEval.js';
import { realizationFactor } from './GtoFacingDefenseV32.js';
import { noteFire } from './BrainTelemetry.js';

/** People's answers to a wager in PLO5 bomb pots (call or raise = continue), FIT window 2026-11-19T23:30Z to
 *  2026-11-26T23:30Z, people-present hands only (l14-bombpot/BUILD.md). Never refitted on the held-out week. */
export const BOMB_POT_PEOPLE_CONTINUE: Readonly<Record<'flop' | 'turn' | 'river', { k: number; n: number }>> =
  Object.freeze({
    flop: Object.freeze({ k: 14, n: 31 }),
    turn: Object.freeze({ k: 18, n: 31 }),
    river: Object.freeze({ k: 7, n: 28 }),
  });

/** Sample size per joint two-board equity read. */
export const BOMB_POT_PRICE_ITERATIONS = 400;

export interface BombPotPriceInput {
  enabled: boolean;
  tournament: boolean;
  inPosition: boolean;
  /** the call's share of the pot lost to rake and jackpot (the facing-bet verdicts' deduction) */
  deduction: number;
  telemetry: boolean;
}

export interface BombPotPrice {
  evCall: number;
  se: number;
  eqContenders: number;
  seContenders: number;
  contenders: number;
  stillToAct: number;
  toCall: number;
  pot: number;
}

function streetOf(gs: HorseGameStateV2): 'flop' | 'turn' | 'river' | null {
  const s = String(gs.stage ?? '');
  return s === 'flop' || s === 'turn' || s === 'river' ? s : null;
}

/** True when the option governs this decision (pure: public state only). */
export function bombPotPricedInScope(
  player: SeatPlayer,
  gs: HorseGameStateV2,
  enabled: boolean,
  tournament: boolean
): boolean {
  if (!enabled || gs.bombPot !== true || tournament) return false;
  if (String(gs.gameVariant ?? '').toLowerCase() !== 'plo5') return false;
  const b2 = gs.communityCards2 ?? [];
  const b3 = gs.communityCards3 ?? [];
  if (b2.length < 3 || b3.length > 0 || (gs.communityCards ?? []).length < 3) return false;
  if (streetOf(gs) === null) return false;
  const vi = variantInfo('plo5');
  if (!vi.isOmaha || vi.isHiLo) return false;
  return Math.max(0, (gs.currentBet ?? 0) - (player.bet ?? 0)) > 1e-9 && (player.cards ?? []).length === 5;
}

function binom(n: number, k: number, p: number): number {
  let c = 1;
  for (let i = 0; i < k; i++) c = (c * (n - i)) / (i + 1);
  return c * p ** k * (1 - p) ** (n - k);
}

/** The price of continuing (exported for the law and the lane's replay). */
export function bombPotFacingBetPrice(
  player: SeatPlayer,
  gs: HorseGameStateV2,
  inp: BombPotPriceInput
): BombPotPrice | null {
  const street = streetOf(gs);
  if (street === null) return null;
  const stack = Math.max(0, player.stack ?? 0);
  const toCall = Math.min(stack, Math.max(0, (gs.currentBet ?? 0) - (player.bet ?? 0)));
  if (!(toCall > 0)) return null;
  const pot = Math.max(0, gs.pot ?? 0);
  const live = gs.players.filter(
    (p) => p.seat !== player.seat && !p.is_folded && (!p.is_sitting_out || p.is_all_in)
  );
  if (live.length === 0) return null;
  const reads: Array<OppPostflopRead | null> = [];
  let bands: Array<[number, number] | null>;
  try {
    bands = HorseMind.bandsForOpponents(
      player.seat,
      gs.players,
      gs.actionHistory,
      gs.bigBlind,
      true,
      gs.communityCards,
      reads,
      HorseMind.initialPublicMoney(gs.players, gs.actionHistory, gs.pot) ?? undefined
    );
  } catch {
    bands = live.map(() => null);
  }
  const cur = gs.currentBet ?? 0;
  const order = live.map((p, i) => ({ p, i }));
  const isIn = (p: SeatPlayer) => p.is_all_in || (p.bet ?? 0) >= cur - 1e-9;
  const inn = order.filter((x) => isIn(x.p));
  const yet = order.filter((x) => !isIn(x.p));
  const sorted = [...inn, ...yet];
  const bandsSorted = sorted.map((x) => bands[x.i] ?? null);
  const readsSorted = sorted.map((x) => reads[x.i] ?? null);
  const cont = BOMB_POT_PEOPLE_CONTINUE[street];
  const c = cont.k / cont.n;
  // the two most likely numbers of further callers carry the price (renormalised)
  const ks = Array.from({ length: yet.length + 1 }, (_, k) => ({ k, w: binom(yet.length, k, c) }))
    .sort((a, b) => b.w - a.w)
    .slice(0, 2);
  const wSum = ks.reduce((s, x) => s + x.w, 0) || 1;
  const boards: Card[][] = [gs.communityCards, gs.communityCards2 ?? []];
  const vi = variantInfo('plo5');
  const R = realizationFactor({ street, inPosition: inp.inPosition });
  const pay = Math.max(0, 1 - inp.deduction);
  const rng = saveFastRandom();
  let ev = -toCall;
  let var_ = 0;
  let eqIn = 0;
  let seIn = 0;
  try {
    const eqFor = (n: number) => {
      const r = simulateCorrelatedMultiBoardEquity(
        player.cards,
        boards,
        Math.max(1, n),
        vi,
        BOMB_POT_PRICE_ITERATIONS,
        bandsSorted.slice(0, n),
        player.knownDeadCards ?? [],
        readsSorted.slice(0, n)
      );
      const e = r.meanEquity;
      const s = Math.max(1, r.samples || BOMB_POT_PRICE_ITERATIONS);
      return { e, se: Math.sqrt(Math.max(e * (1 - e), 0.0025) / s) };
    };
    const base = eqFor(inn.length);
    eqIn = base.e;
    seIn = base.se;
    for (const { k, w } of ks) {
      const q = k === 0 ? base : eqFor(inn.length + k);
      const scale = (w / wSum) * R * (pot + toCall * (1 + k)) * pay;
      ev += scale * q.e;
      var_ += (scale * q.se) ** 2;
    }
  } catch {
    return null;
  } finally {
    restoreFastRandom(rng);
  }
  return {
    evCall: ev,
    se: Math.sqrt(var_),
    eqContenders: eqIn,
    seContenders: seIn,
    contenders: inn.length,
    stillToAct: yet.length,
    toCall,
    pot,
  };
}

type Kind = 'fold' | 'call' | 'raise';
function kindOf(d: HorseDecision, player: SeatPlayer, gs: HorseGameStateV2): Kind | null {
  if (d.action === 'fold') return 'fold';
  if (d.action === 'call') return 'call';
  if (d.action === 'raise' || d.action === 'bet') return 'raise';
  if (d.action === 'all_in') {
    const toCall = Math.max(0, (gs.currentBet ?? 0) - (player.bet ?? 0));
    return (player.stack ?? 0) > toCall + 1e-9 ? 'raise' : 'call';
  }
  return null;
}

/** The pot raise this option makes (pot-limit maximum, capped by the stack and the menu). */
export function bombPotPricedRaiseTo(player: SeatPlayer, gs: HorseGameStateV2, price: BombPotPrice): number {
  const cur = gs.currentBet ?? 0;
  let to = cur + price.pot + price.toCall;
  if (typeof gs.maxRaiseTo === 'number' && Number.isFinite(gs.maxRaiseTo)) to = Math.min(to, gs.maxRaiseTo);
  return Math.min(to, (player.bet ?? 0) + Math.max(0, player.stack ?? 0));
}

/**
 * The rule: given the decision every facing-bet rule arrived at, the priced answer (or the ruled one when the
 * price cannot be read or sits inside its error).
 */
export function omahaBombPotFacingBetRule(
  ruled: HorseDecision,
  player: SeatPlayer,
  gs: HorseGameStateV2,
  inp: BombPotPriceInput
): HorseDecision {
  if (!bombPotPricedInScope(player, gs, inp.enabled, inp.tournament)) return ruled;
  const was = kindOf(ruled, player, gs);
  if (was === null) return ruled;
  const price = bombPotFacingBetPrice(player, gs, inp);
  if (price === null) return ruled;
  let want: Kind;
  if (price.evCall < -price.se) want = 'fold';
  else if (price.evCall > 0 && price.eqContenders >= 0.5 + price.seContenders) want = 'raise';
  else if (price.evCall > price.se) want = 'call';
  else want = was === 'raise' ? 'call' : was;
  const stack = Math.max(0, player.stack ?? 0);
  if (want === 'raise') {
    const to = bombPotPricedRaiseTo(player, gs, price);
    const min = typeof gs.minRaiseTo === 'number' ? gs.minRaiseTo : (gs.currentBet ?? 0);
    if (!(to > (gs.currentBet ?? 0) + 1e-9) || to < min - 1e-9) want = 'call';
    else {
      if (inp.telemetry) noteFire('omaha_bomb_pot_priced_raise');
      if (was === 'raise' && Math.abs((ruled.amount ?? -1) - to) < 1e-9) return ruled;
      return to >= (player.bet ?? 0) + stack - 1e-9
        ? { ...ruled, action: 'all_in', amount: undefined }
        : { ...ruled, action: 'raise', amount: to };
    }
  }
  if (want === 'fold') {
    if (inp.telemetry) noteFire('omaha_bomb_pot_priced_fold');
    return was === 'fold' ? ruled : { ...ruled, action: 'fold', amount: undefined };
  }
  if (want === 'call') {
    if (inp.telemetry) noteFire('omaha_bomb_pot_priced_call');
    if (was === 'call') return ruled;
    return price.toCall >= stack - 1e-9
      ? { ...ruled, action: 'all_in', amount: undefined }
      : { ...ruled, action: 'call', amount: price.toCall };
  }
  return ruled;
}
