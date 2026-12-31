import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { namingProblems } from '../scripts/ci/check-new-migration-version-collisions.mjs';
import { migrationTransactionShape } from '../scripts/ci/migration-transaction-shape.mjs';
import { migrationCostRisks } from '../scripts/ci/migration-cost-shape.mjs';
import { missingProbes } from '../scripts/ci/migration-function-probes.mjs';
import {
  findBannedDashLines,
  findCronJobDirectDmlViolations,
  findProcedureSetSearchPathViolations,
  findSmarterPrivateFunctionPublicExecViolations,
  findSmarterPrivateSchemaRevokeViolations,
} from '../scripts/ci/check-new-migration-law-invariants.mjs';
import { engineObjectsChanged, isNonEngineMigration } from '../scripts/ci/non-engine-migration.mjs';

const ROOT = resolve(__dirname, '..');
const MIG_NAME = '20261229191500_todo12_non_engine_perf_cron_storage_and_provenance.sql';
const MIG_SQL = readFileSync(resolve(ROOT, 'supabase/migrations', MIG_NAME), 'utf8');
const ROSTER = readFileSync(resolve(ROOT, 'docs/attestation/cron-roster.tsv'), 'utf8');

function matchCronField(expr: string, val: number, max: number): boolean {
  if (expr === '*') return true;
  for (const part of expr.split(',')) {
    const [range, stepStr] = part.split('/');
    const step = stepStr ? Number(stepStr) : 1;
    let lo: number;
    let hi: number;
    if (range === '*') {
      lo = 0;
      hi = max;
    } else if (range.includes('-')) {
      [lo, hi] = range.split('-').map(Number);
    } else {
      lo = Number(range);
      hi = lo;
    }
    if (val >= lo && val <= hi && (val - lo) % step === 0) return true;
  }
  return false;
}

describe('2026-12-29 TODO-12 non-engine performance, pg_cron <26/min ceiling, storage, and provenance hardening', () => {
  it('migration satisfies immediate non-engine install, concurrent preamble, cost, probe, cron-DML, and dash laws', () => {
    expect(namingProblems(MIG_NAME)).toEqual([]);
    expect(engineObjectsChanged(MIG_SQL)).toEqual([]);
    expect(isNonEngineMigration(MIG_SQL)).toBe(true);
    const txShape = migrationTransactionShape(MIG_NAME, MIG_SQL);
    expect(txShape.ok).toBe(true);
    if (txShape.ok) {
      expect(txShape.indexes).toHaveLength(1);
    }
    expect(migrationCostRisks(MIG_NAME, MIG_SQL)).toEqual([]);
    expect(missingProbes(MIG_SQL, { rejectConditionalOnly: true })).toEqual([]);
    expect(findCronJobDirectDmlViolations(MIG_SQL)).toEqual([]);
    expect(findProcedureSetSearchPathViolations(MIG_SQL)).toEqual([]);
    expect(findSmarterPrivateSchemaRevokeViolations(MIG_SQL)).toEqual([]);
    expect(findSmarterPrivateFunctionPublicExecViolations(MIG_SQL)).toEqual([]);
    expect(findBannedDashLines(MIG_SQL)).toEqual([]);
    expect(MIG_SQL).not.toContain('supabase_migrations');
    expect(MIG_SQL.match(/^-- @live-proof: .+/gm)?.length).toBe(5);
    expect(MIG_SQL).toContain("SET LOCAL lock_timeout = '3s';");
    expect(MIG_SQL).toContain("SET LOCAL statement_timeout = '8s';");
  });

  it('enforces a permanent < 26 concurrent pg_cron jobs/minute ceiling across the entire year (max_running_jobs = 32)', () => {
    const jobs = ROSTER.split('\n')
      .filter((l) => l.trim() !== '' && !l.startsWith('#'))
      .map((l) => {
        const [name, sched] = l.split('\t');
        return { name, sched: sched.trim() };
      });

    // +1: ca-alert-route-drill-weekly (20261231081035); +1: daily-reward-reminders-hourly (20261231064117);
    // +1: close-abandoned-clubs (20261231085204).
    // +1: ca-private-close-refused-watch-4m (20261231161326).
    expect(jobs.length).toBe(210);
    expect(
      jobs.some((j) => j.name === 'ca-minute-watch-dispatcher' && j.sched === '* * * * *')
    ).toBe(true);

    // Collect every distinct DOM value mentioned in the roster plus representative days
    const domSamples = new Set<number>([1, 7, 8, 15, 28, 31]);
    for (const { sched } of jobs) {
      if (/^\d+ seconds$/.test(sched)) continue;
      const fDom = sched.split(/\s+/)[2];
      for (const m of fDom.matchAll(/\d+/g)) {
        const n = Number(m[0]);
        if (n >= 1 && n <= 31) domSamples.add(n);
      }
    }

    let maxPeak = 0;
    const violations: string[] = [];
    for (const dom of domSamples) {
      for (let dow = 0; dow < 7; dow++) {
        for (let h = 0; h < 24; h++) {
          for (let m = 0; m < 60; m++) {
            let count = 0;
            for (const { sched } of jobs) {
              if (/^\d+ seconds$/.test(sched)) {
                count++;
                continue;
              }
              const [fMin, fHr, fDom, , fDow] = sched.split(/\s+/);
              if (!matchCronField(fMin, m, 59)) continue;
              if (!matchCronField(fHr, h, 23)) continue;
              if (!matchCronField(fDom, dom, 31)) continue;
              if (!matchCronField(fDow, dow, 7) && !(dow === 0 && matchCronField(fDow, 7, 7))) {
                continue;
              }
              count++;
            }
            if (count > maxPeak) maxPeak = count;
            if (count >= 26 && violations.length < 10) {
              violations.push(`dom=${dom} dow=${dow} ${h}:${m} -> ${count} jobs`);
            }
          }
        }
      }
    }

    expect(violations, `pg_cron schedule exceeds <26/min ceiling (peak=${maxPeak})`).toEqual([]);
    expect(maxPeak).toBeLessThan(26);
  });

  it('tunes autovacuum & autoanalyze with autovacuum_vacuum_cost_delay = 2 (never 0) on all 5 target tables', () => {
    for (const tbl of [
      'public.cash_hand_provenance_receipts',
      'public.ca_promo_play_through_grants',
      'public.bus_event_log',
      'public.cash_cluster_matcher_pass',
      'public.ledger_reconcile_log',
    ]) {
      expect(MIG_SQL).toContain(`ALTER TABLE ${tbl} SET (`);
    }
    const executableSql = MIG_SQL.replace(/--[^\n]*/g, '');
    expect(executableSql).not.toMatch(/autovacuum_vacuum_cost_delay\s*=\s*0\b/);
    expect(executableSql.match(/autovacuum_vacuum_cost_delay\s*=\s*2\b/g)?.length).toBe(5);
    expect(MIG_SQL).toContain('autovacuum_analyze_scale_factor = 0.0');
    expect(MIG_SQL).toContain('autovacuum_analyze_threshold = 5000');
  });

  it('proves fail-before and pass-after SQL semantics on isolated PostgreSQL 17', () => {
    const pgInit = [
      process.env.PG_BIN ? `${process.env.PG_BIN}/initdb` : '',
      '/opt/homebrew/opt/postgresql@17/bin/initdb',
      '/usr/lib/postgresql/17/bin/initdb',
    ].find((p) => p && existsSync(p));
    if (!pgInit) return;
    const out = execFileSync(
      'python3',
      ['-B', resolve(ROOT, 'scripts/ci/test-todo12-non-engine-pg17-20261229.py')],
      { cwd: ROOT, encoding: 'utf8', timeout: 60_000 }
    );
    expect(out).toContain(
      'ok - PG17 fail-before/pass-after: fn_lightning_latency_wait_min_pool & fn_lightning_pool_held'
    );
    expect(out).toContain(
      'ok - PG17 fail-before/pass-after: fn_capture_operational_source_event heartbeat coalescing'
    );
    expect(out).toContain(
      'ok - PG17 behavioural proof: sp_ca_minute_watch_dispatcher subtransaction isolation & cron stagger'
    );
    expect(out).toContain(
      'ok - PG17 behavioural proof: fn_ca_prune_archived_alert_mirrors FK-safe retention'
    );
    expect(out).toContain(
      'ok - PG17 fail-before/pass-after: 10/10 Dec 28 alert provenance & fn_mark_operational_alert_verified_fixed'
    );
    expect(out).toContain('ok - PG17 all 5 @live-proof expressions evaluated to true');
  }, 60_000);
});
