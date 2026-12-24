import { AsyncLocalStorage } from 'node:async_hooks';
import { runWithEventDbPriority } from './eventDatabaseBulkhead.js';

/**
 * Priority tiers for the per-tournament `R(id)` (`ca:tournament-rebuy-lane:v1:<id>`)
 * in-process admission coordinator:
 *  - `0` (`seat_move` / `table_break`): `fn_move_tournament_player`, `fn_f06_begin_break`,
 *    `fn_f06_request_park`. Strictly preempts Priority 1 and Priority 2 and runs under
 *    `runWithEventDbPriority('high', ...)`.
 *  - `1` (`critical_lifecycle`): `fn_eliminate_tournament_player_atomic`,
 *    `fn_decline_tournament_rebuy`, `fn_seat_late_registrant`,
 *    `fn_close_tournament_entry_window`. Strictly preempts Priority 2.
 *  - `2` (`horse_purchase_or_registration`): Horse add-ons, Horse rebuys, and
 *    `TournamentRecurringService` Horse registrations (`concurrency = 1` per tournament).
 *    Queues in memory holding 0 PostgREST `db_pool` slots while waiting, leaving human
 *    browser PostgREST calls behind at most 1 active Horse transaction in Postgres.
 */
export type TournamentLanePriority = 0 | 1 | 2;

export interface TournamentLaneRunOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  label?: string;
}

interface LaneWaiter {
  readonly priority: TournamentLanePriority;
  readonly enqueuedAt: number;
  readonly signal?: AbortSignal;
  readonly resolve: (release: () => void) => void;
  readonly reject: (reason: unknown) => void;
  onAbort?: () => void;
  timeoutTimer?: ReturnType<typeof setTimeout>;
  settled: boolean;
}

interface TournamentLaneState {
  readonly inFlightByPriority: [number, number, number];
  readonly queues: [LaneWaiter[], LaneWaiter[], LaneWaiter[]];
}

export interface TournamentLaneSnapshotEntry {
  tournamentId: string;
  inFlight: number;
  inFlightByPriority: [number, number, number];
  queuedByPriority: [number, number, number];
}

export interface TournamentLaneCoordinatorSnapshot {
  activeTournaments: number;
  abortedWhileQueuedTotal: number;
  timedOutWhileQueuedTotal: number;
  admittedByPriorityTotal: [number, number, number];
  entries: TournamentLaneSnapshotEntry[];
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function normalizeTournamentKey(tournamentId: string): string {
  const trimmed = String(tournamentId ?? '').trim();
  return UUID_RE.test(trimmed) ? trimmed.toLowerCase() : trimmed;
}

/**
 * Per-tier concurrency bounds per tournament:
 * - Priority 2 (`horse_purchase_or_registration`) is strictly `concurrency = 1` and only
 *   dispatches when zero Priority-0 and zero Priority-1 operations are in flight or queued.
 * - Priority 1 (`critical_lifecycle`) dispatches up to 2 in flight when zero Priority-0
 *   operations are in flight or queued, immediately freezing queued Priority-2 work.
 * - Priority 0 (`seat_move` / `table_break`) dispatches immediately (up to 2 pipelined in
 *   flight per tournament) without waiting in memory for an already-sent Priority-2 HTTP
 *   round-trip to return, overlapping wire transit while freezing all new Priority-1/2 work.
 */
const PRIORITY_MAX_CONCURRENCY: readonly [number, number, number] = [2, 2, 1];
const activeCoordinatorTournamentStorage = new AsyncLocalStorage<string>();

const PRIORITY_0_RPCS = new Set([
  'fn_move_tournament_player',
  'fn_f06_begin_break',
  'fn_f06_request_park',
]);

const PRIORITY_1_RPCS = new Set([
  'fn_eliminate_tournament_player_atomic',
  'fn_decline_tournament_rebuy',
  'fn_seat_late_registrant',
  'fn_close_tournament_entry_window',
]);

const PRIORITY_2_HORSE_REG_RPCS = new Set([
  'fn_register_horse_for_tournament_to_target',
  'fn_register_horse_for_tournament',
]);

function extractRpcNameFromInput(input: unknown): string | null {
  const raw =
    typeof input === 'string'
      ? input
      : input &&
          typeof input === 'object' &&
          'url' in input &&
          typeof (input as { url?: unknown }).url === 'string'
        ? (input as { url: string }).url
        : null;
  if (!raw) return null;
  const idx = raw.indexOf('/rest/v1/rpc/');
  if (idx === -1) return null;
  const after = raw.slice(idx + '/rest/v1/rpc/'.length);
  const end = after.search(/[?#/]/);
  const fnName = (end === -1 ? after : after.slice(0, end)).trim();
  return fnName.length > 0 ? fnName : null;
}

export class TournamentLaneCoordinator {
  private readonly lanes = new Map<string, TournamentLaneState>();
  private readonly managedTournaments = new Set<string>();
  private abortedWhileQueuedTotal = 0;
  private timedOutWhileQueuedTotal = 0;
  private readonly admittedByPriorityTotal: [number, number, number] = [0, 0, 0];
  private readonly now: () => number;

  constructor(options: { now?: () => number } = {}) {
    this.now = options.now ?? (() => performance.now());
  }

  enableManagedTournament(tournamentId: string): void {
    const key = normalizeTournamentKey(tournamentId);
    if (key) this.managedTournaments.add(key);
  }

  disableManagedTournament(tournamentId: string): void {
    const key = normalizeTournamentKey(tournamentId);
    if (key) this.managedTournaments.delete(key);
  }

  isManagedTournament(tournamentId: string): boolean {
    const key = normalizeTournamentKey(tournamentId);
    return key ? this.managedTournaments.has(key) : false;
  }

  classifyTransportRpc(
    tournamentId: string,
    input: unknown,
    isTournamentManagerActor: boolean
  ): TournamentLanePriority | null {
    const fnName = extractRpcNameFromInput(input);
    if (!fnName) return null;
    if (PRIORITY_0_RPCS.has(fnName)) return 0;
    if (PRIORITY_2_HORSE_REG_RPCS.has(fnName)) return 2;
    if (!this.isManagedTournament(tournamentId)) return null;
    if (PRIORITY_1_RPCS.has(fnName)) return 1;
    if (fnName === 'process_tournament_rebuy' && isTournamentManagerActor) return 2;
    return null;
  }

  acquireFromTransport(
    tournamentId: string,
    priority: TournamentLanePriority,
    signal?: AbortSignal
  ): Promise<() => void> | (() => void) {
    const key = normalizeTournamentKey(tournamentId);
    if (!key || activeCoordinatorTournamentStorage.getStore() === key) {
      return () => {};
    }
    return this.acquire(key, priority, { signal });
  }

  async run<T>(
    tournamentId: string,
    priority: TournamentLanePriority,
    work: () => PromiseLike<T>,
    options: TournamentLaneRunOptions = {}
  ): Promise<T> {
    const key = normalizeTournamentKey(tournamentId);
    if (!key) {
      return priority === 0 ? await runWithEventDbPriority('high', work) : await work();
    }
    if (activeCoordinatorTournamentStorage.getStore() === key) {
      return priority === 0 ? await runWithEventDbPriority('high', work) : await work();
    }
    options.signal?.throwIfAborted();
    const release = await this.acquire(key, priority, options);
    try {
      return await activeCoordinatorTournamentStorage.run(key, async () => {
        if (priority === 0) {
          return await runWithEventDbPriority('high', work);
        }
        return await work();
      });
    } finally {
      release();
    }
  }

  acquire(
    tournamentId: string,
    priority: TournamentLanePriority,
    options: TournamentLaneRunOptions = {}
  ): Promise<() => void> | (() => void) {
    const key = normalizeTournamentKey(tournamentId);
    options.signal?.throwIfAborted();
    const state = this.getOrCreateState(key);

    if (this.canAdmitNow(state, priority)) {
      return this.grant(key, state, priority);
    }

    const queue = state.queues[priority];
    const enqueuedAt = this.now();
    return new Promise<() => void>((resolve, reject) => {
      const waiter: LaneWaiter = {
        priority,
        enqueuedAt,
        signal: options.signal,
        resolve,
        reject,
        settled: false,
      };

      const cancelWaiter = (reason: unknown, kind: 'abort' | 'timeout') => {
        if (waiter.settled) return;
        waiter.settled = true;
        this.cleanupWaiterHooks(waiter);
        const idx = queue.indexOf(waiter);
        if (idx >= 0) queue.splice(idx, 1);
        if (kind === 'abort') this.abortedWhileQueuedTotal++;
        else this.timedOutWhileQueuedTotal++;
        this.evictIfIdle(key, state);
        reject(reason);
      };

      if (options.signal) {
        waiter.onAbort = () =>
          cancelWaiter(options.signal!.reason ?? new Error('tournament_lane_aborted'), 'abort');
        options.signal.addEventListener('abort', waiter.onAbort, { once: true });
      }

      if (
        typeof options.timeoutMs === 'number' &&
        Number.isFinite(options.timeoutMs) &&
        options.timeoutMs > 0
      ) {
        const ms = Math.max(1, Math.floor(options.timeoutMs));
        waiter.timeoutTimer = setTimeout(() => {
          cancelWaiter(new Error('tournament_lane_queue_timeout'), 'timeout');
        }, ms);
        (waiter.timeoutTimer as { unref?: () => void }).unref?.();
      }

      queue.push(waiter);
    });
  }

  snapshot(): TournamentLaneCoordinatorSnapshot {
    const entries: TournamentLaneSnapshotEntry[] = [];
    for (const [tournamentId, state] of this.lanes) {
      const inFlight =
        state.inFlightByPriority[0] + state.inFlightByPriority[1] + state.inFlightByPriority[2];
      entries.push({
        tournamentId,
        inFlight,
        inFlightByPriority: [
          state.inFlightByPriority[0],
          state.inFlightByPriority[1],
          state.inFlightByPriority[2],
        ],
        queuedByPriority: [state.queues[0].length, state.queues[1].length, state.queues[2].length],
      });
    }
    return {
      activeTournaments: this.lanes.size,
      abortedWhileQueuedTotal: this.abortedWhileQueuedTotal,
      timedOutWhileQueuedTotal: this.timedOutWhileQueuedTotal,
      admittedByPriorityTotal: [
        this.admittedByPriorityTotal[0],
        this.admittedByPriorityTotal[1],
        this.admittedByPriorityTotal[2],
      ],
      entries,
    };
  }

  private getOrCreateState(key: string): TournamentLaneState {
    let state = this.lanes.get(key);
    if (!state) {
      state = {
        inFlightByPriority: [0, 0, 0],
        queues: [[], [], []],
      };
      this.lanes.set(key, state);
    }
    return state;
  }

  private canAdmitNow(state: TournamentLaneState, priority: TournamentLanePriority): boolean {
    if (priority === 0) {
      return (
        state.queues[0].length === 0 && state.inFlightByPriority[0] < PRIORITY_MAX_CONCURRENCY[0]
      );
    }
    if (priority === 1) {
      return (
        state.inFlightByPriority[0] === 0 &&
        state.queues[0].length === 0 &&
        state.queues[1].length === 0 &&
        state.inFlightByPriority[1] < PRIORITY_MAX_CONCURRENCY[1]
      );
    }
    return (
      state.inFlightByPriority[0] === 0 &&
      state.inFlightByPriority[1] === 0 &&
      state.queues[0].length === 0 &&
      state.queues[1].length === 0 &&
      state.queues[2].length === 0 &&
      state.inFlightByPriority[2] < PRIORITY_MAX_CONCURRENCY[2]
    );
  }

  private canPumpTier(state: TournamentLaneState, priority: TournamentLanePriority): boolean {
    if (state.queues[priority].length === 0) return false;
    if (priority === 0) {
      return state.inFlightByPriority[0] < PRIORITY_MAX_CONCURRENCY[0];
    }
    if (priority === 1) {
      return (
        state.inFlightByPriority[0] === 0 &&
        state.queues[0].length === 0 &&
        state.inFlightByPriority[1] < PRIORITY_MAX_CONCURRENCY[1]
      );
    }
    return (
      state.inFlightByPriority[0] === 0 &&
      state.inFlightByPriority[1] === 0 &&
      state.queues[0].length === 0 &&
      state.queues[1].length === 0 &&
      state.inFlightByPriority[2] < PRIORITY_MAX_CONCURRENCY[2]
    );
  }

  private grant(
    key: string,
    state: TournamentLaneState,
    priority: TournamentLanePriority
  ): () => void {
    state.inFlightByPriority[priority]++;
    this.admittedByPriorityTotal[priority]++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      state.inFlightByPriority[priority] = Math.max(0, state.inFlightByPriority[priority] - 1);
      this.pump(key, state);
      this.evictIfIdle(key, state);
    };
  }

  private pump(key: string, state: TournamentLaneState): void {
    for (const tier of [0, 1, 2] as const) {
      while (this.canPumpTier(state, tier)) {
        const waiter = state.queues[tier].shift();
        if (!waiter) break;
        if (waiter.settled) continue;
        if (waiter.signal?.aborted) {
          waiter.settled = true;
          this.cleanupWaiterHooks(waiter);
          this.abortedWhileQueuedTotal++;
          waiter.reject(waiter.signal.reason ?? new Error('tournament_lane_aborted'));
          continue;
        }
        waiter.settled = true;
        this.cleanupWaiterHooks(waiter);
        const release = this.grant(key, state, tier);
        waiter.resolve(release);
      }
    }
  }

  private cleanupWaiterHooks(waiter: LaneWaiter): void {
    if (waiter.onAbort && waiter.signal) {
      waiter.signal.removeEventListener('abort', waiter.onAbort);
      waiter.onAbort = undefined;
    }
    if (waiter.timeoutTimer !== undefined) {
      clearTimeout(waiter.timeoutTimer);
      waiter.timeoutTimer = undefined;
    }
  }

  private evictIfIdle(key: string, state: TournamentLaneState): void {
    if (
      state.inFlightByPriority[0] === 0 &&
      state.inFlightByPriority[1] === 0 &&
      state.inFlightByPriority[2] === 0 &&
      state.queues[0].length === 0 &&
      state.queues[1].length === 0 &&
      state.queues[2].length === 0
    ) {
      if (this.lanes.get(key) === state) {
        this.lanes.delete(key);
      }
    }
  }
}

export const tournamentLaneCoordinator = new TournamentLaneCoordinator();
