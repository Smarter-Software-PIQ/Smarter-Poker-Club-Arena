import {
  horseObserverReadContextKey,
  type HorseObserverReadContext,
} from '../HorseObserverReadContext.js';

/** Closed operational reasons only; never transport errors, cards or provider responses. */
export const HORSE_HISTORY_LOAD_FAILURES = [
  'provider_error',
  'provider_empty_response',
  'provider_source_mismatch',
  'provider_invalid_window',
  'provider_deadline',
  'provider_thrown',
] as const;
export type HorseHistoryLoadFailure = (typeof HORSE_HISTORY_LOAD_FAILURES)[number];
export type HorseHistoryLoadReporter = (reason: HorseHistoryLoadFailure) => void;

/**
 * WHERE A HYDRATED WINDOW CAME FROM, AND WHEN IT WAS READ (determ21, 2026-12-17). The shared raw-read cache of
 * Wave 7B (#13477, services/HorseOwnPublicHistory.ts) can hand a new worker memory a window read up to 15 minutes
 * earlier; before this record the consumer stamped such a window with the delivery time, so nothing downstream could
 * tell a 14-minute-old read from a fresh one. Every load now reports the instant the database was asked (the
 * read's own p_before cutoff), how the window was served and how many hands this observer was dealt and had
 * committed under the same read key since that instant. Diagnostic and counters only unless the default-off option
 * ownPublicHistoryIsAsOfItsRead is on (then the packet is stamped with readAtMs; services/HorseOwnPublicHistory.ts).
 */
export type HorseOwnHistoryServedSource = 'fresh' | 'shared_cache' | 'joined_flight';
export interface HorseOwnHistoryServed {
  readonly source: HorseOwnHistoryServedSource;
  /** Epoch ms of the database read (its p_before cutoff), never the delivery time. */
  readonly readAtMs: number;
  /** Own hands (same observer, variant, format, dealt count) committed after readAtMs and before delivery. */
  readonly ownHandsSinceRead: number;
}
export type HorseOwnHistoryServedReporter = (served: HorseOwnHistoryServed) => void;
export type HorseOwnPublicHistoryLoader = (
  context: HorseObserverReadContext,
  report?: HorseHistoryLoadReporter,
  served?: HorseOwnHistoryServedReporter
) => Promise<unknown>;

const PENDING_REASONS = ['loading', 'load_capacity'] as const;
const AVAILABLE_REASONS = ['packet_ready', 'worker_acknowledged', 'packet_after_cutoff'] as const;
const UNAVAILABLE_REASONS = [
  ...HORSE_HISTORY_LOAD_FAILURES,
  'cache_disposed',
  'retry_load_capacity',
  'retention_invalid_claim',
  'retention_heap_unavailable',
  'retention_heap_headroom',
  'retention_capacity',
  'invalid_window',
  'context_mismatch',
  'packet_size_refused',
  'load_rejected',
  'load_thrown',
] as const;
export type HorseHistoryReadReason =
  | (typeof PENDING_REASONS)[number]
  | (typeof AVAILABLE_REASONS)[number]
  | (typeof UNAVAILABLE_REASONS)[number];
export interface HorseHistoryReadProvenance {
  readonly version: 1;
  readonly context: HorseObserverReadContext;
  readonly decisionTimeMs: number;
  /** Cache availability, not proof that this worker consumed loaded history. */
  readonly state: 'pending' | 'available' | 'unavailable';
  readonly reason: HorseHistoryReadReason;
}

export function horseHistoryReadProvenanceIsValid(
  value: unknown,
  context: HorseObserverReadContext,
  state: unknown,
  decisionTimeMs: number
): value is HorseHistoryReadProvenance {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const p = value as Record<string, unknown>;
  const key = horseObserverReadContextKey(context);
  if (
    !key ||
    Object.keys(p).length !== 5 ||
    !['version', 'context', 'decisionTimeMs', 'state', 'reason'].every((k) =>
      Object.hasOwn(p, k)
    ) ||
    p.version !== 1 ||
    !Number.isSafeInteger(p.decisionTimeMs) ||
    (p.decisionTimeMs as number) < 0 ||
    p.decisionTimeMs !== decisionTimeMs ||
    horseObserverReadContextKey(p.context) !== key ||
    p.state !== state
  )
    return false;
  const reasons: readonly string[] =
    p.state === 'pending'
      ? PENDING_REASONS
      : p.state === 'available'
        ? AVAILABLE_REASONS
        : p.state === 'unavailable'
          ? UNAVAILABLE_REASONS
          : [];
  return typeof p.reason === 'string' && reasons.includes(p.reason);
}
