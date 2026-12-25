/**
 * PUSH-TO-LIVE STAGE BUDGETS (2026-12-25).
 *
 * The owner's question is "how long from my push until players have it?".
 * These are the targets every Club Arena change is measured against by
 * scripts/ci/push-to-live-record.mjs. They are targets, not gates: nothing
 * here blocks a merge or a publication. A change over a budget is named in the
 * record, in the run summary and (client-only changes over the total) in one
 * informational Production Alerts row for that Chicago day.
 *
 * Change a number here and nowhere else. docs/ops/push-to-live.md explains
 * each one; tests/push-to-live-is-measured.law.test.ts pins that they exist.
 */
export const BUDGET_MINUTES = Object.freeze({
  /** The local pre-push hook. Not measured from GitHub: see docs/ops/push-to-live.md. */
  localHook: 3,
  /** Push of the merged head until the CI workflow is green on it. */
  ci: 12,
  /** Merge on main until the origin serves the bundle. */
  publish: 6,
  /** Push of the merged head until live, for a client-only change. */
  clientTotal: 30,
});

/** The kind of change whose total is held to BUDGET_MINUTES.clientTotal. */
export const BUDGETED_KIND = 'client';
