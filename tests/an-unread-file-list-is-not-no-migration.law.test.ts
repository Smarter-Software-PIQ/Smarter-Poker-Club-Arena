/**
 * AN UNREAD FILE LIST IS NOT "NO MIGRATION" (2026-12-24).
 *
 * Three required checks rehearse a pull request's migrations on production's
 * schema. The job in front of them listed the changed files through
 * `gh api ... | grep ... > changed.txt || true`. The `|| true` was there for a
 * list without migrations, and it forgave a GitHub refusal too: the list came
 * back empty, the pull request was called migration-free and all three checks
 * passed. A job that failed outright was no better: the three were skipped, and
 * GitHub counts a skipped required check as satisfied.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const wf = parse(
  readFileSync(
    resolve(__dirname, '..', '.github/workflows/window-migrations-install-before-merge.yml'),
    'utf8'
  )
);
const REQUIRED = [
  "Window migrations install against production's schema",
  "Production's DDL guards pass before merge",
  "Ordinary migrations apply, probe and prove on production's schema",
];
const MIGRATION = 'supabase/migrations/20261224142705_the_vip_funnel_report.sql';

/** Runs the real step with a stand-in `gh` that prints these files or fails. */
function list(gh: string) {
  const dir = mkdtempSync(join(tmpdir(), 'file-list-'));
  try {
    writeFileSync(join(dir, 'gh'), `#!/usr/bin/env bash\n${gh}\n`);
    chmodSync(join(dir, 'gh'), 0o755);
    const output = join(dir, 'output');
    writeFileSync(output, '');
    const run = spawnSync(
      'bash',
      ['-e', '-c', wf.jobs.scope.steps.find((s: any) => s.id === 'files').run],
      {
        cwd: dir,
        encoding: 'utf8',
        env: {
          PATH: `${dir}:${process.env.PATH}`,
          EVENT: 'pull_request',
          REPO: 'o/r',
          PR: '1',
          GITHUB_OUTPUT: output,
          GITHUB_STEP_SUMMARY: join(dir, 'summary'),
        } as NodeJS.ProcessEnv,
      }
    );
    return { ok: run.status === 0, output: readFileSync(output, 'utf8').trim() };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('the list of changed migrations', () => {
  it('finds a migration, and says so when there is none', () => {
    expect(list(`printf '%s\\n' src/App.tsx ${MIGRATION}`)).toEqual({
      ok: true,
      output: 'rehearse=true',
    });
    expect(list('echo src/App.tsx')).toEqual({ ok: true, output: 'rehearse=false' });
  });

  it.each([
    ['GitHub refuses the list', 'echo "HTTP 403" >&2; exit 1'],
    ['a later page fails', 'echo src/App.tsx; echo "HTTP 502" >&2; exit 1'],
    ['GitHub lists nothing at all', 'case "$*" in *length*) echo 0;; esac'],
  ])('%s: the job fails and publishes no answer', (_why, gh) => {
    expect(list(gh)).toEqual({ ok: false, output: '' });
  });
});

describe('the three required checks behind it', () => {
  const jobs = Object.values(wf.jobs) as any[];

  it.each(REQUIRED)('%s is never skipped, and is red without a list', (name) => {
    const job = jobs.find((j) => j.name === name);
    expect(job.needs).toContain('scope');
    expect(job.if).toBe(
      "always() && (needs.scope.result != 'success' || needs.scope.outputs.rehearse != 'false') && (github.event_name != 'workflow_run' || startsWith(github.event.workflow_run.head_branch, 'gh-readonly-queue/main/'))"
    );
    const [first] = job.steps;
    expect(first.if).toBe("needs.scope.result != 'success'");
    expect(first.run).toMatch(/::error::[\s\S]*\nexit 1\n$/);
    expect(first['continue-on-error']).toBeUndefined();
    // Nothing after it may run on its own and post a green step over the refusal.
    for (const step of job.steps.slice(1).filter((s: any) => /always\(\)/.test(s.if ?? '')))
      expect(step.if).toContain("needs.scope.outputs.rehearse == 'true'");
  });
});
