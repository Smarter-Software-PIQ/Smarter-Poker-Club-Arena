import {
  admitCompletedHandExactRead,
  opponentMemoryFailureKind,
  opponentMemoryLatencyEdge,
  queryError,
} from './HorseOpponentMemory.js';
import {
  HORSE_EXACT_OPPONENT_PROFILES_CACHE_TTL_MS,
  invalidateExactHorseOpponentProfilesCache,
  readExactHorseOpponentProfilesCoalesced,
} from './horseExactOpponentProfilesCache.js';
import { supabase } from './supabase.js';
import { bindToProcessRootPreservingBackgroundLane } from './supabase/dataActorContext.js';
import {
  memoryVariant,
  validOpponentProfile,
  type DurableOpponentProfile,
  type MemoryMode,
  type MemorySize,
} from '../engine/HorseOpponentMemory.js';
import {
  publicMemoryDomainIsValid,
  publicMemoryDomainKey,
} from '../engine/HorsePublicMemoryDomain.js';
import { noteFire } from '../engine/BrainTelemetry.js';

export { HORSE_EXACT_OPPONENT_PROFILES_CACHE_TTL_MS, invalidateExactHorseOpponentProfilesCache };

/**
 * RECEIPTS (2026-11-07). This read serves every completed hand that carries
 * its original speed/ante domain (every live hand since #9693), so it leaves
 * the same proof the legacy reader leaves, under its own names:
 *   horse_exact_memory_read_ok            a validated exact-domain result
 *   horse_exact_memory_read_ms_{le50|le100|le250|le500|le1000|gt1000}
 *   horse_exact_memory_read_{failed|timeout|busy}   transport or admission
 *   horse_exact_memory_read_invalid       the response failed receipt validation
 * Without these, horse_exact_profiles was read and written for hours while
 * the flush showed horse_opponent_memory_read_ok = 0 and the proof kit called
 * memory reads absent.
 */
const INVALID = 'exact public memory unavailable';

/** Saved-only exact context read. No legacy fallback, initializer or background IO. */
export async function readExactHorseOpponentProfiles(
  userIds: string[],
  variant: string,
  mode: MemoryMode,
  size: MemorySize,
  domain: unknown,
  signal?: AbortSignal
): Promise<DurableOpponentProfile[]> {
  if (!publicMemoryDomainIsValid(domain) || !memoryVariant(variant)) return [];
  const ids = [
    ...new Set(
      userIds
        .filter((id): id is string => typeof id === 'string')
        .map((id) => id.trim().toLowerCase())
        .filter((id) => id.length > 0)
    ),
  ].sort();
  if (!ids.length || ids.length > 10) throw Error('invalid exact public memory roster');

  const startedAt = Date.now();
  const domainKey = publicMemoryDomainKey(domain);
  const cacheKey = JSON.stringify([variant, mode, size, domainKey, ids]);

  const outcome = await readExactHorseOpponentProfilesCoalesced({
    supabaseClient: supabase,
    cacheKey,
    sortedUserIds: ids,
    callerSignal: signal,
    executeTransport: (sharedSignal) => {
      // 2026-11-24 (incident 1e532243): run this read-only, separately-admitted
      // SECURITY DEFINER query at process root (service actor) so it never takes
      // FOR KEY SHARE on engine_tournament_leases or consumes/trips EventDbBulkhead.
      const executeAtRoot = bindToProcessRootPreservingBackgroundLane(async () => {
        const response = await supabase
          .rpc('fn_horse_exact_profiles_read', {
            p_user_ids: ids,
            p_variant: variant,
            p_mode: mode,
            p_size: size,
            p_speed: domain.speed,
            p_ante: domain.ante,
          })
          .abortSignal(sharedSignal);
        if (response.error) throw queryError(INVALID, response.error);
        return response.data;
      });
      return admitCompletedHandExactRead(executeAtRoot);
    },
    validateProfiles: (data) => {
      if (
        !Array.isArray(data) ||
        data.length > ids.length ||
        new Set(data.map((p) => p?.user_id)).size !== data.length ||
        data.some(
          (p) =>
            !validOpponentProfile(p) ||
            !ids.includes(p.user_id) ||
            p.variant !== variant ||
            p.mode !== mode ||
            p.size !== size ||
            publicMemoryDomainKey(p.public_memory_domain) !== domainKey
        )
      ) {
        return null;
      }
      return data as DurableOpponentProfile[];
    },
  });

  if (outcome.kind === 'caller_aborted') {
    const abortError = queryError(INVALID, {
      code: '',
      name: 'AbortError',
      message: 'AbortError: aborted',
    });
    noteFire('horse_exact_memory_read_timeout');
    throw abortError;
  }

  if (outcome.kind === 'transport_error') {
    // The admission refusal keeps its own identity so callers can still log a
    // busy refusal as one throttled line; a query error carries only its class.
    const kind = opponentMemoryFailureKind(outcome.error);
    if (kind === 'timeout') noteFire('horse_exact_memory_read_timeout');
    else if (kind === 'busy') noteFire('horse_exact_memory_read_busy');
    else noteFire('horse_exact_memory_read_failed');
    throw outcome.error;
  }

  if (outcome.kind === 'invalid_receipt') {
    noteFire('horse_exact_memory_read_invalid');
    throw Error(INVALID);
  }

  noteFire('horse_exact_memory_read_ok');
  noteFire(`horse_exact_memory_read_ms_${opponentMemoryLatencyEdge(Date.now() - startedAt)}`);
  return outcome.profiles;
}
