/**
 * A WON GAME IS PLAYED BEFORE THE PLAYER LEAVES (owner ruling 2026-12-22).
 *
 * Dan, verbatim: "just don't give them the option to not play, they have to
 * play the game in order to leave the page". The wheel and the four game pages
 * each hold their own exits (useLiveBonusGuard) while a won game is unplayed
 * or a round is open, through loading, reconnecting and ticket preparation as
 * well, and print no exit of their own while they hold.
 *
 * The one thing a hold must never do is trap a player on a game that cannot
 * start (the maintenance break, a closed or unfunded game, an award the server
 * refused). The game page knows that and lets go; the wheel does not see the
 * game's own state, so the game page says it here and the wheel reads it. This
 * is a hint for the hold only: it grants nothing, pays nothing and is never
 * sent anywhere. The server still owns the award, and settles a game left
 * unplayed for 24 hours by itself.
 */
const UNPLAYABLE_FOR_MS = 5 * 60_000;
const unplayable = new Map<string, number>();

/** The game page found that this award cannot be played right now. */
export function markAwardUnplayable(awardId: string, now = Date.now()) {
  unplayable.set(awardId, now + UNPLAYABLE_FOR_MS);
}
/** The game page found that this award can be played again. */
export function clearAwardUnplayable(awardId: string) {
  unplayable.delete(awardId);
}
/** True while a game page has lately said this award cannot be played. */
export function awardUnplayable(awardId: string | null | undefined, now = Date.now()) {
  if (!awardId) return false;
  const until = unplayable.get(awardId);
  if (until === undefined) return false;
  if (until > now) return true;
  unplayable.delete(awardId);
  return false;
}

/** What the page says when a held exit is pressed. */
export const PLAY_TO_CONTINUE = 'Play Your Bonus Game To Continue.';
/** What the page says while it mends something by itself. */
export const RESUMING_TITLE = 'Resuming Your Game';
export const RESUMING_DETAIL = 'Nothing For You To Do. It Picks Up Where It Left Off.';
/** What the page says once it has refreshed itself and still cannot reach the game. */
export const UNREACHABLE_DETAIL =
  'Diamond Spins Cannot Be Reached Right Now. Your Game Is Saved And This Page Keeps Trying By Itself.';
/** What follows every reason a game cannot be played right now. */
export const SAVED_DETAIL = 'Your Game Is Saved And Opens By Itself As Soon As It Can Be Played.';

export interface HoldInput {
  /** A request, a replay, an open round or a landing animation is out. */
  inFlight: boolean;
  /** A won game is waiting, or the page does not yet know whether one is. */
  owed: boolean;
  /** The server's own state says the owed game cannot start right now. */
  cannotPlay: boolean;
  /** The page refreshed itself and still cannot reach the game. */
  unreachable: boolean;
}
/** One rule for all five pages: when the exits are held. */
export function mustPlayHold({ inFlight, owed, cannotPlay, unreachable }: HoldInput): boolean {
  if (unreachable) return false;
  return inFlight || (owed && !cannotPlay);
}
