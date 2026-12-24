import { readMttArtworkProjection } from './readMttArtworkProjection';
import { RETIRED_TOURNAMENT_IDS } from '../lib/retiredTournamentVisibility';
import { supabase } from '../lib/supabase';
import { clubGamesOrFilter } from '../utils/unionScope';

export const XMTT_PAGE_SIZE = 50;
export type XmttFilter = 'all' | 'registering' | 'running' | 'completed';
export interface XmttTournament {
  format_contract?: unknown;
  mtt_artwork?: unknown;
  union_id?: string | null;
  game_type?: string | null;
  id: string;
  name: string;
  status: string;
  type?: string;
  buy_in: number;
  buy_in_fee?: number | null;
  max_players: number | null;
  registered_count?: number;
  start_time?: string;
  created_at: string;
  prize_pool?: number;
  guaranteed_prize?: number;
  bounty_pool?: number;
  total_rake?: number | null;
  prize_pool_finalized?: boolean | null;
  late_reg_levels?: number | null;
  late_reg_mins?: number | null;
  rebuy_levels?: number | null;
  started_at?: string | null;
  current_level?: number | null;
  add_on_available?: boolean | null;
  addon_from_start?: boolean | null;
  addon_period_started_at?: string | null;
  addon_period_ends_at?: string | null;
  free_buy?: boolean | null;
  club_id?: string;
}
const FILTERS = ['registering', 'running', 'completed'] as const;
/** Every status tournaments_status_check allows, except CANCELLED (All only). */
const FILTER_STATUSES: Record<Exclude<XmttFilter, 'all'>, string[]> = {
  registering: ['ANNOUNCED', 'REGISTERING'],
  running: ['LATE_REG', 'RUNNING', 'COMPLETING', 'BAGGED'],
  completed: ['COMPLETED'],
};

/** Page only as far as the player explicitly requested. Counts never use a capped row array. */
export async function readXmttLobby(
  clubId: string,
  filter: XmttFilter,
  visibleLimit: number,
  signal: AbortSignal
) {
  if (!Number.isSafeInteger(visibleLimit) || visibleLimit < 1)
    throw new Error('Invalid Tournament Page');
  const scope = await clubGamesOrFilter(clubId);
  if (signal.aborted) throw new Error('Tournament Read Cancelled');
  const query = (selected: XmttFilter, head = false, extraColumns = '') => {
    let q = head
      ? supabase.from('tournaments').select('id', { count: 'exact', head: true })
      : supabase
          .from('tournaments')
          .select(
            'format_contract, id, name, status, type:tournament_type, free_buy, buy_in:buy_in_amount, buy_in_fee, max_players, registered_count:current_players, start_time, started_at, current_level, late_reg_levels, late_reg_mins, rebuy_levels, add_on_available, addon_from_start, addon_period_started_at, addon_period_ends_at, created_at, prize_pool, guaranteed_prize, bounty_pool, total_rake, prize_pool_finalized, club_id, union_id, game_type, is_bounty, bounty_amount, is_pko, is_mystery_bounty' +
              extraColumns
          );
    q = q
      .or(scope)
      .in('tournament_type', ['MTT', 'XMTT'])
      .not('id', 'in', `(${RETIRED_TOURNAMENT_IDS.join(',')})`);
    if (selected !== 'all') q = q.in('status', FILTER_STATUSES[selected]);
    return q.abortSignal(signal);
  };
  const countsPromise = Promise.all(
    FILTERS.map(async (status) => {
      const { count, error } = await query(status, true);
      if (error) throw error;
      if (!Number.isSafeInteger(count) || count! < 0)
        throw new Error('Tournament Count Unavailable');
      return [status, count!] as const;
    })
  ).then((entries) => Object.fromEntries(entries) as Record<Exclude<XmttFilter, 'all'>, number>);
  const rowsPromise = (async () => {
    const rows: XmttTournament[] = [];
    let resolvedTotal: number | null = null;
    for (let from = 0; from < visibleLimit; from += XMTT_PAGE_SIZE) {
      const pageSize = Math.min(visibleLimit - from, XMTT_PAGE_SIZE);
      const { data, error } = await readMttArtworkProjection<XmttTournament[]>(
        (extra) =>
          query(filter, false, extra)
            .order('start_time', { ascending: false })
            .order('id', { ascending: false })
            .range(from, from + pageSize - 1),
        signal
      );
      if (error) throw error;
      if (!Array.isArray(data)) throw new Error('Tournament List Unavailable');
      if (
        data.length > pageSize ||
        data.some((row) => !row || typeof row.id !== 'string' || !row.id)
      )
        throw new Error('Tournament List Unavailable');
      rows.push(...(data as unknown as XmttTournament[]));
      if (from === 0) {
        if (filter !== 'all') {
          const statusCounts = await countsPromise;
          resolvedTotal = statusCounts[filter];
        } else if (data.length < pageSize) {
          resolvedTotal = data.length;
        } else {
          const { count: allCount, error: allErr } = await query('all', true);
          if (allErr) throw allErr;
          if (!Number.isSafeInteger(allCount) || allCount! < 0)
            throw new Error('Tournament List Unavailable');
          resolvedTotal = allCount!;
        }
      }
      if (rows.length >= (resolvedTotal ?? 0) || data.length < XMTT_PAGE_SIZE) break;
    }
    // Offset pages can move during a concurrent insertion. Do not present an incomplete duplicate list as current.
    if (new Set(rows.map((row) => row.id)).size !== rows.length)
      throw new Error('Tournament List Changed. Refresh To Continue.');
    return { rows, total: resolvedTotal ?? rows.length };
  })();
  const [result, counts] = await Promise.all([rowsPromise, countsPromise]);
  return {
    ...result,
    counts,
  };
}

/** Positions only: this page never displays the old per-tournament total count. */
export async function readXmttWaitlistPositions(
  ids: string[],
  userId: string,
  signal: AbortSignal
): Promise<Record<string, number | null>> {
  const uniqueIds = [...new Set(ids)];
  const positions: Record<string, number | null> = Object.fromEntries(
    uniqueIds.map((id) => [id, null])
  );
  for (let from = 0; from < uniqueIds.length; from += XMTT_PAGE_SIZE) {
    const batch = uniqueIds.slice(from, from + XMTT_PAGE_SIZE);
    const { data, error } = await supabase
      .from('tournament_waitlists')
      .select('tournament_id, position')
      .eq('user_id', userId)
      .in('tournament_id', batch)
      .limit(batch.length + 1)
      .abortSignal(signal);
    if (error) throw error;
    if (!Array.isArray(data)) throw new Error('Waitlist Status Unavailable');
    const seen = new Set<string>();
    for (const row of data) {
      if (
        !batch.includes(row.tournament_id) ||
        seen.has(row.tournament_id) ||
        !Number.isSafeInteger(row.position) ||
        row.position < 1
      ) {
        throw new Error('Waitlist Status Unavailable');
      }
      seen.add(row.tournament_id);
      positions[row.tournament_id] = row.position;
    }
  }
  return positions;
}
