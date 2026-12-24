/**
 * F06 TOURNAMENT DEALING & CONTINUATION DIRECT-POSTGRES FAST LANE
 * (Prime-Time Phase 7, Item #13).
 *
 * Modeled 1:1 on `lightningLaneSession.ts`: isolates the 10 F06 tournament
 * hand-number, permit, and continuation operations onto a dedicated verified-TLS
 * `pg.Pool` (`role = engine_lightning_lane`, `poolMax = 8`, `acquireMs = 50`,
 * `SET LOCAL synchronous_commit = on`, pipelined `BEGIN ... SELECT
 * smarter_private.fn_engine_f06_lane($1::text,$2::jsonb,$3::jsonb) ... COMMIT`).
 *
 * Probes `to_regprocedure('smarter_private.fn_engine_f06_lane(text,jsonb,jsonb)')
 * IS NOT NULL AND has_function_privilege(..., 'EXECUTE')` at boot and every
 * 60 seconds until PR B's migration installs the wrapper: while absent, stays
 * cleanly unready and `f06LaneCall` returns `null` in 0 ms with zero errors so
 * every caller transparently executes over PostgREST.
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
  isTournamentManagerFencedError,
  notifyTournamentManagerFenced,
} from './supabase/tournamentManagerFence.js';

export const F06_LANE_POOL_MAX = 8;
export const F06_LANE_ACQUIRE_MS = 50;
export const F06_LANE_IDLE_TIMEOUT_MS = 120_000;
export const F06_LANE_STATEMENT_TIMEOUT_MS = 8_000;
export const F06_LANE_PROBE_RETRY_MS = 60_000;
export const F06_LANE_ROLE = 'engine_lightning_lane';
export const F06_LANE_SQL =
  'SELECT smarter_private.fn_engine_f06_lane($1::text,$2::jsonb,$3::jsonb) AS result';
const DB_TIMEOUT_MS = resolveClientTimeoutMs();

/** All 10 F06 tournament dealing & continuation operations carried by the lane. */
export const F06_LANE_OPERATIONS = {
  fn_f06_allocate_hand_numbers_batch: 'fn_f06_allocate_hand_numbers_batch',
  fn_f06_allocate_hand_number: 'fn_f06_allocate_hand_number',
  fn_f06_hand_number_state: 'fn_f06_hand_number_state',
  fn_f06_begin_and_retain_hand: 'fn_f06_begin_and_retain_hand',
  fn_f06_begin_hand: 'fn_f06_begin_hand',
  fn_f06_retain_hand_continuation: 'fn_f06_retain_hand_continuation',
  fn_f06_claim_hand_continuation: 'fn_f06_claim_hand_continuation',
  fn_f06_cancel_prepared_hand: 'fn_f06_cancel_prepared_hand',
  fn_f06_cancel_retained_prepared_hand: 'fn_f06_cancel_retained_prepared_hand',
  fn_f06_finish_hand: 'fn_f06_finish_hand',
} as const;

export type F06LaneFunction = keyof typeof F06_LANE_OPERATIONS;

export function isF06LaneFunction(fn: string): fn is F06LaneFunction {
  return Object.prototype.hasOwnProperty.call(F06_LANE_OPERATIONS, fn);
}

export type F06LaneError =
  | { message: 'f06_lane_outcome_unknown'; code: 'F06_LANE_UNKNOWN' }
  | { message: 'f06_lane_rolled_back'; code: 'F06_LANE_ROLLED_BACK'; sqlState: string };

export type F06LaneResult = { data: unknown; error: null } | { data: null; error: F06LaneError };

export interface F06LaneClient {
  query(
    text: string,
    values?: unknown[]
  ): Promise<{ rows: Array<Record<string, unknown>>; command?: string | null }>;
  release(destroy?: boolean): void;
}

export interface F06LaneClientSocket {
  on(event: 'error', callback: () => void): unknown;
}

export interface F06LanePool {
  connect(): Promise<F06LaneClient>;
  end(): Promise<void>;
  on(event: 'error', callback: () => void): unknown;
  on(event: 'connect', callback: (socket: F06LaneClientSocket) => void): unknown;
}

export interface F06LaneSnapshot {
  ready: boolean;
  disabled: boolean;
  awaitingWrapperInstall: boolean;
  poolMax: number;
  acquireMs: number;
  active: number;
  committed: number;
  rolledBack: number;
  unknown: number;
  admissionRefused: number;
}

export function verifiedF06LaneConnectionString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    if (
      !['postgres:', 'postgresql:'].includes(url.protocol) ||
      (url.port && url.port !== '5432') ||
      decodeURIComponent(url.username).split('.')[0] !== F06_LANE_ROLE ||
      !url.password ||
      !url.hostname
    ) {
      return null;
    }
    url.search = '';
    url.hash = '';
    return url.toString();
  } catch {
    return null;
  }
}

function laneDefinitionRefusal(error: unknown): boolean {
  const e = error as { code?: unknown; message?: unknown } | null;
  const message = typeof e?.message === 'string' ? e.message : '';
  const code = typeof e?.code === 'string' ? e.code : '';
  return (
    message.startsWith('F06_LANE_') ||
    code === '42883' ||
    code === '42501' ||
    code === '42P01' ||
    code === '3F000'
  );
}

function isOperationAliasMismatch(error: unknown): boolean {
  const e = error as { code?: unknown; message?: unknown } | null;
  const message = typeof e?.message === 'string' ? e.message : '';
  const code = typeof e?.code === 'string' ? e.code : '';
  return code === '22023' && message.includes('OPERATION_INVALID');
}

function hasSqlState(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code);
}

export function createF06LaneSession(deps: {
  readUrl: () => Promise<unknown>;
  openPool: (connectionString: string) => F06LanePool;
  actorHeaders?: () => Record<string, string>;
  log?: (line: string) => void;
  timeoutMs?: number;
  probeRetryMs?: number;
}) {
  const timeoutMs = deps.timeoutMs ?? DB_TIMEOUT_MS;
  const probeRetryMs = deps.probeRetryMs ?? F06_LANE_PROBE_RETRY_MS;
  const statementMs = Math.min(timeoutMs, F06_LANE_STATEMENT_TIMEOUT_MS);
  const BEGIN_SQL = `BEGIN; SET LOCAL synchronous_commit = on; SET LOCAL statement_timeout = '${statementMs}ms'; SET LOCAL idle_in_transaction_session_timeout = '${statementMs}ms'`;
  const PROBE_SQL = `SELECT current_user='${F06_LANE_ROLE}' AND CASE WHEN to_regprocedure('smarter_private.fn_engine_f06_lane(text,jsonb,jsonb)') IS NOT NULL THEN has_function_privilege('smarter_private.fn_engine_f06_lane(text,jsonb,jsonb)','EXECUTE') ELSE false END AS ok`;
  const actorHeaders =
    deps.actorHeaders ?? (() => Object.fromEntries(dataActorHeaders().entries()));

  let pool: F06LanePool | null = null;
  let starting: Promise<boolean> | null = null;
  let probeRetryTimer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  let ready = false;
  let disabled = false;
  let awaitingWrapperInstall = false;
  let useShortOperationNames = false;
  let retriedShortAlias = false;
  let loggedUninstalledOnce = false;
  let active = 0;
  let committed = 0;
  let rolledBack = 0;
  let unknown = 0;
  let admissionRefused = 0;
  const log = deps.log ?? ((line: string) => console.log(line));
  const safeLog = (message: string) => {
    try {
      log(message);
    } catch {
      /* diagnostic only */
    }
  };

  function clearProbeRetryTimer(): void {
    if (probeRetryTimer) {
      clearTimeout(probeRetryTimer);
      probeRetryTimer = null;
    }
  }

  function scheduleProbeRetry(): void {
    if (stopped || disabled || ready || probeRetryTimer || !(probeRetryMs > 0)) return;
    probeRetryTimer = setTimeout(() => {
      probeRetryTimer = null;
      if (!stopped && !disabled && !ready) {
        void start().catch(() => undefined);
      }
    }, probeRetryMs);
    probeRetryTimer.unref?.();
  }

  function start(): Promise<boolean> {
    if (stopped || disabled) return Promise.resolve(false);
    if (ready) return Promise.resolve(true);
    if (starting) return starting;
    clearProbeRetryTimer();
    starting = (async () => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      let closed = false;
      let candidate: F06LanePool | null = null;
      let missingWrapper = false;
      const warmed: F06LaneClient[] = [];
      const prepare = (async () => {
        const connectionString = verifiedF06LaneConnectionString(await deps.readUrl());
        if (!connectionString || stopped || closed) return false;
        candidate = deps.openPool(connectionString);
        candidate.on('error', () =>
          safeLog('[F06LaneSession] idle socket lost; the next call reacquires a socket')
        );
        candidate.on('connect', (socket) => socket.on('error', () => undefined));
        // Probe first socket before opening all 8 sockets so an uninstalled PR B
        // wrapper costs 1 fast probe and closes cleanly with zero noisy retries.
        const firstClient = await candidate.connect();
        if (closed || stopped) {
          firstClient.release(true);
          return false;
        }
        warmed.push(firstClient);
        const firstProbe = await firstClient.query(PROBE_SQL);
        if (firstProbe.rows[0]?.ok !== true || stopped || closed) {
          missingWrapper = !stopped && !closed;
          return false;
        }
        for (let index = 1; index < F06_LANE_POOL_MAX; index++) {
          const client = await candidate.connect();
          if (closed || stopped) {
            client.release(true);
            return false;
          }
          warmed.push(client);
          const result = await client.query(PROBE_SQL);
          if (result.rows[0]?.ok !== true || stopped || closed) return false;
        }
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
          loggedUninstalledOnce = false;
          safeLog(
            '[F06LaneSession] ready: dedicated verified-TLS pool, eight sockets, synchronous commit'
          );
        } else {
          if (!loggedUninstalledOnce) {
            loggedUninstalledOnce = true;
            safeLog(
              missingWrapper
                ? '[F06LaneSession] fn_engine_f06_lane not yet installed; F06 calls stay on PostgREST (probing every 60s)'
                : '[F06LaneSession] unavailable; F06 calls stay on PostgREST (probing every 60s)'
            );
          }
          scheduleProbeRetry();
        }
        return ready;
      } catch {
        if (!loggedUninstalledOnce) {
          loggedUninstalledOnce = true;
          safeLog('[F06LaneSession] unavailable; F06 calls stay on PostgREST (probing every 60s)');
        }
        scheduleProbeRetry();
        return false;
      } finally {
        closed = true;
        if (timer) clearTimeout(timer);
        for (const client of warmed) client.release(!ready);
        if (!ready && candidate) {
          const failed = candidate as F06LanePool;
          if (pool === failed) pool = null;
          void failed.end().catch(() => {});
        }
        starting = null;
      }
    })();
    return starting;
  }

  function disable(reason: string): void {
    if (disabled) return;
    disabled = true;
    ready = false;
    awaitingWrapperInstall = false;
    clearProbeRetryTimer();
    safeLog(`[F06LaneSession] disabled (${reason}); F06 calls stay on PostgREST`);
    const closing = pool;
    pool = null;
    if (closing) void closing.end().catch(() => {});
  }

  function resolveOperationArg(fn: F06LaneFunction): string {
    const canonical = F06_LANE_OPERATIONS[fn];
    return useShortOperationNames ? canonical.replace(/^fn_f06_/, '') : canonical;
  }

  async function call(fn: string, args: Record<string, unknown>): Promise<F06LaneResult | null> {
    if (!isF06LaneFunction(fn)) return null;
    const authority = currentTournamentDataAuthority();
    const selected = pool;
    if (!ready || stopped || disabled || !selected) {
      return null;
    }
    if (active >= F06_LANE_POOL_MAX) {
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
    active++;
    let client: F06LaneClient | null = null;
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
          resolve(null);
        }, F06_LANE_ACQUIRE_MS);
        acquireTimer.unref?.();
      });
      client = await Promise.race([owned, acquisitionBound]);
      if (acquireTimer) clearTimeout(acquireTimer);
      if (!client || stopped) {
        admissionRefused++;
        return null;
      }
      const connection = client;
      dispatched = true;
      const begun = connection.query(BEGIN_SQL);
      const statement = connection.query(F06_LANE_SQL, [
        resolveOperationArg(fn),
        JSON.stringify(args),
        JSON.stringify(headers),
      ]);
      const commit = connection.query('COMMIT');
      for (const reply of [begun, statement, commit]) reply.catch(() => undefined);
      const transaction = (async (): Promise<F06LaneResult | null> => {
        await begun;
        let result: { rows: Array<Record<string, unknown>> };
        try {
          result = await statement;
        } catch (refused) {
          const done = await commit;
          if (hasSqlState(refused) && done.command === 'ROLLBACK' && !expired) {
            if (isOperationAliasMismatch(refused) && !retriedShortAlias) {
              retriedShortAlias = true;
              useShortOperationNames = !useShortOperationNames;
              return null;
            }
            rolledBack++;
            if (isTournamentManagerFencedError(refused)) notifyTournamentManagerFenced(authority);
            if (laneDefinitionRefusal(refused)) disable('the lane wrapper refused the call');
            return {
              data: null,
              error: {
                message: 'f06_lane_rolled_back',
                code: 'F06_LANE_ROLLED_BACK',
                sqlState: String((refused as { code?: unknown }).code),
              },
            };
          }
          throw refused;
        }
        const done = await commit;
        if (done.command !== 'COMMIT') throw new Error('lane_not_committed');
        if (expired) throw new Error('lane_request_boundary');
        committed++;
        return { data: result.rows[0]?.result ?? null, error: null };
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
      safeLog(`[F06LaneSession] ${fn} outcome unknown; reported as a transport failure`);
      return {
        data: null,
        error: { message: 'f06_lane_outcome_unknown', code: 'F06_LANE_UNKNOWN' },
      };
    } finally {
      admitted = false;
      if (acquireTimer) clearTimeout(acquireTimer);
      if (requestTimer) clearTimeout(requestTimer);
      client?.release(destroy);
      active--;
    }
  }

  async function stop(): Promise<void> {
    stopped = true;
    ready = false;
    awaitingWrapperInstall = false;
    clearProbeRetryTimer();
    if (starting) await starting;
    const closing = pool;
    pool = null;
    if (closing) await closing.end();
  }

  function snapshot(): F06LaneSnapshot {
    return {
      ready: ready && !stopped && !disabled,
      disabled,
      awaitingWrapperInstall,
      poolMax: F06_LANE_POOL_MAX,
      acquireMs: F06_LANE_ACQUIRE_MS,
      active,
      committed,
      rolledBack,
      unknown,
      admissionRefused,
    };
  }

  function toPrometheus(): string[] {
    return [
      '# TYPE poker_f06_lane_ready gauge',
      `poker_f06_lane_ready ${ready && !stopped && !disabled ? 1 : 0}`,
      '# TYPE poker_f06_lane_disabled gauge',
      `poker_f06_lane_disabled ${disabled ? 1 : 0}`,
      '# TYPE poker_f06_lane_active gauge',
      `poker_f06_lane_active ${active}`,
      '# TYPE poker_f06_lane_committed_total counter',
      `poker_f06_lane_committed_total ${committed}`,
      '# TYPE poker_f06_lane_rolled_back_total counter',
      `poker_f06_lane_rolled_back_total ${rolledBack}`,
      '# TYPE poker_f06_lane_unknown_total counter',
      `poker_f06_lane_unknown_total ${unknown}`,
      '# TYPE poker_f06_lane_admission_refused_total counter',
      `poker_f06_lane_admission_refused_total ${admissionRefused}`,
    ];
  }

  return { start, call, stop, snapshot, toPrometheus };
}

const session = createF06LaneSession({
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
    new pg.Pool({
      connectionString,
      max: F06_LANE_POOL_MAX,
      connectionTimeoutMillis: 5_000,
      idleTimeoutMillis: F06_LANE_IDLE_TIMEOUT_MS,
      keepAlive: true,
      pipeline: true,
      ssl: enginePgSsl(),
      query_timeout: DB_TIMEOUT_MS,
      statement_timeout: DB_TIMEOUT_MS,
      application_name: `club-arena-engine-f06-lane:${process.pid}`,
    }) as unknown as F06LanePool,
});

export const startF06LaneSession = session.start;
export const f06LaneCall = session.call;
export const stopF06LaneSession = session.stop;
export const f06LaneSnapshot = session.snapshot;
export const f06LaneToPrometheus = session.toPrometheus;

/**
 * Route an F06 RPC through `f06LaneCall` first when `supabase.rpc` is not unit-test
 * mocked; on `null` (lane not yet installed/ready or pool busy), transparently
 * execute on PostgREST `supabase.rpc`.
 */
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
    const direct = await f06LaneCall(name, args);
    if (direct !== null) return direct;
  }
  const res = await postgrest(name, args);
  return { data: res.data, error: res.error };
}
