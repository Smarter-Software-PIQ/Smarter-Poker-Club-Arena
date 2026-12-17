import { describe, expect, it } from 'vitest';
import {
  isAwaitingTournamentBalance,
  resolveHandForHandState,
  selectBoundaryHoldBanner,
} from '../../src/utils/boundaryHoldBanner';

describe('selectBoundaryHoldBanner', () => {
  it('returns null for cash games or while a hand is actively in progress', () => {
    expect(
      selectBoundaryHoldBanner({
        isTournament: false,
        isHandInProgress: false,
        handForHand: true,
        pauseOwners: ['hand_for_hand'],
      })
    ).toBeNull();
    expect(
      selectBoundaryHoldBanner({
        isTournament: true,
        isHandInProgress: true,
        handForHand: true,
        pauseOwners: ['hand_for_hand'],
      })
    ).toBeNull();
  });

  it('shows hand-for-hand banner when parked with hand_for_hand or tableState.handForHand', () => {
    expect(
      selectBoundaryHoldBanner({
        isTournament: true,
        isHandInProgress: false,
        handForHand: true,
        pauseOwners: [],
      })
    ).toMatchObject({ kind: 'hand_for_hand', title: 'Hand-For-Hand Play' });
    expect(
      selectBoundaryHoldBanner({
        isTournament: true,
        isHandInProgress: false,
        pauseOwners: ['hand_for_hand', 'tournament_move'],
      })
    ).toMatchObject({ kind: 'hand_for_hand' });
  });

  it('shows table balancing banner for tournament_move holds and closeout for terminal_closeout', () => {
    expect(
      selectBoundaryHoldBanner({
        isTournament: true,
        isHandInProgress: false,
        pauseOwners: ['tournament_move'],
      })
    ).toMatchObject({ kind: 'tournament_move', title: 'Balancing Tables' });
    expect(
      selectBoundaryHoldBanner({
        isTournament: true,
        isHandInProgress: false,
        pauseOwners: ['terminal_closeout', 'hand_for_hand'],
      })
    ).toMatchObject({ kind: 'terminal_closeout', title: 'Finalizing Tournament' });
  });

  it('suppresses false Hand-For-Hand banner during active breaks or maintenance pauses', () => {
    expect(
      selectBoundaryHoldBanner({
        isTournament: true,
        isHandInProgress: false,
        handForHand: true,
        pauseOwners: ['hand_for_hand'],
        breakActive: true,
      })
    ).toBeNull();
    expect(
      selectBoundaryHoldBanner({
        isTournament: true,
        isHandInProgress: false,
        pauseOwners: ['hand_for_hand', 'maintenance'],
      })
    ).toBeNull();
  });

  it('shows final_table_deal and solo awaiting_balance banners when parked outside breaks', () => {
    expect(
      selectBoundaryHoldBanner({
        isTournament: true,
        isHandInProgress: false,
        pauseOwners: ['final_table_deal'],
      })
    ).toMatchObject({ kind: 'final_table_deal', title: 'Final Table Deal' });
    expect(
      selectBoundaryHoldBanner({
        isTournament: true,
        isHandInProgress: false,
        pauseOwners: [],
        awaitingBalance: true,
      })
    ).toMatchObject({ kind: 'awaiting_balance', title: 'Balancing Tables' });
    expect(
      selectBoundaryHoldBanner({
        isTournament: true,
        isHandInProgress: false,
        pauseOwners: [],
        breakActive: true,
        awaitingBalance: true,
      })
    ).toBeNull();
  });

  it('gives authoritative tri-state handForHand boolean precedence over stale broadcast flag (2026-12-15 Wave 3A)', () => {
    // Authoritative WS says false -> clears stuck true even after missed bubble_burst.
    expect(resolveHandForHandState(false, true)).toBe(false);
    // Authoritative WS says true -> sets true even when legacy broadcast missed hand_for_hand.
    expect(resolveHandForHandState(true, false)).toBe(true);
    // Unknown (null/undefined) -> preserves fallback broadcast state.
    expect(resolveHandForHandState(null, true)).toBe(true);
    expect(resolveHandForHandState(undefined, false)).toBe(false);
  });

  it('guards isAwaitingTournamentBalance against non-MTTs, Final Tables, non-RUNNING statuses, maintenance, and 0-chip rebuy opponents (2026-12-15 Wave 3A)', () => {
    const base = {
      isTournament: true,
      isHandInProgress: false,
      breakActive: false,
      maintenanceActive: false,
      tournamentWinner: false,
      heroSeat: 1,
      tournamentFormat: 'mtt' as const,
      isFinalTable: false,
      isRunning: true,
      nonEliminatedSeatedCount: 1,
      playersRemaining: 12,
    };
    expect(isAwaitingTournamentBalance(base)).toBe(true);
    expect(isAwaitingTournamentBalance({ ...base, tournamentFormat: 'spin' })).toBe(false);
    expect(isAwaitingTournamentBalance({ ...base, tournamentFormat: 'sng' })).toBe(false);
    expect(isAwaitingTournamentBalance({ ...base, tournamentFormat: null })).toBe(false);
    expect(isAwaitingTournamentBalance({ ...base, isFinalTable: true })).toBe(false);
    expect(isAwaitingTournamentBalance({ ...base, isRunning: false })).toBe(false);
    expect(isAwaitingTournamentBalance({ ...base, maintenanceActive: true })).toBe(false);
    // Opponent seated with 0 chips in a rebuy prompt keeps nonEliminatedSeatedCount = 2.
    expect(isAwaitingTournamentBalance({ ...base, nonEliminatedSeatedCount: 2 })).toBe(false);
  });
});
