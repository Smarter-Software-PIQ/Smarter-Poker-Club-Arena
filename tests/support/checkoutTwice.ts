/**
 * THE CODE IS ASKED FOR TWICE (2026-12-26). In every workflow that decides a
 * merge the checkout step has a limit of three minutes, and the next step asks
 * again when it did not finish. `checkedOutOnce` proves each pair is exactly
 * that and folds it back into the one step it was, so a test that pins the rest
 * of a job still proves that nothing else in it moved.
 * Law: tests/a-required-check-never-waits-on-a-silent-download.law.test.ts
 */
type Step = Record<string, any>;
export const SECOND_TRY = 'Check out once more when the first try did not finish';
export const [FIRST_LIMIT, SECOND_LIMIT] = [3, 5];

/** Jobs whose own limit left no room for a second try; each gained eight minutes. */
export const GAINED_EIGHT = [
  'changes',
  'retire_superseded',
  'credential_gate',
  'typecheck',
  'verdict',
  'scope',
  'capture-guards',
  'verify',
  'verify_merge_group',
  'decide',
  'report',
  'watch',
  'report-refusal',
  'prepare-backup-wakeup',
  'release-gameplay-readback',
  'private-record-client-proof',
  'stats-pagination-proof',
  'publication-gate',
  'seo-contract',
  'phase1-customization-cutover-seal',
  'post-deploy-verdict',
  'live-entry-verdict',
  'record-production-check-outcomes',
];

export const isCheckout = (step?: Step) =>
  String(step?.uses ?? '').startsWith('actions/checkout@') ||
  String(step?.uses ?? '') === 'actions/checkout';

/** Does `second` ask for the same code as `first`, only when that failed, and never ignore its own failure? */
export function isSecondTryOf(first?: Step, second?: Step) {
  if (!first || !second || !isCheckout(first)) return false;
  const when = `steps.${first.id}.outcome != 'success'`;
  return (
    Boolean(first.id) &&
    first['continue-on-error'] === true &&
    first['timeout-minutes'] === FIRST_LIMIT &&
    second.name === SECOND_TRY &&
    second.uses === first.uses &&
    JSON.stringify(second.with) === JSON.stringify(first.with) &&
    JSON.stringify(second.env) === JSON.stringify(first.env) &&
    second['continue-on-error'] === undefined &&
    second['timeout-minutes'] === SECOND_LIMIT &&
    second.if === (first.if ? `(${unwrapped(first.if)}) && ${when}` : when)
  );
}
const unwrapped = (condition: string) =>
  String(condition)
    .replace(/^\$\{\{\s*([\s\S]*?)\s*\}\}$/, '$1')
    .trim();

/** The same workflow with every pair folded back into the single checkout it was. */
export function checkedOutOnce<T>(workflow: T): T {
  const copy = structuredClone(workflow) as any;
  for (const [key, job] of Object.entries<any>(copy.jobs ?? {})) {
    let folded = false;
    for (let i = 0; i < (job.steps?.length ?? 0); i++) {
      if (!isSecondTryOf(job.steps[i], job.steps[i + 1])) continue;
      const first = job.steps[i];
      delete first.id;
      delete first['continue-on-error'];
      first['timeout-minutes'] = 10;
      if (first.name === 'Check out the code') delete first.name;
      job.steps.splice(i + 1, 1);
      folded = true;
    }
    if (folded && GAINED_EIGHT.includes(key)) job['timeout-minutes'] -= 8;
  }
  return copy;
}
