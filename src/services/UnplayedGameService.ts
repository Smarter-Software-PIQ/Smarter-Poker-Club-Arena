import { supabase } from '../lib/supabase';
import { diamondGameTitle, type DiamondBonusGame } from '../utils/diamondGameTitles';
import { gameChips } from '../utils/bonusGameBudget';

/**
 * A GAME LEFT UNPLAYED FOR 24 HOURS IS SETTLED BY THE SERVER (owner ruling
 * 2026-12-22: "games are lost or voided 24 hours after they aren't played...
 * and it auto pays 1.5x there spin in chips if not played"). The server pays
 * it; this service only reads what it paid, so the player is told.
 *
 * THE SERVER DOOR DOES NOT EXIST YET. The rule's own lane installs the table
 * public.diamond_spins_unplayed_settlements (service-role only), and no
 * function reads it for a player. Until one does, UNPLAYED_NOTICE_DOOR is
 * null: `unseen` answers with no notices and sends nothing, so nothing on
 * screen is invented and no request fails. The day the door is installed its
 * names go here and the notice lights up with no other change.
 *
 * WHAT THE SERVER NEEDS (both SECURITY DEFINER, auth.uid() scoped, granted to
 * `authenticated`, registered in the schema manifest):
 *
 *   fn_diamond_spins_unplayed_notices(p_club_id uuid) returns jsonb
 *     { "ok": true, "notices": [ {
 *         "id": uuid,                  -- the settlement row
 *         "award_id": uuid,            -- the wheel award it settled
 *         "game": "plinko" | "crash" | "crossing" | "mines",
 *         "boost_multiplier": 1 | 2,   -- 2 is the Super form of the game
 *         "entry_diamonds": integer,   -- the spin that won the game
 *         "multiplier_cents": integer, -- 150 under the 1.5x rule
 *         "paid_chips": numeric,       -- what was credited, two decimals
 *         "settled_at": timestamptz
 *     } ] }
 *     Only the caller's own settlements for that club's host that the caller
 *     has not acknowledged, oldest first, at most 20.
 *
 *   fn_diamond_spins_unplayed_ack(p_club_id uuid, p_ids uuid[]) returns jsonb
 *     { "ok": true }  -- idempotent; stamps acknowledged_at on the caller's rows
 */
export interface UnplayedNoticeDoor {
  read: string;
  acknowledge: string;
}
export const UNPLAYED_NOTICE_DOOR = null as UnplayedNoticeDoor | null;

export interface UnplayedSettlement {
  id: string;
  awardId: string;
  game: DiamondBonusGame;
  boostMultiplier: 1 | 2;
  entryDiamonds: number;
  /** What the rule paid, as a multiple of the spin: 150 is 1.5x. */
  multiplierCents: number;
  paidChips: number;
  settledAt: string;
}

/** "1.5x", "2x": the multiple the rule paid, as the server states it. */
export const paidMultiple = (cents: number) => `${Number((cents / 100).toFixed(2))}x`;

/** The one sentence a settled game is announced with. */
export function unplayedNoticeCopy(notice: UnplayedSettlement): string {
  return `Your Unplayed ${diamondGameTitle(notice.game, notice.boostMultiplier)} Paid ${paidMultiple(notice.multiplierCents)}: ${gameChips(notice.paidChips)} Chips`;
}

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const GAMES: readonly DiamondBonusGame[] = ['plinko', 'crash', 'crossing', 'mines'];

/** The server's answer, or a thrown error: a notice about money is never guessed. */
export function parseUnplayedSettlements(value: unknown): UnplayedSettlement[] {
  const body = value as { ok?: unknown; notices?: unknown } | null;
  if (!body || body.ok !== true || !Array.isArray(body.notices))
    throw new Error('The Unplayed Game Notices Could Not Be Verified');
  return body.notices.map((raw) => {
    const row = raw as Record<string, unknown>;
    const paid = Number(row.paid_chips);
    if (
      typeof row.id !== 'string' ||
      !UUID.test(row.id) ||
      typeof row.award_id !== 'string' ||
      !UUID.test(row.award_id) ||
      !GAMES.includes(row.game as DiamondBonusGame) ||
      (row.boost_multiplier !== 1 && row.boost_multiplier !== 2) ||
      !Number.isSafeInteger(row.entry_diamonds) ||
      (row.entry_diamonds as number) <= 0 ||
      !Number.isSafeInteger(row.multiplier_cents) ||
      (row.multiplier_cents as number) <= 0 ||
      !Number.isFinite(paid) ||
      paid < 0 ||
      typeof row.settled_at !== 'string' ||
      Number.isNaN(Date.parse(row.settled_at))
    )
      throw new Error('The Unplayed Game Notices Could Not Be Verified');
    return {
      id: row.id,
      awardId: row.award_id,
      game: row.game as DiamondBonusGame,
      boostMultiplier: row.boost_multiplier,
      entryDiamonds: row.entry_diamonds as number,
      multiplierCents: row.multiplier_cents as number,
      paidChips: paid,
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
