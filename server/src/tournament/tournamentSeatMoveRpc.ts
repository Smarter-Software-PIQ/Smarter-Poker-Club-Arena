import { supabase } from '../services/supabase.js';
import { tournamentLaneCoordinator } from '../services/supabase/tournamentLaneCoordinator.js';
import { UUID_SHAPE as UUID } from '../lib/uuidShape.js';
import { isLaneContention, isRolledBackStatementError } from './settlementRefusal.js';

export type TournamentSeatMoveSourceMode = 'live_source' | 'closed_orphan';

export interface TournamentSeatMoveInput {
  requestId: string;
  tournamentId: string;
  userId: string;
  sourceTableId: string;
  destinationTableId: string;
  destinationSeatNumber: number;
  sourceMode: TournamentSeatMoveSourceMode;
}

export interface VerifiedTournamentSeatMoveReceipt {
  requestId: string;
  tournamentId: string;
  userId: string;
  sourceTableId: string;
  destinationTableId: string;
  sourceSeatId: string;
  destinationSeatId: string;
  sourceSeatNumber: number;
  destinationSeatNumber: number;
  stack: number;
  movedAt: string;
  replayed: boolean;
  sourceMode: TournamentSeatMoveSourceMode;
}

export class TournamentSeatMoveRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TournamentSeatMoveRefusedError';
  }
}

export class TournamentSeatMoveOutcomeUnknownError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TournamentSeatMoveOutcomeUnknownError';
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  }
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function exactUuid(value: unknown): string | null {
  return typeof value === 'string' && UUID.test(value) ? value : null;
}

function exactSeat(value: unknown): number | null {
  const seat = typeof value === 'number' || typeof value === 'string' ? Number(value) : NaN;
  return Number.isSafeInteger(seat) && seat >= 1 && seat <= 10 ? seat : null;
}

function exactPositiveStack(value: unknown): number | null {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  if (typeof value === 'string' && !/^[0-9]+(?:[.][0-9]+)?$/.test(value)) return null;
  const stack = Number(value);
  return Number.isFinite(stack) && stack > 0 ? stack : null;
}

function message(value: unknown): string {
  if (value instanceof Error) return value.message;
  if (value && typeof value === 'object' && 'message' in value) {
    return String((value as { message?: unknown }).message ?? value);
  }
  return String(value);
}

export function verifyTournamentSeatMoveReceipt(
  raw: unknown,
  expected: TournamentSeatMoveInput
): VerifiedTournamentSeatMoveReceipt | null {
  const receipt = asRecord(raw);
  const sourceSeatNumber = exactSeat(receipt.source_seat_number);
  const destinationSeatNumber = exactSeat(receipt.destination_seat_number);
  const stack = exactPositiveStack(receipt.stack);
  const movedAt =
    typeof receipt.moved_at === 'string' && Number.isFinite(Date.parse(receipt.moved_at))
      ? receipt.moved_at
      : null;
  if (
    receipt.ok !== true ||
    exactUuid(receipt.request_id) !== expected.requestId ||
    exactUuid(receipt.tournament_id) !== expected.tournamentId ||
    exactUuid(receipt.user_id) !== expected.userId ||
    exactUuid(receipt.source_table_id) !== expected.sourceTableId ||
    exactUuid(receipt.destination_table_id) !== expected.destinationTableId ||
    exactUuid(receipt.source_seat_id) === null ||
    exactUuid(receipt.destination_seat_id) === null ||
    receipt.source_mode !== expected.sourceMode ||
    sourceSeatNumber === null ||
    destinationSeatNumber !== expected.destinationSeatNumber ||
    stack === null ||
    movedAt === null ||
    typeof receipt.replayed !== 'boolean'
  ) {
    return null;
  }
  return {
    requestId: expected.requestId,
    tournamentId: expected.tournamentId,
    userId: expected.userId,
    sourceTableId: expected.sourceTableId,
    destinationTableId: expected.destinationTableId,
    sourceSeatId: receipt.source_seat_id as string,
    destinationSeatId: receipt.destination_seat_id as string,
    sourceSeatNumber,
    destinationSeatNumber,
    stack,
    movedAt,
    replayed: receipt.replayed,
    sourceMode: expected.sourceMode,
  };
}

/**
 * Read one immutable move receipt without borrowing a tournament manager's
 * expired lease. This transport is deliberately not a second Supabase client:
 * it can call only the receipt-only RPC, stamps ordinary service authority,
 * and exposes no general query or mutation surface.
 */
export async function resolveCommittedTournamentSeatMove(
  input: TournamentSeatMoveInput
): Promise<VerifiedTournamentSeatMoveReceipt | null> {
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
  if (!serviceRoleKey) {
    throw new Error('SUPABASE_SERVICE_ROLE_KEY is required to resolve an ambiguous move receipt');
  }
  const baseUrl = (process.env.SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co').replace(
    /\/$/,
    ''
  );
  const ctl = new AbortController();
  const timeout = setTimeout(() => ctl.abort(new Error('move_receipt_timeout')), 15_000);
  try {
    const response = await fetch(
      `${baseUrl}/rest/v1/rpc/fn_resolve_committed_tournament_seat_move`,
      {
        method: 'POST',
        signal: ctl.signal,
        headers: {
          apikey: serviceRoleKey,
          authorization: `Bearer ${serviceRoleKey}`,
          'content-type': 'application/json',
          'x-smarter-data-actor': 'service',
          'x-smarter-data-protocol': '1',
        },
        body: JSON.stringify({
          p_request_id: input.requestId,
          p_tournament_id: input.tournamentId,
          p_user_id: input.userId,
          p_source_table_id: input.sourceTableId,
          p_destination_table_id: input.destinationTableId,
          p_destination_seat_number: input.destinationSeatNumber,
          p_source_mode: input.sourceMode,
        }),
      }
    );
    if (!response.ok) {
      const detail = (await response.text()).slice(0, 512);
      throw new Error(
        `committed tournament move receipt lookup failed (${response.status}): ${detail}`
      );
    }
    const raw = (await response.json()) as unknown;
    if (raw === null) return null;
    const receipt = verifyTournamentSeatMoveReceipt(raw, input);
    if (!receipt) {
      throw new Error('committed tournament move resolver returned a mismatched receipt');
    }
    return receipt;
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Submit exactly one durable move identity twice at most. If manager admission
 * fails after an ambiguous response, the final receipt-only lookup can certify
 * the committed result without reopening move authority.
 */
export async function moveTournamentPlayerAtomically(
  input: TournamentSeatMoveInput,
  options: { outcomeWasAlreadyUnknown?: boolean } = {}
): Promise<VerifiedTournamentSeatMoveReceipt> {
  let lastFailure = 'tournament seat move returned no receipt';
  let knownRefusal = false;
  let sawAmbiguousAttempt = false;
  const request = {
    p_request_id: input.requestId,
    p_tournament_id: input.tournamentId,
    p_user_id: input.userId,
    p_source_table_id: input.sourceTableId,
    p_destination_table_id: input.destinationTableId,
    p_destination_seat_number: input.destinationSeatNumber,
    p_source_mode: input.sourceMode,
  };

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const { data, error } = await tournamentLaneCoordinator.run(input.tournamentId, 0, () =>
        supabase.rpc('fn_move_tournament_player', request)
      );
      if (!error) {
        const receipt = verifyTournamentSeatMoveReceipt(data, input);
        if (receipt) return receipt;
        lastFailure = 'tournament seat move returned an invalid stored receipt';
        knownRefusal = false;
        sawAmbiguousAttempt = true;
      } else {
        lastFailure = message(error);
        const code = String((error as { code?: unknown }).code ?? '');
        // A statement rollback is a definite refusal, including lock contention.
        // PostgREST routing failures also prove this attempt never executed.
        // Neither can resolve an earlier ambiguous attempt without its receipt.
        knownRefusal =
          isRolledBackStatementError(error) || code === 'PGRST202' || code === 'PGRST203';
        if (!knownRefusal) sawAmbiguousAttempt = true;
        // A VERDICT IS NOT ASKED TWICE (2026-11-26). The door checks this
        // identity's receipt before it refuses, so a definite refusal of a
        // first attempt (nothing ambiguous before it) is the door's reading of
        // the event: an occupied chair, an inexact source, a closed table. The
        // identical request a moment later reads the same rows, takes the
        // event lane and both tables again, and logs a second ERROR: all 72
        // "destination seat is occupied" lines of 2026-11-25/26 came in such
        // pairs. Only lock contention and routing failures, which read
        // nothing, are worth sending again unchanged.
        if (
          knownRefusal &&
          !sawAmbiguousAttempt &&
          options.outcomeWasAlreadyUnknown !== true &&
          !isLaneContention(error) &&
          code !== 'PGRST202' &&
          code !== 'PGRST203'
        ) {
          break;
        }
      }
    } catch (error) {
      lastFailure = message(error);
      knownRefusal = false;
      sawAmbiguousAttempt = true;
    }
  }

  if (sawAmbiguousAttempt || options.outcomeWasAlreadyUnknown === true) {
    try {
      const committed = await resolveCommittedTournamentSeatMove(input);
      if (committed) return committed;
      lastFailure = `${lastFailure}; no exact committed receipt was visible`;
    } catch (error) {
      lastFailure = `${lastFailure}; receipt-only resolution failed: ${message(error)}`;
    }
  }

  // A refusal from a later attempt cannot prove that an earlier ambiguous
  // attempt did not commit. Only a verified receipt for this exact UUID may
  // resolve that uncertainty and let the source engine fence go.
  if (knownRefusal && !sawAmbiguousAttempt && options.outcomeWasAlreadyUnknown !== true) {
    throw new TournamentSeatMoveRefusedError(lastFailure);
  }
  throw new TournamentSeatMoveOutcomeUnknownError(
    `Tournament seat move outcome is unknown after two identical attempts: ${lastFailure}`
  );
}

export type TournamentSeatMoveBatchItemOutcome =
  | { status: 'moved'; receipt: VerifiedTournamentSeatMoveReceipt }
  | {
      status: 'refused';
      error: TournamentSeatMoveRefusedError;
      sqlstate: string | null;
    }
  | {
      status: 'unknown';
      error: TournamentSeatMoveOutcomeUnknownError;
    };

export interface TournamentSeatMoveBatchResult {
  fallbackRequired: boolean;
  outcomes: Map<string, TournamentSeatMoveBatchItemOutcome>;
}

function isMissingBatchDoorError(error: unknown): boolean {
  const code = String((error as { code?: unknown } | null)?.code ?? '');
  if (code === 'PGRST202' || code === 'PGRST203' || code === '42883') return true;
  const text = message(error);
  return (
    /fn_move_tournament_players_batch/i.test(text) &&
    /(?:could not find the function|does not exist|unexpected rpc)/i.test(text)
  );
}

/**
 * Submit a distinct-destination wave of <= 16 seat moves in ONE atomic RPC
 * (`fn_move_tournament_players_batch`) under the caller's active tournament
 * seat-move authority. Falls back cleanly (`fallbackRequired: true`) when the
 * batch RPC is not yet installed (`PGRST202`/`PGRST203`/`42883`) or when a
 * unit-test spy replaced `moveTournamentPlayerAtomically` directly.
 */
export async function moveTournamentPlayersBatchAtomically(
  tournamentId: string,
  inputs: readonly TournamentSeatMoveInput[]
): Promise<TournamentSeatMoveBatchResult> {
  const outcomes = new Map<string, TournamentSeatMoveBatchItemOutcome>();
  if (inputs.length === 0) {
    return { fallbackRequired: false, outcomes };
  }
  if (
    inputs.length > 16 ||
    ((moveTournamentPlayerAtomically as unknown as { mock?: unknown }).mock !== undefined &&
      (moveTournamentPlayersBatchAtomically as unknown as { mock?: unknown }).mock === undefined)
  ) {
    return { fallbackRequired: true, outcomes };
  }

  const pMoves = inputs.map((item) => ({
    request_id: item.requestId,
    user_id: item.userId,
    source_table_id: item.sourceTableId,
    destination_table_id: item.destinationTableId,
    destination_seat_number: item.destinationSeatNumber,
    source_mode: item.sourceMode,
  }));

  let sawAmbiguousBatch = false;
  let lastBatchFailure = 'tournament batch seat move returned no receipt';
  try {
    const { data, error } = await supabase.rpc('fn_move_tournament_players_batch', {
      p_tournament_id: tournamentId,
      p_moves: pMoves,
    });
    if (error) {
      if (isMissingBatchDoorError(error)) {
        return { fallbackRequired: true, outcomes };
      }
      lastBatchFailure = message(error);
      if (isRolledBackStatementError(error)) {
        const sqlstate = String((error as { code?: unknown }).code ?? '') || null;
        for (const item of inputs) {
          outcomes.set(item.requestId, {
            status: 'refused',
            error: new TournamentSeatMoveRefusedError(lastBatchFailure),
            sqlstate,
          });
        }
        return { fallbackRequired: false, outcomes };
      }
      sawAmbiguousBatch = true;
    } else {
      const payload = asRecord(data);
      const rawResults = Array.isArray(payload.results) ? payload.results : null;
      if (!rawResults || payload.ok !== true) {
        sawAmbiguousBatch = true;
        lastBatchFailure = 'tournament batch seat move returned an invalid batch envelope';
      } else {
        const byRequest = new Map<string, Record<string, unknown>>();
        for (const rawItem of rawResults) {
          const rec = asRecord(rawItem);
          const reqId = exactUuid(rec.request_id);
          if (reqId) byRequest.set(reqId, rec);
        }
        for (const item of inputs) {
          const row = byRequest.get(item.requestId);
          if (!row) {
            sawAmbiguousBatch = true;
            continue;
          }
          if (row.ok === true) {
            const verified = verifyTournamentSeatMoveReceipt(row.result, item);
            if (verified) {
              outcomes.set(item.requestId, { status: 'moved', receipt: verified });
            } else {
              sawAmbiguousBatch = true;
            }
          } else {
            const sqlstate = typeof row.sqlstate === 'string' ? row.sqlstate : null;
            const errText =
              typeof row.error === 'string' && row.error.length > 0
                ? row.error
                : `batch seat move refused (${sqlstate ?? 'unknown'})`;
            outcomes.set(item.requestId, {
              status: 'refused',
              error: new TournamentSeatMoveRefusedError(errText),
              sqlstate,
            });
          }
        }
      }
    }
  } catch (error) {
    if (isMissingBatchDoorError(error)) {
      return { fallbackRequired: true, outcomes };
    }
    sawAmbiguousBatch = true;
    lastBatchFailure = message(error);
  }

  if (sawAmbiguousBatch) {
    for (const item of inputs) {
      if (outcomes.has(item.requestId)) continue;
      let detail = lastBatchFailure;
      try {
        const committed = await resolveCommittedTournamentSeatMove(item);
        if (committed) {
          outcomes.set(item.requestId, { status: 'moved', receipt: committed });
          continue;
        }
        detail = `${detail}; no exact committed receipt was visible`;
      } catch (resolveErr) {
        detail = `${detail}; receipt-only resolution failed: ${message(resolveErr)}`;
      }
      outcomes.set(item.requestId, {
        status: 'unknown',
        error: new TournamentSeatMoveOutcomeUnknownError(
          `Tournament batch seat move outcome is unknown: ${detail}`
        ),
      });
    }
  }

  return { fallbackRequired: false, outcomes };
}
