/**
 * omahaTournamentOwnRaiseReraisedInTheCommitZoneIsPriced (default OFF, read `=== true`; PLO lane worker plocommit28 for lead-28,
 * 2026-12-27). Root cause: docs/horse-root-causes.d/omaha-commit-zone-folded-its-own-raise-on-a-fixed-bar.md.
 *
 * THE DEFECT. In an Omaha tournament the commitment zone of HorsePreflop.ts (V25) answers a re-raise with a fixed
 * strength bar: 0.80 once two raises are in (the Horse's own open is one of the two), a little off for the pot odds,
 * 0.18 off only when 28% of the stack is already in. The same spot is priced by the V38 arithmetic of HorseLogic.ts
 * only when the call is 40% of the HORSE's stack, however little the re-raiser has left. So a Horse that covered the
 * re-raiser opened the button to pot, was re-raised by a player with one fifth of the pot behind, and folded at 2 to 1
 * (hands 63564878 and 63564886 of 2026-12-27), while the same spot with the short stack on the Horse's side called
 * (63564884). One spot, two rules, and the rule that folded read no price.
 *
 * THE FIX. Where the Horse has itself raised in this hand, faces a re-raise heads-up in the pot and the node is inside
 * the commitment zone, the answer is the priced verdict of HorseOmahaPreflopReraiseDefence.ts (the same arithmetic that
 * PLO4/PLO5 cash has answered a 3-bet with since 2026-11-19), in tournament form:
 *   - the price: the call against the pot it wins;
 *   - the re-raiser's commitment: what he has behind sets the stack-to-pot ratio after the call, and with it how much
 *     of the equity is realized (all of it when he is all in);
 *   - the equity of the Horse's exact cards against the top of hands his re-raise rate implies (his own public record
 *     through the opponent memory, the population mean without one; nothing reads whether he is a person or a Horse);
 *   - position: the realization is the measured in-position or out-of-position one, and out of position the answer
 *     must also clear OMAHA_COMMIT_ZONE_OUT_OF_POSITION_MARGIN of the pot (owner ruling: out of position needs a
 *     much stronger range), so every hand that continues out of position continues in position at the same price;
 *   - the tournament survival premium the zone's bar already carried (ctx.riskAdd, scaled by the root of the share
 *     of the stack at risk, as the V38 arithmetic scales it); no rake.
 * The re-raise back (the zone's pot raise) is chosen only when it is worth at least the call; it is priced with the
 * measured answer of a re-raiser to a re-raise (people folded 0 of 196), so it credits almost no fold.
 *
 * NOT A RANDOM DRAW. The equity is the bit-for-bit card-id equity of the defence module; the same node gives the
 * same answer on every seed.
 *
 * GAMES. PLO4, PLO5 and PLO6 (owner order 2026-12-27 1:44 PM). Omaha Hi-Lo is not answered.
 *
 * STANDS ASIDE (null: the zone's bar decides as before): every game that is not Omaha high with four to six cards, a bomb pot,
 * more than one board, an All-In-Or-Fold table, anybody else in for the price or still to act, a Horse that has not
 * raised in this hand, a hand whose equity cannot be taken, and A SATELLITE (plohead28, 2026-12-27; bar B9 / S1 of the
 * option's declared grade): a satellite pays seats, so a chip won there is not worth what a chip lost costs, and this
 * price is in chips. Standing aside only takes changes away: every decision outside a satellite is the one before.
 * And WHERE MORE THAN ONE POT CAN STILL GO IN AFTER THE CALL (plohead28, 2026-12-27; BARS-PLOCOMMIT-AMEND-2): the smaller
 * of the two stacks left after the Horse's call is greater than the pot after that call. Valued on the re-raisers'
 * real cards (rickstop28, the stored decisions of 2026-12-23 to 2026-12-27) the priced answers won where little was
 * left to bet and lost in that band, which the realization carried over from cash calls does not price. There the
 * zone's bar decides as before.
 * And WHERE THE EVENT'S KIND IS NOT KNOWN (bettor28, 2026-12-27; plohead28's review point Q): a tournament decision
 * whose context is missing or not complete. The engine fills a missing context with `satellite: false`
 * (ServerTableEngineTurns: `tctx?.satellite ?? false`), so the satellite line above read such a hand as an ordinary
 * event and priced it in chips. omahaCommitZoneEventKindIsKnown asks the context's own status instead.
 *
 * AN ERROR IS LOUD (bettor28, 2026-12-27; review point J). The function used to end in `catch { return null; }`: any
 * engine error inside the price was swallowed and the bar decided silently, so the rollback rule of the option's
 * bars ("any engine error with this rule's name", P3 d) could never fire. The bar still decides (a Horse never hangs
 * a table), but the error is now reported under the rule's name and counted on the receipt
 * OMAHA_COMMIT_ZONE_RERAISE_ERROR_RECEIPT.
 *
 * THREE SIDES THAT CAN BE CLOSED LIVE (plohead28, 2026-12-27; BARS-PLOCOMMIT-AMEND-0 point 4 of the option's declared
 * grade). The grade judges out of position, PLO5 and PLO6 each on its own, and a side that fails or is short stays
 * closed while the rest goes on. Each side has its own registered setting, default OFF (= the side is answered, as
 * before): OMAHA_COMMIT_ZONE_RERAISE_ASIDE_OPTIONS. With a setting on, the price returns null on that side and the
 * zone's bar decides as before; every decision on the other sides is the one without the setting. A setting does
 * nothing while the price option itself is off.
 */
import type { Card, SeatPlayer } from '../types.js';
import { reportError } from '../services/errorReporter.js';
import { noteFire } from './BrainTelemetry.js';
import type { HorseGameStateV2 } from './HorseLogic.js';
import { variantInfo } from './HorseEval.js';
import { preflopRaiseCount } from './HorseOmahaReraisedPot.js';
import { postedBlindSeatsOf, seatRing } from './HorseSeatRoles.js';
import {
  omahaPreflopDefenceEquity,
  omahaPreflopDefenceRangeWidth,
  omahaPreflopDefenceRealization,
  omahaPreflopDefenceShape,
  type OmahaPreflopDefenceVerdict,
} from './HorseOmahaPreflopReraiseDefence.js';
import { omahaPreflopReraiserReadOf } from './HorseOmahaPreflopReraiseDefenceRule.js';

export const OMAHA_COMMIT_ZONE_RERAISE_OPTION =
  'omahaTournamentOwnRaiseReraisedInTheCommitZoneIsPriced' as const;

/**
 * The settings that close one side of the price each (default OFF: the side is answered). Read `=== true` by
 * HorseLogic and handed to the price as OmahaCommitZoneReraiseAside; none of them does anything with the price off.
 */
export const OMAHA_COMMIT_ZONE_RERAISE_ASIDE_OPTIONS = {
  outOfPosition: 'omahaTournamentCommitZoneReraisePriceStandsAsideOutOfPosition',
  plo5: 'omahaTournamentCommitZoneReraisePriceStandsAsideInPlo5',
  plo6: 'omahaTournamentCommitZoneReraisePriceStandsAsideInPlo6',
} as const;

export type OmahaCommitZoneReraiseAsideSide = keyof typeof OMAHA_COMMIT_ZONE_RERAISE_ASIDE_OPTIONS;

/** Which sides are closed for this decision (absent or false: answered), and where a closed node is counted. */
export interface OmahaCommitZoneReraiseAside {
  outOfPosition?: boolean;
  plo5?: boolean;
  plo6?: boolean;
  /** called once when the node is one the price would otherwise have answered and a closed side takes it away */
  note?: (side: OmahaCommitZoneReraiseAsideSide) => void;
}

/**
 * Out of position the priced answer must be worth this share of the pot after the call more than in position
 * (owner ruling of 2026-11-15: out of position needs a much stronger range). Not fitted: one tenth of the pot is
 * the smallest margin that is larger than the sampling error of the 400-sample equity at every price (0.025 of
 * the pot at 1 standard error, 0.05 at 2); it is a floor on the difference, never a reason to continue.
 */
export const OMAHA_COMMIT_ZONE_OUT_OF_POSITION_MARGIN = 0.1;

/** Counted once for every engine error inside the price (the rollback rule P3 d of the option's bars reads it). */
export const OMAHA_COMMIT_ZONE_RERAISE_ERROR_RECEIPT =
  'omaha_commit_zone_reraise_price_error' as const;
/** The name an error of the price is reported under: the file and the rule's own name. */
export const OMAHA_COMMIT_ZONE_RERAISE_ERROR_CONTEXT = `HorseOmahaCommitZoneReraisePrice.${OMAHA_COMMIT_ZONE_RERAISE_OPTION}`;

/**
 * Is the kind of this event known? The price is in chips and holds in an ordinary event only, so it must know that
 * the event is not a satellite. A missing context says nothing; a live context (schemaVersion 1) says it only when
 * its status is complete; a recorded stage (the replay's shape, which carries `status`) only when it was captured;
 * and in every shape the satellite flag must be a stated `false`, not an absent field.
 */
export function omahaCommitZoneEventKindIsKnown(gs: HorseGameStateV2): boolean {
  const t = gs.tournament as
    | (NonNullable<HorseGameStateV2['tournament']> & { status?: unknown })
    | null
    | undefined;
  if (t === null || t === undefined) return false;
  if (t.schemaVersion === 1 && t.contextStatus !== 'complete') return false;
  if (t.status !== undefined && t.status !== 'captured') return false;
  return t.satellite === false;
}

export interface OmahaCommitZoneReraisePrice {
  action: 'fold' | 'call' | 'raise';
  /** the verdict's figures (chips relative to folding, before the premium and the margin) */
  verdict: OmahaPreflopDefenceVerdict;
  /** chips each answer must clear: the survival premium and, out of position, the margin */
  hurdleCall: number;
  hurdleRaise: number | null;
  inPosition: boolean;
  /** the re-raise rate the range was taken from, and the decayed chances behind it (0: the population mean) */
  rate: number;
  opportunities: number;
  raiserSeat: number;
}

/** What the commitment zone hands the price: its own pot-raise target and the survival premium of its bar. */
export interface OmahaCommitZoneReraiseAsk {
  /** the raise-to the zone would make (the pot raise), or null when it has none */
  raiseTo: number | null;
  /** the flat tournament survival premium of the zone's bar (ctx.riskAdd), 0 or more */
  riskAdd: number;
}

/** The games the price answers: Omaha high with four, five or six cards (owner order 2026-12-27 1:44 PM: every variant). */
export const OMAHA_COMMIT_ZONE_RERAISE_VARIANTS: ReadonlySet<string> = new Set([
  'plo4',
  'plo5',
  'plo6',
]);

const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));

/** The re-raiser's fold share to the re-raise back from which the narrower range he continues with is sampled apart. */
export const OMAHA_COMMIT_ZONE_FOLD_SHARE_PRICED = 0.01;

/**
 * The measured realization of the call; out of position never more than in position at the same depth and equity
 * (the fit's equity slope is steeper out of position, so for a few strong hands its raw figure is the larger one:
 * the owner's ruling is that out of position needs the stronger range, so the smaller of the two is read there).
 */
function realizationOf(inPosition: boolean, spr: number, shape: number, equity: number): number {
  const ip = omahaPreflopDefenceRealization(true, spr, 0, shape, 0, equity);
  return inPosition
    ? ip
    : Math.min(ip, omahaPreflopDefenceRealization(false, spr, 0, shape, 0, equity));
}

/**
 * The arithmetic of HorseOmahaPreflopReraiseDefence.omahaPreflopDefenceVerdict, without its PLO4/PLO5 cash gate and
 * without rake (a tournament takes none): the same width, equity, shape and realization functions. Two differences,
 * both named above: realizationOf out of position, and the fold share under which the continuing range is not resampled.
 * In six-card Omaha the realization is the four- and five-card measurement carried over (no six-card fit exists);
 * it fades to 1 as the re-raiser's stack behind goes to nothing, which is where the commitment zone lives.
 */
function pricedVerdict(
  spot: {
    preflopRaises: number;
    call: number;
    pot: number;
    stack: number;
    raiserBehind: number;
    inPosition: boolean;
  },
  hole: readonly Card[],
  dead: readonly Card[],
  read: { rate: number; foldToReraise: number },
  raise: { risk: number } | null
): OmahaPreflopDefenceVerdict | null {
  const call = Math.min(spot.call, spot.stack);
  const potAfter = spot.pot + call;
  const price = call / potAfter;
  const behindAfter = Math.max(0, Math.min(spot.stack - call, Math.max(0, spot.raiserBehind)));
  const sprAfter = behindAfter / potAfter;
  const width = omahaPreflopDefenceRangeWidth(read.rate, spot.preflopRaises);
  const equity = omahaPreflopDefenceEquity(hole, dead, width);
  if (equity === null || !Number.isFinite(equity)) return null;
  const shape = omahaPreflopDefenceShape(hole);
  const realization = realizationOf(spot.inPosition, sprAfter, shape, equity);
  const evCall = realization * equity * potAfter - call;
  let evRaise: number | null = null;
  if (raise !== null && raise.risk > call + 0.005) {
    const risk = Math.min(raise.risk, spot.stack);
    const hisCall = Math.max(0, Math.min(risk - call, Math.max(0, spot.raiserBehind)));
    const effRisk = call + hisCall;
    const pot2 = spot.pot + effRisk + hisCall;
    const fold = clamp(Number.isFinite(read.foldToReraise) ? read.foldToReraise : 0, 0, 0.95);
    const width2 = clamp(width * (1 - fold), 0.02, 1);
    // A fold share under one in a hundred narrows the range by less than the equity's own sampling error: the
    // equity of the call stands (the measured prior is 0.0025; a second 400-sample equity would price nothing).
    const equity2 =
      fold >= OMAHA_COMMIT_ZONE_FOLD_SHARE_PRICED
        ? omahaPreflopDefenceEquity(hole, dead, width2)
        : equity;
    if (equity2 !== null && Number.isFinite(equity2)) {
      const spr2 =
        Math.max(0, Math.min(spot.stack - effRisk, Math.max(0, spot.raiserBehind) - hisCall)) /
        pot2;
      const r2 = realizationOf(spot.inPosition, spr2, shape, equity2);
      evRaise = fold * spot.pot + (1 - fold) * (r2 * equity2 * pot2 - effRisk);
    }
  }
  const action: OmahaPreflopDefenceVerdict['action'] =
    evRaise !== null && evRaise > 0 && evRaise >= evCall ? 'raise' : evCall > 0 ? 'call' : 'fold';
  return { action, evCall, evRaise, equity, width, realization, price, sprAfter };
}

const isRaise = (action: string): boolean =>
  action === 'raise' || action === 'bet' || action === 'all_in';

/**
 * The priced answer to a re-raise of the Horse's own raise, or null where the option stands aside. Pure: reads the
 * state, the cards and (mind on) the opponent memory; draws nothing; writes nothing.
 */
export function omahaCommitZoneReraisePrice(
  player: SeatPlayer,
  gs: HorseGameStateV2,
  mind: boolean,
  ask: OmahaCommitZoneReraiseAsk,
  aside?: OmahaCommitZoneReraiseAside
): OmahaCommitZoneReraisePrice | null {
  try {
    if (String(gs.stage ?? '') !== 'preflop') return null;
    const variant = String(gs.gameVariant ?? '').toLowerCase();
    if (!OMAHA_COMMIT_ZONE_RERAISE_VARIANTS.has(variant)) return null;
    const hole: readonly Card[] = player.cards ?? [];
    if (hole.length < 4 || hole.length > 6) return null;
    if (gs.variantRules ? gs.variantRules.splitLow8OrBetter : variantInfo(gs.gameVariant).isHiLo)
      return null;
    if (gs.communityCards2?.length || gs.communityCards3?.length) return null;
    if (gs.bombPot === true || gs.allInOrFold === true) return null;
    // A satellite pays seats, not chips: the chip price below does not hold there. The zone's bar decides as before.
    if (gs.tournament?.satellite === true) return null;
    // A missing or incomplete context cannot say that the event is not a satellite: the bar decides as before.
    if (!omahaCommitZoneEventKindIsKnown(gs)) return null;
    const history = gs.actionHistory ?? [];
    const preflopRaises = preflopRaiseCount(history);
    if (preflopRaises < 2) return null;
    // The Horse has raised in this hand, and the last raise is somebody else's: a re-raise of its own raise.
    let heroRaised = false;
    let raiserSeat = -1;
    for (const a of history) {
      if (a.stage !== 'preflop' || !isRaise(a.action)) continue;
      if (a.seat === player.seat) heroRaised = true;
      raiserSeat = a.seat;
    }
    if (!heroRaised || raiserSeat < 0 || raiserSeat === player.seat) return null;
    const raiser = (gs.players ?? []).find((p) => p.seat === raiserSeat);
    if (!raiser || raiser.is_folded) return null;
    const stack = Number.isFinite(player.stack) ? Math.max(0, player.stack) : 0;
    const heroBet = Number.isFinite(player.bet) ? Math.max(0, player.bet ?? 0) : 0;
    const toCall = Number.isFinite(gs.toCall)
      ? Math.max(0, gs.toCall as number)
      : Math.max(0, (gs.currentBet || 0) - heroBet);
    const pot = Number.isFinite(gs.pot) ? Math.max(0, gs.pot) : 0;
    if (toCall <= 0.005 || stack <= 0 || !(pot > 0)) return null;
    // Heads-up in the pot: nobody else in for the price, nobody else still to act. The equity is taken against one range.
    const others = (gs.players ?? []).filter(
      (p) =>
        p.seat !== player.seat &&
        p.seat !== raiserSeat &&
        !p.is_folded &&
        (!p.is_sitting_out || p.is_all_in)
    );
    if (others.length > 0) return null;
    // Position after the flop, from the shared seat ring (small blind first, the button last; heads-up the button last).
    const dealtSeats = (gs.players ?? [])
      .filter((p) => !p.is_sitting_out || p.is_all_in)
      .map((p) => p.seat)
      .sort((x, y) => x - y);
    const ring = seatRing(gs.dealerSeat ?? 0, dealtSeats, postedBlindSeatsOf(gs, dealtSeats));
    const heroAt = ring.indexOf(player.seat);
    const raiserAt = ring.indexOf(raiserSeat);
    if (heroAt < 0 || raiserAt < 0) return null;
    const inPosition = heroAt > raiserAt;
    const dealt =
      gs.dealtSeatIds !== undefined
        ? gs.dealtSeatIds.length
        : (gs.players ?? []).filter((p) => !p.is_sitting_out || p.is_all_in).length;
    const raiserBehind = Number.isFinite(raiser.stack) ? Math.max(0, raiser.stack) : 0;
    const call = Math.min(toCall, stack);
    // More than one pot can still go in after the call (the smaller of the two stacks left after it against the pot
    // after it, both as this decision sees them): the call is not the end of the hand and this price does not hold
    // there. The zone's bar decides as before.
    if (Math.min(stack - call, raiserBehind) > pot + call) return null;
    // A closed side (each its own setting, default off): the node is the one the price answers, and it is handed
    // back to the zone's bar. The game is read first, then the position; nothing below runs, so nothing is priced. It comes after
    // every other stand-aside, so a counted node is one the price would have answered.
    if (aside !== undefined) {
      const closed: OmahaCommitZoneReraiseAsideSide | null =
        variant === 'plo5' && aside.plo5 === true
          ? 'plo5'
          : variant === 'plo6' && aside.plo6 === true
            ? 'plo6'
            : !inPosition && aside.outOfPosition === true
              ? 'outOfPosition'
              : null;
      if (closed !== null) {
        aside.note?.(closed);
        return null;
      }
    }
    // kind null: the measured answer of people to a re-raise, for every re-raiser, with no label read
    const read = omahaPreflopReraiserReadOf(String(raiser.user_id ?? ''), variant, dealt, mind, {
      preflopRaises,
      kind: null,
    });
    // The re-raise back: only where he has chips behind to answer it and the zone names a legal target above the call.
    const risk =
      ask.raiseTo !== null && Number.isFinite(ask.raiseTo)
        ? Math.min(stack, Math.max(0, ask.raiseTo - heroBet))
        : 0;
    const raise = raiserBehind > 0.005 && risk > call + 0.005 ? { risk } : null;
    const verdict = pricedVerdict(
      { preflopRaises, call, pot, stack, raiserBehind, inPosition },
      hole,
      player.knownDeadCards ?? [],
      read,
      raise
    );
    if (verdict === null) return null;
    const riskAdd = Number.isFinite(ask.riskAdd) ? Math.max(0, ask.riskAdd) : 0;
    const margin = inPosition ? 0 : OMAHA_COMMIT_ZONE_OUT_OF_POSITION_MARGIN;
    const potCall = pot + call;
    const hurdleCall = (riskAdd * Math.sqrt(Math.min(1, call / stack)) + margin) * potCall;
    let hurdleRaise: number | null = null;
    if (raise !== null && verdict.evRaise !== null) {
      const hisCall = Math.max(0, Math.min(raise.risk - call, raiserBehind));
      const effRisk = call + hisCall;
      hurdleRaise =
        (riskAdd * Math.sqrt(Math.min(1, effRisk / stack)) + margin) * (pot + effRisk + hisCall);
    }
    const netCall = verdict.evCall - hurdleCall;
    const netRaise =
      verdict.evRaise !== null && hurdleRaise !== null ? verdict.evRaise - hurdleRaise : null;
    const action: OmahaCommitZoneReraisePrice['action'] =
      netRaise !== null && netRaise > 0 && netRaise >= netCall
        ? 'raise'
        : netCall > 0
          ? 'call'
          : 'fold';
    return {
      action,
      verdict,
      hurdleCall,
      hurdleRaise,
      inPosition,
      rate: read.rate,
      opportunities: read.opportunities,
      raiserSeat,
    };
  } catch (error) {
    // Loud, never silent: reported under the rule's name and counted. The zone's bar decides this hand.
    reportError(error, OMAHA_COMMIT_ZONE_RERAISE_ERROR_CONTEXT);
    // the literal key: HorseDataLedger.test.ts finds a fired receipt by its literal (the constant above is the same text)
    noteFire('omaha_commit_zone_reraise_price_error');
    return null;
  }
}
