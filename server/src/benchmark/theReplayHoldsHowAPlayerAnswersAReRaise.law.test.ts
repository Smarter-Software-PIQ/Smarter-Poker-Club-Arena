/**
 * LAW: A REPLAYED DECISION HOLDS HOW EACH OPPONENT ANSWERS A RE-RAISE, AS THE LIVE ONE DOES (sweepC, 2026-12-25).
 *
 * A live decision carries two records of every seated opponent from his stored public row: his answers to a raise of his
 * own re-raise (reraise_response) and his answers to a 3-bet of his open (opener_response). No replay filled either, and
 * no output said so: an option that prices his answer from his record was graded on the starting guess for everyone, and
 * omahaOopReraiseRangeReadsOpenerRecord could not act (0 of 20,290 recorded decisions apart from its parent). The
 * records are rebuilt with the store's own reducers from the hands settled before the decision, laid over the deciding
 * Horse's view, and the output names them (meta.answerRecords).
 */
import { describe, expect, it } from 'vitest';
import { HorseMind } from '../engine/HorseMind.js';
import { opponentMemoryKey } from '../engine/HorseOpponentMemory.js';
import { AsOfOpponentMemory, type HistoryHand } from './ReplayOpponentMemory.js';
import { composeObserverDecisionView } from './ReplayObserverMemory.js';

const uuid = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
const BTN = '7e000001-0000-4000-8000-000000000001';
const SB = '7e000002-0000-4000-8000-000000000002';
const BB = '7e000003-0000-4000-8000-000000000003';

/** Settled three-handed PLO5 hand: the button opens, the big blind 3-bets, the button 4-bets, the big blind calls. */
function hand(i: number, settledAtMs: number): HistoryHand {
  let k = 0;
  const a = (seat: number, userId: string, action: string, amount: number, origin = 'player') => ({
    seat,
    userId,
    action,
    amount,
    stage: 'preflop',
    timestamp: settledAtMs - 5_000 + k++,
    origin,
    ...(action === 'raise' ? { isFullRaise: true } : {}),
  });
  return {
    id: uuid(i),
    settledAtMs,
    variant: 'plo5',
    tableId: '5acb1bb5-7542-43ab-bee7-1974e31a3db0',
    handNumber: 2_000_000 + i,
    tournament: false,
    speed: 'table',
    bigBlind: 2,
    board: [],
    showdown: null,
    dealt: 3,
    players: [BTN, SB, BB].map((userId, s) => ({ seat: s + 1, userId })),
    actions: [
      a(2, SB, 'sb', 1, 'forced'),
      a(3, BB, 'bb', 2, 'forced'),
      a(1, BTN, 'raise', 7),
      a(2, SB, 'fold', 0),
      a(3, BB, 'raise', 22),
      a(1, BTN, 'raise', 67),
      a(3, BB, 'call', 45),
    ],
  } as HistoryHand;
}
const HANDS = Array.from({ length: 6 }, (_, i) => hand(i + 1, 1_000_000 + i * 60_000));
const view = (m: AsOfOpponentMemory) =>
  composeObserverDecisionView(HorseMind.createSandbox(), m.sandbox, {
    seatedIds: [BTN, SB, BB],
    variant: 'plo5',
    dealt: 3,
    actionHistory: [],
    players: [],
    bigBlind: 2,
  });
const key = (id: string) => opponentMemoryKey(id, 'plo5', 'cash', 'short');

describe('LAW: a replayed decision holds how each opponent answers a re-raise', () => {
  it('both records reach the view a decision reads, counted from the hands before it only', () => {
    const m = new AsOfOpponentMemory(HANDS, { platformRows: true });
    m.learnThrough(HANDS[3]!.settledAtMs);
    const three = view(m);
    const opened = [...(three.pooledOpenerResponse?.keys() ?? [])];
    expect(opened).toEqual([key(BTN)]);
    const early = three.pooledOpenerResponse!.get(key(BTN))!.inPosition;
    expect(early.raise).toBe(early.opp);
    expect(early.opp).toBeGreaterThan(2.8);
    expect(early.opp).toBeLessThanOrEqual(3);
    const reraised = three.pooledReraiseResponse!.get(key(BB))!.threeBetFacesFourBet;
    expect(reraised.call).toBe(reraised.opp);
    expect(reraised.opp).toBeGreaterThan(2.8);
    expect(reraised.fold).toBe(0);
    m.learnThrough(9e12);
    expect(view(m).pooledReraiseResponse!.get(key(BB))!.threeBetFacesFourBet.opp).toBeGreaterThan(
      5
    );
  });

  it('a decision reads them where the live one does', () => {
    const m = new AsOfOpponentMemory(HANDS, { platformRows: true });
    m.learnThrough(9e12);
    HorseMind.runInSandbox(view(m), () => {
      const before = HorseMind.currentScope();
      HorseMind.setDecisionScope('omaha:short', 'plo5', 'cash');
      try {
        expect(HorseMind.openerResponseOf(BTN)?.inPosition.opp).toBeGreaterThan(5);
        expect(HorseMind.omahaReraiseResponseOf(BB)?.threeBetFacesFourBet.opp).toBeGreaterThan(5);
        expect(HorseMind.openerResponseOf(SB)).toBeNull();
      } finally {
        HorseMind.setDecisionScope(before);
      }
    });
  });

  it('a memory built without the platform rows carries neither (and the output says so)', () => {
    const m = new AsOfOpponentMemory(HANDS);
    m.learnThrough(9e12);
    expect(view(m).pooledOpenerResponse).toBeUndefined();
    expect(view(m).pooledReraiseResponse).toBeUndefined();
  });
});
