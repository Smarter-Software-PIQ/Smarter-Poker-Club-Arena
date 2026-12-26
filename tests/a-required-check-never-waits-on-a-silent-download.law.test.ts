/**
 * A CHECK THAT DECIDES A MERGE NEVER WAITS ON A SILENT DOWNLOAD (2026-12-26).
 *
 * #14568 had every check green but one: its money trigger verifier asked GitHub
 * for the code, received nothing for ten minutes and was cancelled, so the check
 * was never posted and the pull request could not merge. It was the second in
 * 500 runs. git waits for ever on a silent connection unless told not to, and
 * actions/checkout retries only a fetch that ends. ci.yml has said so since
 * 2026-12-25; every other workflow that decides a merge says it too.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const read = (file: string) => parse(readFileSync(`.github/workflows/${file}`, 'utf8'));
const checksOut = (wf: any) =>
  Object.values<any>(wf.jobs)
    .flatMap((job) => job.steps ?? [])
    .some((step) => String(step.uses ?? '').startsWith('actions/checkout@'));

// The laws check waits for every workflow that produces a required check, and
// tests/a-laws-verdict-renews-itself.law.test.ts keeps that list complete.
const laws = 'laws-on-current-main.yml';
const paths = [
  ...new Set(
    [...String(read(laws).jobs.reconcile.if).matchAll(/workflows\/([\w-]+\.yml)/g)].map((m) => m[1])
  ),
  laws,
  'migration-merge-window.yml',
];

describe('every workflow that decides a merge', () => {
  it('is on the list', () => {
    expect(paths.length).toBeGreaterThanOrEqual(8);
    expect(paths).toContain('money-trigger-recovery.yml');
  });

  it.each(paths)('%s drops a silent fetch in time to ask again', (file) => {
    const wf = read(file);
    expect(checksOut(wf)).toBe(true);
    expect(wf.env).toMatchObject({
      GIT_HTTP_LOW_SPEED_LIMIT: '1',
      GIT_HTTP_LOW_SPEED_TIME: '120',
    });
  });
});
