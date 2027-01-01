import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import {
  accountingHarnessReads,
  accountingHarnessReadsManifest,
  classifyChangedPaths,
} from '../scripts/ci/classify-ci-changes.mjs';
import { checkName } from './helpers/ciShards';

type Step = {
  name?: string;
  run?: string;
  if?: string;
  env?: Record<string, string>;
  'continue-on-error'?: boolean;
};
const workflow = parse(readFileSync('.github/workflows/ci.yml', 'utf8'));
const accounting = workflow.jobs.accounting_postgres;
const steps: Step[] = accounting.steps;
const harness = 'scripts/ci/test-message-notification-intent.py';
const command = 'python3 -B ' + harness;

describe('message notification intent has a required native verdict', () => {
  it('runs once after PostgreSQL setup and feeds the protected aggregate', () => {
    const matches = steps.filter((step) => step.run?.trim() === command);
    expect(matches).toHaveLength(1);
    const native = matches[0];
    expect(native.if).toBe('matrix.shard == 8');
    expect(native.env?.PG_BIN).toBe('/usr/lib/postgresql/17/bin');
    expect(native.env?.TMPDIR).toBe('${{ runner.temp }}');
    expect(native['continue-on-error']).toBeUndefined();
    expect(accounting['continue-on-error']).toBeUndefined();
    expect(accounting.strategy.matrix.shard).toContain(8);
    expect(steps.indexOf(native)).toBeGreaterThan(
      steps.findIndex(
        (step) => step.name === 'Install PostgreSQL 17 tools without a default database service'
      )
    );
    expect(checkName(workflow.jobs.server.name)).toBe('Server Engine (typecheck + tests)');
    expect(workflow.jobs.server.needs).toContain('accounting_postgres');
    expect(workflow.jobs.server.steps[0].env.ACCOUNTING_RESULT).toBe(
      '${{ needs.accounting_postgres.result }}'
    );
    expect(existsSync('.github/workflows/a-message-commits-its-notification-intent.yml')).toBe(
      false
    );
  });

  it('admits every native dependency, readback and future migration to required qualification', () => {
    const directory = 'scripts/ci/fixtures/messenger-notification';
    const fixtures = readdirSync(directory)
      .filter((name) => name.endsWith('.sql'))
      .map((name) => directory + '/' + name);
    expect(fixtures.length).toBeGreaterThanOrEqual(4);
    const derived = accountingHarnessReads(process.cwd(), new Set([harness])).files;
    const manifest = accountingHarnessReadsManifest(process.cwd());
    for (const path of derived) expect(manifest.files.has(path), path).toBe(true);
    for (const path of [
      ...fixtures,
      ...derived,
      harness,
      'scripts/ops/verify-message-notification-intent.sql',
      'supabase/migrations/20991231000000_future_message_writer.sql',
      '.github/workflows/ci.yml',
      'scripts/ci/accounting-harness-reads.d/00.txt',
    ])
      expect(classifyChangedPaths([path]).server, path).toBe(true);
    expect(
      classifyChangedPaths(['scripts/ci/fixtures/unrelated-message-example/control.sql']).server
    ).toBe(false);
  });

  it('propagates native refusal and refuses failed or unknown required results', () => {
    const native = steps.find((step) => step.run?.trim() === command);
    expect(native).toBeDefined();
    const directory = mkdtempSync(join(tmpdir(), 'message-ci-refusal-'));
    try {
      writeFileSync(join(directory, 'python3'), '#!/bin/sh\necho native-proof-refused\nexit 41\n', {
        mode: 0o755,
      });
      const refused = spawnSync('bash', ['-e', '-o', 'pipefail', '-c', native!.run!], {
        encoding: 'utf8',
        env: { PATH: directory + ':' + (process.env.PATH ?? '') },
      });
      expect(refused.stdout).toContain('native-proof-refused');
      expect(refused.status).toBe(41);
      for (const result of ['success', 'failure', 'cancelled', 'skipped', '']) {
        const verdict = spawnSync(
          'bash',
          ['-e', '-o', 'pipefail', '-c', workflow.jobs.server.steps[0].run],
          {
            encoding: 'utf8',
            env: {
              PATH: process.env.PATH ?? '',
              MATRIX_RESULT: 'success',
              ACCOUNTING_RESULT: result,
              DIFF_RESULT: 'success',
              SERVER_CHANGED: 'true',
              HEAD_CURRENT: 'true',
              CI_EVENT_NAME: 'pull_request',
            },
          }
        );
        expect(verdict.status, result || 'missing').toBe(result === 'success' ? 0 : 1);
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
