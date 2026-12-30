/**
 * DEDICATED DIRECT-POSTGRES LANES FOR LIGHTNING & F06 TOURNAMENT DEALING.
 *
 * Isolates per-hand Lightning operations (`fn_engine_lightning_lane`, 6 sockets,
 * 100 ms acquire) and F06 tournament dealing/continuation operations
 * (`fn_engine_f06_lane`, 10 sockets, 50 ms acquire) onto verified-TLS `pg.Pool`
 * sessions (`engine_lightning_lane`), pipelining `BEGIN ... SELECT ... COMMIT`
 * in one round trip with `SET LOCAL synchronous_commit = on`, full
 * `dataActorHeaders()`, and `notifyTournamentManagerFenced` split-brain defense.
 *
 * Fallback contract: `call` returns `null` ONLY when no byte of `BEGIN`, wrapper,
 * or `COMMIT` was written (unready, uninstalled wrapper, pool full, or acquire
 * timeout), allowing transparent PostgREST execution; once dispatched, returns
 * `{ data, error: null }` on `COMMIT` or `{ data: null, error }` on `ROLLBACK` /
 * unknown transport failure (never re-sent here).
 */
import pg from 'pg';
import { supabase } from './supabase/client.js';
import { resolveClientTimeoutMs } from './cashAccountingBatchBudget.js';
import { enginePgSsl } from './supabase/enginePgSession.js';
import {
  currentTournamentDataAuthority,
  dataActorHeaders,
  runWithCashCriticalDbScope,
} from './supabase/dataActorContext.js';
import {
  MONEY_LANE_OPERATIONS,
  isMoneyLaneFunction,
  registerMoneyLane,
  type MoneyLaneAnswer,
  type MoneyLaneFunction,
  type MoneyLaneRefusal,
} from './supabase/moneyLane.js';
import {
  isTournamentManagerFencedError,
  notifyTournamentManagerFenced,
} from './supabase/tournamentManagerFence.js';
import { getEventDbPriorityOverride } from './supabase/eventDatabaseBulkhead.js';

export const LIGHTNING_LANE_POOL_MAX = 6;
export const LIGHTNING_LANE_WAITERS_MAX = 24;
export const LIGHTNING_LANE_ACQUIRE_MS = 100;
export const LIGHTNING_LANE_IDLE_TIMEOUT_MS = 120_000;
export const LIGHTNING_LANE_STATEMENT_TIMEOUT_MS = 8_000;
export const LIGHTNING_LANE_ROLE = 'engine_lightning_lane';
export const LIGHTNING_LANE_SQL =
  'SELECT smarter_private.fn_engine_lightning_lane($1::text,$2::jsonb,$3::jsonb) AS result';
export const LIGHTNING_ENTRY_BIG_BLIND_LANE_HEADER = 'x-smarter-lightning-entry-bb';

/* A FULL LANE IS WAITED FOR, NOT LEFT (2026-12-28). One of these calls holds its
   connection for the 75 ms round trip and works in the database for 6. In the
   December 27 rush (31 a second) all eight were busy for a moment again and again,
   and a call that met a full lane was sent to the shared road at once: 4.4 of 35 a
   second at 8:35 PM, when that road's own limiter parked them another 250 ms each.
   Those were the late hands. A connection comes free every 15 ms, so a call now
   takes its place in line for the F06_LANE_ACQUIRE_MS it always had. */
export const F06_LANE_POOL_MAX = 10;
export const F06_LANE_MIDHAND_MAX_ACTIVE = 7;
export const F06_LANE_WAITERS_MAX = 36;
export const F06_LANE_ACQUIRE_MS = 120;
export const F06_LANE_IDLE_TIMEOUT_MS = LIGHTNING_LANE_IDLE_TIMEOUT_MS;
export const F06_LANE_STATEMENT_TIMEOUT_MS = 8_000;
export const F06_LANE_PROBE_RETRY_MS = 60_000;
export const F06_LANE_ROLE = 'engine_lightning_lane';
export const F06_LANE_SQL =
  'SELECT smarter_private.fn_engine_f06_lane($1::text,$2::jsonb,$3::jsonb) AS result';

/* A DATABASE CONNECTION IS NOT KEPT FOR EVER (2026-12-26). Every connection holds
   what it has planned and looked up, and never gives it back: about 150 to 250 MB
   on production. PostgREST's 40 are renewed every ten minutes for that reason
   (cron 477, after the October 3 out-of-memory stops). These lanes added up to 20
   more that nothing renewed; the pooler kept them across engine releases, some for
   seven hours. On December 26 at 9:30:42 PM Chicago the server had 1.2 GB of 33
   left and its swap was full, and at 9:31:33 PM the whole database stood still for
   37 seconds. So each connection ends itself between two calls, five to ten minutes
   after the lane first used it, one at a time. It has to be ended in the database:
   closing our side only hands it back to the pooler. */
export const LANE_CONNECTION_LIFE_MS = 600_000;
export const LANE_RETIRE_SQL = 'SELECT pg_terminate_backend(pg_backend_pid())';
const LANE_RETIRE_MAX_MS = 2_000;

const DB_TIMEOUT_MS = resolveClientTimeoutMs();

/* The money lane (2026-12-26, ./supabase/moneyLane.ts). The login may open 24
   connections: 6 Lightning, 10 F06, 6 here (22 <= 22 Postgres memory budget,
   leaving 2 spare slots for LANE_RETIRE_SQL turnover). An idle connection is not
   dropped after two minutes: what a purchase saves is the planning a warm
   connection has already done. LANE_CONNECTION_LIFE_MS ends it all the same. */
export const MONEY_LANE_POOL_MAX = 6;
export const MONEY_LANE_WAITERS_MAX = 24;
export const MONEY_LANE_ACQUIRE_MS = 120;
export const MONEY_LANE_IDLE_TIMEOUT_MS = 1_800_000;
/* The gateway gives a purchase the limit its function asks for (10 s or 30 s),
   inside the client's deadline. One limit here: that deadline. */
export const MONEY_LANE_STATEMENT_TIMEOUT_MS = DB_TIMEOUT_MS;
/* The gateway's own lock wait, so a queue behind a busy event ends the same way. */
export const MONEY_LANE_LOCK_TIMEOUT_MS = 8_000;
export const MONEY_LANE_SQL =
  'SELECT smarter_private.fn_engine_money_lane($1::text,$2::jsonb,$3::jsonb) AS result';

export const LIGHTNING_LANE_OPERATIONS = {
  fn_lightning_match_and_form: 'match_and_form',
  fn_lightning_instance_begin_dealing: 'begin_dealing',
  fn_lightning_bind_hand_number: 'bind_hand_number',
  fn_lightning_settle_hand: 'settle_hand',
} as const;
export type LightningLaneFunction = keyof typeof LIGHTNING_LANE_OPERATIONS;

export function isLightningLaneFunction(fn: string): fn is LightningLaneFunction {
  return Object.prototype.hasOwnProperty.call(LIGHTNING_LANE_OPERATIONS, fn);
}

/**
 * Each function's operation name exactly as smarter_private.fn_engine_f06_lane
 * knows it. A name the wrapper does not know is refused and shuts the lane for
 * the life of the engine, so a function the wrapper does not serve
 * (fn_f06_claim_hand_continuation) is not listed and stays on PostgREST.
 * Until 2026-12-24 the engine sent the full function name first and learned the
 * short one from the refusal; four first calls together at a release were four
 * refusals, and the second of them closed the lane.
 */
export const F06_LANE_OPERATIONS = {
  fn_f06_allocate_hand_numbers_batch: 'allocate_hand_numbers_batch',
  fn_f06_allocate_hand_number: 'allocate_hand_number',
  fn_f06_hand_number_state: 'hand_number_state',
  fn_f06_begin_and_retain_hand: 'begin_and_retain_hand',
  fn_f06_begin_hand: 'begin_hand',
  fn_f06_retain_hand_continuation: 'retain_hand_continuation',
  fn_f06_cancel_prepared_hand: 'cancel_prepared_hand',
  fn_f06_cancel_retained_prepared_hand: 'cancel_retained_prepared_hand',
  fn_f06_finish_hand: 'finish_hand',
} as const;
export type F06LaneFunction = keyof typeof F06_LANE_OPERATIONS;

export function isF06LaneFunction(fn: string): fn is F06LaneFunction {
  return Object.prototype.hasOwnProperty.call(F06_LANE_OPERATIONS, fn);
}

export type LightningLaneError =
  | { message: 'lightning_lane_outcome_unknown'; code: 'LIGHTNING_LANE_UNKNOWN' }
  | { message: 'lightning_lane_rolled_back'; code: 'LIGHTNING_LANE_ROLLED_BACK'; sqlState: string };
export type LightningLaneResult =
  | { data: unknown; error: null }
  | { data: null; error: LightningLaneError };

export type F06LaneError =
  | { message: 'f06_lane_outcome_unknown'; code: 'F06_LANE_UNKNOWN' }
  | {
      message: 'f06_lane_rolled_back';
      code: 'F06_LANE_ROLLED_BACK';
      sqlState: string;
      sqlMessage?: string;
      details?: string | null;
      hint?: string | null;
    };
export type F06LaneResult = { data: unknown; error: null } | { data: null; error: F06LaneError };

export interface LightningLaneClient {
  query(
    text: string,
    values?: unknown[]
  ): Promise<{ rows: Array<Record<string, unknown>>; command?: string | null }>;
  release(destroy?: boolean): void;
}
export interface LightningLanePool {
  connect(): Promise<LightningLaneClient>;
  end(): Promise<void>;
  on(event: 'error', callback: () => void): unknown;
  on(
    event: 'connect',
    callback: (socket: { on(e: 'error', cb: () => void): unknown }) => void
  ): unknown;
}

export type F06LaneClient = LightningLaneClient;
export type F06LanePool = LightningLanePool;

export function verifiedLaneConnectionString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    if (
      !['postgres:', 'postgresql:'].includes(url.protocol) ||
      (url.port && url.port !== '5432') ||
      decodeURIComponent(url.username).split('.')[0] !== LIGHTNING_LANE_ROLE ||
      !url.password ||
      !url.hostname
    )
      return null;
    url.search = '';
    url.hash = '';
    return url.toString();
  } catch {
    return null;
  }
}

export const verifiedF06LaneConnectionString = verifiedLaneConnectionString;

function laneDefinitionRefusal(error: unknown, prefix: string): boolean {
  const e = error as { code?: unknown; message?: unknown } | null;
  const message = typeof e?.message === 'string' ? e.message : '';
  const code = typeof e?.code === 'string' ? e.code : '';
  // A replaced manager is refused by the game's own rule, also with 42501. The
  // lane is fine. Until 2026-12-26 one such refusal closed the lane until the
  // next engine (closed 6.5% of December 24 to 26).
  if (isTournamentManagerFencedError(error)) return false;
  return (
    message.startsWith(prefix) ||
    code === '42883' ||
    code === '42501' ||
    code === '42P01' ||
    code === '3F000'
  );
}

function hasSqlState(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code);
}

interface LaneConfig<TError> {
  tag: string;
  metricName: string;
  /** Written out in full so the alert that names it (DatabaseLaneClosed) can be checked against its producer. */
  readyMetricName: string;
  poolMax: number;
  /** Calls that may wait `acquireMs` for a connection when all are busy; none when absent. */
  waitersMax?: number;
  /** Max sockets mid-hand continuation writes may hold at once, reserving `poolMax - midhandMaxActive` for boundary deals/allocations. */
  midhandMaxActive?: number;
  acquireMs: number;
  statementMaxMs: number;
  /** How long a statement may wait for a lock; the login's own 4 s when absent. */
  lockMaxMs?: number;
  probeSql: string;
  callSql: string;
  refusalPrefix: string;
  readyMessage: string;
  unavailMessage: string;
  missingMessage?: string;
  probeFirstThenRest: boolean;
  countUnreadyRefusal: boolean;
  probeRetryMs: number;
  unknownErr: TError;
  rolledBackErr: (sqlState: string, refused: unknown) => TError;
  /** Is this refusal the wrapper's own, so the lane cannot serve? Defaults to laneDefinitionRefusal. */
  isDefinitionRefusal?: (refused: unknown) => boolean;
  isSupported: (fn: string) => boolean;
  resolveOp: (fn: string) => string;
}

function createSharedPgLane<
  TError,
  TResult extends { data: unknown; error: null } | { data: null; error: TError },
>(
  cfg: LaneConfig<TError>,
  deps: {
    readUrl: () => Promise<unknown>;
    openPool: (connectionString: string) => LightningLanePool;
    actorHeaders?: () => Record<string, string>;
    log?: (line: string) => void;
    timeoutMs?: number;
  }
) {
  const timeoutMs = deps.timeoutMs ?? DB_TIMEOUT_MS;
  const statementMs = Math.min(timeoutMs, cfg.statementMaxMs);
  const BEGIN_SQL = `BEGIN; SET LOCAL synchronous_commit = on; SET LOCAL statement_timeout = '${statementMs}ms'; SET LOCAL idle_in_transaction_session_timeout = '${statementMs}ms'${cfg.lockMaxMs ? `; SET LOCAL lock_timeout = '${cfg.lockMaxMs}ms'` : ''}`;
  const actorHeaders =
    deps.actorHeaders ?? (() => Object.fromEntries(dataActorHeaders().entries()));
  let pool: LightningLanePool | null = null;
  let starting: Promise<boolean> | null = null;
  let probeTimer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  let ready = false;
  let disabled = false;
  let awaitingWrapperInstall = false;
  let loggedUnavail = false;
  let active = 0;
  let midhandActive = 0;
  const midhandWaiters: Array<() => boolean> = [];
  let committed = 0;
  let rolledBack = 0;
  let unknown = 0;
  let admissionRefused = 0;
  let waited = 0;
  let expiredCheckouts = 0;
  let retired = 0;
  let retiring = false;
  const wakeMidhandWaiters = () => {
    while (
      cfg.midhandMaxActive !== undefined &&
      midhandActive < cfg.midhandMaxActive &&
      midhandWaiters.length > 0
    ) {
      const next = midhandWaiters.shift();
      if (next && next()) break;
    }
  };
  const endsAt = new WeakMap<LightningLaneClient, number>();
  const log = deps.log ?? ((line: string) => console.log(line));
  const safeLog = (msg: string) => {
    try {
      log(msg);
    } catch {
      /* diagnostic only */
    }
  };
  const clearRetry = () => {
    if (probeTimer) {
      clearTimeout(probeTimer);
      probeTimer = null;
    }
  };
  const armRetry = () => {
    if (stopped || disabled || ready || probeTimer || !(cfg.probeRetryMs > 0)) return;
    probeTimer = setTimeout(() => {
      probeTimer = null;
      if (!stopped && !disabled && !ready) void start().catch(() => undefined);
    }, cfg.probeRetryMs);
    probeTimer.unref?.();
  };

  function start(): Promise<boolean> {
    if (stopped || disabled) return Promise.resolve(false);
    if (ready) return Promise.resolve(true);
    if (starting) return starting;
    clearRetry();
    starting = (async () => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      let closed = false;
      let candidate: LightningLanePool | null = null;
      let missingWrapper = false;
      const warmed: LightningLaneClient[] = [];
      const prepare = (async () => {
        const connectionString = verifiedLaneConnectionString(await deps.readUrl());
        if (!connectionString || stopped || closed) return false;
        candidate = deps.openPool(connectionString);
        if (!cfg.probeFirstThenRest) pool = candidate;
        candidate.on('error', () =>
          safeLog(`[${cfg.tag}] idle socket lost; the next call reacquires a socket`)
        );
        candidate.on('connect', (socket) => socket.on('error', () => undefined));
        const opened = candidate;
        const warm = async (): Promise<boolean> => {
          const client = await opened.connect();
          if (closed || stopped) {
            client.release(true);
            return false;
          }
          warmed.push(client);
          const result = await client.query(cfg.probeSql);
          return result.rows[0]?.ok === true && !stopped && !closed;
        };
        if (!(await warm())) {
          if (cfg.probeFirstThenRest) missingWrapper = !stopped && !closed;
          return false;
        }
        // The rest together: one after another, ten would not fit the five seconds below.
        const rest = await Promise.all(Array.from({ length: cfg.poolMax - 1 }, warm));
        if (!rest.every(Boolean)) return false;
        pool = candidate;
        return true;
      })();
      try {
        const boundary = new Promise<false>((resolve) => {
          timer = setTimeout(() => {
            closed = true;
            resolve(false);
          }, 5_000);
          timer.unref?.();
        });
        ready = await Promise.race([prepare, boundary]);
        awaitingWrapperInstall = !ready && missingWrapper;
        if (ready) {
          loggedUnavail = false;
          safeLog(cfg.readyMessage);
        } else {
          if (!cfg.probeFirstThenRest || !loggedUnavail) {
            loggedUnavail = true;
            safeLog(missingWrapper && cfg.missingMessage ? cfg.missingMessage : cfg.unavailMessage);
          }
          armRetry();
        }
        return ready;
      } catch {
        if (!cfg.probeFirstThenRest || !loggedUnavail) {
          loggedUnavail = true;
          safeLog(cfg.unavailMessage);
        }
        armRetry();
        return false;
      } finally {
        closed = true;
        if (timer) clearTimeout(timer);
        for (const client of warmed) client.release(!ready);
        if (!ready && candidate) {
          const failed = candidate as LightningLanePool;
          if (pool === failed) pool = null;
          void failed.end().catch(() => {});
        }
        starting = null;
      }
    })();
    return starting;
  }

  /** Is this connection due? Its end is drawn when it is first seen, so they never fall together. */
  function isSpent(client: LightningLaneClient): boolean {
    const due = endsAt.get(client);
    if (due !== undefined) return Date.now() >= due;
    endsAt.set(client, Date.now() + LANE_CONNECTION_LIFE_MS * (0.5 + Math.random() / 2));
    return false;
  }

  /** End a connection whose call is already answered, then open its successor. Never rejects. */
  async function retire(client: LightningLaneClient, from: LightningLanePool): Promise<void> {
    retiring = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      // The database cuts the line instead of answering, so an error here is the success.
      await Promise.race([
        client.query(LANE_RETIRE_SQL).catch(() => undefined),
        new Promise((resolve) => {
          timer = setTimeout(resolve, LANE_RETIRE_MAX_MS);
          timer.unref?.();
        }),
      ]);
      retired++;
      client.release(true);
      if (!stopped && pool === from) (await from.connect()).release();
    } catch {
      /* no successor yet: the next call opens one */
    } finally {
      if (timer) clearTimeout(timer);
      retiring = false;
    }
  }

  function disable(reason: string): void {
    if (disabled) return;
    disabled = true;
    ready = false;
    awaitingWrapperInstall = false;
    clearRetry();
    safeLog(`[${cfg.tag}] disabled (${reason}); calls stay on PostgREST`);
    const closing = pool;
    pool = null;
    if (closing) void closing.end().catch(() => {});
  }

  async function call(
    fn: string,
    args: Record<string, unknown>,
    options: { entryBigBlind?: boolean; priority?: 'high' | 'midhand' } = {}
  ): Promise<TResult | null> {
    if (!cfg.isSupported(fn)) return null;
    const authority = currentTournamentDataAuthority();
    const selected = pool;
    if (!ready || stopped || disabled || !selected) {
      if (cfg.countUnreadyRefusal) admissionRefused++;
      return null;
    }
    const effectivePriority = options.priority ?? getEventDbPriorityOverride();
    const rawSeq =
      fn === 'fn_f06_retain_hand_continuation' && args.p_sequence !== undefined
        ? Number(args.p_sequence)
        : NaN;
    const isBoundaryContinuationSeq = Number.isFinite(rawSeq) && rawSeq < 2;
    const isMidhand =
      cfg.midhandMaxActive !== undefined &&
      (effectivePriority === 'midhand' ||
        (effectivePriority !== 'high' &&
          fn === 'fn_f06_retain_hand_continuation' &&
          !isBoundaryContinuationSeq));
    const poolOccupied = active + expiredCheckouts;
    const effectiveOccupied = isMidhand ? poolOccupied + midhandWaiters.length : poolOccupied;
    const full =
      poolOccupied >= cfg.poolMax ||
      (isMidhand && midhandActive >= (cfg.midhandMaxActive ?? Infinity));
    if (effectiveOccupied >= cfg.poolMax + (cfg.waitersMax ?? 0)) {
      admissionRefused++;
      return null;
    }
    let headers: Record<string, string>;
    try {
      headers = { ...actorHeaders() };
    } catch {
      admissionRefused++;
      return null;
    }
    if (options.entryBigBlind) headers[LIGHTNING_ENTRY_BIG_BLIND_LANE_HEADER] = '1';
    const acquireStartedAt = Date.now();
    let midhandSlotHeld = false;
    if (isMidhand) {
      if (midhandActive < cfg.midhandMaxActive!) {
        midhandActive++;
        midhandSlotHeld = true;
      } else {
        const granted = await new Promise<boolean>((resolve) => {
          let settled = false;
          const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            const idx = midhandWaiters.indexOf(grant);
            if (idx >= 0) midhandWaiters.splice(idx, 1);
            resolve(false);
          }, cfg.acquireMs);
          timer.unref?.();
          function grant(): boolean {
            if (settled) return false;
            settled = true;
            clearTimeout(timer);
            midhandActive++;
            resolve(true);
            return true;
          }
          midhandWaiters.push(grant);
        });
        if (!granted || stopped || disabled || pool !== selected) {
          if (granted) {
            midhandActive--;
            wakeMidhandWaiters();
          }
          admissionRefused++;
          return null;
        }
        midhandSlotHeld = true;
      }
    }
    const remainingAcquireMs = Math.max(1, cfg.acquireMs - (Date.now() - acquireStartedAt));
    active++;
    let client: LightningLaneClient | null = null;
    let admitted = false;
    let dispatched = false;
    let expired = false;
    let destroy = false;
    let acquireTimer: ReturnType<typeof setTimeout> | undefined;
    let requestTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      const acquisition = selected.connect();
      const owned = acquisition.then((connection) => {
        if (!admitted) {
          connection.release();
          return null;
        }
        return connection;
      });
      owned.catch(() => undefined);
      admitted = true;
      const acquisitionBound = new Promise<null>((resolve) => {
        acquireTimer = setTimeout(() => {
          admitted = false;
          // Timing out the caller does not cancel pg.Pool.connect(). Keep its
          // place until the late client is returned unused or checkout fails.
          expiredCheckouts++;
          const settled = () => {
            expiredCheckouts--;
          };
          void owned.finally(settled).catch(() => undefined);
          resolve(null);
        }, remainingAcquireMs);
        acquireTimer.unref?.();
      });
      client = await Promise.race([owned, acquisitionBound]);
      if (acquireTimer) clearTimeout(acquireTimer);
      if (!client || stopped) {
        admissionRefused++;
        return null;
      }
      const connection = client;
      if (full) waited++;
      dispatched = true;
      const begun = connection.query(BEGIN_SQL);
      const statement = connection.query(cfg.callSql, [
        cfg.resolveOp(fn),
        JSON.stringify(args),
        JSON.stringify(headers),
      ]);
      const commit = connection.query('COMMIT');
      for (const reply of [begun, statement, commit]) reply.catch(() => undefined);
      const transaction = (async (): Promise<TResult | null> => {
        await begun;
        let result: { rows: Array<Record<string, unknown>> };
        try {
          result = await statement;
        } catch (refused) {
          const done = await commit;
          if (hasSqlState(refused) && done.command === 'ROLLBACK' && !expired) {
            rolledBack++;
            if (isTournamentManagerFencedError(refused)) notifyTournamentManagerFenced(authority);
            if (
              cfg.isDefinitionRefusal
                ? cfg.isDefinitionRefusal(refused)
                : laneDefinitionRefusal(refused, cfg.refusalPrefix)
            )
              disable('the lane wrapper refused the call');
            return {
              data: null,
              error: cfg.rolledBackErr(String((refused as { code?: unknown }).code), refused),
            } as TResult;
          }
          throw refused;
        }
        const done = await commit;
        if (done.command !== 'COMMIT') throw new Error('lane_not_committed');
        if (expired) throw new Error('lane_request_boundary');
        committed++;
        return { data: result.rows[0]?.result ?? null, error: null } as TResult;
      })();
      const boundary = new Promise<never>((_, reject) => {
        requestTimer = setTimeout(() => {
          expired = true;
          destroy = true;
          reject(new Error('lane_request_boundary'));
        }, timeoutMs);
        requestTimer.unref?.();
      });
      return await Promise.race([transaction, boundary]);
    } catch (error) {
      destroy = true;
      if (isTournamentManagerFencedError(error)) notifyTournamentManagerFenced(authority);
      if (!dispatched) {
        admissionRefused++;
        return null;
      }
      unknown++;
      // The reason, never the values: a SQLSTATE is five characters, and our own words are fixed.
      const why = hasSqlState(error)
        ? `database code ${(error as { code: string }).code}`
        : error instanceof Error && /^lane_[a-z_]+$/.test(error.message)
          ? error.message
          : 'connection lost';
      safeLog(`[${cfg.tag}] ${fn} outcome unknown (${why}); reported as a transport failure`);
      return { data: null, error: cfg.unknownErr } as TResult;
    } finally {
      admitted = false;
      if (acquireTimer) clearTimeout(acquireTimer);
      if (requestTimer) clearTimeout(requestTimer);
      active--;
      if (midhandSlotHeld) {
        midhandActive--;
        wakeMidhandWaiters();
      }
      if (client && !destroy && isSpent(client) && !retiring && !stopped && pool === selected)
        void retire(client, selected);
      else client?.release(destroy);
    }
  }

  async function stop(): Promise<void> {
    stopped = true;
    ready = false;
    awaitingWrapperInstall = false;
    clearRetry();
    if (starting) await starting;
    const closing = pool;
    pool = null;
    if (closing) await closing.end();
  }

  function snapshot() {
    return {
      ready: ready && !stopped && !disabled,
      disabled,
      awaitingWrapperInstall,
      poolMax: cfg.poolMax,
      acquireMs: cfg.acquireMs,
      active,
      expiredCheckouts,
      committed,
      rolledBack,
      unknown,
      admissionRefused,
      waited,
      retired,
    };
  }

  function toPrometheus(): string[] {
    const p = cfg.metricName;
    const rows: Array<[string, string, number]> = [
      ['disabled', 'gauge', disabled ? 1 : 0],
      ['active', 'gauge', active],
      ['expired_checkouts', 'gauge', expiredCheckouts],
      ['committed_total', 'counter', committed],
      ['rolled_back_total', 'counter', rolledBack],
      ['unknown_total', 'counter', unknown],
      ['admission_refused_total', 'counter', admissionRefused],
      ['waited_total', 'counter', waited],
      ['retired_total', 'counter', retired],
    ];
    return [
      `# TYPE ${cfg.readyMetricName} gauge`,
      `${cfg.readyMetricName} ${ready && !stopped && !disabled ? 1 : 0}`,
      ...rows.flatMap(([k, t, v]) => [`# TYPE ${p}_${k} ${t}`, `${p}_${k} ${v}`]),
    ];
  }

  return { start, call, stop, snapshot, toPrometheus };
}

function openLanePgPool(
  connectionString: string,
  max: number,
  appLabel: string,
  idleTimeoutMillis = LIGHTNING_LANE_IDLE_TIMEOUT_MS
): LightningLanePool {
  return new pg.Pool({
    connectionString,
    max,
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis,
    keepAlive: true,
    pipeline: true,
    ssl: enginePgSsl(),
    query_timeout: DB_TIMEOUT_MS,
    statement_timeout: DB_TIMEOUT_MS,
    application_name: `${appLabel}:${process.pid}`,
  }) as unknown as LightningLanePool;
}

export function createLightningLaneSession(deps: {
  readUrl: () => Promise<unknown>;
  openPool: (connectionString: string) => LightningLanePool;
  actorHeaders?: () => Record<string, string>;
  log?: (line: string) => void;
  timeoutMs?: number;
}) {
  const s = createSharedPgLane<LightningLaneError, LightningLaneResult>(
    {
      tag: 'LightningLaneSession',
      metricName: 'poker_lightning_lane',
      readyMetricName: 'poker_lightning_lane_ready',
      poolMax: LIGHTNING_LANE_POOL_MAX,
      waitersMax: LIGHTNING_LANE_WAITERS_MAX,
      acquireMs: LIGHTNING_LANE_ACQUIRE_MS,
      statementMaxMs: LIGHTNING_LANE_STATEMENT_TIMEOUT_MS,
      probeSql: `SELECT current_user='${LIGHTNING_LANE_ROLE}' AND has_function_privilege('smarter_private.fn_engine_lightning_lane(text,jsonb,jsonb)','EXECUTE') AS ok`,
      callSql: LIGHTNING_LANE_SQL,
      refusalPrefix: 'LIGHTNING_LANE_',
      readyMessage:
        '[LightningLaneSession] ready: dedicated verified-TLS pool, six sockets, synchronous commit',
      unavailMessage:
        '[LightningLaneSession] unavailable; Lightning per-hand calls stay on PostgREST',
      probeFirstThenRest: false,
      countUnreadyRefusal: true,
      probeRetryMs: 0,
      unknownErr: { message: 'lightning_lane_outcome_unknown', code: 'LIGHTNING_LANE_UNKNOWN' },
      rolledBackErr: (sqlState) => ({
        message: 'lightning_lane_rolled_back',
        code: 'LIGHTNING_LANE_ROLLED_BACK',
        sqlState,
      }),
      isSupported: isLightningLaneFunction,
      resolveOp: (fn) => LIGHTNING_LANE_OPERATIONS[fn as LightningLaneFunction],
    },
    deps
  );
  return {
    start: s.start,
    call: s.call,
    stop: s.stop,
    snapshot: s.snapshot,
    toPrometheus: s.toPrometheus,
  };
}

export function createF06LaneSession(deps: {
  readUrl: () => Promise<unknown>;
  openPool: (connectionString: string) => F06LanePool;
  actorHeaders?: () => Record<string, string>;
  log?: (line: string) => void;
  timeoutMs?: number;
  probeRetryMs?: number;
}) {
  const s = createSharedPgLane<F06LaneError, F06LaneResult>(
    {
      tag: 'F06LaneSession',
      metricName: 'poker_f06_lane',
      readyMetricName: 'poker_f06_lane_ready',
      poolMax: F06_LANE_POOL_MAX,
      waitersMax: F06_LANE_WAITERS_MAX,
      midhandMaxActive: F06_LANE_MIDHAND_MAX_ACTIVE,
      acquireMs: F06_LANE_ACQUIRE_MS,
      statementMaxMs: F06_LANE_STATEMENT_TIMEOUT_MS,
      probeSql: `SELECT current_user='${F06_LANE_ROLE}' AND CASE WHEN to_regprocedure('smarter_private.fn_engine_f06_lane(text,jsonb,jsonb)') IS NOT NULL THEN has_function_privilege('smarter_private.fn_engine_f06_lane(text,jsonb,jsonb)','EXECUTE') ELSE false END AS ok`,
      callSql: F06_LANE_SQL,
      refusalPrefix: 'F06_LANE_',
      readyMessage:
        '[F06LaneSession] ready: dedicated verified-TLS pool, ten sockets, synchronous commit',
      unavailMessage:
        '[F06LaneSession] unavailable; F06 calls stay on PostgREST (probing every 60s)',
      missingMessage:
        '[F06LaneSession] fn_engine_f06_lane not yet installed; F06 calls stay on PostgREST (probing every 60s)',
      probeFirstThenRest: true,
      countUnreadyRefusal: false,
      probeRetryMs: deps.probeRetryMs ?? F06_LANE_PROBE_RETRY_MS,
      unknownErr: { message: 'f06_lane_outcome_unknown', code: 'F06_LANE_UNKNOWN' },
      rolledBackErr: (sqlState, refused) => {
        const e = refused as { message?: unknown; detail?: unknown; hint?: unknown } | null;
        const text = (v: unknown) => (typeof v === 'string' && v.length > 0 ? v : null);
        return {
          message: 'f06_lane_rolled_back',
          code: 'F06_LANE_ROLLED_BACK',
          sqlState,
          ...(text(e?.message) ? { sqlMessage: text(e?.message)! } : {}),
          details: text(e?.detail),
          hint: text(e?.hint),
        };
      },
      isSupported: isF06LaneFunction,
      resolveOp: (fn) => F06_LANE_OPERATIONS[fn as F06LaneFunction],
    },
    deps
  );
  return {
    start: s.start,
    call: (
      fn: string,
      args: Record<string, unknown>,
      options?: { priority?: 'high' | 'midhand' }
    ) => s.call(fn, args, options),
    stop: s.stop,
    snapshot: s.snapshot,
    toPrometheus: s.toPrometheus,
  };
}

type MoneyLaneError = { unknown: true } | { unknown: false; refusal: MoneyLaneRefusal };
type MoneyLaneResult = { data: unknown; error: null } | { data: null; error: MoneyLaneError };

/** Only the wrapper's own refusals close the lane; every other one is the answer. */
function moneyWrapperRefusal(refused: unknown): boolean {
  const message = String((refused as { message?: unknown } | null)?.message ?? '');
  return message.startsWith('MONEY_LANE_') || /fn_engine_money_lane/.test(message);
}

export function createMoneyLaneSession(deps: {
  readUrl: () => Promise<unknown>;
  openPool: (connectionString: string) => LightningLanePool;
  actorHeaders?: () => Record<string, string>;
  log?: (line: string) => void;
  timeoutMs?: number;
  probeRetryMs?: number;
}) {
  const s = createSharedPgLane<MoneyLaneError, MoneyLaneResult>(
    {
      tag: 'MoneyLaneSession',
      metricName: 'poker_money_lane',
      readyMetricName: 'poker_money_lane_ready',
      poolMax: MONEY_LANE_POOL_MAX,
      waitersMax: MONEY_LANE_WAITERS_MAX,
      acquireMs: MONEY_LANE_ACQUIRE_MS,
      statementMaxMs: MONEY_LANE_STATEMENT_TIMEOUT_MS,
      lockMaxMs: MONEY_LANE_LOCK_TIMEOUT_MS,
      probeSql: `SELECT current_user='${LIGHTNING_LANE_ROLE}' AND CASE WHEN to_regprocedure('smarter_private.fn_engine_money_lane(text,jsonb,jsonb)') IS NOT NULL THEN has_function_privilege('smarter_private.fn_engine_money_lane(text,jsonb,jsonb)','EXECUTE') ELSE false END AS ok`,
      callSql: MONEY_LANE_SQL,
      refusalPrefix: 'MONEY_LANE_',
      isDefinitionRefusal: moneyWrapperRefusal,
      readyMessage: '[MoneyLaneSession] ready: hand saves and purchases have six warm connections',
      unavailMessage:
        '[MoneyLaneSession] unavailable; hand saves and purchases stay on PostgREST (probing every 60s)',
      missingMessage:
        '[MoneyLaneSession] fn_engine_money_lane not yet installed; hand saves and purchases stay on PostgREST (probing every 60s)',
      probeFirstThenRest: true,
      countUnreadyRefusal: false,
      probeRetryMs: deps.probeRetryMs ?? F06_LANE_PROBE_RETRY_MS,
      unknownErr: { unknown: true },
      rolledBackErr: (sqlState, refused) => {
        const e = refused as { message?: unknown; detail?: unknown; hint?: unknown } | null;
        const text = (value: unknown) => (typeof value === 'string' && value ? value : null);
        return {
          unknown: false,
          refusal: {
            code: sqlState,
            message: text(e?.message) ?? '',
            details: text(e?.detail),
            hint: text(e?.hint),
          },
        };
      },
      isSupported: isMoneyLaneFunction,
      resolveOp: (fn) => MONEY_LANE_OPERATIONS[fn as MoneyLaneFunction],
    },
    deps
  );
  return {
    start: s.start,
    stop: s.stop,
    snapshot: s.snapshot,
    toPrometheus: s.toPrometheus,
    ask: async (fn: MoneyLaneFunction, args: Record<string, unknown>): Promise<MoneyLaneAnswer> => {
      const result = await s.call(fn, args);
      if (result === null) return { sent: false };
      if (result.error === null)
        return { sent: true, known: true, data: result.data, refusal: null };
      if (result.error.unknown) return { sent: true, known: false };
      // The wrapper refused before it called anything, so the gateway is asked.
      if (moneyWrapperRefusal(result.error.refusal)) return { sent: false };
      return { sent: true, known: true, data: null, refusal: result.error.refusal };
    },
  };
}

const lightningSession = createLightningLaneSession({
  readUrl: async () => {
    const { data, error } = await supabase.rpc('fn_engine_lightning_lane_session_url');
    if (error) throw new Error('lightning_lane_credential_unavailable');
    return data;
  },
  openPool: (connectionString) =>
    openLanePgPool(connectionString, LIGHTNING_LANE_POOL_MAX, 'club-arena-engine-lightning-lane'),
});
export const startLightningLaneSession = lightningSession.start;
export const lightningLaneCall = lightningSession.call;
export const stopLightningLaneSession = lightningSession.stop;
export const lightningLaneToPrometheus = lightningSession.toPrometheus;

const f06Session = createF06LaneSession({
  readUrl: async () => {
    const envUrl = process.env.F06_LANE_DATABASE_URL?.trim();
    if (envUrl) return envUrl;
    const { data, error } = await runWithCashCriticalDbScope(() =>
      supabase.rpc('fn_engine_lightning_lane_session_url')
    );
    if (error) throw new Error('f06_lane_credential_unavailable');
    return data;
  },
  openPool: (connectionString) =>
    openLanePgPool(connectionString, F06_LANE_POOL_MAX, 'club-arena-engine-f06-lane'),
});
export const startF06LaneSession = f06Session.start;
export const f06LaneCall = f06Session.call;
export const stopF06LaneSession = f06Session.stop;
export const f06LaneSnapshot = f06Session.snapshot;
export const f06LaneToPrometheus = f06Session.toPrometheus;

const moneySession = createMoneyLaneSession({
  readUrl: async () => {
    const envUrl = process.env.F06_LANE_DATABASE_URL?.trim();
    if (envUrl) return envUrl;
    const { data, error } = await runWithCashCriticalDbScope(() =>
      supabase.rpc('fn_engine_lightning_lane_session_url')
    );
    if (error) throw new Error('money_lane_credential_unavailable');
    return data;
  },
  openPool: (connectionString) =>
    openLanePgPool(
      connectionString,
      MONEY_LANE_POOL_MAX,
      'club-arena-engine-money-lane',
      MONEY_LANE_IDLE_TIMEOUT_MS
    ),
});
export function startMoneyLaneSession(): Promise<boolean> {
  registerMoneyLane(moneySession.ask);
  return moneySession.start();
}
export const stopMoneyLaneSession = moneySession.stop;
export const moneyLaneSnapshot = moneySession.snapshot;
export const moneyLaneToPrometheus = moneySession.toPrometheus;

const F06_NON_CONTINUATION_ROLLBACK_RETRY_MS = [120, 350] as const;

/**
 * Translate a direct `F06LaneResult` into the PostgREST `{ data, error }` shape
 * callers (`TournamentManagerBase`, `F06HandPermit`, `handContinuation`) expect,
 * preserving the 5-character `SQLSTATE` (`55000`, `55P03`, `40001`, `42883`, ...)
 * and `SQLERRM` (`F06_RETRY_CANONICAL_LANE`, ...) on confirmed `ROLLBACK` while
 * keeping `F06_LANE_UNKNOWN` distinct for ambiguous socket failures.
 */
export function normalizeF06LaneResult(res: F06LaneResult): { data: any; error: any } {
  if (res.error === null) return { data: res.data, error: null };
  if (res.error.code === 'F06_LANE_ROLLED_BACK') {
    return {
      data: null,
      error: {
        code: res.error.sqlState,
        message: res.error.sqlMessage || res.error.message,
        details: res.error.details ?? null,
        hint: res.error.hint ?? null,
        laneCode: 'F06_LANE_ROLLED_BACK',
        sqlState: res.error.sqlState,
      },
    };
  }
  return { data: null, error: res.error };
}

export function isRetryableF06LaneRollbackError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const e = error as { code?: unknown; message?: unknown };
  const code = typeof e.code === 'string' ? e.code : '';
  if (code === 'F06_LANE_UNKNOWN') return false;
  const msg = typeof e.message === 'string' ? e.message : '';
  return code === '55P03' || code === '40001' || msg.includes('F06_RETRY_CANONICAL_LANE');
}

function isContinuationF06Operation(fn: string): boolean {
  return fn === 'fn_f06_retain_hand_continuation' || fn === 'fn_f06_begin_and_retain_hand';
}

export async function f06LaneCallNormalizedWithRetry(
  name: string,
  args: Record<string, unknown>,
  callLane: (
    fn: string,
    params: Record<string, unknown>
  ) => Promise<F06LaneResult | null> = f06LaneCall
): Promise<{ data: any; error: any } | null> {
  if (!isF06LaneFunction(name)) return null;
  const maxRetries = isContinuationF06Operation(name)
    ? 0
    : F06_NON_CONTINUATION_ROLLBACK_RETRY_MS.length;
  for (let attempt = 0; ; attempt++) {
    const raw = await callLane(name, args);
    if (raw === null) return null;
    const normalized = normalizeF06LaneResult(raw);
    if (
      normalized.error === null ||
      attempt >= maxRetries ||
      !isRetryableF06LaneRollbackError(normalized.error)
    ) {
      return normalized;
    }
    const waitMs = F06_NON_CONTINUATION_ROLLBACK_RETRY_MS[attempt]!;
    await new Promise((resolve) => setTimeout(resolve, waitMs));
  }
}

export async function f06LaneOrPostgrestRpc(
  name: string,
  args: Record<string, unknown>,
  postgrest: (
    fn: string,
    params: Record<string, unknown>
  ) => PromiseLike<{ data: any; error: any }> = (fn, params) => supabase.rpc(fn, params)
): Promise<{ data: any; error: any }> {
  if (
    isF06LaneFunction(name) &&
    (supabase.rpc as unknown as { mock?: unknown })?.mock === undefined
  ) {
    const direct = await f06LaneCallNormalizedWithRetry(name, args);
    if (direct !== null) return direct;
  }
  const maxRetries = isContinuationF06Operation(name)
    ? 0
    : F06_NON_CONTINUATION_ROLLBACK_RETRY_MS.length;
  for (let attempt = 0; ; attempt++) {
    const res = await postgrest(name, args);
    const out = { data: res.data, error: res.error };
    if (
      out.error === null ||
      attempt >= maxRetries ||
      !isRetryableF06LaneRollbackError(out.error)
    ) {
      return out;
    }
    const waitMs = F06_NON_CONTINUATION_ROLLBACK_RETRY_MS[attempt]!;
    await new Promise((resolve) => setTimeout(resolve, waitMs));
  }
}
