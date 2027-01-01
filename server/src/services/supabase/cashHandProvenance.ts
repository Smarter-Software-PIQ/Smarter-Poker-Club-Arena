import { supabase } from './client.js';
import { recordEndedOccupancy } from './endedOccupancies.js';
import type { HandSeatGeneration } from '../../engine/handSeatGeneration.js';

export interface CashManifestParticipant {
  user_id: string;
  seat_id: string;
  seat_joined_at: string;
  occupancy_id: string;
  stack_before: number;
  is_horse: boolean;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Raised when `fn_cash_capture_hand_manifest` proves under `FOR KEY SHARE` that
 * one or more candidate participant seats have already been vacated
 * (`left_at IS NOT NULL`) or replaced before a card is dealt. Each vacated
 * occupancy is recorded in `endedOccupancies` immediately so neither this hand
 * nor any stale pre-warmed roster can deal the departed stay.
 */
export class CashManifestSeatVacatedError extends Error {
  readonly manifestId: string;
  readonly vacatedOccupancies: readonly string[];

  constructor(manifestId: string, vacatedOccupancies: readonly string[]) {
    super(
      `Cash hand manifest refused pre-deal: ${vacatedOccupancies.length} participant seat(s) already vacated (${vacatedOccupancies.join(', ')})`
    );
    this.name = 'CashManifestSeatVacatedError';
    this.manifestId = manifestId;
    this.vacatedOccupancies = Object.freeze([...vacatedOccupancies]);
  }
}

function extractVacatedOccupancies(
  data: Record<string, unknown>,
  roster: readonly CashManifestParticipant[]
): string[] {
  const vacated = new Set<string>();
  if (Array.isArray(data.vacated_occupancies)) {
    for (const raw of data.vacated_occupancies) {
      if (typeof raw === 'string' && UUID_RE.test(raw)) {
        vacated.add(raw);
      }
    }
  }
  if (Array.isArray(data.issues)) {
    for (const issue of data.issues) {
      if (!issue || typeof issue !== 'object') continue;
      const rec = issue as Record<string, unknown>;
      if (rec.seat_vacated !== true) continue;
      if (typeof rec.occupancy_id === 'string' && UUID_RE.test(rec.occupancy_id)) {
        vacated.add(rec.occupancy_id);
        continue;
      }
      if (typeof rec.user_id === stringType) {
        const match = roster.find((p) => p.user_id === rec.user_id);
        if (match?.occupancy_id) vacated.add(match.occupancy_id);
      }
    }
  }
  return [...vacated];
}

const stringType = 'string';
const CAPTURE_ATTEMPTS = 3;

/** Called once at the real pre-deal boundary. Missing evidence never invents ownership. */
export async function captureCashHandProvenance(
  tableId: string,
  handNumber: number,
  participants: readonly CashManifestParticipant[],
  instanceId: string,
  leaseGeneration: string
): Promise<string> {
  // Freeze before yielding; callers cannot turn a response-loss retry into a different roster.
  const roster = participants.map((participant) => ({ ...participant }));
  const request = {
    p_table_id: tableId,
    p_hand_number: handNumber,
    p_participants: roster,
    p_instance_id: instanceId,
    p_lease_generation: leaseGeneration,
  };
  // A lost response is not a lost manifest: the database may have committed
  // it. fn_cash_capture_hand_manifest returns the same manifest for the same
  // (table, hand, roster, lease), so the identical request is asked again
  // before the hand is dealt without its link (2026-09-22..27: 6 manifests
  // committed whose ids never reached the engine, their hands unlinked).
  let data: any = null;
  let error: { message: string } | null = null;
  for (let attempt = 0; attempt < CAPTURE_ATTEMPTS; attempt++) {
    try {
      ({ data, error } = await supabase.rpc('fn_cash_capture_hand_manifest', request));
    } catch (thrown) {
      data = null;
      error = { message: thrown instanceof Error ? thrown.message : String(thrown) };
    }
    if (!error) break;
  }
  if (error) throw new Error(`Cash provenance capture unavailable: ${error.message}`);
  if (
    data?.version !== 1 ||
    typeof data.manifest_id !== 'string' ||
    !UUID_RE.test(data.manifest_id)
  ) {
    throw new Error('Cash provenance capture returned an invalid receipt');
  }
  const vacatedOccupancies = extractVacatedOccupancies(data as Record<string, unknown>, roster);
  if (vacatedOccupancies.length > 0) {
    for (const occupancyId of vacatedOccupancies) {
      recordEndedOccupancy(occupancyId);
    }
    throw new CashManifestSeatVacatedError(data.manifest_id, vacatedOccupancies);
  }
  return data.manifest_id;
}

export function bindCashHandManifest(
  generations: ReadonlyMap<string, HandSeatGeneration>,
  manifestId: string,
  participants: readonly CashManifestParticipant[]
): Map<string, HandSeatGeneration> {
  if (
    generations.size !== participants.length ||
    new Set(participants.map((p) => p.user_id)).size !== participants.length
  ) {
    throw new Error('Cash provenance participant set mismatch');
  }
  return new Map(
    participants.map((participant) => {
      const generation = generations.get(participant.user_id);
      if (
        !generation ||
        generation.seat_id !== participant.seat_id ||
        generation.seat_joined_at !== participant.seat_joined_at
      ) {
        throw new Error('Cash provenance seat generation mismatch');
      }
      return [
        participant.user_id,
        Object.freeze({
          ...generation,
          occupancy_id: participant.occupancy_id,
          funding_manifest_id: manifestId,
          funding_stack_before: participant.stack_before,
        }),
      ];
    })
  );
}
