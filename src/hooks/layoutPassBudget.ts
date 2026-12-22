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
 * A PASS NEVER TAKES THE PAGE AWAY FROM THE PLAYER (2026-12-22). The count
 * above bounds how MANY passes run, not how much of the phone they take. One
 * full pass measures and rewrites the whole table: a few milliseconds on a
 * desktop, 150 ms or more on a budget Android phone, where an ordinary turn's
 * passes filled the main thread. Measured on the built app at a CPU slowed
 * twelve times: 4 frames a second and 408 ms before a tap could run, against
 * 31 frames and 10 ms with the passes off. (The portrait refit could also ask
 * for a pass every frame, up to 240 of them, without asking this budget.)
 *
 * So a pass that cost more than LAYOUT_PASS_FREE_MS is followed by a rest of
 * LAYOUT_PASS_REST_RATIO times its own cost (at most LAYOUT_PASS_HOLD_MS), for
 * every requester, outside events included. Passes can then take about a fifth
 * of the main thread on any device. The request is kept, never dropped: the
 * pass after the rest reads the table as it is then, so the final layout is
 * the same one. A device that finishes a pass inside LAYOUT_PASS_FREE_MS rests
 * for nothing and behaves exactly as before.
 *
 * Pure and clock-injected so tests/the-table-layout-settles-in-bounded-passes.law.test.ts
 * can drive it without a browser.
 */
export const LAYOUT_PASS_STREAK_LIMIT = 90;
export const LAYOUT_PASS_QUIET_MS = 250;
export const LAYOUT_PASS_HOLD_MS = 1000;
/** A pass this quick (two frames at 60 Hz) needs no rest after it. */
export const LAYOUT_PASS_FREE_MS = 32;
/** A slower pass is followed by this many times its own cost for everything else. */
export const LAYOUT_PASS_REST_RATIO = 4;

export interface LayoutPassBudget {
  /**
   * A pass was requested at `now`. Returns 0 when it may run on the next
   * frame, or how many milliseconds it must wait first.
   */
  request(external: boolean, now: number): number;
  /** A pass started at `now`. */
  ran(now: number): void;
  /** The pass that started last ended at `now`: what it cost sets the rest. */
  finished(now: number): void;
  /** How long the rest after a costly pass still lasts at `now`. */
  rest(now: number): number;
  /** Self-driven passes in the current unbroken run. */
  readonly streak: number;
}

export function createLayoutPassBudget(
  limit = LAYOUT_PASS_STREAK_LIMIT,
  quietMs = LAYOUT_PASS_QUIET_MS,
  holdMs = LAYOUT_PASS_HOLD_MS
): LayoutPassBudget {
  let streak = 0;
  // The last request or pass. A run ends only when neither happened for
  // quietMs: the wait a hold imposes is not quiet, so the pass after a hold
  // continues the run instead of starting a fresh one.
  let lastActivity = -Infinity;
  let heldUntil = 0;
  let startedAt = 0;
  let restUntil = 0;
  const rest = (now: number) => Math.max(0, restUntil - now);
  return {
    rest,
    request(external, now) {
      if (external || now - lastActivity > quietMs) {
        streak = 0;
        heldUntil = 0;
      }
      lastActivity = now;
      return Math.max(rest(now), now < heldUntil ? heldUntil - now : 0);
    },
    ran(now) {
      lastActivity = now;
      startedAt = now;
      streak++;
      if (streak >= limit) heldUntil = now + holdMs;
    },
    finished(now) {
      const cost = now - startedAt;
      restUntil =
        cost > LAYOUT_PASS_FREE_MS ? now + Math.min(cost * LAYOUT_PASS_REST_RATIO, holdMs) : 0;
    },
    get streak() {
      return streak;
    },
  };
}
