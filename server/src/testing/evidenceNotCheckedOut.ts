/**
 * A LOCAL RUN SAYS WHEN THE EVIDENCE IT READS IS NOT ON DISK (2026-12-30).
 *
 * scripts/agent-workspace.sh leaves docs/evidence and server/release-evidence
 * out of a new worktree (45% of all files). About sixty test files read them,
 * and some then report "refused" instead of a missing file, which reads as a
 * real failure. The root vitest config calls this once, before any test
 * (the server's does not: a change of that file starts the 20-minute switch reader step). It prints;
 * it never fails or skips anything. Hosted CI checks out what it needs.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';

export function evidenceNotice(
  repository: string,
  env: NodeJS.ProcessEnv = process.env
): string | null {
  // No .git: a build container holds part of the tree on purpose.
  if (env.CI || !existsSync(join(repository, '.git'))) return null;
  const missing = ['docs/evidence', 'server/release-evidence'].filter(
    (folder) => !existsSync(join(repository, folder))
  );
  if (missing.length === 0) return null;
  return (
    `[tests] ${missing.join(' and ')} not in your sparse checkout. A test that reads there fails here ` +
    `(missing file, or evidence "refused") and says nothing about your change. To run it: ` +
    `git -C ${repository} sparse-checkout add ${missing.join(' ')}\n`
  );
}

/** Vitest loads a config once per project; one run says it once. */
export function sayEvidenceNotice(repository: string): void {
  const said = Symbol.for('club-arena.evidence-notice-said');
  const run = process as unknown as Record<symbol, boolean>;
  if (run[said]) return;
  run[said] = true;
  const notice = evidenceNotice(repository);
  if (notice) process.stderr.write(notice);
}
