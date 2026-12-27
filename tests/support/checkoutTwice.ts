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
/** Minutes for the first try and the second. The engine release fetches the whole history: 4 and 6. */
export const LIMITS = [
  [3, 5],
  [4, 6],
];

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

/** The same for the four engine release workflows; each gained ten. */
export const GAINED_TEN = [
  'selection',
  'cutover-outcome-record',
  'withdraw-waiting-release',
  'preflight',
  'correlate-cutover-spectator',
  'engine-doors',
  'record-receipt',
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
    second.name === SECOND_TRY &&
    second.uses === first.uses &&
    JSON.stringify(second.with) === JSON.stringify(first.with) &&
    JSON.stringify(second.env) === JSON.stringify(first.env) &&
    second['continue-on-error'] === undefined &&
    LIMITS.some(
      ([one, two]) => first['timeout-minutes'] === one && second['timeout-minutes'] === two
    ) &&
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
    let release = false;
    for (let i = 0; i < (job.steps?.length ?? 0); i++) {
      if (!isSecondTryOf(job.steps[i], job.steps[i + 1])) continue;
      const first = job.steps[i];
      release = first['timeout-minutes'] === 4;
      if (first.id === 'source') delete first.id;
      delete first['continue-on-error'];
      if (release) delete first['timeout-minutes'];
      else first['timeout-minutes'] = 10;
      if (first.name === 'Check out the code') delete first.name;
      job.steps.splice(i + 1, 1);
      folded = true;
    }
    if (folded && !release && GAINED_EIGHT.includes(key)) job['timeout-minutes'] -= 8;
    if (folded && release && GAINED_TEN.includes(key)) job['timeout-minutes'] -= 10;
  }
  return copy;
}

/** The same for a test that reads a job as text: a pair of downloads leaves one plain checkout. */
export const checkedOutOnceText = (text: string) =>
  text
    .replace(
      /^ {6}- name: Check out once more when the first try did not finish\n(?: {8}.*\n| *\n)+/gm,
      ''
    )
    .replace(
      /^ {8}continue-on-error: true\n {8}timeout-minutes: [34]\n(?= {8}uses: actions\/checkout@)/gm,
      ''
    );
