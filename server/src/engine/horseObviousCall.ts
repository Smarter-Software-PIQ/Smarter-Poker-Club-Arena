/**
 * AN OBVIOUS CALL IS A SNAP (owner order 2026-12-28 11:26 AM Central, pacing only).
 *
 * "YOU NEED TO CHANGE WHAT EVER IS BLOCKING A HORSE FROM SNAP CALLING. TOO OFTEN ITS A CLEAR CALL BECAUSE OF HOW
 * MANY CHIPS ARE LEFT BEHIND TO CALL. ALOT OF TIMES ITS A LONG TANK, IN OBVIOUS CALL SPOTS, THAT NEEDS TO BE FIXED."
 *
 * CAUSE: the pacing weighed how BIG a call is (all in, pot size, share of the stack, the river) and never what it
 * COSTS against the pot it can win. The last few chips into a huge pot scored as the hardest decision there is.
 *
 * This is the missing question, asked of the FINAL action and of nothing private: chips, bets and the pot, which the
 * whole table can see. No hole card, no estimate, no rule name: a fast call that depended on the hand would tell the
 * table the hand. Every Horse that makes this call in this public spot is timed from the same spread.
 *
 * Pure: no random draw, no I/O. It decides no action and no amount.
 */
import { pairedBoardCallablePrice } from './HorsePloPairedBoardFold.js';
import { TOKEN_CALL_PRICE } from './HorseTokenCallPrice.js';

/** Under this true price a call is obvious whatever is behind. */
export const OBVIOUS_CALL_ANY_STACK_PRICE = 0.1;
/** Under the token price (0.15) it is obvious when the call leaves at most this share of the final pot behind. */
export const OBVIOUS_CALL_BEHIND_POT_SHARE = 0.5;
/** Preflop, the call of the last chips is obvious under this true price: better than 4 to 1 with nothing left to play. */
export const OBVIOUS_CALL_LAST_CHIPS_PREFLOP_PRICE = 0.2;

/** The last chips: a price up to one third, with at most this share of the final pot left behind the call. */
export const LAST_CHIPS_PRICE = 1 / 3;
export const LAST_CHIPS_BEHIND_POT_SHARE = 0.1;

/** The public chip counts the test reads. */
export interface ObviousCallState {
  stage: string;
  pot: number;
  currentBet: number;
  players: ReadonlyArray<{
    user_id: string;
    stack: number;
    bet: number;
    is_folded: boolean;
  }>;
}

/**
 * THE LAST CHIPS (owner 2026-12-28, second step): the seat faces a wager for its last chips, or for all but a sliver, at
 * a price up to one third. The decision is real, so it is not a snap, but the table should not see a long tank for it.
 * The answer is the same whatever the seat does: a call that came quickly where a fold tanks would tell the two apart.
 */
export function isLastChipsDecision(gs: ObviousCallState, seatUserId: string): boolean {
  const c = facedPrice(gs, seatUserId);
  return (
    c !== null &&
    c.price < LAST_CHIPS_PRICE &&
    c.behind <= (c.pot + c.call) * LAST_CHIPS_BEHIND_POT_SHARE
  );
}

/** The call the seat can make, the pot it can win, the true price and what stays behind. Null: nothing to call. */
function facedPrice(
  gs: ObviousCallState,
  seatUserId: string
): { call: number; pot: number; price: number; behind: number; toCall: number } | null {
  const seat = gs.players.find((p) => p.user_id === seatUserId);
  if (!seat) return null;
  const stack = Number(seat.stack);
  const toCall = Number(gs.currentBet) - (Number(seat.bet) || 0);
  if (!(stack > 0) || !(toCall > 0.005) || !Number.isFinite(toCall)) return null;
  const { call, pot, price } = pairedBoardCallablePrice({
    hero: seat,
    players: [...gs.players],
    toCall,
    pot: Number(gs.pot),
  });
  return call > 0 && pot > 0 ? { call, pot, price, behind: stack - call, toCall } : null;
}

/** True when the final action only calls (an all-in for no more than the bet faced included) and the call is obvious. */
export function isObviousCall(gs: ObviousCallState, seatUserId: string, action: string): boolean {
  if (action !== 'call' && action !== 'all_in') return false;
  const faced = facedPrice(gs, seatUserId);
  if (faced === null) return false;
  const { call, pot, price, behind, toCall } = faced;
  // An all-in for more than the bet faced is a raise.
  if (action === 'all_in' && call + behind > toCall + 0.005) return false;
  if (price < OBVIOUS_CALL_ANY_STACK_PRICE) return true;
  if (price < TOKEN_CALL_PRICE) return behind <= (pot + call) * OBVIOUS_CALL_BEHIND_POT_SHARE;
  return gs.stage === 'preflop' && behind <= 0.005 && price < OBVIOUS_CALL_LAST_CHIPS_PREFLOP_PRICE;
}
