/**
 * A successful club join and a delivered join notice are separate facts.
 * Native PostgreSQL scenarios prove the behavior. These checks preserve the
 * production wiring and CI coverage that previously let automatic signup and
 * later migration edits bypass that proof.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { classifyChangedPaths } from '../scripts/ci/classify-ci-changes.mjs';
import { checkName } from './helpers/ciShards';

const read = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');
const migration = read(
  'supabase/migrations/20261210191912_club_invite_join_notification_receipts.sql'
);
const workflow = parse(read('.github/workflows/ci.yml'));
type Step = {
  name?: string;
  run?: string;
  if?: string;
  env?: Record<string, string>;
  'continue-on-error'?: boolean;
};
const accounting = workflow.jobs.accounting_postgres;
const steps: Step[] = accounting.steps;
const nativeCommand = 'python3 -B scripts/ci/test-recorded-referral-placement.py';
const definitions = new Map(
  [
    ...migration.matchAll(
      /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+(?:\w+\.)?(\w+)\s*\([\s\S]*?\bAS\s+(\$\w*\$)([\s\S]*?)\2/gi
    ),
  ].map((match) => [match[1].toLowerCase(), match[3]])
);

describe('a club join has a durable notification receipt', () => {
  it('connects automatic, explicit, promotional, and late referral completion', () => {
    for (const door of [
      'fn_join_club_atomic',
      'fn_club_invite_claim',
      'fn_redeem_club_invite_code',
      'fn_ca_signup_bonus',
      'fn_sp_grant_promo_signup_chips',
      'tr_referral_recorded_settles_referral',
    ]) {
      expect(definitions.get(door), door).toContain('fn_club_invite_emit_joined(');
    }
  });

  it('does not infer notification delivery from a joined attribution', () => {
    const redeem = definitions.get('fn_redeem_club_invite_code') ?? '';
    expect(redeem).not.toContain(
      "IF v_changed AND (v_attr.id IS NULL OR v_attr.status IN ('signed_up', 'verified')) THEN"
    );
    const emit = definitions.get('fn_club_invite_emit_joined') ?? '';
    expect(emit).toContain('club_invite_join_notifications');
    expect(emit).toContain('public.notifications');
    expect(emit).toContain('public.push_outbox');
    expect(emit).toContain('last_sqlstate');
    expect(emit).toContain('fn_record_operational_alert(');
  });

  it('runs the real database proof once inside required PostgreSQL qualification', () => {
    const matches = steps.filter((step) => step.run?.trim() === nativeCommand);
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
    expect(existsSync('.github/workflows/a-join-reads-the-recorded-referral-first.yml')).toBe(
      false
    );
  });

  it('admits future migrations, every actual fixture and recovery to the required proof', () => {
    const fixtures = [
      'scripts/ci/fixtures/replacement-boarding',
      'scripts/ci/fixtures/signup-notification',
    ].flatMap((directory) =>
      readdirSync(directory)
        .filter((name) => name.endsWith('.sql'))
        .map((name) => directory + '/' + name)
    );
    expect(fixtures.length).toBeGreaterThanOrEqual(6);
    for (const path of [
      ...fixtures,
      'scripts/ci/fixtures/replacement-boarding/future-function.sql',
      'scripts/ci/test-recorded-referral-placement.py',
      'scripts/ops/recover-kingfish-join-notices-20261210.sql',
      'supabase/migrations/20991231000000_future_notification_writer.sql',
      '.github/workflows/ci.yml',
      'scripts/ci/accounting-harness-reads.d/00.txt',
    ])
      expect(classifyChangedPaths([path]).server, path).toBe(true);
    for (const path of [
      'scripts/ci/fixtures/replacement-boarding/README.md',
      'scripts/ci/fixtures/unrelated-notification-example/control.sql',
    ])
      expect(classifyChangedPaths([path]).server, path).toBe(false);
  });

  it('propagates a refused native command and rejects failed or unknown required results', () => {
    const native = steps.find((step) => step.run?.trim() === nativeCommand);
    expect(native).toBeDefined();
    const directory = mkdtempSync(join(tmpdir(), 'signup-ci-refusal-'));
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
      const aggregate = workflow.jobs.server.steps[0].run;
      for (const result of ['success', 'failure', 'cancelled', 'skipped', '']) {
        const verdict = spawnSync('bash', ['-e', '-o', 'pipefail', '-c', aggregate], {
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
        });
        expect(verdict.status, result || 'missing').toBe(result === 'success' ? 0 : 1);
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('keeps deployment and production data out of the native fixture', () => {
    const fixture = read('scripts/ci/fixtures/signup-notification/delivery.sql');
    expect(fixture).toContain('CREATE TABLE public.notifications');
    expect(fixture).toContain('CREATE TABLE public.push_outbox');
    expect(fixture).toContain('FUNCTION public.fn_mirror_notification_to_push_outbox');
    expect(fixture).not.toMatch(/INSERT\s+INTO\s+(?:public\.)?push_subscriptions/i);
  });
});
