/**
 * LAW - CLIENT LINT NEVER GETS WORSE
 *
 * Until 2026-11-26 no CI job linted the client. The job added that day counted the warnings of all
 * of src against one number, so a change that merged past it made it red for everybody else. Since
 * 2026-12-27 scripts/ci/client-lint-changed.mjs judges the files a change touches, inside the
 * required compile job.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { worse } from '../scripts/ci/client-lint-changed.mjs';

const warning = { severity: 1, message: 'w' };
const error = { severity: 2, message: 'e' };

describe('LAW: client lint never gets worse', () => {
  it('refuses an error, and a file with more warnings than it had', () => {
    expect(worse([error], [error])).toEqual([error]);
    expect(worse([warning], [warning, warning])).toHaveLength(2);
    expect(worse([], [warning])).toHaveLength(1);
  });

  it('never refuses a change for what was already there, or for a file it does not touch', () => {
    expect(worse([warning, warning], [warning, warning])).toEqual([]);
    expect(worse([warning, warning], [warning])).toEqual([]);
    expect(existsSync('.github/workflows/client-lint-ratchet.yml')).toBe(false);
  });

  it('runs on every pull request in the required compile job, and can fail it', () => {
    const ci = parse(readFileSync('.github/workflows/ci.yml', 'utf8'));
    const step = ci.jobs.typecheck_compile.steps.find((s: { run?: string }) =>
      s.run?.includes('client-lint-changed.mjs')
    );
    expect(step.if).toBeUndefined();
    expect(step['continue-on-error']).toBeUndefined();
    expect(step.run).not.toMatch(/\|\|/);
  });
});
