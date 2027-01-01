/**
 * Re-seats active (`status = 'playing'`, `chips > 0`, `eliminated_at IS NULL`,
 * `rebuy_prompt_until IS NULL`) tournament entrants who hold zero live
 * `table_seats` rows (`left_at IS NULL`) across the tournament's tables
 * (e.g. startup `atomicCashout` race `3d18c3e7` or mid-move crash).
 *
 * Strictly forbids `'registered'` entrants or zero-chip stacks so a periodic
 * sweep can never seat late registrants or mint replacement stacks; the
 * database authority `fn_assign_tournament_player_seat_atomic` independently
 * enforces `(v_live_total - v_own_live + v_stack) <= v_cap_chips` conservation.
 */
import {
  planSeatlessReseats,
  type OrphanSeatRow,
  type OrphanTableRow,
  type SeatlessRosterRow,
} from './orphanedSeatRepair.js';
import {
  assignTournamentPlayerSeatAtomically,
  type VerifiedTournamentSeatAssignmentReceipt,
} from './tournamentSeatAssignmentRpc.js';

export interface ActivePlayingRosterEntrantRow {
  user_id?: string | null;
  status?: string | null;
  chips?: number | string | null;
  table_id?: string | null;
  seat_number?: number | null;
  eliminated_at?: string | null;
  rebuy_prompt_until?: string | null;
}

export async function repairSeatlessPlayingEntrants(input: {
  tournamentId: string;
  tableRows: OrphanTableRow[];
  seatRows: OrphanSeatRow[];
  rosterRows: ActivePlayingRosterEntrantRow[];
  shouldContinue: () => boolean;
  onReseated?: (receipt: VerifiedTournamentSeatAssignmentReceipt) => void;
  onError?: (err: unknown, plan: { playerId: string; toTableId: string; toSeat: number }) => void;
}): Promise<number> {
  const { tournamentId, tableRows, seatRows, rosterRows, shouldContinue, onReseated, onError } =
    input;
  if (tableRows.length === 0) return 0;

  const liveUserIds = new Set(seatRows.map((s) => String(s.user_id ?? '')).filter(Boolean));
  const fallbackTableId = String(tableRows[0]?.id ?? '');
  const candidates: SeatlessRosterRow[] = [];

  for (const raw of rosterRows) {
    // Hard invariant: never seat 'registered' or busted/rebuy-prompting players.
    if (raw.status != null && String(raw.status) !== 'playing') continue;
    const uid = String(raw.user_id ?? '');
    if (!uid || liveUserIds.has(uid)) continue;
    if (raw.eliminated_at != null || raw.rebuy_prompt_until != null) continue;
    const chips = Number(raw.chips ?? 0);
    if (!Number.isFinite(chips) || chips <= 0) continue;
    candidates.push({
      user_id: uid,
      last_table_id: raw.table_id ? String(raw.table_id) : fallbackTableId,
      last_seat_number: raw.seat_number ?? 0,
      last_stack: chips,
    });
  }
  if (candidates.length === 0) return 0;

  const plans = planSeatlessReseats(tableRows, seatRows, candidates);
  if (plans.length === 0) return 0;

  let reseated = 0;
  for (const plan of plans) {
    if (!shouldContinue()) break;
    try {
      // Prefer the player's recorded chair on an open table when still unoccupied.
      const preferredTableOpen = tableRows.some(
        (t) =>
          String(t.id) === plan.fromTableId &&
          t.is_deleted !== true &&
          ['running', 'waiting', 'active'].includes(String(t.status ?? '').toLowerCase())
      );
      const preferredChairTaken = seatRows.some(
        (s) => String(s.table_id) === plan.fromTableId && Number(s.seat_number) === plan.fromSeat
      );
      const targetTableId =
        preferredTableOpen && plan.fromSeat > 0 && !preferredChairTaken
          ? plan.fromTableId
          : plan.toTableId;
      const targetSeat =
        preferredTableOpen && plan.fromSeat > 0 && !preferredChairTaken
          ? plan.fromSeat
          : plan.toSeat;

      const receipt = await assignTournamentPlayerSeatAtomically({
        tournamentId,
        userId: plan.playerId,
        tableId: targetTableId,
        seatNumber: targetSeat,
      });
      reseated++;
      onReseated?.(receipt);
    } catch (err) {
      onError?.(err, {
        playerId: plan.playerId,
        toTableId: plan.toTableId,
        toSeat: plan.toSeat,
      });
    }
  }
  return reseated;
}
