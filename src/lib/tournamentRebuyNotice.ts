import {
  tournamentEntryWindow,
  tournamentEntryWindowOpen,
  type TournamentEntryWindowRow,
} from '../utils/tournamentEntryWindow';

interface TournamentRebuyNoticeRow extends TournamentEntryWindowRow {
  rebuy_cost?: number | string | null;
  rebuy_chips?: number | string | null;
  is_rebuy?: boolean | null;
  is_reentry?: boolean | null;
  max_rebuys?: number | string | null;
  max_reentries?: number | string | null;
}

/** True when the seated player has already spent every allowed rebuy or re-entry. */
export function heroRebuysExhausted(
  row: TournamentRebuyNoticeRow | null | undefined,
  usedRebuys: number | null | undefined
): boolean {
  if (!row || usedRebuys == null || !Number.isFinite(usedRebuys)) return false;
  const purchaseType = row.is_reentry && !row.is_rebuy ? 'reentry' : 'rebuy';
  const rawLimit = purchaseType === 'reentry' ? row.max_reentries : row.max_rebuys;
  if (rawLimit === null || rawLimit === undefined) return false;
  const limit = Number(rawLimit);
  if (!Number.isFinite(limit) || limit < 0) return false;
  return Math.max(0, usedRebuys) >= limit;
}

/** Display only. The existing entry-window authority still decides eligibility. */
export function isLastRebuyLevel(
  row: TournamentRebuyNoticeRow | null | undefined,
  nowMs: number,
  heroUsedRebuys?: number | null
): boolean {
  if (
    !row ||
    String(row.status ?? '').toUpperCase() !== 'RUNNING' ||
    !Number.isFinite(nowMs) ||
    row.current_level == null
  ) {
    return false;
  }
  if (heroRebuysExhausted(row, heroUsedRebuys)) return false;
  const windowRow: TournamentRebuyNoticeRow =
    row.late_reg_levels !== 0 &&
    row.rebuy_levels != null &&
    Number.isSafeInteger(row.rebuy_levels) &&
    row.rebuy_levels > 0 &&
    (row.late_reg_levels == null ||
      (Number.isSafeInteger(row.late_reg_levels) && row.rebuy_levels < row.late_reg_levels))
      ? { ...row, late_reg_levels: row.rebuy_levels }
      : row;
  const window = tournamentEntryWindow(windowRow);
  const sellsRebuys =
    [row.rebuy_cost, row.rebuy_chips].some((value) => {
      const amount = Number(value);
      return Number.isFinite(amount) && amount > 0;
    }) || row.is_reentry === true;
  return (
    sellsRebuys &&
    window.mode === 'levels' &&
    window.current === window.cap - 1 &&
    tournamentEntryWindowOpen(windowRow, nowMs)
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
  // they explicitly sat out or are waiting for their first deal. An eliminated
  // player is likewise out of the current hand.
  return hero.status !== 'folded' && hero.status !== 'sitting_out' && hero.status !== 'eliminated';
}
