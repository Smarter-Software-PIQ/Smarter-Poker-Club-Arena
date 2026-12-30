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
import {
  assertTournamentReport,
  classifyTournamentLiveReport,
  liveCases,
} from '../scripts/ci/tournament-client-certificate.mjs';

const ROOT = resolve(__dirname, '..');
const MIG_NAME = '20261229141500_attention_five_non_engine_root_cause_fixes.sql';
const MIG_SQL = readFileSync(resolve(ROOT, 'supabase/migrations', MIG_NAME), 'utf8');
const ROSTER = readFileSync(resolve(ROOT, 'docs/attestation/cron-roster.tsv'), 'utf8');
const WORKFLOW = readFileSync(resolve(ROOT, '.github/workflows/post-deploy-e2e.yml'), 'utf8');

describe('2026-12-28 Daily Operations Digest Needs-Your-Attention root-cause hardening', () => {
  it('migration satisfies non-engine immediate install, transaction, cost, probe, cron-DML, and dash laws', () => {
    expect(namingProblems(MIG_NAME)).toEqual([]);
    expect(engineObjectsChanged(MIG_SQL)).toEqual([]);
    expect(isNonEngineMigration(MIG_SQL)).toBe(true);
    expect(migrationTransactionShape(MIG_NAME, MIG_SQL).ok).toBe(true);
    expect(migrationCostRisks(MIG_NAME, MIG_SQL)).toEqual([]);
    expect(missingProbes(MIG_SQL, { rejectConditionalOnly: true })).toEqual([]);
    expect(findCronJobDirectDmlViolations(MIG_SQL)).toEqual([]);
    expect(findProcedureSetSearchPathViolations(MIG_SQL)).toEqual([]);
    expect(findSmarterPrivateSchemaRevokeViolations(MIG_SQL)).toEqual([]);
    expect(findSmarterPrivateFunctionPublicExecViolations(MIG_SQL)).toEqual([]);
    expect(findBannedDashLines(MIG_SQL)).toEqual([]);
    expect(MIG_SQL).toMatch(/^-- @live-proof: .+/m);
    expect(MIG_SQL).toContain("SET LOCAL lock_timeout = '3s';");
    expect(MIG_SQL).toContain("SET LOCAL statement_timeout = '8s';");
  });

  it('de-collides 11 pg_cron schedules off Monday :06/:16/:26/:36/:46/:56 in lockstep with cron-roster.tsv', () => {
    const moved: ReadonlyArray<readonly [string, string]> = [
      ['commander-test-week-auto-runner', '37 7 31 12 *'],
      ['weekly-prep-shard-0', '0-58/2 6-23 * * 1'],
      ['weekly-prep-shard-1', '0-58/2 6-23 * * 1'],
      ['weekly-prep-shard-2', '1-59/2 6-23 * * 1'],
      ['weekly-prep-shard-3', '1-59/2 6-23 * * 1'],
      ['ca-money-tripwire-5m', '2-57/5 * * * *'],
      ['hand-gap-unintended-delay-watch-5m', '4-59/5 * * * *'],
      ['horse-dealt-hole-cards-prune', '9,19,29,39,49,59 * * * *'],
      ['pgrst-reload-watchdog', '8,23,38,53 * * * *'],
      ['sp-announcement-award-15m', '3,18,33,48 * * * *'],
      ['daily-missions-outbox-minute-s2', '1-59/2 * * * *'],
    ];
    const supersededBy20261229191500 = new Set([
      'weekly-prep-shard-0',
      'weekly-prep-shard-1',
      'weekly-prep-shard-2',
      'weekly-prep-shard-3',
      'daily-missions-outbox-minute-s2',
    ]);
    for (const [job, sched] of moved) {
      expect(MIG_SQL).toContain(`('${job}', '${sched}')`);
      if (supersededBy20261229191500.has(job)) continue;
      expect(ROSTER).toContain(`${job}\t${sched}`);
    }
    expect(MIG_SQL).toContain('PERFORM cron.alter_job(v_job_id, schedule := v_pair.new_schedule);');
  });

  it('hardens weekly_prep_shard, reconcile_stale_operational_alert_mirrors, fn_prune_bus_event_log, fn_low_chips_candidates, fn_ca_bust_backlog_stalled, weekly_close_check_payouts, fn_sp_original_alert_proof, and fn_detect_double_dealing', () => {
    // 1. weekly_prep_shard overlap guard, scope_busy trap, and 35s unit deadline
    expect(MIG_SQL).toContain("AND r.started_at>n-interval '90 seconds') THEN RETURN; END IF;");
    expect(MIG_SQL).toContain("SQLERRM LIKE '%own_agent_interpretation_scope_busy%'");
    expect(MIG_SQL).toContain(
      "IF clock_timestamp()>began+interval '35 seconds' THEN EXIT; END IF;"
    );

    // 2. reconcile_stale_operational_alert_mirrors 3.5s/8.5s deadline + index-aligned last_received_at bounds
    expect(MIG_SQL).toContain("statement_timestamp() + interval '8500 milliseconds'");
    expect(MIG_SQL).toContain("clock_timestamp() + interval '3500 milliseconds'");
    expect(MIG_SQL).toContain('AND r.last_received_at >= f2.received_at');

    // 3. fn_prune_bus_event_log 2500-row SKIP LOCKED sub-batches + 3.5s wall cap
    expect(MIG_SQL).toContain('v_step := LEAST(2500, p_batch - v_total);');
    expect(MIG_SQL).toContain("clock_timestamp() - v_started >= interval '3500 milliseconds'");

    // 4. fn_low_chips_candidates candidate-first CTE eliminating full club_members aggregation
    expect(MIG_SQL).toContain('WITH candidate_users AS MATERIALIZED (');
    expect(MIG_SQL).toContain('FROM candidate_users cu');

    // 5. fn_ca_bust_backlog_stalled active break filter + ca_tournament_break_resumptions overlap subtraction
    expect(MIG_SQL).toContain('LEFT JOIN public.ca_tournament_break_resumptions br');
    expect(MIG_SQL).toContain('COALESCE(t.on_break, false) IS NOT TRUE');

    // 6. weekly_close_check_payouts 2h club-documents pending readiness window
    expect(MIG_SQL).toContain(
      "smarter_private.fn_accounting_party_is_certification_only('club', uc.club_id)"
    );
    expect(MIG_SQL).toContain(
      "RETURN jsonb_build_object('ready',false,'reason','club_documents_pending');"
    );

    // 7. fn_sp_original_alert_proof drift-incidents-backfill verification against ca_drift_incidents
    expect(MIG_SQL).toContain(
      "original.source IN ('drift-incidents-backfill','drift-incidents-updates','drift-incident-events-backfill')"
    );
    expect(MIG_SQL).toContain("i2.closure_basis IS DISTINCT FROM 'aged_out_unverified'");

    // 8. fn_detect_double_dealing scalar max(p.released_at)
    expect(MIG_SQL).not.toContain('max(ARRAY[EXTRACT(EPOCH FROM p.released_at)');
    expect(MIG_SQL).toContain('max(p.released_at) OVER (');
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
      ['-B', resolve(ROOT, 'scripts/ci/test-attention-five-pg17-20261229.py')],
      { cwd: ROOT, encoding: 'utf8', timeout: 60_000 }
    );
    expect(out).toContain('ok - PG17 fail-before/pass-after: fn_ca_bust_backlog_stalled');
    expect(out).toContain('ok - PG17 fail-before/pass-after: fn_sp_original_alert_proof (#465231)');
    expect(out).toContain('ok - PG17 fail-before/pass-after: weekly_close_check_payouts (#465029)');
    expect(out).toContain('ok - PG17 behavioural proof: fn_prune_bus_event_log');
    expect(out).toContain('ok - PG17 behavioural proof: fn_detect_double_dealing');
  }, 60_000);

  it('hardens cold .club-home and .seat__info 30s visibility budgets and weekly-payout-busy mobile lobby non-verdict', () => {
    const clubLobby = readFileSync(resolve(ROOT, 'tests/e2e/club-lobby.spec.ts'), 'utf8');
    expect(
      clubLobby.match(
        /expect\(page\.locator\('\.club-home'\)\)\.toBeVisible\(\{\s*timeout:\s*30_000\s*\}\)/g
      )?.length
    ).toBeGreaterThanOrEqual(2);

    const rowOwners = readFileSync(
      resolve(ROOT, 'tests/e2e/production-row-channel-owners.spec.ts'),
      'utf8'
    );
    expect(rowOwners).toContain(
      "await expect(page.locator('.multi-table-page__lobby-tab .club-home:visible')).toBeVisible({\n    timeout: 30_000,\n  });"
    );

    const gameplayCustom = readFileSync(
      resolve(ROOT, 'tests/e2e/gameplay-customization-runtime.spec.ts'),
      'utf8'
    );
    expect(gameplayCustom).toContain(
      "await expect(root.locator('.seat-wrapper--hero .seat__info')).toBeVisible({\n            timeout: 30_000,\n          });"
    );

    const mobileLobby = readFileSync(
      resolve(ROOT, 'tests/e2e/production-mobile-lobby-chrome.spec.ts'),
      'utf8'
    );
    expect(mobileLobby).toContain(
      "error.message === 'Weekly payout still busy before reserved membership'"
    );
    expect(mobileLobby).toContain('weeklyPayoutWindowExhaustedInWorker = true');
    expect(mobileLobby).toContain("tag: 'weekly-payout-busy'");
  });

  it('classifies proved absent natural live tournament subjects as non-verdict without weakening assertTournamentReport', () => {
    const makeReport = (
      statuses: Array<'passed' | 'absent-non-verdict' | 'bare-skip' | 'failed'>
    ) => ({
      errors: [],
      suites: [
        {
          specs: liveCases.map(([file, title, projectName], idx) => {
            const kind = statuses[idx];
            if (kind === 'passed') {
              return {
                file,
                title,
                ok: true,
                tests: [
                  {
                    projectName,
                    status: 'expected',
                    expectedStatus: 'passed',
                    annotations: [],
                    results: [{ status: 'passed', retry: 0, annotations: [] }],
                  },
                ],
              };
            }
            if (kind === 'absent-non-verdict') {
              return {
                file,
                title,
                ok: true,
                tests: [
                  {
                    projectName,
                    status: 'skipped',
                    expectedStatus: 'skipped',
                    annotations: [
                      { type: 'non-verdict', description: 'No natural SNG table running' },
                    ],
                    results: [{ status: 'skipped', retry: 0, annotations: [] }],
                  },
                ],
              };
            }
            if (kind === 'bare-skip') {
              return {
                file,
                title,
                ok: true,
                tests: [
                  {
                    projectName,
                    status: 'skipped',
                    expectedStatus: 'skipped',
                    annotations: [],
                    results: [{ status: 'skipped', retry: 0, annotations: [] }],
                  },
                ],
              };
            }
            return {
              file,
              title,
              ok: false,
              tests: [
                {
                  projectName,
                  status: 'unexpected',
                  expectedStatus: 'passed',
                  annotations: [],
                  results: [{ status: 'failed', retry: 0, annotations: [] }],
                },
              ],
            };
          }),
        },
      ],
    });

    const allPassed = makeReport(['passed', 'passed', 'passed']);
    expect(assertTournamentReport(allPassed, 'live')).toBe(true);
    expect(classifyTournamentLiveReport(allPassed)).toEqual({
      verdict: 'certified',
      absentCases: [],
    });

    const sngAbsent = makeReport(['passed', 'passed', 'absent-non-verdict']);
    // Strict certificate assertion still refuses skips:
    expect(() => assertTournamentReport(sngAbsent, 'live')).toThrow();
    // Scoped live classifier identifies proved absent-subject non-verdict:
    expect(classifyTournamentLiveReport(sngAbsent)).toEqual({
      verdict: 'absent-non-verdict',
      absentCases: [liveCases[2][1]],
    });

    // Unannotated bare skips, all-skipped runs, and real failures still throw:
    expect(() =>
      classifyTournamentLiveReport(makeReport(['passed', 'passed', 'bare-skip']))
    ).toThrow();
    expect(() =>
      classifyTournamentLiveReport(
        makeReport(['absent-non-verdict', 'absent-non-verdict', 'absent-non-verdict'])
      )
    ).toThrow();
    expect(() =>
      classifyTournamentLiveReport(makeReport(['passed', 'failed', 'absent-non-verdict']))
    ).toThrow();

    expect(WORKFLOW).toContain('tournament-client-certificate.mjs" live-or-absent-non-verdict');
    expect(WORKFLOW).toContain(
      'ABSENT_NON_VERDICT: ${{ steps.continuity.outputs.absent_non_verdict }}'
    );
  });
});
