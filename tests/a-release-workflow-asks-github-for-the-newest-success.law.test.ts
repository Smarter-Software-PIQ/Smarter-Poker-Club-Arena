import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * LAW: a release workflow that wants the newest successful run asks GitHub for
 * it (status=success), never reads a page of runs and searches it.
 *
 * 2026-12-25 04:00 Chicago kept serving because backup-engine.yml read the ten
 * newest prequalification runs and searched them for a success: a merge window
 * had filled the page with ten running runs, so the answer was NONE although
 * dce85aa48350 had passed hours earlier (run 51770172847). Any window that merges
 * ten or more pull requests repeated it. A page is a sample; status=success with
 * per_page=1 is the answer.
 */
const RELEASE_WORKFLOWS = [
  '.github/workflows/backup-engine.yml',
  '.github/workflows/stage-engine-release.yml',
  '.github/workflows/auto-deploy-hetzner.yml',
  '.github/workflows/engine-release-prequalification.yml',
];

function offenders(text: string): string[] {
  return text
    .split('\n')
    .map((line, i) => ({ line, n: i + 1 }))
    .filter(
      ({ line }) =>
        /\/runs\?/.test(line) &&
        /conclusion\s*==\s*"success"/.test(line) &&
        !/status=success/.test(line)
    )
    .map(({ line, n }) => `${n}: ${line.trim().slice(0, 160)}`);
}

describe('LAW: a release workflow asks GitHub for the newest success', () => {
  for (const file of RELEASE_WORKFLOWS) {
    it(`${file} never searches a page of runs for a success`, () => {
      expect(offenders(readFileSync(file, 'utf8'))).toEqual([]);
    });
  }

  it('the rule sees the shape that kept the 2026-12-25 04:00 cycle serving', () => {
    const old =
      'pq=$(gh_api_retry "repos/$R/actions/workflows/engine-release-prequalification.yml/runs?branch=main&event=push&per_page=10" --jq \'[.workflow_runs[]? | select(.conclusion == "success")][0].head_sha\')';
    expect(offenders(old)).toHaveLength(1);
    expect(offenders(old.replace('per_page=10', 'status=success&per_page=1'))).toEqual([]);
  });
});
