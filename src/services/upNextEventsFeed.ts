/*
 * THE READ BEHIND "UP NEXT" ON THE RESULT CARD (2026-12-31).
 *
 * Three small reads, once, when a result card opens: the event just played
 * (its club, union and price), the clock-started events of that same club or
 * union that are open or running, and the events this player already holds an
 * entry in. Row level security decides what the player may see, exactly as it
 * does for the tournament list. Nothing is written and no door that registers
 * or seats anybody is called here.
 * The choice itself is lib/upNextEvents.
 */
import { supabase } from '../lib/supabase';
import { runWithRequestDeadline } from '../utils/requestDeadline';
import { sanitizePostgrestFilterValue } from '../utils/postgrestFilter';
import { pickUpNext, UP_NEXT_COLUMNS, type UpNextOffer, type UpNextRow } from '../lib/upNextEvents';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface UpNextRequest {
  /** The event the player just finished. */
  tournamentId: string;
  userId: string;
  /** What they paid, fee included, when the card knows it. */
  playedPrice?: number | null;
  now?: number;
  signal?: AbortSignal;
}

/**
 * The events to offer, or an empty list. A read that fails is an empty list:
 * the card then says nothing, which is what it said before this existed.
 */
export async function readUpNextEvents(request: UpNextRequest): Promise<UpNextOffer[]> {
  const { tournamentId, userId, signal } = request;
  if (!UUID.test(tournamentId) || !UUID.test(userId)) return [];
  const { data: origin, error: originError } = await runWithRequestDeadline(
    (s) =>
      supabase
        .from('tournaments')
        .select('id, club_id, union_id, buy_in_amount, buy_in_fee')
        .eq('id', tournamentId)
        .abortSignal(s)
        .maybeSingle(),
    { signal }
  );
  if (originError) throw originError;
  const clubId = String(origin?.club_id ?? '');
  const unionId = String(origin?.union_id ?? '');
  // An event with no club and no union has no "same club" to offer from.
  if (!UUID.test(clubId) && !UUID.test(unionId)) return [];
  const scope = [
    UUID.test(unionId) ? `union_id.eq.${sanitizePostgrestFilterValue(unionId)}` : null,
    UUID.test(clubId) ? `club_id.eq.${sanitizePostgrestFilterValue(clubId)}` : null,
  ]
    .filter(Boolean)
    .join(',');
  const now = request.now ?? Date.now();
  const [events, entries] = await Promise.all([
    runWithRequestDeadline(
      (s) =>
        supabase
          .from('tournaments')
          .select(UP_NEXT_COLUMNS)
          .or(scope)
          .eq('tournament_type', 'MTT')
          .in('status', ['REGISTERING', 'RUNNING', 'LATE_REG'])
          // Running events that began in the last six hours, and what is booked next.
          .gte('start_time', new Date(now - 6 * 60 * 60_000).toISOString())
          .order('start_time', { ascending: true })
          .limit(60)
          .abortSignal(s),
      { signal }
    ),
    runWithRequestDeadline(
      (s) =>
        supabase
          .from('tournament_players')
          .select('tournament_id')
          .eq('user_id', userId)
          .order('registered_at', { ascending: false })
          .limit(300)
          .abortSignal(s),
      { signal }
    ),
  ]);
  if (events.error) throw events.error;
  // Not knowing what the player is already in is not "in nothing": say nothing.
  if (entries.error) throw entries.error;
  const excludeIds = new Set<string>([tournamentId]);
  for (const row of (entries.data ?? []) as Array<{ tournament_id?: string | null }>) {
    if (row.tournament_id) excludeIds.add(row.tournament_id);
  }
  const fromRow = (Number(origin?.buy_in_amount) || 0) + (Number(origin?.buy_in_fee) || 0);
  const playedPrice =
    request.playedPrice != null && Number.isFinite(Number(request.playedPrice))
      ? Number(request.playedPrice)
      : fromRow;
  return pickUpNext({
    rows: (events.data ?? []) as unknown as UpNextRow[],
    now,
    excludeIds,
    playedPrice,
  });
}
