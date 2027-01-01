/**
 * A LIGHTNING TABLE IS NEVER EVICTED AS IDLE (2026-12-30, alerts 465918 and 465919).
 *
 * A Lightning pool's hands run beside the table engine and settle under that table's lease, so the engine itself shows
 * no seats and no hand. On 2026-12-30 the last seated player left table 160a17ed at 07:14:56 UTC. The idle sweep gave
 * the table up three minutes later with five hands on it: three were voided, two finished and were never paid, and the
 * pool dealt nothing until 07:22.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
const releaseTables = vi.hoisted(() => vi.fn());
const raiseFinancialAlert = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('../services/supabase/client.js', async (original) => ({
  ...((await original()) as Record<string, unknown>),
  supabase: { from: vi.fn(), rpc: vi.fn() },
}));
vi.mock('../services/tableLease.js', async (original) => ({
  ...((await original()) as Record<string, unknown>),
  releaseTables,
}));
vi.mock('../services/financialAlerts.js', async (original) => ({
  ...((await original()) as Record<string, unknown>),
  raiseFinancialAlert,
}));
const { GameServer } = await import('../GameServer.js');
const { ServerTableEngine } = await import('../engine/ServerTableEngine.js');
const { tableStateHub } = await import('../transport/TableStateHub.js');
const { LightningHosting } = await import('./LightningRegistry.js');
const { buildHost, formedHand, uid } = await import('../testing/lightningHostTestKit.js');

const T0 = 1_000_000;
const IDLE = GameServer.IDLE_CASH_EVICTION_MS;

function emptyTable(tableId: string, haltedReason: string | null) {
  const engine = Object.create(ServerTableEngine.prototype);
  Object.assign(engine, { tableId, tableInfo: { dealing_halted_reason: haltedReason } });
  return Object.assign(engine, {
    isTournament: () => false,
    isTournamentTable: () => false,
    isRunning: () => true,
    seatedCount: () => 0,
    hasActiveHand: () => false,
    getEngineLeaseAuthority: () => ({ scope: 'cash', verified: true, generation: 'gen-1' }),
    stop: vi.fn(async () => undefined),
    hasReleasedProcessOwnership: () => true,
  });
}

function serverWith(engine: { tableId: string }, hosts: unknown[] = []) {
  const hosting = Object.create(LightningHosting.prototype);
  hosting.pending = new Set(hosts);
  const server = Object.create(GameServer.prototype);
  Object.assign(server, {
    running: true,
    tableEngines: new Map([[engine.tableId, engine]]),
    tournamentOwnedTables: new Set(),
    idleCashTableSince: new Map(),
    evictingIdleCashTables: new Map(),
    directTablePendingLeaseReleases: new Map(),
    directTableAdmissionOperations: new Map(),
    lightningHosting: hosting,
    releaseWeeklyPayout: vi.fn(),
    clearDirectTableRecovery: vi.fn(),
    directTableRestartBackoffStore: { forget: vi.fn() },
  });
  vi.spyOn(tableStateHub, 'subscriberCount').mockReturnValue(0);
  vi.spyOn(tableStateHub, 'dropTable').mockImplementation(() => {});
  releaseTables.mockResolvedValue({ status: 'confirmed', releasedCount: 1, attempts: 1 });
  return server;
}

async function dealtHand(
  seed: number,
  lease?: () => { instance: string; generation: string } | null
) {
  const t = buildHost(formedHand(3, seed), [100, 100, 100], { lease } as never);
  await t.host.start();
  return t.host as unknown as {
    boundTableId: string;
    keepalive(): Promise<void>;
    abort(r: string): Promise<void>;
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  releaseTables.mockReset();
  raiseFinancialAlert.mockClear();
});

describe('a table that serves Lightning is not idle, however empty it looks', () => {
  it('keeps the table while its game is dealing Lightning', async () => {
    const engine = emptyTable('front-table', 'lightning');
    const server = serverWith(engine);
    await server.sweepIdleCashTables(T0, new Map());
    expect(await server.sweepIdleCashTables(T0 + IDLE * 10, new Map())).toEqual([]);
    expect(engine.stop).not.toHaveBeenCalled();
    expect(releaseTables).not.toHaveBeenCalled();
  });

  it('keeps the table until its last Lightning hand is finished, then lets it go', async () => {
    const host = await dealtHand(8101);
    expect(host.boundTableId).not.toBe('');
    // The game has already gone back to ordinary play: only the hand holds the table.
    const engine = emptyTable(host.boundTableId, null);
    const server = serverWith(engine, [host]);
    await server.sweepIdleCashTables(T0, new Map());
    expect(await server.sweepIdleCashTables(T0 + IDLE, new Map())).toEqual([]);
    expect(await server.evictIdleCashTableEngine(host.boundTableId, engine)).toBe(false);
    expect(engine.stop).not.toHaveBeenCalled();

    server.lightningHosting.pending.clear();
    await server.sweepIdleCashTables(T0 + IDLE, new Map());
    expect(await server.sweepIdleCashTables(T0 + IDLE * 2, new Map())).toEqual([host.boundTableId]);
    await host.abort('test over');
  });

  it('still evicts an empty table when the Lightning hands are on another one', async () => {
    const host = await dealtHand(8102);
    const engine = emptyTable('some-other-table', null);
    const server = serverWith(engine, [host]);
    await server.sweepIdleCashTables(T0, new Map());
    expect(await server.sweepIdleCashTables(T0 + IDLE, new Map())).toEqual(['some-other-table']);
    await host.abort('test over');
  });
});

describe('a hand voided because its table was lost says so', () => {
  it('raises one alert that names the hand and the table', async () => {
    let held = true;
    const host = await dealtHand(8103, () =>
      held ? { instance: 'test-instance', generation: uid(4242) } : null
    );
    await host.keepalive();
    expect(raiseFinancialAlert).not.toHaveBeenCalled();
    held = false;
    await host.keepalive();
    await host.keepalive();
    expect(raiseFinancialAlert).toHaveBeenCalledTimes(1);
    expect(raiseFinancialAlert).toHaveBeenCalledWith(
      'warning',
      'LightningHandHost.table_lost_mid_hand',
      expect.stringContaining(host.boundTableId),
      expect.objectContaining({ table_id: host.boundTableId })
    );
  });
});
