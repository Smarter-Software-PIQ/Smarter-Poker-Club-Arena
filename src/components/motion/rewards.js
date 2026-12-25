import {
  effectivePlaceLadderPool,
  resolvePayoutStructure,
  tournamentRowUnitCents,
} from '../../components/tournament/details/types';
import { isSatelliteEvent } from '../../../server/src/tournament/isSatelliteEvent';
export function tournamentAward(t, id, fieldSize) {
  if (!t || t.id !== id || !Object.hasOwn(t, 'arena') || isSatelliteEvent(t)) return null;
  const parsedPlaces = resolvePayoutStructure(t);
  if (!parsedPlaces?.some((p) => p.place === 1)) return null;
  if (t.bubble_protection === true && (!Number.isInteger(fieldSize) || fieldSize < 1)) return null;
  const placeLadderPool = effectivePlaceLadderPool(
    t.prize_pool,
    t.guaranteed_prize,
    parsedPlaces,
    fieldSize ?? 0,
    t.bubble_protection === true,
    Math.max(0, Number(t.buy_in_amount) || 0),
    false,
    t.bounty_pool,
    t.total_rake,
    t.prize_pool_finalized === true
  );
  if (!(placeLadderPool > 0)) return null;
  return { tournamentId: id, parsedPlaces, placeLadderPool, unitCents: tournamentRowUnitCents(t) };
}
export async function getTournamentAward(db, id) {
  const { data: t, error } = await db
    .from('tournaments')
    .select(
      'id, format_contract, variant, tournament_type, spin_multiplier, is_pko, is_mystery_bounty, satellite_target_id, satellite_target, payout_structure, prize_pool, guaranteed_prize, buy_in_amount, bounty_pool, total_rake, bubble_protection, prize_pool_finalized, arena:clubs!tournaments_club_id_fkey(asset,is_platform,union_id)'
    )
    .eq('id', id)
    .maybeSingle();
  if (error) throw error;
  let fieldSize = null;
  if (t?.bubble_protection === true) {
    const result = await db
      .from('tournament_players_public')
      .select('id', { head: true, count: 'exact' })
      .eq('tournament_id', id);
    if (result.error) throw result.error;
    fieldSize = result.count;
  }
  return tournamentAward(t, id, fieldSize);
}
