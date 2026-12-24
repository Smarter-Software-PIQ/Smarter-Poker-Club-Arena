/**
 * A KNOCKOUT THE TABLE HAS SETTLED IS ON THE WINNER'S HEAD AT THE NEXT DECISION (2026-12-22).
 *
 * In a progressive-bounty event half of a knocked-out player's head goes onto the head of whoever won the pot with
 * his last chips. Every decision reads the heads from the tournament context (TournamentBrainContext.bountyByUser),
 * which is a cached read of the ledger (tournament_players.current_bounty). The ledger is written by the elimination
 * sweep, not by the hand: measured Dec 20-22 on 7,448 progressive knockouts, the bounty settled a median 9.5 s after
 * the hand ended (p10 3.0 s, p90 14.5 s) while the winner's next hand started a median 7.2 s after it (p10 6.3 s,
 * p90 8.8 s). Only 2,744 of 7,442 (37%) were in the ledger before the next deal, and the cached read then added up to
 * twenty more seconds. So on the hand after a knockout the winner's head was the old one in 380 of 460 audited cases
 * (integrity25 finding 3), too low by half the knocked-out head, for every seat deciding against him.
 *
 * Shortening the cache cannot fix that: the ledger itself is behind the next deal. The table that settled the hand
 * already knows the knockout (who busted, who won the pot holding his last chips), and the head that moves is a
 * published rule. So the table says so at settlement (noteSettledTournamentKnockout), and until a ledger read that
 * started after the bounty was collected is published, the heads a decision reads are the ledger's with that
 * knockout applied: the winners' heads raised by their share.
 *
 * The share is the ledger's own rule (fn_collect_bounty): the head in cents is split between the winners of the pot
 * by weight, every share but the last floored to the event's unit and the last taking the remainder, in the order
 * weight ascending then user id; of each share the cash half is floor(share / 2) floored to the unit and the rest
 * goes onto the winner's head. Only a progressive event moves heads; nothing is applied in any other event.
 *
 * This is a read for decisions, never money: the ledger pays, and its value replaces this one as soon as it is read.
 * Public information only (who won a pot everyone at the table saw). No identity is read.
 */
import { unitFloorCents } from '../tournament/recoveryFee.js';

export interface KnockoutClaim {
  readonly userId: string;
  readonly weight: number;
}

export interface PendingKnockout {
  readonly handId: string;
  readonly eliminatedUserId: string;
  /** Each winner's head after this knockout, in cents (the ledger's rule on the head as read at settlement). */
  readonly headAfterByUser: Readonly<Record<string, number>>;
  readonly notedAtMs: number;
  /** When the manager saw the ledger settle this knockout; null until then. */
  collectedAtMs: number | null;
}

/** A knockout is kept at most this long without the ledger settling it (the p90 is 14.5 s). */
export const PENDING_KNOCKOUT_MAX_MS = 120_000;
/** No event holds more than this many at once; the oldest is dropped first. */
export const PENDING_KNOCKOUT_MAX = 64;

/**
 * What each winner's head gains, in cents, when a head of `headCents` is collected: fn_collect_bounty's split.
 * Empty when there is nothing to split.
 */
export function progressiveHeadShares(
  headCents: number,
  claims: ReadonlyArray<KnockoutClaim>,
  unitCents: number
): Array<{ userId: string; toHeadCents: number }> {
  if (!Number.isSafeInteger(headCents) || headCents <= 0) return [];
  const valid = claims.filter(
    (c) => typeof c?.userId === 'string' && c.userId && Number.isFinite(c.weight) && c.weight > 0
  );
  if (valid.length === 0) return [];
  // The ledger orders by weight, then by the user id as text.
  const ordered = [...valid].sort(
    (a, b) => a.weight - b.weight || (a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0)
  );
  const totalWeight = ordered.reduce((s, c) => s + c.weight, 0);
  let assigned = 0;
  const out: Array<{ userId: string; toHeadCents: number }> = [];
  ordered.forEach((claim, i) => {
    let share: number;
    if (i < ordered.length - 1) {
      share = Math.floor((headCents * claim.weight) / totalWeight);
      if (share > 0) share = unitFloorCents(share, unitCents);
    } else {
      share = headCents - assigned;
    }
    assigned += share;
    if (share <= 0) return;
    const cash = unitFloorCents(Math.floor(share / 2), unitCents);
    out.push({ userId: claim.userId, toHeadCents: share - cash });
  });
  return out;
}

/**
 * The knockout as the decisions will read it, from the heads read at settlement. Null when the event is not
 * progressive, the knocked-out head is not known, or nobody is credited: then nothing is applied and the ledger read
 * alone decides, as before.
 */
export function pendingKnockoutFrom(args: {
  handId: string;
  eliminatedUserId: string;
  claims: ReadonlyArray<KnockoutClaim>;
  headsNow: Readonly<Record<string, number>>;
  progressive: boolean;
  unitCents: number;
  nowMs: number;
}): PendingKnockout | null {
  if (!args.progressive || !args.handId || !args.eliminatedUserId) return null;
  const head = Object.prototype.hasOwnProperty.call(args.headsNow, args.eliminatedUserId)
    ? Number(args.headsNow[args.eliminatedUserId])
    : 0;
  if (!Number.isSafeInteger(head) || head <= 0) return null;
  const claims = args.claims.filter((c) => c.userId !== args.eliminatedUserId);
  const shares = progressiveHeadShares(head, claims, args.unitCents);
  if (shares.length === 0) return null;
  const headAfterByUser: Record<string, number> = {};
  for (const s of shares) {
    const before = Object.prototype.hasOwnProperty.call(args.headsNow, s.userId)
      ? Number(args.headsNow[s.userId])
      : 0;
    headAfterByUser[s.userId] =
      (Number.isSafeInteger(before) && before > 0 ? before : 0) + s.toHeadCents;
  }
  return {
    handId: args.handId,
    eliminatedUserId: args.eliminatedUserId,
    headAfterByUser: Object.freeze(headAfterByUser),
    notedAtMs: args.nowMs,
    collectedAtMs: null,
  };
}

/**
 * The ledger's heads with the pending knockouts applied. Only a winner's head moves, and only up: when the ledger
 * already holds the knockout its own value stands. The knocked-out player's own head is left as the ledger has it: he
 * is not in the hand, and if he bought back in, the head he is dealt with is the ledger's to say.
 */
export function headsWithPendingKnockouts(
  ledgerHeads: Readonly<Record<string, number>>,
  pending: ReadonlyArray<PendingKnockout>
): Record<string, number> {
  const heads: Record<string, number> = { ...ledgerHeads };
  for (const k of pending) {
    for (const [userId, after] of Object.entries(k.headAfterByUser)) {
      const ledger = Object.prototype.hasOwnProperty.call(heads, userId) ? heads[userId] : 0;
      heads[userId] = Math.max(ledger, after);
    }
  }
  return heads;
}

/** The pending list with one more knockout: a player who busts now keeps no head he won earlier. */
export function withPendingKnockout(
  pending: ReadonlyArray<PendingKnockout>,
  next: PendingKnockout
): PendingKnockout[] {
  const kept = pending
    .filter((k) => !(k.handId === next.handId && k.eliminatedUserId === next.eliminatedUserId))
    .map((k) => {
      if (!Object.prototype.hasOwnProperty.call(k.headAfterByUser, next.eliminatedUserId)) return k;
      const { [next.eliminatedUserId]: _gone, ...rest } = k.headAfterByUser;
      return { ...k, headAfterByUser: Object.freeze(rest) };
    });
  return [...kept, next].slice(-PENDING_KNOCKOUT_MAX);
}

/**
 * The pending knockouts still owed to the decisions: not yet covered by a published ledger read that started after
 * the ledger settled them, and not older than PENDING_KNOCKOUT_MAX_MS.
 */
export function pendingKnockoutsStillOwed(
  pending: ReadonlyArray<PendingKnockout>,
  ledgerReadStartedAtMs: number,
  nowMs: number
): PendingKnockout[] {
  return pending.filter(
    (k) =>
      nowMs - k.notedAtMs <= PENDING_KNOCKOUT_MAX_MS &&
      !(k.collectedAtMs !== null && k.collectedAtMs < ledgerReadStartedAtMs)
  );
}
