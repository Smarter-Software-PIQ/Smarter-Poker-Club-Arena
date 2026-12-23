import { useEffect, useRef, useState } from 'react';
import { hardReload } from '../utils/lazyWithRetry';

/**
 * A DIAMOND SPINS PAGE MENDS ITSELF (owner ruling 2026-12-22).
 *
 * Dan, verbatim: "if the game silently fails (it has done that for me before,
 * it needs to self heal and auto refresh)". Every read and every saved wager on
 * these pages already retries itself on a widening schedule (useAutoSettle:
 * 1s, 2s, 4s, then every 8s). What was missing is the step after that: a page
 * whose retries kept failing sat on its message for the life of the tab, and
 * a few paths stopped retrying and told the player to come back or reload.
 *
 * This hook is that last step, in one place for all five pages:
 *
 *  1. `failures` is the page's longest run of failed tries in a row (a page
 *     passes the largest of its own counters). Below HEAL_RELOAD_AFTER the
 *     page is simply `resuming`: its own schedule is doing the work.
 *  2. At HEAL_RELOAD_AFTER (about fifteen seconds of failing) the page
 *     refreshes itself, once, through the same hard reload a stale build uses,
 *     and lands on the same address: the server holds every award and round,
 *     and a saved wager is replayed against its own sealed ticket, so nothing
 *     is sent twice.
 *  3. A page that has already refreshed itself inside HEAL_RELOAD_EVERY_MS
 *     does not do it again (never a reload loop). It reports `unreachable`:
 *     the page says so plainly, lets go of the player, and keeps trying on its
 *     schedule. The moment a try succeeds (`failures` back to 0) it resumes.
 *
 * Nothing here sends a money request. It only decides when to reload.
 */
export const HEAL_RELOAD_AFTER = 5;
/** One failed try is ordinary; the page says it is resuming from the second. */
export const HEAL_SHOW_AFTER = 2;
export const HEAL_RELOAD_EVERY_MS = 10 * 60_000;

const storageKey = (scope: string) => `diamond-spins-heal:${scope}`;

/** The one door the automatic refresh leaves by. */
export const selfHealDoor = {
  reload: () => {
    void hardReload();
  },
};

/** Take this scope's one automatic refresh, if it has not been spent lately. */
export function claimHealReload(scope: string, now = Date.now()): boolean {
  try {
    const last = Number(sessionStorage.getItem(storageKey(scope)));
    if (Number.isFinite(last) && last > 0 && now - last < HEAL_RELOAD_EVERY_MS) return false;
    sessionStorage.setItem(storageKey(scope), String(now));
    return true;
  } catch {
    // A browser that cannot remember the refresh could loop on it.
    return false;
  }
}

export function useSelfHeal(scope: string, failures: number, release: () => void) {
  const [spent, setSpent] = useState(false);
  const fired = useRef(false);
  const letGo = useRef(release);
  letGo.current = release;
  useEffect(() => {
    if (failures === 0) {
      fired.current = false;
      setSpent(false);
      return;
    }
    if (failures < HEAL_RELOAD_AFTER || fired.current) return;
    fired.current = true;
    if (claimHealReload(scope)) {
      // The hold must not ask "leave site?" about a refresh the page chose.
      letGo.current();
      selfHealDoor.reload();
    } else setSpent(true);
  }, [failures, scope]);
  return {
    /** Something failed and the page is retrying it by itself. */
    resuming: failures >= HEAL_SHOW_AFTER && !spent,
    /** The refresh is spent and tries still fail: say so, and let go. */
    unreachable: spent && failures > 0,
  };
}
