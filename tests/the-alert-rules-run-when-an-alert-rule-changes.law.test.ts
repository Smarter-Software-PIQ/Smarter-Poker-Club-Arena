/**
 * THE ALERT RULES RUN WHEN AN ALERT RULE CHANGES (2026-12-26).
 *
 * promtool opens tests/monitoring/** and infra/monitoring/** and nothing else,
 * but the job shared its proof with a replay that reads all of scripts/ and
 * supabase/. 298 of 420 runs in two days waited 11 to 18 minutes for it.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import { parse } from 'yaml';
import { outsideAlertRuleInputs } from '../scripts/ci/ui-test-selection.mjs';

const SCRIPT = readFileSync('scripts/ci/test-fleet-throughput.sh', 'utf8');
const files = [...SCRIPT.matchAll(/^ {2}([\w-]+\.test\.yml)$/gm)].map(
  (m) => `tests/monitoring/${m[1]}`
);

describe('the alert rules', () => {
  it('run for every file they open', () => {
    expect(files.length).toBeGreaterThanOrEqual(19);
    const opened = [
      ...files,
      'infra/monitoring/spin-rules.test.yml',
      'infra/monitoring/alertmanager.yml',
    ];
    for (const test of [...files, 'infra/monitoring/spin-rules.test.yml'])
      for (const rule of parse(readFileSync(test, 'utf8')).rule_files)
        opened.push(normalize(join(dirname(test), rule)));
    for (const path of opened) {
      expect(existsSync(path), path).toBe(true);
      expect(outsideAlertRuleInputs(path), path).toBe(false);
    }
  });

  it('run for what decides or starts them, and for a path nobody has judged', () => {
    for (const path of [
      '.github/workflows/ci.yml',
      'scripts/ci/test-fleet-throughput.sh',
      'scripts/ci/ui-test-selection.mjs',
      'scripts/ci/classify-ci-changes.mjs',
      'package.json',
      'infra/new/thing.yml',
      'somewhere/else',
      'scripts/../infra/monitoring/a.yml',
      '',
    ])
      expect(outsideAlertRuleInputs(path), path).toBe(false);
  });

  it('do not run for a migration, a script or a page', () => {
    for (const path of [
      'supabase/migrations/20261226000000_a.sql',
      'scripts/ops/a.mjs',
      'src/pages/A.tsx',
      'docs/a.md',
      '.github/workflows/late-hands-after-swap.yml',
    ])
      expect(outsideAlertRuleInputs(path), path).toBe(true);
  });

  it('every file is run by one of the two scripts, each runs by itself, and one failure fails them all', () => {
    const listed = new Set(files.map((path) => path.split('/').at(-1)));
    const present = readdirSync('tests/monitoring').filter((file) => file.endsWith('.test.yml'));
    // next-hand-gap.test.yml was named by a law and run by nobody until 2026-12-26.
    const other = readFileSync('scripts/ci/test-slo-stall-duration.sh', 'utf8');
    expect(present.filter((file) => !listed.has(file) && !other.includes(file))).toEqual([]);
    expect(SCRIPT).toContain('set -euo pipefail');
    expect(SCRIPT).toMatch(/xargs -0 -n 1 -P "\$\(nproc\)" bash -c 'rule_test/);
  });
});
