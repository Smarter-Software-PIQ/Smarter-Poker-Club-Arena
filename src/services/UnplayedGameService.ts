import { supabase } from '../lib/supabase';
import { DIAMOND_GAME_TITLES, type DiamondBonusGame } from '../utils/diamondGameTitles';
import { gameChips } from '../utils/bonusGameBudget';

/**
 * A GAME LEFT UNPLAYED FOR 24 HOURS IS SETTLED BY THE SERVER (owner ruling
 * 2026-12-22: "games are lost or voided 24 hours after they aren't played...
 * and it auto pays 1.5x there spin in chips if not played"). The server pays
 * it; this service only reads what it paid, so the player is told.
 *
 * THE SERVER DOOR IS NOT INSTALLED YET. The rule's own migration
 * (20261223021500) writes public.diamond_spins_unplayed_settlements, which is
 * service-role only, and a separate migration adds the two functions below.
 * Until they are installed UNPLAYED_NOTICE_DOOR is null: `unseen` answers with
 * no notices and sends nothing, so nothing on screen is invented and no
 * request fails. The day they are installed their names go here and the
 * notice lights up with no other change.
 *
 * THE CONTRACT (both SECURITY DEFINER, auth.uid() scoped, granted to
 * `authenticated` only):
 *
 *   fn_diamond_spins_unplayed_notices(p_club_id uuid) returns jsonb
 *     { "ok": true, "notices": [ {
 *         "id": uuid,              -- the settlement's ref_id
 *         "kind": "award" | "round" | "plinko" | "card",
 *         "game": "plinko" | "crash" | "crossing" | "mines" | "cards",
 *         "outcome": "paid" | "finished",   -- a voided row is never returned
 *         "paid_chips": numeric,
 *         "paid_diamonds": integer,
 *         "won_at": timestamptz,
 *         "settled_at": timestamptz
 *     } ] }
 *     The caller's own settlements in that club they have not acknowledged,
 *     oldest first, at most 20.
 *
 *   fn_diamond_spins_unplayed_ack(p_club_id uuid, p_ids uuid[]) returns jsonb
 *     { "ok": true, "acknowledged": integer }  -- idempotent
 */
export interface UnplayedNoticeDoor {
  read: string;
  acknowledge: string;
}
export const UNPLAYED_NOTICE_DOOR = null as UnplayedNoticeDoor | null;

export type UnplayedGame = DiamondBonusGame | 'cards';
export interface UnplayedSettlement {
  id: string;
  kind: 'award' | 'round' | 'plinko' | 'card';
  game: UnplayedGame;
  /** paid: a game never started, paid its guarantee. finished: a game left
   * part-way, finished for the player through the game's own door. */
  outcome: 'paid' | 'finished';
  paidChips: number;
  paidDiamonds: number;
  wonAt: string;
  settledAt: string;
}

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const GAMES: readonly UnplayedGame[] = ['plinko', 'crash', 'crossing', 'mines', 'cards'];
const KINDS: readonly UnplayedSettlement['kind'][] = ['award', 'round', 'plinko', 'card'];

/** The name a player knows the settled game by. */
export const unplayedGameTitle = (game: UnplayedGame) =>
  game === 'cards' ? 'Diamond Cards' : DIAMOND_GAME_TITLES[game];

/** What was credited: chips for a game, diamonds for the three cards. */
export const unplayedPaid = (notice: UnplayedSettlement): { amount: string; unit: string } =>
  notice.paidDiamonds > 0 && notice.paidChips === 0
    ? { amount: notice.paidDiamonds.toLocaleString(), unit: 'Diamonds' }
    : { amount: gameChips(notice.paidChips), unit: 'Chips' };

/** The one sentence a settled game is announced with. */
export function unplayedNoticeCopy(notice: UnplayedSettlement): string {
  const { amount, unit } = unplayedPaid(notice);
  const title = unplayedGameTitle(notice.game);
  return notice.outcome === 'paid'
    ? `Your Unplayed ${title} Paid 1.5x: ${amount} ${unit}`
    : `Your Unfinished ${title} Was Finished For You: ${amount} ${unit}`;
}

/** The server's answer, or a thrown error: a notice about money is never guessed. */
export function parseUnplayedSettlements(value: unknown): UnplayedSettlement[] {
  const body = value as { ok?: unknown; notices?: unknown } | null;
  if (!body || body.ok !== true || !Array.isArray(body.notices))
    throw new Error('The Unplayed Game Notices Could Not Be Verified');
  return body.notices.map((raw) => {
    const row = raw as Record<string, unknown>;
    const chips = Number(row.paid_chips);
    const diamonds = Number(row.paid_diamonds);
    if (
      typeof row.id !== 'string' ||
      !UUID.test(row.id) ||
      !KINDS.includes(row.kind as UnplayedSettlement['kind']) ||
      !GAMES.includes(row.game as UnplayedGame) ||
      (row.outcome !== 'paid' && row.outcome !== 'finished') ||
      !Number.isFinite(chips) ||
      chips < 0 ||
      !Number.isSafeInteger(diamonds) ||
      diamonds < 0 ||
      typeof row.won_at !== 'string' ||
      Number.isNaN(Date.parse(row.won_at)) ||
      typeof row.settled_at !== 'string' ||
      Number.isNaN(Date.parse(row.settled_at))
    )
      throw new Error('The Unplayed Game Notices Could Not Be Verified');
    return {
      id: row.id,
      kind: row.kind as UnplayedSettlement['kind'],
      game: row.game as UnplayedGame,
      outcome: row.outcome,
      paidChips: chips,
      paidDiamonds: diamonds,
      wonAt: row.won_at,
      settledAt: row.settled_at,
    };
  });
}

export const UnplayedGameService = {
  /** The caller's settled games they have not been told about. */
  async unseen(clubId: string): Promise<UnplayedSettlement[]> {
    const door = UNPLAYED_NOTICE_DOOR;
    if (!door) return [];
    const { data, error } = await supabase.rpc(door.read as never, { p_club_id: clubId } as never);
    if (error) throw error;
    return parseUnplayedSettlements(data);
  },
  /** The player has read these. Idempotent at the server. */
  async acknowledge(clubId: string, ids: string[]): Promise<void> {
    const door = UNPLAYED_NOTICE_DOOR;
    if (!door || ids.length === 0) return;
    const { error } = await supabase.rpc(
      door.acknowledge as never,
      { p_club_id: clubId, p_ids: ids } as never
    );
    if (error) throw error;
  },
};
