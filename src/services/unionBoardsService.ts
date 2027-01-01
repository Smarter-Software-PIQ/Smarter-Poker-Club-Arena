import { supabase } from '../lib/supabase';

/** One player on the union's tournament points board. `rank` is null for the reader's own row below the board. */
export interface UnionPointsRow {
  user_id: string;
  display_name: string;
  avatar_url: string | null;
  points: number;
  scoring_finishes: number;
  wins: number;
  best_place: number;
  rank: number | null;
  is_me: boolean;
  round_start: string;
  round_end: string;
}

export interface UnionNewPlayerRow {
  user_id: string;
  display_name: string;
  avatar_url: string | null;
  hands: number;
  days_left: number;
  rank: number | null;
  is_me: boolean;
}

export interface UnionWeeklyPlayRow {
  club_id: string;
  club_name: string;
  week_start: string;
  active_players: number;
  hands: number;
  since_prizes: boolean;
  is_current: boolean;
}

async function read<T>(name: string, args: Record<string, unknown>): Promise<T[]> {
  const { data, error } = await supabase.rpc(name, args);
  if (error) throw error;
  if (!Array.isArray(data)) throw new Error(`${name} returned invalid data`);
  return data as T[];
}

/** `unionId` is a union, or a chip club that belongs to none (20261231175136). */
export const unionBoardsService = {
  points: (unionId: string, period: 'weekly' | 'monthly', offset: 0 | -1) =>
    read<UnionPointsRow>('fn_union_tournament_points', {
      p_union_id: unionId,
      p_period: period,
      p_period_offset: offset,
      p_limit: 25,
    }),
  newPlayers: (unionId: string) =>
    read<UnionNewPlayerRow>('fn_union_new_players', { p_union_id: unionId, p_limit: 25 }),
  weeklyPlay: (unionId: string) =>
    read<UnionWeeklyPlayRow>('fn_union_weekly_play', { p_union_id: unionId, p_weeks: 8 }),
};
