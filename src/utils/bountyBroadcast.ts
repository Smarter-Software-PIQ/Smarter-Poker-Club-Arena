/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  WHO WON A KNOCKOUT — reading the `bounty_collected` broadcast
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Knockout audit 2026-09-04. The 2026-08-31 split-pot ruling made
 * `fn_collect_bounty` divide a tied pot's bounty between every winner of the
 * pot by claim weight, and halve each share onto its own head in a PKO. The
 * MONEY was right from that day. The BROADCAST was not: it kept sending the
 * total under one `knockerUserId`, so TablePage flew the whole bounty to one
 * of the two winners, drew nothing at the other, and in a PKO put the whole
 * `addedToHead` on one head badge. Measured against production: 55 split
 * knockouts between 08-30 and 09-04, every one of them animated wrong.
 *
 * The engine now sends `shares` (one row per winner) on a split knockout and
 * nothing extra on the ordinary one. This is the ONE place that reads it, so
 * the single-winner and split-winner cases cannot drift apart between the
 * animation, the money float and the head badge — they all ask this.
 *
 * Contract:
 *   - `shares` with two or more rows wins over the flat fields. Each row is a
 *     winner with their own cash and their own head increment.
 *   - Otherwise the flat `knockerUserId` / `amount` / `addedToHead` are the one
 *     winner, exactly as every engine build before today sent them. An older
 *     engine that never sends `shares` therefore behaves precisely as before.
 *   - Rows without a user id are dropped. A knockout paid to nobody is not a
 *     winner and must not open a float on an unresolvable seat.
 *   - Amounts are numbers or zero. `Number(undefined)` is NaN and NaN > 0 is
 *     false, so a missing field would silently skip a float; coalescing to 0
 *     makes that explicit.
 */

import { MAX_TABLE_SEATS } from '../constants/limits';

export interface BountyWinner {
  userId: string;
  name: string;
  /** Cash paid to this winner for this knockout, in chips. */
  amount: number;
  /** PKO only: what landed on this winner's own head. 0 elsewhere. */
  addedToHead: number;
}

interface WireShare {
  userId?: unknown;
  user_id?: unknown;
  name?: unknown;
  amount?: unknown;
  cash?: unknown;
  addedToHead?: unknown;
  to_head?: unknown;
}

interface WirePayload {
  knockerUserId?: unknown;
  knockerName?: unknown;
  amount?: unknown;
  addedToHead?: unknown;
  shares?: unknown;
}

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

const str = (v: unknown): string => (v == null ? '' : String(v));

/** Every winner of the pot that took this head, with what each one got. */
export function bountyWinnersOf(payload: WirePayload | null | undefined): BountyWinner[] {
  const b = payload || {};
  const rawShares = Array.isArray(b.shares) ? (b.shares as WireShare[]) : [];
  const shares: BountyWinner[] = rawShares
    .map((s) => ({
      userId: str(s?.userId ?? s?.user_id),
      name: str(s?.name) || 'Player',
      amount: num(s?.amount ?? s?.cash),
      addedToHead: num(s?.addedToHead ?? s?.to_head),
    }))
    .filter((s) => s.userId.length > 0);

  if (shares.length > 1) return shares;

  const knockerUserId = str(b.knockerUserId);
  if (!knockerUserId) return [];
  return [
    {
      userId: knockerUserId,
      name: str(b.knockerName) || 'Player',
      amount: num(b.amount),
      addedToHead: num(b.addedToHead),
    },
  ];
}

/** Both the retained table frame and the tournament broadcast describe one bust. */
export function admitSeatKnockout(
  b: Record<string, unknown>,
  tableId: string | undefined,
  players: ReadonlyArray<{ id?: string } | null | undefined>,
  previousSeats: ReadonlyMap<string, number>,
  seen: Set<string>
): { id: string; seatIndex: number } | null {
  if (!tableId || (b.tableId && b.tableId !== tableId)) return null;
  const victim = String(b.eliminatedUserId || '');
  if (!victim) return null;
  // An immediate rebuy can settle without an elimination broadcast. The
  // committed hand and both broadcasts share the hand and victim, even
  // when only one source knows the eventual payment obligation.
  const id = b.handId
    ? `ko:hand:${String(b.handId)}:${victim}`
    : b.obligationId
      ? `ko:${String(b.obligationId)}`
      : victim;
  if (seen.has(id)) return null;
  const historicSeat = Number(b.eliminatedSeat);
  let seatIndex = historicSeat - 1;
  if (!Number.isInteger(historicSeat) || historicSeat < 1 || historicSeat > MAX_TABLE_SEATS) {
    seatIndex = players.findIndex((player) => player?.id === victim);
    if (seatIndex < 0) seatIndex = previousSeats.get(victim) ?? -1;
  }
  if (seatIndex < 0) return null;
  seen.add(id);
  return { id, seatIndex };
}

export const KNOCKOUT_REPLAY_MS = 60_000;

/** Keep completed generation IDs across a table remount for the hub replay window. */
export function knockoutPlaybackReceipts(tableId: string, completedId?: string): Set<string> {
  const key = `ca-ko-played:${tableId}`;
  const now = Date.now();
  try {
    const stored: Record<string, number> = JSON.parse(sessionStorage.getItem(key) || '{}');
    const current = Object.entries(stored).filter(([, until]) => until > now);
    if (completedId) {
      current.push([completedId, now + KNOCKOUT_REPLAY_MS]);
      sessionStorage.setItem(key, JSON.stringify(Object.fromEntries(current)));
    }
    return new Set(current.map(([id]) => id));
  } catch {
    // In private storage modes the mounted table still deduplicates both feeds.
    return new Set();
  }
}

export interface KnockoutHand {
  id: string;
  table_id: string;
  tournament_id: string;
  players: { userId: string; username?: string; stack: number; seat: number }[];
  pots: { index: number; eligible: string[]; awards?: { userId: string; amount: number }[] }[];
}

/** Presentation only. The committed roster carries final stacks. A waiting
 * seat with no chips never contested a pot. A live all-in is not a bust. */
export function savedHandKnockouts(hand: KnockoutHand, tournamentId: string) {
  if (
    !tournamentId ||
    hand.tournament_id !== tournamentId ||
    !hand.id ||
    !Array.isArray(hand.players) ||
    !Array.isArray(hand.pots)
  )
    return [];
  return hand.players.flatMap((player) => {
    if (!player?.userId || player.stack !== 0) return [];
    const lastPot = hand.pots
      .filter((pot) => Array.isArray(pot?.eligible) && pot.eligible.includes(player.userId))
      .sort((a, b) => b.index - a.index)[0];
    if (!lastPot) return [];
    const winners = Array.isArray(lastPot.awards)
      ? lastPot.awards.filter((a) => a?.userId && a.amount > 0)
      : [];
    return [
      {
        tableId: hand.table_id,
        handId: hand.id,
        eliminatedUserId: player.userId,
        eliminatedName: player.username,
        eliminatedSeat: player.seat,
        knockerUserId: winners[0]?.userId,
        shares: winners.map(({ userId }) => ({ userId })),
      },
    ];
  });
}
