/**
 * LAW: the replay reads what the deciding Horse held (inputs24, 2026-12-21).
 *
 * The live worker decides each Horse decision inside that Horse's own observer view (horseDecision/observerReads.ts):
 * one memory per observer context, gone at every engine boot, started from his own public history window and learning
 * his own context hands after, with the hand in flight observed at the top of the decision. The decision record's `or`
 * (hands of each live opponent the deciding memory held) showed it: live median 4 hands on a person, 6 on a Horse, while
 * the replay's one memory of every people hand held 47 and 323 (exactly equal at 32 of 4,287 decisions). The observer
 * views (ReplayObserverMemory) brought that to 2,569 of 4,287 (person pairs 3,074 of 3,273).
 *   A  a view holds only the observer's own hands in the context (another table's hands, other games, other sizes: no)
 *   B  every engine boot empties the views; a view starts from the last OWN_PUBLIC_HISTORY_WINDOW_HANDS context hands
 *   C  never a hand settled at or after the decision, never the hand being decided
 *   D  the composed decision view: the floor's exploit rows of the seated players only, the hand in flight observed (the
 *      live fast decision's own observation), and the view itself never written (the next node reads it unchanged)
 *   E  the replay's `or` is read by the live worker's own reader (opponentRecordSizesBySeat, one function for both)
 *   F  the replay installs the lifetime-HUD rule providers the worker installs (installOmahaTurn4bHudProviders): without
 *      them every lifetime record a river opening reads was null even with the as-of packet
 *   G  the replay decides with the decision options the published runtime settings set (replayaudit24): without them an
 *      option confined to one game acted in both, and the replay played PLO4 flops and PLO5 rivers no live Horse played
 */
import { describe, expect, it } from 'vitest';
import { HorseMind } from '../engine/HorseMind.js';
import { opponentRecordSizesBySeat } from '../engine/horseDecision/opponentRecordSizes.js';
import { opponentRecordSizesBySeat as workerReader } from '../engine/horseDecision/workerRuntime.js';
import { AsOfOpponentMemory, type HistoryHand } from './ReplayOpponentMemory.js';
import { replayJob, replayRuntimeSettingOpts } from './MemoryOnRealNodeReplay.js';
import {
  OWN_PUBLIC_HISTORY_WINDOW_HANDS,
  ReplayObserverMemory,
  composeObserverDecisionView,
  observerContextKey,
} from './ReplayObserverMemory.js';

const uuid = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
const HORSE = uuid(9001);
const PERSON = uuid(9002);
const OTHER = uuid(9003);
const T1 = uuid(7001);
const T2 = uuid(7002);

/** A settled heads-up preflop hand: `opener` raises, `folder` folds. Public actions only. */
function hand(
  i: number,
  settledAtMs: number,
  opener: string,
  folder: string,
  extra: Partial<HistoryHand> = {}
): HistoryHand {
  // action clocks are real epoch times (a hand with no positive action time is not learned); settlement stays small
  const t = 1_797_000_000_000 + settledAtMs - 5_000;
  return {
    id: uuid(i),
    settledAtMs,
    variant: 'nlh',
    tableId: T1,
    handNumber: 1_000_000 + i,
    tournament: false,
    speed: 'table',
    publicMemoryDomain: { version: 1, speed: 'table', ante: 'none' },
    bigBlind: 2,
    board: [],
    showdown: null,
    dealt: 2,
    players: [
      { seat: 1, userId: opener },
      { seat: 2, userId: folder },
    ],
    actions: [
      {
        seat: 1,
        userId: opener,
        action: 'sb',
        amount: 1,
        stage: 'preflop',
        timestamp: t,
        origin: 'forced',
      },
      {
        seat: 2,
        userId: folder,
        action: 'bb',
        amount: 2,
        stage: 'preflop',
        timestamp: t + 1,
        origin: 'forced',
      },
      {
        seat: 1,
        userId: opener,
        action: 'raise',
        amount: 6,
        stage: 'preflop',
        timestamp: t + 2,
        origin: 'player',
        isFullRaise: true,
      },
      {
        seat: 2,
        userId: folder,
        action: 'fold',
        amount: 0,
        stage: 'preflop',
        timestamp: t + 3,
        origin: 'player',
      },
    ],
    ...extra,
  };
}
const CTX = {
  variant: 'nlh',
  tournament: false,
  dealt: 2,
  publicMemoryDomain: { version: 1, speed: 'table', ante: 'none' },
};
const handsOf = (sandbox: ReturnType<typeof HorseMind.createSandbox>, id: string) =>
  HorseMind.runInSandbox(sandbox, () => HorseMind.getStats(id)?.hands ?? 0);

describe('the replay reads what the deciding Horse held', () => {
  it('A: a view holds only the observer own hands in its context', () => {
    const hands = [
      hand(1, 1_000, HORSE, PERSON),
      hand(2, 2_000, OTHER, PERSON), // the Horse was not dealt in
      hand(3, 3_000, HORSE, PERSON, { variant: 'plo4' }), // another game
      hand(4, 4_000, HORSE, PERSON, { dealt: 6 }), // another table size
      hand(5, 5_000, PERSON, HORSE, { tableId: T2 }), // another table, same context: counted
    ];
    const memory = new ReplayObserverMemory(hands);
    const view = memory.viewAt(HORSE, CTX, 10_000, null);
    expect(handsOf(view.sandbox, PERSON)).toBe(2);
    expect(handsOf(view.sandbox, OTHER)).toBe(0);
    // the floor memory of the same hands holds every one of them
    const floor = new AsOfOpponentMemory(hands);
    floor.learnThrough(10_000);
    expect(handsOf(floor.sandbox, PERSON)).toBe(5);
    expect(observerContextKey(HORSE, CTX)).not.toBe(
      observerContextKey(HORSE, { ...CTX, dealt: 6 })
    );
  });

  it('B: every boot empties the views; a view starts from its own public history window', () => {
    const many = Array.from({ length: OWN_PUBLIC_HISTORY_WINDOW_HANDS + 20 }, (_, i) =>
      hand(100 + i, 1_000 + i * 1_000, HORSE, PERSON)
    );
    const boot = 200_000;
    const after = [hand(400, boot + 5_000, HORSE, PERSON), hand(401, boot + 6_000, HORSE, PERSON)];
    const memory = new ReplayObserverMemory([...many, ...after], { boots: [boot] });
    // before the boot: no boot given before it, so the view starts at the first hand and holds everything
    expect(handsOf(memory.viewAt(HORSE, CTX, 150_000, null).sandbox, PERSON)).toBe(84);
    // after the boot: created at his first hand after it, preloaded with the last window hands before that
    const v = memory.viewAt(HORSE, CTX, boot + 10_000, null);
    expect(handsOf(v.sandbox, PERSON)).toBe(OWN_PUBLIC_HISTORY_WINDOW_HANDS + 2);
    expect(memory.rebuilds).toBe(1);
  });

  it('C: never a hand settled at or after the decision, never the hand being decided', () => {
    const hands = [
      hand(1, 1_000, HORSE, PERSON),
      hand(2, 2_000, HORSE, PERSON),
      hand(3, 3_000, HORSE, PERSON),
    ];
    const memory = new ReplayObserverMemory(hands);
    expect(handsOf(memory.viewAt(HORSE, CTX, 2_000, null).sandbox, PERSON)).toBe(1);
    expect(handsOf(memory.viewAt(HORSE, CTX, 3_500, uuid(3)).sandbox, PERSON)).toBe(2);
  });

  it('D + E: the decision view lays the floor rows of the seated players and observes the hand in flight', () => {
    const hands = [hand(1, 1_000, HORSE, PERSON), hand(2, 2_000, OTHER, PERSON)];
    const memory = new ReplayObserverMemory(hands);
    const view = memory.viewAt(HORSE, CTX, 5_000, null).sandbox;
    const floor = new AsOfOpponentMemory(hands);
    floor.learnThrough(5_000);
    floor.sandbox.exploit.set(`nlh:cash:hu|${PERSON}`, { marker: 1 } as never);
    floor.sandbox.exploit.set(`nlh:cash:hu|${OTHER}`, { marker: 2 } as never);
    const players = [
      { user_id: HORSE, seat: 1 },
      { user_id: PERSON, seat: 2 },
    ];
    const inFlight = [
      {
        seat: 1,
        userId: HORSE,
        action: 'sb',
        amount: 1,
        stage: 'preflop',
        timestamp: 1_797_000_009_000,
      },
      {
        seat: 2,
        userId: PERSON,
        action: 'bb',
        amount: 2,
        stage: 'preflop',
        timestamp: 1_797_000_009_001,
      },
      {
        seat: 1,
        userId: HORSE,
        action: 'call',
        amount: 1,
        stage: 'preflop',
        timestamp: 1_797_000_009_002,
      },
      {
        seat: 2,
        userId: PERSON,
        action: 'raise',
        amount: 6,
        stage: 'preflop',
        timestamp: 1_797_000_009_003,
      },
    ];
    const composed = composeObserverDecisionView(view, floor.sandbox, {
      seatedIds: [HORSE, PERSON],
      variant: 'nlh',
      dealt: 2,
      actionHistory: inFlight,
      players,
      bigBlind: 2,
    });
    expect(composed.exploit.get(`nlh:cash:hu|${PERSON}`)).toEqual({ marker: 1 });
    expect(composed.exploit.has(`nlh:cash:hu|${OTHER}`)).toBe(false);
    // the hand in flight counts in the composed view, never in the view the next node reads
    const request = { player: { user_id: HORSE }, gameState: { players } };
    const read = HorseMind.runInSandbox(composed, () => opponentRecordSizesBySeat(request));
    expect(read).toEqual([[2, 2]]);
    expect(HorseMind.runInSandbox(view, () => opponentRecordSizesBySeat(request))).toEqual([
      [2, 1],
    ]);
    // one reader: the worker's `or` and the replay's are the same function
    expect(workerReader).toBe(opponentRecordSizesBySeat);
  });

  it('F: the replay installs the lifetime-HUD rule providers the worker installs', () => {
    HorseMind.setOmahaLifetimeStreetRecordProvider(null);
    expect(HorseMind.omahaLifetimeStreetRecordProviderIsSet()).toBe(false);
    replayJob({ hands: [] }, [], {
      seeds: [1],
      memory: { history: null, betRead: null, allowMemoryOff: true },
      onLine: () => undefined,
    });
    expect(HorseMind.omahaLifetimeStreetRecordProviderIsSet()).toBe(true);
    HorseMind.setOmahaLifetimeStreetRecordProvider(null);
  });

  it('G: the published settings confine an option to its game, and the output says which settings it ran with', () => {
    const values = {
      'horse.omahaGameScope.omahaFlopRaiseIsPriced': 5,
      'horse.omahaGameScope.omahaRiverBetPriorReadsHisFrequency': 4,
      'horse.omahaGameScope.omahaFlopPressureCapIsPriced': 0,
      'horse.vpipFloorTenHandWindowGame.plo5': 1,
    };
    expect(replayRuntimeSettingOpts(values)).toEqual({
      omahaOptionGameScope: {
        omahaFlopRaiseIsPriced: 5,
        omahaRiverBetPriorReadsHisFrequency: 4,
      },
      vpipFloorLimpOnlyTenHandWindowGames: ['plo5'],
    });
    expect(replayRuntimeSettingOpts(null)).toEqual({});
    const run = (runtimeSettings: Record<string, number> | null) =>
      replayJob({ hands: [] }, [], {
        seeds: [1],
        memory: { history: null, betRead: null, allowMemoryOff: true },
        onLine: () => undefined,
        runtimeSettings,
      }).meta;
    expect(run(values).runtimeSettings).toBe('published');
    expect(run(null)).toMatchObject({ runtimeSettings: 'compiled', memoryArm: 'off' });
  });
});
