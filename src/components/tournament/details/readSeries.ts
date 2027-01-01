import { festivals, festivalScope, type Festival } from '../../../services/mttFestivals';
import { TOURNAMENT_ARENA_EMBED } from '../../../services/TournamentService';
import type { TournamentArenaEmbed } from './types';
import { isSatelliteEvent } from '../../../../server/src/tournament/isSatelliteEvent';
import { isRetiredTournament } from '../../../lib/retiredTournamentVisibility';
import { supabase } from '../../../lib/supabase';
import { readMttArtworkProjection } from '../../../services/readMttArtworkProjection';
import { isUUID } from '../../../utils/clubIdResolver';
import { sanitizePostgrestFilterValue } from '../../../utils/postgrestFilter';
import { runWithRequestDeadline } from '../../../utils/requestDeadline';

export type SeriesScope = { club_id: string; union_id: string | null; schedule_id: string };
export type ReadScope =
  | SeriesScope
  | { club_id: string; union_id: string | null; schedule_id: null; festivalEvent: string };
export type SeriesEvent = {
  club_id: string;
  union_id: string | null;
  schedule_id: string | null;
} & TournamentArenaEmbed & {
    buy_in_amount?: number;
    buy_in_fee?: number;
    id: string;
    name: string;
    status: string;
    tournament_type: string;
    start_time: string;
    short_description?: string;
    is_private: boolean;
    satellite_target_id?: string;
    satellite_target?: string;
    mtt_artwork?: unknown;
  };
type Finish = { tournament_id: string; user_id: string; username: string; position: number };
const columns =
  'id,name,status,start_time,club_id,union_id,schedule_id,is_private,tournament_type,variant,format_contract,satellite_target_id,satellite_target,short_description,game_type,guaranteed_prize,buy_in_amount,buy_in_fee';
export const PAGE_SIZE = 24;

export function seriesScope(t: Record<string, unknown>): SeriesScope | null {
  const { club_id, union_id, schedule_id } = t;
  if (
    typeof club_id !== 'string' ||
    !isUUID(club_id) ||
    (union_id !== null && (typeof union_id !== 'string' || !isUUID(union_id))) ||
    typeof schedule_id !== 'string' ||
    !isUUID(schedule_id) ||
    t.is_private !== false ||
    t.password_required ||
    isSatelliteEvent(t) ||
    !['MTT', 'XMTT'].includes(String(t.tournament_type)) ||
    typeof t.id !== 'string' ||
    !isUUID(t.id) ||
    isRetiredTournament(t.id.toLowerCase())
  )
    return null;
  return { club_id, union_id, schedule_id };
}

export function summarizeSeries(completed: readonly string[], rows: Finish[]) {
  const podiums = new Map<string, Map<string, Finish>>();
  for (const row of rows) {
    if (!completed.includes(row.tournament_id) || ![1, 2, 3].includes(row.position) || !row.user_id)
      continue;
    const byPlayer = podiums.get(row.tournament_id) ?? new Map<string, Finish>();
    const prior = byPlayer.get(row.user_id);
    if (!prior || row.position < prior.position) byPlayer.set(row.user_id, row);
    podiums.set(row.tournament_id, byPlayer);
  }
  const people = new Map<string, { label: string; wins: number; podiums: number }>();
  const champions = new Map<string, string[]>();
  for (const id of completed) {
    const finishes = podiums.get(id);
    if (!finishes) continue;
    const winners = [...finishes.values()].filter((f) => f.position === 1);
    if (!winners.length) continue;
    champions.set(
      id,
      winners.map((f) => f.username || 'Player')
    );
    for (const { user_id, username, position } of finishes.values()) {
      const p = people.get(user_id) ?? { label: username || 'Player', wins: 0, podiums: 0 };
      p.podiums++;
      if (position === 1) p.wins++;
      people.set(user_id, p);
    }
  }
  return {
    champions,
    standings: [...people.values()].sort(
      (a, b) => b.wins - a.wins || b.podiums - a.podiums || a.label.localeCompare(b.label)
    ),
  };
}

/** Materialized events only. Never infer a relationship from a shared name or banner. */
export async function readSeries(
  scope: ReadScope,
  start: Date,
  end: Date,
  page: number,
  signal: AbortSignal
) {
  function scoped(extra: string) {
    const query = supabase
      .from('tournaments')
      .select(columns + extra + ', ' + TOURNAMENT_ARENA_EMBED)
      .eq('club_id', scope.club_id)
      .eq('is_private', false);
    return scope.union_id === null
      ? query.is('union_id', null)
      : query.eq('union_id', scope.union_id);
  }
  function visible(e: SeriesEvent) {
    return (
      e.is_private === false &&
      e.club_id === scope.club_id &&
      e.union_id === scope.union_id &&
      typeof e.id === 'string' &&
      isUUID(e.id) &&
      !isRetiredTournament(e.id.toLowerCase())
    );
  }
  const host = { clubId: scope.club_id, unionId: scope.union_id };
  let festival: Festival | undefined;
  let events: SeriesEvent[];
  let more: boolean;
  let ranked: SeriesEvent[];
  if ('festivalEvent' in scope) {
    [festival] = await festivals(host, signal, scope.festivalEvent);
    if (!festival) throw new Error('Festival Unavailable');
    // Only IDs come from the curated order. Read cards, prices and podiums
    // with the viewer's own permissions, in bounded PostgREST requests.
    const ordered = festival.events.map((item) => item.id);
    ranked = await runWithRequestDeadline(
      async (s) => {
        const cards = new Map<string, SeriesEvent>();
        for (let i = 0; i < ordered.length; i += PAGE_SIZE) {
          const batch = ordered.slice(i, i + PAGE_SIZE);
          const { data, error } = await readMttArtworkProjection<SeriesEvent[]>(
            (extra) => scoped(extra).in('id', batch).abortSignal(s),
            s
          );
          if (error || !Array.isArray(data) || data.length !== batch.length)
            throw new Error('Incomplete Festival');
          for (const card of data) {
            if (
              !visible(card) ||
              !festivalScope({ ...card }) ||
              !batch.includes(card.id) ||
              cards.has(card.id)
            )
              throw new Error('Festival Changed');
            cards.set(card.id, card);
          }
        }
        return ordered.map((id) => cards.get(id)!);
      },
      { signal }
    );
    events = ranked.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
    more = ranked.length > (page + 1) * PAGE_SIZE;
  } else {
    const { data, error } = await runWithRequestDeadline(
      (s) =>
        readMttArtworkProjection<SeriesEvent[]>(
          (extra) =>
            scoped(extra)
              .eq('schedule_id', scope.schedule_id)
              .in('tournament_type', ['MTT', 'XMTT'])
              .gte('start_time', start.toISOString())
              .lt('start_time', end.toISOString())
              .order('start_time')
              .order('id')
              .range(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)
              .abortSignal(s),
          s
        ),
      { signal }
    );
    if (error || !Array.isArray(data)) throw new Error('Series unavailable');
    events = data
      .slice(0, PAGE_SIZE)
      .filter((e) => visible(e) && e.schedule_id === scope.schedule_id && !isSatelliteEvent(e));

    more = data.length > PAGE_SIZE;
    ranked = events;
  }
  let completed = ranked
    .filter((e) => e.status === 'COMPLETED')
    .reverse()
    .map((e) => e.id);
  const targets = events
    .filter((e) => !['CANCELLED', 'ABORTED'].includes(e.status))
    .map((e) => e.id);
  // Validate the whole ID before sanitizing each value. Only the builder
  // supplies the list separators and the two fixed column names.
  const ids = targets.map(sanitizePostgrestFilterValue).join(',');
  const qualifierFilter = `satellite_target_id.in.(${ids}),satellite_target.in.(${ids})`;
  const [results, qualifiers] = await Promise.allSettled([
    runWithRequestDeadline(
      async (s) => {
        // An event page is a display boundary only. Rank the whole month and
        // refuse incomplete reads instead of issuing a partial leaderboard.
        if (scope.schedule_id !== null && (page > 0 || more)) {
          const query = supabase
            .from('tournaments')
            .select(
              'id,club_id,union_id,schedule_id,is_private,status,tournament_type,variant,format_contract,satellite_target_id,satellite_target',
              { count: 'exact' }
            )
            .eq('club_id', scope.club_id)
            .eq('is_private', false)
            .eq('schedule_id', scope.schedule_id)
            .eq('status', 'COMPLETED')
            .in('tournament_type', ['MTT', 'XMTT'])
            .gte('start_time', start.toISOString())
            .lt('start_time', end.toISOString())
            .order('start_time', { ascending: false })
            .order('id')
            .limit(500);
          const month = await (
            scope.union_id === null
              ? query.is('union_id', null)
              : query.eq('union_id', scope.union_id)
          ).abortSignal(s);
          if (month.error || !Array.isArray(month.data) || month.count !== month.data.length)
            throw new Error('Incomplete series');
          const all = (month.data as unknown as SeriesEvent[])
            .filter(
              (e) =>
                visible(e) &&
                e.schedule_id === scope.schedule_id &&
                e.status === 'COMPLETED' &&
                !isSatelliteEvent(e)
            )
            .map((e) => e.id);
          if (completed.some((id) => !all.includes(id)) || new Set(all).size !== all.length)
            throw new Error('Series changed');
          completed = all;
        }
        const finishes: Finish[] = [];
        for (let offset = 0; offset < completed.length; offset += PAGE_SIZE) {
          const r = await supabase
            .from('tournament_players_public')
            .select(
              'tournament_id,user_id,username,position,listed:ca_listed_profiles!user_id!inner()',
              { count: 'exact' }
            )
            .in('tournament_id', completed.slice(offset, offset + PAGE_SIZE))
            .in('position', [1, 2, 3])
            .abortSignal(s);
          if (r.error || !Array.isArray(r.data) || r.count !== r.data.length)
            throw new Error('Incomplete podiums');
          finishes.push(...(r.data as Finish[]));
        }
        return summarizeSeries(completed, finishes);
      },
      { signal }
    ),
    ids
      ? runWithRequestDeadline(
          async (s) => {
            const r = await readMttArtworkProjection<SeriesEvent[]>(
              (extra) =>
                scoped(extra)
                  .or(qualifierFilter)
                  .order('start_time')
                  .order('id')
                  .limit(101)
                  .abortSignal(s),
              s
            );
            if (r.error || !Array.isArray(r.data)) throw new Error('Qualifiers unavailable');
            return {
              more: r.data.length > 100,
              rows: r.data
                .slice(0, 100)
                .filter(
                  (q) =>
                    visible(q) &&
                    !targets.includes(q.id) &&
                    targets.includes(q.satellite_target_id ?? q.satellite_target ?? '')
                ),
            };
          },
          { signal }
        )
      : Promise.resolve({ more: false, rows: [] as SeriesEvent[] }),
  ]);
  // Membership, publication and private flags can change while the
  // standings are loading. Do not reveal an earlier snapshot on revocation.
  if (festival && 'festivalEvent' in scope) {
    const [latest] = await festivals(host, signal, scope.festivalEvent);
    if (!latest || latest.id !== festival.id || latest.version !== festival.version)
      throw new Error('Festival Changed');
  }
  return {
    events,
    more,
    festival,
    closed:
      !!festival && ranked.every((e) => ['COMPLETED', 'CANCELLED', 'ABORTED'].includes(e.status)),
    completed: completed.length,
    results: results.status === 'fulfilled' ? results.value : null,
    qualifiers: qualifiers.status === 'fulfilled' ? qualifiers.value : null,
  };
}
