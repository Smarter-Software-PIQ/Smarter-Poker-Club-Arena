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
 * A FLOOD OF COSTLY PASSES LEAVES THE PAGE ROOM TO WORK (2026-12-22). The count
 * above bounds how MANY passes run, not how much of the device they take. A
 * pass that cost more than LAYOUT_PASS_COSTLY_MS (a budget phone; a desktop
 * takes a few) is charged to an allowance of LAYOUT_PASS_ALLOWANCE_MS, paid
 * back at one millisecond for every LAYOUT_PASS_REST_RATIO the table does not
 * spend placing. While the allowance lasts every request runs at once; past
 * it the next pass waits (at most LAYOUT_PASS_HOLD_MS), whoever asked, so a
 * long flood takes about a fifth of the main thread. The request is kept: the
 * pass after the wait reads the table as it is then. The passes that change
 * nothing never get this far (tablePicture.ts).
 *
 * Pure and clock-injected so tests/the-table-layout-settles-in-bounded-passes.law.test.ts
 * can drive it without a browser.
 */
export const LAYOUT_PASS_STREAK_LIMIT = 90;
export const LAYOUT_PASS_QUIET_MS = 250;
export const LAYOUT_PASS_HOLD_MS = 1000;
/** A pass quicker than this is never charged. */
export const LAYOUT_PASS_COSTLY_MS = 100;
/** Costly passes may use this much at once before the next one waits. */
export const LAYOUT_PASS_ALLOWANCE_MS = 500;
/** Milliseconds of other work that pay back one millisecond of costly passes. */
export const LAYOUT_PASS_REST_RATIO = 4;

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
  /** How long after an unfinished pass the next look may still wait at `now`:
   *  LAYOUT_PASS_REST_RATIO times what the pass cost, about a frame on a desktop. */
  pause(now: number): number;
  /** How long a flood of costly passes must still wait at `now`. */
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
  // What costly passes still owe, as it stood when the last pass ended.
  let owed = 0;
  let endedAt = 0;
  let lastCost = 0;
  const owedAt = (now: number) => Math.max(0, owed - (now - endedAt) / LAYOUT_PASS_REST_RATIO);
  const rest = (now: number) =>
    Math.min(holdMs, Math.max(0, owedAt(now) - LAYOUT_PASS_ALLOWANCE_MS) * LAYOUT_PASS_REST_RATIO);
  return {
    rest,
    pause: (now) =>
      Math.max(0, endedAt + Math.min(holdMs, lastCost * LAYOUT_PASS_REST_RATIO) - now),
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
      lastCost = cost;
      owed = owedAt(startedAt) + (cost > LAYOUT_PASS_COSTLY_MS ? cost : 0);
      endedAt = now;
    },
    get streak() {
      return streak;
    },
  };
}
