/**
 * A DEADLINE COUNTS THE TIME THE PAGE WAS RUNNING (2027-01-02).
 *
 * A budget phone's page can freeze for seconds while it draws a hand. A plain
 * `setTimeout` keeps counting through the freeze, and when the page moves again
 * the browser may run that timer BEFORE it hands over the reply that arrived
 * meanwhile: the request is thrown away with its answer waiting. In the 72 hours
 * to January 2, 2027, 163 of 323 "Your Action Could Not Be Confirmed" reports
 * came within a minute of that phone's table freezing.
 *
 * So the wait is taken in short steps. A step that fires late was a freeze: only
 * the step is charged, and the page then gets SETTLE_MS of running time to take
 * delivery. An answer that arrived wins. A page that runs normally expires at
 * exactly `timeoutMs`, as before. A hidden tab is charged in full, because the
 * browser slows its timers on purpose, and after MAX_FREEZES everything counts,
 * so no wait is endless.
 */
const STEP_MS = 1_000;
/** A step this much past its time means the page was not running. */
const LATE_MS = 100;
/** Running time left for a waiting reply after a freeze. */
const SETTLE_MS = 1_000;
const MAX_FREEZES = 5;

/** Calls `onExpire` once after `timeoutMs` of running time. Returns the cancel. */
export function startRunningDeadline(timeoutMs: number, onExpire: () => void): () => void {
  let remaining = Math.max(1, timeoutMs);
  let freezes = 0;
  let timer: ReturnType<typeof setTimeout>;
  const arm = () => {
    const step = Math.min(STEP_MS, remaining);
    const startedAt = Date.now();
    timer = setTimeout(() => {
      const elapsed = Date.now() - startedAt;
      const hidden = typeof document !== 'undefined' && document.hidden;
      if (elapsed <= step + LATE_MS) {
        remaining -= step;
      } else if (hidden || freezes >= MAX_FREEZES) {
        remaining -= elapsed;
      } else {
        freezes++;
        remaining = Math.max(remaining - step, Math.min(SETTLE_MS, timeoutMs));
      }
      if (remaining <= 0) onExpire();
      else arm();
    }, step);
  };
  arm();
  return () => clearTimeout(timer);
}

/**
 * A signal that aborts with a TimeoutError after `timeoutMs` of running time.
 * Use this, not `AbortSignal.timeout`: web views before Chrome 103 and Safari 16
 * do not have that one and throw before the request is even sent.
 */
export function deadlineSignal(timeoutMs: number): AbortSignal {
  const controller = new AbortController();
  startRunningDeadline(timeoutMs, () =>
    controller.abort(new DOMException('signal timed out', 'TimeoutError'))
  );
  return controller.signal;
}
