/**
 * THE STATE A LIGHTNING EARLY LOOK DECIDED ON, REBUILT BY THE ENGINE ITSELF (PLO lead-26 worker replay35, 2026-12-25).
 *
 * In a Lightning pool a Horse that is not on the turn looks early (LightningHandHost: decideLightningHorse with
 * earlyLook), and a fold it is already making is pressed off the turn. The fold LANDS when the seat's turn comes, after
 * the seats in between have acted, and the node stored with it is the state at that turn. The decision read an earlier
 * state: more opponents still in, another price. A replay of the stored node priced the fold against opponents the
 * decision never saw fold (Dec 21-25, PLO4 pool folds landing under 50 ms: 153, excess +12.4% +/- 2.8;
 * docs/horse-root-causes.d/the-replay-priced-an-early-fold-on-the-state-at-its-turn.md).
 *
 * The record says how many actions the hand's list held when the early look was asked (`el`). This module rebuilds
 * that state with the ENGINE, not with arithmetic of its own:
 *   1. a HandController is started from the hand's own facts (the stacks before the hand, the dealer seat, the blind
 *      seats, blinds, ante, game) and plays the hand's recorded actions, in order;
 *   2. before every action it plays, the controller's state is compared with the node the live engine stored for that
 *      action (street, pot, bet level, the actor, every seat's chips and flags, and the actor's own price and menu). Any
 *      difference stops the rebuild: the node is REFUSED and the caller keeps the stored state and says so. Nothing is
 *      estimated;
 *   3. after `el` actions the controller is asked the question the early look asked (getAuthoritativeActionState with
 *      asIfToAct, the function LightningHorse.buildLightningHorseSnapshot calls), and the answer is captured as a public
 *      node by the engine's own capture (captureHorsePublicActionNode), with the deciding seat as the actor.
 * The result is a node in the stored shape, so everything after it (stateAt, the pins, the chip fields) is the code
 * every other replayed node runs through.
 *
 * Cards: the controller deals its own; no card of it is read. The board of a later street is the recorded one.
 */
import { HandController } from '../engine/HandController.js';
import { captureHorsePublicActionNode } from '../engine/HorsePublicActionNode.js';
import {
  isLiveActionHistoryAction,
  parseBoard,
  type ComplaintAction,
  type ComplaintPublicNode,
  type ExtractedHand,
} from '../engine/HorseComplaintReplay.js';
import type { ActionType, GameState, HandConfig, SeatPlayer } from '../types.js';

export type EarlyLookRebuild =
  | {
      ok: true;
      /** the node as the early look would have stored it: the state after `el` actions, the Horse as the actor */
      node: ComplaintAction;
      /** stored nodes of the hand the engine reproduced on the way (every one it passed) */
      checked: number;
    }
  | { ok: false; reason: string };

const near = (a: unknown, b: unknown): boolean =>
  typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) < 0.005;
const nearOrNull = (a: unknown, b: unknown): boolean =>
  (a === null || a === undefined) && (b === null || b === undefined) ? true : near(a, b);
const captured = (pn: unknown): pn is ComplaintPublicNode =>
  !!pn && typeof pn === 'object' && Array.isArray((pn as ComplaintPublicNode).seats);
const seatId = (seat: number) => `p${seat}`;

/** Where the controller's state differs from a stored node, or null when it is that node's state. */
function differsFrom(hc: HandController, state: GameState, pn: ComplaintPublicNode): string | null {
  if (state.stage !== pn.street) return `street ${state.stage} v ${pn.street}`;
  if (state.currentPlayerSeat !== pn.actorSeat)
    return `actor ${state.currentPlayerSeat} v ${pn.actorSeat}`;
  if (!near(state.pot, pn.pot)) return `pot ${state.pot} v ${pn.pot}`;
  if (!near(state.currentBet, pn.currentBet)) return `bet ${state.currentBet} v ${pn.currentBet}`;
  if (state.players.length !== pn.seats.length) return 'seat count';
  for (const [seat, behind, bet, total, , , status] of pn.seats) {
    const p = state.players.find((q) => q.seat === seat);
    if (!p) return `seat ${seat} missing`;
    if (!near(p.stack, behind) || !near(p.bet, bet) || !near(p.totalInvested, total))
      return `seat ${seat} chips`;
    const flags =
      Number(p.is_folded === true) +
      2 * Number(p.is_all_in === true) +
      4 * Number(p.is_sitting_out === true);
    if (flags !== status) return `seat ${seat} flags ${flags} v ${status}`;
  }
  const rights = hc.getAuthoritativeActionState(seatId(pn.actorSeat));
  if (!rights?.canAct) return 'actor cannot act';
  if (!near(rights.toCall, pn.toCall)) return `toCall ${rights.toCall} v ${pn.toCall}`;
  if (
    !nearOrNull(rights.minRaiseTo, pn.minRaiseTo) ||
    !nearOrNull(rights.maxRaiseTo, pn.maxRaiseTo)
  )
    return 'raise bounds';
  if ([...rights.legalActions].sort().join() !== [...pn.legalActions].sort().join()) return 'menu';
  return null;
}

/**
 * The node of `node`'s decision as of `el` actions of its hand's action list (HorseDecisionRecord `el`), or a refusal
 * with its reason. `el` must be smaller than the number of actions the hand held at the node's turn (an early look);
 * the caller keeps the stored node when they are equal.
 */
export function earlyLookNode(
  hand: ExtractedHand,
  node: ComplaintAction,
  el: number
): EarlyLookRebuild {
  try {
    const at = node.publicNode;
    if (!captured(at)) return { ok: false, reason: 'the node has no stored state' };
    const heroSeat = at.actorSeat ?? node.seat;
    const all = [...hand.actions].sort((a, b) => a.ord - b.ord);
    const live = all.filter((a) => isLiveActionHistoryAction(a.action));
    const held = live.filter((a) => a.ord < node.ord).length;
    if (!Number.isInteger(el) || el < 0 || el >= held)
      return { ok: false, reason: 'not an earlier state of this hand' };
    const next = live[el]!;
    if (!captured(next.publicNode))
      return { ok: false, reason: 'the action that was next to act has no stored state' };
    if ((at.boardCount ?? 1) !== 1 || at.bombPot === true)
      return { ok: false, reason: 'more than one board' };
    if (at.structure === 'fixed_limit') return { ok: false, reason: 'fixed limit' };
    const first = live.find((a) => captured(a.publicNode))?.publicNode;
    if (!first) return { ok: false, reason: 'no stored state in the hand' };
    const pre = all.filter((a) => a.stage === 'preflop' && a.dead !== true);
    const bb = pre.find((a) => a.action === 'bb');
    const sb = pre.find((a) => a.action === 'sb');
    if (all.some((a) => ['straddle', 'post', 'bomb_ante', 'kill_blind'].includes(a.action)))
      return { ok: false, reason: 'a post the rebuild does not deal' };
    const players: SeatPlayer[] = first.seats.map(
      ([seat, behind, , total, , , status]) =>
        ({
          seat,
          user_id: seatId(seat),
          username: seatId(seat),
          stack: Math.round((behind + total) * 100) / 100,
          bet: 0,
          totalInvested: 0,
          cards: [],
          is_folded: false,
          is_all_in: false,
          is_sitting_out: (status & 4) !== 0,
        }) as SeatPlayer
    );
    const config = {
      tableId: `early-look-${hand.handId}`,
      handNumber: 1,
      gameVariant: (at.variant ?? hand.variant) as HandConfig['gameVariant'],
      smallBlind: at.smallBlind,
      bigBlind: at.bigBlind,
      ante: at.ante ?? 0,
      bigBlindAnte: at.anteType === 'big_blind',
      isTournament: at.mode === 'tournament',
      allInOrFold: at.allInOrFold === true,
      ...(at.asset === 'diamonds' ? { asset: 'diamonds' as const } : {}),
      ...(bb ? { blindSeats: { smallBlind: sb ? sb.seat : null, bigBlind: bb.seat } } : {}),
      rakeConfig: { percent: 0, cap: 0, noFlopNoDrop: true },
    } as HandConfig;
    const hc = new HandController(config, players, at.dealerSeat);
    let over = false;
    hc.onEvent((e) => {
      if (e.type === 'HAND_COMPLETE' || e.type === 'ALL_IN_RUNOUT') over = true;
    });
    hc.start();
    const state = (hc as unknown as { state: GameState }).state;
    let checked = 0;
    /** the recorded board of the street the controller is on: its own deal is never read */
    const board = (pn: ComplaintPublicNode) => {
      if (pn.street !== 'preflop' && pn.street === state.stage)
        state.communityCards = parseBoard(pn.boards?.[0]);
    };
    for (let i = 0; i < el; i++) {
      const a = live[i]!;
      if (over) return { ok: false, reason: `the hand ended before action ${a.ord}` };
      if (captured(a.publicNode)) {
        board(a.publicNode);
        const diff = differsFrom(hc, state, a.publicNode);
        if (diff) return { ok: false, reason: `the engine differs at action ${a.ord}: ${diff}` };
        checked++;
      } else if (state.currentPlayerSeat !== a.seat)
        return { ok: false, reason: `action ${a.ord} is out of turn` };
      const sized = a.action === 'bet' || a.action === 'raise';
      if (!hc.performAction(a.seat, a.action as ActionType, sized ? a.amount : undefined))
        return { ok: false, reason: `the engine refused action ${a.ord}` };
    }
    if (over) return { ok: false, reason: 'the hand ended before the early look' };
    board(next.publicNode);
    const diff = differsFrom(hc, state, next.publicNode);
    if (diff) return { ok: false, reason: `the engine differs at action ${next.ord}: ${diff}` };
    checked++;
    // THE QUESTION THE EARLY LOOK ASKED: the menu and price this seat would hold if the action reached it with the
    // table exactly as it stands (HandController asIfToAct; LightningHorse.buildLightningHorseSnapshot).
    const rights = hc.getAuthoritativeActionState(seatId(heroSeat), { asIfToAct: true });
    if (!rights?.canAct) return { ok: false, reason: 'the seat could not act in that state' };
    const pn = captureHorsePublicActionNode(
      config,
      { ...state, currentPlayerSeat: heroSeat },
      rights,
      hc.getActiveBoardCount()
    ) as unknown as ComplaintPublicNode & { status?: string };
    if (pn.status !== 'captured' || !captured(pn))
      return { ok: false, reason: 'the engine could not capture that state' };
    return {
      ok: true,
      checked,
      node: {
        ...node,
        // the hand's action list held exactly the actions before `next`
        ord: next.ord,
        stage: pn.street,
        publicNode: {
          ...pn,
          seats: pn.seats.map((s) => [...s]),
          legalActions: [...pn.legalActions],
          boards: [...(pn.boards ?? [])],
          // what the stored node carries beside the capture: the table's floor settings and the hand's deductions
          ...(at.vpipFloor !== undefined ? { vpipFloor: at.vpipFloor } : {}),
          ...(at.vpipWindowHands !== undefined ? { vpipWindowHands: at.vpipWindowHands } : {}),
          ...(at.ownVpip !== undefined ? { ownVpip: at.ownVpip } : {}),
          ...(at.deductions !== undefined ? { deductions: at.deductions } : {}),
          tournamentStage: at.tournamentStage ?? null,
        },
      },
    };
  } catch (e) {
    return {
      ok: false,
      reason: `rebuild failed: ${String((e as Error)?.message ?? e).slice(0, 120)}`,
    };
  }
}
