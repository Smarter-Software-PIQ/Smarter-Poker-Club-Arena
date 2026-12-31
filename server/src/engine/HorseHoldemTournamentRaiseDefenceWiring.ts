/**
 * The wiring of the Hold'em tournament raise-defence price (HorseHoldemTournamentRaiseDefence.ts) into a preflop
 * decision. HorseLogic calls holdemRaiseDefenceReference once, at the end of the reference (after the all-in call
 * price), and asks holdemRaiseDefenceReversal before the Phase 7 arbiter or Phase 8 may change the answer. With the
 * three options off (absent or false) the first returns the decision it was given, writes nothing and fires
 * nothing, and the second answers false.
 *
 * Scope (every condition must hold, else the decision is returned unchanged): a two-card no-limit hold'em
 * tournament hand, one board, no straddle, no bomb pot, not All-In-Or-Fold (the host's scope test); preflop; one
 * opponent's raise faced, that raiser not all in, the call not all in for the Horse; nobody else has called or
 * limped (a heads-up pot: everyone else folded or is still to act); call and all in both legal or one of them.
 *   heads-up big blind (holdemTournamentHeadsUpBigBlindDefenceIsPriced): two dealt, the Horse the big blind facing
 *     the small blind's first raise, effective <= 25 big blinds;
 *   blind defence (holdemTournamentBlindDefenceIsPriced): three or more dealt, the Horse a blind facing the
 *     first raise, effective <= 25 big blinds;
 *   committed raise (holdemTournamentCommittedRaiseIsPriced): the Horse raised earlier this hand and faces a
 *     re-raise, effective <= 40 big blinds; or any faced raise that commits the Horse (COMMIT_* in the price), any
 *     depth, where the two options above do not own the spot.
 * Inside the scope the answer is the priced fold, call or shove, whatever the reference chose (a non-all-in
 * re-raise included), and no later layer may change it.
 *
 * v2 (2026-11-24): the three nodes the solved tables cover are answered by the equilibrium-anchored price
 * (HorseHoldemTournamentRaiseDefenceAnchored.ts): a blind facing one open (heads-up big blind or blind defence), the
 * opener facing one non-all-in 3-bet, the 3-bettor facing the opener's non-all-in 4-bet; there the answer may also be
 * the non-all-in 3-bet or 4-bet the solution mixes in. Every other spot in scope (a committing raise in another
 * shape, a re-raise after more raises) keeps the v1 price.
 */
import type { Card, HorseDecision, SeatPlayer } from '../types.js';
import type { HorseDecideOpts, HorseGameStateV2 } from './HorseLogic.js';
import type { Phase6ReferenceObservation } from './HorsePhase6Attribution.js';
import { tournamentContextRefusesItself } from './HorseTournamentPreflop.js';
import { noteFire } from './BrainTelemetry.js';
import {
  noteBigBlindCallShareReplicatedChange,
  priceBigBlindCallReplicated,
} from './HorseHoldemTournamentBigBlindCallReplicated.js';
import { exploitEnvelopeFor, type OpponentExploitRead } from './HorseOpponentExploit.js';
import {
  HOLDEM_CLASSES,
  holdemClassOf,
  holdemRangeWidth,
  preflopRoles,
} from './HorseHoldemTournamentAllInCall.js';
import {
  huOpenRaiseShare,
  openerWidthFromRecord,
  ownRecordRatio,
  priceShortHanded,
  sbJamBeatsOpenSolved,
  sbJamOrFoldMaxDepthBB,
  type ShortHandedVerdict,
} from './HorseHoldemTournamentShortHanded.js';
import {
  priceAnchoredDefence,
  type AnchoredNode,
  type AnchoredVerdict,
  type MeasuredRate,
} from './HorseHoldemTournamentRaiseDefenceAnchored.js';
import { solvedJamRange, solvedKind } from './HorseHoldemTournamentRaiseDefenceSolved.js';
import {
  HOLDEM_TOURNAMENT_RAISE_DEFENCE_PRIORS,
  type PriorCell,
} from './HorseHoldemTournamentRaiseDefencePriors.data.js';
import {
  RAISE_DEFENCE_BLIND_MAX_BB,
  RAISE_DEFENCE_RERAISE_MAX_BB,
  isCommitted,
  priceRaiseDefence,
  raiserModel,
  type RaiseDefenceVerdict,
  type RaiserRole,
} from './HorseHoldemTournamentRaiseDefence.js';
import {
  robustBlindDefence,
  type RobustModelEvs,
  type RobustVerdict,
} from './HorseHoldemTournamentBlindDefenceRobust.js';
import {
  measuredFoldRaiserModel,
  measuredJamStep,
  measuredOpenerFoldToJam,
  openerPriceFacingJam,
  type MeasuredJamVerdict,
} from './HorseHoldemTournamentBlindDefenceMeasuredJam.js';
import {
  BIG_BLIND_CALL_MAX_EFF_BB,
  BIG_BLIND_CALL_MAX_OPEN_BB,
  bigBlindOpenerGroup,
  priceBigBlindCall,
  type BigBlindCallVerdict,
} from './HorseHoldemTournamentBigBlindCall.js';
import {
  HU_SHORT_BB_CALL_BELOW_BB,
  HU_SHORT_BB_CALL_MAX_OPEN_BB,
  priceHeadsUpShortBigBlindCall,
  type HeadsUpShortBigBlindVerdict,
} from './HorseHoldemTournamentHeadsUpShortBigBlindCall.js';
import { actsAfterOnLaterStreets } from './HorseSeatRoles.js';

export type RaiseDefenceKind =
  | 'hu_bb'
  | 'blind_defence'
  | 'reraise'
  | 'committed'
  // holdemTournamentHeadsUpShortBigBlindCallsASmallOpenAtItsPrice (default OFF): the fold it turned into the call
  | 'hu_short_bb_call'
  // holdemTournamentShortHandedBlindsArePriced (default OFF): the heads-up big blind facing a raise where no option
  // above owns it, and the three-handed small blind first in (HorseHoldemTournamentShortHanded.ts)
  | 'short_handed_hu_bb'
  | 'short_handed_sb_first_in';

/** What HorseLogic supplies (its own helpers; nothing here re-implements them). */
export interface RaiseDefenceHost {
  /** Two-card no-limit hold'em tournament, one board, no straddle, no bomb pot (HorseLogic holdemAllInCallScope). */
  inScope: boolean;
  /** Players dealt in (HorseLogic dealtHorseTableSize). */
  dealt: number;
  /** A seat's preflop players behind, blinds included (HorseLogic preflopPlayersBehind). */
  playersBehind: (seat: number) => number | null;
  /** The pay-jump bubble factor at this risk (HorseLogic payJumpBubbleFactor), null where none is live. */
  bubbleFactor: (riskCapChips: number) => number | null;
  /** The opponent's read (HorseMind.opponentRead), null without one; not called with opts.mind === false. */
  read: (userId: string) => OpponentExploitRead | null;
  /** holdemTournamentShortHandedBlindsReadTheOpener: his raw record of opens and of folds to a re-raise
   *  (HorseMind.openRecordOf), null without one; not called with opts.mind === false. */
  openRecord?: (
    userId: string
  ) => { rfi: number; rfiOpp: number; foldTo3Bet: number; foldTo3BetOpp: number } | null;
  phase6Ref: Phase6ReferenceObservation | null;
  /** The active preflop reference owner a priced answer is attributed to (intent_engine under V7, else legacy_preflop). */
  ownerRoute: 'intent_engine' | 'legacy_preflop';
  /** The dead ante of this hand in big blinds (AnteMath.anteOrbitCostBB); read only when a v2 node is priced. */
  deadAnteBB?: () => number;
}

export interface RaiseDefencePending {
  readonly kind: RaiseDefenceKind;
  /** The v1 price (spots the solved tables do not cover); null when the anchored price answered. */
  readonly verdict: RaiseDefenceVerdict | null;
  /** The v2 equilibrium-anchored answer (with its mix, draw and model), null when v1 answered. */
  readonly anchored: AnchoredVerdict | null;
  readonly anchoredNode: AnchoredNode | null;
  /** holdemTournamentShortHandedBlindsArePriced: the short-handed price (fold / call / jam, its values and model). */
  readonly shortHanded?: ShortHandedVerdict | null;
  /** holdemTournamentBlindDefenceIsRobustlyPriced: the robust verdict that changed the decision (absent otherwise). */
  readonly robust?: RobustVerdict | null;
  /** holdemTournamentBlindDefenceJamIsPricedOnMeasuredFolds: the added step's verdict where the robust rule turned a
   *  fold into a call and the all in was priced on the measured fold (absent otherwise). */
  readonly measuredJam?: MeasuredJamVerdict | null;
  /** holdemTournamentBigBlindCallIsPricedAtEffectiveDepth: the price that replaced a fold (absent otherwise). */
  readonly bigBlindCall?: BigBlindCallVerdict | null;
  /** holdemTournamentHeadsUpShortBigBlindCallsASmallOpenAtItsPrice: the price that replaced a fold (absent otherwise). */
  readonly headsUpShortBigBlindCall?: HeadsUpShortBigBlindVerdict | null;
  /** The answer's shape (fold, call, all_in, raise) and, for a raise, its street total. */
  readonly shape: 'fold' | 'call' | 'all_in' | 'raise';
  readonly raiseTo: number | null;
  /** The street total that puts in every chip that can be matched (min of the Horse's and the deepest live opponent's). */
  readonly allInTo: number;
}
let pending: RaiseDefencePending | null = null;
/** Cleared when a decision starts (HorseLogic). */
export function clearHoldemRaiseDefencePending(): void {
  pending = null;
}
/** The priced verdict of the last decision, for receipts and tests; read only. */
export function holdemRaiseDefenceOfLastDecision(): RaiseDefencePending | null {
  return pending;
}

/**
 * The decision's class: fold, call, all_in (an all-in, or a raise to every chip that can be matched: the Horse's
 * chips or the most any live opponent has, whichever is less), raise.
 */
const shapeOf = (d: HorseDecision, allInTo: number): string =>
  d.action === 'check'
    ? 'call'
    : (d.action === 'raise' || d.action === 'bet') &&
        Number.isFinite(d.amount) &&
        (d.amount as number) >= allInTo - 1e-9
      ? 'all_in'
      : d.action === 'bet'
        ? 'raise'
        : String(d.action);
const pricedShape = (a: RaiseDefenceVerdict['action']): 'fold' | 'call' | 'all_in' =>
  a === 'shove' ? 'all_in' : a;

/** True when `after` changes the priced answer `before` (the Phase 7 arbiter, Phase 8): the change is refused. */
export function holdemRaiseDefenceReversal(before: HorseDecision, after: HorseDecision): boolean {
  if (!pending) return false;
  const want = pending.shape;
  if (shapeOf(before, pending.allInTo) !== want) return false;
  return (
    shapeOf(after, pending.allInTo) !== want ||
    ((want === 'call' || want === 'raise') && after.amount !== before.amount)
  );
}

/**
 * True when `d` is this decision's priced answer: the blanket rules that run after the reference on every
 * preflop answer (the hold'em premium rules with the dominated 3-bet fold and the commit-under-pot call, the
 * tournament shove discipline) stand aside, so the priced fold, call or shove is the final answer. False with the
 * options off (nothing is pending).
 */
export function holdemRaiseDefenceOwns(d: HorseDecision, tele = false): boolean {
  if (!pending) return false;
  const owns =
    shapeOf(d, pending.allInTo) === pending.shape &&
    (pending.shape !== 'raise' || d.amount === pending.raiseTo);
  if (owns && tele) noteFire('holdem_tournament_raise_defence_blanket_stood_aside_seen');
  return owns;
}

const RAISE_ACTIONS = new Set(['raise', 'bet', 'all_in']);

/** The read scale of one statistic: his posterior mean over the population's, only where the read is engaged. */
function readScale(
  read: OpponentExploitRead | null,
  variant: string | undefined,
  stat: 'rfi' | 'threeBet' | 'foldTo3Bet'
): number | null {
  if (!read) return null;
  const s = read.stats[stat];
  if (!s || s.engaged === null) return null;
  const env = exploitEnvelopeFor(read.scope, variant)?.[stat];
  if (!env || !(env.mean > 0)) return null;
  return s.mean / env.mean;
}

export function holdemRaiseDefenceReference(
  decision: HorseDecision,
  player: SeatPlayer,
  gs: HorseGameStateV2,
  opts: HorseDecideOpts,
  tele: boolean,
  host: RaiseDefenceHost
): HorseDecision {
  const onHu = opts.holdemTournamentHeadsUpBigBlindDefenceIsPriced === true;
  const onBlind = opts.holdemTournamentBlindDefenceIsPriced === true;
  const onCommitted = opts.holdemTournamentCommittedRaiseIsPriced === true;
  // holdemTournamentShortHandedBlindsReadTheOpener (the successor, default OFF) runs the same short-handed price with
  // the opener's own record of opens and the solved jam-or-fold structure for the three-handed small blind.
  const readsOpener = opts.holdemTournamentShortHandedBlindsReadTheOpener === true;
  const onShort = opts.holdemTournamentShortHandedBlindsArePriced === true || readsOpener;
  // holdemTournamentBlindDefenceIsRobustlyPriced (default OFF): the blind-defence node, answered by the robust rule
  // (HorseHoldemTournamentBlindDefenceRobust); with holdemTournamentBlindDefenceIsPriced on, that option owns the node.
  // holdemTournamentBlindDefenceJamIsPricedOnMeasuredFolds (default OFF): its successor on the same node, the same
  // robust rule plus the all in priced on the measured fold where a fold becomes a call
  // (HorseHoldemTournamentBlindDefenceMeasuredJam).
  const onMeasuredJam = opts.holdemTournamentBlindDefenceJamIsPricedOnMeasuredFolds === true;
  const onRobust = opts.holdemTournamentBlindDefenceIsRobustlyPriced === true || onMeasuredJam;
  // holdemTournamentBigBlindCallIsPricedAtEffectiveDepth (default OFF): the big blind's fold to one small open
  // (HorseHoldemTournamentBigBlindCall); holdemTournamentBlindDefenceIsPriced on owns the node instead.
  const onBigBlindCall =
    opts.holdemTournamentBigBlindCallIsPricedAtEffectiveDepth === true && !onBlind;
  // holdemTournamentHeadsUpShortBigBlindCallsASmallOpenAtItsPrice (default OFF): heads-up, the short big blind's fold to
  // a small open (HorseHoldemTournamentHeadsUpShortBigBlindCall). One owner per decision: with any option on that prices
  // the whole of this node, it stands aside.
  const onHuShortCall =
    opts.holdemTournamentHeadsUpShortBigBlindCallsASmallOpenAtItsPrice === true &&
    !onHu &&
    !onShort &&
    !onCommitted &&
    opts.holdemTournamentShortStackAndBountyIsPriced !== true;
  if (
    !onHu &&
    !onBlind &&
    !onCommitted &&
    !onShort &&
    !onRobust &&
    !onBigBlindCall &&
    !onHuShortCall
  )
    return decision;
  if (gs.stage !== 'preflop' || !host.inScope || gs.allInOrFold === true) return decision;
  const bb = gs.bigBlind;
  if (!(bb > 0) || player.cards.length !== 2) return decision;
  const toCall = Math.max(0, gs.currentBet - player.bet);
  if (!(toCall > 0) || toCall >= player.stack) return decision;
  const history = (gs.actionHistory ?? [])
    .filter((a) => a.stage === 'preflop')
    .map((a) => ({ seat: a.seat, action: String(a.action), amount: Number(a.amount) || 0 }));
  // The raises, in order.
  let level = bb;
  const raises: Array<{ seat: number; amount: number }> = [];
  for (const a of history)
    if (RAISE_ACTIONS.has(a.action) && a.amount > level + 1e-9) {
      level = a.amount;
      raises.push({ seat: a.seat, amount: a.amount });
    }
  if (raises.length === 0)
    return onShort
      ? shortHandedSmallBlindFirstIn(decision, player, gs, tele, host, history, readsOpener)
      : decision;
  const raiserSeat = raises[raises.length - 1].seat;
  if (raiserSeat === player.seat) return decision;
  const raiser = gs.players.find((p) => p.seat === raiserSeat);
  if (!raiser || raiser.is_folded || raiser.is_all_in === true) return decision;
  if (!(raiser.bet >= gs.currentBet - 1e-9)) return decision;
  const allInSeats = new Set(gs.players.filter((p) => p.is_all_in === true).map((p) => p.seat));
  const roles = preflopRoles(history, allInSeats, bb);
  const others = gs.players.filter(
    (p) =>
      p.seat !== player.seat && p.seat !== raiserSeat && !p.is_folded && p.is_sitting_out !== true
  );
  // A heads-up pot: nobody else has called, limped or raised and is still in.
  if (others.some((p) => p.is_all_in === true || roles.has(p.seat))) return decision;
  const behind = others.filter((p) => p.bet < gs.currentBet - 1e-9);
  const heroRaised = raises.some((r) => r.seat === player.seat);
  const heroActed = roles.has(player.seat);
  const legal = Array.isArray(gs.legalActions) ? gs.legalActions : null;
  const canCall = !legal || legal.includes('call');
  const canShove = !legal || legal.includes('all_in');
  if (!canCall && !canShove) return decision;
  const heroTotal = player.stack + player.bet;
  const raiserTotal = raiser.stack + raiser.bet;
  const effBB = Math.min(heroTotal, raiserTotal) / bb;
  const committed = isCommitted({
    behindAfterCall: player.stack - toCall,
    potAfterCall: (gs.pot ?? 0) + toCall,
    raiseTo: raiser.bet,
    chipsAtStreetStart: heroTotal,
  });
  const blinds = gs.blindSeats as { smallBlind?: number; bigBlind?: number } | undefined;
  const heroBlind = player.seat === blinds?.smallBlind || player.seat === blinds?.bigBlind;
  if (
    onBigBlindCall &&
    canCall &&
    decision.action === 'fold' &&
    raises.length === 1 &&
    !heroActed &&
    host.dealt >= 3 &&
    player.seat === blinds?.bigBlind &&
    behind.length === 0 &&
    effBB <= BIG_BLIND_CALL_MAX_EFF_BB + 1e-9 &&
    gs.currentBet <= BIG_BLIND_CALL_MAX_OPEN_BB * bb + 1e-9
  ) {
    const own = bigBlindCallAnswer(
      decision,
      player,
      gs,
      tele,
      host,
      raiser,
      canShove,
      toCall,
      opts.holdemTournamentBigBlindCallShareIsReplicated === true
    );
    if (own !== null) return own;
  }
  if (
    onHuShortCall &&
    canCall &&
    decision.action === 'fold' &&
    raises.length === 1 &&
    !heroActed &&
    host.dealt === 2 &&
    player.seat === blinds?.bigBlind &&
    effBB < HU_SHORT_BB_CALL_BELOW_BB &&
    gs.currentBet <= HU_SHORT_BB_CALL_MAX_OPEN_BB * bb + 1e-9
  )
    return headsUpShortBigBlindCallAnswer(
      decision,
      player,
      gs,
      opts,
      tele,
      host,
      raiser,
      toCall,
      effBB
    );
  let kind: RaiseDefenceKind | null = null;
  let robustNode = false;
  if (raises.length === 1 && !heroActed && host.dealt === 2 && player.seat === blinds?.bigBlind) {
    if (onHu && effBB <= RAISE_DEFENCE_BLIND_MAX_BB) kind = 'hu_bb';
  } else if (raises.length === 1 && !heroActed && host.dealt >= 3 && heroBlind) {
    if (onBlind && effBB <= RAISE_DEFENCE_BLIND_MAX_BB) kind = 'blind_defence';
    else if (onRobust && effBB <= RAISE_DEFENCE_BLIND_MAX_BB) robustNode = true;
  } else if (heroRaised && raises.length >= 2) {
    if (onCommitted && effBB <= RAISE_DEFENCE_RERAISE_MAX_BB) kind = 'reraise';
  }
  if (kind === null && !robustNode && committed && onCommitted) kind = 'committed';
  if (kind === null && !robustNode) {
    // holdemTournamentShortHandedBlindsArePriced: the heads-up big blind facing the one raise, at any depth, where no
    // option above owns the node (it sits after them: the heads-up option inside its 25bb, the committed raise).
    if (
      onShort &&
      raises.length === 1 &&
      !heroActed &&
      host.dealt === 2 &&
      player.seat === blinds?.bigBlind
    )
      return shortHandedHeadsUpBigBlind(decision, player, gs, opts, tele, host, readsOpener, {
        raiser,
        toCall,
        canCall,
        canShove,
        allInTo: Math.min(heroTotal, Math.max(raiserTotal, ...others.map((p) => p.stack + p.bet))),
        effBB,
      });
    return decision;
  }
  const deepestLive = Math.max(raiserTotal, ...others.map((p) => p.stack + p.bet));
  const allInTo = Math.min(heroTotal, deepestLive);
  const thinkTime = decision.thinkTime;
  if (robustNode)
    return robustAnswer({
      decision,
      player,
      gs,
      opts,
      tele,
      host,
      raises,
      raiser,
      behind,
      effBB,
      canCall,
      canShove,
      allInTo,
      toCall,
      measuredJam: onMeasuredJam,
    });
  if (kind === null) return decision;
  // v2: the nodes the solved tables cover.
  // A raise that commits the Horse is answered by the v1 price, which prices that call as the all-in it is.
  const anchoredNode: AnchoredNode | null = committed
    ? null
    : kind === 'hu_bb' || kind === 'blind_defence'
      ? 'd_vs_open'
      : kind === 'reraise' && raises.length === 2 && raises[0].seat === player.seat
        ? 'o_vs_3bet'
        : kind === 'reraise' && raises.length === 3 && raises[1].seat === player.seat
          ? 'd_vs_4bet'
          : null;
  if (anchoredNode !== null) {
    const res = anchoredAnswer(anchoredNode, {
      decision,
      player,
      gs,
      opts,
      host,
      raises,
      raiser,
      behindCount: behind.length,
      effBB,
      canCall,
      canShove,
      allInTo,
    });
    if (res) {
      const { verdict, shape, raiseTo } = res;
      pending = {
        kind,
        verdict: null,
        anchored: verdict,
        anchoredNode,
        shape,
        raiseTo,
        allInTo,
      };
      attributeToOwner(host);
      const changed =
        shapeOf(decision, allInTo) !== shape ||
        ((shape === 'call' || shape === 'raise') &&
          decision.amount !== (shape === 'call' ? toCall : raiseTo));
      if (tele) {
        if (kind === 'hu_bb') noteFire('holdem_tournament_raise_defence_hu_bb_priced_seen');
        else if (kind === 'blind_defence')
          noteFire('holdem_tournament_raise_defence_blind_defence_priced_seen');
        else noteFire('holdem_tournament_raise_defence_committed_raise_priced_seen');
        if (shape === 'fold') noteFire('holdem_tournament_raise_defence_fold_seen');
        else if (shape === 'call') noteFire('holdem_tournament_raise_defence_call_seen');
        else if (shape === 'raise') noteFire('holdem_tournament_raise_defence_reraise_seen');
        else noteFire('holdem_tournament_raise_defence_shove_seen');
        if (verdict.committed && shape === 'call')
          noteFire('holdem_tournament_raise_defence_committed_seen');
        if (verdict.played.filter((x) => x > 0).length > 1)
          noteFire('holdem_tournament_raise_defence_mixed_seen');
        if (verdict.played.some((x, i) => Math.abs(x - verdict.mix[i]) > 1e-9))
          noteFire('holdem_tournament_raise_defence_moved_seen');
        if (changed) noteFire('holdem_tournament_raise_defence_changed_seen');
      }
      if (!changed) return decision;
      if (shape === 'fold') return { action: 'fold', thinkTime };
      if (shape === 'call') return { action: 'call', amount: toCall, thinkTime };
      if (shape === 'raise') return { action: 'raise', amount: raiseTo as number, thinkTime };
      return { action: 'all_in', thinkTime };
    }
    if (tele) noteFire('holdem_tournament_raise_defence_unpriced_seen');
    return decision;
  }
  // The raiser's role and range.
  const raiseIndex = raises.length;
  const role: RaiserRole = raiseIndex === 1 ? 'open' : raiseIndex === 2 ? 'three_bet' : 'four_bet';
  const maxOther = Math.max(
    ...gs.players.filter((p) => p.seat !== raiserSeat).map((p) => p.stack + p.bet)
  );
  const raiserDepthBB = Math.min(raiserTotal, maxOther) / bb;
  const openerSeat = raises[0].seat;
  const raiserBehind = host.playersBehind(role === 'three_bet' ? raiserSeat : openerSeat) ?? 1;
  let read: OpponentExploitRead | null = null;
  if (opts.mind !== false) {
    try {
      read = host.read(raiser.user_id);
    } catch {
      read = null;
    }
  }
  let model = raiserModel({
    role,
    depthBB: raiserDepthBB,
    dealt: host.dealt,
    raiserBehind,
    widthScale: readScale(read, gs.gameVariant, role === 'three_bet' ? 'threeBet' : 'rfi'),
    foldScale: role === 'four_bet' ? null : readScale(read, gs.gameVariant, 'foldTo3Bet'),
  });
  // A raise that commits the Horse is the jam it amounts to: its range is the range of that jam in the solved tables
  // (the range the all-in call price reads for the jam with these options on), so the Horse answers the committing
  // raise as it answers the jam.
  if (committed && raises.length >= 2 && raises.length <= 4) {
    const jammerIsDefender = raises.length !== 3;
    const defenderSeat = jammerIsDefender ? raiserSeat : raises[1].seat;
    const solved = solvedJamRange({
      dealt: host.dealt,
      raiseIndex: raises.length,
      openerBehind: host.playersBehind(openerSeat) ?? 1,
      defender: defenderSeat === blinds?.bigBlind ? 'bb' : 'sb',
      depthBB: effBB,
      openBB: raises[0].amount / bb,
      anteBB: host.deadAnteBB ? host.deadAnteBB() : 0,
    });
    if (solved && holdemRangeWidth(solved) > 1e-6)
      model = { ...model, range: solved, width: holdemRangeWidth(solved) };
  }
  const verdict = priceRaiseDefence({
    hero: player.cards as Card[],
    bb,
    pot: gs.pot ?? 0,
    heroStack: player.stack,
    heroBet: player.bet,
    raiserStack: raiser.stack,
    raiserBet: raiser.bet,
    heroInPosition: actsAfterOnLaterStreets(gs, player.seat, raiserSeat),
    raiser: model,
    behind: behind.map((p) => ({ total: p.stack + p.bet, bet: p.bet })),
    bubbleFactor: host.bubbleFactor(Math.min(heroTotal, raiserTotal)) ?? 1,
    canCall,
    canShove,
  });
  if (!verdict) {
    if (tele) noteFire('holdem_tournament_raise_defence_unpriced_seen');
    return decision;
  }
  pending = {
    kind,
    verdict,
    anchored: null,
    anchoredNode: null,
    shape: pricedShape(verdict.action),
    raiseTo: null,
    allInTo,
  };
  attributeToOwner(host);
  const want = pricedShape(verdict.action);
  const changed = shapeOf(decision, allInTo) !== want;
  if (tele) {
    // Literal keys: the ledger contract finds each receipt by its noteFire call.
    if (kind === 'hu_bb') noteFire('holdem_tournament_raise_defence_hu_bb_priced_seen');
    else if (kind === 'blind_defence')
      noteFire('holdem_tournament_raise_defence_blind_defence_priced_seen');
    else noteFire('holdem_tournament_raise_defence_committed_raise_priced_seen');
    if (verdict.action === 'fold') noteFire('holdem_tournament_raise_defence_fold_seen');
    else if (verdict.action === 'call') noteFire('holdem_tournament_raise_defence_call_seen');
    else noteFire('holdem_tournament_raise_defence_shove_seen');
    if (verdict.committed) noteFire('holdem_tournament_raise_defence_committed_seen');
    if (changed) noteFire('holdem_tournament_raise_defence_changed_seen');
  }
  if (verdict.action === 'fold') return changed ? { action: 'fold', thinkTime } : decision;
  if (verdict.action === 'call')
    return changed || decision.amount !== toCall
      ? { action: 'call', amount: toCall, thinkTime }
      : decision;
  return changed ? { action: 'all_in', thinkTime } : decision;
}

/**
 * holdemTournamentBigBlindCallIsPricedAtEffectiveDepth (default OFF): the big blind's FOLD to one small open, answered by
 * HorseHoldemTournamentBigBlindCall. Near the bubble, in a satellite or without a trusted tournament context it stands
 * down. Null: the node is not its own (the older blind-defence options may answer). A fold it keeps stands.
 */
function bigBlindCallAnswer(
  decision: HorseDecision,
  player: SeatPlayer,
  gs: HorseGameStateV2,
  tele: boolean,
  host: RaiseDefenceHost,
  raiser: SeatPlayer,
  canShove: boolean,
  toCall: number,
  shareReplicated = false
): HorseDecision | null {
  const t = gs.tournament;
  if (!t || tournamentContextRefusesItself(t) || t.satellite === true) return null;
  // Literal keys: the ledger contract finds each receipt by its noteFire call.
  if (t.nearBubble === true) {
    if (tele) noteFire('holdem_tournament_big_blind_call_bubble_stand_down_seen');
    return decision;
  }
  const bb = gs.bigBlind;
  const order = seatsEndingAtBigBlind(gs, player.seat);
  const group = bigBlindOpenerGroup(raiser.seat, order, gs.blindSeats?.smallBlind ?? null);
  const heroTotal = player.stack + player.bet;
  const raiserTotal = raiser.stack + raiser.bet;
  const spot =
    group === null
      ? null
      : {
          cards: player.cards as Card[],
          group,
          potBB: (gs.pot ?? 0) / bb,
          callBB: toCall / bb,
          heroBB: heroTotal / bb,
          raiserBB: raiserTotal / bb,
          heroBetBB: player.bet / bb,
          openBB: gs.currentBet / bb,
          canShove,
          bubbleFactor: () => host.bubbleFactor(Math.min(heroTotal, raiserTotal)),
        };
  const parent = spot === null ? null : priceBigBlindCall(spot);
  // holdemTournamentBigBlindCallShareIsReplicated (default OFF): the same price with the realised share read without
  // the hand-shape term, which did not repeat from one fit week to another (HorseHoldemTournamentBigBlindCallReplicated).
  const price =
    shareReplicated && spot !== null && parent !== null
      ? priceBigBlindCallReplicated(spot)
      : parent;
  if (shareReplicated && parent !== null && price !== null && price.action !== parent.action) {
    if (tele) {
      // Literal key: the ledger contract finds the receipt by its noteFire call.
      noteFire('holdem_tournament_big_blind_call_share_replicated_changed');
      noteBigBlindCallShareReplicatedChange(parent.action, price.action, toCall);
    }
  }
  if (!price) {
    if (tele) noteFire('holdem_tournament_big_blind_call_unpriced_seen');
    return null;
  }
  if (tele) {
    noteFire('holdem_tournament_big_blind_call_priced_seen');
    if (price.bubble > 1) noteFire('holdem_tournament_big_blind_call_prize_zone_seen');
    if (price.action === 'fold') noteFire('holdem_tournament_big_blind_call_fold_kept_seen');
    else if (price.action === 'call') noteFire('holdem_tournament_big_blind_call_call');
    else noteFire('holdem_tournament_big_blind_call_all_in');
  }
  if (price.action === 'fold') return decision;
  pending = {
    kind: 'blind_defence',
    verdict: null,
    anchored: null,
    anchoredNode: null,
    bigBlindCall: price,
    shape: price.action,
    raiseTo: null,
    allInTo: Math.min(heroTotal, raiserTotal),
  };
  attributeToOwner(host);
  const thinkTime = decision.thinkTime;
  return price.action === 'call'
    ? { action: 'call', amount: toCall, thinkTime }
    : { action: 'all_in', thinkTime };
}

/**
 * holdemTournamentHeadsUpShortBigBlindCallsASmallOpenAtItsPrice (default OFF): the last two players, the big blind's FOLD
 * to one small open under 20 big blinds in play becomes the call where the call pays
 * (HorseHoldemTournamentHeadsUpShortBigBlindCall). Never an all-in, never a fold of anything the engine continued with.
 * A satellite, more than two players left or an untrusted context: the fold stands.
 */
function headsUpShortBigBlindCallAnswer(
  decision: HorseDecision,
  player: SeatPlayer,
  gs: HorseGameStateV2,
  opts: HorseDecideOpts,
  tele: boolean,
  host: RaiseDefenceHost,
  raiser: SeatPlayer,
  toCall: number,
  inPlayBB: number
): HorseDecision {
  const t = gs.tournament;
  if (!t || tournamentContextRefusesItself(t)) return decision;
  if (t.satellite === true || t.playersLeft !== 2) return decision;
  const bb = gs.bigBlind;
  let record: { rfi: number; rfiOpp: number } | null = null;
  if (opts.mind !== false && host.openRecord) {
    try {
      record = host.openRecord(raiser.user_id);
    } catch {
      record = null;
    }
  }
  const price = priceHeadsUpShortBigBlindCall({
    cards: player.cards as Card[],
    potBB: (gs.pot ?? 0) / bb,
    callBB: toCall / bb,
    openBB: gs.currentBet / bb,
    inPlayBB,
    record,
  });
  // Literal keys: the ledger contract finds each receipt by its noteFire call.
  if (!price) {
    if (tele) noteFire('holdem_tournament_hu_short_bb_call_unpriced_seen');
    return decision;
  }
  if (tele) {
    noteFire('holdem_tournament_hu_short_bb_call_priced_seen');
    if (price.ownRecord) noteFire('holdem_tournament_hu_short_bb_call_opener_record_seen');
    if (price.action === 'fold') noteFire('holdem_tournament_hu_short_bb_call_fold_kept_seen');
    else noteFire('holdem_tournament_hu_short_bb_call_call');
  }
  if (price.action === 'fold') return decision;
  pending = {
    kind: 'hu_short_bb_call',
    verdict: null,
    anchored: null,
    anchoredNode: null,
    headsUpShortBigBlindCall: price,
    shape: 'call',
    raiseTo: null,
    allInTo: Math.min(player.stack + player.bet, raiser.stack + raiser.bet),
  };
  attributeToOwner(host);
  return { action: 'call', amount: toCall, thinkTime: decision.thinkTime };
}

/** Every dealt seat in the order they act before the flop, the big blind last (from the blind really posted). */
function seatsEndingAtBigBlind(gs: HorseGameStateV2, bigBlind: number): number[] {
  const seats = [...new Set(gs.dealtSeatIds ?? gs.players.map((p) => p.seat))].sort(
    (a, b) => a - b
  );
  const i = seats.indexOf(bigBlind);
  return i < 0 ? seats : [...seats.slice(i + 1), ...seats.slice(0, i + 1)];
}

/**
 * holdemTournamentBlindDefenceIsRobustlyPriced: the blind-defence node answered by the robust rule. The three models
 * (HorseHoldemTournamentBlindDefenceRobust header) price fold, call and all in; the reference decision is replaced only
 * by an action that beats it by the margin under every model. Kept: nothing is pending, nothing is attributed, the
 * decision goes on exactly as with the option off.
 */
function robustAnswer(a: {
  decision: HorseDecision;
  player: SeatPlayer;
  gs: HorseGameStateV2;
  opts: HorseDecideOpts;
  tele: boolean;
  host: RaiseDefenceHost;
  raises: ReadonlyArray<{ seat: number; amount: number }>;
  raiser: SeatPlayer;
  behind: readonly SeatPlayer[];
  effBB: number;
  canCall: boolean;
  canShove: boolean;
  allInTo: number;
  toCall: number;
  /** holdemTournamentBlindDefenceJamIsPricedOnMeasuredFolds: the successor answers (its own receipts, the added step). */
  measuredJam: boolean;
}): HorseDecision {
  const { decision, player, gs, opts, tele, host, raises, raiser, allInTo, toCall } = a;
  const succ = a.measuredJam;
  const bb = gs.bigBlind;
  const thinkTime = decision.thinkTime;
  // Literal keys: the ledger contract finds each receipt by its noteFire call.
  if (tele) {
    if (succ) noteFire('holdem_tournament_blind_defence_measured_jam_node_seen');
    else noteFire('holdem_tournament_blind_defence_robust_priced_seen');
  }
  const noteKept = (): void => {
    if (!tele) return;
    if (succ) noteFire('holdem_tournament_blind_defence_measured_jam_kept_seen');
    else noteFire('holdem_tournament_blind_defence_robust_kept_seen');
  };
  const reference = shapeOf(decision, allInTo);
  if (reference !== 'fold' && reference !== 'call' && reference !== 'all_in') {
    noteKept();
    return decision;
  }
  // m1, m2: the equilibrium-anchored price (moved opponent with the live bubble factor; the solution's opponent).
  const res = anchoredAnswer('d_vs_open', {
    decision,
    player,
    gs,
    opts,
    host,
    raises,
    raiser,
    behindCount: a.behind.length,
    effBB: a.effBB,
    canCall: a.canCall,
    canShove: a.canShove,
    allInTo,
  });
  // m3: the v1 price on the measured open width and fold-to-jam priors.
  const heroTotal = player.stack + player.bet;
  const raiserTotal = raiser.stack + raiser.bet;
  const maxOther = Math.max(
    ...gs.players.filter((p) => p.seat !== raiser.seat).map((p) => p.stack + p.bet)
  );
  let read: OpponentExploitRead | null = null;
  if (opts.mind !== false) {
    try {
      read = host.read(raiser.user_id);
    } catch {
      read = null;
    }
  }
  const model = raiserModel({
    role: 'open',
    depthBB: Math.min(raiserTotal, maxOther) / bb,
    dealt: host.dealt,
    raiserBehind: host.playersBehind(raises[0].seat) ?? 1,
    widthScale: readScale(read, gs.gameVariant, 'rfi'),
    foldScale: readScale(read, gs.gameVariant, 'foldTo3Bet'),
  });
  const v1Spot = {
    hero: player.cards as Card[],
    bb,
    pot: gs.pot ?? 0,
    heroStack: player.stack,
    heroBet: player.bet,
    raiserStack: raiser.stack,
    raiserBet: raiser.bet,
    heroInPosition: actsAfterOnLaterStreets(gs, player.seat, raiser.seat),
    raiser: model,
    behind: a.behind.map((p) => ({ total: p.stack + p.bet, bet: p.bet })),
    bubbleFactor: host.bubbleFactor(Math.min(heroTotal, raiserTotal)) ?? 1,
    canCall: a.canCall,
    canShove: a.canShove,
  };
  const v1 = priceRaiseDefence(v1Spot);
  if (!res || !v1) {
    if (tele) {
      if (succ) noteFire('holdem_tournament_blind_defence_measured_jam_unpriced_seen');
      else noteFire('holdem_tournament_blind_defence_robust_unpriced_seen');
    }
    return decision;
  }
  const av = res.verdict;
  const at = (name: 'call' | 'jam', moved: boolean): number | null => {
    const i = av.actions.indexOf(name);
    if (i < 0) return null;
    const v = av.ev[i];
    if (!Number.isFinite(v)) return null;
    return moved ? v : v - av.delta[i];
  };
  const models: RobustModelEvs[] = [
    { name: 'anchored_moved', call: at('call', true), all_in: at('jam', true) },
    { name: 'anchored_solution', call: at('call', false), all_in: at('jam', false) },
    { name: 'v1_measured', call: v1.evCall, all_in: v1.evShove },
  ];
  const robust = robustBlindDefence(reference, models);
  if (robust.action === null) {
    noteKept();
    return decision;
  }
  let shape = robust.action;
  // holdemTournamentBlindDefenceJamIsPricedOnMeasuredFolds: a fold turned into a call. The all in is priced once more
  // on the opener's measured fold at his position and the price the jam lays him (the v1 price, that one input
  // replaced) and replaces the call only by the rule of HorseHoldemTournamentBlindDefenceMeasuredJam.measuredJamStep.
  let measuredJam: MeasuredJamVerdict | null = null;
  if (succ && robust.reference === 'fold' && robust.action === 'call' && a.canShove) {
    const price = openerPriceFacingJam(v1Spot);
    const fold =
      price === null ? null : measuredOpenerFoldToJam(host.playersBehind(raises[0].seat), price);
    const m4 =
      fold === null
        ? null
        : priceRaiseDefence({ ...v1Spot, raiser: measuredFoldRaiserModel(model, fold.p) });
    measuredJam = measuredJamStep(
      models,
      m4 ? { call: m4.evCall, all_in: m4.evShove } : null,
      fold,
      price
    );
    if (tele) {
      if (measuredJam.reason === 'unpriced')
        noteFire('holdem_tournament_blind_defence_measured_jam_refused_seen');
      else noteFire('holdem_tournament_blind_defence_measured_jam_priced_seen');
    }
    if (measuredJam.jam) shape = 'all_in';
  }
  pending = {
    kind: 'blind_defence',
    verdict: v1,
    anchored: av,
    anchoredNode: 'd_vs_open',
    robust,
    measuredJam,
    shape,
    raiseTo: null,
    allInTo,
  };
  attributeToOwner(host);
  if (tele) {
    // Literal keys: the ledger contract finds each receipt by its noteFire call.
    if (succ) {
      if (measuredJam?.jam) noteFire('holdem_tournament_blind_defence_measured_jam_all_in');
      else if (shape === 'fold')
        noteFire('holdem_tournament_blind_defence_measured_jam_robust_fold');
      else if (shape === 'call')
        noteFire('holdem_tournament_blind_defence_measured_jam_robust_call');
      else noteFire('holdem_tournament_blind_defence_measured_jam_robust_all_in');
    } else if (shape === 'fold') noteFire('holdem_tournament_blind_defence_robust_fold');
    else if (shape === 'call') noteFire('holdem_tournament_blind_defence_robust_call');
    else noteFire('holdem_tournament_blind_defence_robust_all_in');
  }
  if (shape === 'fold') return { action: 'fold', thinkTime };
  if (shape === 'call') return { action: 'call', amount: toCall, thinkTime };
  return { action: 'all_in', thinkTime };
}

/**
 * The priced answer is the reference's own: a named route's attribution (a chart or a variant price) no longer
 * describes it, so the active preflop reference owner takes it (the receipt check admits that owner's answers).
 */
function attributeToOwner(host: RaiseDefenceHost): void {
  const ref = host.phase6Ref;
  if (
    ref &&
    (ref.route === 'chart_open_jam' ||
      ref.route === 'chart_bb_defend' ||
      ref.route === 'variant_price')
  ) {
    ref.route = host.ownerRoute;
    ref.lookup = null;
  }
}

/** Price bucket centres of the priors (the caller's required equity: <30%, 30-35, 35-40, 40-45, 45%+). */
const PRICE_CENTRES: readonly number[] = [0.25, 0.325, 0.375, 0.425, 0.5];

/** A prior row read at x (linear between centres, flat outside), with the opportunities of the nearer cell. */
function measuredAt(
  cells: readonly PriorCell[],
  centres: readonly number[],
  x: number
): MeasuredRate {
  const v = Number.isFinite(x) ? x : centres[0];
  if (v <= centres[0]) return { p: cells[0].p, n: cells[0].n };
  for (let i = 1; i < centres.length; i++)
    if (v <= centres[i]) {
      const t = (v - centres[i - 1]) / (centres[i] - centres[i - 1]);
      return {
        p: cells[i - 1].p + t * (cells[i].p - cells[i - 1].p),
        n: t < 0.5 ? cells[i - 1].n : cells[i].n,
      };
    }
  const last = cells[cells.length - 1];
  return { p: last.p, n: last.n };
}

/** His own record of one statistic: posterior mean over the population's, and its decayed opportunities. */
function ownRecord(
  read: OpponentExploitRead | null,
  variant: string | undefined,
  stat: 'rfi' | 'threeBet' | 'foldTo3Bet'
): { ratio: number | null; n: number } {
  if (!read) return { ratio: null, n: 0 };
  const s = read.stats[stat];
  const env = exploitEnvelopeFor(read.scope, variant)?.[stat];
  if (!s || !env || !(env.mean > 0) || !(s.n > 0) || !Number.isFinite(s.mean))
    return { ratio: null, n: 0 };
  return { ratio: s.mean / env.mean, n: s.n };
}

function anchoredAnswer(
  node: AnchoredNode,
  a: {
    decision: HorseDecision;
    player: SeatPlayer;
    gs: HorseGameStateV2;
    opts: HorseDecideOpts;
    host: RaiseDefenceHost;
    raises: ReadonlyArray<{ seat: number; amount: number }>;
    raiser: SeatPlayer;
    behindCount: number;
    effBB: number;
    canCall: boolean;
    canShove: boolean;
    allInTo: number;
  }
): {
  verdict: AnchoredVerdict;
  shape: 'fold' | 'call' | 'all_in' | 'raise';
  raiseTo: number | null;
} | null {
  const { player, gs, host, raises, raiser } = a;
  const bb = gs.bigBlind;
  const blinds = gs.blindSeats as { smallBlind?: number; bigBlind?: number } | undefined;
  const openerSeat = raises[0].seat;
  const defenderSeat = node === 'o_vs_3bet' ? raiser.seat : player.seat;
  const side: 'sb' | 'bb' = defenderSeat === blinds?.bigBlind ? 'bb' : 'sb';
  const openerBehind = host.playersBehind(openerSeat) ?? 1;
  const kindKey = solvedKind(host.dealt, openerBehind, side);
  const anteBB = host.deadAnteBB ? host.deadAnteBB() : 0;
  const query = { kind: kindKey, depthBB: a.effBB, openBB: raises[0].amount / bb, anteBB };
  let read: OpponentExploitRead | null = null;
  if (a.opts.mind !== false) {
    try {
      read = host.read(raiser.user_id);
    } catch {
      read = null;
    }
  }
  const P = HOLDEM_TOURNAMENT_RAISE_DEFENCE_PRIORS;
  const heroTotal = player.stack + player.bet;
  const raiserTotal = raiser.stack + raiser.bet;
  const matched = Math.min(heroTotal, raiserTotal);
  const Ah = Math.max(0, matched - player.bet);
  const Ar = Math.max(0, matched - raiser.bet);
  const pot = gs.pot ?? 0;
  const price = Ar > 0 ? Ar / (pot + Ah + Ar) : 0.5;
  let popFold: MeasuredRate | null = null;
  // The population's raise width is not used (see HorseHoldemTournamentRaiseDefenceAnchored: the solved range is
  // often a sliver of least-losing hands a width cannot reshape); his own record's width is.
  const popWidth: MeasuredRate | null = null;
  let own = {
    foldRatio: null as number | null,
    foldN: 0,
    widthRatio: null as number | null,
    widthN: 0,
  };
  if (node === 'd_vs_open') {
    popFold = measuredAt(P.openFoldToJam[host.dealt <= 2 ? 'hu' : 'ring'], PRICE_CENTRES, price);
    const f = ownRecord(read, gs.gameVariant, 'foldTo3Bet');
    const w = ownRecord(read, gs.gameVariant, 'rfi');
    own = { foldRatio: f.ratio, foldN: f.n, widthRatio: w.ratio, widthN: w.n };
  } else if (node === 'o_vs_3bet') {
    popFold = measuredAt(P.threeBetFoldToJam, PRICE_CENTRES, price);
    const w = ownRecord(read, gs.gameVariant, 'threeBet');
    own = { foldRatio: null, foldN: 0, widthRatio: w.ratio, widthN: w.n };
  }
  const legal = Array.isArray(gs.legalActions) ? gs.legalActions : null;
  // The non-all-in re-raise the solution mixes in, at the solved multiple of the raise faced.
  const G = { threeBetX: 3, fourBetX: 2.2 };
  const faced = raises[raises.length - 1].amount;
  let raiseTo: number | null =
    node === 'd_vs_open' ? G.threeBetX * faced : node === 'o_vs_3bet' ? G.fourBetX * faced : null;
  if (raiseTo !== null) {
    const minTo = Number(gs.minRaiseTo ?? 0);
    raiseTo = Math.max(raiseTo, Number.isFinite(minTo) ? minTo : 0);
    raiseTo = Math.round(raiseTo);
    if (!(raiseTo < a.allInTo - 1e-9)) raiseTo = null;
  }
  const verdict = priceAnchoredDefence({
    node,
    query,
    hero: player.cards as Card[],
    bb,
    pot,
    heroStack: player.stack,
    heroBet: player.bet,
    oppStack: raiser.stack,
    oppBet: raiser.bet,
    behind: a.behindCount,
    bubbleFactor: host.bubbleFactor(matched) ?? 1,
    legal: {
      call: a.canCall,
      jam: a.canShove,
      raise: raiseTo !== null && (!legal || legal.includes('raise')),
    },
    population: { fold: popFold, width: popWidth },
    own,
    seedParts: [
      player.cards.map((c) => `${c.rank}${c.suit}`).join(''),
      player.seat,
      pot,
      gs.currentBet,
      player.stack,
      raiser.stack,
      raiser.bet,
    ],
  });
  if (!verdict) return null;
  const shape: 'fold' | 'call' | 'all_in' | 'raise' =
    verdict.action === 'fold'
      ? 'fold'
      : verdict.action === 'call'
        ? 'call'
        : verdict.action === 'jam'
          ? 'all_in'
          : 'raise';
  return { verdict, shape, raiseTo: shape === 'raise' ? raiseTo : null };
}

/** His own record of one statistic against its population mean, past two standard errors (else null). */
function ownRatioPastTwoSe(
  read: OpponentExploitRead | null,
  variant: string | undefined,
  stat: 'rfi' | 'foldTo3Bet'
): number | null {
  if (!read) return null;
  const st = read.stats[stat];
  const env = exploitEnvelopeFor(read.scope, variant)?.[stat];
  if (!st || !env) return null;
  return ownRecordRatio({ mean: st.mean, n: st.n }, env.mean);
}

/** The short-handed price's answer as a decision, with its pending record (the later layers keep it). */
function shortHandedAnswer(
  kind: 'short_handed_hu_bb' | 'short_handed_sb_first_in',
  decision: HorseDecision,
  verdict: ShortHandedVerdict,
  toCall: number,
  allInTo: number,
  tele: boolean,
  host: RaiseDefenceHost,
  readsOpener: boolean
): HorseDecision {
  const shape: 'fold' | 'call' | 'all_in' = verdict.action === 'jam' ? 'all_in' : verdict.action;
  pending = {
    kind,
    verdict: null,
    anchored: null,
    anchoredNode: null,
    shortHanded: verdict,
    shape,
    raiseTo: null,
    allInTo,
  };
  attributeToOwner(host);
  const changed = shapeOf(decision, allInTo) !== shape;
  if (tele) {
    // Literal keys: the ledger contract finds each receipt by its noteFire call.
    if (readsOpener) {
      // holdemTournamentShortHandedBlindsReadTheOpener: its own receipt names
      if (kind === 'short_handed_hu_bb')
        noteFire('holdem_tournament_short_handed_ro_hu_bb_priced_seen');
      else noteFire('holdem_tournament_short_handed_ro_sb_first_in_priced_seen');
      if (verdict.ownRecord) noteFire('holdem_tournament_short_handed_ro_own_record_seen');
      if (changed) {
        if (shape === 'fold') noteFire('holdem_tournament_short_handed_ro_fold');
        else if (shape === 'call') noteFire('holdem_tournament_short_handed_ro_call');
        else noteFire('holdem_tournament_short_handed_ro_jam');
      }
    } else {
      if (kind === 'short_handed_hu_bb')
        noteFire('holdem_tournament_short_handed_hu_bb_priced_seen');
      else noteFire('holdem_tournament_short_handed_sb_first_in_priced_seen');
      if (verdict.ownRecord) noteFire('holdem_tournament_short_handed_own_record_seen');
      if (changed) {
        if (shape === 'fold') noteFire('holdem_tournament_short_handed_fold');
        else if (shape === 'call') noteFire('holdem_tournament_short_handed_call');
        else noteFire('holdem_tournament_short_handed_jam');
      }
    }
  }
  const thinkTime = decision.thinkTime;
  if (!changed && !(shape === 'call' && decision.amount !== toCall)) return decision;
  if (shape === 'fold') return { action: 'fold', thinkTime };
  if (shape === 'call') return { action: 'call', amount: toCall, thinkTime };
  return { action: 'all_in', thinkTime };
}

/**
 * holdemTournamentShortHandedBlindsArePriced (a): two dealt, the Horse the big blind facing the small blind's one
 * non-all-in raise, nobody else in, any depth, no raise-defence option owning the node. The engine's non-all-in
 * re-raise is kept; otherwise the priced best of fold / call / jam (HorseHoldemTournamentShortHanded).
 */
function shortHandedHeadsUpBigBlind(
  decision: HorseDecision,
  player: SeatPlayer,
  gs: HorseGameStateV2,
  opts: HorseDecideOpts,
  tele: boolean,
  host: RaiseDefenceHost,
  readsOpener: boolean,
  a: {
    raiser: SeatPlayer;
    toCall: number;
    canCall: boolean;
    canShove: boolean;
    allInTo: number;
    effBB: number;
  }
): HorseDecision {
  if (shapeOf(decision, a.allInTo) === 'raise') {
    if (tele) {
      if (readsOpener) noteFire('holdem_tournament_short_handed_ro_reraise_kept_seen');
      else noteFire('holdem_tournament_short_handed_reraise_kept_seen');
    }
    return decision;
  }
  const cls = holdemClassOf(player.cards[0], player.cards[1]);
  const hero = cls ? HOLDEM_CLASSES.indexOf(cls) : -1;
  if (hero < 0) return decision;
  let read: OpponentExploitRead | null = null;
  if (opts.mind !== false) {
    try {
      read = host.read(a.raiser.user_id);
    } catch {
      read = null;
    }
  }
  const foldRatio = ownRatioPastTwoSe(read, gs.gameVariant, 'foldTo3Bet');
  let width: number;
  if (readsOpener) {
    // The successor: his own record of opens read directly (population width at this depth the prior; his raw rate
    // once it is past two standard errors from it), never the population width scaled by a shrunk read's ratio.
    let rec: { rfi: number; rfiOpp: number } | null = null;
    if (opts.mind !== false && host.openRecord) {
      try {
        rec = host.openRecord(a.raiser.user_id);
      } catch {
        rec = null;
      }
    }
    const w = openerWidthFromRecord(rec, huOpenRaiseShare(a.effBB));
    width = w.width;
    if (tele && w.own) noteFire('holdem_tournament_short_handed_ro_opener_record_seen');
  } else {
    const widthRatio = ownRatioPastTwoSe(read, gs.gameVariant, 'rfi');
    width = Math.max(0.03, Math.min(1, huOpenRaiseShare(a.effBB) * (widthRatio ?? 1)));
  }
  const heroTotal = player.stack + player.bet;
  const raiserTotal = a.raiser.stack + a.raiser.bet;
  const matched = Math.min(heroTotal, raiserTotal);
  const pot = gs.pot ?? 0;
  const verdict = priceShortHanded({
    node: 'hu_bb',
    hero,
    pot,
    toCall: a.toCall,
    heroAdds: Math.max(0, matched - player.bet),
    oppAdds: Math.max(0, matched - a.raiser.bet),
    sprAfterCall: Math.max(0, matched - player.bet - a.toCall) / Math.max(1e-9, pot + a.toCall),
    openWidth: width,
    foldRatio,
    bubbleFactor: host.bubbleFactor(matched) ?? 1,
    canCall: a.canCall,
    canJam: a.canShove,
  });
  if (!verdict) {
    if (tele) {
      if (readsOpener) noteFire('holdem_tournament_short_handed_ro_unpriced_seen');
      else noteFire('holdem_tournament_short_handed_unpriced_seen');
    }
    return decision;
  }
  return shortHandedAnswer(
    'short_handed_hu_bb',
    decision,
    verdict,
    a.toCall,
    a.allInTo,
    tele,
    host,
    readsOpener
  );
}

/**
 * holdemTournamentShortHandedBlindsArePriced (b): three dealt, the Horse the small blind first in (the button folded,
 * nobody limped or raised). Only the engine's FOLD is re-priced: it becomes the jam where the jam beats folding
 * against the big blind's best-response call (HorseHoldemTournamentShortHanded); a raise, limp or jam is kept.
 */
function shortHandedSmallBlindFirstIn(
  decision: HorseDecision,
  player: SeatPlayer,
  gs: HorseGameStateV2,
  tele: boolean,
  host: RaiseDefenceHost,
  history: ReadonlyArray<{ seat: number; action: string; amount: number }>,
  readsOpener: boolean
): HorseDecision {
  if (decision.action !== 'fold') return decision;
  if (host.dealt !== 3) return decision;
  const blinds = gs.blindSeats as { smallBlind?: number; bigBlind?: number } | undefined;
  if (blinds?.smallBlind !== player.seat || blinds?.bigBlind === undefined) return decision;
  // First in: nobody but the blinds has put a chip in, and the Horse has not acted.
  const VOLUNTARY = new Set(['fold', 'check', 'call', 'raise', 'bet', 'all_in']);
  if (
    history.some(
      (h) =>
        (h.seat !== player.seat && VOLUNTARY.has(h.action) && h.action !== 'fold') ||
        (h.seat === player.seat && VOLUNTARY.has(h.action))
    )
  )
    return decision;
  const bbp = gs.players.find((p) => p.seat === blinds.bigBlind);
  if (!bbp || bbp.is_folded || bbp.is_all_in === true || bbp.is_sitting_out === true)
    return decision;
  const legal = Array.isArray(gs.legalActions) ? gs.legalActions : null;
  if (legal && !legal.includes('all_in')) return decision;
  const cls = holdemClassOf(player.cards[0], player.cards[1]);
  const hero = cls ? HOLDEM_CLASSES.indexOf(cls) : -1;
  if (hero < 0) return decision;
  const heroTotal = player.stack + player.bet;
  const bbTotal = bbp.stack + bbp.bet;
  const matched = Math.min(heroTotal, bbTotal);
  const toCall = Math.max(0, gs.currentBet - player.bet);
  if (readsOpener) {
    // The successor: the jam only where jam-or-fold is the structure (the solved chip-EV equilibrium's crossing depth
    // at this ante) and the class's solved jam beats its best non-jam action (the open); else the engine's fold stands.
    const depthBB = matched / gs.bigBlind;
    const anteBB = host.deadAnteBB ? host.deadAnteBB() : 0;
    if (
      !(depthBB <= sbJamOrFoldMaxDepthBB(anteBB)) ||
      !sbJamBeatsOpenSolved(hero, depthBB, anteBB)
    ) {
      if (tele) noteFire('holdem_tournament_short_handed_ro_sb_structure_kept_seen');
      return decision;
    }
  }
  const verdict = priceShortHanded({
    node: 'sb3',
    hero,
    pot: gs.pot ?? 0,
    toCall,
    heroAdds: Math.max(0, matched - player.bet),
    oppAdds: Math.max(0, matched - bbp.bet),
    sprAfterCall: 0,
    openWidth: 1,
    foldRatio: null,
    bubbleFactor: host.bubbleFactor(matched) ?? 1,
    canCall: false,
    canJam: true,
  });
  if (!verdict) {
    if (tele) {
      if (readsOpener) noteFire('holdem_tournament_short_handed_ro_unpriced_seen');
      else noteFire('holdem_tournament_short_handed_unpriced_seen');
    }
    return decision;
  }
  if (verdict.action !== 'jam') {
    if (tele) {
      if (readsOpener) noteFire('holdem_tournament_short_handed_ro_sb_first_in_priced_seen');
      else noteFire('holdem_tournament_short_handed_sb_first_in_priced_seen');
    }
    return decision;
  }
  return shortHandedAnswer(
    'short_handed_sb_first_in',
    decision,
    verdict,
    toCall,
    Math.min(heroTotal, bbTotal),
    tele,
    host,
    readsOpener
  );
}
