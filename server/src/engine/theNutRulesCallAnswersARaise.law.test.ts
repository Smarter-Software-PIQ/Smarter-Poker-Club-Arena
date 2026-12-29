/**
 * LAW: the nut rule's call answers a raise, and only where a call is on offer (PLO4 and PLO5, turn and river).
 *
 * Found on 2026-12-28 while the PLO6 twin of the rule was reviewed (#14850): the receipt check let two calls through that
 * the rule can never make. One followed a node that was entered as a fold, with nothing to show that a step had raised it.
 * The other was a call the table did not offer. A reply the check refuses is not played and the seat may fold, so the
 * other half of this law matters as much: a record that is missing, cut or silent refuses nothing.
 */
import { describe, expect, it } from 'vitest';
import { omahaTurnRiverRaiseNeedsNutsRule } from './HorseLogic.js';
import { DECISION_STEPS_MAX } from './BrainTelemetry.js';
import { HORSE_DECISION_ROUTE_TRAIL_MAX } from './HorseDecisionRecord.js';
import { HorsePolicyGraph, HORSE_POLICY_ORDER } from './HorsePolicyGraph.js';
import {
  omahaFoldEntryMayHoldARaise,
  omahaRaiseNeedsNutsAdmitsCall,
  omahaRaiseNeedsNutsScope,
} from './HorseOmahaTurnRiverRaiseNeedsNuts.js';
import { horseDecisionReceiptRefusal } from './horseDecision/responseValidation.js';
import type { ActionType, HorseDecision } from '../types.js';

const SUIT: Record<string, string> = { c: 'clubs', d: 'diamonds', h: 'hearts', s: 'spades' };
const cards = (spec: string): any[] =>
  spec.match(/../g)!.map((x) => ({ rank: x[0], suit: SUIT[x[1]!] }));
const MENU: ActionType[] = ['fold', 'call', 'raise', 'all_in'];
/** King-queen on K-Q-7-2 facing 50 into 100: two pair, a raise the rule does not keep. */
function spot(variant: 'plo4' | 'plo5', legalActions: ActionType[] | undefined, stack = 1000) {
  const seat = (n: number, bet: number, hole: any[]) => ({
    seat: n,
    user_id: `p${n}`,
    stack: n === 1 ? stack : 1000,
    bet,
    cards: hole,
    is_folded: false,
    is_all_in: false,
    is_sitting_out: false,
  });
  const player: any = seat(1, 0, cards(variant === 'plo4' ? 'KsQd9c8c' : 'KsQd9c8c4h'));
  const gameState: any = {
    gameVariant: variant,
    gameMode: 'cash',
    stage: 'turn',
    communityCards: cards('KhQs7d2c'),
    boardCount: 1,
    players: [player, seat(2, 50, [])],
    dealerSeat: 1,
    pot: 150,
    currentBet: 50,
    toCall: 50,
    bigBlind: 2,
    legalActions,
    actionHistory: [],
  };
  return { player, gameState };
}
/** A whole reply whose wager rules were entered with `from` and left as the call of 50. */
function reply(from: 'raise' | 'fold'): HorseDecision {
  const graph = new HorsePolicyGraph(() => 0);
  let d: any = { action: from, thinkTime: 1, ...(from === 'raise' ? { amount: 200 } : {}) };
  for (const node of HORSE_POLICY_ORDER)
    d = graph.run(node, node === 'reference' ? null : d, () => ({
      decision: node === 'wager_rules' ? { action: 'call', amount: 50, thinkTime: 1 } : d,
    })).decision;
  return graph.finish(d);
}
const FOLD_TO_CALL = 'rule:wager_rules.omaha_owner_ruled_final:fold>call';
const FOLD_TO_RAISE = 'rule:wager_rules.omaha_draw_rules:fold>raise';
const RAISE_TO_CALL = 'rule:wager_rules.omaha_owner_ruled_final:raise>call';
const full = (first: string) => [
  first,
  ...Array.from({ length: HORSE_DECISION_ROUTE_TRAIL_MAX - 1 }, (_, i) => `node:n${i}`),
];

describe.each(['plo4', 'plo5'] as const)('%s: the call of the nut rule', (variant) => {
  const ask = (
    from: 'raise' | 'fold',
    decisionRoute?: readonly string[],
    legalActions: ActionType[] | undefined = MENU,
    priced = false
  ) =>
    horseDecisionReceiptRefusal(reply(from), variant, {
      ...spot(variant, legalActions),
      ...(decisionRoute ? { decisionRoute } : {}),
      ...(priced ? { omahaPricedRaise: true } : {}),
    });

  it.each([false, true])(
    'after a fold it is refused when the record shows the fold became the call and nothing raised (priced rule %s)',
    (priced) => {
      expect(ask('fold', [FOLD_TO_CALL], MENU, priced)).toBe('policy_graph');
      expect(ask('fold', ['reference', FOLD_TO_CALL, 'node:wager_rules'], MENU, priced)).toBe(
        'policy_graph'
      );
    }
  );

  it.each([false, true])('after a fold that a step raised it stands (priced rule %s)', (priced) => {
    expect(ask('fold', [FOLD_TO_RAISE, RAISE_TO_CALL], MENU, priced)).toBeNull();
    expect(
      ask('fold', ['step:river_nuts_raise:fold>all_in', FOLD_TO_CALL], MENU, priced)
    ).toBeNull();
  });

  it('a record that is missing, cut or silent about the change refuses nothing', () => {
    expect(ask('fold')).toBeNull();
    expect(ask('fold', [])).toBeNull();
    expect(ask('fold', ['node:wager_rules', 'src:chart'])).toBeNull();
    expect(ask('fold', full(FOLD_TO_CALL))).toBeNull();
    const cutSteps = Array.from({ length: DECISION_STEPS_MAX }, (_, i) => `step:s${i}:fold>call`);
    expect(ask('fold', cutSteps)).toBeNull();
    expect(ask('fold', cutSteps.slice(1))).toBe('policy_graph');
    for (const broken of ['x', [7], null])
      expect(
        omahaFoldEntryMayHoldARaise(
          broken as never,
          HORSE_DECISION_ROUTE_TRAIL_MAX,
          DECISION_STEPS_MAX
        )
      ).toBe(true);
  });

  it('after a raise the record is not asked', () => {
    for (const route of [undefined, [], [FOLD_TO_CALL], [RAISE_TO_CALL]])
      expect(ask('raise', route)).toBeNull();
  });

  it('a call the table does not offer is neither made nor admitted', () => {
    const none: ActionType[] = ['fold', 'raise', 'all_in'];
    const { player, gameState } = spot(variant, none);
    const raise: HorseDecision = { action: 'raise', amount: 200, thinkTime: 1 };
    expect(
      omahaTurnRiverRaiseNeedsNutsRule(raise, player, gameState, {
        omahaTurnRiverRaiseNeedsNuts: true,
      })
    ).toBe(raise);
    expect(omahaRaiseNeedsNutsAdmitsCall(player, gameState, 50)).toBe(false);
    expect(ask('raise', undefined, none)).toBe('policy_graph');
    // the control: the same hand with the call on offer
    const open = spot(variant, MENU);
    expect(
      omahaTurnRiverRaiseNeedsNutsRule(raise, open.player, open.gameState, {
        omahaTurnRiverRaiseNeedsNuts: true,
      }).action
    ).not.toBe('raise');
    expect(omahaRaiseNeedsNutsAdmitsCall(open.player, open.gameState, 50)).toBe(true);
  });

  it('a stack the call takes whole is still in scope: its call is the all-in and the menu names none', () => {
    const { player, gameState } = spot(variant, ['fold', 'all_in'], 40);
    expect(omahaRaiseNeedsNutsScope(player, gameState)?.allIn).toBe(true);
    // a menu that is not known says nothing
    const unknown = spot(variant, undefined);
    expect(omahaRaiseNeedsNutsScope(unknown.player, unknown.gameState)).not.toBeNull();
  });
});
