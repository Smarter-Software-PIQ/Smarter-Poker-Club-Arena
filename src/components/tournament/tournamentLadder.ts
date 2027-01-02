/**
 * The rows behind the tournament bar's pop-up (Dan, 2027-01-01, "Option 3, One
 * Ladder"): who is ranked where, and who holds each place now. Pure, so the
 * order can be tested without a table.
 */
import type { TournamentEntry } from './details/types';
import { isPlayerOut } from './details/types';
import { tournamentChipRanks } from '../../utils/tournamentChipRanks';

export interface RankedEntry {
  entry: TournamentEntry;
  /** Live chip rank, or the recorded finishing place once out. */
  rank: number | null;
  out: boolean;
}

/** Live players by stack (equal stacks share a rank), then everyone who is out
 * in the order they finished. */
export function rankEntries(entries: readonly TournamentEntry[]): RankedEntry[] {
  const live = entries
    .filter((e) => !isPlayerOut(e) && e.status !== 'winner')
    .sort((a, b) => Number(b.chips ?? 0) - Number(a.chips ?? 0));
  const ranks = tournamentChipRanks(live);
  const done = entries
    .filter((e) => isPlayerOut(e) || e.status === 'winner')
    .sort((a, b) => (a.position || Infinity) - (b.position || Infinity));
  return [
    ...live.map((entry) => ({ entry, rank: ranks.get(entry.user_id) ?? null, out: false })),
    ...done.map((entry) => ({ entry, rank: entry.position ?? null, out: true })),
  ];
}

/** Who holds each place now: a live player by stack order while the field still
 * reaches that deep, otherwise whoever finished there. */
export function holderOfPlace(
  ranked: readonly RankedEntry[],
  place: number
): RankedEntry | undefined {
  const liveCount = ranked.findIndex((r) => r.out);
  const live = liveCount < 0 ? ranked.length : liveCount;
  if (place <= live) return ranked[place - 1];
  return ranked.find((r) => r.out && r.entry.position === place);
}
