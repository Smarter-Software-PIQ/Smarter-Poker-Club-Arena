import {
  tournamentEntryWindow,
  tournamentEntryWindowOpen,
  type TournamentEntryWindowRow,
} from '../utils/tournamentEntryWindow';

interface TournamentRebuyNoticeRow extends TournamentEntryWindowRow {
  rebuy_cost?: number | string | null;
  rebuy_chips?: number | string | null;
  is_reentry?: boolean | null;
}

/** Display only. The existing entry-window authority still decides eligibility. */
export function isLastRebuyLevel(
  row: TournamentRebuyNoticeRow | null | undefined,
  nowMs: number
): boolean {
  if (
    !row ||
    String(row.status ?? '').toUpperCase() !== 'RUNNING' ||
    !Number.isFinite(nowMs) ||
    row.current_level == null
  ) {
    return false;
  }
  const window = tournamentEntryWindow(row);
  const sellsRebuys =
    [row.rebuy_cost, row.rebuy_chips].some((value) => {
      const amount = Number(value);
      return Number.isFinite(amount) && amount > 0;
    }) || row.is_reentry === true;
  return (
    sellsRebuys &&
    window.mode === 'levels' &&
    window.current === window.cap - 1 &&
    tournamentEntryWindowOpen(row, nowMs)
  );
}

/**
 * Participation is independent of whose turn it is and whether private cards
 * have arrived. An all-in player, or one waiting for an opponent, is still in
 * the hand. A missing seat is unknown and cannot authorize a flashing notice.
 */
export function tournamentHeroInHand(
  hero: { status?: string | null } | null | undefined,
  isHandInProgress: boolean,
  heroHandIsOver: boolean,
  breakHidesCards: boolean
): boolean | undefined {
  if (!hero) return undefined;
  if (!isHandInProgress || heroHandIsOver || breakHidesCards) return false;
  // The roster maps players not dealt into this hand to sitting_out, whether
  // they explicitly sat out or are waiting for their first deal.
  return hero.status !== 'folded' && hero.status !== 'sitting_out';
}
