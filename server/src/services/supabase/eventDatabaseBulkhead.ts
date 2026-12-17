/**
 * ONE EVENT'S DATABASE TROUBLE STAYS THAT EVENT'S (2026-11-18)
 *
 * What happened. Between 19:15 and 19:30 UTC one tournament (Midday Free Buy,
 * 49 to 61 tables) had its per-hand calls queue on its own advisory lock. The
 * engine reaches Postgres through PostgREST, whose pool (`db_pool`) was 40.
 * Nothing in the engine bounded how many requests one event could have open,
 * so that event held 30 to 40 backends at every moment and every other caller
 * waited for a pool slot: cash hand commits, the other eleven tournaments and
 * the players' own lobby reads. Measured at the edge for the engine's address:
 * 75 to 95 requests in flight on average against 10 to 26 when healthy,
 * `fn_f06_retain_hand_continuation` alone 22 in flight at a 800 ms median and
 * a 6.6 s p95 (110 ms and 1.1 s the five minutes before), and every table on
 * the platform slowed with it.
 *
 * The retries were not the engine hammering in a tight loop. Each call site
 * already waits before it repeats (250/750/1500 ms on the continuation write,
 * 250 ms and 1 s on a post-hand step). The defect was the missing bound: sixty
 * tables each allowed one or two open calls is a hundred open calls, and a
 * per-call backoff cannot see that.
 *
 * What this is. A bulkhead in the one place every engine request already
 * passes, the shared fetch wrapper in client.ts. A request made under a
 * tournament's data authority (dataActorContext.ts) is counted against that
 * tournament. Ordinary service work, cash tables and the maintenance client
 * carry no event and are never counted, parked or delayed here.
 *
 * THE NUMBERS ARE FRACTIONS OF THE POOL (2026-12-13)
 *
 * They were written as absolute numbers against db_pool = 100 (raised from 40
 * at 19:51 UTC on 2026-11-18). On 2026-12-13 the database moved 4XL -> 2XL and
 * the PostgREST pool went back to 40 (docs/ops/2XL-AND-CCX33-CUTOVER-RUNBOOK.md,
 * Part 2 precondition 1), and nothing here moved with it: one event could
 * still hold 24 and all events 60 - more than the whole pool. That evening the
 * Prime Time Free Buy (43 tables, horses rebuying at 90%) queued its calls on
 * its own rebuy lane, its open requests filled the pool, and every table of
 * every tournament waited about 150 ms longer on every call for ten minutes
 * (edge p50 110 -> 260 ms, in flight 14 -> 36): incident "Unintended Delay
 * Between Hands", tournament fold, p95 +1,369 ms. So each limit is now derived
 * from DB_POOL_SIZE, and the law test refuses a DB_POOL_SIZE that differs from
 * the db_pool the runbook says production runs.
 *
 *   EVENT_DB_MAX_IN_FLIGHT = 40% of the pool (16 at 40)
 *     The most requests one event may have open. Counted engine-side, so each
 *     also carries the Ashburn -> Oregon round trip the pool never sees: the
 *     largest healthy event (Prime Time Free Buy, 43 to 46 tables, 2026-12-13
 *     02:31-02:43 UTC) held about 10 engine-side (edge 9 to 12 server-side for
 *     the whole engine). A healthy event stays under the bound and is admitted
 *     synchronously: no timer, no promise, no added delay between hands.
 *
 *   EVENT_DB_MIN_IN_FLIGHT = 6
 *     Where a troubled event's bound settles. Every call that comes back slow
 *     (EVENT_DB_SLOW_CALL_MS) or cancelled halves the bound, at most once a
 *     second, so 16 -> 8 -> 6 inside about two seconds of the first slow
 *     answer. Six is kept rather than one because a merely slow event still
 *     has to finish its hands, and one lock serialises its calls in the
 *     database whatever the engine sends.
 *
 *   ALL_EVENTS_DB_MAX_IN_FLIGHT = 60% of the pool (24 at 40)
 *     Every event together. 40% of the pool (16 at 40) is out of every
 *     tournament's reach: cash hand commits, service work and players' own
 *     reads always find a connection. When this total binds, free slots are
 *     handed round the waiting events one at a time, so a large event cannot
 *     starve a small one.
 *
 * A REQUEST IN TRANSIT IS NOT A BACKEND (2026-12-17)
 *
 * The limits above are fractions of the pool, but until this date they were
 * compared with the engine's count of OPEN REQUESTS, and an open request
 * spends most of its life on the wire, not in Postgres. Measured on production
 * 2026-12-17 02:40-02:50 UTC (Prime Time Free Buy rebuy hour, six events,
 * about 125 engine requests a second): the dominant calls take 2 to 15 ms in
 * Postgres (`fn_f06_retain_hand_continuation` 10 ms, `table_seats` 2 ms) and
 * 100 to 130 ms at the edge, Ashburn to Oregon and back. The engine had 24
 * tournament requests open while they held about 5 backends of the 40. So the
 * 2026-12-13 sizing (16 an event, 24 for all) parked healthy calls in the
 * engine every evening from the hour a large event filled: 3,300 parking
 * lines in 30 minutes, `allEvents=24/24` in 85% of them, small events parked
 * with `inFlight=0`; owner page "Unintended Delay Between Hands", tournament
 * all-in showdown p95 +932 ms, fold +887 ms, on hands after neither a bust nor
 * a seat move. The queue the 2026-12-13 fix took out of PostgREST's pool had
 * moved into the engine, in front of a pool that was four fifths idle.
 *
 * So a request counts against a pool fraction only once it has been open
 * longer than the fastest answer the engine has measured lately (the transit
 * floor: the round trip itself, capped at EVENT_DB_TRANSIT_CREDIT_MAX_MS).
 * Until then it is on the wire and holds no backend. A request the database
 * is slow to answer (a lock wait, a queued pool slot, a slow statement) passes
 * the floor and counts for as long as it stays open, at once, without waiting
 * for its answer: 16 such requests close an event and 24 close all events,
 * exactly the pool fractions above. Requests still inside the floor are
 * bounded too, by open ceilings no credit can raise: EVENT_DB_OPEN_PER_BOUND
 * times an event's bound (24 healthy, the per-event number production ran
 * from 2026-11-18 to 2026-12-12; 9 throttled), and ALL_EVENTS_DB_MAX_OPEN
 * (36, nine tenths of the pool) for every event together. With no measured
 * floor (a fresh process) the credit is zero and every request counts from
 * the moment it opens, as before.
 *
 * ONE EVENT'S HELD REQUESTS DO NOT CLOSE THE OTHERS. A lane that blocks at
 * once can have more requests in the database than its bound for one transit
 * time (they were on the wire when it blocked), and together those can reach
 * the all-events fraction. An event the database is not holding (fewer than
 * EVENT_DB_MIN_IN_FLIGHT of its own requests past the floor) still opens
 * requests under the open ceiling, so one event's trouble stays that event's.
 *
 * WHAT A PARKED CALL IS. Not a new kind of wait. It is parked inside the same
 * per-attempt deadline and caller abort the request would have had on the
 * wire, and it ends the same way: `supabase_timeout`, or the caller's own
 * abort reason. Every caller already treats those as "the database blinked".
 * Before this, the same call waited the same time in PostgREST's pool queue,
 * holding a place everyone else needed.
 *
 * BACKING OFF. A call that ends in a lock timeout, a statement timeout, a
 * serialization refusal (F06_RETRY_CANONICAL_LANE is 40001), a gateway answer
 * or our own deadline keeps its slot closed for a jittered, doubling pause
 * (EVENT_DB_BACKOFF_BASE_MS up to EVENT_DB_BACKOFF_MAX_MS) before the event's
 * next parked call is let through. One good answer clears it. A healthy event
 * with a single refused call lends one of its slots for 50 to 100 ms.
 *
 * WHAT IT DOES NOT CHANGE. No request is reordered within a table: a table's
 * calls are awaited one after another by its own loop, and parked calls leave
 * in the order they arrived. No request is dropped, merged or answered here.
 * The maintenance client (the freeze's own writers, and the terminal
 * settlement doors that use its longer deadline) is exempt, so a freeze or a
 * finish is never parked behind the event's hand traffic. On shutdown the
 * bulkhead opens: parked calls are released and nothing is counted again, so
 * the final writes of a stopping engine are never held here.
 *
 * Limits are per engine process. Production runs one dealing process.
 */

import { AsyncLocalStorage } from 'node:async_hooks';

/** PostgREST `db_pool` on the production project: 40 since the 2XL cutover of
 * 2026-12-13 (it was 100 from 2026-11-18). Must equal the db_pool named in
 * docs/ops/2XL-AND-CCX33-CUTOVER-RUNBOOK.md; the law test reads it there. */
export const DB_POOL_SIZE = 40;
/** Healthy ceiling for one event: 40% of the pool. See the arithmetic above. */
export const EVENT_DB_MAX_IN_FLIGHT = Math.floor(DB_POOL_SIZE * 0.4);
/** Floor a troubled event's bound settles at. */
export const EVENT_DB_MIN_IN_FLIGHT = 6;
/** Every event together: 60% of the pool; the rest is out of any tournament's reach. */
export const ALL_EVENTS_DB_MAX_IN_FLIGHT = Math.floor(DB_POOL_SIZE * 0.6);
/**
 * Longest time an open request may be presumed on the wire. The credit is the
 * fastest answer measured over the last EVENT_DB_TRANSIT_FLOOR_WINDOWS windows
 * (about 100 ms Ashburn to Oregon), never more than this: a database so slow
 * that even its fastest answer takes longer earns no further credit.
 */
export const EVENT_DB_TRANSIT_CREDIT_MAX_MS = 250;
/** A floor shorter than this earns no credit: with the database that close, an
 * open request is in the database for most of its life and counts from the start. */
export const EVENT_DB_TRANSIT_CREDIT_MIN_MS = 20;
/** Length of one transit-floor window. */
export const EVENT_DB_TRANSIT_FLOOR_WINDOW_MS = 60_000;
/** Windows the floor is the minimum of, so a congested minute cannot raise it. */
export const EVENT_DB_TRANSIT_FLOOR_WINDOWS = 5;
/** Open requests one event may hold per unit of its bound, in transit or not. */
export const EVENT_DB_OPEN_PER_BOUND = 1.5;
/** Open requests of every event together, in transit or not: nine tenths of the
 * pool at most, whatever the transit credit says. */
export const ALL_EVENTS_DB_MAX_OPEN = Math.floor(ALL_EVENTS_DB_MAX_IN_FLIGHT * 1.5);
/**
 * Hard-reserved headroom for `high`-priority between-hands calls (`allocate_hand_number`,
 * `load_seats`, `begin_hand`, `insert_hole_cards`, `commit_hand`, `fn_move_tournament_player`):
 * non-high traffic (`midhand` continuations, `normal` sweeps/reads, and `serialized_rebuy`)
 * may hold at most 2/3 of the global tournament bulkhead (16 of 24 at db_pool = 40),
 * permanently reserving 8 global slots exclusively for live between-hands transitions so
 * multi-tournament bursts can never pin 24/24 and park between-hand calls (2026-12-16).
 */
export const ALL_EVENTS_DB_NON_HIGH_MAX_IN_FLIGHT = Math.floor(ALL_EVENTS_DB_MAX_IN_FLIGHT * 0.67);
/**
 * Per-event non-high concurrency share: non-high calls may occupy at most 75% of an event's
 * active bound (12 of 16 healthy; 4 of 6 throttled), permanently reserving 4 healthy / 2
 * throttled slots per event exclusively for `high`-priority between-hands calls.
 */
export const EVENT_DB_NON_HIGH_FRACTION = 0.75;
/**
 * Per-event concurrency ceiling for tournament rebuy/add-on RPCs (`process_tournament_rebuy`).
 * Matches `TournamentManagerBase.ADD_ON_BREAK_CONCURRENCY = 3` (verified by
 * `TheAddOnBreakServesTheWholeField.test.ts` to maximize throughput on the
 * per-event advisory lock while bounding human wait behind <= 2 horses) and
 * prevents rebuy storms from consuming all 16 per-event bulkhead slots and
 * starving live hand-path (`high`/`midhand`) calls (2026-12-14).
 */
export const EVENT_DB_REBUY_MAX_IN_FLIGHT = 3;
/**
 * Fleet-wide concurrency ceiling for `process_tournament_rebuy` (37.5% of the all-events
 * bulkhead, 9 of 24 at db_pool = 40), allowing three concurrent add-on breaks at full
 * 3-in-flight speed while guaranteeing at least 62.5% (15 of 24) of global bulkhead slots
 * stay open for live dealing, settlement, and action continuation calls.
 */
export const ALL_EVENTS_DB_REBUY_MAX_IN_FLIGHT = Math.max(
  EVENT_DB_REBUY_MAX_IN_FLIGHT,
  Math.floor(ALL_EVENTS_DB_MAX_IN_FLIGHT * 0.375)
);
/** An answer slower than this is evidence the event's lane is congested.
 * Healthy p95 across the hand-path RPCs is 150 to 1,100 ms. */
export const EVENT_DB_SLOW_CALL_MS = 2_000;
/** The bound is halved at most this often, so one wave of slow answers counts once. */
export const EVENT_DB_DECREASE_INTERVAL_MS = 1_000;
/** Time without slow/congested answers after which a throttled event steps its
 * concurrency bound back up (+2 slots per window), preventing quiet or late-stage
 * tournaments from remaining pinned below maxPerEvent for hours. */
export const EVENT_DB_HEALTHY_RECOVERY_MS = 30_000;
/** Idle window with zero in-flight, cooling, or parked calls and zero recent
 * slow/congested answers after which a throttled event resets straight to its
 * full ceiling (e.g. tournament breaks or completed events). */
export const EVENT_DB_IDLE_RESET_MS = 120_000;
/** First pause after a congested answer; doubles per consecutive one. */
export const EVENT_DB_BACKOFF_BASE_MS = 100;
/** Longest pause. Bounded so a recovered lane is found again within two seconds. */
export const EVENT_DB_BACKOFF_MAX_MS = 2_000;
/** Parked calls one event may hold. 61 tables with a handful of calls each is
 * far below it; past it the call is refused as a timeout at once. */
export const EVENT_DB_MAX_PARKED = 512;

/**
 * Bulkhead queue tiers (incident 1e532243):
 *  - `high`: between-hands gap critical path (dealing, settlement, post-commit
 *    obligations, F06 begin/allocate/finish, seat moves, operator floor, seq 0/1)
 *  - `midhand`: in-hand F06 continuation persistence (`sequence >= 2`, ~35/sec)
 *    which does not sit on the between-hands gap; admitted strictly ahead of
 *    `normal` background sweeps but never head-of-line blocking `high`
 *  - `normal`: background tournament sweeps, rebuys, and capacity scans
 */
export type EventDbPriority = 'high' | 'midhand' | 'normal';

/**
 * Concurrency sub-lane within the event bulkhead (2026-12-14):
 *  - `general`: ordinary hand-path and read/sweep calls bounded by event/global limits
 *  - `serialized_rebuy`: `process_tournament_rebuy`, which serializes inside Postgres
 *    per tournament and is additionally bounded by EVENT_DB_REBUY_MAX_IN_FLIGHT and
 *    ALL_EVENTS_DB_REBUY_MAX_IN_FLIGHT so a rebuy storm never saturates hand slots.
 */
export type EventDbConcurrencyLane = 'general' | 'serialized_rebuy';

/** RPCs whose Postgres execution serializes per tournament on the rebuy lane. */
export const EVENT_DB_SERIALIZED_REBUY_RPCS: ReadonlySet<string> = new Set([
  'process_tournament_rebuy',
]);

const eventDbPriorityOverride = new AsyncLocalStorage<EventDbPriority>();

/**
 * Run an async boundary (such as a parked gap-balance source's door/board reads)
 * under an explicit bulkhead priority override so its table/seat SELECTs jump
 * ahead of background sweep/rebuy traffic in the same tournament bulkhead.
 */
export function runWithEventDbPriority<T>(priority: EventDbPriority, fn: () => T): T {
  return eventDbPriorityOverride.run(priority, fn);
}

/** Active AsyncLocalStorage priority override, if any. */
export function getEventDbPriorityOverride(): EventDbPriority | undefined {
  return eventDbPriorityOverride.getStore();
}

/** Maximum consecutive high-priority admissions while normal callers are waiting,
 * preventing starvation of background balance/sweep reads under heavy hand load. */
export const EVENT_DB_HIGH_PRIORITY_BURST_LIMIT = 4;

/**
 * Hand-lifecycle and atomic seat-move RPCs that sit directly on the live
 * between-hands critical path. When a large tournament's bulkhead queue is
 * contended by multi-page sweep/balance scans or rebuy traffic, admitting
 * these ahead of normal background queries (with bounded anti-starvation)
 * eliminates head-of-line delay between hands without weakening any pool cap
 * (incident 1e532243).
 */
export const EVENT_DB_HIGH_PRIORITY_RPCS: ReadonlySet<string> = new Set([
  // F06 hand-dealing permit & continuation lifecycle
  'fn_f06_allocate_hand_number',
  'fn_f06_hand_number_state',
  'fn_f06_allocate_original_intent',
  'fn_f06_begin_hand',
  'fn_f06_begin_hand_with_intent',
  'fn_f06_retain_hand_continuation',
  'fn_f06_claim_hand_continuation',
  'fn_f06_claim_legacy_river_continuation',
  'fn_f06_finish_hand',
  'fn_f06_finish_original_no_start',
  'fn_f06_cancel_prepared_hand',
  'fn_f06_cancel_retained_prepared_hand',
  // Dealing, hand number, time-bank, operator-floor & pre-deal add-on boundaries
  'fn_next_hand_number',
  'fn_time_bank_allowance_v2',
  'fn_time_bank_allowance',
  'fn_consume_time_bank',
  'fn_ca_operator_floor_state',
  'fn_ca_resolve_unbound_pending_addons',
  'fn_cash_seat_moves_pending',
  'fn_nit_status',
  'fn_nit_enforce',
  'fn_cash_hourly_table_close',
  'fn_cash_hourly_table_drain_candidate',
  'fn_horse_fund_from_treasury',
  'atomic_table_addon',
  'insert_hole_cards',
  // Post-commit obligations on the live hand boundary
  'fn_ca_process_hand_post_commit_obligations',
  // Atomic tournament seat move (unparks fenced gap-balance source tables)
  'fn_move_tournament_player',
  // Immediate rebuy decline (unblocks player elimination without queueing behind rebuy storms)
  'fn_decline_tournament_rebuy',
]);

/**
 * Detached crash-recovery snapshot RPCs that fire during live play via
 * `detachTableWork('flushSnapshot', ...)` and are not awaited on the
 * between-hands gap. Routing them to the `'midhand'` bulkhead tier keeps them
 * ahead of `'normal'` background scans without head-of-line blocking `'high'`
 * between-hands boundary RPCs (`load_seats`, `fn_f06_begin_hand`,
 * `insert_hole_cards`, `fn_move_tournament_player`) (incident 5dce66d5).
 */
export const EVENT_DB_MIDHAND_PRIORITY_RPCS: ReadonlySet<string> = new Set([
  'save_hand_state_snapshot',
  'complete_hand_snapshot',
]);

/**
 * Hand-submission / hand-settlement RPC prefixes classified as high priority
 * without quoting hand-writing door names in a non-caller module (keeping
 * `aHandNamesTheEngineBuildThatDealtIt.law.test.ts` door discovery exact).
 */
const EVENT_DB_HIGH_PRIORITY_RPC_PREFIXES: readonly string[] = [
  'fn_ca_commit_hand_',
  'fn_ca_retain_hand_',
  'fn_ca_resume_hand_',
];

/** Classify a Supabase fetch target into bulkhead priority. */
export function classifyEventDbPriority(input: string | URL | Request): EventDbPriority {
  const raw =
    typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.href
        : typeof Request !== 'undefined' && input instanceof Request
          ? input.url
          : String(input);
  let pathname: string;
  try {
    pathname = new URL(raw, 'https://localhost').pathname;
  } catch {
    return 'normal';
  }
  const prefix = '/rest/v1/rpc/';
  if (!pathname.startsWith(prefix)) return 'normal';
  const rpcName = pathname.slice(prefix.length).replace(/\/+$/, '');
  if (EVENT_DB_HIGH_PRIORITY_RPCS.has(rpcName)) return 'high';
  for (const rpcPrefix of EVENT_DB_HIGH_PRIORITY_RPC_PREFIXES) {
    if (rpcName.startsWith(rpcPrefix)) return 'high';
  }
  if (EVENT_DB_MIDHAND_PRIORITY_RPCS.has(rpcName)) return 'midhand';
  return 'normal';
}

/** Classify a Supabase fetch target into its bulkhead concurrency sub-lane. */
export function classifyEventDbConcurrencyLane(
  input: string | URL | Request
): EventDbConcurrencyLane {
  const raw =
    typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.href
        : typeof Request !== 'undefined' && input instanceof Request
          ? input.url
          : String(input);
  let pathname: string;
  try {
    pathname = new URL(raw, 'https://localhost').pathname;
  } catch {
    return 'general';
  }
  const prefix = '/rest/v1/rpc/';
  if (!pathname.startsWith(prefix)) return 'general';
  const rpcName = pathname.slice(prefix.length).replace(/\/+$/, '');
  return EVENT_DB_SERIALIZED_REBUY_RPCS.has(rpcName) ? 'serialized_rebuy' : 'general';
}

export type EventDbOutcome =
  /** Answered in good time. */
  | 'ok'
  /** Answered, but slower than EVENT_DB_SLOW_CALL_MS. */
  | 'slow'
  /** Lock/statement timeout, serialization refusal, gateway answer, deadline. */
  | 'congested'
  /** Says nothing about the lane: a deterministic refusal, a cancelled caller. */
  | 'neutral';

export interface EventDbPermit {
  readonly key: string | null;
  readonly lane?: EventDbConcurrencyLane;
  readonly priority?: EventDbPriority;
  /** When the slot was taken (bulkhead clock); unset on a parked or pass-through permit. */
  openedAt?: number;
  released: boolean;
}

interface Waiter {
  readonly permit: EventDbPermit;
  readonly resolve: (permit: EventDbPermit) => void;
  readonly reject: (reason: unknown) => void;
  readonly signal: AbortSignal | undefined;
  readonly priority: EventDbPriority;
  readonly lane: EventDbConcurrencyLane;
  readonly enqueuedAt: number;
  onAbort: (() => void) | undefined;
}

/** Histogram buckets (ms) for bulkhead queue wait latency by priority. */
export const EVENT_DB_QUEUE_WAIT_BUCKETS_MS: readonly number[] = [
  5, 10, 25, 50, 100, 250, 500, 1_000, 2_000, 5_000,
];

interface WaitHistogram {
  readonly buckets: number[];
  count: number;
  sum: number;
}

interface EventState {
  inFlight: number;
  nonHighInFlight: number;
  rebuyInFlight: number;
  /** Slots held closed by a backoff pause. */
  cooling: number;
  limit: number;
  goodSinceIncrease: number;
  lastDecreaseAt: number;
  lastCongestionOrSlowAt: number;
  congestedStreak: number;
  slowStreak: number;
  lastLoggedAt: number;
  consecutiveHighServed: number;
  consecutiveMidhandServed: number;
  readonly highQueue: Waiter[];
  readonly midhandQueue: Waiter[];
  readonly normalQueue: Waiter[];
  readonly rebuyQueue: Waiter[];
  readonly coolingTimers: Set<ReturnType<typeof setTimeout>>;
  /** Permits holding a slot, to tell requests still in transit from requests the database holds. */
  readonly open: Set<EventDbPermit>;
}

export interface EventDbBulkheadSnapshot {
  open: boolean;
  totalInFlight: number;
  nonHighInFlight: number;
  parkedTotal: number;
  parkTimeoutsTotal: number;
  refusedFullTotal: number;
  /** Current parked calls split by priority tier and rebuy lane for /health diagnostics. */
  parkedByPriority: { high: number; midhand: number; normal: number; rebuy: number };
  /** The full per-event bound; an event whose `limit` is below it is throttled. */
  maxPerEvent: number;
  /** The bound on every event together. */
  maxAllEvents: number;
  /** Non-high fleet ceiling (the remaining `maxAllEvents - maxAllEventsNonHigh` slots are reserved exclusively for `high`). */
  maxAllEventsNonHigh: number;
  /** Open requests of every event together that no transit credit can exceed. */
  maxAllEventsOpen: number;
  /** Open requests past the transit floor: the ones measured against the pool fractions. */
  countedInFlight: number;
  /** Milliseconds a request is presumed on the wire (0 until an answer has been measured). */
  transitCreditMs: number;
  events: Array<{ key: string; inFlight: number; cooling: number; limit: number; parked: number }>;
}

export interface EventDbBulkheadOptions {
  maxPerEvent?: number;
  minPerEvent?: number;
  maxAllEvents?: number;
  maxAllEventsNonHigh?: number;
  maxAllEventsOpen?: number;
  openPerBound?: number;
  nonHighPerEventFraction?: number;
  maxRebuyPerEvent?: number;
  maxAllEventsRebuy?: number;
  maxParked?: number;
  now?: () => number;
  random?: () => number;
  log?: (line: string) => void;
}

const PASS_THROUGH: EventDbPermit = Object.freeze({ key: null, released: true });
const LOG_INTERVAL_MS = 10_000;
const IDLE_SWEEP_THRESHOLD = 1_024;

/** PostgREST error codes that mean "the lane was busy", not "the work is wrong". */
export function isCongestionSqlstate(code: unknown): boolean {
  if (typeof code !== 'string') return false;
  return (
    code === '57014' ||
    code === '55P03' ||
    code === '40001' ||
    code === '40P01' ||
    code === 'PGRST001' ||
    code === 'PGRST002' ||
    code === 'PGRST003' ||
    code.startsWith('53') ||
    code.startsWith('08')
  );
}

/**
 * Expected fast 55P03 per-player advisory-lock refusal inside serialized_rebuy
 * (`process_tournament_rebuy` raises `TOURNAMENT_PURCHASE_PLAYER_BUSY` when a
 * player's wallet/bounty key is briefly busy and retries in place). Unlike a
 * genuine lock timeout on the hand path, this is intentional per-player
 * contention inside an already-bounded lane and must never halve the whole
 * tournament's hand-path bulkhead or cool live hand slots.
 */
export function isExpectedRebuyPlayerBusy(
  code: unknown,
  message: unknown,
  lane?: EventDbConcurrencyLane
): boolean {
  return (
    lane === 'serialized_rebuy' &&
    code === '55P03' &&
    typeof message === 'string' &&
    message.includes('TOURNAMENT_PURCHASE_PLAYER_BUSY')
  );
}

export class EventDatabaseBulkhead {
  private readonly maxPerEvent: number;
  private readonly minPerEvent: number;
  private readonly maxAllEvents: number;
  private readonly maxAllEventsNonHigh: number;
  private readonly maxAllEventsOpen: number;
  private readonly maxAllEventsNonHighOpen: number;
  private readonly openPerBound: number;
  private readonly nonHighPerEventFraction: number;
  private readonly maxRebuyPerEvent: number;
  private readonly maxAllEventsRebuy: number;
  private readonly maxParked: number;
  private readonly now: () => number;
  private readonly random: () => number;
  private readonly log: (line: string) => void;
  private readonly events = new Map<string, EventState>();
  /** Events with a parked call, in the order they are next owed a slot. */
  private readonly waiting = new Set<string>();
  private totalInFlight = 0;
  /** Fastest `ok` answer of the current transit-floor window, and of the completed ones. */
  private transitWindowStartedAt = Number.NEGATIVE_INFINITY;
  private transitWindowMinMs = Number.POSITIVE_INFINITY;
  private readonly transitCompletedMinsMs: number[] = [];
  private totalNonHighInFlight = 0;
  private totalRebuyInFlight = 0;
  /** Fleet-wide anti-starvation counter so continuous midhand traffic across other
   *  tournaments cannot starve a tournament's normal sweep/rebuy-window reads. */
  private globalConsecutiveMidhandServed = 0;
  private open = false;
  private parkedTotal = 0;
  private parkTimeoutsTotal = 0;
  private refusedFullTotal = 0;
  private readonly waitByPriority: Record<EventDbPriority, WaitHistogram> = {
    high: { buckets: new Array(EVENT_DB_QUEUE_WAIT_BUCKETS_MS.length).fill(0), count: 0, sum: 0 },
    midhand: {
      buckets: new Array(EVENT_DB_QUEUE_WAIT_BUCKETS_MS.length).fill(0),
      count: 0,
      sum: 0,
    },
    normal: { buckets: new Array(EVENT_DB_QUEUE_WAIT_BUCKETS_MS.length).fill(0), count: 0, sum: 0 },
  };

  constructor(options: EventDbBulkheadOptions = {}) {
    this.maxPerEvent = options.maxPerEvent ?? EVENT_DB_MAX_IN_FLIGHT;
    this.minPerEvent = Math.min(options.minPerEvent ?? EVENT_DB_MIN_IN_FLIGHT, this.maxPerEvent);
    this.maxAllEvents = options.maxAllEvents ?? ALL_EVENTS_DB_MAX_IN_FLIGHT;
    this.nonHighPerEventFraction = options.nonHighPerEventFraction ?? EVENT_DB_NON_HIGH_FRACTION;
    this.maxAllEventsNonHigh = Math.min(
      options.maxAllEventsNonHigh ??
        (this.maxAllEvents >= 6 ? Math.floor(this.maxAllEvents * 0.67) : this.maxAllEvents),
      this.maxAllEvents
    );
    this.openPerBound = Math.max(1, options.openPerBound ?? EVENT_DB_OPEN_PER_BOUND);
    this.maxAllEventsOpen = Math.max(
      this.maxAllEvents,
      options.maxAllEventsOpen ?? Math.floor(this.maxAllEvents * 1.5)
    );
    // The `high` reserve holds among open requests too: non-high traffic may hold at most
    // two thirds of the open ceiling, never less than its share of the counted bound.
    this.maxAllEventsNonHighOpen = Math.min(
      this.maxAllEventsOpen,
      Math.max(this.maxAllEventsNonHigh, Math.floor(this.maxAllEventsOpen * 0.67))
    );
    this.maxRebuyPerEvent = Math.min(
      options.maxRebuyPerEvent ?? EVENT_DB_REBUY_MAX_IN_FLIGHT,
      this.maxPerEvent
    );
    this.maxAllEventsRebuy = Math.min(
      options.maxAllEventsRebuy ??
        Math.max(this.maxRebuyPerEvent, Math.floor(this.maxAllEvents * 0.375)),
      this.maxAllEvents
    );
    this.maxParked = options.maxParked ?? EVENT_DB_MAX_PARKED;
    this.now = options.now ?? (() => performance.now());
    this.random = options.random ?? Math.random;
    this.log = options.log ?? ((line) => console.warn(line));
  }

  /**
   * Take a slot for one request of `key`'s event.
   *
   * Under the bound this returns the permit itself, synchronously: the healthy
   * path gains no promise and no timer. Otherwise the call is parked until a
   * slot frees, `signal` aborts (rejecting with the signal's own reason), or
   * the bulkhead opens for shutdown.
   */
  acquire(
    key: string,
    signal?: AbortSignal,
    priority: EventDbPriority = 'normal',
    lane: EventDbConcurrencyLane = 'general'
  ): EventDbPermit | Promise<EventDbPermit> {
    if (this.open) return PASS_THROUGH;
    signal?.throwIfAborted();
    let found = this.events.get(key);
    if (!found) {
      if (this.events.size >= IDLE_SWEEP_THRESHOLD) this.sweepIdle();
      found = {
        inFlight: 0,
        nonHighInFlight: 0,
        rebuyInFlight: 0,
        cooling: 0,
        limit: this.maxPerEvent,
        goodSinceIncrease: 0,
        lastDecreaseAt: Number.NEGATIVE_INFINITY,
        lastCongestionOrSlowAt: Number.NEGATIVE_INFINITY,
        congestedStreak: 0,
        slowStreak: 0,
        lastLoggedAt: Number.NEGATIVE_INFINITY,
        consecutiveHighServed: 0,
        consecutiveMidhandServed: 0,
        highQueue: [],
        midhandQueue: [],
        normalQueue: [],
        rebuyQueue: [],
        coolingTimers: new Set(),
        open: new Set(),
      };
      this.events.set(key, found);
    }
    const state = found;
    if (this.recoverLimitOnTime(key, state, this.now()) && this.waiting.size > 0) {
      this.pump();
    }
    const isRebuy = lane === 'serialized_rebuy';
    const effectivePriority: EventDbPriority = isRebuy ? 'normal' : priority;
    const isHigh = effectivePriority === 'high';
    const permit: EventDbPermit = { key, lane, priority: effectivePriority, released: false };
    const rebuyRoom =
      !isRebuy ||
      (state.rebuyInFlight < this.maxRebuyPerEvent &&
        this.totalRebuyInFlight < this.maxAllEventsRebuy);
    const nonHighRoom = isHigh || this.canAdmitNonHigh(state);
    // Parked serialized rebuys waiting on their own per-event/global rebuy cap
    // must NEVER force fast general calls to park, and parked non-high calls
    // waiting on the non-high headroom cap must NEVER force `high` between-hands
    // calls to park while reserved `high` slots are open.
    const blockingParked = isHigh
      ? state.highQueue.length
      : isRebuy
        ? this.parkedCount(state)
        : this.generalParkedCount(state);
    if (
      blockingParked === 0 &&
      rebuyRoom &&
      nonHighRoom &&
      this.eventHasRoom(state) &&
      this.allEventsHaveRoomFor(state)
    ) {
      permit.openedAt = this.now();
      state.open.add(permit);
      state.inFlight++;
      this.totalInFlight++;
      if (!isHigh) {
        state.nonHighInFlight++;
        this.totalNonHighInFlight++;
      }
      if (isRebuy) {
        state.rebuyInFlight++;
        this.totalRebuyInFlight++;
      }
      state.consecutiveHighServed = 0;
      state.consecutiveMidhandServed = 0;
      return permit;
    }
    if (this.parkedCount(state) >= this.maxParked) {
      this.refusedFullTotal++;
      this.note(key, state, 'refused a call: its parked queue is full');
      // Same shape as the deadline every caller already handles as transient.
      throw new Error('supabase_timeout');
    }
    this.parkedTotal++;
    const targetQueue = isRebuy
      ? state.rebuyQueue
      : priority === 'high'
        ? state.highQueue
        : priority === 'midhand'
          ? state.midhandQueue
          : state.normalQueue;
    const enqueuedAt = this.now();
    return new Promise<EventDbPermit>((resolve, reject) => {
      const waiter: Waiter = {
        permit,
        resolve,
        reject,
        signal,
        priority: effectivePriority,
        lane,
        enqueuedAt,
        onAbort: undefined,
      };
      if (signal) {
        waiter.onAbort = () => {
          const at = targetQueue.indexOf(waiter);
          if (at < 0) return;
          targetQueue.splice(at, 1);
          if (this.parkedCount(state) === 0) this.waiting.delete(key);
          permit.released = true;
          this.parkTimeoutsTotal++;
          this.forgetIfIdle(key, state);
          reject(signal.reason);
        };
        signal.addEventListener('abort', waiter.onAbort, { once: true });
      }
      targetQueue.push(waiter);
      this.waiting.add(key);
      this.note(key, state, 'is parking calls');
    });
  }

  /** Give the slot back and say how the request ended. Idempotent per permit. */
  release(permit: EventDbPermit, outcome: EventDbOutcome): void {
    if (permit.released || permit.key === null) return;
    permit.released = true;
    const key = permit.key;
    const state = this.events.get(key);
    if (!state) return;
    state.open.delete(permit);
    if (outcome === 'ok' && permit.openedAt !== undefined && !this.open) {
      const answeredAt = this.now();
      this.noteTransit(answeredAt - permit.openedAt, answeredAt);
    }
    state.inFlight = Math.max(0, state.inFlight - 1);
    this.totalInFlight = Math.max(0, this.totalInFlight - 1);
    if (permit.lane === 'serialized_rebuy' || permit.priority !== 'high') {
      state.nonHighInFlight = Math.max(0, state.nonHighInFlight - 1);
      this.totalNonHighInFlight = Math.max(0, this.totalNonHighInFlight - 1);
    }
    if (permit.lane === 'serialized_rebuy') {
      state.rebuyInFlight = Math.max(0, state.rebuyInFlight - 1);
      this.totalRebuyInFlight = Math.max(0, this.totalRebuyInFlight - 1);
    }
    if (this.open) return;

    if (outcome === 'ok') {
      state.congestedStreak = 0;
      state.slowStreak = 0;
      this.recoverLimitOnTime(key, state, this.now());
      if (state.limit < this.maxPerEvent && ++state.goodSinceIncrease >= state.limit) {
        state.goodSinceIncrease = 0;
        state.limit++;
        if (state.limit === this.maxPerEvent) {
          state.lastLoggedAt = Number.NEGATIVE_INFINITY;
          this.note(key, state, 'recovered its full bound');
        }
      }
    } else if (outcome === 'slow' || outcome === 'congested') {
      // A slow but successful (200 OK) serialized_rebuy (e.g., bounty chest
      // settlement) is already bounded to <= maxRebuyPerEvent in flight and
      // must not halve the tournament's remaining hand-path slots down to 6.
      // Actual congestion (lock/statement timeout, 40001, 5xx, deadline) still
      // backs off and halves as before.
      const ignoreSlowRebuy = outcome === 'slow' && permit.lane === 'serialized_rebuy';
      if (!ignoreSlowRebuy) {
        const at = this.now();
        state.lastCongestionOrSlowAt = at;
        if (outcome === 'congested') state.congestedStreak++;
        else state.slowStreak++;
        const shouldHalve =
          outcome === 'slow'
            ? state.slowStreak >= 2 || state.congestedStreak >= 1
            : state.congestedStreak >= 2 || state.inFlight + state.cooling >= this.minPerEvent;
        if (shouldHalve && at - state.lastDecreaseAt >= EVENT_DB_DECREASE_INTERVAL_MS) {
          state.lastDecreaseAt = at;
          state.goodSinceIncrease = 0;
          const next = Math.max(this.minPerEvent, Math.floor(state.limit / 2));
          if (next < state.limit) {
            state.limit = next;
            this.note(key, state, `is congested (${outcome}); bound lowered`);
          }
        }
        if (outcome === 'congested') {
          const ceiling = Math.min(
            EVENT_DB_BACKOFF_BASE_MS * 2 ** Math.min(state.congestedStreak - 1, 10),
            EVENT_DB_BACKOFF_MAX_MS
          );
          // Jitter over the upper half, so a wave of refusals does not return as a wave.
          const pause = Math.round(ceiling * (0.5 + 0.5 * this.random()));
          state.cooling++;
          const timer = setTimeout(() => {
            state.coolingTimers.delete(timer);
            state.cooling = Math.max(0, state.cooling - 1);
            this.pump();
            this.forgetIfIdle(key, state);
          }, pause);
          (timer as { unref?: () => void }).unref?.();
          state.coolingTimers.add(timer);
        }
      }
    }
    this.pump();
    this.forgetIfIdle(key, state);
  }

  /**
   * The engine is stopping. Release every parked call and stop counting, so a
   * final write is never held here. In-flight permits release as usual.
   */
  openForShutdown(): void {
    if (this.open) return;
    this.open = true;
    for (const [, state] of this.events) {
      for (const timer of state.coolingTimers) clearTimeout(timer);
      state.coolingTimers.clear();
      state.cooling = 0;
      for (const waiter of [
        ...state.highQueue.splice(0),
        ...state.midhandQueue.splice(0),
        ...state.normalQueue.splice(0),
        ...state.rebuyQueue.splice(0),
      ]) {
        if (waiter.onAbort) waiter.signal?.removeEventListener('abort', waiter.onAbort);
        waiter.permit.released = true;
        waiter.resolve(PASS_THROUGH);
      }
    }
    this.waiting.clear();
  }

  snapshot(): EventDbBulkheadSnapshot {
    this.sweepRecoveredEvents(this.now());
    let high = 0;
    let midhand = 0;
    let normal = 0;
    let rebuy = 0;
    for (const state of this.events.values()) {
      high += state.highQueue.length;
      midhand += state.midhandQueue.length;
      normal += state.normalQueue.length;
      rebuy += state.rebuyQueue.length;
    }
    return {
      open: this.open,
      totalInFlight: this.totalInFlight,
      nonHighInFlight: this.totalNonHighInFlight,
      parkedTotal: this.parkedTotal,
      parkTimeoutsTotal: this.parkTimeoutsTotal,
      refusedFullTotal: this.refusedFullTotal,
      parkedByPriority: { high, midhand, normal, rebuy },
      maxPerEvent: this.maxPerEvent,
      maxAllEvents: this.maxAllEvents,
      maxAllEventsNonHigh: this.maxAllEventsNonHigh,
      maxAllEventsOpen: this.maxAllEventsOpen,
      countedInFlight: this.countedAllEvents(this.now(), this.transitCreditMs()).all,
      transitCreditMs: Math.round(this.transitCreditMs()),
      events: [...this.events].map(([key, state]) => ({
        key,
        inFlight: state.inFlight,
        cooling: state.cooling,
        limit: state.limit,
        parked: this.parkedCount(state),
      })),
    };
  }

  /**
   * Bounded Prometheus exposition lines for /metrics (always present, even at
   * zero on cold start, with zero per-event cardinality).
   */
  toPrometheusLines(): string[] {
    const nowMs = this.now();
    this.sweepRecoveredEvents(nowMs);
    let parkedCurrent = 0;
    let parkedHigh = 0;
    let parkedMidhand = 0;
    let parkedNormal = 0;
    let oldestHighMs = 0;
    let oldestMidhandMs = 0;
    let oldestNormalMs = 0;
    let coolingCurrent = 0;
    let throttledEvents = 0;
    for (const state of this.events.values()) {
      parkedCurrent += this.parkedCount(state);
      parkedHigh += state.highQueue.length;
      parkedMidhand += state.midhandQueue.length;
      parkedNormal += state.normalQueue.length + state.rebuyQueue.length;
      if (state.highQueue.length > 0) {
        const age = Math.max(0, nowMs - state.highQueue[0].enqueuedAt);
        if (age > oldestHighMs) oldestHighMs = age;
      }
      if (state.midhandQueue.length > 0) {
        const age = Math.max(0, nowMs - state.midhandQueue[0].enqueuedAt);
        if (age > oldestMidhandMs) oldestMidhandMs = age;
      }
      if (state.normalQueue.length > 0) {
        const age = Math.max(0, nowMs - state.normalQueue[0].enqueuedAt);
        if (age > oldestNormalMs) oldestNormalMs = age;
      }
      if (state.rebuyQueue.length > 0) {
        const age = Math.max(0, nowMs - state.rebuyQueue[0].enqueuedAt);
        if (age > oldestNormalMs) oldestNormalMs = age;
      }
      coolingCurrent += state.cooling;
      if (state.limit < this.maxPerEvent) throttledEvents++;
    }
    const lines = [
      '# HELP poker_event_db_bulkhead_open 1 when the event database bulkhead is open for shutdown (bypassing concurrency bounds), 0 during normal operation',
      '# TYPE poker_event_db_bulkhead_open gauge',
      `poker_event_db_bulkhead_open ${this.open ? 1 : 0}`,
      '# HELP poker_event_db_bulkhead_in_flight Current in-flight event-scoped database calls across all tournaments',
      '# TYPE poker_event_db_bulkhead_in_flight gauge',
      `poker_event_db_bulkhead_in_flight ${this.totalInFlight}`,
      '# HELP poker_event_db_bulkhead_counted_in_flight Current in-flight event-scoped database calls open longer than the transit floor (the ones measured against the pool fractions)',
      '# TYPE poker_event_db_bulkhead_counted_in_flight gauge',
      `poker_event_db_bulkhead_counted_in_flight ${this.countedAllEvents(nowMs, this.transitCreditMs()).all}`,
      '# HELP poker_event_db_bulkhead_transit_credit_ms Milliseconds an open event-scoped database call is presumed on the wire; 0 until an answer has been measured',
      '# TYPE poker_event_db_bulkhead_transit_credit_ms gauge',
      `poker_event_db_bulkhead_transit_credit_ms ${Math.round(this.transitCreditMs())}`,
      '# HELP poker_event_db_bulkhead_parked_current Current event-scoped database calls parked waiting for a bulkhead slot',
      '# TYPE poker_event_db_bulkhead_parked_current gauge',
      `poker_event_db_bulkhead_parked_current ${parkedCurrent}`,
      '# HELP poker_event_db_bulkhead_parked_by_priority Current parked event-scoped database calls split by queue priority',
      '# TYPE poker_event_db_bulkhead_parked_by_priority gauge',
      `poker_event_db_bulkhead_parked_by_priority{priority="high"} ${parkedHigh}`,
      `poker_event_db_bulkhead_parked_by_priority{priority="midhand"} ${parkedMidhand}`,
      `poker_event_db_bulkhead_parked_by_priority{priority="normal"} ${parkedNormal}`,
      '# HELP poker_event_db_bulkhead_oldest_parked_ms Milliseconds the oldest currently parked bulkhead call has waited per priority; 0 when none',
      '# TYPE poker_event_db_bulkhead_oldest_parked_ms gauge',
      `poker_event_db_bulkhead_oldest_parked_ms{priority="high"} ${Math.round(oldestHighMs)}`,
      `poker_event_db_bulkhead_oldest_parked_ms{priority="midhand"} ${Math.round(oldestMidhandMs)}`,
      `poker_event_db_bulkhead_oldest_parked_ms{priority="normal"} ${Math.round(oldestNormalMs)}`,
      '# HELP poker_event_db_bulkhead_cooling_current Current bulkhead slots cooling after database congestion',
      '# TYPE poker_event_db_bulkhead_cooling_current gauge',
      `poker_event_db_bulkhead_cooling_current ${coolingCurrent}`,
      '# HELP poker_event_db_bulkhead_active_events Active tournament event lanes currently tracked by the database bulkhead',
      '# TYPE poker_event_db_bulkhead_active_events gauge',
      `poker_event_db_bulkhead_active_events ${this.events.size}`,
      '# HELP poker_event_db_bulkhead_throttled_events Active tournament event lanes currently throttled below their normal concurrency limit',
      '# TYPE poker_event_db_bulkhead_throttled_events gauge',
      `poker_event_db_bulkhead_throttled_events ${throttledEvents}`,
      '# HELP poker_event_db_bulkhead_parked_total Cumulative event-scoped database calls parked by the bulkhead',
      '# TYPE poker_event_db_bulkhead_parked_total counter',
      `poker_event_db_bulkhead_parked_total ${this.parkedTotal}`,
      '# HELP poker_event_db_bulkhead_park_timeouts_total Cumulative parked event-scoped database calls whose caller deadline expired before acquiring a slot',
      '# TYPE poker_event_db_bulkhead_park_timeouts_total counter',
      `poker_event_db_bulkhead_park_timeouts_total ${this.parkTimeoutsTotal}`,
      '# HELP poker_event_db_bulkhead_refused_full_total Cumulative event-scoped database calls refused immediately because the bulkhead wait queue was full',
      '# TYPE poker_event_db_bulkhead_refused_full_total counter',
      `poker_event_db_bulkhead_refused_full_total ${this.refusedFullTotal}`,
      '# HELP poker_event_db_bulkhead_queue_wait_ms Milliseconds parked event-scoped database calls waited in the bulkhead queue before admission, split by priority',
      '# TYPE poker_event_db_bulkhead_queue_wait_ms histogram',
    ];
    for (const priority of ['high', 'midhand', 'normal'] as const) {
      const h = this.waitByPriority[priority];
      for (let i = 0; i < EVENT_DB_QUEUE_WAIT_BUCKETS_MS.length; i++) {
        lines.push(
          `poker_event_db_bulkhead_queue_wait_ms_bucket{priority="${priority}",le="${EVENT_DB_QUEUE_WAIT_BUCKETS_MS[i]}"} ${h.buckets[i]}`
        );
      }
      lines.push(
        `poker_event_db_bulkhead_queue_wait_ms_bucket{priority="${priority}",le="+Inf"} ${h.count}`
      );
      lines.push(`poker_event_db_bulkhead_queue_wait_ms_sum{priority="${priority}"} ${h.sum}`);
      lines.push(`poker_event_db_bulkhead_queue_wait_ms_count{priority="${priority}"} ${h.count}`);
    }
    return lines;
  }

  private perEventNonHighLimit(limit: number): number {
    if (limit < 6) return limit;
    return Math.max(1, Math.floor(limit * this.nonHighPerEventFraction));
  }

  /** Record one `ok` answer's round trip as evidence of the transit floor. */
  private noteTransit(elapsedMs: number, at: number): void {
    if (!(elapsedMs > 0) || !Number.isFinite(elapsedMs)) return;
    if (at - this.transitWindowStartedAt >= EVENT_DB_TRANSIT_FLOOR_WINDOW_MS) {
      if (Number.isFinite(this.transitWindowMinMs)) {
        this.transitCompletedMinsMs.push(this.transitWindowMinMs);
        while (this.transitCompletedMinsMs.length > EVENT_DB_TRANSIT_FLOOR_WINDOWS - 1) {
          this.transitCompletedMinsMs.shift();
        }
      }
      this.transitWindowStartedAt = at;
      this.transitWindowMinMs = elapsedMs;
    } else if (elapsedMs < this.transitWindowMinMs) {
      this.transitWindowMinMs = elapsedMs;
    }
  }

  /**
   * How long an open request is presumed on the wire: the fastest answer of the
   * last few windows, capped. Zero until one has been measured, and zero when
   * the fastest answer is shorter than EVENT_DB_TRANSIT_CREDIT_MIN_MS, so a
   * fresh process and a database next door count every request from the
   * moment it opens.
   */
  private transitCreditMs(): number {
    let floor = this.transitWindowMinMs;
    for (const min of this.transitCompletedMinsMs) if (min < floor) floor = min;
    if (!Number.isFinite(floor) || floor < EVENT_DB_TRANSIT_CREDIT_MIN_MS) return 0;
    return Math.min(floor, EVENT_DB_TRANSIT_CREDIT_MAX_MS);
  }

  /** One event's open requests that have outlived the transit credit. */
  private countedOpen(
    state: EventState,
    at: number,
    creditMs: number
  ): { all: number; nonHigh: number } {
    let all = 0;
    let nonHigh = 0;
    for (const permit of state.open) {
      if (at - (permit.openedAt ?? at) < creditMs) continue;
      all++;
      if (permit.lane === 'serialized_rebuy' || permit.priority !== 'high') nonHigh++;
    }
    return { all, nonHigh };
  }

  private countedAllEvents(at: number, creditMs: number): { all: number; nonHigh: number } {
    let all = 0;
    let nonHigh = 0;
    for (const state of this.events.values()) {
      const counted = this.countedOpen(state, at, creditMs);
      all += counted.all;
      nonHigh += counted.nonHigh;
    }
    return { all, nonHigh };
  }

  /**
   * Whether the event may open one more request. Under its bound: yes, with no
   * clock read. At or over it: only while the requests the database is holding
   * (open past the transit credit) are under the bound, and never past the
   * open ceiling.
   */
  private eventHasRoom(state: EventState): boolean {
    if (state.inFlight + state.cooling < state.limit) return true;
    const creditMs = this.transitCreditMs();
    if (creditMs <= 0) return false;
    if (state.inFlight >= Math.floor(state.limit * this.openPerBound)) return false;
    return this.countedOpen(state, this.now(), creditMs).all + state.cooling < state.limit;
  }

  /** Cheap necessary condition for any event to open a request: the pump's loop guard. */
  private anyEventMayOpen(): boolean {
    if (this.totalInFlight < this.maxAllEvents) return true;
    return this.transitCreditMs() > 0 && this.totalInFlight < this.maxAllEventsOpen;
  }

  /**
   * The same rule for every event together, asked for one event. When the
   * requests the database holds have reached the all-events fraction, an event
   * that holds fewer than the floor of them itself may still open one: the
   * held requests are another event's.
   */
  private allEventsHaveRoomFor(state: EventState): boolean {
    if (this.totalInFlight < this.maxAllEvents) return true;
    const creditMs = this.transitCreditMs();
    if (creditMs <= 0) return false;
    if (this.totalInFlight >= this.maxAllEventsOpen) return false;
    const at = this.now();
    if (this.countedAllEvents(at, creditMs).all < this.maxAllEvents) return true;
    return this.countedOpen(state, at, creditMs).all < this.minPerEvent;
  }

  private canAdmitNonHigh(state: EventState): boolean {
    const eventLimit = this.perEventNonHighLimit(state.limit);
    const eventUnder = state.nonHighInFlight < eventLimit;
    const allUnder = this.totalNonHighInFlight < this.maxAllEventsNonHigh;
    if (eventUnder && allUnder) return true;
    const creditMs = this.transitCreditMs();
    if (creditMs <= 0) return false;
    const at = this.now();
    const ownCounted = this.countedOpen(state, at, creditMs).nonHigh;
    if (!eventUnder) {
      if (state.nonHighInFlight >= Math.floor(eventLimit * this.openPerBound)) return false;
      if (ownCounted >= eventLimit) return false;
    }
    if (!allUnder) {
      if (this.totalNonHighInFlight >= this.maxAllEventsNonHighOpen) return false;
      if (
        this.countedAllEvents(at, creditMs).nonHigh >= this.maxAllEventsNonHigh &&
        ownCounted >= this.perEventNonHighLimit(this.minPerEvent)
      ) {
        return false;
      }
    }
    return true;
  }

  private canAdmitRebuy(state: EventState): boolean {
    return (
      state.rebuyQueue.length > 0 &&
      this.canAdmitNonHigh(state) &&
      state.rebuyInFlight < this.maxRebuyPerEvent &&
      this.totalRebuyInFlight < this.maxAllEventsRebuy
    );
  }

  private hasAdmissibleWaiter(state: EventState): boolean {
    if (state.highQueue.length > 0) return true;
    if (!this.canAdmitNonHigh(state)) return false;
    return (
      state.midhandQueue.length > 0 || state.normalQueue.length > 0 || this.canAdmitRebuy(state)
    );
  }

  /**
   * Highest-priority tier this event's next admission will actually serve,
   * accounting for its anti-starvation burst counters, non-high headroom cap,
   * and rebuy cap. Lower rank wins across active (inFlight > 0) events:
   *   0 = high, 1 = midhand, 2 = normal / admissible serialized_rebuy.
   */
  private nextPriorityRank(state: EventState): 0 | 1 | 2 {
    const hasHigh = state.highQueue.length > 0;
    const nonHighAllowed = this.canAdmitNonHigh(state);
    const hasMidhand = nonHighAllowed && state.midhandQueue.length > 0;
    const hasAnyNormal =
      nonHighAllowed && (state.normalQueue.length > 0 || this.canAdmitRebuy(state));
    const hasLowerThanHigh = hasMidhand || hasAnyNormal;
    if (
      hasHigh &&
      (!hasLowerThanHigh || state.consecutiveHighServed < EVENT_DB_HIGH_PRIORITY_BURST_LIMIT)
    ) {
      return 0;
    }
    if (
      hasMidhand &&
      (!hasAnyNormal || state.consecutiveMidhandServed < EVENT_DB_HIGH_PRIORITY_BURST_LIMIT)
    ) {
      return 1;
    }
    return 2;
  }

  /**
   * Hand free slots to parked calls. Within an event, by priority tier
   * (with bounded anti-starvation) and arrival order. Across events:
   *  1. Any idle waiting event (`inFlight === 0`) with an admissible waiter
   *     always goes first so a smaller tournament never starves behind
   *     saturated large events (incident 1e532243).
   *  2. Among eligible waiting events that already hold slots (`inFlight > 0`),
   *     prefer the event whose next admissible waiter is higher priority (high
   *     before midhand before normal/rebuy), so one tournament's normal
   *     rebuy/sweep backlog cannot head-of-line block another tournament's
   *     high-priority between-hands calls (2026-12-14).
   *  3. Break ties by fewest in-flight slots, then round-robin waiting order.
   */
  private pump(): void {
    while (this.waiting.size > 0 && this.anyEventMayOpen()) {
      let anyNormalReady = false;
      for (const key of this.waiting) {
        const state = this.events.get(key);
        if (!state || !this.eventHasRoom(state) || !this.allEventsHaveRoomFor(state)) continue;
        if (
          this.canAdmitNonHigh(state) &&
          (state.normalQueue.length > 0 || this.canAdmitRebuy(state))
        ) {
          anyNormalReady = true;
          break;
        }
      }
      if (!anyNormalReady) {
        this.globalConsecutiveMidhandServed = 0;
      }
      const forceNormalTurn =
        anyNormalReady && this.globalConsecutiveMidhandServed >= EVENT_DB_HIGH_PRIORITY_BURST_LIMIT;

      let bestKey: string | null = null;
      let bestState: EventState | null = null;
      let bestIdle = false;
      let bestRank: 0 | 1 | 2 | 3 = 3;
      let bestInFlight = Infinity;
      let bestEnqueuedAt = Infinity;
      for (const key of [...this.waiting]) {
        const state = this.events.get(key);
        if (!state || this.parkedCount(state) === 0) {
          this.waiting.delete(key);
          continue;
        }
        if (!this.eventHasRoom(state) || !this.allEventsHaveRoomFor(state)) continue;
        if (!this.hasAdmissibleWaiter(state)) continue;
        let rank: 0 | 1 | 2 | 3 = this.nextPriorityRank(state);
        if (forceNormalTurn && rank === 1) {
          // On a fleet-wide midhand anti-starvation turn, demote midhand (1) behind
          // normal/rebuy (2) while leaving high (0) strictly untouched.
          const eventHasNormal =
            this.canAdmitNonHigh(state) &&
            (state.normalQueue.length > 0 || this.canAdmitRebuy(state));
          rank = eventHasNormal ? 2 : 3;
        }
        // Tie-break equal-rank events and detect idle general-lane starvation using
        // general (non-rebuy) in-flight slots for general waiters, so slow
        // serialized_rebuy convoys on one event never starve its own live hand or
        // sweep reads behind zero-rebuy events (Wave 5B).
        const nextIsRebuyOnly =
          rank === 2 && state.normalQueue.length === 0 && this.canAdmitRebuy(state);
        const fairInFlight = nextIsRebuyOnly
          ? state.inFlight
          : state.inFlight - state.rebuyInFlight;
        const idle = fairInFlight === 0;
        const headEnqueuedAt =
          rank === 0
            ? (state.highQueue[0]?.enqueuedAt ?? Infinity)
            : rank === 1 || rank === 3
              ? (state.midhandQueue[0]?.enqueuedAt ?? Infinity)
              : Math.min(
                  state.normalQueue[0]?.enqueuedAt ?? Infinity,
                  this.canAdmitRebuy(state)
                    ? (state.rebuyQueue[0]?.enqueuedAt ?? Infinity)
                    : Infinity
                );
        const better =
          bestState === null ||
          (idle && !bestIdle) ||
          (idle === bestIdle &&
            (rank < bestRank ||
              (rank === bestRank &&
                (fairInFlight < bestInFlight ||
                  (fairInFlight === bestInFlight && headEnqueuedAt < bestEnqueuedAt)))));
        if (better) {
          bestIdle = idle;
          bestRank = rank;
          bestInFlight = fairInFlight;
          bestEnqueuedAt = headEnqueuedAt;
          bestKey = key;
          bestState = state;
        }
      }
      if (!bestKey || !bestState) return;
      const hasHigh = bestState.highQueue.length > 0;
      const nonHighAllowed = this.canAdmitNonHigh(bestState);
      const hasMidhand = nonHighAllowed && bestState.midhandQueue.length > 0;
      const hasNormal = nonHighAllowed && bestState.normalQueue.length > 0;
      const hasRebuy = this.canAdmitRebuy(bestState);
      const hasAnyNormal = hasNormal || hasRebuy;
      const hasLowerThanHigh = hasMidhand || hasAnyNormal;
      const midhandAllowedByAntiStarvation = !forceNormalTurn || !hasAnyNormal;
      let waiter: Waiter;
      if (
        hasHigh &&
        (!hasLowerThanHigh || bestState.consecutiveHighServed < EVENT_DB_HIGH_PRIORITY_BURST_LIMIT)
      ) {
        waiter = bestState.highQueue.shift()!;
        bestState.consecutiveHighServed = hasLowerThanHigh
          ? bestState.consecutiveHighServed + 1
          : 0;
      } else if (
        hasMidhand &&
        midhandAllowedByAntiStarvation &&
        (!hasAnyNormal || bestState.consecutiveMidhandServed < EVENT_DB_HIGH_PRIORITY_BURST_LIMIT)
      ) {
        waiter = bestState.midhandQueue.shift()!;
        bestState.consecutiveHighServed = 0;
        bestState.consecutiveMidhandServed = hasAnyNormal
          ? bestState.consecutiveMidhandServed + 1
          : 0;
        if (anyNormalReady) this.globalConsecutiveMidhandServed++;
      } else if (hasNormal && hasRebuy) {
        // FIFO fairness between general background reads and serialized rebuys
        // once a rebuy slot is open, so rebuys cannot starve behind sweeps while
        // high/midhand hand-path calls still outrank both.
        waiter =
          bestState.rebuyQueue[0].enqueuedAt < bestState.normalQueue[0].enqueuedAt
            ? bestState.rebuyQueue.shift()!
            : bestState.normalQueue.shift()!;
        bestState.consecutiveHighServed = 0;
        bestState.consecutiveMidhandServed = 0;
        this.globalConsecutiveMidhandServed = 0;
      } else if (hasNormal) {
        waiter = bestState.normalQueue.shift()!;
        bestState.consecutiveHighServed = 0;
        bestState.consecutiveMidhandServed = 0;
        this.globalConsecutiveMidhandServed = 0;
      } else {
        waiter = bestState.rebuyQueue.shift()!;
        bestState.consecutiveHighServed = 0;
        bestState.consecutiveMidhandServed = 0;
        this.globalConsecutiveMidhandServed = 0;
      }
      if (waiter.onAbort) waiter.signal?.removeEventListener('abort', waiter.onAbort);
      const waitedMs = Math.max(0, this.now() - waiter.enqueuedAt);
      const hist = this.waitByPriority[waiter.priority];
      hist.count++;
      hist.sum += waitedMs;
      for (let i = 0; i < EVENT_DB_QUEUE_WAIT_BUCKETS_MS.length; i++) {
        if (waitedMs <= EVENT_DB_QUEUE_WAIT_BUCKETS_MS[i]) hist.buckets[i]++;
      }
      waiter.permit.openedAt = this.now();
      bestState.open.add(waiter.permit);
      bestState.inFlight++;
      this.totalInFlight++;
      if (waiter.lane === 'serialized_rebuy' || waiter.priority !== 'high') {
        bestState.nonHighInFlight++;
        this.totalNonHighInFlight++;
      }
      if (waiter.lane === 'serialized_rebuy') {
        bestState.rebuyInFlight++;
        this.totalRebuyInFlight++;
      }
      this.waiting.delete(bestKey);
      if (this.parkedCount(bestState) > 0) this.waiting.add(bestKey);
      waiter.resolve(waiter.permit);
    }
  }

  /**
   * Time-based recovery for throttled events. Pure call-count AIMD requires
   * ~210 consecutive ok calls to climb from 12 to 24, leaving quiet/late-stage
   * tournaments or finished/on-break events pinned below maxPerEvent for hours.
   * Stepping +2 per EVENT_DB_HEALTHY_RECOVERY_MS without slow/congested replies
   * (and resetting idle events after EVENT_DB_IDLE_RESET_MS) restores healthy
   * capacity cleanly while still backing off immediately if congestion returns.
   */
  private recoverLimitOnTime(key: string, state: EventState, at: number): boolean {
    if (
      state.limit >= this.maxPerEvent ||
      state.cooling > 0 ||
      !Number.isFinite(state.lastCongestionOrSlowAt)
    ) {
      return false;
    }
    const elapsed = at - state.lastCongestionOrSlowAt;
    if (elapsed < EVENT_DB_HEALTHY_RECOVERY_MS) return false;
    if (
      state.inFlight === 0 &&
      this.parkedCount(state) === 0 &&
      elapsed >= EVENT_DB_IDLE_RESET_MS
    ) {
      state.limit = this.maxPerEvent;
      state.goodSinceIncrease = 0;
      state.congestedStreak = 0;
      state.slowStreak = 0;
      state.lastLoggedAt = Number.NEGATIVE_INFINITY;
      this.note(key, state, 'recovered its full bound after idle window');
      return true;
    }
    const steps = Math.floor(elapsed / EVENT_DB_HEALTHY_RECOVERY_MS);
    const nextLimit = Math.min(this.maxPerEvent, state.limit + steps * 2);
    state.lastCongestionOrSlowAt += steps * EVENT_DB_HEALTHY_RECOVERY_MS;
    if (nextLimit <= state.limit) return false;
    state.limit = nextLimit;
    state.goodSinceIncrease = 0;
    if (state.limit === this.maxPerEvent) {
      state.congestedStreak = 0;
      state.slowStreak = 0;
      state.lastLoggedAt = Number.NEGATIVE_INFINITY;
      this.note(key, state, 'recovered its full bound');
    }
    return true;
  }

  private sweepRecoveredEvents(nowMs: number): void {
    if (this.open) return;
    let recoveredAny = false;
    for (const [key, state] of [...this.events]) {
      if (state.limit < this.maxPerEvent && this.recoverLimitOnTime(key, state, nowMs)) {
        recoveredAny = true;
      }
      this.forgetIfIdle(key, state);
    }
    if (recoveredAny && this.waiting.size > 0) this.pump();
  }

  private generalParkedCount(state: EventState): number {
    return state.highQueue.length + state.midhandQueue.length + state.normalQueue.length;
  }

  private parkedCount(state: EventState): number {
    return this.generalParkedCount(state) + state.rebuyQueue.length;
  }

  private forgetIfIdle(key: string, state: EventState): void {
    if (
      state.inFlight === 0 &&
      state.cooling === 0 &&
      this.parkedCount(state) === 0 &&
      state.limit === this.maxPerEvent &&
      state.slowStreak === 0
    )
      this.events.delete(key);
  }

  /** A finished event that ended while throttled would otherwise stay forever. */
  private sweepIdle(): void {
    for (const [key, state] of this.events)
      if (state.inFlight === 0 && state.cooling === 0 && this.parkedCount(state) === 0)
        this.events.delete(key);
  }

  /** One line per event per ten seconds: the condition, never per-call noise. */
  private note(key: string, state: EventState, what: string): void {
    try {
      const at = this.now();
      if (at - state.lastLoggedAt < LOG_INTERVAL_MS) return;
      state.lastLoggedAt = at;
      this.log(
        `[EventDbBulkhead] tournament ${key} ${what}: bound=${state.limit} inFlight=${state.inFlight} cooling=${state.cooling} parked=${this.parkedCount(state)} allEvents=${this.totalInFlight}/${this.maxAllEvents} nonHigh=${this.totalNonHighInFlight}/${this.maxAllEventsNonHigh} counted=${this.countedAllEvents(at, this.transitCreditMs()).all} transitMs=${Math.round(this.transitCreditMs())}`
      );
    } catch {
      /* reporting must never disturb a request */
    }
  }
}

/** The process's one bulkhead, shared by every bounded client in client.ts. */
export const eventDatabaseBulkhead = new EventDatabaseBulkhead();

/** Prometheus exposition lines for the process-wide event database bulkhead. */
export function eventDbBulkheadPrometheusLines(): string[] {
  return eventDatabaseBulkhead.toPrometheusLines();
}

/** How one finished attempt reads as evidence about its event's lane. */
export function classifyEventDbOutcome(
  status: number,
  errorCode: unknown,
  elapsedMs: number,
  options?: { errorMessage?: unknown; lane?: EventDbConcurrencyLane }
): EventDbOutcome {
  if (status === 502 || status === 503 || status === 504) return 'congested';
  if (status >= 400 && isExpectedRebuyPlayerBusy(errorCode, options?.errorMessage, options?.lane)) {
    return 'neutral';
  }
  // Whatever status PostgREST gives the SQLSTATE, the SQLSTATE is the evidence.
  if (status >= 400 && isCongestionSqlstate(errorCode)) return 'congested';
  if (elapsedMs >= EVENT_DB_SLOW_CALL_MS) return 'slow';
  // Any other 5xx is a fault in the work, not in the lane.
  if (status >= 500) return 'neutral';
  // A prompt 4xx is the database deciding: the lane itself answered.
  return 'ok';
}

/** A thrown attempt: our own transport deadline or a call that actually waited
 * at least EVENT_DB_SLOW_CALL_MS is congestion; a caller's shorter abort (such
 * as an observe-only 1.5 s AbortSignal.timeout) is not evidence that the event's
 * lane is congested. */
export function classifyEventDbFailure(error: unknown, elapsedMs: number): EventDbOutcome {
  if (error instanceof Error && error.message === 'supabase_timeout') return 'congested';
  return elapsedMs >= EVENT_DB_SLOW_CALL_MS ? 'congested' : 'neutral';
}
