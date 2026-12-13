/**
 * THE EVERY-HAND BOOT RECORD, THE READ (omahaBettorRecordCoversRaisesAndEveryHand, default OFF; PLO lead-20 worker
 * plo-horsebettor 2026-12-13; engine/HorseBettorRecordEveryHand.ts).
 *
 * One database function, service_role only: fn_horse_bet_record_other_hands_page(p_game, p_from, p_through,
 * p_before_at, p_before_id, p_limit): one keyset page, NEWEST first, of ONE game's cash one-board hands created in
 * (p_from, p_through] that reached the turn and that the boot read does not load, public fields only. Each game reads
 * its own pages (a slow or failed read of one game delays that game only). Nothing here throws to a caller: a failure
 * is null, reported and counted by the caller, and a decision never waits on it.
 */
import { supabase } from './supabase.js';
import {
  BETTOR_RECORD_EVERY_HAND_PAGE_ROWS,
  bettorRecordEveryHandRowIsValid,
  type BettorRecordEveryHandRow,
} from '../engine/HorseBettorRecordEveryHand.js';

/** One page (newest first) before the keyset cursor; null on failure or on a page whose identity or order is invalid. */
export async function readBettorRecordEveryHandPage(
  game: string,
  sinceMs: number,
  throughMs: number,
  before: { createdAt: string; id: string } | null,
  limit = BETTOR_RECORD_EVERY_HAND_PAGE_ROWS
): Promise<BettorRecordEveryHandRow[] | null> {
  try {
    const { data, error } = await supabase.rpc('fn_horse_bet_record_other_hands_page', {
      p_game: game,
      p_from: new Date(sinceMs).toISOString(),
      p_through: new Date(throughMs).toISOString(),
      p_before_at: before ? before.createdAt : null,
      p_before_id: before ? before.id : null,
      p_limit: limit,
    });
    if (error || !Array.isArray(data) || data.length > limit) return null;
    let last = before;
    for (const row of data as unknown[]) {
      if (!bettorRecordEveryHandRowIsValid(row)) return null;
      // newest first: a row later than the one before it (to the millisecond a client can compare; the database
      // orders by the full timestamp and the id) is not this keyset's page
      if (last && Date.parse(row.created_at) > Date.parse(last.createdAt)) return null;
      last = { createdAt: row.created_at, id: row.id };
    }
    return data as BettorRecordEveryHandRow[];
  } catch {
    return null;
  }
}
