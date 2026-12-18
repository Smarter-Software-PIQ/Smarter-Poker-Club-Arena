/**
 * AN ABSENT LIGHTNING ANCHOR SEAT WITH NO ROOM SOCKET STILL TIMES OUT (2026-12-12).
 *
 * Forensic incident (solrac719, PLO4 0.25/0.50 Lightning Games, 2026-12-12):
 *   - 02:10:33 UTC: MUST MOVE -> Lightning conversion opened pool session
 *     `b38abaca-0fb5-4b5a-8edb-25d3271081bc` while solrac719 never subscribed
 *     to their Lightning room WebSocket.
 *   - 02:10:43 -> 04:05:07 UTC (114.5 minutes): matcher withheld solrac719
 *     every pass (`WAITING_FOR_RECONNECT`, `DISCONNECTED`), yet `disconnected_at`
 *     stayed NULL because `LightningRegistry.disconnect()` only fires when a
 *     room socket drops `1 -> 0` (and suppresses even that while an anchor
 *     socket is open), and `reconcileLightningPresence()` runs only once at boot.
 *
 * Pinned here:
 *   - `passWhileDealingHalted` runs `reportAbsentLightningPlayersWithoutSocket`
 *     after `reportHorsesTheEngineHeartbeatKeepsHere` and before
 *     `standUpPlayersWhosePoolSessionEnded`;
 *   - `GameServer.ts` wires `setLightningAnchorAbsenceSink` at boot and unwires
 *     (`null`) at shutdown;
 *   - One rule for every player (CLAUDE.md 10.5): zero `is_horse` condition;
 *   - Covers all 4 absence paths: conversion without room subscribe, buy-in
 *     then stale heartbeat without room subscribe, room close while anchor open
 *     followed by anchor drop, and retry after a dropped disconnect RPC;
 *   - Zero DB reads and zero false stamps for: active room players, active
 *     anchor players, heartbeating horses, blinded-off seats, sat-out seats,
 *     converting clusters, platform freeze, unwired/throwing sink, and
 *     unreadable DB (fail-closed);
 *   - `lightningUnstampedPoolSessions` reads only active Lightning clusters
 *     (`cluster_mode = 'lightning' AND lightning_enabled = true`) and throws on
 *     error.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  unstamped: vi.fn(),
  frozen: vi.fn(() => false),
}));
vi.mock('../services/supabase/lightningAnchor.js', async (original) => ({
  ...(await original<typeof import('../services/supabase/lightningAnchor.js')>()),
  lightningUnstampedPoolSessions: (...args: unknown[]) => mocks.unstamped(...args),
}));
vi.mock('../maintenance/freezeState.js', async (original) => ({
  ...(await original<typeof import('../maintenance/freezeState.js')>()),
  isMaintenanceFrozen: () => mocks.frozen(),
}));

const { ServerTableEngine } = await import('./ServerTableEngine.js');
const { ServerTableEngineDealing } = await import('./ServerTableEngineDealing.js');
const { deadlineScheduler } = await import('./DeadlineScheduler.js');
const { LightningRegistry } = await import('../lightning/LightningRegistry.js');
const { LightningPresenceReporter } = await import('../lightning/LightningPresenceReporter.js');
const {
  setLightningAnchorAbsenceSink,
  isLightningPlayerConnectedAnywhere,
  reportLightningAnchorPlayerAbsent,
} = await import('../lightning/LightningEngineInputDevice.js');

const { LIGHTNING_ANCHOR_ONLY_GRACE_MS } = await import('../lightning/LightningAnchorOnlyClock.js');

const TABLE = '70000000-0000-4000-8000-0000000000e1';
const CLUSTER = '705270cd-03c2-40d9-8749-038f741a295c';
const PERSON = 'eb0897c6-837b-438f-99ff-6ec6c1ad8346';
const HORSE = '0f14f372-0c43-47ff-9257-1324a7e94488';
const ROOM_PERSON = 'b38abaca-0fb5-4b5a-8edb-25d3271081bc';
const ROOM_HORSE = 'b38abaca-0fb5-4b5a-8edb-25d3271081bd';
const OCC_PERSON = '25df32fe-ada2-4b2c-bb1b-d622ceb2b8e9';
const OCC_HORSE = '25df32fe-ada2-4b2c-bb1b-d622ceb2b8ea';
const HALT = '2026-12-12T02:08:53.548Z';
const SRC = (f: string) => readFileSync(join(process.cwd(), 'src', f), 'utf8');
const CHECK = ServerTableEngineDealing.ENGINE_PRESENCE_CHECK_MS;

let clock = 1_800_000_000_000;
beforeEach(() => {
  clock = 1_800_000_000_000;
  vi.spyOn(Date, 'now').mockImplementation(() => clock);
});
afterEach(() => {
  deadlineScheduler.cancelAll(TABLE);
  setLightningAnchorAbsenceSink(null);
  vi.restoreAllMocks();
  mocks.unstamped.mockReset();
  mocks.frozen.mockImplementation(() => false);
});

function parkedAnchor(
  players: Array<Record<string, unknown>>,
  opts: { observerCluster?: string | null } = {}
) {
  const e = new ServerTableEngine(TABLE) as any;
  e.tableInfo = {
    id: TABLE,
    club_id: 'club',
    big_blind: 0.5,
    cluster_id: CLUSTER,
    dealing_halted_reason: 'lightning',
  };
  e.dealingHaltedAt = HALT;
  e.dealingHaltObservedFor = opts.observerCluster === null ? null : HALT;
  e.dealingHaltLock = true;
  e.dealingHaltReason = 'lightning';
  e.clusterLightningEnabled = true;
  e.seatedPlayers = players;
  e.isTournamentTable = () => false;
  e.lifecycleCanMutate = () => true;
  return e;
}

const personSeat = (over: Record<string, unknown> = {}) => ({
  user_id: PERSON,
  username: 'solrac719',
  stack: 74.86,
  seat_number: 1,
  occupancy_id: OCC_PERSON,
  is_horse: false,
  is_sitting_out: false,
  leave_pending: false,
  ...over,
});

const horseSeat = (over: Record<string, unknown> = {}) => ({
  user_id: HORSE,
  username: 'horse1',
  stack: 50,
  seat_number: 2,
  occupancy_id: OCC_HORSE,
  is_horse: true,
  is_sitting_out: false,
  leave_pending: false,
  ...over,
});

function wireRegistry(registry: InstanceType<typeof LightningRegistry>) {
  setLightningAnchorAbsenceSink({
    isConnectedAnywhere: (c, p) => registry.isPlayerConnectedAnywhere(c, p),
    reportAbsent: (c, p) => registry.engineAnchorPlayerAbsent(c, p),
  });
}

describe('an absent Lightning anchor seat with no room socket is reported disconnected', () => {
  it('the parked pass runs it in order, GameServer wires/unwires it, and there is no horse branch', () => {
    const base = SRC('engine/ServerTableEngineBase.ts');
    const pass = base.slice(
      base.indexOf('protected async passWhileDealingHalted('),
      base.indexOf('protected async completeQueuedLeavesWhileHalted(')
    );
    const heartbeat = pass.indexOf('await this.reportHorsesTheEngineHeartbeatKeepsHere();');
    const absence = pass.indexOf('await this.reportAbsentLightningPlayersWithoutSocket();');
    // 2026-12-18: the opposite case (connected ONLY at the anchor) runs right after it.
    const anchorOnly = pass.indexOf(
      'await this.reportLightningPlayersConnectedOnlyAtTheirAnchor();'
    );
    const ended = pass.indexOf('await this.standUpPlayersWhosePoolSessionEnded();');
    expect(heartbeat).toBeGreaterThan(-1);
    expect(absence).toBeGreaterThan(heartbeat);
    expect(anchorOnly).toBeGreaterThan(absence);
    expect(ended).toBeGreaterThan(anchorOnly);

    const dealing = SRC('engine/ServerTableEngineDealing.ts');
    const start = dealing.indexOf(
      'protected override async reportAbsentLightningPlayersWithoutSocket('
    );
    expect(start).toBeGreaterThan(-1);
    const body = dealing.slice(start, dealing.indexOf('\n  }\n', start) + 4);
    expect(body).not.toMatch(/is_?[Hh]orse/);

    const gs = SRC('GameServer.ts');
    expect(gs).toContain('setLightningAnchorAbsenceSink({');
    expect(gs).toContain('this.lightningRooms.isPlayerConnectedAnywhere(clusterId, playerId)');
    expect(gs).toContain('this.lightningRooms.engineAnchorPlayerAbsent(clusterId, playerId)');
    expect(gs).toContain('setLightningAnchorAbsenceSink(null);');
  });

  it('Case A (solrac719 conversion): disconnected at anchor with no room socket stamps disconnected_at through the reporter', async () => {
    const rpc = vi.fn(async () => ({ data: { ok: true }, error: null }));
    const reporter = new LightningPresenceReporter({ rpc, debounceMs: 60_000 });
    const e = parkedAnchor([personSeat()]);
    e.disconnectEngine.registerPlayer(TABLE, PERSON);
    e.disconnectEngine.markDisconnected(TABLE, PERSON);

    const registry = new LightningRegistry({
      presenceReport: reporter,
      anchorPresence: () => [e.lightningPresenceReport()],
    });
    wireRegistry(registry);

    mocks.unstamped.mockResolvedValue(new Map([[PERSON, ROOM_PERSON]]));
    await e.reportAbsentLightningPlayersWithoutSocket();

    expect(mocks.unstamped).toHaveBeenCalledWith(CLUSTER, [PERSON]);
    expect(reporter.pendingCount()).toBe(1);
    await reporter.flush(CLUSTER);
    expect(rpc).toHaveBeenCalledWith('fn_lightning_presence_report', {
      p_cluster_id: CLUSTER,
      p_disconnected: [PERSON],
      p_reconnected: [],
      p_now: expect.any(String),
    });
    await reporter.stop();
  });

  it('Case B & C (room dropped while anchor open, then anchor drops): suppressed while anchor live, reported once anchor drops', async () => {
    const report = { disconnected: vi.fn(), reconnected: vi.fn() };
    const e = parkedAnchor([personSeat()]);
    e.disconnectEngine.registerPlayer(TABLE, PERSON);
    e.disconnectEngine.heartbeat(TABLE, PERSON);

    const registry = new LightningRegistry({
      presenceReport: report,
      viewAccess: async () => true,
      roomOwner: async () => ({ playerId: PERSON, clusterId: CLUSTER }),
      anchorPresence: () => [e.lightningPresenceReport()],
    });
    wireRegistry(registry);

    // Room opened then closed while anchor WS is still live -> suppressed.
    await registry.authorize(ROOM_PERSON, PERSON);
    registry.connect(ROOM_PERSON, PERSON);
    registry.disconnect(ROOM_PERSON, PERSON);
    expect(report.disconnected).not.toHaveBeenCalled();

    // While anchor is still live, zero DB reads and zero reports FROM THIS
    // RULE. That is no longer without a limit (2026-12-18): the anchor-only
    // rule beside it reports such a player once the away grace has run; see
    // lightning/aConvertedPlayerWhoNeverOpensLightningKeepsTheFiveMinuteClock.
    mocks.unstamped.mockResolvedValue(new Map([[PERSON, ROOM_PERSON]]));
    await e.reportAbsentLightningPlayersWithoutSocket();
    expect(mocks.unstamped).not.toHaveBeenCalled();
    expect(report.disconnected).not.toHaveBeenCalled();
    expect(registry.isPlayerAnchorOnly(CLUSTER, PERSON)).toBe(true);
    expect(registry.observeAnchorOnlyPlayer(CLUSTER, PERSON)).toBe(false);
    clock += LIGHTNING_ANCHOR_ONLY_GRACE_MS - 1;
    expect(registry.observeAnchorOnlyPlayer(CLUSTER, PERSON)).toBe(false);
    clock += 1;
    expect(registry.observeAnchorOnlyPlayer(CLUSTER, PERSON)).toBe(true);
    // Left unreported here so the rest of this case reads the anchor drop alone.
    registry.clearAnchorOnlyPlayer(CLUSTER, PERSON);

    // Now the anchor socket drops too -> reported on the next check window.
    e.disconnectEngine.markDisconnected(TABLE, PERSON);
    clock += CHECK;
    await e.reportAbsentLightningPlayersWithoutSocket();
    expect(mocks.unstamped).toHaveBeenCalledWith(CLUSTER, [PERSON]);
    expect(report.disconnected).toHaveBeenCalledWith(CLUSTER, PERSON);
  });

  it('Case D (dropped disconnect RPC): re-reports on the next interval while disconnected_at remains NULL', async () => {
    const report = { disconnected: vi.fn(), reconnected: vi.fn() };
    const e = parkedAnchor([personSeat()]);
    e.disconnectEngine.registerPlayer(TABLE, PERSON);
    e.disconnectEngine.markDisconnected(TABLE, PERSON);

    const registry = new LightningRegistry({
      presenceReport: report,
      anchorPresence: () => [e.lightningPresenceReport()],
    });
    wireRegistry(registry);

    mocks.unstamped.mockResolvedValue(new Map([[PERSON, ROOM_PERSON]]));
    await e.reportAbsentLightningPlayersWithoutSocket();
    expect(report.disconnected).toHaveBeenCalledTimes(1);

    // Throttled within ENGINE_PRESENCE_CHECK_MS.
    clock += CHECK - 1;
    await e.reportAbsentLightningPlayersWithoutSocket();
    expect(report.disconnected).toHaveBeenCalledTimes(1);

    // Next window: DB still shows unstamped -> re-reports cleanly.
    clock += 1;
    await e.reportAbsentLightningPlayersWithoutSocket();
    expect(report.disconnected).toHaveBeenCalledTimes(2);

    // Once DB stamps disconnected_at, unstamped returns empty -> stops reporting.
    mocks.unstamped.mockResolvedValue(new Map());
    clock += CHECK;
    await e.reportAbsentLightningPlayersWithoutSocket();
    expect(report.disconnected).toHaveBeenCalledTimes(2);
  });

  it('CLAUDE.md 10.5 twin: heartbeating horse is skipped with zero DB reads; disconnected horse is reported', async () => {
    const report = { disconnected: vi.fn(), reconnected: vi.fn() };
    const e = parkedAnchor([horseSeat()]);
    e.disconnectEngine.registerPlayer(TABLE, HORSE);
    e.disconnectEngine.heartbeat(TABLE, HORSE);

    const registry = new LightningRegistry({
      presenceReport: report,
      anchorPresence: () => [e.lightningPresenceReport()],
    });
    wireRegistry(registry);

    mocks.unstamped.mockResolvedValue(new Map([[HORSE, ROOM_HORSE]]));
    await e.reportAbsentLightningPlayersWithoutSocket();
    expect(mocks.unstamped).not.toHaveBeenCalled();
    expect(report.disconnected).not.toHaveBeenCalled();

    e.disconnectEngine.markDisconnected(TABLE, HORSE);
    clock += CHECK;
    await e.reportAbsentLightningPlayersWithoutSocket();
    expect(mocks.unstamped).toHaveBeenCalledWith(CLUSTER, [HORSE]);
    expect(report.disconnected).toHaveBeenCalledWith(CLUSTER, HORSE);
  });

  it('safety invariants: active room socket, blind-off, sit-out, conversion, freeze, unwired/throwing sink, and DB errors report nobody', async () => {
    const report = { disconnected: vi.fn(), reconnected: vi.fn() };
    const registry = new LightningRegistry({
      presenceReport: report,
      viewAccess: async () => true,
      roomOwner: async () => ({ playerId: PERSON, clusterId: CLUSTER }),
    });
    wireRegistry(registry);

    // 1. Active Lightning room socket -> ZERO DB reads, never reported.
    await registry.authorize(ROOM_PERSON, PERSON);
    registry.connect(ROOM_PERSON, PERSON);
    const e1 = parkedAnchor([personSeat()]);
    e1.disconnectEngine.registerPlayer(TABLE, PERSON);
    e1.disconnectEngine.markDisconnected(TABLE, PERSON);
    mocks.unstamped.mockResolvedValue(new Map([[PERSON, ROOM_PERSON]]));
    await e1.reportAbsentLightningPlayersWithoutSocket();
    expect(mocks.unstamped).not.toHaveBeenCalled();
    expect(report.disconnected).not.toHaveBeenCalled();
    registry.disconnect(ROOM_PERSON, PERSON);
    report.disconnected.mockClear();

    // 2. Blinded-off seat -> ZERO DB reads.
    const e2 = parkedAnchor([personSeat()]);
    e2.disconnectEngine.registerPlayer(TABLE, PERSON);
    e2.disconnectEngine.markDisconnected(TABLE, PERSON);
    e2.leaveHeldByClock.set(PERSON, OCC_PERSON);
    e2.chipContinuity.rows.set(PERSON, {
      user_id: PERSON,
      baseline: 60,
      stack: 74.86,
      stay_remaining_ms: 0,
      stay_running: false,
      stay_last_tick_at: new Date(clock).toISOString(),
      stay_clock_ms: 0,
      leave_locked: true,
      hands_required: 10,
      hands_played: 0,
      hands_remaining: 10,
      hit_run_completed: false,
      blind_off: true,
    });
    expect(e2.isBlindedOff(PERSON)).toBe(true);
    await e2.reportAbsentLightningPlayersWithoutSocket();
    expect(mocks.unstamped).not.toHaveBeenCalled();

    // 3. Sat-out seat (row OR FSM) -> ZERO DB reads.
    const e3 = parkedAnchor([personSeat()]);
    e3.disconnectEngine.registerPlayer(TABLE, PERSON);
    e3.disconnectEngine.sitOut(TABLE, PERSON, 'voluntary');
    await e3.reportAbsentLightningPlayersWithoutSocket();
    expect(mocks.unstamped).not.toHaveBeenCalled();

    // 4. Conversion (halt not yet acknowledged) -> ZERO DB reads.
    const e4 = parkedAnchor([personSeat()], { observerCluster: null });
    e4.disconnectEngine.registerPlayer(TABLE, PERSON);
    e4.disconnectEngine.markDisconnected(TABLE, PERSON);
    await e4.reportAbsentLightningPlayersWithoutSocket();
    expect(mocks.unstamped).not.toHaveBeenCalled();

    // 5. Maintenance freeze -> ZERO DB reads.
    mocks.frozen.mockImplementation(() => true);
    const e5 = parkedAnchor([personSeat()]);
    e5.disconnectEngine.registerPlayer(TABLE, PERSON);
    e5.disconnectEngine.markDisconnected(TABLE, PERSON);
    await e5.reportAbsentLightningPlayersWithoutSocket();
    expect(mocks.unstamped).not.toHaveBeenCalled();
    mocks.frozen.mockImplementation(() => false);

    // 6. Unreadable DB -> throws caught, reports nobody.
    const e6 = parkedAnchor([personSeat()]);
    e6.disconnectEngine.registerPlayer(TABLE, PERSON);
    e6.disconnectEngine.markDisconnected(TABLE, PERSON);
    mocks.unstamped.mockRejectedValueOnce(new Error('lightning_pool_session read failed'));
    await e6.reportAbsentLightningPlayersWithoutSocket();
    expect(report.disconnected).not.toHaveBeenCalled();

    // 7. Unwired or throwing sink -> fail closed (connected = true, report = false).
    setLightningAnchorAbsenceSink(null);
    expect(isLightningPlayerConnectedAnywhere(CLUSTER, PERSON)).toBe(true);
    expect(reportLightningAnchorPlayerAbsent(CLUSTER, PERSON)).toBe(false);
    setLightningAnchorAbsenceSink({
      isConnectedAnywhere: () => {
        throw new Error('boom');
      },
      reportAbsent: () => {
        throw new Error('boom');
      },
    });
    expect(isLightningPlayerConnectedAnywhere(CLUSTER, PERSON)).toBe(true);
    expect(reportLightningAnchorPlayerAbsent(CLUSTER, PERSON)).toBe(false);

    // 8. Live room socket whose clusterId is still null (roomOwner lookup in flight / transiently failed) -> fail closed!
    const unknownClusterReport = { disconnected: vi.fn(), reconnected: vi.fn() };
    const unknownClusterRegistry = new LightningRegistry({
      presenceReport: unknownClusterReport,
      viewAccess: async () => true,
      roomOwner: async () => null,
    });
    await unknownClusterRegistry.authorize(ROOM_PERSON, PERSON);
    unknownClusterRegistry.connect(ROOM_PERSON, PERSON);
    expect(unknownClusterRegistry.isPlayerConnectedAnywhere(CLUSTER, PERSON)).toBe(true);
    expect(unknownClusterRegistry.engineAnchorPlayerAbsent(CLUSTER, PERSON)).toBe(false);
    expect(unknownClusterReport.disconnected).not.toHaveBeenCalled();
  });
});

describe('the read: lightningUnstampedPoolSessions', () => {
  async function readWith(opts: {
    game: Record<string, unknown> | null;
    rows: Array<Record<string, unknown>>;
    fail?: 'game' | 'pool';
  }) {
    vi.resetModules();
    const filters: Array<[string, unknown]> = [];
    vi.doMock('../services/supabase/client.js', () => ({
      supabase: {
        from: (name: string) => {
          const chain: any = {
            select: () => chain,
            eq: (k: string, v: unknown) => (filters.push([`${name}.${k}`, v]), chain),
            in: (k: string, v: unknown) => (filters.push([`${name}.${k}`, v]), chain),
            is: (k: string, v: unknown) => (filters.push([`${name}.is:${k}`, v]), chain),
            maybeSingle: async () =>
              opts.fail === 'game'
                ? { data: null, error: { message: 'game boom' } }
                : { data: opts.game, error: null },
            then: (resolve: (v: unknown) => unknown) =>
              Promise.resolve(
                opts.fail === 'pool'
                  ? { data: null, error: { message: 'pool boom' } }
                  : { data: opts.rows, error: null }
              ).then(resolve),
          };
          return chain;
        },
      },
    }));
    const mod = await vi.importActual<typeof import('../services/supabase/lightningAnchor.js')>(
      '../services/supabase/lightningAnchor.js'
    );
    return { read: mod.lightningUnstampedPoolSessions, filters };
  }

  afterEach(() => {
    vi.doUnmock('../services/supabase/client.js');
    vi.resetModules();
  });

  it('answers player -> pool_session_id for unstamped open sessions in an active Lightning Cluster', async () => {
    const { read, filters } = await readWith({
      game: { cluster_mode: 'lightning', lightning_enabled: true },
      rows: [{ id: ROOM_PERSON, player_id: PERSON }],
    });
    expect(await read(CLUSTER, [PERSON])).toEqual(new Map([[PERSON, ROOM_PERSON]]));
    expect(filters).toEqual([
      ['cash_games.id', CLUSTER],
      ['lightning_pool_session.cluster_id', CLUSTER],
      ['lightning_pool_session.player_id', [PERSON]],
      ['lightning_pool_session.is:exited_at', null],
      ['lightning_pool_session.is:disconnected_at', null],
    ]);
  });

  it.each([
    ['frozen', { cluster_mode: 'frozen', lightning_enabled: true }],
    ['paused', { cluster_mode: 'paused', lightning_enabled: true }],
    ['must_move', { cluster_mode: 'must_move', lightning_enabled: true }],
    ['lightning disabled', { cluster_mode: 'lightning', lightning_enabled: false }],
  ])('returns empty for a %s Cluster without reading sessions', async (_label, game) => {
    const { read, filters } = await readWith({
      game,
      rows: [{ id: ROOM_PERSON, player_id: PERSON }],
    });
    expect((await read(CLUSTER, [PERSON])).size).toBe(0);
    expect(filters).toEqual([['cash_games.id', CLUSTER]]);
  });

  it('throws on failed reads rather than answering empty', async () => {
    const a = await readWith({ game: null, rows: [], fail: 'game' });
    await expect(a.read(CLUSTER, [PERSON])).rejects.toThrow(/cash_games read failed/);
    const b = await readWith({
      game: { cluster_mode: 'lightning', lightning_enabled: true },
      rows: [],
      fail: 'pool',
    });
    await expect(b.read(CLUSTER, [PERSON])).rejects.toThrow(/lightning_pool_session read failed/);
  });
});
