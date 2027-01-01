/**
 * Work-triggered hand projection worker.
 *
 * The accepted-hand RPC commits money, history, tournament chip state and one
 * durable outbox row.  Dashboard/stat/mission projections are intentionally
 * outside that locking path.  This worker is woken by the committing engine,
 * by LISTEN hand_projection_outbox (./handOutboxListener.ts), by Realtime
 * until the 2026-09-10 cutover completes, once at process start, and by a 5 s
 * safety poll that fires only while no drain is running and no causal retry is
 * armed. A failed or dependency-deferred claim owns one bounded exponential
 * retry chain until it commits; that chain is caused by the unresolved durable
 * row and is fenced and joined by the worker lifecycle. Every wake is counted
 * by source in poker_hand_projection_wakes_total so the Realtime -> LISTEN
 * cutover can be measured before the table leaves the publication.
 *
 * THROUGHPUT (2026-09-10). One drain reads the outbox in global hand_number
 * order and projects it as one chain PER TABLE, up to
 * HAND_PROJECTION_DRAIN_CONCURRENCY (default 4) chains at a time. Order
 * inside a table is strict: a chain stops at its first failed or deferred
 * hand and every later hand of that table in the pass is deferred without a
 * round-trip, because the database refuses to leapfrog an earlier outbox row
 * (predecessor_pending) anyway. Across tables the database already
 * serialises with two per-table advisory locks (hand-post-commit:<table>,
 * hand-projection:<table>) and shards the club day counter by backend pid,
 * so N tables in parallel is the concurrency it was built for. Measured
 * before this change: one serial PostgREST call per hand at ~195 ms wall was
 * ~300 hands/min against ~600/min arriving, and the outbox reached 100k rows.
 */

import { AsyncResource } from 'node:async_hooks';
import {
  currentTournamentDataAuthority,
  runWithTournamentDataAuthority,
} from './dataActorContext.js';
import { runWithEventDbPriority } from './eventDatabaseBulkhead.js';
import { supabase } from './client.js';
import { reportError, describeError } from '../errorReporter.js';

type ProjectionRow = {
  hand_id: string;
  table_id?: string | null;
  hand_number: number;
};

type ProjectionResult = {
  ok?: boolean;
  reason?: string;
  queued_reason?: string;
  hand_id?: string;
};

type StatsProjectionFailureCode =
  | 'source_hash_conflict'
  | 'existing_fact_conflict'
  | 'existing_transfer_conflict'
  | 'invalid_stats_payload'
  | 'projection_semantic_refusal'
  | 'projection_rpc_failure';

function statsProjectionFailureCode(
  evidence: string,
  fallback: 'projection_semantic_refusal' | 'projection_rpc_failure'
): StatsProjectionFailureCode {
  if (evidence.includes('source_hash_conflict')) return 'source_hash_conflict';
  if (evidence.includes('existing_fact_conflict')) return 'existing_fact_conflict';
  if (evidence.includes('existing_transfer_conflict')) return 'existing_transfer_conflict';
  if (
    /invalid_payload_shape|payload_bounds|scope_or_duplicate_player|transfer_scope/.test(evidence)
  ) {
    return 'invalid_stats_payload';
  }
  return fallback;
}

/**
 * Persist only a bounded failure category. The durable row deliberately has
 * no player, club, table, cards, payload or raw error text. A recording error
 * never replaces the original projection outcome or removes its outbox row.
 */
async function recordStatsProjectionFailure(
  row: ProjectionRow,
  evidence: string,
  fallback: 'projection_semantic_refusal' | 'projection_rpc_failure'
): Promise<void> {
  try {
    const { error } = await supabase.rpc('ca_record_stats_projection_failure', {
      p_hand_id: row.hand_id,
      p_hand_number: row.hand_number,
      p_failure_code: statsProjectionFailureCode(evidence, fallback),
    });
    if (error) {
      reportError(
        new Error(`Stats projection failure receipt write failed: ${describeError(error)}`),
        'HandProjection.failure_receipt_failed'
      );
    }
  } catch (error) {
    reportError(error, 'HandProjection.failure_receipt_failed');
  }
}

export type HandProjectionDrainSummary = {
  projected: number;
  alreadyCompleted: number;
  deferred: number;
  failed: number;
};

export type HandPostCommitResult = {
  ok?: boolean;
  reason?: string;
  /** A contract-1 answer's real queued reason (readPostCommitAnswer folds it in). */
  queued_reason?: string;
  retryable?: boolean;
  already_completed?: boolean;
  hand_id?: string;
  hand_number?: number;
  pending_addons?: number;
  table_id?: string;
  /** The oldest open envelope at the table (20261118073646 names it). */
  oldest_pending_hand_id?: string;
  oldest_pending_hand_number?: number;
  oldest_pending_committed_at?: string;
};

import {
  isQueuedPostCommitReason,
  readPostCommitAnswer,
  speakPostCommitContract,
} from './postCommitReasons.js';
export { POST_COMMIT_QUEUED_REASONS, isQueuedPostCommitReason } from './postCommitReasons.js';

/**
 * ONE CHAIN HELPER PER TABLE PER PROCESS. On a Lightning host table many
 * hands are in their post-commit step at once. Every one of them that met
 * predecessor_pending used to walk the same up-to-16 earlier envelopes,
 * serially, so N concurrent hosts re-ran one chain N times against the same
 * per-table lock (38 million RPC calls in pg_stat_statements, incident
 * 075013fd). Now the first caller walks the chain; every other caller for
 * the same table awaits that walk and then asks only for its own hand.
 */
const chainHelpers = new Map<string, { walk: Promise<boolean>; endsByMs: number }>();

/** Tables with a chain walk in flight in this process (tests and /health). */
export function postCommitChainHelpersInFlight(): number {
  return chainHelpers.size;
}

/**
 * Consume the immutable work envelope attached to an accepted hand.
 *
 * This call deliberately carries no dealer lease: once the exact settlement
 * transaction commits, completing its frozen obligations is authorized by the
 * durable hand receipt, not by whichever process happens to resume it. The
 * database row lock and completed receipt make concurrent live/worker calls
 * converge exactly once.
 */
export interface HandPostCommitOptions {
  /**
   * This caller's remaining budget. Its own chain walk stops at it, and it
   * joins another caller's walk only if that walk is bound to end within it;
   * otherwise it gets its own queued answer back at once and retries on its
   * own schedule (no timer races the walk). Unset: no bound.
   */
  waitAtMostMs?: number;
  /**
   * Asked before each predecessor this caller's own walk applies; false stops
   * the walk (a Lightning host that lost its lease). Joiners then get their
   * own queued answer back.
   */
  shouldContinue?: () => boolean;
}

/**
 * THE DRAIN YIELDS TO AN ENVELOPE THIS PROCESS IS ABOUT TO APPLY (2026-11-27).
 *
 * The settlement RPC commits the hand and its outbox row in one transaction,
 * and the engine that committed it applies the hand's post-commit envelope
 * itself straight after (ServerTableEngineSettlement, Lightning's backend).
 * The drain runs almost continuously under load, so it read the new outbox
 * row in that same instant and sent fn_project_hand_side_effects for the hand
 * while the engine's own envelope call was still on the wire. Whichever took
 * 'hand-post-commit:<table>' first decided the cost:
 *
 *   engine first      projection waits up to 250 ms, finds the envelope done,
 *                     projects: 1 call (2 for a raked hand, by design).
 *   projection first  projection applies the envelope inside its own call and
 *                     answers predecessor_pending
 *                     (post_commit_completed_in_this_transaction): a second
 *                     full call is owed (a third for a raked hand), and the
 *                     engine's call on the dealing path waits on the mutex.
 *
 * Measured on production 2026-11-27 02:46:44Z to 02:50:33Z (pg_stat_statements
 * and pg_stat_user_tables deltas): 838 hands committed, 1,212
 * fn_project_hand_side_effects calls (1.45 a hand), 148 hands with a stored
 * rake/BBJ obligation (the designed second pass, 0.18 a hand), and 227 calls
 * (0.27 a hand) left over, the projection-first race above.
 *
 * So the drain now skips, without a round trip, a row whose envelope this
 * process has claimed: from the commit reply (handHistory.ts claims it before
 * it wakes the drain) until processHandPostCommitObligations settles for that
 * hand, bounded by LOCAL_ENVELOPE_CLAIM_TTL_MS. The skip is a deferral exactly
 * like predecessor_pending: the outbox row is untouched, the table's later
 * rows wait behind it, and the release wakes the drain. Nothing about who may
 * apply an envelope changes: the claim is process-local scheduling, the
 * database row lock and receipt stay the authority, and a claim that is never
 * released (an engine that stopped before its envelope) expires so the drain
 * remains the crash successor.
 */
export const LOCAL_ENVELOPE_CLAIM_TTL_MS = 3_000;
const localEnvelopeClaims = new Map<string, { expiresAt: number; yielded: boolean }>();
let localEnvelopeYields = 0;

/** The engine that committed `handId` will apply its envelope itself now. */
export function claimLocalPostCommitEnvelope(handId: string): void {
  const now = Date.now();
  if (localEnvelopeClaims.size >= 256) {
    for (const [id, claim] of localEnvelopeClaims)
      if (claim.expiresAt <= now) localEnvelopeClaims.delete(id);
  }
  const yielded = localEnvelopeClaims.get(handId)?.yielded ?? false;
  localEnvelopeClaims.set(handId, { expiresAt: now + LOCAL_ENVELOPE_CLAIM_TTL_MS, yielded });
}

/**
 * This process's attempt at `handId`'s envelope settled (applied, refused or
 * failed). A drain that yielded to it is woken: the row is its again.
 */
export function releaseLocalPostCommitEnvelope(handId: string): void {
  const claim = localEnvelopeClaims.get(handId);
  if (!claim) return;
  localEnvelopeClaims.delete(handId);
  if (claim.yielded)
    // beginDrain() owns single-flight drain_failed reporting and causal retry.
    void wakeHandProjection('local_envelope').catch(() => undefined);
}

/** The drain's check, at the moment it would send the hand's projection. */
function yieldsToLocalEnvelope(handId: string): boolean {
  const claim = localEnvelopeClaims.get(handId);
  if (!claim) return false;
  if (claim.expiresAt <= Date.now()) {
    localEnvelopeClaims.delete(handId);
    return false;
  }
  claim.yielded = true;
  localEnvelopeYields++;
  return true;
}

/** Read-only view for /metrics and specs. */
export function handProjectionLocalEnvelopeYields(): number {
  return localEnvelopeYields;
}

/** Claims held right now (specs). */
export function localPostCommitEnvelopeClaims(): number {
  return localEnvelopeClaims.size;
}

import {
  clearStagedPostCommitF06Hint,
  markCombinedPostCommitF06RpcUnavailable,
  peekStagedPostCommitF06Hint,
  resetCombinedPostCommitF06SupportForTest,
  stagePostCommitF06PermitHint,
  type PostCommitF06PermitHint,
} from './postCommitF06Hint.js';
export {
  resetCombinedPostCommitF06SupportForTest,
  stagePostCommitF06PermitHint,
  type PostCommitF06PermitHint,
};

function isMissingCombinedPostCommitRpcError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const code = String((error as { code?: unknown }).code ?? '');
  const message = String((error as { message?: unknown }).message ?? '');
  if (code === 'PGRST202' || code === '42883') return true;
  return /fn_ca_hand_post_commit_with_f06_receipt.*(?:not find|does not exist)/i.test(message);
}

export async function processHandPostCommitObligations(
  handId: string,
  options: HandPostCommitOptions = {}
): Promise<HandPostCommitResult> {
  // Lightning's callers and every retry reach here without the commit-time
  // claim; the call holds one for its own duration either way.
  claimLocalPostCommitEnvelope(handId);
  try {
    return await applyHandPostCommitObligations(handId, options);
  } finally {
    clearStagedPostCommitF06Hint(handId);
    releaseLocalPostCommitEnvelope(handId);
  }
}

async function applyHandPostCommitObligations(
  handId: string,
  options: HandPostCommitOptions
): Promise<HandPostCommitResult> {
  const started = Date.now();
  const remainingMs = () =>
    options.waitAtMostMs === undefined ? undefined : options.waitAtMostMs - (Date.now() - started);
  const apply = async (id: string): Promise<HandPostCommitResult> => {
    const candidateHint = id === handId ? peekStagedPostCommitF06Hint(id) : undefined;
    const ambientAuthority = candidateHint ? currentTournamentDataAuthority() : null;
    const f06Hint =
      candidateHint &&
      (!ambientAuthority ||
        (ambientAuthority.tournamentId === candidateHint.tournamentId.trim().toLowerCase() &&
          ambientAuthority.leaseGeneration === candidateHint.leaseGeneration.trim().toLowerCase()))
        ? candidateHint
        : undefined;
    const callPostCommitObligationsOnly = (targetId: string) =>
      runWithEventDbPriority('high', () =>
        speakPostCommitContract(
          supabase.rpc('fn_ca_process_hand_post_commit_obligations', { p_hand_id: targetId })
        )
      );
    // Contract 2 (20261118073646): this engine reads table_busy and
    // obligation_lock_busy, so it asks for them.
    let rpcResponse = f06Hint
      ? await runWithTournamentDataAuthority(
          {
            tournamentId: f06Hint.tournamentId,
            leaseGeneration: f06Hint.leaseGeneration,
          },
          () =>
            runWithEventDbPriority('high', () =>
              speakPostCommitContract(
                supabase.rpc('fn_ca_hand_post_commit_with_f06_receipt', {
                  p_hand_id: id,
                  p_tournament_id: f06Hint.tournamentId,
                  p_lease_generation: f06Hint.leaseGeneration,
                  p_permit_id: f06Hint.permitId,
                })
              )
            )
        )
      : await callPostCommitObligationsOnly(id);
    if (f06Hint && rpcResponse.error && isMissingCombinedPostCommitRpcError(rpcResponse.error)) {
      markCombinedPostCommitF06RpcUnavailable();
      rpcResponse = await callPostCommitObligationsOnly(id);
    }
    let data = rpcResponse.data;
    const error = rpcResponse.error;
    if (f06Hint && !error && data && typeof data === 'object' && !Array.isArray(data)) {
      const raw = data as Record<string, unknown>;
      if (raw.f06_receipt !== undefined) {
        f06Hint.onReceipt(raw.f06_receipt);
      }
      if (raw.f06_receipt !== undefined || raw.f06_error !== undefined) {
        const rest = { ...raw };
        delete rest.f06_receipt;
        delete rest.f06_error;
        data = rest;
      }
    }
    // A PostgrestError is a plain object, not an Error. Rethrowing it as-is
    // made every caller that serialised it with String(err) record
    // "[object Object]" - see describeError. Carry the detail in a real Error
    // so the type the callers are annotated for is the type they receive.
    if (error) {
      // A transport deadline can lose the reply after the transaction committed.
      // Reconcile that unknown outcome from the immutable original receipt;
      // never replay a write or accept a different hand's completion.
      try {
        const { data: receipt, error: readError } = await runWithEventDbPriority('high', () =>
          supabase
            .from('hand_atomic_commits')
            .select(
              'hand_id,hand_number,post_commit_completed_at,post_commit_request_hash,post_commit_payload_hash,post_commit_result'
            )
            .eq('hand_id', id)
            .maybeSingle()
        );
        const result = receipt?.post_commit_result;
        if (
          !readError &&
          receipt?.hand_id === id &&
          typeof receipt.post_commit_completed_at === 'string' &&
          Number.isFinite(Date.parse(receipt.post_commit_completed_at)) &&
          /^[0-9a-f]{64}$/.test(receipt.post_commit_request_hash ?? '') &&
          /^[0-9a-f]{64}$/.test(receipt.post_commit_payload_hash ?? '') &&
          Number.isSafeInteger(receipt.hand_number) &&
          result?.ok === true &&
          result.hand_id === id &&
          result.hand_number === receipt.hand_number
        ) {
          return { ...result, already_completed: true };
        }
      } catch {
        /* An unreadable receipt leaves the original outcome unknown. */
      }
      throw new Error(`post-commit obligations RPC failed: ${describeError(error)}`);
    }
    return readPostCommitAnswer((data ?? {}) as HandPostCommitResult);
  };
  const initial = await apply(handId);
  // table_busy / obligation_lock_busy: another session is running this
  // table's head envelope, or a row it needs is held. Walking the chain from
  // here would only queue on the same lock; the caller backs off and retries.
  if (initial.ok === true || initial.reason !== 'predecessor_pending') return initial;

  // A recovered table can have an older accepted hand whose dealer vanished.
  // Retrying only this hand cannot advance that dependency. Waiting for the
  // global statistics outbox instead stranded live tables for minutes.
  // Help ONLY this table's earlier immutable envelopes, oldest first, through
  // the same row-locked, receipt-protected function. Never mark work complete
  // locally and never run dashboard projections on the dealing path.
  let tableId = typeof initial.table_id === 'string' ? initial.table_id : null;
  let handNumber =
    typeof initial.hand_number === 'number' && Number.isSafeInteger(initial.hand_number)
      ? initial.hand_number
      : null;
  if (tableId === null || handNumber === null) {
    // An envelope older than 20261118073646 does not name its table.
    const { data: target, error: targetError } = await runWithEventDbPriority('high', () =>
      supabase
        .from('hand_atomic_commits')
        .select('table_id,hand_number')
        .eq('hand_id', handId)
        .maybeSingle()
    );
    if (targetError)
      throw new Error(`post-commit predecessor lookup failed: ${describeError(targetError)}`);
    if (!target) return initial;
    tableId = target.table_id;
    handNumber = target.hand_number;
  }

  // Single flight: a walk already in flight for this table is joined, never
  // repeated. A joiner asks for its own hand once more only if the walk
  // advanced the table; otherwise the oldest envelope still owns the barrier
  // and its own refusal stands. Another hand's success is never this hand's.
  const inFlight = chainHelpers.get(tableId!);
  if (inFlight) {
    const left = remainingMs();
    if (left !== undefined && inFlight.endsByMs > Date.now() + left) return initial;
    return (await inFlight.walk) ? apply(handId) : initial;
  }
  const left0 = remainingMs();
  const endsByMs = left0 === undefined ? Infinity : Date.now() + left0;

  let walkError: unknown = null;
  const walk: Promise<boolean> = (async () => {
    const { data: earlier, error: earlierError } = await runWithEventDbPriority('high', () =>
      supabase
        .from('hand_atomic_commits')
        .select('hand_id')
        .eq('table_id', tableId)
        .lt('hand_number', handNumber)
        .not('post_commit_payload', 'is', null)
        .is('post_commit_completed_at', null)
        .order('hand_number', { ascending: true })
        .limit(16)
    );
    if (earlierError)
      throw new Error(`post-commit predecessor scan failed: ${describeError(earlierError)}`);
    for (const predecessor of earlier ?? []) {
      // A caller whose budget is spent or whose host lost its lease stops
      // walking; the oldest open envelope keeps its barrier either way.
      if (options.shouldContinue?.() === false) return false;
      const left = remainingMs();
      if (left !== undefined && left <= 0) return false;
      const result = await apply(predecessor.hand_id);
      // The oldest unresolved dependency still owns the barrier on any doubt
      // (a busy answer included): stop at it.
      if (result.ok !== true) return false;
    }
    return true;
  })().catch((error) => {
    walkError = error;
    return false;
  });
  const registered = walk.finally(() => {
    if (chainHelpers.get(tableId!)?.walk === registered) chainHelpers.delete(tableId!);
  });
  chainHelpers.set(tableId!, { walk: registered, endsByMs });
  const helped = await registered;
  if (walkError) throw walkError;
  // Return the requested hand's refusal, not another hand's success receipt.
  if (!helped) return initial;
  // Includes the concurrent-worker case (the read found no earlier work).
  // Only the requested hand's authoritative receipt can unblock its engine.
  return apply(handId);
}

const DRAIN_PAGE = 100;
const DRAIN_MAX = 1_000;
const RETRY_BASE_MS = 250;
const RETRY_MAX_MS = 15_000;

/**
 * An env var read with a default that keeps the worker safe when the value
 * is absent, empty, or nonsense: "" (a copied .env.example line) would
 * otherwise become Number("") === 0 and a 0 ms setInterval.
 */
function boundedEnvInt(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

/* Safety net for a lost wake (dropped LISTEN socket, Realtime channel in
 * CHANNEL_ERROR, worker restarted between commit and wake). One `limit 100`
 * read every 5 s when the outbox is empty is ~3 ms of database time; it is
 * skipped while a drain is already running or a causal retry is armed, so it
 * never resets the retry backoff and never queues a redundant continuation
 * pass. It is a net under the event paths, not a replacement. Since the
 * 2026-09-10 cutover it is also the ONLY cross-process wake on the engine
 * host (no LISTEN credential there; Realtime left the publication), which is
 * why it is bounded below at 250 ms and why pollIsDue never lets an armed
 * retry hold it off for longer than RETRY_MAX_MS plus two intervals. */
export const HAND_PROJECTION_POLL_MS = boundedEnvInt('HAND_PROJECTION_POLL_MS', 5_000, 250, 60_000);
/*
 * Chains in flight at once.
 *
 * Measured on production 2026-09-11, with the engine 45 minutes into a clean
 * start and nothing else wrong:
 *
 *   hands dealt                            825 / min
 *   rows projected by this drain           295 / min
 *   outbox depth                           42,078 and climbing ~530 / min
 *   oldest unprojected row                 77 minutes
 *
 * A drain running at 36% of the rate hands arrive does not have a backlog; it
 * has an unbounded queue. Restarts had been hiding it: each one clears the
 * in-flight work and the depth looks like a spike rather than a slope.
 *
 * The lever is lanes, not the database, and the numbers say which:
 *
 *   fn_project_hand_side_effects  mean 28.3 ms over 1,024,621 calls
 *                                 (pg_stat_statements)
 *   one chain, end to end         ~810 ms
 *   lock waits on hand-projection 0
 *   backend sessions active       9 of 99
 *
 * So about 97% of every chain is a round trip between Hetzner and PostgREST,
 * and the four lanes spend nearly all of their time waiting rather than doing.
 * That is the same shape as the horse decision lane earlier the same day: work
 * that is network-bound, serialised behind a conservatively small default, and
 * costing nothing on the event loop while it waits.
 *
 * Sixteen is the ceiling HAND_PROJECTION_DRAIN_CONCURRENCY_MAX already
 * sanctioned, and at ~810 ms a chain it projects roughly 1,180 rows a minute,
 * which is above the 825 that arrive. It reverses the slope and works the
 * backlog down at about 355 a minute rather than merely slowing the growth.
 *
 * HandProjectionOutboxBacklog's own runbook names this lever and asks for
 * pg_stat_activity to be read for lock waits on hand-projection:<table> first.
 * That check is the zero above; it was done before this changed.
 */
export const HAND_PROJECTION_DRAIN_CONCURRENCY_DEFAULT = 16;
export const HAND_PROJECTION_DRAIN_CONCURRENCY_MAX = 16;

/**
 * Chains projected at once. Read per drain so an operator change and a spec
 * take effect without a restart of the module.
 */
export function handProjectionDrainConcurrency(): number {
  return boundedEnvInt(
    'HAND_PROJECTION_DRAIN_CONCURRENCY',
    HAND_PROJECTION_DRAIN_CONCURRENCY_DEFAULT,
    1,
    HAND_PROJECTION_DRAIN_CONCURRENCY_MAX
  );
}

/**
 * Whether the safety poll should wake the worker now. Pure so the starvation
 * rule is testable on its own: a running drain always wins; an armed causal
 * retry wins only while it is plausibly about to fire. If no drain has
 * STARTED for RETRY_MAX_MS plus two poll intervals, the retry is not doing
 * its job (a lost timer, a fenced epoch) and the poll drains regardless.
 */
export function pollIsDue(state: {
  drainRunning: boolean;
  retryArmed: boolean;
  msSinceLastDrainStart: number;
  pollMs: number;
}): boolean {
  if (state.drainRunning) return false;
  if (!state.retryArmed) return true;
  return state.msSinceLastDrainStart > RETRY_MAX_MS + 2 * state.pollMs;
}

export type HandProjectionWakeSource =
  | 'local' // handHistory.ts after the settlement RPC commits
  | 'realtime' // postgres_changes callback (removed at cutover step 2)
  | 'listen' // NOTIFY hand_projection_outbox via handOutboxListener.ts
  | 'listen_resync' // one drain after every LISTEN (re)connect
  | 'poll' // the 5 s safety timer
  | 'local_envelope' // this process settled an envelope the drain yielded to
  | 'startup'; // startHandProjectionWorker

const wakeCounts: Record<HandProjectionWakeSource, number> = {
  local: 0,
  realtime: 0,
  listen: 0,
  listen_resync: 0,
  poll: 0,
  local_envelope: 0,
  startup: 0,
};

/** Read-only view for /metrics and specs. */
export function handProjectionWakeCounts(): Readonly<Record<HandProjectionWakeSource, number>> {
  return { ...wakeCounts };
}

export type HandProjectionDrainResult = 'projected' | 'already_completed' | 'deferred' | 'failed';

const drainResultCounts: Record<HandProjectionDrainResult, number> = {
  projected: 0,
  already_completed: 0,
  deferred: 0,
  failed: 0,
};
let drainsTotal = 0;
/* Passes that spent the WHOLE budget and were cancelled at it. This is the
   series that says the budget is too small for real load - a number nobody
   has to read a log to find, and the one that would have to move before
   HAND_PROJECTION_DRAIN_DEADLINE_MS is worth changing. */
let drainDeadlineCuts = 0;
let lastDrainStartedAt = 0;

/** Read-only view for /metrics and specs. */
export function handProjectionDrainResultCounts(): Readonly<
  Record<HandProjectionDrainResult, number>
> {
  return { ...drainResultCounts };
}

export function handProjectionWakesToPrometheus(): string[] {
  const out = [
    '# HELP poker_hand_projection_wakes_total Wake signals delivered to the hand projection worker, by source.',
    '# TYPE poker_hand_projection_wakes_total counter',
  ];
  for (const [source, n] of Object.entries(wakeCounts)) {
    out.push(`poker_hand_projection_wakes_total{source="${source}"} ${n}`);
  }
  out.push(
    '# HELP poker_hand_projection_drain_results_total Outbox rows handled by the projection drain, by outcome. rate(result="projected") is the drain throughput.',
    '# TYPE poker_hand_projection_drain_results_total counter'
  );
  for (const [result, n] of Object.entries(drainResultCounts)) {
    out.push(`poker_hand_projection_drain_results_total{result="${result}"} ${n}`);
  }
  out.push(
    '# HELP poker_hand_projection_drains_total Drain passes started since process start.',
    '# TYPE poker_hand_projection_drains_total counter',
    `poker_hand_projection_drains_total ${drainsTotal}`,
    /* HOW LONG THE CURRENT PASS HAS BEEN RUNNING, zero when none is. A pass
       that never settles used to take the safety poll out of service with no
       series anywhere saying so: `drains_total` simply stopped moving, which
       reads identically to a quiet outbox. It is bounded now
       (DRAIN_DEADLINE_MS), and this is the number that shows a pass
       approaching that bound before it is hit. */
    '# HELP poker_hand_projection_drain_age_ms Age of the drain pass in flight, zero when none is.',
    '# TYPE poker_hand_projection_drain_age_ms gauge',
    `poker_hand_projection_drain_age_ms ${drainPromise === null ? 0 : Math.max(0, Date.now() - lastDrainStartedAt)}`,
    '# HELP poker_hand_projection_drain_deadline_cuts_total Drain passes cancelled at HAND_PROJECTION_DRAIN_DEADLINE_MS. A pass cut here settled and queued a continuation; a rising rate means the budget is too small for the arriving load.',
    '# TYPE poker_hand_projection_drain_deadline_cuts_total counter',
    `poker_hand_projection_drain_deadline_cuts_total ${drainDeadlineCuts}`,
    '# HELP poker_hand_projection_local_envelope_yields_total Outbox rows the drain deferred without a call because this process was applying the hand envelope itself.',
    '# TYPE poker_hand_projection_local_envelope_yields_total counter',
    `poker_hand_projection_local_envelope_yields_total ${localEnvelopeYields}`,
    '# HELP poker_hand_projection_drain_concurrency Per-table chains the drain projects at once (HAND_PROJECTION_DRAIN_CONCURRENCY).',
    '# TYPE poker_hand_projection_drain_concurrency gauge',
    `poker_hand_projection_drain_concurrency ${handProjectionDrainConcurrency()}`,
    '# HELP poker_hand_projection_poll_interval_seconds Safety poll interval (HAND_PROJECTION_POLL_MS).',
    '# TYPE poker_hand_projection_poll_interval_seconds gauge',
    `poker_hand_projection_poll_interval_seconds ${HAND_PROJECTION_POLL_MS / 1000}`
  );
  return out;
}

let channel: ReturnType<typeof supabase.channel> | null = null;
let pollTimer: ReturnType<typeof setInterval> | null = null;
let drainPromise: Promise<HandProjectionDrainSummary> | null = null;
let wakeAfterDrain = false;
let stopping = false;
let workerActive = false;
let runOwnedDrain: (() => Promise<HandProjectionDrainSummary>) | null = null;
let lifecycleEpoch = 0;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let retryAttempt = 0;
// Sweep state is scheduling only. Durable outbox/SQL receipts remain authority.
let sweep = {
  cursor: 0,
  ceiling: null as number | null,
  blocked: new Set<string>(),
  retryOwed: false,
};
let continueSweep = false;
let drainGeneration = 0;
function resetSweep(): void {
  sweep = {
    cursor: 0,
    ceiling: null,
    blocked: new Set<string>(),
    retryOwed: false,
  };
  continueSweep = false;
}

function emptySummary(): HandProjectionDrainSummary {
  return { projected: 0, alreadyCompleted: 0, deferred: 0, failed: 0 };
}

/**
 * Project one table's rows, oldest first, stopping at the first row the
 * database did not consume. Every later row of that table in this pass is
 * deferred without a round-trip: its predecessor is still in the outbox, so
 * fn_project_hand_side_effects would answer predecessor_pending. A row
 * another process already finished (not_pending) does not stop the chain.
 */
async function projectChain(
  chain: ProjectionRow[],
  blockedTables: Set<string>,
  summary: HandProjectionDrainSummary,
  deadlineAt: number,
  budget: AbortSignal
): Promise<boolean> {
  const key = chainKey(chain[0]);
  /* Rows this pass will not reach are DEFERRED, never dropped: the outbox row
     is untouched and the continuation the pass queues comes back for it. */
  const deferRest = (from: number): false => {
    const remaining = chain.length - from;
    summary.deferred += remaining;
    drainResultCounts.deferred += remaining;
    return false;
  };
  for (let i = 0; i < chain.length; i++) {
    if (stopping) return false;
    const row = chain[i];
    if (blockedTables.has(key)) {
      const remaining = chain.length - i;
      summary.deferred += remaining;
      drainResultCounts.deferred += remaining;
      return true;
    }
    /* THE BUDGET IS READ HERE TOO (2026-09-12, second repair). This loop used
       to test `stopping` and nothing else, so a chain that started before the
       deadline ran every one of its up-to-DRAIN_PAGE rows after it. */
    if (budget.aborted || Date.now() >= deadlineAt) return deferRest(i);
    /* This process's engine is applying this hand's envelope right now
       (claimLocalPostCommitEnvelope). Sending the projection would race it for
       the table mutex and, winning, cost a second full call. Defer it like
       predecessor_pending, without a round trip; the release wakes the drain. */
    if (yieldsToLocalEnvelope(row.hand_id)) {
      summary.deferred++;
      drainResultCounts.deferred++;
      blockedTables.add(key);
      continue;
    }
    let failureReceiptRecorded = false;
    try {
      // The projection function calls the envelope inside this request, so it
      // speaks the same answer contract (20261118073646).
      const { data: projected, error: projectError } = await speakPostCommitContract(
        supabase.rpc('fn_project_hand_side_effects', { p_hand_id: row.hand_id })
      ).abortSignal(budget);
      /* THE PASS CANCELLED ITS OWN CALL. Not a failed hand: the durable row is
         still there, and if the transaction committed anyway the next pass
         reads `not_pending` and counts it already_completed. The shared client
         already abandons any call at SUPABASE_TIMEOUT_MS (15 s) exactly this
         way, so cancelling mid-RPC is a path this worker has always taken. */
      if (budget.aborted) return deferRest(i);
      if (projectError) {
        await recordStatsProjectionFailure(
          row,
          describeError(projectError),
          'projection_rpc_failure'
        );
        failureReceiptRecorded = true;
        throw new Error(`fn_project_hand_side_effects failed: ${describeError(projectError)}`);
      }
      const result = readPostCommitAnswer((projected ?? {}) as ProjectionResult);
      if (result.ok === true) {
        summary.projected++;
        drainResultCounts.projected++;
      } else if (result.reason === 'not_pending') {
        // Another engine process owned the same durable row and committed
        // before this RPC acquired it.  No projection was skipped.
        summary.alreadyCompleted++;
        drainResultCounts.already_completed++;
      } else if (isQueuedPostCommitReason(result.reason)) {
        // Preserve the row. predecessor_pending: the predecessor is owned by
        // its own retry or by another process. table_busy /
        // obligation_lock_busy (20261118073646): the envelope wrote nothing
        // and asks for a retry. The causal retry armed for this pass comes back.
        summary.deferred++;
        drainResultCounts.deferred++;
        blockedTables.add(key);
      } else {
        summary.failed++;
        drainResultCounts.failed++;
        blockedTables.add(key);
        await recordStatsProjectionFailure(
          row,
          String(result.reason ?? ''),
          'projection_semantic_refusal'
        );
        reportError(
          new Error(`[HandProjection] hand ${row.hand_number} refused: ${JSON.stringify(result)}`),
          'HandProjection.semantic_refusal'
        );
      }
    } catch (err) {
      // A cancelled call arrives here when the transport rejects rather than
      // answering. Same reading as above: the budget ended the pass, and a
      // routine handoff is not an Error anyone should be paged for.
      if (budget.aborted) return deferRest(i);
      summary.failed++;
      drainResultCounts.failed++;
      blockedTables.add(key);
      if (!failureReceiptRecorded) {
        await recordStatsProjectionFailure(row, describeError(err), 'projection_rpc_failure');
      }
      reportError(err, 'HandProjection.rpc_failed', {
        handId: row.hand_id,
        handNumber: row.hand_number,
      });
    }
  }
  return true;
}

/**
 * Rows with no table_id (none in production; the column is NOT NULL for every
 * row the settlement RPC writes) share one serial chain so their global
 * hand_number order is still honoured.
 */
function chainKey(row: ProjectionRow): string {
  return row.table_id ?? '';
}

/** One chain per table, in order of each table's first row, rows in hand_number order. */
function chainsByTable(rows: ProjectionRow[]): ProjectionRow[][] {
  const byTable = new Map<string, ProjectionRow[]>();
  for (const row of rows) {
    const key = chainKey(row);
    const chain = byTable.get(key);
    if (chain) chain.push(row);
    else byTable.set(key, [row]);
  }
  return [...byTable.values()];
}

/**
 * Bounded fan-out: at most `concurrency` chains in flight, each strictly
 * ordered inside itself. Chains are taken in first-row order so the oldest
 * outbox row is always among the first started.
 */
async function projectChains(
  chains: ProjectionRow[][],
  concurrency: number,
  blockedTables: Set<string>,
  summary: HandProjectionDrainSummary,
  deadlineAt: number,
  budget: AbortSignal
): Promise<Set<string>> {
  let next = 0;
  const completed = new Set<string>();
  const lanes = Math.max(1, Math.min(concurrency, chains.length));
  await Promise.all(
    Array.from({ length: lanes }, async () => {
      while (!stopping && Date.now() < deadlineAt) {
        const chain = chains[next++];
        if (!chain) return;
        // Only a chain the lane walked to its end may advance the cursor past
        // its rows. A chain cut by the budget leaves the cursor behind it.
        if (!(await projectChain(chain, blockedTables, summary, deadlineAt, budget))) return;
        completed.add(chainKey(chain[0]));
      }
    })
  );
  return completed;
}

// Pagination deliberately supports only positive, exactly representable integers.
// Reject unsupported BIGINT values rather than rounding a durable ordering key.
function projectionHandNumber(row: unknown): number {
  if (!row || typeof row !== 'object') throw new Error('projection ordering row malformed');
  const value = (row as { hand_number?: unknown }).hand_number;
  if (typeof value !== 'number' && !(typeof value === 'string' && /^[1-9][0-9]*$/.test(value)))
    throw new Error('projection ordering number malformed');
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number <= 0) {
    throw new Error('projection ordering number unsupported');
  }
  return number;
}

/**
 * One of the pass's own reads, under the pass's budget.
 *
 * A cancelled request rejects on some transports and answers with an error
 * object on others - PostgREST through supabase-js does the latter, an aborted
 * fetch the former - and the pass must read the same either way. It must never
 * turn its OWN budget into a thrown failure: `beginDrain` reports a rejected
 * pass as HandProjection.drain_failed, and a handoff is not a fault.
 */
async function readUnderBudget(
  read: PromiseLike<{ data: unknown; error: unknown }>,
  budget: AbortSignal
): Promise<{ data: unknown; error: unknown }> {
  try {
    return await read;
  } catch (err) {
    if (!budget.aborted) throw err;
    return { data: null, error: err };
  }
}

function projectionRows(data: unknown, limit: number): ProjectionRow[] {
  if (!Array.isArray(data) || data.length > limit) {
    throw new Error('projection ordering response malformed');
  }
  for (const row of data) {
    projectionHandNumber(row);
    if (typeof row.hand_id !== 'string' || !row.hand_id) {
      throw new Error('projection ordering identity malformed');
    }
  }
  return data as ProjectionRow[];
}

/**
 * A BUDGET THAT CANNOT END A CALL IS NOT A BUDGET (2026-09-12, second repair).
 *
 * The first repair moved the deadline out of a wrapper and into the pass's own
 * loops, so that nothing could start beside a pass still in flight. It did
 * stop a second pass - and it did not stop the first one. Every `Date.now() <
 * deadlineAt` sits BETWEEN awaits, and no call the pass makes was ever handed
 * anything that could cancel it, so a PostgREST call that does not answer
 * parks the pass for as long as it likes. `drainPromise` stays non-null,
 * `pollIsDue` returns false at its first line, and the 5 s safety poll - the
 * only cross-process wake left on the engine host - stays off until the
 * process is replaced.
 *
 * Measured on engine-01 running exactly that repair (6d15727d, live 06:56:02Z
 * to 07:55:56Z on 2026-09-12). One pass started at 07:35:12Z and was still in
 * flight when the process was replaced twenty minutes later:
 *
 *   poker_hand_projection_drain_age_ms      109,245 -> 1,187,842  (9.9x 120 s)
 *   poker_hand_projection_drains_total      frozen at 641 for 19 min
 *   ..._drain_results_total{projected}      frozen at 23,625 - zero rows
 *   ..._drain_results_total{deferred|failed|already_completed}  frozen too
 *   ..._wakes_total{source="poll"}          frozen at 83 - poll never ran
 *   ..._wakes_total{source="local"}         24,758 -> 25,844 - all swallowed
 *   poker_hand_projection_outbox_depth      1,230 -> 2,205
 *   poker_event_loop_delay_p99_ms           21 ms, flat - it was not busy
 *
 * So the pass owns an AbortController now, the budget aborts it, and every
 * call the pass makes carries its signal. At the bound the calls in flight are
 * CANCELLED rather than abandoned: each await settles, the loops unwind, the
 * pass returns its summary, the lane clears, and the continuation it queues is
 * the only thing that runs next. That is both invariants at once - the promise
 * always settles (2026-09-11) and nothing runs beside the pass (2026-09-12).
 */
async function runDrain(): Promise<HandProjectionDrainSummary> {
  drainsTotal++;
  lastDrainStartedAt = Date.now();
  const deadlineAt = lastDrainStartedAt + DRAIN_DEADLINE_MS;
  const budget = new AbortController();
  const budgetTimer = setTimeout(() => {
    drainDeadlineCuts++;
    budget.abort(
      new Error(
        `[HandProjection] drain pass spent its ${DRAIN_DEADLINE_MS}ms budget - ` +
          'cancelling the calls it still owns so it settles and queues a continuation'
      )
    );
  }, DRAIN_DEADLINE_MS);
  budgetTimer.unref?.();
  try {
    return await drainPass(deadlineAt, budget.signal);
  } finally {
    // The pass is over either way; a live timer here would abort the next one.
    clearTimeout(budgetTimer);
  }
}

async function drainPass(
  deadlineAt: number,
  budget: AbortSignal
): Promise<HandProjectionDrainSummary> {
  const summary = emptySummary();
  const generation = ++drainGeneration;
  const epoch = lifecycleEpoch;
  const ownsSweep = () => !stopping && generation === drainGeneration && epoch === lifecycleEpoch;
  let cursor = sweep.cursor;
  let ceiling = sweep.ceiling;
  if (cursor === 0) sweep.retryOwed = false;
  let visited = 0;
  const concurrency = handProjectionDrainConcurrency();
  // A table whose chain stopped in an earlier page of this pass stays
  // blocked for the whole pass: its later rows need the same predecessor.
  const blockedTables = new Set(sweep.blocked);
  /* THE PASS IS BOUNDED, NOT ABANDONED (2026-09-12). The deadline must be
     observed by the loop doing the work: a wrapper that merely rejects leaves
     this pass running and hands its lane to a second pass beside it - the one
     thing this worker must never do, because per-table chain order is its
     entire purpose. Orphaned passes kept PostgREST chains alive on the same
     client the lease heartbeats use and starved them, which killed and rebuilt
     every table on the platform for five hours until a restart cleared them.
     `deadlineAt` and `budget` are the same bound read two ways: the loops read
     the timestamp before they start more work, and the signal ends the work
     already in flight. runDrain above owns both. */

  while (!stopping && visited < DRAIN_MAX && Date.now() < deadlineAt) {
    const buildOutboxPageQuery = () => {
      let q = supabase
        .from('hand_projection_outbox')
        .select('hand_id,table_id,hand_number')
        .gt('hand_number', cursor)
        .order('hand_number', { ascending: true })
        .abortSignal(budget);
      if (ceiling !== null) q = q.lte('hand_number', ceiling);
      return q.limit(Math.min(DRAIN_PAGE, DRAIN_MAX - visited));
    };
    let { data, error } = await readUnderBudget(buildOutboxPageQuery(), budget);
    if (
      error &&
      !budget.aborted &&
      ownsSweep() &&
      /supabase_timeout|ECONNRESET|UND_ERR_SOCKET|503|502|504|PGRST002/i.test(describeError(error))
    ) {
      ({ data, error } = await readUnderBudget(buildOutboxPageQuery(), budget));
    }
    if (!ownsSweep()) return summary;
    // The budget cancelled this read. That is the bound doing its job, not a
    // transport fault: end the pass here and let the block below queue the
    // continuation. Reporting a routine handoff as an Error is what made the
    // first version of this bound look like an outage in error reporting.
    if (budget.aborted) break;
    if (error)
      throw new Error(`projection outbox read failed: ${describeError(error)}`, { cause: error });

    const rows = projectionRows(data, Math.min(DRAIN_PAGE, DRAIN_MAX - visited));
    if (rows.length === 0) break;

    // The page is in global hand_number order, so for every table it holds
    // that table's OLDEST pending rows: no chain starts behind a row this
    // pass has not seen. Pages are projected one after another for the same
    // reason - a table split across two pages keeps its order.
    let nextCursor = cursor;
    for (const row of rows) {
      const number = projectionHandNumber(row);
      if (number <= nextCursor || (ceiling !== null && number > ceiling)) {
        throw new Error('projection ordering page outside bounds');
      }
      nextCursor = number;
    }
    // Validate the entire page before advancing or projecting any of its rows.
    const completed = await projectChains(
      chainsByTable(rows),
      concurrency,
      blockedTables,
      summary,
      deadlineAt,
      budget
    );
    // A deadline may leave chains unstarted. Advance only the contiguous
    // prefix handled by settled chains, never across the first unstarted row.
    for (const row of rows) {
      if (!completed.has(chainKey(row))) break;
      cursor = projectionHandNumber(row);
    }
    visited += rows.length;

    if (rows.length < DRAIN_PAGE) break;
  }

  if (!ownsSweep()) return summary;
  const retryOwed = sweep.retryOwed || summary.failed > 0 || summary.deferred > 0;
  if (budget.aborted) {
    /* THE PASS SPENT ITS BUDGET, so it publishes no sweep. It cannot know its
       own frontier - the read that would capture one is cancelled with
       everything else - and a ceiling a pass never saw is not a bound. What it
       does owe is a return, so the next pass starts from a clean cursor under
       the causal retry. This is the one exit that must not throw: a pass
       ending at its bound is a handoff, and reporting a handoff as an Error is
       how the first version of this bound filled error reporting with
       HandProjection.drain_failed every two minutes for ninety minutes. */
    resetSweep();
    sweep.retryOwed = true;
    return summary;
  }
  if (
    (visited >= DRAIN_MAX || Date.now() >= deadlineAt) &&
    (ceiling === null || cursor < ceiling)
  ) {
    // Capture a finite frontier once, so continuous inserts cannot postpone
    // returning to an older blocked table forever.
    if (ceiling === null) {
      const { data, error } = await readUnderBudget(
        supabase
          .from('hand_projection_outbox')
          .select('hand_id,table_id,hand_number')
          .order('hand_number', { ascending: false })
          .abortSignal(budget)
          .limit(1),
        budget
      );
      if (!ownsSweep()) return summary;
      if (budget.aborted) {
        // The budget cancelled the frontier read itself. No sweep may be
        // published carrying a ceiling this pass never saw.
        resetSweep();
        sweep.retryOwed = true;
        return summary;
      }
      if (error)
        throw new Error(`projection frontier read failed: ${describeError(error)}`, {
          cause: error,
        });
      const frontier = projectionRows(data, 1);
      // Only a verified empty array proves there is no remaining frontier.
      ceiling =
        frontier.length === 0 ? cursor : Math.max(cursor, projectionHandNumber(frontier[0]));
    }
    sweep = { cursor, ceiling, blocked: blockedTables, retryOwed };
    continueSweep = cursor < ceiling;
  }
  if (!continueSweep) {
    resetSweep();
    sweep.retryOwed = retryOwed;
  }

  return summary;
}

function cancelCausalRetry(resetAttempt: boolean): void {
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
  if (resetAttempt) retryAttempt = 0;
}

function armCausalRetry(): void {
  if (!workerActive || stopping || retryTimer) return;
  const epoch = lifecycleEpoch;
  const delayMs = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** Math.min(retryAttempt, 6));
  retryAttempt++;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    if (!workerActive || stopping || lifecycleEpoch !== epoch) return;
    void beginDrain();
  }, delayMs);
  retryTimer.unref?.();
}

/**
 * A DRAIN THAT NEVER SETTLES DISABLES THE ONLY REMAINING WAKE (2026-09-11).
 *
 * `pollIsDue` opens with `if (state.drainRunning) return false`, and
 * `drainRunning` is `drainPromise !== null`. The escape hatch below it - "no
 * drain has STARTED for RETRY_MAX_MS plus two poll intervals, so the retry is
 * not doing its job" - is written for a stuck RETRY and is unreachable for a
 * stuck DRAIN, because the first line has already returned. So one pass whose
 * promise never resolves takes the poll out of service permanently.
 *
 * That is not hypothetical. Measured on engine-01 this evening:
 * `poker_hand_projection_drains_total` frozen at 324 and
 * `..._drain_results_total{result="projected"}` frozen at 73,438 across
 * fifteen minutes, while `poker_hand_projection_outbox_depth` climbed from
 * 24,442 to 27,356 and its oldest row passed fifty-one minutes. The engine was
 * healthy and dealing throughout. The wedge began during an image build on the
 * same host, when the box was at load 20 and every database call was slow.
 *
 * It wedges so completely because the two cross-process wakes are gone: the
 * Realtime channel is in CHANNEL_ERROR (logged repeatedly) and LISTEN is
 * unconfigured on this host. The 5 s poll is the whole net, and this is what
 * switches it off.
 *
 * THE FIX IS TO MAKE THE PROMISE ALWAYS SETTLE, not to let a second drain
 * start beside a first. Ordering inside a table's chain is what this worker
 * exists to preserve, so two concurrent passes is the one thing that must not
 * happen. A bounded pass restores every net that already exists: the promise
 * clears, `pollIsDue` answers again, and the causal retry re-arms.
 *
 * WHY 120,000 STAYS (measured 2026-09-12, engine-01, Prometheus at 15 s).
 * Two separate repairs have now been written for this bound and neither of
 * them was about the NUMBER, so it is worth saying what the number is:
 *
 *   quiet outbox (depth 0-50)      drain_age_ms 100 - 3,000
 *   working a backlog             drain_age_ms 39,226 / 61,052 / 79,670
 *   the longest pass that settled  98,166 ms   (06:20Z, depth ~870)
 *   passes over 120,000 in 24 h    one, and it was the wedge above
 *
 * So real load reaches about 82% of this budget and stops. A bigger number
 * would not have saved the wedged pass - it ran to 9.9x - and a smaller one
 * would cut passes that are working. The bound was never the defect; being
 * unenforceable was. poker_hand_projection_drain_deadline_cuts_total is the
 * series to read before anyone changes it: a rate that climbs while
 * `projected` also climbs is a budget too small for the arriving load.
 */
const DRAIN_DEADLINE_MS = boundedEnvInt(
  'HAND_PROJECTION_DRAIN_DEADLINE_MS',
  120_000,
  10_000,
  600_000
);

export { DRAIN_DEADLINE_MS as HAND_PROJECTION_DRAIN_DEADLINE_MS };

/** Start or join the one process-wide ordered drain. */
function beginDrain(): Promise<HandProjectionDrainSummary> {
  if (drainPromise) {
    wakeAfterDrain = true;
    return drainPromise;
  }
  continueSweep = false;
  const active = runDrain();
  drainPromise = active;
  let causalRetryOwed = false;
  void active
    .then((summary) => {
      causalRetryOwed = summary.failed > 0 || summary.deferred > 0;
    })
    .catch((err) => {
      causalRetryOwed = true;
      drainGeneration++; // A failed pass cannot publish stale sweep state.
      reportError(err, 'HandProjection.drain_failed');
    })
    .finally(() => {
      if (drainPromise === active) drainPromise = null;
      causalRetryOwed ||= sweep.retryOwed;
      if ((continueSweep || (wakeAfterDrain && !causalRetryOwed)) && workerActive && !stopping) {
        wakeAfterDrain = false;
        void beginDrain();
      } else if (causalRetryOwed && workerActive && !stopping) {
        wakeAfterDrain = false;
        armCausalRetry();
      } else if (!causalRetryOwed) {
        retryAttempt = 0;
      }
    });
  return active;
}

/**
 * Coalesce every transaction/LISTEN/Realtime/poll work signal onto the active
 * worker. The source is counted even when the worker is inactive so a wake
 * arriving before start or after stop is still visible on /metrics.
 */
export function wakeHandProjection(
  source: HandProjectionWakeSource = 'local'
): Promise<HandProjectionDrainSummary> {
  wakeCounts[source]++;
  if (!workerActive || stopping || !runOwnedDrain) return Promise.resolve(emptySummary());
  // A fresh causal signal supersedes a pending backoff and is permission to
  // try immediately. It also resets the backoff because the dependency state
  // may have changed since the preceding refusal.
  cancelCausalRetry(true);
  return runOwnedDrain();
}

/**
 * Subscribe before the startup drain.  INSERTs committed during the snapshot
 * are therefore delivered live; duplicate wakes are harmless because the
 * outbox row is the database transaction's claim.
 */
export function startHandProjectionWorker(): void {
  if (workerActive) return;
  // Only process startup may establish this worker's authority. A manager
  // can signal existing durable work, never create a service-context escape.
  if (currentTournamentDataAuthority() !== null) {
    throw new Error('Hand projection worker must start outside tournament authority');
  }
  // Capture the worker owner once. An idle drain woken by a tournament must
  // not send global outbox requests under that tournament's lease. This
  // private, zero-argument callback only drains server-owned durable claims.
  runOwnedDrain = AsyncResource.bind(beginDrain, 'HandProjection.worker');
  workerActive = true;
  stopping = false;
  lifecycleEpoch++;
  drainGeneration++;
  resetSweep();
  cancelCausalRetry(true);

  const ch = supabase
    .channel(`hand-projection-outbox:${process.pid}`)
    .on(
      'postgres_changes',
      { event: 'INSERT', schema: 'public', table: 'hand_projection_outbox' },
      () => {
        void wakeHandProjection('realtime');
      }
    )
    .subscribe((status: string) => {
      if (status === 'SUBSCRIBED') {
        void wakeHandProjection('realtime');
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
        reportError(
          new Error(`Hand projection outbox channel entered ${status}`),
          'HandProjection.realtime_channel_failed'
        );
      }
    });
  channel = ch;

  if (pollTimer) clearInterval(pollTimer);
  pollTimer = setInterval(() => {
    // A running drain already owns the outbox and an armed causal retry will
    // drain within RETRY_MAX_MS; a poll on top of either would only queue a
    // redundant pass or reset a deliberate backoff. pollIsDue bounds the
    // second case so a retry can never hold the poll off indefinitely.
    if (!workerActive || stopping) return;
    if (
      !pollIsDue({
        drainRunning: drainPromise !== null,
        retryArmed: retryTimer !== null,
        msSinceLastDrainStart: Date.now() - lastDrainStartedAt,
        pollMs: HAND_PROJECTION_POLL_MS,
      })
    )
      return;
    // beginDrain() owns single-flight drain_failed reporting and causal retry.
    void wakeHandProjection('poll').catch(() => undefined);
  }, HAND_PROJECTION_POLL_MS);
  pollTimer.unref?.();

  // Also drain immediately.  This covers a process that starts while Realtime
  // and LISTEN are unavailable; normal local commits still wake this worker
  // directly.
  void wakeHandProjection('startup');
}

export async function stopHandProjectionWorker(): Promise<void> {
  workerActive = false;
  stopping = true;
  runOwnedDrain = null;
  lifecycleEpoch++;
  drainGeneration++;
  resetSweep();
  wakeAfterDrain = false;
  cancelCausalRetry(true);
  localEnvelopeClaims.clear();
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = null;
  const ch = channel;
  channel = null;
  if (ch) {
    await Promise.resolve(supabase.removeChannel(ch)).catch((err) =>
      reportError(err, 'HandProjection.realtime_channel_remove_failed')
    );
  }
  // Join by identity. A drain's completion callback cannot create another one
  // after the lifecycle fence, but the loop makes that ownership guarantee
  // explicit and protects future continuation changes.
  while (drainPromise) {
    const active = drainPromise;
    await active.catch(() => undefined);
    if (drainPromise === active) drainPromise = null;
  }
}
