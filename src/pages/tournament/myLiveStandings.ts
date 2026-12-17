import { supabase } from '../../lib/supabase';
import { tournamentChipRanks } from '../../utils/tournamentChipRanks';
import {
  tournamentEntryWindowOpen,
  type TournamentEntryWindowRow,
} from '../../utils/tournamentEntryWindow';
import { isSatelliteEvent } from '../../../server/src/tournament/isSatelliteEvent';
import { getTournamentFormatKind } from '../../utils/tournamentPresentation';
import type { MyEntry } from './useMyTournamentBoard';

type LiveRank = { rank: number; remaining: number; chips: number };

// Batch public standings by event IDs, then by page for large fields. No profiles,
// labels or financial fields. Never rank a partial field or retain opponents.
export async function readMyLiveStandings(owner: string, ids: string[], signal: AbortSignal) {
  const result = new Map<string, LiveRank>();
  // Keep URLs bounded even on the personal board (100 events). Verify
  // the exact count across ordered pages; a changing field cannot be ranked.
  for (let offset = 0; offset < ids.length; offset += 50) {
    const batch = ids.slice(offset, offset + 50);
    const fields = new Map<string, Array<{ user_id: string; chips: number }>>();
    let total: number | null = null;
    let loaded = 0;
    for (let page = 0; page < 10 && !signal.aborted; page++) {
      const { data, error, count } = await supabase
        .from('tournament_players_public')
        .select('tournament_id, user_id, chips', { count: 'exact' })
        .in('tournament_id', batch)
        .in('status', ['registered', 'playing'])
        .order('id', { ascending: true })
        .range(loaded, loaded + 999)
        .abortSignal(signal);
      if (error || !data) throw error || new Error('Standings unavailable');
      if (
        count === null ||
        !Number.isSafeInteger(count) ||
        count < 0 ||
        count > 10000 ||
        (total !== null && total !== count)
      )
        break;
      total = count;
      for (const row of data) {
        const field = fields.get(row.tournament_id) ?? [];
        field.push(row);
        fields.set(row.tournament_id, field);
      }
      loaded += data.length;
      if (loaded >= count || !data.length) break;
    }
    if (signal.aborted || loaded !== total) continue;
    for (const id of batch) {
      const field = fields.get(id) ?? [];
      const me = field.find((row) => row.user_id === owner);
      if (
        !me ||
        field.some((row) => !row.user_id || !Number.isSafeInteger(row.chips) || row.chips <= 0)
      )
        continue;
      const ranks = tournamentChipRanks(field);
      const rank = ranks.get(owner);
      if (rank && ranks.size === field.length)
        result.set(id, { rank, remaining: field.length, chips: me.chips });
    }
  }
  return result;
}

// This only links to the player-specific canRebuy review in TournamentDetails.
// The server still verifies the knockout, clock, funds and current limit.
export function reviewReentry(
  t: TournamentEntryWindowRow & {
    is_reentry?: boolean;
    isRebuy: boolean;
    max_reentries?: number | null;
    personalEntry?: MyEntry;
  },
  now: number
) {
  const e = t.personalEntry;
  return (
    t.status === 'RUNNING' &&
    t.is_reentry === true &&
    !t.isRebuy &&
    e?.status === 'eliminated' &&
    e.chips === 0 &&
    (e.prize === null || e.prize === 0) &&
    (t.max_reentries === null ||
      (typeof t.max_reentries === 'number' &&
        Number.isSafeInteger(t.max_reentries) &&
        typeof e.rebuys === 'number' &&
        Number.isSafeInteger(e.rebuys) &&
        e.rebuys >= 0 &&
        e.rebuys < t.max_reentries)) &&
    tournamentEntryWindowOpen({ ...t, late_reg_levels: t.rebuy_levels || t.late_reg_levels }, now)
  );
}

// Public results use only the same scrubbed, first-place display names as the
// series podium. Never infer a winner from entries, prize size or chip order.
export async function readPublicWinners(
  events: readonly {
    id: string;
    status: string;
    is_private?: boolean | null;
    format_contract?: unknown;
    variant?: string;
    tournamentType?: string;
    satellite_target_id?: string | null;
    satellite_target?: string | null;
  }[],
  signal: AbortSignal
) {
  const ids = events
    .filter(
      (t) =>
        t.status === 'COMPLETED' &&
        t.is_private === false &&
        getTournamentFormatKind(t) === 'mtt' &&
        !isSatelliteEvent({ ...t, tournament_type: t.tournamentType })
    )
    .map((t) => t.id);
  const result = new Map<string, string[]>();
  for (let offset = 0; offset < ids.length; offset += 50) {
    if (signal.aborted) return new Map<string, string[]>();
    const batch = ids.slice(offset, offset + 50);
    const { data, error, count } = await supabase
      .from('tournament_players_public')
      .select('tournament_id, username', { count: 'exact' })
      .in('tournament_id', batch)
      .eq('position', 1)
      .limit(1000)
      .abortSignal(signal);
    if (error || !data) throw error || new Error('Tournament winners unavailable');
    if (data.length !== count) continue;
    for (const row of data) {
      if (
        !batch.includes(row.tournament_id) ||
        typeof row.username !== 'string' ||
        !row.username.trim()
      )
        continue;
      const names = result.get(row.tournament_id) ?? [];
      names.push(row.username.trim());
      result.set(row.tournament_id, names);
    }
  }
  return result;
}
