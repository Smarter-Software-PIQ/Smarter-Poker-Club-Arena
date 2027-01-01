import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * LAW: A RESUMED TOURNAMENT REOPENS ITS TABLES IN BATCHES ITS OWN DATABASE
 * LANE CAN SERVE (Nightly 35K, December 30 2026).
 *
 * Drives TournamentManagerBase.startManagedTableEngine, the one dealer start
 * path a resume, a successor and a boot all use, for an 83-table event against
 * a fake lane that counts how many of the event's dealers are inside their
 * start-up reads at once. See eventTableOpenBatches.ts for the incident.
 */
const transport = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn(), report: vi.fn() }));
vi.mock('../services/supabase/client.js', () => ({
  supabase: { from: transport.from, rpc: transport.rpc },
  maintenanceSupabase: { from: transport.from, rpc: transport.rpc },
}));
vi.mock('../services/errorReporter.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/errorReporter.js')>()),
  reportError: transport.report,
  reportThrottled: vi.fn(),
}));

import { GameServer } from '../GameServer.js';
import { TournamentManager } from './TournamentManager.js';
import { TableOpenGate } from './tableOpenWaves.js';
import {
  EVENT_OPEN_BATCH_MAX,
  EVENT_OPEN_BATCH_MIN,
  EVENT_OPEN_FLOOR_PACE_MS,
  EVENT_OPEN_MAX_WAIT_MS,
  EVENT_OPEN_SLOT_HORIZON_MS,
  EventTableOpenBatches,
  eventOpenBatchSize,
  type EventLaneReading,
} from './eventTableOpenBatches.js';

const uuid = (n: number) => `bbbbbbbb-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** Hand-driven clock for the shared gate. */
function clock() {
  let t = 5_000_000;
  let seq = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    now: () => t,
    setTimer: (fn: () => void, ms: number) => {
      const id = ++seq;
      timers.set(id, { at: t + ms, fn });
      return id;
    },
    clearTimer: (id: unknown) => void timers.delete(id as number),
    async advance(ms: number) {
      const until = t + ms;
      for (;;) {
        const due = [...timers.entries()]
          .filter(([, v]) => v.at <= until)
          .sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        t = due[1].at;
        due[1].fn();
        await flush();
      }
      t = until;
      await flush();
    },
  };
}
async function flush() {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

interface FakeEngine {
  tableId: string;
  ready: Promise<boolean>;
  settle: (ok: boolean) => void;
  start: ReturnType<typeof vi.fn>;
  holdDealingUntil: ReturnType<typeof vi.fn>;
  installF06Allocator: ReturnType<typeof vi.fn>;
  installF06HandAdmission: ReturnType<typeof vi.fn>;
  installF06OwnReservedPermitReconciler: ReturnType<typeof vi.fn>;
  getStartupTournamentPolicyRefusal: () => null;
  setHub: ReturnType<typeof vi.fn>;
  pauseAfterHand: ReturnType<typeof vi.fn>;
  isRunning: () => boolean;
}
function fakeEngine(tableId: string): FakeEngine {
  let settle!: (ok: boolean) => void;
  const ready = new Promise<boolean>((r) => (settle = r));
  // A real start() settles `ready` once its start-up reads are done and then
  // keeps running the dealing loop; it never returns before ready.
  return {
    tableId,
    ready,
    settle,
    start: vi.fn(async () => {
      await ready;
    }),
    holdDealingUntil: vi.fn(),
    installF06Allocator: vi.fn(),
    installF06HandAdmission: vi.fn(),
    installF06OwnReservedPermitReconciler: vi.fn(),
    getStartupTournamentPolicyRefusal: () => null,
    setHub: vi.fn(),
    pauseAfterHand: vi.fn(),
    isRunning: () => false,
  };
}

/** Which tables have reached their first admission read (the F06 hand state). */
const firstReads: string[] = [];

function server() {
  const game: any = Object.create(GameServer.prototype);
  Object.assign(game, {
    running: true,
    tableEngines: new Map(),
    tournamentOwnedTables: new Set(),
    tournamentRetirementCustody: { admissionAllowed: () => true },
    maintenanceBreak: { adopt: vi.fn() },
  });
  game.ownsTournamentTableEngine = (id: string, e: unknown) => game.tableEngines.get(id) === e;
  game.registerTableEngine = (id: string, e: unknown) => {
    game.tableEngines.set(id, e);
    return true;
  };
  return game;
}

function manager(
  game: any,
  event: string,
  lease: string,
  gate: TableOpenGate,
  batches: EventTableOpenBatches
) {
  const m: any = new TournamentManager(event, game, lease, performance.now() + 600_000);
  m.lifecycleEpoch.begin();
  m.running = true;
  m.tableOpenGate = () => gate;
  m.eventTableOpenBatches = () => batches;
  return m;
}

function addTables(game: any, m: any, prefix: number, n: number): FakeEngine[] {
  const engines: FakeEngine[] = [];
  for (let i = 0; i < n; i++) {
    const e = fakeEngine(uuid(prefix + i));
    m.tableEngines.set(e.tableId, e);
    game.tableEngines.set(e.tableId, e);
    engines.push(e);
  }
  return engines;
}

beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 11, 11, 18, 0, 0));
  firstReads.length = 0;
  transport.rpc.mockReset();
  transport.report.mockReset();
  transport.rpc.mockImplementation(async (name: string, p: any) => {
    if (name === 'fn_ca_resume_hand_submission') return { data: { found: false }, error: null };
    if (name === 'fn_f06_hand_number_state') {
      firstReads.push(p.p_table_id);
      return {
        data: {
          ok: true,
          table_id: p.p_table_id,
          lifecycle: '1',
          can_reserve: true,
          blocked_reason: null,
          used_hand_number_max: '0',
          next_hand_number_candidate: '1',
          unresolved_permit: null,
        },
        error: null,
      };
    }
    throw new Error('unexpected rpc ' + name);
  });
});
afterEach(() => vi.restoreAllMocks());

/** A fake event lane: what the bulkhead would say, and the load it sees. */
function fakeLane(limit = 16) {
  const state = { limit, parked: 0, loading: 0, peakLoading: 0 };
  return {
    state,
    read: (): EventLaneReading => ({ limit: state.limit, parked: state.parked }),
  };
}

function harness(
  tables: number,
  laneLimit = 16,
  pace: { floorPaceMs?: number; maxWaitMs?: number } = {}
) {
  const c = clock();
  const lane = fakeLane(laneLimit);
  // The process-wide wave is left wide open: this law is the event's own cap.
  const gate = new TableOpenGate({
    now: c.now,
    setTimer: c.setTimer,
    clearTimer: c.clearTimer,
    log: () => {},
    waveSize: 10_000,
    inFlightMax: 10_000,
  });
  const batches = new EventTableOpenBatches({
    lane: lane.read,
    now: c.now,
    setTimer: c.setTimer,
    clearTimer: c.clearTimer,
    log: () => {},
    ...pace,
  });
  const game = server();
  const m = manager(game, uuid(1), uuid(2), gate, batches);
  const engines = addTables(game, m, 1000, tables);
  // A dealer is "loading" from start() until its start-up reads are done.
  for (const e of engines) {
    e.start.mockImplementation(async () => {
      lane.state.loading++;
      lane.state.peakLoading = Math.max(lane.state.peakLoading, lane.state.loading);
      await e.ready;
      lane.state.loading--;
    });
  }
  return { c, lane, gate, batches, game, m, engines };
}

describe('LAW: a resumed tournament reopens its tables in batches its lane can serve', () => {
  it('the batch is half the lane, never fewer than the floor, and the floor while calls are parked', () => {
    expect(eventOpenBatchSize({ limit: 16, parked: 0 })).toBe(8);
    expect(eventOpenBatchSize({ limit: 6, parked: 0 })).toBe(3);
    expect(eventOpenBatchSize({ limit: 0, parked: 0 })).toBe(EVENT_OPEN_BATCH_MIN);
    expect(eventOpenBatchSize({ limit: Number.NaN, parked: 0 })).toBe(EVENT_OPEN_BATCH_MIN);
    expect(eventOpenBatchSize({ limit: 400, parked: 0 })).toBe(EVENT_OPEN_BATCH_MAX);
    expect(eventOpenBatchSize({ limit: 16, parked: 1 })).toBe(EVENT_OPEN_BATCH_MIN);
    expect(EVENT_OPEN_BATCH_MIN).toBeGreaterThan(0);
  });

  it('83 tables never load more than the batch at once, in the order asked, and every one starts', async () => {
    const { c, lane, engines, m, batches } = harness(83);
    for (const e of engines) m.startManagedTableEngine(e, 'Tournament.resume_table_error');
    await flush();
    expect(firstReads).toHaveLength(8);
    expect(lane.state.loading).toBe(8);
    // Each dealer finishes its reads; the next takes its place.
    let rounds = 0;
    while (firstReads.length < 83 || lane.state.loading > 0) {
      const loading = engines.filter((e) => e.start.mock.calls.length > 0 && !(e as any).done);
      for (const e of loading) {
        (e as any).done = true;
        e.settle(true);
      }
      await c.advance(0);
      expect(lane.state.loading).toBeLessThanOrEqual(8);
      if (++rounds > 200) throw new Error('the field never finished reopening');
    }
    expect(lane.state.peakLoading).toBe(8);
    // First come, first served: the order the manager asked in.
    expect(firstReads).toEqual(engines.map((e) => e.tableId));
    for (const e of engines) {
      expect(e.installF06Allocator).toHaveBeenCalledOnce();
      expect(e.installF06HandAdmission).toHaveBeenCalledOnce();
      expect(e.start).toHaveBeenCalledOnce();
    }
    // Eleven batches for 83 tables: with reads of about a second each the
    // whole field is dealing in about eleven seconds.
    expect(rounds).toBeLessThanOrEqual(12);
    expect(batches.stats(uuid(1))).toMatchObject({ inFlight: 0, queued: 0 });
    expect(transport.report).not.toHaveBeenCalled();
  });

  it('while the lane has calls parked only the floor loads, and the batch widens when it clears', async () => {
    const { c, lane, engines, m } = harness(40);
    lane.state.parked = 37;
    for (const e of engines) m.startManagedTableEngine(e, 'Tournament.resume_table_error');
    await flush();
    expect(lane.state.loading).toBe(EVENT_OPEN_BATCH_MIN);
    await c.advance(EVENT_OPEN_FLOOR_PACE_MS - 1_000);
    expect(lane.state.loading).toBe(EVENT_OPEN_BATCH_MIN);
    // The lane clears with no release to announce it: the line looks again.
    lane.state.parked = 0;
    await c.advance(250);
    expect(lane.state.loading).toBe(8);
    // A throttled lane (bound 6) serves three.
    lane.state.limit = 6;
    for (const e of engines.slice(0, 8)) e.settle(true);
    await c.advance(250);
    expect(lane.state.loading).toBe(3);
    expect(lane.state.peakLoading).toBe(8);
  });

  it('a wedged start gives its place back at the horizon, so the field is never held dark', async () => {
    // The floor pace is set out of reach: this is the horizon alone.
    const { c, lane, engines, m } = harness(83, 16, {
      floorPaceMs: 3_600_000,
      maxWaitMs: 3_600_000,
    });
    for (const e of engines) m.startManagedTableEngine(e, 'Tournament.resume_table_error');
    await flush();
    expect(firstReads).toHaveLength(8);
    // Nothing ever becomes ready. Every horizon lets the next batch in.
    await c.advance(EVENT_OPEN_SLOT_HORIZON_MS);
    expect(firstReads).toHaveLength(16);
    for (let i = 0; i < 12; i++) await c.advance(EVENT_OPEN_SLOT_HORIZON_MS);
    expect(firstReads).toHaveLength(83);
    expect(lane.state.loading).toBe(83);
  });

  it('a jammed lane never holds the field past the stuck-table watchdog: the line has a floor pace', async () => {
    // The worst case: calls parked for good and no dealer ever becomes ready.
    // Without a floor pace this line let 2 in per 15 s, so 83 tables took over
    // ten minutes, and a table waiting here is "no running dealer" to
    // GameServer's stuck-table watchdog after five.
    const { c, lane, engines, m, batches } = harness(83);
    lane.state.parked = 200;
    for (const e of engines) m.startManagedTableEngine(e, 'Tournament.resume_table_error');
    await flush();
    expect(firstReads).toHaveLength(EVENT_OPEN_BATCH_MIN);
    // One reader a second joins, never the whole field at once.
    await c.advance(10_000);
    expect(firstReads.length).toBeGreaterThanOrEqual(EVENT_OPEN_BATCH_MIN + 10);
    expect(firstReads.length).toBeLessThanOrEqual(EVENT_OPEN_BATCH_MIN + 12);
    await c.advance(80_000);
    expect(firstReads).toHaveLength(83);
    expect(firstReads).toEqual(engines.map((e) => e.tableId));
    expect(batches.stats(uuid(1))).toMatchObject({ queued: 0 });
    expect(batches.stats(uuid(1)).maxQueueWaitMs).toBeLessThanOrEqual(90_000);
    // Well inside the watchdog, with room for the process-wide wave after it.
    expect(90_000).toBeLessThan(GameServer.STUCK_TOURNAMENT_TABLE_MS / 3);
  });

  it('a field of any size has left the line inside the longest wait', async () => {
    const { c, lane, engines, m, batches } = harness(400);
    lane.state.parked = 200;
    for (const e of engines) m.startManagedTableEngine(e, 'Tournament.resume_table_error');
    await flush();
    await c.advance(EVENT_OPEN_MAX_WAIT_MS + 250);
    expect(firstReads).toHaveLength(400);
    expect(batches.stats(uuid(1)).maxQueueWaitMs).toBeLessThanOrEqual(EVENT_OPEN_MAX_WAIT_MS + 250);
    expect(EVENT_OPEN_MAX_WAIT_MS).toBeLessThan(GameServer.STUCK_TOURNAMENT_TABLE_MS / 2);
  });

  it('a start whose manager stood down while it waited leaves the line without loading', async () => {
    const { c, lane, engines, m, batches } = harness(20);
    for (const e of engines) m.startManagedTableEngine(e, 'Tournament.resume_table_error');
    await flush();
    expect(firstReads).toHaveLength(8);
    m.lifecycleEpoch.begin();
    for (const e of engines.slice(0, 8)) e.settle(true);
    await c.advance(250);
    expect(firstReads).toHaveLength(8);
    expect(lane.state.loading).toBe(0);
    expect(batches.stats(uuid(1))).toMatchObject({ inFlight: 0, queued: 0 });
  });

  it('two events do not share a batch: each is bounded by its own lane', async () => {
    const { c, lane, engines, m, game, gate, batches } = harness(30);
    const other = manager(game, uuid(3), uuid(4), gate, batches);
    const others = addTables(game, other, 5000, 30);
    for (const e of others) e.start.mockImplementation(async () => void (await e.ready));
    for (const e of engines) m.startManagedTableEngine(e, 'Tournament.resume_table_error');
    for (const e of others) other.startManagedTableEngine(e, 'Tournament.resume_table_error');
    await c.advance(0);
    expect(lane.state.loading).toBe(8);
    expect(others.filter((e) => e.start.mock.calls.length > 0)).toHaveLength(8);
  });

  it('the order never reads who is seated (CLAUDE.md 10.5)', () => {
    const source = readFileSync(
      fileURLToPath(new URL('./eventTableOpenBatches.ts', import.meta.url)),
      'utf8'
    );
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    expect(code).not.toMatch(/is_horse|isHorse|humansSeated|human/i);
    expect(code).not.toMatch(/^import /m);
  });

  it('the real start path asks for the event batch before the process-wide wave', () => {
    const source = readFileSync(
      fileURLToPath(new URL('./TournamentManagerBase.ts', import.meta.url)),
      'utf8'
    );
    const start = source.indexOf('protected async awaitTableOpeningWave(');
    const body = source.slice(start, source.indexOf('\n  }\n', start));
    const eventAt = body.indexOf('this.eventTableOpenBatches().acquire(this.tournamentId');
    const waveAt = body.indexOf('this.tableOpenGate().acquire(');
    expect(eventAt).toBeGreaterThan(0);
    expect(waveAt).toBeGreaterThan(eventAt);
  });
});
