import { supabase } from '../services/supabase.js';
import { bindToProcessRoot } from '../services/supabase/dataActorContext.js';
import {
  readPersistedTournamentFormatContract,
  type TournamentFormatContract,
} from './tournamentEntryCapacity.js';

/** Matches `public.fn_ca_tournament_admission_snapshot(uuid[])` (`cardinality BETWEEN 1 AND 500`). */
export const TOURNAMENT_ADMISSION_SNAPSHOT_BATCH_SIZE = 500;

export type TournamentAdmissionAbi = 'legacy-capacity-v1' | 'unlimited-mtt-v2';
export interface TournamentAdmissionProjection {
  format_contract: TournamentFormatContract;
  admission_abi: TournamentAdmissionAbi;
  effective_max_players: number | null;
}

interface AdmissionRpcResponse {
  data: unknown;
  error: { message?: string } | null;
}

interface AdmissionSingleFlightState {
  rpcRef: unknown;
  lastObservedSpyCalls: number;
  inFlightByKey: Map<string, Promise<AdmissionRpcResponse>>;
}

const inFlightByClient = new WeakMap<object, AdmissionSingleFlightState>();
const fallbackAdmissionState: AdmissionSingleFlightState = {
  rpcRef: undefined,
  lastObservedSpyCalls: 0,
  inFlightByKey: new Map(),
};

function isObjectKey(value: unknown): value is object {
  return (typeof value === 'object' && value !== null) || typeof value === 'function';
}

function getSpyCallCount(fn: unknown): number | null {
  if (typeof fn !== 'function') return null;
  const calls = (fn as { mock?: { calls?: unknown } }).mock?.calls;
  return Array.isArray(calls) ? calls.length : null;
}

function getAdmissionSingleFlightState(client: unknown): AdmissionSingleFlightState {
  const rpcRef = isObjectKey(client) ? (client as { rpc?: unknown }).rpc : undefined;
  const spyCalls = getSpyCallCount(rpcRef);
  let state: AdmissionSingleFlightState;
  if (!isObjectKey(client)) {
    state = fallbackAdmissionState;
  } else {
    let existing = inFlightByClient.get(client);
    if (!existing) {
      existing = {
        rpcRef,
        lastObservedSpyCalls: 0,
        inFlightByKey: new Map(),
      };
      inFlightByClient.set(client, existing);
    }
    state = existing;
  }

  if (
    state.rpcRef !== rpcRef ||
    (spyCalls !== null && state.lastObservedSpyCalls > 0 && spyCalls < state.lastObservedSpyCalls)
  ) {
    state.rpcRef = rpcRef;
    state.lastObservedSpyCalls = 0;
    state.inFlightByKey.clear();
  }
  return state;
}

/** Strict readback only. This projection never authorizes a purchase or launch. */
export function readTournamentAdmissionSnapshot(
  data: unknown,
  parents: readonly { id: string; format_contract?: unknown }[]
): Map<string, TournamentAdmissionProjection> {
  const fail = (): never => {
    throw new Error('TOURNAMENT_ADMISSION_SNAPSHOT_INVALID');
  };
  if (!data || typeof data !== 'object' || Array.isArray(data)) return fail();
  const result = data as Record<string, unknown>;
  if (result.ok !== true || !Array.isArray(result.entries)) return fail();
  const abi = result.admission_abi;
  if (abi !== 'legacy-capacity-v1' && abi !== 'unlimited-mtt-v2') return fail();
  const expected = new Map(
    parents.map((row) => [row.id, readPersistedTournamentFormatContract(row)])
  );
  if (expected.size !== parents.length || result.entries.length !== parents.length) return fail();
  const projections = new Map<string, TournamentAdmissionProjection>();
  for (const value of result.entries) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return fail();
    const entry = value as Record<string, unknown>;
    const id = entry.tournament_id;
    if (typeof id !== 'string' || !expected.has(id) || projections.has(id)) return fail();
    const format = readPersistedTournamentFormatContract(entry);
    if (format !== expected.get(id)) return fail();
    const cap = entry.effective_max_players;
    const unlimited = abi === 'unlimited-mtt-v2' && (format === 'mtt-v1' || format === 'mtt-v2');
    if (
      unlimited ? cap !== null : typeof cap !== 'number' || !Number.isSafeInteger(cap) || cap <= 0
    )
      return fail();
    projections.set(id, {
      format_contract: format,
      admission_abi: abi,
      effective_max_players: cap as number | null,
    });
  }
  return projections;
}

/** Bounded, pass-owned eligibility/funding read, never a boot-global mode cache. */
export async function projectTournamentAdmission<
  T extends { id: string; format_contract?: unknown },
>(rows: readonly T[]): Promise<Array<T & TournamentAdmissionProjection>> {
  if (new Set(rows.map((row) => row.id)).size !== rows.length)
    throw new Error('TOURNAMENT_ADMISSION_DUPLICATE_PARENT');
  // Validate all loaded parent format contracts upfront so a malformed row in a
  // later chunk fails immediately with 0 wasted PostgREST RPC round-trips.
  const formats = rows.map(readPersistedTournamentFormatContract);
  if (rows.length === 0) return [];

  const singleFlight = getAdmissionSingleFlightState(supabase);
  const out: Array<T & TournamentAdmissionProjection> = [];
  for (let offset = 0; offset < rows.length; offset += TOURNAMENT_ADMISSION_SNAPSHOT_BATCH_SIZE) {
    const end = Math.min(offset + TOURNAMENT_ADMISSION_SNAPSHOT_BATCH_SIZE, rows.length);
    const chunk = rows.slice(offset, end);
    const ids = chunk.map((row) => row.id);
    const flightKey = JSON.stringify(chunk.map((row, index) => [row.id, formats[offset + index]]));

    let pending = singleFlight.inFlightByKey.get(flightKey);
    if (!pending) {
      const created: Promise<AdmissionRpcResponse> = bindToProcessRoot(() =>
        Promise.resolve(
          supabase.rpc('fn_ca_tournament_admission_snapshot', {
            p_tournament_ids: ids,
          })
        )
      )().then((res) => ({
        data: res?.data,
        error: (res?.error as { message?: string } | null) ?? null,
      }));
      const spyCallsAfterInvoke = getSpyCallCount(singleFlight.rpcRef);
      if (spyCallsAfterInvoke !== null) {
        singleFlight.lastObservedSpyCalls = spyCallsAfterInvoke;
      }
      pending = created.finally(() => {
        if (singleFlight.inFlightByKey.get(flightKey) === pending) {
          singleFlight.inFlightByKey.delete(flightKey);
        }
      });
      singleFlight.inFlightByKey.set(flightKey, pending);
    }

    const { data, error } = await pending;
    if (error) throw new Error(`Tournament admission snapshot unreadable: ${error.message}`);
    const projection = readTournamentAdmissionSnapshot(data, chunk);
    for (const row of chunk) out.push({ ...row, ...projection.get(row.id)! });
  }
  return out;
}
