/**
 * LAW: a migration keeps the union law before it merges (2026-12-22).
 *
 * WHY: on 2026-12-18 window migration 20261217193516 dropped a policy that
 * public.fn_union_law_selftest() still named. Nothing ran the self-test
 * between the author and production, so the nightly run raised a critical
 * money-integrity alert (fixed by 20261219040640). The pre-merge rehearsal now
 * asks the schema-only copy's own self-test before and after it installs a
 * pull request's migrations, and refuses a breach the install adds.
 *
 * This pins the wiring in both rehearsal jobs and the three outcomes of
 * scripts/ci/union-law-selftest-on-copy.mjs: PASS, REFUSED (exit 1) and
 * UNKNOWN (a warning, exit 0, never reported as a pass).
 */
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { judge, breachesOf } from '../scripts/ci/union-law-selftest-on-copy.mjs';

const ROOT = resolve(__dirname, '..');
const SCRIPT = join(ROOT, 'scripts/ci/union-law-selftest-on-copy.mjs');
const WORKFLOW = readFileSync(
  join(ROOT, '.github/workflows/window-migrations-install-before-merge.yml'),
  'utf8'
);

const answer = (breaches: unknown[]) => ({
  ok: true,
  result: { healthy: breaches.length === 0, breaches, warnings: [] },
});
const COPY_HAS_NO_CRON = { check: 'required_cron_missing', jobs: ['union-law-selftest'] };
const DROPPED_POLICY = { check: 'oversight_policy_missing', tables: ['table_seats'] };

/** Run the CLI against a stand-in psql that prints `stdout` and exits `status`. */
function cli(mode: 'capture' | 'compare', file: string, stdout: string, status = 0) {
  const dir = mkdtempSync(join(tmpdir(), 'union-law-copy-'));
  try {
    const fake = join(dir, 'psql');
    writeFileSync(
      fake,
      `#!/bin/sh\ncat >/dev/null\nprintf '%s\\n' '${stdout.replace(/'/g, `'\\''`)}'\nexit ${status}\n`
    );
    chmodSync(fake, 0o755);
    const summary = join(dir, 'summary.md');
    const run = spawnSync('node', [SCRIPT, mode, file], {
      encoding: 'utf8',
      env: { ...process.env, REHEARSAL_PSQL: fake, GITHUB_STEP_SUMMARY: summary },
    });
    let written = '';
    try {
      written = readFileSync(summary, 'utf8');
    } catch {
      // capture writes no summary
    }
    return { status: run.status, out: run.stdout + run.stderr, summary: written };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('a migration keeps the union law before it merges', () => {
  it('a breach the copy already has is never held against the pull request', () => {
    // Key order differs on purpose: the same breach is the same breach.
    const after = answer([{ jobs: ['union-law-selftest'], check: 'required_cron_missing' }]);
    expect(judge(answer([COPY_HAS_NO_CRON]), after).outcome).toBe('pass');
  });

  it('the 2026-12-18 shape is refused: a policy the self-test names is gone after the install', () => {
    const verdict = judge(answer([COPY_HAS_NO_CRON]), answer([COPY_HAS_NO_CRON, DROPPED_POLICY]));
    expect(verdict.outcome).toBe('refused');
    expect(verdict.added).toHaveLength(1);
    expect(verdict.added[0]).toContain('oversight_policy_missing');
    expect(verdict.added[0]).toContain('table_seats');
  });

  it('an answer that cannot be read is UNKNOWN, never a pass and never an empty list', () => {
    expect(breachesOf({ ok: false, error: 'boom' })).toBeNull();
    expect(breachesOf({ ok: true, result: { healthy: true } })).toBeNull();
    expect(judge({ ok: false, error: 'boom' }, answer([])).outcome).toBe('unknown');
    expect(judge(answer([]), { ok: false, error: 'boom' }).outcome).toBe('unknown');
    expect(judge(undefined, answer([])).outcome).toBe('unknown');
  });

  it('the command exits 1 on a new breach, 0 on a pass, and 0 with a NOT JUDGED warning when it cannot tell', () => {
    const dir = mkdtempSync(join(tmpdir(), 'union-law-before-'));
    try {
      const before = join(dir, 'before.json');
      const clean = JSON.stringify(answer([COPY_HAS_NO_CRON]).result);
      const broken = JSON.stringify(answer([COPY_HAS_NO_CRON, DROPPED_POLICY]).result);

      expect(cli('capture', before, clean).status).toBe(0);
      expect(JSON.parse(readFileSync(before, 'utf8')).ok).toBe(true);

      const pass = cli('compare', before, clean);
      expect(pass.status).toBe(0);
      expect(pass.summary).toContain('PASS');

      const refused = cli('compare', before, broken);
      expect(refused.status).toBe(1);
      expect(refused.summary).toContain('REFUSED');
      expect(refused.summary).toContain('oversight_policy_missing');
      expect(refused.out).toContain('::error');

      const unknown = cli('compare', before, 'ERROR: function does not exist', 3);
      expect(unknown.status).toBe(0);
      expect(unknown.summary).toContain('UNKNOWN, NOT JUDGED');
      expect(unknown.summary).not.toContain('PASS');
      expect(unknown.out).toContain('::warning');

      const noBaseline = cli('compare', join(dir, 'missing.json'), clean);
      expect(noBaseline.status).toBe(0);
      expect(noBaseline.summary).toContain('UNKNOWN, NOT JUDGED');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('both rehearsal jobs ask before the install and judge after it, on their own copy', () => {
    const capture =
      'node scripts/ci/union-law-selftest-on-copy.mjs capture "$RUNNER_TEMP/union-law-before.json"';
    const compare =
      'node scripts/ci/union-law-selftest-on-copy.mjs compare "$RUNNER_TEMP/union-law-before.json"';
    for (const [install, db] of [
      ['bash scripts/ci/rehearse-window-queue.sh', 'window-rehearsal-db'],
      ['bash scripts/ci/rehearse-ordinary-migrations.sh', 'ordinary-rehearsal-db'],
    ]) {
      const at = WORKFLOW.indexOf(`run: ${install}`);
      expect(at, install).toBeGreaterThan(0);
      const before = WORKFLOW.lastIndexOf(capture, at);
      const after = WORKFLOW.indexOf(compare, at);
      expect(before, `${install}: capture before`).toBeGreaterThan(0);
      expect(after, `${install}: compare after`).toBeGreaterThan(at);
      // Each step talks to the copy its own job restored.
      const psql = `REHEARSAL_PSQL: docker exec -i ${db} psql -U postgres -d postgres`;
      expect(WORKFLOW.lastIndexOf(psql, before)).toBeGreaterThan(
        WORKFLOW.lastIndexOf('- name:', before) - 1
      );
      expect(WORKFLOW.lastIndexOf(psql, after)).toBeGreaterThan(
        WORKFLOW.lastIndexOf('- name:', after) - 1
      );
    }
    expect(WORKFLOW.split(capture)).toHaveLength(3);
    expect(WORKFLOW.split(compare)).toHaveLength(3);
  });
});
