import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 11, 11, 18, 0, 0));
});
import { createHash } from 'node:crypto';
import { HandController } from './HandController.js';
import { horseTournamentProvenanceMatchesSnapshot } from './HorseTournamentContextProvenance.js';
import {
  horseObserverReadContextFromRequest,
  horseObserverReadContextKey,
} from './HorseObserverReadContext.js';
import { setTournamentBreakKeepsMemoryForTest } from './horseDecision/tournamentBreakMemorySwitch.js';
import type {
  FastHorseDecisionResult,
  LiveHorseDecisionSnapshot,
} from './horseDecision/protocol.js';
import * as tournamentContext from '../services/TournamentBrainContext.js';
import { HorseDecisionWorkerRuntime } from './horseDecision/workerRuntime.js';

const { loadTournamentBlinds, loadSeatedPlayers } = vi.hoisted(() => ({
  loadTournamentBlinds: vi.fn(),
  loadSeatedPlayers: vi.fn(),
}));
const { decideFast } = vi.hoisted(() => ({
  decideFast: vi.fn(
    (_snapshot: LiveHorseDecisionSnapshot, signal: AbortSignal) =>
      new Promise<FastHorseDecisionResult>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('fixture turn retired')), {
          once: true,
        });
      })
  ),
}));
vi.mock('./horseDecision/index.js', async (original) => ({
  ...(await original<typeof import('./horseDecision/index.js')>()),
  getLiveHorseDecisionWorker: () => ({ decideFast }),
}));
vi.mock('../services/supabase/client.js', () => ({
  supabase: {
    from: () => {
      throw new Error('Unexpected database write');
    },
    rpc: () => {
      throw new Error('Unexpected database RPC');
    },
  },
  maintenanceSupabase: {},
}));
vi.mock('../services/supabase.js', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  loadTournamentBlinds,
  loadSeatedPlayers,
}));
vi.mock('../services/errorReporter.js', () => ({ reportError: vi.fn() }));
import { ServerTableEngine } from './ServerTableEngine.js';
import { F06HandPermit } from '../services/F06HandPermit.js';
import { MaintenanceBreak } from '../maintenance/MaintenanceBreak.js';
import { GameServer } from '../GameServer.js';

const engines: any[] = [];
/** The event loop turns between two captures, as it does between two turns (tournamentHorseTurnLane.ts). */
const nextPass = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
afterEach(async () => {
  await nextPass();
  for (const engine of engines.splice(0)) {
    engine.cancelHorseDecisionWork();
    engine.running = false;
    (ServerTableEngine as any).releaseCurrentEngine(engine.tableId, engine);
    engine.preciseTimer.dispose();
    engine.engineTelemetry.dispose();
  }
  loadTournamentBlinds.mockReset();
  loadSeatedPlayers.mockReset();
  decideFast.mockClear();
  vi.restoreAllMocks();
});

const levelOne = { small_blind: 10, big_blind: 20, ante: 2 };
const levelTwo = { small_blind: 20, big_blind: 40, ante: 4 };

function fixture(count = 3, tableId = 'tournament-level-snapshot') {
  const engine = new ServerTableEngine(tableId) as any;
  engines.push(engine);
  expect(engine.claimProcessOwnership()).toBe(true);
  engine.running = true;
  engine.tableInfo = {
    id: engine.tableId,
    game_variant: 'nlh',
    game_type: 'tournament',
    tournament_id: 'tournament-level-boundary',
    max_players: 6,
    ...levelOne,
    ante_enabled: false,
  };
  const seats = Array.from({ length: count }, (_, index) => index + 1).map((seat) => ({
    seat_number: seat,
    user_id: 'u' + seat,
    username: 'Player ' + seat,
    occupancy_id: 'occupancy-' + seat,
    stack: 1000,
    seat_id: '00000000-0000-4000-8000-00000000000' + seat,
    seat_joined_at: '2026-09-10T00:00:00.123456Z',
  }));
  engine.seatedPlayers = seats;
  // The sequence consumes a number even when a prepared hand never starts.
  let nextHandNumber = 100;
  engine.takePreparedHandNumber = () => nextHandNumber++;
  engine.bombPotSchedPersistedJson = 'null';
  engine.eventShadowEnabled = false;
  engine.hub = { emitEvent: vi.fn() };
  // Cash rake is outside this tournament blind-boundary rehearsal.
  engine.refreshRakeConfig = async () => {};
  loadSeatedPlayers.mockResolvedValue(seats);
  loadTournamentBlinds.mockResolvedValue({ ...engine.tableInfo });
  // Run the real deal through configuration and HandController creation.
  // Stop at the first unrelated time-bank read, before settlement or transport.
  const prepared = new Error('hand controller prepared');
  engine.fetchTimeBankExtras = async () => {
    throw prepared;
  };
  async function deal(): Promise<HandController> {
    await expect(engine.dealHand(seats)).rejects.toBe(prepared);
    expect(engine.handController).not.toBeNull();
    return engine.handController;
  }
  return { engine, seats, deal };
}

function cachedTournamentContext(
  tournamentId: string,
  changed = '',
  clock?: { structure: unknown[]; currentLevel: number; bigBlindAnte?: boolean }
) {
  const now = Date.now();
  // Synthetic source rows exercise the real context derivation and scheduler.
  // This is not a live database read or an atomic database-snapshot proof.
  const context = tournamentContext.deriveContext(
    {
      format_contract: 'mtt-v1',
      effective_max_players: 100,
      tournament_type: 'MTT',
      status: 'RUNNING',
      game_type: 'NLH',
      variant: 'freezeout',
      max_players: 100,
      table_size: 6,
      payout_structure: [{ place: 1, percentage: 100 }],
      prize_pool: 100,
      bounty_pool: 0,
      is_pko: false,
      is_bounty: false,
      is_mystery_bounty: false,
      blind_structure: clock?.structure ?? [
        {
          level: 1,
          smallBlind: changed === 'blinds' || changed === 'small_blind' ? 20 : 10,
          bigBlind: changed === 'blinds' ? 40 : 20,
          ante: changed === 'blinds' || changed === 'ante' ? 4 : 2,
          durationMinutes: 10,
        },
      ],
      current_level: clock?.currentLevel ?? 0,
      level_started_at: new Date(now - 60_000).toISOString(),
      started_at: new Date(now - 120_000).toISOString(),
      late_reg_mins: 0,
      late_reg_levels: 0,
      is_reentry: false,
      max_reentries: 0,
      is_rebuy: false,
      rebuy_levels: 0,
      max_rebuys: 0,
      add_on_available: false,
      addon_period_triggered: false,
      prize_pool_finalized: false,
      on_break: false,
      accelerated_mtt: false,
      big_blind_ante: clock?.bigBlindAnte ?? changed === 'ante_type',
      authorized_to_register: false,
    },
    3,
    3,
    3000,
    [1000, 1000, 1000],
    [],
    [],
    0,
    {},
    now
  );
  expect(context.contextStatus).toBe('complete');
  const cached: tournamentContext.TournamentBrainContextSnapshot = {
    context,
    status: 'complete',
    issues: [],
    ageMs: 0,
    contextProvenance: {
      version: 1,
      readAtMs: now,
      status: 'complete',
      issues: [],
      ageMs: 0,
      source: {
        version: 1,
        tournamentId: tournamentId,
        cacheId: 'aaaaaaaa-0000-4000-8000-000000000001',
        generation: 1,
        readStartedAtMs: now - 10,
        readCompletedAtMs: now,
        contextDigest: createHash('sha256').update(JSON.stringify(context)).digest('hex'),
        contextStatus: 'complete',
        contextIssues: [],
      },
    },
  };
  return cached;
}

describe('tournament levels belong to the hand that was created with them', () => {
  it('publishes dealt blind amounts on resync and observer snapshots, not next-level metadata', async () => {
    const { engine, deal } = fixture();
    await deal();
    // The fixture stops before transport and rolls back the published counter.
    // Restore its allocated identity to exercise the real publication methods.
    engine.handCount = 100;
    const handNumber = engine.handCount;
    loadTournamentBlinds.mockResolvedValue({ ...engine.tableInfo, ...levelTwo });
    await engine.refreshBlinds();
    expect(engine.tableInfo).toMatchObject(levelTwo);
    const expected = {
      table_id: engine.tableId,
      hand_number: handNumber,
      small_blind: 10,
      big_blind: 20,
    };
    expect(engine.getTableState('u1')?.hand_blinds).toEqual(expected);
    expect(engine.getObserverState()?.hand_blinds).toEqual(expected);
    engine.hub.publish = vi.fn();
    await engine.broadcastCurrentState();
    const publicPayload = engine.hub.publish.mock.calls
      .find((args: any[]) => args.some((arg: any) => arg?.hand_blinds))
      ?.find((arg: any) => arg?.hand_blinds);
    expect(publicPayload?.hand_blinds).toEqual(expected);
    engine.handCount = 101;
    expect(engine.getTableState('u1')?.hand_blinds).toBeNull();
    expect(engine.getObserverState()?.hand_blinds).toBeNull();
    engine.hub.publish.mockClear();
    await engine.broadcastCurrentState();
    expect(engine.hub.publish.mock.calls[0][1].hand_blinds).toBeNull();
    loadTournamentBlinds.mockResolvedValue({ ...engine.tableInfo, ...levelTwo });
    await deal();
    engine.handCount = engine.handController.getHandNumber();
    expect(engine.getTableState('u1')?.hand_blinds).toEqual({
      table_id: engine.tableId,
      hand_number: engine.handCount,
      small_blind: 20,
      big_blind: 40,
    });
  });

  it('retains dealt blinds through real hand recovery and serialized reconnect', async () => {
    const { engine, deal } = fixture();
    const first = await deal();
    engine.handCount = first.getHandNumber();
    first.start();
    const encoded = first.serializeRecoveryState();
    Object.assign(engine.tableInfo, levelTwo);
    engine.handController = HandController.fromRecoveryState(
      encoded,
      engine.tableId,
      engine.handCount
    );
    const reconnect = JSON.parse(JSON.stringify(engine.getTableState('u1')));
    expect(reconnect.hand_blinds).toEqual({
      table_id: engine.tableId,
      hand_number: engine.handCount,
      small_blind: 10,
      big_blind: 20,
    });
    expect(engine.handController.getBlindSnapshot()).toMatchObject({
      smallBlind: 10,
      bigBlind: 20,
    });
    expect(reconnect.pot).toBe(36);
  });

  it.each([
    { smallBlind: 10, bigBlind: 0 },
    { smallBlind: -1, bigBlind: 20 },
    { smallBlind: 40, bigBlind: 20 },
    { smallBlind: 10, bigBlind: Infinity },
  ])(
    'explicitly rejects invalid dealt stakes instead of advertising legacy support: %j',
    async (blinds) => {
      const { engine, deal } = fixture();
      const hand = await deal();
      engine.handCount = hand.getHandNumber();
      vi.spyOn(hand, 'getBlindSnapshot').mockReturnValue({
        ...blinds,
        ante: 0,
        bigBlindAnte: false,
      });
      expect(engine.getTableState('u1')?.hand_blinds).toBeNull();
      expect(engine.getObserverState()?.hand_blinds).toBeNull();
      engine.hub.publish = vi.fn();
      await engine.broadcastCurrentState();
      expect(engine.hub.publish.mock.calls[0][1].hand_blinds).toBeNull();
    }
  );

  it.each([false, true])(
    'keeps the Horse request on the dealt level until the next hand (big-blind ante: %s)',
    async (bigBlindAnte) => {
      const { engine, seats, deal } = fixture();
      engine.tableInfo.big_blind_ante_enabled = bigBlindAnte;
      engine.getEngineLeaseAuthority = () => ({ verified: true, generation: 'fixture-lease' });
      const capture = (hand: HandController): LiveHorseDecisionSnapshot => {
        const state = hand.getState();
        const player = state.players.find((p) => p.seat === state.currentPlayerSeat)!;
        const seated = seats.find((p) => p.user_id === player.user_id)!;
        engine.scheduleHorseAction(seated, player.seat, player, state);
        expect(decideFast).toHaveBeenCalledOnce();
        const snapshot = decideFast.mock.calls[0]![0];
        expect(horseTournamentProvenanceMatchesSnapshot(snapshot)).toBe(true);
        expect(snapshot.gameState.tournament?.contextProvenance?.projection).toMatchObject({
          tableId: engine.tableId,
          handNumber: engine.handCount,
          actorId: player.user_id,
          actorSeat: player.seat,
          dealerSeat: state.dealerSeat,
          dealtSeatIds: state.players.map((p) => p.seat),
          gameVariant: 'nlh',
        });
        // The same actor and payload cannot borrow another table's turn fence.
        expect(
          horseTournamentProvenanceMatchesSnapshot({
            ...snapshot,
            fence: snapshot.fence.replace(`${engine.tableId}:`, 'another-table:'),
          })
        ).toBe(false);
        engine.cancelHorseDecisionWork();
        decideFast.mockClear();
        return snapshot;
      };
      const first = await deal();
      first.start();
      loadTournamentBlinds.mockResolvedValue({ ...engine.tableInfo, ...levelTwo });
      await engine.refreshBlinds();
      expect(engine.tableInfo).toMatchObject(levelTwo);
      const old = capture(first);
      expect(old.gameState).toMatchObject({
        bigBlind: 20,
        ante: 2,
        bigBlindAnte,
        minRaiseTo: 40,
        tournament: {
          currentSmallBlind: 10,
          currentBigBlind: 20,
          currentAnte: 2,
          anteType: bigBlindAnte ? 'big_blind' : 'per_player',
          // Ante 2 is authored per player; a BBA fronts all three shares.
          m: { orbitCostChips: 36 },
          contextProvenance: { projection: { smallBlind: 10, bigBlind: 20, ante: 2 } },
        },
      });
      for (let folds = 0; folds < 2; folds++) {
        expect(first.performAction(first.getState().currentPlayerSeat, 'fold')).toBe(true);
      }
      await nextPass();
      const second = await deal();
      second.start();
      expect(capture(second).gameState).toMatchObject({
        bigBlind: 40,
        ante: 4,
        bigBlindAnte,
        minRaiseTo: 80,
        tournament: {
          currentSmallBlind: 20,
          currentBigBlind: 40,
          currentAnte: 4,
          m: { orbitCostChips: 72 },
          contextProvenance: { projection: { smallBlind: 20, bigBlind: 40, ante: 4 } },
        },
      });
    }
  );

  it.each(['blinds', 'small_blind', 'ante', 'ante_type'])(
    'retains a complete cached source when %s differs from the actual dealt hand',
    async (changed) => {
      const { engine, seats, deal } = fixture();
      engine.getEngineLeaseAuthority = () => ({ verified: true, generation: 'fixture-lease' });
      const hand = await deal();
      hand.start();
      const cached = cachedTournamentContext(engine.tableInfo.tournament_id, changed);
      vi.spyOn(tournamentContext, 'getTournamentBrainContextSnapshot').mockReturnValue(cached);
      loadTournamentBlinds.mockResolvedValue({ ...engine.tableInfo, ...levelTwo });
      await engine.refreshBlinds();
      const state = hand.getState();
      const player = state.players.find((p) => p.seat === state.currentPlayerSeat)!;
      engine.scheduleHorseAction(
        seats.find((p) => p.user_id === player.user_id)!,
        player.seat,
        player,
        state
      );
      expect(decideFast).toHaveBeenCalledOnce();
      const request = decideFast.mock.calls[0]![0];
      expect(horseTournamentProvenanceMatchesSnapshot(request)).toBe(true);
      expect(request.gameState).toMatchObject({
        bigBlind: 20,
        ante: 2,
        tournament: {
          contextStatus: 'incomplete',
          contextIssues: ['TOURNAMENT_CONTEXT_INCOMPLETE', 'blind_level_cache_lag'],
          currentSmallBlind: 10,
          currentBigBlind: 20,
          currentAnte: 2,
          m: { orbitCostChips: 36 },
          contextProvenance: {
            status: 'complete',
            issues: [],
            source: cached.contextProvenance.source,
            projection: { smallBlind: 10, bigBlind: 20, ante: 2 },
          },
        },
      });
      expect(cached.status).toBe('complete');
      expect(cached.context?.contextStatus).toBe('complete');
      expect(cached.contextProvenance.source?.contextStatus).toBe('complete');
      expect(cached.context?.currentBigBlind).toBe(changed === 'blinds' ? 40 : 20);
      expect(cached.issues).toEqual([]);
    }
  );

  const levelStructure = [
    { level: 1, smallBlind: 10, bigBlind: 20, ante: 2, durationMinutes: 10 },
    { level: 2, smallBlind: 20, bigBlind: 40, ante: 4, durationMinutes: 10 },
    { level: 3, smallBlind: 40, bigBlind: 80, ante: 8, durationMinutes: 10 },
  ];
  const captureWithCache = async (cached: ReturnType<typeof cachedTournamentContext>) => {
    const { engine, seats, deal } = fixture();
    engine.getEngineLeaseAuthority = () => ({ verified: true, generation: 'fixture-lease' });
    // The hand is dealt at level one; the tournament publishes later levels
    // while it is still being played.
    const hand = await deal();
    hand.start();
    vi.spyOn(tournamentContext, 'getTournamentBrainContextSnapshot').mockReturnValue(cached);
    const state = hand.getState();
    const player = state.players.find((p) => p.seat === state.currentPlayerSeat)!;
    engine.scheduleHorseAction(
      seats.find((p) => p.user_id === player.user_id)!,
      player.seat,
      player,
      state
    );
    expect(decideFast).toHaveBeenCalledOnce();
    return decideFast.mock.calls[0]![0];
  };

  it('describes a hand dealt one level before the published level as complete, with that level due next', async () => {
    const cached = cachedTournamentContext('tournament-level-boundary', '', {
      structure: levelStructure,
      currentLevel: 1,
    });
    expect(cached.context).toMatchObject({
      currentLevel: 1,
      currentBigBlind: 40,
      previousLevel: { level: 0, smallBlind: 10, bigBlind: 20, ante: 2, durationMin: 10 },
    });
    const request = await captureWithCache(cached);
    expect(horseTournamentProvenanceMatchesSnapshot(request)).toBe(true);
    expect(request.gameState).toMatchObject({
      bigBlind: 20,
      ante: 2,
      tournament: {
        contextStatus: 'complete',
        contextIssues: [],
        currentLevel: 0,
        currentSmallBlind: 10,
        currentBigBlind: 20,
        currentAnte: 2,
        anteType: 'per_player',
        // The level the tournament is on now is the next level for this
        // table, and it is already due: the next hand is dealt at it.
        nextSmallBlind: 20,
        nextBigBlind: 40,
        nextAnte: 4,
        nextBlindInMin: 0,
        nextBlindMult: 2,
        levelDurationMin: 10,
        levelElapsedMin: 10,
        m: { orbitCostChips: 36, projectedOrbitCostChips: 72, velocityMPerMinute: 0 },
        contextProvenance: {
          status: 'complete',
          issues: [],
          source: cached.contextProvenance.source,
          projection: { smallBlind: 10, bigBlind: 20, ante: 2 },
        },
      },
    });
    // The worker admits it as a complete Phase 6 tournament snapshot.
    expect(() =>
      (HorseDecisionWorkerRuntime.prototype as any).assertPhase6TournamentSnapshot.call(
        null,
        request
      )
    ).not.toThrow();
  });

  it('keeps blind_level_cache_lag when the hand is not on the level just before the published one', async () => {
    const request = await captureWithCache(
      cachedTournamentContext('tournament-level-boundary', '', {
        structure: levelStructure,
        currentLevel: 2,
      })
    );
    expect(request.gameState.tournament).toMatchObject({
      contextStatus: 'incomplete',
      contextIssues: ['TOURNAMENT_CONTEXT_INCOMPLETE', 'blind_level_cache_lag'],
      currentLevel: 2,
      nextSmallBlind: null,
      nextBigBlind: null,
      nextBlindInMin: null,
      nextBlindMult: 1,
    });
  });

  it('keeps blind_level_cache_lag when the published ante rule differs from the dealt hand', async () => {
    const request = await captureWithCache(
      cachedTournamentContext('tournament-level-boundary', '', {
        structure: levelStructure,
        currentLevel: 1,
        bigBlindAnte: true,
      })
    );
    expect(request.gameState.tournament).toMatchObject({
      contextStatus: 'incomplete',
      contextIssues: ['TOURNAMENT_CONTEXT_INCOMPLETE', 'blind_level_cache_lag'],
    });
  });

  // aTournamentBreakKeepsTheHorsesMemory (seat37, 2026-12-25; law aTournamentBreakNeverEmptiesAHorsesMemory): the
  // event goes on a break while this hand is still played. The engine marks the snapshot only with the option on in
  // the delivered switch; the mark is what lets the observer context be derived, on the main thread and the worker.
  const pausedCache = () => {
    const cached = cachedTournamentContext('tournament-level-boundary');
    const issues = ['TOURNAMENT_CONTEXT_INCOMPLETE', 'level_timing_paused'];
    cached.context!.onBreak = true;
    cached.context!.contextStatus = 'incomplete';
    cached.context!.contextIssues = [...issues];
    cached.status = 'incomplete';
    cached.issues = [...issues];
    cached.contextProvenance.status = 'incomplete';
    cached.contextProvenance.issues = [...issues];
    cached.contextProvenance.source = {
      ...cached.contextProvenance.source!,
      contextStatus: 'incomplete',
      contextIssues: [...issues],
      mttFormatContract: 'mtt-v1',
      contextDigest: createHash('sha256').update(JSON.stringify(cached.context)).digest('hex'),
    };
    return cached;
  };
  // The fixture seats 'u1'..'u3'; an observer context needs account ids, so the captured request is read with them.
  const withAccountIds = (request: LiveHorseDecisionSnapshot): LiveHorseDecisionSnapshot => {
    const copy = structuredClone(request);
    const id = (user: string) => `30000000-0000-4000-8000-00000000000${user.slice(1)}`;
    for (const p of copy.gameState.players) p.user_id = id(p.user_id);
    copy.player.user_id = id(copy.player.user_id);
    copy.gameState.tournament!.contextProvenance!.projection.actorId = copy.player.user_id;
    return copy;
  };
  it('a hand played into a break: option off, no mark and no observer context (as before)', async () => {
    setTournamentBreakKeepsMemoryForTest(false);
    const request = await captureWithCache(pausedCache());
    expect(request.gameState.tournament).toMatchObject({
      contextStatus: 'incomplete',
      contextIssues: ['TOURNAMENT_CONTEXT_INCOMPLETE', 'level_timing_paused'],
      onBreak: true,
    });
    expect(Object.hasOwn(request.gameState.tournament!, 'breakKeepsMemory')).toBe(false);
    expect(horseTournamentProvenanceMatchesSnapshot(request)).toBe(true);
    expect(horseTournamentProvenanceMatchesSnapshot(withAccountIds(request))).toBe(true);
    expect(horseObserverReadContextFromRequest(withAccountIds(request))).toBeNull();
  });
  it('a hand played into a break: option on, the engine marks it and the hand keeps its observer context', async () => {
    setTournamentBreakKeepsMemoryForTest(true);
    try {
      const request = await captureWithCache(pausedCache());
      expect(request.gameState.tournament).toMatchObject({
        contextStatus: 'incomplete',
        contextIssues: ['TOURNAMENT_CONTEXT_INCOMPLETE', 'level_timing_paused'],
        onBreak: true,
        breakKeepsMemory: true,
      });
      expect(horseTournamentProvenanceMatchesSnapshot(request)).toBe(true);
      const read = withAccountIds(request);
      expect(horseTournamentProvenanceMatchesSnapshot(read)).toBe(true);
      const context = horseObserverReadContextFromRequest(read);
      expect(context).toMatchObject({ format: 'mtt', variant: 'nlh', dealtCount: 3 });
      // the same key the hand reads under a complete context (the mark changes nothing else)
      const complete = structuredClone(read);
      const t = complete.gameState.tournament!;
      delete (t as { breakKeepsMemory?: boolean }).breakKeepsMemory;
      t.contextStatus = 'complete';
      t.contextIssues = [];
      complete.gameState.format = 'mtt';
      expect(horseObserverReadContextKey(horseObserverReadContextFromRequest(complete))).toBe(
        horseObserverReadContextKey(context)
      );
      // the decision worker's own Phase 6 request check accepts the marked snapshot
      expect(() =>
        (HorseDecisionWorkerRuntime.prototype as any).assertPhase6TournamentSnapshot.call(
          {},
          request
        )
      ).not.toThrow();
    } finally {
      setTournamentBreakKeepsMemoryForTest(false);
    }
  });
  it('a complete context is never marked, whatever the switch', async () => {
    setTournamentBreakKeepsMemoryForTest(true);
    try {
      const request = await captureWithCache(cachedTournamentContext('tournament-level-boundary'));
      expect(request.gameState.tournament!.contextStatus).toBe('complete');
      expect(Object.hasOwn(request.gameState.tournament!, 'breakKeepsMemory')).toBe(false);
    } finally {
      setTournamentBreakKeepsMemoryForTest(false);
    }
  });

  // The dealt hand is 10/20 with a 2 ante. A previous level that shares only
  // its big blind is a different level, not this hand's.
  it.each([
    ['small blind', { smallBlind: 5, bigBlind: 20, ante: 2 }],
    ['ante', { smallBlind: 10, bigBlind: 20, ante: 3 }],
  ] as const)(
    'keeps blind_level_cache_lag when the previous level matches the big blind but its %s differs',
    async (_differs, previous) => {
      const cached = cachedTournamentContext('tournament-level-boundary', '', {
        structure: [{ level: 1, ...previous, durationMinutes: 10 }, ...levelStructure.slice(1)],
        currentLevel: 1,
      });
      expect(cached.context).toMatchObject({
        currentLevel: 1,
        currentBigBlind: 40,
        previousLevel: { level: 0, ...previous, durationMin: 10 },
      });
      const request = await captureWithCache(cached);
      expect(request.gameState.tournament).toMatchObject({
        contextStatus: 'incomplete',
        contextIssues: ['TOURNAMENT_CONTEXT_INCOMPLETE', 'blind_level_cache_lag'],
        currentLevel: 1,
        nextSmallBlind: null,
        nextBigBlind: null,
        nextBlindInMin: null,
        nextBlindMult: 1,
      });
    }
  );

  it.each([
    { dealer: 1, count: 3, issue: null },
    { dealer: 4, count: 3, issue: 'dead_button_atlas_unsupported' },
    { dealer: 3, count: 2, issue: 'dealer_seat_missing' },
    { dealer: 0, count: 3, issue: 'dealer_seat_missing' },
    { dealer: 11, count: 3, issue: 'dealer_seat_missing' },
    { dealer: undefined, count: 3, issue: 'dealer_seat_missing' },
  ])(
    'truthfully projects dealer $dealer with $count dealt players as $issue',
    async ({ dealer, count, issue }) => {
      const { engine, deal } = fixture();
      const hand = await deal();
      const players = hand.getState().players.slice(0, count);
      const cached = cachedTournamentContext(engine.tableInfo.tournament_id);
      vi.spyOn(tournamentContext, 'getTournamentBrainContextSnapshot').mockReturnValue(cached);
      const result = engine.horseTournamentContext(
        players[0],
        players,
        dealer,
        'nlh',
        hand.getBlindSnapshot()
      );
      expect(result.tournament).toMatchObject({
        contextStatus: issue ? 'incomplete' : 'complete',
        contextIssues: issue ? ['TOURNAMENT_CONTEXT_INCOMPLETE', issue] : [],
        contextProvenance: {
          status: 'complete',
          source: cached.contextProvenance.source,
          projection: {
            dealerSeat: dealer ?? null,
            dealtSeatIds: players.map((player) => player.seat),
          },
        },
      });
      // A valid empty physical button is observable; it cannot borrow a calibrated BTN cell.
      expect(cached.context?.contextStatus).toBe('complete');
      expect(cached.issues).toEqual([]);
    }
  );

  it('binds the observation cache reader to the dealt tournament before table reassignment', async () => {
    const read = vi.spyOn(tournamentContext, 'getTournamentBrainContextSnapshot').mockReturnValue({
      context: null,
      status: 'warming',
      issues: ['warming'],
      ageMs: null,
      contextProvenance: {
        version: 1,
        readAtMs: 1000,
        status: 'warming',
        issues: ['TOURNAMENT_CONTEXT_INCOMPLETE', 'tournament_context_warming'],
        ageMs: null,
        source: null,
      },
    });
    const { engine, deal } = fixture();
    const hand = await deal();
    expect(read).not.toHaveBeenCalled();
    engine.tableInfo.tournament_id = 'a-later-table-assignment';
    const actions: any[] = [];
    hand.onEvent((event) => {
      if (event.type === 'PLAYER_ACTION') actions.push(event);
    });
    hand.start();
    expect(hand.performAction(hand.getState().currentPlayerSeat, 'call', undefined, 'player')).toBe(
      true
    );
    expect(read).toHaveBeenCalledWith('tournament-level-boundary');
    expect(read).toHaveBeenCalledTimes(1);
    expect(actions[0].publicNode).toMatchObject({
      status: 'captured',
      tournamentStage: { status: 'unavailable', reason: 'context_warming' },
    });
  });

  it('keeps an active hand at its old stakes and gives the next hand the new blinds and ante', async () => {
    const { engine, deal } = fixture();
    await engine.readNextHandInputs();
    const first = await deal();
    const completed = vi.fn();
    first.onEvent((event) => {
      if (event.type === 'HAND_COMPLETE') completed(event);
    });
    first.start();
    expect(first.getState()).toMatchObject({ stage: 'preflop', currentBet: 20, pot: 36 });

    // A level update arrives while this hand is still taking actions.
    loadTournamentBlinds.mockResolvedValue({ ...engine.tableInfo, ...levelTwo });
    await engine.refreshBlinds();
    expect(engine.tableInfo).toMatchObject(levelTwo);
    expect(first.getState()).toMatchObject({ currentBet: 20, pot: 36 });
    // The minimum legal opening raise still uses the old 20-chip big blind.
    expect(first.performAction(first.getState().currentPlayerSeat, 'raise', 40)).toBe(true);
    for (let folds = 0; folds < 2; folds++) {
      expect(first.performAction(first.getState().currentPlayerSeat, 'fold')).toBe(true);
    }
    expect(completed).toHaveBeenCalledOnce();
    expect(first.getState().players.reduce((sum, player) => sum + player.stack, 0)).toBe(3000);

    await engine.readNextHandInputs();
    const second = await deal();
    expect(second).not.toBe(first);
    second.start();
    expect(second.getState()).toMatchObject({ stage: 'preflop', currentBet: 40, pot: 72 });
    expect(second.performAction(second.getState().currentPlayerSeat, 'raise', 40)).toBe(false);
    expect(second.performAction(second.getState().currentPlayerSeat, 'raise', 80)).toBe(true);
  });

  it('waits for the new blind read before a prepared roster can start the next hand', async () => {
    const { engine, seats, deal } = fixture();
    let release!: (row: unknown) => void;
    loadTournamentBlinds.mockReturnValue(
      new Promise((resolve) => {
        release = resolve;
      })
    );
    let ready = false;
    await expect(engine.readNextHandInputs()).resolves.toEqual(seats);
    const inputs = engine.awaitNextHandRest().then(() => {
      ready = true;
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(ready).toBe(false);
    expect(engine.handController).toBeNull();
    release({ ...engine.tableInfo, ...levelTwo });
    await expect(inputs).resolves.toBeUndefined();
    const hand = await deal();
    hand.start();
    expect(hand.getState()).toMatchObject({ currentBet: 40, pot: 72 });
  });

  it('uses the level reached during the rest after next-hand inputs were prepared', async () => {
    const { engine, deal } = fixture();
    engine.allocateGlobalHandNumber = async () => 100;
    engine.armNextHandRest(60_000);
    await engine.prepareNextHand();
    // Dan 2026-11-06: the blind read starts BLIND_READ_LEAD_MS before the rest
    // ends instead of after it, so it no longer adds a round trip to every
    // tournament gap. A level reached before that moment is the one dealt.
    const releases: Array<() => void> = [];
    const sleep = vi.spyOn(engine, 'sleep').mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          releases.push(resolve);
        })
    );
    const flush = async () => {
      for (let i = 0; i < 5; i++) await Promise.resolve();
    };
    const rest = engine.awaitNextHandRest();
    await flush();
    expect(sleep).toHaveBeenCalledOnce();
    expect(loadTournamentBlinds).not.toHaveBeenCalled();
    loadTournamentBlinds.mockResolvedValue({ ...engine.tableInfo, ...levelTwo });
    releases.shift()!();
    await flush();
    // The read is in flight while the last slice of the rest still sleeps.
    expect(loadTournamentBlinds).toHaveBeenCalledOnce();
    expect(sleep).toHaveBeenCalledTimes(2);
    releases.shift()!();
    await rest;
    expect(loadTournamentBlinds).toHaveBeenCalledOnce();
    const hand = await deal();
    hand.start();
    expect(hand.getState()).toMatchObject({ currentBet: 40, pot: 72 });
  });

  it.each(['resolved', 'rejected', 'pending'])(
    'discards a %s blind read when a move interrupts the deal before reservation',
    async (state) => {
      const { engine } = fixture();
      engine.allocateGlobalHandNumber = async () => 100;
      engine.reservesPermitUnderTheRest = () => true;
      engine.armNextHandRest(1500);
      const deadline = engine.nextHandNotBeforeMs;
      let release!: () => void;
      if (state === 'pending') {
        loadTournamentBlinds.mockReturnValueOnce(
          new Promise((resolve) => {
            release = () => resolve(levelOne);
          })
        );
      } else if (state === 'rejected') {
        loadTournamentBlinds.mockRejectedValueOnce(new Error('retired blind read'));
      }

      await engine.prepareNextHand();
      await engine.awaitNextHandRestLead();
      expect(loadTournamentBlinds).toHaveBeenCalledOnce();
      const abandoned = engine.restBlindRead;
      // The pre-reservation pause gate continues the loop without entering
      // dealHand. A new level takes effect before the next preparation.
      engine.tournamentMovePauseOwners.add('move');
      expect(engine.isNextHandPaused()).toBe(true);
      loadTournamentBlinds.mockResolvedValue(levelTwo);
      engine.tournamentMovePauseOwners.clear();
      try {
        await engine.prepareNextHand();
        await engine.awaitNextHandRestLead();
        expect(loadTournamentBlinds).toHaveBeenCalledTimes(2);
        await engine.awaitRestBlindRead();
        expect(engine.tableInfo).toMatchObject(levelTwo);
      } finally {
        if (state === 'pending') release();
        await abandoned.catch(() => undefined);
      }
      expect(engine.tableInfo).toMatchObject(levelTwo);
      expect(engine.hub.emitEvent).toHaveBeenCalledOnce();
      expect(engine.nextHandNotBeforeMs).toBe(deadline);
      expect(loadTournamentBlinds).toHaveBeenCalledTimes(2);
    }
  );

  it('refuses the next deal when the blind authority cannot be read', async () => {
    const { engine } = fixture();
    const unavailable = new Error('blind authority rejected the read');
    loadTournamentBlinds.mockRejectedValue(unavailable);
    await engine.readNextHandInputs();
    await expect(engine.awaitNextHandRest()).rejects.toBe(unavailable);
    expect(engine.handController).toBeNull();
  });
});

describe('tournament sit-outs retain their forced-bet obligations', () => {
  it.each([2, 3, 6])(
    'keeps all %i absent entrants in blind rotation and charges their antes',
    async (count) => {
      const { engine, seats, deal } = fixture(count);
      for (const seat of seats) {
        engine.disconnectEngine.sitOut(
          engine.tableId,
          seat.user_id,
          'voluntary',
          Date.now() - 600_000
        );
      }
      expect(engine.dealableCount()).toBe(count);
      // The elapsed cash sit-out limit must not vacate a tournament occupancy.
      await engine.evictExpiredSitOuts({ countOrbit: true });
      expect(engine.seatedPlayers).toEqual(seats);
      // An established hand boundary avoids drawing a new heads-up first button.
      engine.lastButtonSeat = count;
      {
        const smallBlindSeat = engine.getSBSeatIndex();
        const bigBlindSeat = engine.getBBSeatIndex();
        const hand = await deal();
        hand.start();
        const state = hand.getState();
        expect(state.players).toHaveLength(count);
        expect(state.pot).toBe(30 + 2 * count);
        for (const player of state.players) {
          const blind = player.seat === smallBlindSeat ? 10 : player.seat === bigBlindSeat ? 20 : 0;
          expect(player.stack, 'forced bet at seat ' + player.seat).toBe(1000 - 2 - blind);
          expect(player.is_sitting_out).toBe(false);
        }
      }
      expect(engine.seatedPlayers).toEqual(seats);
    }
  );

  it('takes a short absent entrant all-in for the available ante instead of skipping the seat', async () => {
    const { engine, seats, deal } = fixture();
    seats[0].stack = 1;
    engine.disconnectEngine.sitOut(engine.tableId, seats[0].user_id);
    const hand = await deal();
    hand.start();
    expect(
      hand.getState().players.find((player) => player.user_id === seats[0].user_id)
    ).toMatchObject({
      stack: 0,
      is_all_in: true,
      is_sitting_out: false,
    });
    expect(hand.getState().pot).toBe(35);
  });

  it('keeps the cash exclusion scoped to cash tables', async () => {
    const { engine, seats } = fixture();
    engine.tableInfo.game_type = 'cash';
    engine.tableInfo.tournament_id = null;
    for (const seat of seats.slice(0, 2)) {
      engine.disconnectEngine.sitOut(engine.tableId, seat.user_id);
    }
    expect(engine.dealableCount()).toBe(1);
    await expect(engine.dealHand(seats)).resolves.toBeUndefined();
    expect(engine.handController).toBeNull();
  });
});

describe('a pause arriving while the controller is being prepared', () => {
  it.each([
    ['maintenance', (e: any) => e.pauseForMaintenance(300_000)],
    ['deal discussion', (e: any) => e.pauseForFinalTableDeal(60_000)],
    ['synchronized break', (e: any) => e.pauseAfterHand(420_000, { beforeNextHand: true })],
    ['operator', (e: any) => e.adminPause()],
  ] as const)('discards the unstarted controller for %s', async (_name, arm) => {
    const { engine, seats } = fixture();
    engine.running = true;
    engine.isCurrentEngine = () => true;
    const start = vi.fn(() => {
      throw new Error('unexpected hand start');
    });
    engine.fetchTimeBankExtras = async () => {
      engine.handController.start = start;
      arm(engine);
      return new Map();
    };
    await engine.dealHand(seats);
    expect(start).not.toHaveBeenCalled();
    expect(engine.handController).toBeNull();
    expect(engine.currentHandDealtStacks.size).toBe(0);
  });
});

describe('maintenance crossing an original F06 reservation', () => {
  it.each(['receipt', 'lost reply'] as const)(
    'drains the original preparation before maintenance restart: %s',
    async (outcome) => {
      const identity = {
        tournament_id: 'aaaaaaaa-0000-4000-8000-000000000001',
        lease_generation: 'bbbbbbbb-0000-4000-8000-000000000001',
        table_id: 'cccccccc-0000-4000-8000-000000000001',
        lifecycle: '1',
        permit_id: 'dddddddd-0000-4000-8000-000000000001',
        hand_number: '100',
        custody_id: 'eeeeeeee-0000-4000-8000-000000000001',
      };
      const { engine, seats } = fixture(3, identity.table_id);
      engine.tableInfo.tournament_id = identity.tournament_id;
      let persisted: Record<string, unknown> | null = null;
      let releaseBegin!: () => void;
      const beginReturned = new Promise<void>((resolve) => {
        releaseBegin = resolve;
      });
      let entered!: () => void;
      const beginEntered = new Promise<void>((resolve) => {
        entered = resolve;
      });
      let releaseCancel!: () => void;
      const cancelReturned = new Promise<void>((resolve) => {
        releaseCancel = resolve;
      });
      let enteredCancel!: () => void;
      const cancelEntered = new Promise<void>((resolve) => {
        enteredCancel = resolve;
      });
      const rpc = vi.fn(async (name: string) => {
        if (name === 'fn_f06_cancel_prepared_hand') {
          expect(permit.recoveryState()).toBe('terminated');
          expect(engine.handController).toBeNull();
          persisted = { ...persisted, state: 'never_started', evidence_id: identity.permit_id };
          enteredCancel();
          await cancelReturned;
          if (outcome === 'lost reply') return { data: null, error: new Error('lost reply') };
          return { data: { ...persisted, ok: true }, error: null };
        }
        expect(name).toBe('fn_f06_begin_hand');
        persisted = {
          ...identity,
          generation: identity.lease_generation,
          state: 'reserved',
          evidence_id: null,
        };
        entered();
        await beginReturned;
        return { data: { ...persisted, ok: true }, error: null };
      });
      const permit = new F06HandPermit(identity, rpc, () => true);
      engine.running = false;
      engine.installF06HandAdmission(() => permit);
      engine.running = true;
      // Persistence unrelated to this original permit is excluded by the existing
      // fixture. The real pause, reserve, deal continuation and stop remain intact.
      engine.persistPresenceForRestart = vi.fn(async () => {});
      const snapshot = vi.spyOn(engine, 'saveSnapshot');
      const maintenance = new MaintenanceBreak({
        engines: () => new Map<string, ServerTableEngine>([[engine.tableId, engine]]).entries(),
        isRunning: () => true,
        emit: () => {},
        store: {} as any,
      });
      // Provider persistence is the test boundary; the actual restart predicate,
      // real engine and exact F06 permit remain connected.
      Object.assign(maintenance, {
        phase: 'counting_down',
        durableConfirmed: true,
        breakEndsAt: Date.now() + 300_000,
      });
      const server = Object.create(GameServer.prototype) as GameServer;
      Object.assign(server, { tableEngines: new Map([[engine.tableId, engine]]) });
      const preparation = engine.dealHand(seats);
      const settled = preparation.then(
        () => null,
        (error: unknown) => error
      );
      await beginEntered;
      engine.pauseForMaintenance(300_000);
      releaseBegin();
      await cancelEntered;
      expect(engine.hasUnresolvedF06Preparation()).toBe(true);
      expect(maintenance.readyForRestart()).toBe(false);
      expect(await server.drainHands(0)).toMatchObject({ timedOut: true, drained: 0 });
      // Stop cannot turn an unacknowledged cancellation into restart readiness.
      await engine.stop();
      expect(engine.isRunning()).toBe(false);
      expect(maintenance.readyForRestart()).toBe(false);
      expect(await server.drainHands(0)).toMatchObject({ timedOut: true, drained: 0 });
      releaseCancel();
      const error = await settled;
      if (outcome === 'lost reply') {
        expect(String(error)).toContain('f06_prepared_cancellation_unknown');
        expect(engine.hasUnresolvedF06Preparation()).toBe(true);
        expect(maintenance.readyForRestart()).toBe(false);
        expect(await server.drainHands(0)).toMatchObject({ timedOut: true, drained: 0 });
        expect(() => permit.start(() => {})).toThrow('f06_start_unproven');
        return;
      }
      expect(error).toBeNull();
      expect(maintenance.readyForRestart()).toBe(true);
      expect(await server.drainHands(0)).toMatchObject({ timedOut: false, drained: 1 });
      expect(engine.handController).toBeNull();
      expect(engine.handsDealtThisSession).toBe(0);
      expect(snapshot).not.toHaveBeenCalled();
      expect(engine.getF06RetainedPermit()).toBeNull();
      await engine.stop();
      expect(engine.hasReleasedProcessOwnership()).toBe(true);
      // A process-local phase cannot clear this durable obstruction at restart.
      expect(persisted).toMatchObject({ state: 'never_started', evidence_id: identity.permit_id });
      expect(rpc.mock.calls.map(([name]) => name)).toEqual([
        'fn_f06_begin_hand',
        'fn_f06_cancel_prepared_hand',
      ]);
    }
  );
});
