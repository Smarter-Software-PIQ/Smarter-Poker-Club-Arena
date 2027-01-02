/**
 * THE TABLE LAYOUT SETTLES IN A BOUNDED NUMBER OF PASSES (2026-12-17).
 *
 * useProtectedCardLayout re-runs its whole placement pass whenever something
 * it watches reports a change: a ResizeObserver on the pot, wagers and plates,
 * a MutationObserver on seat classes, an animation or transition ending, a
 * portrait's metadata arriving. Every pass after the first is meant to be a
 * no-op. When one is not (a pass writes a value that makes one of those
 * observers fire again, and the next pass writes it back), the pass feeds
 * itself on every frame and the table never comes to rest. That is what a
 * WebKit CI runner reported on the small-desktop nine-seat post-it scene
 * (CSS Beat shard 9, 2026-12-17): the scene never stopped moving for 8 s.
 *
 * The budget below is the backstop, so no such cycle can run forever on a
 * player's screen: requests that come from the table's own reactions
 * (`external === false`) may drive at most LAYOUT_PASS_STREAK_LIMIT passes
 * in an unbroken run (no gap with neither a request nor a pass longer than
 * LAYOUT_PASS_QUIET_MS). Past
 * that, further self-driven passes wait LAYOUT_PASS_HOLD_MS each, so a
 * runaway cycle drops from every frame to once a second and the table rests
 * between them. Anything from outside the table (a new hand revision, a
 * window resize, fonts, a loaded image, a display change) clears the budget
 * at once, so real changes are never delayed. A legitimate burst (a deal,
 * a showdown) needs a few dozen passes at most, far below the limit.
 *
 * AN UNFINISHED PASS IS NOT STARTED OVER AT ONCE (2026-12-22). A pass that
 * meets a card still in the air stops, and the next small event used to start
 * the whole measurement again only to stop at the same place: 47 of 58 passes
 * in a brisk game, 70 ms and more each on a budget phone. `pause` is how long
 * the next look may wait while something is still landing. It follows from
 * what the last pass cost, so a quick device waits about a frame and a slow
 * one keeps most of its time for the player. The landing itself ends it. A pass
 * that cost more than LAYOUT_PASS_COSTLY_MS (a budget phone, never a desktop) is
 * followed by the same pause while anything on the table is still moving, even
 * if it finished: the table is placed again as soon as it is still. The
 * passes that would change nothing do not run at all (tablePicture.ts).
 *
 * Pure and clock-injected so tests/the-table-layout-settles-in-bounded-passes.law.test.ts
 * can drive it without a browser.
 */
export const LAYOUT_PASS_STREAK_LIMIT = 90;
export const LAYOUT_PASS_QUIET_MS = 250;
export const LAYOUT_PASS_HOLD_MS = 1000;
/** After an unfinished pass, the next look may wait this many times its cost. */
export const LAYOUT_PASS_PAUSE_RATIO = 4;
/** A pass this long marks a device that cannot afford one per small event. */
export const LAYOUT_PASS_COSTLY_MS = 100;
/** The same on a phone: two frames. At 100 a phone whose pass had come down to 60
 *  to 90 ms stopped counting as slow and ran eight passes an action instead of
 *  three, so the time saved per pass was spent again (2027-01-02). Only phones: a
 *  busy desktop that waits lands a bet in its second-choice spot more often. */
export const LAYOUT_PASS_COSTLY_PHONE_MS = 32;

export interface LayoutPassBudget {
  /**
   * A pass was requested at `now`. Returns 0 when it may run on the next
   * frame, or how many milliseconds it must wait first.
   */
  request(external: boolean, now: number): number;
  /** A pass started at `now`. */
  ran(now: number): void;
  /** The pass that started last ended at `now`. */
  finished(now: number): void;
  /** How much longer the look after an unfinished pass may wait at `now`. */
  pause(now: number): number;
  /** The last pass cost more than this screen can pay for every small event. */
  readonly costly: boolean;
  /** Self-driven passes in the current unbroken run. */
  readonly streak: number;
}

export function createLayoutPassBudget(
  limit = LAYOUT_PASS_STREAK_LIMIT,
  quietMs = LAYOUT_PASS_QUIET_MS,
  holdMs = LAYOUT_PASS_HOLD_MS,
  costlyMs: () => number = () => LAYOUT_PASS_COSTLY_MS
): LayoutPassBudget {
  let streak = 0;
  // The last request or pass. A run ends only when neither happened for
  // quietMs: the wait a hold imposes is not quiet, so the pass after a hold
  // continues the run instead of starting a fresh one.
  let lastActivity = -Infinity;
  let heldUntil = 0;
  let startedAt = 0;
  let pausedUntil = 0;
  let lastCost = 0;
  return {
    pause: (now) => Math.max(0, pausedUntil - now),
    request(external, now) {
      if (external || now - lastActivity > quietMs) {
        streak = 0;
        heldUntil = 0;
      }
      lastActivity = now;
      return now < heldUntil ? heldUntil - now : 0;
    },
    ran(now) {
      lastActivity = now;
      startedAt = now;
      streak++;
      if (streak >= limit) heldUntil = now + holdMs;
    },
    finished(now) {
      lastCost = now - startedAt;
      pausedUntil = now + Math.min(holdMs, lastCost * LAYOUT_PASS_PAUSE_RATIO);
    },
    get costly() {
      return lastCost > costlyMs();
    },
    get streak() {
      return streak;
    },
  };
}
