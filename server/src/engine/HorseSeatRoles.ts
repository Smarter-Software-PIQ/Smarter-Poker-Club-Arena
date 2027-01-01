/**
 * THE ONE SOURCE OF WHO HOLDS WHICH SEAT ROLE (2026-12-22, PLO lead-24 worker seatorder24).
 *
 * The small blind can be DEAD in a tournament (TDA Rule 30, deadButton.ts): the player who posted the big blind last
 * hand has left, so nobody posts the small blind and the big blind is the FIRST dealt seat after the button. Every
 * reader that walked from the button and called the first seat the small blind and the second the big blind was one
 * seat wrong in those hands (about 2.4% of tournament hands): the real big blind was played as the small blind and
 * the first seat to act as the big blind.
 *
 * The posts are known: HandController records them (getBlindSeatsSnapshot) and every decision state carries them as
 * `gs.blindSeats`. `seatRing` reads them. Where the small blind is dead its empty slot KEEPS ITS PLACE at the head of
 * the ring (DEAD_SMALL_BLIND_SLOT, no seat has that number), because the position tables are keyed by the seat's
 * place counted from the big blind and from the button, and a missing player moves neither. In every other hand the
 * ring is the walk from the button, exactly as before.
 *
 * Decisions read it only with horseSeatRolesComeFromThePostedBlinds on (withSeatRolesFromPostedBlinds). A new walk
 * from the button anywhere else is refused by aSeatRoleComesFromTheBlindsReallyPosted.law.test.ts.
 *
 * Pure seat arithmetic. No identity, no card, no draw.
 */
export interface PostedBlindSeats {
  /** Null when the small blind is dead: nobody posts it. */
  readonly smallBlind: number | null;
  readonly bigBlind: number;
}

/** The empty small-blind slot at the head of a ring whose small blind is dead. Seats are numbered from 1. */
export const DEAD_SMALL_BLIND_SLOT = 0;

/**
 * The preflop ring of a hand whose small blind is dead: the empty slot, the big blind, the first seat to act, and on
 * to the last seat before the big blind. Null in every other hand (both blinds posted, no blinds, posts unknown,
 * fewer than three dealt: heads-up the button always posts the small blind).
 */
export function deadSmallBlindRing(
  posted: PostedBlindSeats | null | undefined,
  dealtSeats: readonly number[]
): number[] | null {
  if (!posted || posted.smallBlind !== null) return null;
  const seats = [...new Set(dealtSeats)].sort((a, b) => a - b);
  const bigBlind = seats.indexOf(posted.bigBlind);
  if (seats.length < 3 || bigBlind < 0) return null;
  return [DEAD_SMALL_BLIND_SLOT, ...seats.slice(bigBlind), ...seats.slice(0, bigBlind)];
}

/**
 * The dealt seats as SB, BB, first to act, ..., last to act before the blinds. `posted` is what the hand posted, or
 * undefined to walk from the button. `dealtSeats` ascending.
 */
export function seatRing(
  dealerSeat: number,
  dealtSeats: readonly number[],
  posted?: PostedBlindSeats | null
): number[] {
  const dead = deadSmallBlindRing(posted, dealtSeats);
  if (dead) return dead;
  const order: number[] = [];
  let cur = dealerSeat;
  for (let i = 0; i < dealtSeats.length; i++) {
    const nxt = dealtSeats.find((s) => s > cur) ?? dealtSeats[0]!;
    order.push(nxt);
    cur = nxt;
    if (order.length > 1 && nxt === order[0]) break;
  }
  return order;
}

/**
 * True when `hero` acts after `other` on every street after the flop is dealt: the seats in order from the one after
 * the button, whether or not anybody sits on the button (TDA Rule 30 leaves it on an empty chair in about 5% of
 * tournament hands). The one source of that question for the preflop prices: three private copies of it looked the
 * button up among the dealt seats and answered "never" when they did not find it (2026-12-28; two read this now, the third is graded code and keeps its
 * copy until its option is built anew: HorseHoldemTournamentReraisedOpenerAllIn). A dead small blind
 * needs no word here: nobody sits in its place, so the order of the others is the same. False for a seat that was not
 * dealt in, and where no button is known.
 */
export function actsAfterOnLaterStreets(
  gs: {
    dealerSeat?: number;
    dealtSeatIds?: readonly number[];
    players: readonly { seat: number }[];
  },
  hero: number,
  other: number
): boolean {
  if (gs.dealerSeat === undefined) return false;
  const seats = [...(gs.dealtSeatIds ?? gs.players.map((p) => p.seat))].sort((a, b) => a - b);
  const ring = seatRing(gs.dealerSeat, seats);
  return ring.includes(other) && ring.indexOf(hero) > ring.indexOf(other);
}

/** The blinds this hand posted: the controller's own record, else (older snapshots) the walk from the button. */
export function postedBlindSeatsOf(
  gs: { blindSeats?: PostedBlindSeats | null; dealerSeat?: number },
  seats: readonly number[]
): PostedBlindSeats | null {
  if (gs.blindSeats !== undefined) return gs.blindSeats;
  const dealer = gs.dealerSeat;
  if (dealer === undefined || seats.length < 2) return null;
  if (seats.length === 2)
    return { smallBlind: dealer, bigBlind: seats.find((s) => s !== dealer) ?? seats[0]! };
  const ring = seatRing(dealer, seats);
  return { smallBlind: ring[0]!, bigBlind: ring[1]! };
}

/** True where a recorded or live decision was made with the option on (opts of the decision, or of its snapshot). */
export function seatRolesReadThePosts(opts: object | null | undefined): boolean {
  return (
    (opts as { horseSeatRolesComeFromThePostedBlinds?: unknown } | null | undefined)
      ?.horseSeatRolesComeFromThePostedBlinds === true
  );
}

let readsPosts = false;
let roleMoved = false;
export function seatRolesReadPostsNow(): boolean {
  return readsPosts;
}
/** Runs one decision with the seat roles read from the posts (on) or from the button (off), then restores. */
export function withSeatRolesFromPostedBlinds<T>(on: boolean, fn: () => T): T {
  const before = readsPosts;
  readsPosts = on;
  try {
    return fn();
  } finally {
    readsPosts = before;
  }
}
/** The posts of this hand, for a reader of roles: only with the option on and only where the small blind is dead. */
export function deadSmallBlindPostsOf(gs: {
  blindSeats?: PostedBlindSeats | null;
}): PostedBlindSeats | undefined {
  if (!readsPosts || !gs.blindSeats || gs.blindSeats.smallBlind !== null) return undefined;
  roleMoved = true;
  return gs.blindSeats;
}
/** True when a role was read from the posts since the last call (the decision's receipt). */
export function takeSeatRoleMoved(): boolean {
  const moved = roleMoved;
  roleMoved = false;
  return moved;
}
