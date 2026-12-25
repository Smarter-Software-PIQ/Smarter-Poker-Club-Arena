/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  SHARED PUBLIC TOURNAMENT HUD SNAPSHOT REGISTRY (Item #14b)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Holds the latest shared, public tournament HUD snapshot published in memory by
 * TournamentManagerBase so every ServerTableEngine serializer can attach it to
 * SNAPSHOT / DELTA / GET /state payloads in O(1) with ZERO database reads and
 * ZERO per-viewer allocation.
 *
 * PRIVACY & WIRE-DEDUP INVARIANTS (HARD LAWS):
 * 1. Public fields ONLY — NEVER store user_id, heroRank, heroRebuys, hole cards,
 *    or any per-player private field here. TableStateHub serializes ONE shared
 *    SNAPSHOT per room for seated players, observers, and anonymous tables.
 * 2. Stable timestamps ONLY — `updated_at_ms` is stamped ONLY when at least one
 *    semantic field changes; `level_ends_at_ms` and `break_ends_at_ms` are
 *    boundary timestamps (or `null`), NEVER a ticking countdown. This preserves
 *    TableStateHub's `wireStateEquals` no-op fast path and emits 0 spurious
 *    RFC-6902 DELTA ops on idle/non-transition publishes.
 * 3. `break_ends_at_ms` MUST be `null` while `break_phase === 'last_hand'` —
 *    never invent a countdown before every table finishes the last hand.
 * 4. `paid_places` MUST mirror `src/lib/tournamentPaidPlaces.ts`: omitted on
 *    satellites, omitted on unfinalized non-Spin tournaments, and omitted when
 *    places are non-contiguous (`1..N`).
 */

import { isSatelliteEvent, type SatelliteIdentity } from './isSatelliteEvent.js';
import { isSpinTournament, resolvePayoutStructure, type PayoutSubject } from './payoutStructure.js';

export type TournamentHudBreakPhase = 'last_hand' | 'counting_down';

export interface TournamentHudWireSnapshot {
  tournament_id: string;
  level_index?: number;
  level_number?: number;
  small_blind?: number;
  big_blind?: number;
  ante?: number;
  level_ends_at_ms?: number | null;
  is_break?: boolean;
  break_phase?: TournamentHudBreakPhase | null;
  break_ends_at_ms?: number | null;
  tables_finishing?: number | null;
  is_clock_paused?: boolean;
  players_remaining?: number;
  /** players_remaining is the recorded field (recordedHudField.ts), not a count of chairs. */
  players_recorded?: boolean;
  average_stack?: number;
  prize_pool?: number;
  prize_pool_finalized?: boolean;
  hand_for_hand?: boolean;
  paid_places?: number;
  is_addon_period?: boolean;
  mystery_top_bounty_cents?: number | null;
  mystery_remaining_envelopes?: number | null;
  updated_at_ms?: number;
}

export type PaidPlacesHudRow = PayoutSubject &
  SatelliteIdentity & {
    prize_pool_finalized?: boolean | null;
  };

const hudSnapshots = new Map<string, Readonly<TournamentHudWireSnapshot>>();

/**
 * Exact server mirror of `src/lib/tournamentPaidPlaces.ts`.
 * Returns positive contiguous paid-places count only when authoritative; returns
 * `undefined` for satellites, unfinalized non-Spin events, or invalid ladders.
 */
export function computePaidPlacesForHud(
  row: PaidPlacesHudRow | null | undefined,
  finalizedFlag: boolean = false
): number | undefined {
  if (!row) return undefined;
  if (isSatelliteEvent(row)) return undefined;
  let isSpin = false;
  let places: ReturnType<typeof resolvePayoutStructure> = null;
  try {
    isSpin = isSpinTournament(row);
    const finalized = finalizedFlag || row.prize_pool_finalized === true;
    if (!isSpin && !finalized) return undefined;
    places = resolvePayoutStructure(row);
  } catch {
    // Partial or legacy tournamentCache row without a valid format_contract:
    // fail closed (omit paid_places) rather than throwing on broadcast path.
    return undefined;
  }
  if (!places || places.length === 0) return undefined;
  for (let i = 0; i < places.length; i += 1) {
    if (places[i]?.place !== i + 1) return undefined;
  }
  return places.length;
}

function finitePositiveNumber(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return undefined;
  return value;
}

function finiteNonNegativeNumber(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return undefined;
  return value;
}

function finiteNonNegativeInt(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return undefined;
  return Math.trunc(value);
}

function finitePositiveInt(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 1) return undefined;
  return Math.trunc(value);
}

function nullableEpochMs(value: unknown): number | null | undefined {
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return undefined;
  return Math.trunc(value);
}

/**
 * Normalizes and whitelists ONLY the allowed public scalar fields so no
 * private/per-player key can ever enter a shared SNAPSHOT frame.
 */
export function normalizeTournamentHudWireSnapshot(
  input: TournamentHudWireSnapshot
): TournamentHudWireSnapshot | null {
  if (!input || typeof input.tournament_id !== 'string' || !input.tournament_id.trim()) {
    return null;
  }

  const out: TournamentHudWireSnapshot = {
    tournament_id: input.tournament_id,
  };

  const levelIndex = finiteNonNegativeInt(input.level_index);
  const levelNumber = finitePositiveInt(input.level_number);
  if (levelIndex !== undefined) {
    out.level_index = levelIndex;
    out.level_number = levelNumber ?? levelIndex + 1;
  } else if (levelNumber !== undefined) {
    out.level_number = levelNumber;
    out.level_index = levelNumber - 1;
  }

  const sb = finitePositiveNumber(input.small_blind);
  const bb = finitePositiveNumber(input.big_blind);
  const ante = finiteNonNegativeNumber(input.ante);
  if (sb !== undefined) out.small_blind = sb;
  if (bb !== undefined) out.big_blind = bb;
  if (ante !== undefined) out.ante = ante;

  const levelEndsAtMs = nullableEpochMs(input.level_ends_at_ms);
  if (levelEndsAtMs !== undefined) out.level_ends_at_ms = levelEndsAtMs;

  if (typeof input.is_break === 'boolean') out.is_break = input.is_break;

  if (input.break_phase === 'last_hand' || input.break_phase === 'counting_down') {
    out.break_phase = input.break_phase;
  } else if (input.break_phase === null) {
    out.break_phase = null;
  }

  // Hard invariant: never publish a non-null break countdown end time during last_hand drain.
  if (out.break_phase === 'last_hand') {
    out.break_ends_at_ms = null;
  } else {
    const breakEndsAtMs = nullableEpochMs(input.break_ends_at_ms);
    if (breakEndsAtMs !== undefined) out.break_ends_at_ms = breakEndsAtMs;
  }

  if (input.tables_finishing === null) {
    out.tables_finishing = null;
  } else {
    const tablesFinishing = finiteNonNegativeInt(input.tables_finishing);
    if (tablesFinishing !== undefined) out.tables_finishing = tablesFinishing;
  }

  if (typeof input.is_clock_paused === 'boolean') out.is_clock_paused = input.is_clock_paused;

  const playersRemaining = finiteNonNegativeInt(input.players_remaining);
  if (playersRemaining !== undefined) {
    out.players_remaining = playersRemaining;
    if (input.players_recorded === true) out.players_recorded = true;
  }

  const averageStack = finiteNonNegativeInt(input.average_stack);
  if (averageStack !== undefined) out.average_stack = averageStack;

  const prizePool = finiteNonNegativeNumber(input.prize_pool);
  if (prizePool !== undefined) out.prize_pool = Math.round(prizePool * 100) / 100;

  if (typeof input.prize_pool_finalized === 'boolean') {
    out.prize_pool_finalized = input.prize_pool_finalized;
  }

  if (typeof input.hand_for_hand === 'boolean') out.hand_for_hand = input.hand_for_hand;

  const paidPlaces = finitePositiveInt(input.paid_places);
  if (paidPlaces !== undefined) out.paid_places = paidPlaces;

  if (typeof input.is_addon_period === 'boolean') out.is_addon_period = input.is_addon_period;

  if (input.mystery_top_bounty_cents === null) {
    out.mystery_top_bounty_cents = null;
  } else {
    const topCents = finiteNonNegativeInt(input.mystery_top_bounty_cents);
    if (topCents !== undefined) out.mystery_top_bounty_cents = topCents;
  }

  if (input.mystery_remaining_envelopes === null) {
    out.mystery_remaining_envelopes = null;
  } else {
    const remEnv = finiteNonNegativeInt(input.mystery_remaining_envelopes);
    if (remEnv !== undefined) out.mystery_remaining_envelopes = remEnv;
  }

  return out;
}

/**
 * Compares all semantic HUD fields (ignoring `updated_at_ms`) so unchanged
 * snapshots preserve reference identity and emit zero RFC-6902 DELTA ops.
 */
export function areTournamentHudWireSnapshotsEqual(
  a: Readonly<TournamentHudWireSnapshot> | null | undefined,
  b: Readonly<TournamentHudWireSnapshot> | null | undefined
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.tournament_id === b.tournament_id &&
    a.level_index === b.level_index &&
    a.level_number === b.level_number &&
    a.small_blind === b.small_blind &&
    a.big_blind === b.big_blind &&
    a.ante === b.ante &&
    a.level_ends_at_ms === b.level_ends_at_ms &&
    a.is_break === b.is_break &&
    a.break_phase === b.break_phase &&
    a.break_ends_at_ms === b.break_ends_at_ms &&
    a.tables_finishing === b.tables_finishing &&
    a.is_clock_paused === b.is_clock_paused &&
    a.players_remaining === b.players_remaining &&
    a.players_recorded === b.players_recorded &&
    a.average_stack === b.average_stack &&
    a.prize_pool === b.prize_pool &&
    a.prize_pool_finalized === b.prize_pool_finalized &&
    a.hand_for_hand === b.hand_for_hand &&
    a.paid_places === b.paid_places &&
    a.is_addon_period === b.is_addon_period &&
    a.mystery_top_bounty_cents === b.mystery_top_bounty_cents &&
    a.mystery_remaining_envelopes === b.mystery_remaining_envelopes
  );
}

/**
 * Publishes a shared tournament HUD snapshot if and only if at least one
 * semantic field changed. Stamps `updated_at_ms` strictly on change so repeat
 * publishes keep the exact frozen object and avoid spurious wire DELTAs.
 */
export function publishTournamentHudSnapshot(
  tournamentId: string,
  snapshot: TournamentHudWireSnapshot,
  nowMs: number = Date.now()
): boolean {
  if (!tournamentId) return false;
  const normalized = normalizeTournamentHudWireSnapshot({
    ...snapshot,
    tournament_id: tournamentId,
  });
  if (!normalized) return false;

  const existing = hudSnapshots.get(tournamentId);
  if (areTournamentHudWireSnapshotsEqual(existing, normalized)) {
    return false;
  }

  normalized.updated_at_ms = Math.trunc(Number.isFinite(nowMs) ? nowMs : Date.now());
  hudSnapshots.set(tournamentId, Object.freeze(normalized));
  return true;
}

/** O(1) zero-allocation lookup for ServerTableEngine serializers. */
export function tournamentHudSnapshotFor(
  tournamentId: string | null | undefined
): Readonly<TournamentHudWireSnapshot> | null {
  if (!tournamentId) return null;
  return hudSnapshots.get(tournamentId) ?? null;
}

export function forgetTournamentHudSnapshot(tournamentId: string): void {
  if (!tournamentId) return;
  hudSnapshots.delete(tournamentId);
}

/** Test-only reset seam. */
export function __resetTournamentHudRegistryForTests(): void {
  hudSnapshots.clear();
}
