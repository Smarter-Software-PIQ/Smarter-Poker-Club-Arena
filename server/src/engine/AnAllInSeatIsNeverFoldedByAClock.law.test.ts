/**
 * AN ALL-IN SEAT IS NEVER FOLDED BY A CLOCK (2026-12-31, from PR #4514).
 *
 * Every chip an all-in player owns is already in the middle, so there is no
 * fold left for it to make: its hand is live to showdown (table stakes). The
 * discard clock did not know that. One player all in against two who still
 * hold chips is an ordinary hand, not a runout, so the Crazy Pineapple discard
 * round opens for all three; the all-in player who let the clock run out was
 * folded, and calculatePots pays a folded player nothing.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const worker = vi.hoisted(() => ({ decideDiscard: vi.fn() }));
vi.mock('./horseDecision/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./horseDecision/index.js')>()),
  getLiveHorseDecisionWorker: () => worker,
}));
vi.mock('../services/errorReporter.js', () => ({ reportError: vi.fn() }));

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HAND_COMPLETION } from '../config/handCompletionSpec.js';
import type { ActionType, HandConfig, HandEvent, SeatPlayer } from '../types.js';
import { HandController } from './HandController.js';
import { ServerTableEngine } from './ServerTableEngine.js';
import { MISSED_ALL_IN_DISCARD_WAIT_MS } from './ServerTableEngineRunout.js';

type Seat = SeatPlayer;

function table(gameVariant: string, stacks: number[]) {
  const players = stacks.map(
    (stack, i) =>
      ({
        seat: i + 1,
        user_id: `u${i + 1}`,
        username: `P${i + 1}`,
        stack,
        bet: 0,
        totalInvested: 0,
        cards: [],
        is_folded: false,
        is_all_in: false,
        is_sitting_out: false,
      }) as SeatPlayer
  );
  const events: HandEvent[] = [];
  const hc = new HandController(
    {
      tableId: 'all-in-clock',
      handNumber: 1,
      gameVariant,
      smallBlind: 1,
      bigBlind: 2,
      rakeConfig: { percent: 0, cap: 0, noFlopNoDrop: true },
    } as unknown as HandConfig,
    players,
    1
  );
  hc.onEvent((e) => events.push(e));
  hc.start();
  return { hc, events };
}

const seatOf = (hc: HandController, seat: number): Seat =>
  hc.getState().players.find((p) => p.seat === seat)!;

function engineOver(hc: HandController) {
  const engine = new ServerTableEngine('eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee') as any;
  engine.running = true;
  engine.handCount = 1;
  engine.handController = hc;
  engine.tableInfo = { action_time_seconds: 15 };
  engine.seatedPlayers = [1, 2, 3].map((n) => ({ seat_number: n, user_id: `u${n}` }));
  engine.lifecycleCanMutate = () => true;
  engine.getEngineLeaseAuthority = () => null;
  engine.activeHandVariant = () => 'pineapple';
  engine.broadcastCurrentState = vi.fn(async () => undefined);
  return engine;
}

/** The short stack shoves (or calls all in) before the flop and everybody else calls. */
function shoveAndTwoCallers(gameVariant = 'pineapple', stacks = [20, 200, 200]) {
  const t = table(gameVariant, stacks);
  for (let guard = 0; guard < 12 && t.hc.getState().stage === 'preflop'; guard += 1) {
    const s = t.hc.getState();
    const seat = s.currentPlayerSeat;
    const me = seatOf(t.hc, seat);
    const owed = s.currentBet - me.bet;
    const action: ActionType = seat === 1 ? 'all_in' : owed > 0 ? 'call' : 'check';
    expect(t.hc.performAction(seat, action)).toBe(true);
  }
  return t;
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('the discard clock and a player who is all in', () => {
  it('opens the round for the all-in seat beside two who can still bet', () => {
    const { hc } = shoveAndTwoCallers();
    expect(hc.getState().stage).toBe('pineapple_discard');
    expect(seatOf(hc, 1).is_all_in).toBe(true);
    expect(hc.owesPineappleDiscard(1)).toBe(true);
  });

  it('a missed discard throws one card away and leaves the hand live', () => {
    const { hc, events } = shoveAndTwoCallers();
    expect(hc.foldForMissedDiscard(1), 'nothing was folded').toBe(false);
    const me = seatOf(hc, 1);
    expect(me.is_folded).toBe(false);
    expect(me.cards, 'three cards would be an illegal extra card at showdown').toHaveLength(2);
    expect(hc.owesPineappleDiscard(1)).toBe(false);
    const mine = events.filter((e) => e.type === 'PLAYER_ACTION' && e.seat === 1);
    expect(mine.at(-1)).toMatchObject({ action: 'discard' });
    expect(mine.some((e) => (e as { action: string }).action === 'fold')).toBe(false);
  });

  it('a player with chips behind is still folded for the same miss', () => {
    const { hc } = shoveAndTwoCallers();
    expect(hc.foldForMissedDiscard(2)).toBe(true);
    expect(seatOf(hc, 2).is_folded).toBe(true);
  });

  it('wins the pot it was all in for when everybody else misses', () => {
    const { hc, events } = shoveAndTwoCallers();
    hc.foldForMissedDiscard(1);
    hc.foldForMissedDiscard(2);
    hc.foldForMissedDiscard(3);
    expect(events.some((e) => e.type === 'HAND_COMPLETE')).toBe(true);
    expect(seatOf(hc, 1).stack).toBe(60);
    expect(hc.getState().players.reduce((n, p) => n + p.stack, 0)).toBe(420);
  });

  it('is in the main pot at showdown after missing the clock', () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 31, 18, 0, 0) });
    const { hc, events } = shoveAndTwoCallers();
    hc.foldForMissedDiscard(1);
    hc.performDiscard(2, 0);
    hc.performDiscard(3, 0);
    vi.advanceTimersByTime(HAND_COMPLETION.DISCARD_SETTLE_MS);
    for (let guard = 0; guard < 12; guard += 1) {
      if (events.some((e) => e.type === 'HAND_COMPLETE')) break;
      expect(hc.performAction(hc.getState().currentPlayerSeat, 'check')).toBe(true);
    }
    const shown = events.find((e) => e.type === 'SHOWDOWN') as unknown as {
      results?: { seat: number }[];
    };
    expect(JSON.stringify(shown), 'the all-in hand is compared').toContain('"seat":1');
    expect(hc.getState().players.reduce((n, p) => n + p.stack, 0)).toBe(420);
  });
});

describe('the discard clock running out at a live table', () => {
  const FROZEN = Date.UTC(2026, 11, 31, 18, 0, 0);

  it('throws the card the live worker chose for the all-in seat', async () => {
    vi.useFakeTimers({ now: FROZEN });
    worker.decideDiscard.mockImplementation(async (s: { generation: number; fence: string }) => ({
      type: 'DISCARD_RESULT',
      requestId: 1,
      generation: s.generation,
      fence: s.fence,
      cardIndex: 0,
      computeMs: 1,
      governorScale: 1,
    }));
    const { hc } = shoveAndTwoCallers();
    const engine = engineOver(hc);
    const held = seatOf(hc, 1).cards;
    engine.handlePineappleDiscard({ type: 'PINEAPPLE_DISCARD_REQUIRED', seats: [1] });
    await vi.advanceTimersByTimeAsync(15_001);
    expect(seatOf(hc, 1).is_folded).toBe(false);
    expect(seatOf(hc, 1).cards).toEqual([held[1], held[2]]);
    engine.clearLooseHandTimers();
  });

  it('waits a bounded time for a worker that never answers, then keeps the hand live', async () => {
    vi.useFakeTimers({ now: FROZEN });
    worker.decideDiscard.mockImplementation(() => new Promise(() => {}));
    const { hc } = shoveAndTwoCallers();
    const engine = engineOver(hc);
    const held = seatOf(hc, 1).cards;
    engine.handlePineappleDiscard({ type: 'PINEAPPLE_DISCARD_REQUIRED', seats: [1] });
    await vi.advanceTimersByTimeAsync(15_001);
    expect(hc.owesPineappleDiscard(1), 'still waiting for the choice').toBe(true);
    await vi.advanceTimersByTimeAsync(MISSED_ALL_IN_DISCARD_WAIT_MS + 1);
    expect(seatOf(hc, 1).is_folded).toBe(false);
    expect(seatOf(hc, 1).cards).toEqual([held[0], held[1]]);
    engine.clearLooseHandTimers();
  });
});

describe('every other door that folds a seat', () => {
  it.each(['nlh', 'plo4', 'plo8', 'flh', 'short_deck', 'pineapple'])(
    'refuses an all-in seat on %s, whatever the turn pointer says',
    (variant) => {
      const { hc } = table(variant, [200, 200, 200]);
      const live = (hc as unknown as { state: { currentPlayerSeat: number; players: Seat[] } })
        .state;
      live.players[0].is_all_in = true;
      live.currentPlayerSeat = 1;
      expect(hc.performAction(1, 'fold', undefined, 'forced')).toBe(false);
      expect(hc.performAction(1, 'check', undefined, 'forced')).toBe(false);
      expect(seatOf(hc, 1).is_folded).toBe(false);
    }
  );

  it('lives in HandController, in the two places that refuse an all-in seat', () => {
    // The live hand only: horse planners and benchmarks fold copies of a hand.
    const root = fileURLToPath(new URL('..', import.meta.url));
    const folds = readdirSync(root, { recursive: true, encoding: 'utf8' })
      .filter((f) =>
        /^(engine\/(HandController|ServerTableEngine\w*|DisconnectEngine|PreActionEngine)|lightning\/.*)\.ts$/.test(
          f
        )
      )
      .filter((f) => !/\.test\.ts$/.test(f))
      .flatMap((f) => {
        const writes = readFileSync(join(root, f), 'utf8').match(/\.is_folded\s*=\s*true\b/g);
        return writes ? [`${f}: ${writes.length}`] : [];
      });
    expect(folds).toEqual(['engine/HandController.ts: 2']);
  });
});
