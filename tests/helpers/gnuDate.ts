import { execFileSync } from 'node:child_process';
import { symlinkSync } from 'node:fs';
import { join } from 'node:path';

/**
 * A WORKFLOW STEP RUN BY A TEST GETS THE `date` ITS RUNNER HAS (2026-12-18).
 *
 * Workflow steps run on Ubuntu, where `date -d "<iso>"` parses a time. The Ops
 * Mac's /bin/date is BSD and has no -d: `$(date -d ... +%s)` prints an error
 * and expands to nothing, so the arithmetic around it silently takes another
 * branch. tests/a-finished-install-is-not-ahead.law.test.ts ran the applier's
 * queue loop that way and failed on every local run ("a run GitHub never
 * started is still skipped": AHEAD=1, expected 0) while CI stayed green.
 *
 * Call this with the stub directory a test already puts first on PATH. When
 * the machine's `date` is not GNU it links coreutils' `gdate` there as `date`
 * (Homebrew coreutils is on the Ops Mac). With neither, it says so instead of
 * letting the step take the wrong branch. Law:
 * tests/a-workflow-step-under-test-gets-gnu-date.law.test.ts
 */
export function provideGnuDate(binDir: string): void {
  if (isGnuDate('date')) return;
  const gdate = which('gdate');
  if (!gdate || !isGnuDate(gdate)) {
    throw new Error(
      'This test runs a workflow step written for GNU date (Ubuntu); this machine has neither GNU date nor gdate (brew install coreutils).'
    );
  }
  symlinkSync(gdate, join(binDir, 'date'));
}

function isGnuDate(command: string): boolean {
  try {
    return (
      execFileSync(command, ['-u', '-d', '@0', '+%s'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim() === '0'
    );
  } catch {
    return false;
  }
}

function which(command: string): string | null {
  try {
    return execFileSync('sh', ['-c', `command -v ${command}`], { encoding: 'utf8' }).trim() || null;
  } catch {
    return null;
  }
}
