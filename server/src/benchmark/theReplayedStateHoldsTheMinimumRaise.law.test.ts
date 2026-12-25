/**
 * LAW (PLO lead-26 worker replay35, 2026-12-25): THE REPLAYED STATE HOLDS THE MINIMUM RAISE THE LIVE DECISION READ.
 *
 * WHAT BROKE. Every live decision is handed the controller's `minRaise` (ServerTableEngineTurns and the Lightning hand
 * host: `minRaise: state.minRaise`), and the brain lifts a small bet to it (HorseLogic.legalizeInner: the least bet is
 * `gs.minRaise`). The stored node keeps the actor's `minRaiseTo` and not `minRaise`, and the replayed state had none:
 * a bet sized under the big blind was not lifted, failed the amount check and came back a check. Cash pots are rarely
 * that small; a limped tournament pot is two or three big blinds. PLO tournaments Dec 21-25: the value bets replayed
 * as checks (docs/horse-root-causes.d/the-replayed-state-had-no-minimum-raise.md).
 *
 *   A  on hands played through the real HandController (NLH, PLO4, PLO5, PLO6; raises, re-raises, short all-ins), at
 *      every action whose stored node offers a sized wager, the minimum raise rebuilt from the STORED node alone is the
 *      controller's own `minRaise` at that moment; a rebuilt `lastRaise` is the controller's own, and where none is
 *      rebuilt the controller's is no larger than the big blind (every reader takes the big blind there);
 *   B  nothing is invented: no sized wager offered, or fixed limit, gives no figure; the replay job hands the figure to
 *      the brain on every decision whose node offers a sized wager.
 * The old code fails A and B (the replayed state carried no `minRaise`).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HandController } from '../engine/HandController.js';
import { HorseLogic } from '../engine/HorseLogic.js';
import { HorseMind } from '../engine/HorseMind.js';
import {
  stateAt,
  type ComplaintAction,
  type ExtractedHand,
} from '../engine/HorseComplaintReplay.js';
import type { GameState, GameVariant, HandConfig, HandEvent, SeatPlayer } from '../types.js';
import { AsOfOpponentMemory } from './ReplayOpponentMemory.js';
import { AsOfBetRead, replayJob } from './MemoryOnRealNodeReplay.js';
import { liveMinimumRaise, withLiveChipState } from './ReplayLiveDecisionInputs.js';

const GAMES: GameVariant[] = ['nlh', 'plo4', 'plo5', 'plo6'];
const T = Date.parse('2026-12-25T12:00:00Z');

/** One hand through the real engine: the stored hand and, per action, the controller's own figures before it. */
function play(seed: number) {
  let r = Math.imul(seed + 7, 2_654_435_761) >>> 0;
  const rnd = () => {
    r = (Math.imul(r, 1_103_515_245) + 12_345) >>> 0;
    return ((r >>> 8) & 0xffff) / 65_536;
  };
  const variant = GAMES[seed % GAMES.length]!;
  const seats = 2 + (seed % 5);
  const tournament = seed % 3 === 0;
  const bb = tournament ? 20 : 2;
  const players = Array.from(
    { length: seats },
    (_, i) =>
      ({
        seat: i + 1,
        user_id: `p${i + 1}`,
        username: `P${i + 1}`,
        stack: bb * (5 + Math.floor(rnd() * 120)),
        bet: 0,
        totalInvested: 0,
        cards: [],
        is_folded: false,
        is_all_in: false,
        is_sitting_out: false,
      }) as SeatPlayer
  );
  const hc = new HandController(
    {
      tableId: 't-min-raise',
      handNumber: seed + 1,
      gameVariant: variant,
      smallBlind: bb / 2,
      bigBlind: bb,
      isTournament: tournament,
      rakeConfig: { percent: 0, cap: 0, noFlopNoDrop: true },
    } as HandConfig,
    players,
    seats
  );
  const actions: ComplaintAction[] = [];
  let over = false;
  hc.onEvent((e: HandEvent) => {
    if (e.type === 'HAND_COMPLETE' || e.type === 'ALL_IN_RUNOUT') over = true;
    if (e.type === 'PLAYER_ACTION')
      actions.push({
        ord: actions.length + 1,
        seat: e.seat,
        stage: String(e.stage),
        action: e.action,
        amount: e.amount,
        userId: `p${e.seat}`,
        origin: 'horse_policy',
        publicNode: JSON.parse(JSON.stringify(e.publicNode)),
        timestamp: T + actions.length,
      } as ComplaintAction);
  });
  hc.start();
  const state = () => (hc as unknown as { state: GameState }).state;
  const cards: Record<string, unknown> = {};
  for (const p of state().players) cards[p.user_id] = p.cards.map((c) => ({ ...c }));
  const before: Array<{ minRaise: number; lastRaise: number }> = [];
  for (let n = 0; n < 200 && !over; n++) {
    const st = state();
    const me = st.players.find((p) => p.seat === st.currentPlayerSeat)!;
    before.push({ minRaise: st.minRaise, lastRaise: st.lastRaise });
    const owes = st.currentBet > me.bet + 0.005;
    const rights = hc.getAuthoritativeActionState(me.user_id)!;
    const roll = rnd();
    let done = false;
    if (roll < 0.15 && owes) done = hc.performAction(me.seat, 'fold');
    else if (roll > 0.55 && rights.minRaiseTo !== null && rights.maxRaiseTo !== null) {
      const span = rights.maxRaiseTo - rights.minRaiseTo;
      const to = Math.floor(rights.minRaiseTo + rnd() * rnd() * span);
      done = hc.performAction(me.seat, rights.legalActions.includes('bet') ? 'bet' : 'raise', to);
    } else if (roll > 0.5 && rights.legalActions.includes('all_in'))
      done = hc.performAction(me.seat, 'all_in');
    if (!done && !hc.performAction(me.seat, owes ? 'call' : 'check'))
      throw new Error(`seed ${seed}: refused`);
  }
  const hand: ExtractedHand = {
    handId: `00000000-0000-4000-8000-${String(seed).padStart(12, '0')}`,
    variant,
    bigBlind: bb,
    smallBlind: bb / 2,
    players: players.map((p) => ({ seat: p.seat, userId: p.user_id, isHorse: true })),
    horseHoleCards: cards as ExtractedHand['horseHoleCards'],
    actions,
  };
  return { hand, actions, before, bb };
}

describe('LAW: the replayed state holds the minimum raise the live decision read', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    HorseMind.reset();
  });

  it("A: the minimum raise rebuilt from the stored node is the controller's own, at every action that offers a wager", () => {
    let compared = 0;
    let aboveTheBigBlind = 0;
    const games = new Set<string>();
    for (let seed = 0; seed < 80; seed++) {
      const p = play(seed);
      p.actions.forEach((node, i) => {
        const pn = node.publicNode!;
        if (pn.minRaiseTo === null) return;
        const gs = withLiveChipState(stateAt(p.hand, node)).gs as unknown as {
          minRaise?: number;
          lastRaise?: number;
        };
        const live = p.before[i]!;
        expect(gs.minRaise, `seed ${seed} ord ${node.ord}`).toBeCloseTo(live.minRaise, 6);
        if (gs.lastRaise !== undefined) {
          expect(gs.lastRaise, `seed ${seed} ord ${node.ord}`).toBeCloseTo(live.lastRaise, 6);
          aboveTheBigBlind++;
        } else expect(live.lastRaise).toBeLessThanOrEqual(p.bb + 0.005);
        compared++;
        games.add(p.hand.variant);
      });
    }
    expect(compared).toBeGreaterThan(500);
    expect(aboveTheBigBlind).toBeGreaterThan(100);
    expect([...games].sort()).toEqual(['nlh', 'plo4', 'plo5', 'plo6']);
  });

  it('B: nothing is invented, and the replay job hands the figure to the brain', () => {
    expect(
      liveMinimumRaise({ minRaiseTo: null, legalActions: ['fold', 'call'], currentBet: 4 })
    ).toEqual({});
    expect(
      liveMinimumRaise({
        bettingStructure: 'fixed_limit',
        minRaiseTo: 8,
        legalActions: ['fold', 'call', 'raise'],
        currentBet: 4,
      })
    ).toEqual({});
    // a bet: the least bet itself; a raise: the level plus the increment; the last raise only above the big blind
    expect(
      liveMinimumRaise({
        minRaiseTo: 20,
        legalActions: ['check', 'bet'],
        currentBet: 0,
        bigBlind: 20,
      })
    ).toEqual({ minRaise: 20 });
    expect(
      liveMinimumRaise({
        minRaiseTo: 140,
        legalActions: ['fold', 'call', 'raise'],
        currentBet: 80,
        bigBlind: 20,
      })
    ).toEqual({ minRaise: 60, lastRaise: 60 });
    const p = (() => {
      for (let seed = 0; seed < 80; seed++) {
        const q = play(seed);
        const i = q.actions.findIndex(
          (a) => a.publicNode!.minRaiseTo !== null && a.stage !== 'preflop'
        );
        if (i >= 0) return { ...q, i };
      }
      throw new Error('no postflop action with a sized wager');
    })();
    const node = p.actions[p.i]!;
    const seen: Array<number | undefined> = [];
    const real = HorseLogic.decide.bind(HorseLogic);
    vi.spyOn(HorseLogic, 'decide').mockImplementation(((...args: Parameters<typeof real>) => {
      seen.push((args[1] as unknown as { minRaise?: number }).minRaise);
      return real(...args);
    }) as never);
    replayJob(
      {
        hands: [{ hand: p.hand, nodes: [{ seat: node.seat, street: node.stage, ord: node.ord }] }],
      },
      [],
      {
        seeds: [1, 7],
        memory: { history: new AsOfOpponentMemory([]), betRead: new AsOfBetRead([]), hud: null },
        onLine: () => undefined,
      }
    );
    expect(seen.length).toBe(2);
    for (const m of seen) expect(m).toBeCloseTo(p.before[p.i]!.minRaise, 6);
  });
});
