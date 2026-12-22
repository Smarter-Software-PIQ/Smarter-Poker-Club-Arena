/**
 * A LOOSE PLAYER'S PREFLOP ALL-IN IN A CASH GAME IS CALLED OR FOLDED ON THE PRICE
 * (holdemCashPreflopAllInCallIsPriced, default OFF; PLO/NLH lane worker cashjam24, 2026-12-22).
 *
 * WHY. In No Limit Hold'em cash a Horse facing an all-in compared its hand strength with a fixed bar (0.88 to 0.93 after
 * three raises, HorsePreflop.ts) and was refused by a 30% / 35% stack cap past 40 big blinds. The price was never read:
 * ATs folded with 24 bb to win 89 against a player who moves in with any two cards. Tournaments price this call since
 * 2026-11-19; the cash side was never built (docs/horse-root-causes.d/the-cash-preflop-all-in-call-never-read-the-price.md).
 *
 * WHAT. The last step of a decision, at one kind of node: 3 or more dealt in, one board, everybody folded but one player
 * who is all in on a full raise, his public record loose. There the answer is a call when the Horse's equity against
 * what loose people show in that role (less the shown-only bias) beats the exact price by MARGIN, else a fold. Every other node is left alone:
 *  - a tight jammer, a thin record, no record: the bars as they are (Horses' own jams are far stronger; AQo has 0.33
 *    against them, 0.55 against loose people);
 *  - Lightning, where a minimum VPIP makes everybody look loose;
 *  - a 5-bet or later, a heads-up table, another player still in the pot: not measured.
 * Looseness is his PUBLIC VPIP from the stored floor-wide profile the decision carries on every worker, never the deciding
 * Horse's own view (a median of 4 hands). Nothing here reads who he is. Pure: no clock, no draw, no I/O.
 */
import type { HorseDecision, SeatPlayer } from '../types.js';
import type { HorseDecideOpts, HorseGameStateV2 } from './HorseLogic.js';
import { horseCallDeductionFraction } from './HorseCallDeductions.js';
import { HOLDEM_CLASSES, holdemClassOf } from './HorseHoldemTournamentAllInCall.js';
import { calculateContestablePot } from './PokerEngine.js';
import tables from './HorseHoldemCashPreflopJamRanges.json' with { type: 'json' };

/** Equity points over the price a call needs. */
export const CASH_PREFLOP_ALL_IN_MARGIN = 0.03;
/**
 * The table holds SHOWN hands, and a shown all-in is one somebody called. Measured on Horses' all-ins, where every card is
 * known (cashjam24, 2026-12-22): equity against the called ones overstates the equity against the actual cards at
 * last-to-act folds by 0.057 +/- 0.014 (111 folds, 69 jammers). Taken off before the price is met.
 */
export const CASH_PREFLOP_SHOWN_ONLY_BIAS = 0.057;
/** A role cell is read only with this many people of its own. */
export const CASH_PREFLOP_ALL_IN_MIN_PEOPLE = 5;

export type CashJamRole = 'open' | 'rejam' | 'over3';
interface JamCell {
  readonly players: number;
  readonly topShare: number;
  readonly eq: readonly number[];
}
const CELLS = tables.cells as unknown as Readonly<Record<string, JamCell | undefined>>;
const RULE = tables.rule;
if (tables.classes.length !== 169 || tables.classes.some((c, i) => c !== HOLDEM_CLASSES[i]))
  throw new Error('HorseHoldemCashPreflopJamRanges.json: class order differs from HOLDEM_CLASSES');

/** The jammer's public record: decayed hands and VPIP hands (120-hand half-life), this ring size plus the other. */
export interface PublicEntryRecord {
  readonly hands: number;
  readonly vpip: number;
}

export type CashPreflopAllInVerdict =
  | {
      readonly kind: 'priced';
      readonly answer: 'call' | 'fold';
      readonly role: CashJamRole;
      readonly equity: number;
      readonly price: number;
      readonly looseness: number;
      readonly call: number;
    }
  /** The node is this rule's (last to act against one all-in player) but it stands down, and why. */
  | {
      readonly kind: 'stands_down';
      readonly why:
        | 'lightning'
        | 'heads_up'
        | 'late_role'
        | 'thin_record'
        | 'not_loose'
        | 'unpriced';
    };

/** The looseness the option reads, or null on fewer than 20 straight hands of evidence. */
export function cashJammerLooseness(
  record: PublicEntryRecord | null,
  size: 'full' | 'short'
): number | null {
  if (!record || !Number.isFinite(record.hands) || !Number.isFinite(record.vpip)) return null;
  if (record.hands < RULE.minEvidence - 1e-6) return null;
  return (
    (record.vpip + RULE.priorHands * RULE.startingVpip[size]) / (record.hands + RULE.priorHands)
  );
}

/** The equity of hand class `cls` against a loose player's jam in `role`, the shown-only bias taken off; null where the cell is not read. */
export function cashJamEquity(role: CashJamRole, cls: string): number | null {
  const cell = CELLS[role];
  if (!cell || cell.players < CASH_PREFLOP_ALL_IN_MIN_PEOPLE || cell.topShare > 1 / 3) return null;
  const shown = cell.eq[HOLDEM_CLASSES.indexOf(cls)];
  const e = typeof shown === 'number' ? shown - CASH_PREFLOP_SHOWN_ONLY_BIAS : NaN;
  return e > 0 && e < 1 ? e : null;
}

/**
 * The verdict at this node, or null where the node is not this rule's. `recordOf` hands the public record of one player.
 * The caller has checked the game (two-card No Limit Hold'em cash, one board, no straddle, no bomb pot, no All-In-Or-Fold).
 */
export function cashPreflopAllInVerdict(
  player: SeatPlayer,
  gs: HorseGameStateV2,
  dealt: number,
  recordOf: (userId: string) => PublicEntryRecord | null
): CashPreflopAllInVerdict | null {
  if (gs.stage !== 'preflop' || player.cards.length !== 2) return null;
  const call = Math.min(Math.max(0, gs.currentBet - player.bet), player.stack);
  if (!(call > 0)) return null;
  const live = gs.players.filter(
    (p) => p.seat !== player.seat && !p.is_folded && (!p.is_sitting_out || p.is_all_in)
  );
  if (live.length !== 1) return null;
  const jammer = live[0];
  if (!jammer.is_all_in || jammer.stack > 1e-9 || jammer.bet < gs.currentBet - 1e-9) return null;
  // the last full raise is his, and it put him all in
  let raises = 0;
  let last = -1;
  for (const a of gs.actionHistory ?? []) {
    if (a.stage !== 'preflop') continue;
    if (a.action === 'raise' || a.action === 'bet' || (a.action === 'all_in' && a.isFullRaise)) {
      raises += 1;
      last = a.seat;
    }
  }
  if (raises === 0 || last !== jammer.seat) return null;
  const stand = (why: Extract<CashPreflopAllInVerdict, { kind: 'stands_down' }>['why']) =>
    ({ kind: 'stands_down', why }) as const;
  // Lightning holds the Horses to a minimum VPIP (they read 0.38 to 0.41 there): VPIP is no sign of a loose player
  if (gs.publicMemoryDomain?.speed === 'lightning') return stand('lightning');
  if (dealt < 3) return stand('heads_up');
  if (raises > 3) return stand('late_role');
  const role: CashJamRole = raises === 1 ? 'open' : raises === 2 ? 'rejam' : 'over3';
  const looseness = cashJammerLooseness(recordOf(jammer.user_id), dealt <= 5 ? 'short' : 'full');
  if (looseness === null) return stand('thin_record');
  if (looseness < RULE.looseVpip) return stand('not_loose');
  const cls = holdemClassOf(player.cards[0], player.cards[1]);
  const equity = cls === null ? null : cashJamEquity(role, cls);
  const deduction = horseCallDeductionFraction(player, gs, call);
  if (equity === null || deduction === null || deduction >= 1) return stand('unpriced');
  // what the call can win: dead money and every side pot capped at the Horse's stack (the request carries it; the same
  // function answers where a request does not)
  const winnable =
    typeof gs.contestablePot === 'number' && Number.isFinite(gs.contestablePot)
      ? gs.contestablePot
      : calculateContestablePot(gs.players, player.user_id, call);
  if (!Number.isFinite(winnable) || !(winnable > 0)) return stand('unpriced');
  const price = call / ((winnable + call) * (1 - deduction));
  return {
    kind: 'priced',
    answer: equity >= price + CASH_PREFLOP_ALL_IN_MARGIN ? 'call' : 'fold',
    role,
    equity,
    price,
    looseness,
    call,
  };
}

/** What the engine lends the last step: the game check, the dealt count, the public record, the call as the table takes it. */
export interface CashPreflopAllInHost {
  readonly inScope: boolean;
  readonly dealt: number;
  readonly recordOf: (userId: string) => PublicEntryRecord | null;
  readonly priced: (answer: 'call' | 'fold', thinkTime: number) => HorseDecision;
}

/** The last step: the priced answer at a node of its own whatever was handed in, else the decision it was given. */
export function holdemCashPreflopAllInReference(
  decision: HorseDecision,
  player: SeatPlayer,
  gs: HorseGameStateV2,
  opts: HorseDecideOpts,
  host: CashPreflopAllInHost
): { readonly decision: HorseDecision; readonly verdict: CashPreflopAllInVerdict | null } {
  if (opts.holdemCashPreflopAllInCallIsPriced !== true || !host.inScope)
    return { decision, verdict: null };
  const verdict = cashPreflopAllInVerdict(player, gs, host.dealt, host.recordOf);
  if (verdict?.kind !== 'priced') return { decision, verdict };
  const out = host.priced(verdict.answer, decision.thinkTime);
  const same = out.action === decision.action && (out.amount ?? null) === (decision.amount ?? null);
  return { decision: same ? decision : out, verdict };
}
