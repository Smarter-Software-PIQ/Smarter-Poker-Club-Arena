/**
 * A PLAYER WHO COULD NOT ENTER IS HEARD (2026-12-24).
 *
 * On December 23 the Sign Up card opened with Confirm pushed off the screen.
 * The player closed it, opened it again and got in. Nothing failed, so nothing
 * was recorded, and it was known only because he said so. Two signs of that are
 * now reported through the first-party error sink (errorReporter.ts), which
 * keeps its own rate limits:
 *
 *   ENTRY_CONFIRM_HIDDEN  the card is open and most of Confirm is out of view
 *   ENTRY_CARD_REOPENED   the same player closed and reopened the same event's
 *                         card within 15 seconds
 *
 * server/scripts/collect-monitoring-health.sh counts the players behind each
 * code and the alert PlayersCouldNotEnterTournament reads them.
 */
import { reportError } from '../utils/errorReporter';

export const ENTRY_CONFIRM_HIDDEN = 'ENTRY_CONFIRM_HIDDEN';
export const ENTRY_CARD_REOPENED = 'ENTRY_CARD_REOPENED';
export const ENTRY_REOPEN_WINDOW_MS = 15_000;
/** Long enough for the entrance animation and any late artwork to finish. */
export const ENTRY_CONFIRM_HIDDEN_MS = 1_500;
/** A card nobody could have read was not closed by a player. */
const SHORTEST_READ_MS = 250;

export interface EntryCard {
  tournamentId?: string | null;
  userId?: string | null;
  late?: boolean;
}

const openedAt = new Map<string, number>();
const closedAt = new Map<string, number>();

function keyOf({ tournamentId, userId }: EntryCard): string | null {
  return tournamentId && userId ? `${userId}:${tournamentId}` : null;
}

function where(entry: EntryCard) {
  return {
    tournamentId: entry.tournamentId ?? null,
    late: entry.late === true,
    viewportWidth: window.innerWidth,
    viewportHeight: window.innerHeight,
  };
}

export function noteEntryCardOpened(entry: EntryCard, now = Date.now()): void {
  const key = keyOf(entry);
  if (!key) return;
  openedAt.set(key, now);
  const closed = closedAt.get(key);
  closedAt.delete(key); // one report per return, not one per card after it
  if (closed === undefined || now - closed > ENTRY_REOPEN_WINDOW_MS) return;
  reportError(
    new Error('The entry card was closed and opened again within seconds'),
    'SignUpHost.entry_card_reopened',
    { code: ENTRY_CARD_REOPENED, secondsAway: Math.round((now - closed) / 1000), ...where(entry) }
  );
}

export function noteEntryCardClosed(entry: EntryCard, now = Date.now()): void {
  const key = keyOf(entry);
  if (!key) return;
  const opened = openedAt.get(key);
  openedAt.delete(key);
  if (opened === undefined || now - opened < SHORTEST_READ_MS) return;
  closedAt.clear(); // only the last card closed can be the one reopened
  closedAt.set(key, now);
}

/** Reports once if Confirm stays mostly out of view. Returns the stop. */
export function watchEntryConfirm(card: HTMLElement, entry: EntryCard): () => void {
  const confirm = card.querySelector<HTMLElement>('.btn-confirm');
  if (!confirm || typeof IntersectionObserver === 'undefined') return () => {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  let share = 0;
  const wait = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      // A tab in the background draws nothing; ask again when it may be seen.
      if (document.hidden) return wait();
      observer.disconnect();
      reportError(
        new Error('The entry card is open and its Confirm button is out of view'),
        'SignUpHost.entry_confirm_hidden',
        { code: ENTRY_CONFIRM_HIDDEN, percentVisible: Math.round(share * 100), ...where(entry) }
      );
    }, ENTRY_CONFIRM_HIDDEN_MS);
  };
  const observer = new IntersectionObserver(
    (records) => {
      const latest = records[records.length - 1];
      share = latest.isIntersecting ? latest.intersectionRatio : 0;
      if (share >= 0.5) {
        clearTimeout(timer);
        timer = undefined;
      } else if (timer === undefined) wait();
    },
    { threshold: [0, 0.25, 0.5, 0.75, 1] }
  );
  observer.observe(confirm);
  return () => {
    clearTimeout(timer);
    observer.disconnect();
  };
}

/** Tests only. */
export function _resetEntryCardWatchForTests(): void {
  openedAt.clear();
  closedAt.clear();
}
