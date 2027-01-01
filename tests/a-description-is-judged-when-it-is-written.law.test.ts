/**
 * LAW: what the required checks ask of a pull request description is said when
 * the description is opened or edited, not only inside the long compile job.
 *
 * A pull request that touches a path in .github/CODEOWNERS needs a filled
 * "Security review:" section. Until 2026-12-25 only the third step of
 * `typecheck_compile` said so, about eighty seconds into the run, and it ended
 * the job: runs 51832929047, 51832633550, 51824541460, 51815798235 and
 * 51815464795 failed that way within 27 hours, each a whole run spent on a
 * missing paragraph.
 *
 * Pinned here: the Ownership map check, which runs on `opened` and `edited`,
 * applies the same script to the same description, and really runs it; and the
 * required step stays required, reads the live description, and comes last.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const ROOT = resolve(__dirname, '..');
const load = (file: string) =>
  parse(readFileSync(join(ROOT, '.github/workflows', file), 'utf8')) as any;
const map = load('ownership-map.yml');
const early = map.jobs.ownership.steps.find((step: any) =>
  String(step.run ?? '').includes('check-sensitive-paths-reviewed.mjs')
);

describe('a description is judged when it is written', () => {
  it('on open and on every edit, whatever the ownership step answered', () => {
    expect((map.on ?? map.true).pull_request.types).toEqual(
      expect.arrayContaining(['opened', 'edited', 'synchronize', 'reopened'])
    );
    expect(early.if).toBe('always()');
    expect(early['continue-on-error']).toBeUndefined();
    expect(map.jobs.ownership['timeout-minutes']).toBeLessThanOrEqual(5);
  });

  it('refuses a sensitive change with no review and passes one that has it', () => {
    const dir = mkdtempSync(join(tmpdir(), 'description-'));
    const judge = (files: string, body: string, commits = 'a commit') => {
      writeFileSync(
        join(dir, 'gh'),
        `#!/bin/sh\ncase "$*" in *commits*) printf '%s' "$COMMITS" ;; *) printf '${files}' ;; esac\n`
      );
      chmodSync(join(dir, 'gh'), 0o755);
      return spawnSync('bash', ['-c', early.run], {
        cwd: ROOT,
        encoding: 'utf8',
        env: {
          PATH: `${dir}:${process.env.PATH}`,
          RUNNER_TEMP: dir,
          GITHUB_REPOSITORY: 'o/r',
          PR_NUMBER: '1',
          PR_BODY: body,
          COMMITS: commits,
        },
      });
    };
    const review =
      '## Security review:\nOnly the workflow step order changes; no permission, secret or trigger does.';
    try {
      const missing = judge('.github/workflows/ci.yml\\n', 'Lane: ci-and-agent-tooling');
      expect(missing.status).toBe(1);
      expect(missing.stderr).toContain('has a "Security review:" section');
      expect(judge('.github/workflows/ci.yml\\n', 'no', review).status, 'in a commit').toBe(0);
      expect(judge('.github/workflows/ci.yml\\n', review).status).toBe(0);
      expect(judge('src/pages/LobbyPage.tsx\\n', 'a page').status).toBe(0);
      expect(judge('', review).status, 'no file list is not a pass').not.toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('the required compile job still enforces it, on the live description, as its last step', () => {
    const { steps } = load('ci.yml').jobs.typecheck_compile;
    const required = steps[steps.length - 1];
    expect(required.name).toBe('sensitive-paths-reviewed');
    expect(required.run).toBe('node scripts/ci/check-sensitive-paths-reviewed.mjs');
    expect(required.if).toBe("github.event_name == 'pull_request'");
    expect(required.env.GITHUB_TOKEN).toBe('${{ github.token }}');
    expect(required.env.PR_NUMBER).toBe('${{ github.event.pull_request.number }}');
    expect(required['continue-on-error']).toBeUndefined();
    expect(
      steps.filter((step: any) => String(step.run ?? '').includes('check-sensitive-paths-reviewed'))
    ).toHaveLength(1);
  });
});
