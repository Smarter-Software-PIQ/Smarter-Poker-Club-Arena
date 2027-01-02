/**
 * The rows behind the tournament bar's pop-up (Dan, 2027-01-01, "Option 3, One
 * Ladder"): who is ranked where, and who finished in each place. Pure, so the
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

/** Who finished in this place. A player still in the event holds no place yet,
 * whatever the stack says (Dan, 2027-01-01), so a place nobody has finished in
 * has no one. */
export function finisherOfPlace(
  ranked: readonly RankedEntry[],
  place: number
): TournamentEntry | undefined {
  return ranked.find((r) => r.out && (r.rank ?? (r.entry.status === 'winner' ? 1 : null)) === place)
    ?.entry;
}
