import { createHash } from 'node:crypto';
import { isMidwayFreeBuy } from './midwayFreeBuyPolicy.js';
import { guaranteeShortNow } from '../services/horseOverlayCover.js';
import {
  horseRebuyStanceNow,
  type HorseRebuyStance,
} from '../services/horsesPassOnceTheGuaranteeIsCovered.js';

/** How a Horse answers a rebuy offer in this event right now: the guard's
 * latest cover reading. No row, no reading or no published ceiling is
 * 'ordinary', which is every rule below exactly as it was. */
export function horseRebuyStanceFor(
  row: Record<string, unknown> | null | undefined
): HorseRebuyStance {
  return horseRebuyStanceNow(row && typeof row.id === 'string' ? row.id : null);
}

/** Share of eligible tournament busts on which a horse buys back in.
 *
 * Owner rule, 2026-10-29: horses rebuy on 70% of eligible busts before
 * the rebuy period ends. This supersedes the 75% share from 2026-10-24.
 */
export const HORSE_TOURNAMENT_REBUY_SHARE = 0.7;

/** Owner rule, 2026-11-04: in the Midway Union's daily Free Buys horses rebuy
 * on 90% of eligible busts inside the window. Every other tournament keeps
 * the 2026-10-29 share above. */
export const MIDWAY_FREE_BUY_HORSE_REBUY_SHARE = 0.9;

/** The share that applies to a tournament row (the manager's cached row). */
export function horseTournamentRebuyShareFor(
  row: Record<string, unknown> | null | undefined
): number {
  /* Owner 2026-11-13: while an event's guarantee is not covered, every
     eligible bust buys back in. The rebuy period, the event's own cap and the
     wallet still decide whether the purchase is made. */
  if (row && guaranteeShortNow(typeof row.id === 'string' ? row.id : null)) return 1;
  /* 2027-01-01: once the guarantee is covered the ordinary draw answers no
     (horsesPassOnceTheGuaranteeIsCovered.ts). A thin field still buys back,
     up to the event's published ceiling; the caller asks horseRebuyStanceFor. */
  if (horseRebuyStanceFor(row) !== 'ordinary') return 0;
  return row && isMidwayFreeBuy(row)
    ? MIDWAY_FREE_BUY_HORSE_REBUY_SHARE
    : HORSE_TOURNAMENT_REBUY_SHARE;
}

/** Bind the draw to the accepted busting hand, not a sweep, clock or process.
 * A retry/restart must preserve a decline. A later bust gets a fresh draw.
 * This is only the input choice; the normal purchase transaction still owns
 * eligibility, caps, pricing, funding and duplicate-effect protection.
 * The draw itself never depends on the share: only the threshold does, so a
 * horse that would rebuy at 70% also rebuys at 90%.
 */
export function horseChoosesTournamentRebuy(
  tournamentId: string,
  userId: string,
  bustHandNumber: number | null | undefined,
  share: number = HORSE_TOURNAMENT_REBUY_SHARE
): boolean {
  if (!Number.isSafeInteger(bustHandNumber) || Number(bustHandNumber) <= 0) return false;
  const draw = createHash('sha256')
    .update(JSON.stringify(['horse-tournament-rebuy-v1', tournamentId, userId, bustHandNumber]))
    .digest()
    .readUInt32BE(0);
  return draw / 0x1_0000_0000 < share;
}

/** Owner rule, 2026-12-27: "THAT SHOULD NEVER ... HAPPEN EVER WHERE RE ENTRY IS
 * OVER AND PLAYERS ARE IN THE MONEY OR CLOSE TO IT". While fewer players are
 * left than this many times the places the event's entries will pay, every
 * eligible bust buys back in. The shares above are for a field deeper than
 * that. They were a coin flipped the same way with 200 players left or 20:
 * the December 24 PLO closed with 22 players left and 28 places to pay. */
export const THIN_FIELD_PLACES_MULTIPLE = 3;

/** fn_ca_rebuy_field_depth: true thin, false deep, null when it was not read.
 * Not read is its own answer: it is never a reason to turn a rebuy down. */
export function rebuyFieldIsThin(depth: unknown): boolean | null {
  if (!depth || typeof depth !== 'object') return null;
  const row = depth as { players_left?: unknown; paid_places?: unknown };
  const left = row.players_left;
  const places = row.paid_places;
  if (typeof left !== 'number' || !Number.isFinite(left) || left < 0) return null;
  if (typeof places !== 'number' || !Number.isFinite(places) || places < 1) return null;
  return left < places * THIN_FIELD_PLACES_MULTIPLE;
}
