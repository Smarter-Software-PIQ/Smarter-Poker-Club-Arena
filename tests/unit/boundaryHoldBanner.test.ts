import { describe, expect, it } from 'vitest';
import {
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

  it('shows a wait only when the tournament is on the bubble and this table is parked', () => {
    const idle = { isTournament: true, isHandInProgress: false };
    const parked = { ...idle, pauseOwners: ['hand_for_hand', 'tournament_move'] };
    expect(selectBoundaryHoldBanner({ ...idle, handForHand: true })).toBeNull();
    expect(selectBoundaryHoldBanner(parked)).toBeNull();
    expect(selectBoundaryHoldBanner({ ...parked, handForHand: true })).toMatchObject({
      kind: 'hand_for_hand',
      title: 'Hand-For-Hand Play',
    });
    expect(
      selectBoundaryHoldBanner({ ...parked, handForHand: true, isFinalTable: true })
    ).toBeNull();
    // A shared pause reason cannot revive a missed bubble-burst broadcast.
    expect(
      selectBoundaryHoldBanner({ ...parked, handForHand: resolveHandForHandState(false, true) })
    ).toBeNull();
  });

  it('shows no banner for a tournament_move hold (owner ruling 2026-12-22) and closeout for terminal_closeout', () => {
    expect(
      selectBoundaryHoldBanner({
        isTournament: true,
        isHandInProgress: false,
        pauseOwners: ['tournament_move'],
      })
    ).toBeNull();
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

  it('shows the final_table_deal banner when parked outside breaks', () => {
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
        pauseOwners: ['final_table_deal'],
        breakActive: true,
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
});
