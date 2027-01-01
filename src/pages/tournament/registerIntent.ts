/**
 * "?register=1" - OPEN STRAIGHT TO REGISTRATION (owner, 2026-12-31).
 *
 * The reminder a starred tournament sends three minutes before it starts opens
 * /tournaments/:id. With `register=1` on that address the page opens the SAME
 * sign up card its Register button opens, once, so a player with three minutes
 * left is one tap from a seat instead of hunting for the button.
 *
 * It never registers and never spends a chip: the card still asks, and only
 * the player's own tap on it buys in. A registered player, a seat-first game
 * (a Spin or a Sit N Go is sat at, not registered for) and an event whose
 * entries are closed get nothing opened; the parameter is still removed so a
 * refresh or Back cannot act on it later.
 *
 * This file is the decision only, so it can be tested without the page.
 */
export const REGISTER_INTENT_PARAM = 'register';

export type RegisterIntentStep =
  /** No intent on the address, or it was already acted on. */
  | 'ignore'
  /** The page does not know the event or the player's entry yet. */
  | 'wait'
  /** Remove the parameter and open nothing. */
  | 'consume'
  /** Remove the parameter and open the pre-start sign up card. */
  | 'open'
  /** Remove the parameter and open the late registration sign up card. */
  | 'open-late';

export function hasRegisterIntent(search: string): boolean {
  return new URLSearchParams(search).get(REGISTER_INTENT_PARAM) === '1';
}

/** The address without the intent, ready for a `replace` navigation. */
export function searchWithoutRegisterIntent(search: string): string {
  const params = new URLSearchParams(search);
  params.delete(REGISTER_INTENT_PARAM);
  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

export function registerIntentStep(input: {
  search: string;
  /** This mount already acted on the intent. */
  done: boolean;
  /** The event and the player's own entry have been read. */
  ready: boolean;
  registered: boolean;
  seatFirst: boolean;
  /** The event has started (running or late registration). */
  started: boolean;
  lateRegOpen: boolean;
  /** Full, closed, cancelled, completed or between days. */
  entryUnavailable: boolean;
}): RegisterIntentStep {
  if (input.done || !hasRegisterIntent(input.search)) return 'ignore';
  if (!input.ready) return 'wait';
  if (input.registered || input.seatFirst || input.entryUnavailable) return 'consume';
  if (input.started) return input.lateRegOpen ? 'open-late' : 'consume';
  return 'open';
}
