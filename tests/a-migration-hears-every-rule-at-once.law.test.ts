/**
 * A MIGRATION HEARS EVERY RULE AT ONCE (2027-01-01).
 *
 * In 26 hours, 21 branches' full batches failed on rules that read only the new migration. Until
 * December 27, 2026 they ran before a push; afterwards only the client shards ran them, so a draft never
 * heard of them and each push learned one rule. They now run in the first check every pull request gets.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import {
  HARNESS_TESTS,
  HOUSE_RULE_TESTS,
  parseCliArgs,
} from '../scripts/ci/check-new-migration-law-invariants.mjs';

const ROOT = resolve(__dirname, '..');
const GATE = 'scripts/ci/check-new-migration-law-invariants.mjs';
const read = (file: string) => readFileSync(join(ROOT, file), 'utf8');

describe('a migration hears every rule at once', () => {
  it('the first check of every pull request, draft or not, runs the house rules', () => {
    const job = parse(read('.github/workflows/ci.yml')).jobs.typecheck_compile;
    const steps = job.steps.filter((step: { run?: string }) => step.run?.includes(GATE));
    expect(steps).toHaveLength(1);
    expect(steps[0].run).toContain('--house-rules');
    expect(steps[0].run).not.toContain('--no-vitest');
    expect(steps[0].if).toBeUndefined();
    expect(String(job.if)).not.toContain('draft');
    expect(parseCliArgs(['--house-rules'])).toMatchObject({ houseRules: true, dryRun: false });
  });

  it('carries the two rules authors missed most, and every test it names exists', () => {
    expect(HOUSE_RULE_TESTS).toContain(
      'tests/a-migration-proves-its-functions-before-commit.law.test.ts'
    );
    expect(HOUSE_RULE_TESTS).toContain(
      'tests/a-patched-function-declares-its-post-image.law.test.ts'
    );
    for (const test of [...HOUSE_RULE_TESTS, ...HARNESS_TESTS])
      expect(existsSync(join(ROOT, test)), test).toBe(true);
  });

  it('prints every refusal of a file, not the first one', () => {
    const dir = mkdtempSync(join(tmpdir(), 'house-rules-'));
    try {
      const file = join(dir, '20270101999999_two_faults.sql');
      writeFileSync(
        file,
        `BEGIN;\n-- a dash \u2014 here\nUPDATE cron.job SET active = false WHERE jobid = 1;\nCOMMIT;\n`
      );
      let answer = { status: 0, stderr: '' };
      try {
        execFileSync(process.execPath, [GATE, '--no-vitest', '--files', file], {
          cwd: ROOT,
          encoding: 'utf8',
          stdio: 'pipe',
        });
      } catch (error) {
        answer = error as typeof answer;
      }
      expect(answer.status).toBe(1);
      expect(answer.stderr).toContain('permission denied for table job');
      expect(answer.stderr).toContain('banned em-dash/en-dash character');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a new migration file tells its author the command', () => {
    expect(read('scripts/new-migration.mjs')).toContain(`node ${GATE} --house-rules --files`);
  });
});
