import {
  hourlyCashAdmissionRpcName,
  hourlyCashCloseRpcName,
  hourlyCashWithdrawRpcName,
} from '../CashHourlyPolicy.js';
export {
  hourlyCashAdmissionRpcName,
  hourlyCashCloseRpcName,
  hourlyCashWithdrawRpcName,
} from '../CashHourlyPolicy.js';
import { supabase } from './client.js';
import { invalidatePloLightningPostHumanDemandCache } from '../ploLightningPostHumanDemandCache.js';
import { confirmedCashout, type SeatCashoutReceipt } from './seats.js';

export type HourlyCashAdmission = { maxHorses: number; startsGame: boolean };
export async function readHourlyCashAdmissions(): Promise<
  ReadonlyMap<string, HourlyCashAdmission>
> {
  const { data, error } = await supabase.rpc(hourlyCashAdmissionRpcName);
  if (error || !Array.isArray(data)) throw new Error('cash_hourly_admission_unknown');
  const allowed = new Map<string, HourlyCashAdmission>();
  const seen = new Set<string>();
  for (const row of data) {
    if (
      typeof row?.table_id !== 'string' ||
      typeof row.allowed !== 'boolean' ||
      typeof row.starts_game !== 'boolean' ||
      !Number.isInteger(row.max_horses) ||
      row.max_horses < 1 ||
      seen.has(row.table_id)
    )
      throw new Error('cash_hourly_admission_invalid');
    seen.add(row.table_id);
    if (row.allowed)
      allowed.set(row.table_id, { maxHorses: row.max_horses, startsGame: row.starts_game });
  }
  return allowed;
}

/**
 * The cap and the counted tables, as the database's feeder opener sums them
 * (fn_cash_hourly_feeder_admissible): the hour's table_cap and the rows of the
 * capacity census. Null on any failed or malformed read: the caller then
 * treats the owed starts as fitting and releases nothing (HorseVarietyFirst).
 */
export async function readHourlyCashRoom(): Promise<{ cap: number; counted: number } | null> {
  try {
    const [range, census] = await Promise.all([
      supabase.rpc('fn_cash_hourly_table_range'),
      supabase.rpc('fn_cash_hourly_table_capacity_census'),
    ]);
    if (range.error || census.error) return null;
    const row = Array.isArray(range.data) ? range.data[0] : range.data;
    const cap = Number(row?.table_cap);
    if (!Number.isInteger(cap) || cap < 0 || !Array.isArray(census.data)) return null;
    return { cap, counted: census.data.length };
  } catch {
    return null;
  }
}

/**
 * HANDS A SESSION STILL OWES AT THIS STACK, by the engine's own rule (PURE).
 * The same arithmetic as fn_cash_session_hands_owed (20261111174148): the
 * larger of the ten-hand countdown in profit (fn_cash_hit_run_hands_remaining,
 * 20261106203853: the engine acknowledged it, not completed, hands left, and
 * the stack above the baseline) and the Charles big-win count
 * (fn_cash_big_win_hands_remaining: acknowledged, hands left, chips at the
 * table). The engine reads the same two counts (ChipContinuity.
 * hitRunHandsRemaining). A seat below its baseline owes no countdown hands.
 */
export function sessionHandsOwed(row: Record<string, unknown>, stack: number): number {
  if (row.hr_engine_ack !== true) return 0;
  const stackNow = Number(stack) || 0;
  const required = Math.max(0, Math.floor(Number(row.hr_hands_required) || 0));
  const played = Math.max(0, Math.floor(Number(row.hr_hands_played) || 0));
  const countdown =
    row.hr_completed !== true &&
    required > 0 &&
    played < required &&
    stackNow > (Number(row.baseline) || 0)
      ? required - played
      : 0;
  const bigRequired = Math.max(0, Math.floor(Number(row.hr_big_win_required) || 0));
  const bigPlayed = Math.max(0, Math.floor(Number(row.hr_big_win_played) || 0));
  const bigWin = bigRequired > bigPlayed && stackNow > 0 ? bigRequired - bigPlayed : 0;
  return Math.max(countdown, bigWin);
}

/**
 * HANDS OWED IN PROFIT, BY TABLE (2026-11-26). Seats at these tables whose
 * open cash session still owes hands at the seat's current stack, by the
 * engine's own rule (sessionHandsOwed), counted per table. The variety drain
 * prefers, among equal choices, a table whose Horses owe no hands: it empties
 * in one sweep. Review follow-up 2026-11-27: the session row alone counted a
 * seat that had fallen below its baseline (or that the engine had not
 * acknowledged) as owing, though the engine lets it leave. Null on any failed
 * read (no preference).
 */
export async function readHandsOwedByTable(
  tableIds: ReadonlyArray<string>
): Promise<Map<string, number> | null> {
  if (tableIds.length === 0) return new Map();
  try {
    const [sessions, seats] = await Promise.all([
      supabase
        .from('cash_player_session')
        .select(
          'table_id, player_id, baseline, hr_engine_ack, hr_completed, hr_hands_required, hr_hands_played, hr_big_win_required, hr_big_win_played'
        )
        .in('table_id', [...tableIds])
        .is('closed_at', null),
      supabase
        .from('table_seats')
        .select('table_id, user_id, stack')
        .in('table_id', [...tableIds])
        .is('left_at', null),
    ]);
    if (
      sessions.error ||
      seats.error ||
      !Array.isArray(sessions.data) ||
      !Array.isArray(seats.data)
    )
      return null;
    const stackAt = new Map<string, number>();
    for (const r of seats.data as Array<Record<string, unknown>>)
      stackAt.set(`${String(r.table_id)}|${String(r.user_id)}`, Number(r.stack) || 0);
    const out = new Map<string, number>();
    for (const r of sessions.data as Array<Record<string, unknown>>) {
      const id = String(r.table_id);
      const stack = stackAt.get(`${id}|${String(r.player_id)}`);
      // Not seated: the engine's hitRunHandsOwed reads 0 for a seat it does not hold.
      if (stack === undefined || sessionHandsOwed(r, stack) <= 0) continue;
      out.set(id, (out.get(id) ?? 0) + 1);
    }
    return out;
  } catch {
    return null;
  }
}

export type HourlyCashClose =
  | { closed: false; reason: string }
  | { closed: true; departures: SeatCashoutReceipt[] };

/**
 * THE FLOOR POLICY THIS PROCESS HAS SEEN ENABLED (2026-12-05, cost programme
 * round 2). fn_cash_hourly_table_close is the one writer that enables the
 * hourly floor policy for the serving leader (`cash_hourly_table_pacing.
 * enabled_instance_id`), and it does so before every answer below that names
 * a dwell, the cap, a human or closure pacing, or reports a closure. Each of
 * those answers therefore proves the policy is enabled for this instance.
 * 'not_serving_leader' proves the opposite (another instance leads), so it
 * clears the proof and the next boundary asks again; 'not_cash' and 'frozen'
 * return before the enable step and prove nothing.
 */
const POLICY_ENABLED_REASONS: ReadonlySet<string> = new Set([
  'human_departure_dwell',
  'within_cap_or_human',
  'closure_paced',
]);
let floorPolicyEnabledHere = false;

/** True once an answer of fn_cash_hourly_table_close proved the policy enabled for this instance. */
export function hourlyCashFloorPolicyEnabledHere(): boolean {
  return floorPolicyEnabledHere;
}

/**
 * Process-wide TTL for the cached `fn_cash_hourly_table_drain_candidate()` read
 * (Wave 5B). 99%+ of horse-only cash hands are not the floor's sole drain
 * candidate; coalescing a single read every 10 s across all cash tables removes
 * serial 147–185 ms `fn_cash_hourly_table_close` round trips from between-hand
 * gaps while falling through fail-safe on errors, candidate matches, or
 * invalidations (table opens, closures, pacing, or leadership changes).
 */
export const HOURLY_DRAIN_CANDIDATE_CACHE_TTL_MS = 10_000;

export type HourlyDrainCandidateResult = { ok: true; candidateId: string | null } | { ok: false };

let cachedDrainCandidate: { candidateId: string | null; expiresAtMs: number } | null = null;
let inFlightDrainCandidate: Promise<HourlyDrainCandidateResult> | null = null;
let drainCandidateGeneration = 0;

/** Clear the cached hourly drain candidate (table open, closure, pacing, leadership change). */
export function invalidateHourlyDrainCandidateCache(): void {
  cachedDrainCandidate = null;
  inFlightDrainCandidate = null;
  drainCandidateGeneration++;
}

/**
 * Single-flight coalesced read of `fn_cash_hourly_table_drain_candidate()`.
 * Fail-safe: any RPC error or malformed reply returns `{ ok: false }` without
 * populating the cache, so callers fall through to `closeHourlyCashTable(...)`.
 */
export async function readCachedHourlyDrainCandidate(
  ttlMs = HOURLY_DRAIN_CANDIDATE_CACHE_TTL_MS
): Promise<HourlyDrainCandidateResult> {
  const nowMs = Date.now();
  if (cachedDrainCandidate && nowMs < cachedDrainCandidate.expiresAtMs) {
    return { ok: true, candidateId: cachedDrainCandidate.candidateId };
  }
  if (inFlightDrainCandidate) return inFlightDrainCandidate;
  const gen = drainCandidateGeneration;
  const pending = (async (): Promise<HourlyDrainCandidateResult> => {
    try {
      const { data, error } = await supabase.rpc('fn_cash_hourly_table_drain_candidate');
      if (error) return { ok: false };
      if (data !== null && typeof data !== 'string') return { ok: false };
      const candidateId = data;
      if (drainCandidateGeneration === gen && ttlMs > 0) {
        cachedDrainCandidate = {
          candidateId,
          expiresAtMs: Date.now() + ttlMs,
        };
      }
      return { ok: true, candidateId };
    } catch {
      return { ok: false };
    }
  })();
  inFlightDrainCandidate = pending;
  try {
    return await pending;
  } finally {
    if (inFlightDrainCandidate === pending) inFlightDrainCandidate = null;
  }
}

/** Clear the cached floor-policy proof on leadership change or in tests so a
 *  re-elected leader re-stamps `cash_hourly_table_pacing.enabled_instance_id`
 *  even if every waiting cash table is currently empty. */
export function resetHourlyCashFloorPolicyProof(): void {
  floorPolicyEnabledHere = false;
  invalidateHourlyDrainCandidateCache();
}

/** Test seam alias. */
export function resetHourlyCashFloorPolicyProofForTests(): void {
  resetHourlyCashFloorPolicyProof();
}

function noteFloorPolicyAnswer(data: { closed?: unknown; reason?: unknown } | null): void {
  if (data?.closed === true) floorPolicyEnabledHere = true;
  else if (typeof data?.reason === 'string') {
    if (POLICY_ENABLED_REASONS.has(data.reason)) floorPolicyEnabledHere = true;
    else if (data.reason === 'not_serving_leader') floorPolicyEnabledHere = false;
  }
}

/**
 * An EMPTY cash table or a cash table with a seated HUMAN can never be closed
 * by fn_cash_hourly_table_close: its SQL fast path answers `within_cap_or_human`
 * whenever the table holds no live seat or any non-horse seat. Once this
 * process has seen the policy enabled, the engine's own roster answering zero
 * seats or a seated human makes the call a round trip with a known answer.
 * Measured 2026-12-05 (empty tables) and 2026-12-15 (human cash tables: ~124ms
 * p50 on every between-hand boundary). When a human leaves, the next boundary's
 * roster has `hasHuman = false` and asks the database as before.
 */
export function hourlyCashCloseCannotApply(seatedCount: number, hasHuman = false): boolean {
  return floorPolicyEnabledHere && (seatedCount === 0 || hasHuman);
}

/**
 * True when a refusal of the hourly close proves that nobody was cashed out.
 *
 * FIRST ATTEMPT (`unanswered` 0). Any SQLSTATE that means PostgreSQL ended the
 * statement and rolled it back is proof: it was the only request. Everything
 * else leaves the outcome unknown: no code or a PostgREST code (perhaps never
 * answered), class 08 and 40003 (the commit itself is unknown), 57P and 58 (the
 * server stopped), XX (internal error), and 42501/28 (this engine may no longer
 * own the table, so it must not deal on that answer).
 *
 * AFTER AN ATTEMPT WITH NO ANSWER (2026-12-31, review of #15469). The earlier
 * request may still be running and may still commit. The function first waits
 * for it on a lock named after the operation, then reads its receipt. A retry
 * that is cancelled (57014), times out on a lock (55P03) or is chosen as a
 * victim (40P01, 40001) can fail in that very wait, so it says nothing about
 * the first request. Only what the function raises after the lock is proof:
 * class 23, a plain RAISE (P0001), 55000, and the cash-out door's own refusals
 * by name. scripts/ci/test-an-hourly-close-retry-proves-nothing-early.py shows
 * the race on production's own body.
 */
export function hourlyCloseWasUndone(
  error: { code?: string | null; message?: string | null },
  unanswered: number
): boolean {
  // Raised by the seat's own guard or the cash-out door, both after the lock.
  if (error.message?.includes('LIGHTNING_HAND_IN_PROGRESS')) return true;
  const code = error.code ?? '';
  if (!/^(?=.*\d)[0-9A-Z]{5}$/.test(code)) return false;
  if (/^(?:08|28|57P|58|XX)/.test(code) || code === '40003' || code === '42501') return false;
  if (unanswered === 0) return true;
  return (
    code.startsWith('23') ||
    code === 'P0001' ||
    code === '55000' ||
    /^CASHOUT_/.test(error.message ?? '')
  );
}

/** Wait before asking again about a close with no answer: 250 ms, doubling, at most 3 s. */
export function hourlyCashRetryMs(unconfirmed: number): number {
  return Math.min(3000, 250 * 2 ** Math.max(0, Math.min(10, unconfirmed) - 1));
}

/** A repeated unknown outcome always uses the original operation identity. */
export async function closeHourlyCashTable(
  tableId: string,
  operationId: string,
  instanceId: string,
  leaseGeneration: string
): Promise<HourlyCashClose> {
  const { data, error } = await supabase.rpc(hourlyCashCloseRpcName, {
    p_table_id: tableId,
    p_operation_id: operationId,
    p_instance_id: instanceId,
    p_lease_generation: leaseGeneration,
  });
  if (error) throw Object.assign(new Error(error.message), { code: error.code });
  return readHourlyCashClose(data, tableId, operationId);
}

/**
 * SETTLE A CLOSE WHOSE ANSWER WAS LOST (2026-12-31). fn_cash_hourly_table_withdraw
 * waits for any earlier request with this id, then returns its receipt, or
 * withdraws the id so that a request still on its way moves nobody. Either
 * answer is final. It never pays, so it does not time out on a busy floor the
 * way the close can.
 *
 * Null means this database does not have the function yet. The caller then asks
 * the close again, as it did before.
 */
export async function withdrawHourlyCashClose(
  tableId: string,
  operationId: string
): Promise<HourlyCashClose | null> {
  const { data, error } = await supabase.rpc(hourlyCashWithdrawRpcName, {
    p_table_id: tableId,
    p_operation_id: operationId,
  });
  // PostgREST does not know it, or PostgreSQL cannot run it. Never a refusal of authority.
  if (error && (error.code === 'PGRST202' || /^42(?!501)/.test(error.code ?? ''))) return null;
  if (error) throw Object.assign(new Error(error.message), { code: error.code });
  // A withdrawal is final only when it names this very request.
  if (data?.closed === false && (data.operation_id !== operationId || data.table_id !== tableId))
    throw new Error('cash_hourly_withdraw_receipt_invalid');
  return readHourlyCashClose(data, tableId, operationId);
}

/** One reader for a receipt, whichever call returned it. */
function readHourlyCashClose(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  data: any,
  tableId: string,
  operationId: string
): HourlyCashClose {
  noteFloorPolicyAnswer(data);
  if (data?.closed === false && typeof data.reason === 'string') {
    if (
      data.reason === 'closure_paced' ||
      data.reason === 'not_serving_leader' ||
      data.reason === 'within_cap_or_human' ||
      data.reason === 'human_departure_dwell' ||
      data.reason === 'not_cash'
    ) {
      invalidateHourlyDrainCandidateCache();
    }
    return data;
  }
  if (
    data?.closed !== true ||
    data.table_id !== tableId ||
    data.operation_id !== operationId ||
    !Array.isArray(data.departures)
  )
    throw new Error('cash_hourly_close_outcome_unknown');
  const seen = new Set<string>();
  const departures = data.departures.map((r: Record<string, unknown>) => {
    if (
      typeof r?.user_id !== 'string' ||
      typeof r.occupancy_id !== 'string' ||
      !Number.isInteger(r.seat_number) ||
      seen.has(r.occupancy_id)
    )
      throw new Error('cash_hourly_close_receipt_invalid');
    seen.add(r.occupancy_id);
    const receipt = confirmedCashout(r, {
      userId: r.user_id,
      occupancyId: r.occupancy_id,
      seatNumber: r.seat_number as number,
      tableId,
    });
    if (receipt.tournament_table) throw new Error('cash_hourly_close_tournament_refused');
    return receipt;
  });
  invalidateHourlyDrainCandidateCache();
  if (departures.length > 0) {
    invalidatePloLightningPostHumanDemandCache(supabase);
  }
  return { closed: true, departures };
}
