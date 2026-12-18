/**
 * LAW (2026-12-11): Release-control hardening batch (PR C).
 *
 * 1. Backup Engine (`backup-engine.yml`):
 *    - Any `workflow_dispatch` with empty `inputs.sha` (not only `after_cycle` /
 *      `wakeup_reason`) resolves to the newest prequalified `main` commit.
 *    - A non-booking, non-freeze-baseline `push` run whose `CONTROL_INPUTS`
 *      projection is already superseded by `origin/main` yields cleanly
 *      (`superseded=1`, exit 0, zero SSH calls) before acquiring `ca-backup`.
 *    - Unreadable git/projection state fails open (proceeds normally).
 *    - Every step in `backup-engine.yml` stays strictly under 14,000 chars.
 *
 * 2. Apply Merged Migration (`apply-merged-migration.yml`):
 *    - Before refusing with `[apply] REFUSED: ... earlier applier run(s) still
 *      active after 900s`, an ordinary install checks
 *      `supabase_migrations.schema_migrations` read-only via `DATABASE_URL`.
 *    - If the target migration is already recorded (drained by an earlier run's
 *      `--drain-newer`), it exits `0` with `[apply] ALREADY-APPLIED (drained by
 *      earlier run)`, `code=0`, `applied_count=0` so `report-refusal` never posts
 *      a false alert on Issue #11599.
 *    - Recovery/bounded-pages dispatches and unreadable/unrecorded DB checks
 *      still refuse cleanly with `code=1`.
 *
 * 3. Auto-Deploy Hetzner (`auto-deploy-hetzner.yml`):
 *    - `deploy` exposes `freeze_drain_summary` from `steps.freeze_drain_summary.outputs.summary`.
 *    - `freeze_drain_summary` emits both the Markdown job-summary line and a
 *      compact `summary=p50=Xs p95=Ys max=Zs (N tables)` output.
 *    - `cutover-log` appends ` | Drain: p50=Xs p95=Ys max=Zs (N tables)` to
 *      `Result: SEALED` on Issue #11599 while preserving `post-cutover-receipt.mjs`
 *      `findCutoverComment` parsing.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { findCutoverComment } from '../scripts/ops/post-cutover-receipt.mjs';

const ROOT = resolve(__dirname, '..');
const BACKUP_WF = parse(readFileSync(join(ROOT, '.github/workflows/backup-engine.yml'), 'utf8'));
const APPLY_WF = parse(
  readFileSync(join(ROOT, '.github/workflows/apply-merged-migration.yml'), 'utf8')
);
const DEPLOY_WF = parse(
  readFileSync(join(ROOT, '.github/workflows/auto-deploy-hetzner.yml'), 'utf8')
);

const temps: string[] = [];
function makeTemp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of temps) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function cleanEnv(): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
}

describe('PR C release-control hardening batch', () => {
  describe('1. Backup Engine early CONTROL_INPUTS yield before ca-backup lease', () => {
    const refreshSteps: any[] = BACKUP_WF.jobs.refresh.steps;
    const controlYieldStep = refreshSteps.find((s: any) => s.id === 'control_yield');
    const turnStep = refreshSteps.find((s: any) => s.id === 'turn');
    const planStep = BACKUP_WF.jobs.plan.steps.find((s: any) => s.id === 'plan');

    it('keeps plan, control_yield, and turn strictly under the 14,000-char ceiling and wires control_yield before turn', () => {
      expect(controlYieldStep, 'refresh job must define id: control_yield').toBeDefined();
      expect(refreshSteps.indexOf(controlYieldStep)).toBeLessThan(refreshSteps.indexOf(turnStep));
      expect(turnStep.if).toContain("steps.control_yield.outputs.deferred != '1'");
      expect(BACKUP_WF.jobs.refresh.outputs.deferred).toContain(
        "steps.control_yield.outputs.deferred == '1'"
      );
      expect(planStep.run.length).toBeLessThanOrEqual(14_000);
      expect(controlYieldStep.run.length).toBeLessThanOrEqual(14_000);
      expect(turnStep.run.length).toBeLessThanOrEqual(14_000);
      expect(planStep.run).toContain(
        'if [ "$EVENT" != push ] && [ "$EVENT" != repository_dispatch ] && [ -z "${INPUT_SHA:-}" ]; then'
      );
    });

    function makeRepoWithOrigin(changeControlOnMain: boolean) {
      const base = makeTemp('backup-ctrl-yield-');
      const originDir = join(base, 'origin.git');
      const workDir = join(base, 'work');
      const env = {
        ...cleanEnv(),
        GIT_AUTHOR_NAME: 'test',
        GIT_AUTHOR_EMAIL: 'test@example.com',
        GIT_COMMITTER_NAME: 'test',
        GIT_COMMITTER_EMAIL: 'test@example.com',
      };
      execFileSync('git', ['init', '--bare', '-b', 'main', originDir], { env });
      execFileSync('git', ['init', '-b', 'main', workDir], { env });
      execFileSync('git', ['remote', 'add', 'origin', originDir], { cwd: workDir, env });

      mkdirSync(join(workDir, 'scripts/ci'), { recursive: true });
      mkdirSync(join(workDir, 'docs'), { recursive: true });
      writeFileSync(
        join(workDir, 'scripts/ci/read-engine-prequalification.py'),
        [
          'import subprocess',
          'def projection(sha):',
          '    return subprocess.check_output(["git", "ls-tree", "-r", sha, "--", "scripts/ci/select-daily-engine.py"], text=True).strip()',
          '',
        ].join('\n')
      );
      writeFileSync(join(workDir, 'scripts/ci/select-daily-engine.py'), '# v1\n');
      writeFileSync(join(workDir, 'docs/note.md'), 'v1\n');
      execFileSync('git', ['add', '.'], { cwd: workDir, env });
      execFileSync('git', ['commit', '-m', 'base'], { cwd: workDir, env });
      const baseSha = execFileSync('git', ['rev-parse', 'HEAD'], {
        cwd: workDir,
        env,
        encoding: 'utf8',
      }).trim();

      if (changeControlOnMain) {
        writeFileSync(join(workDir, 'scripts/ci/select-daily-engine.py'), '# v2\n');
      } else {
        writeFileSync(join(workDir, 'docs/note.md'), 'v2\n');
      }
      execFileSync('git', ['add', '.'], { cwd: workDir, env });
      execFileSync('git', ['commit', '-m', 'newer'], { cwd: workDir, env });
      execFileSync('git', ['push', '-q', 'origin', 'main'], { cwd: workDir, env });
      execFileSync('git', ['checkout', '-q', baseSha], { cwd: workDir, env });
      return { workDir, baseSha };
    }

    function runControlYield(workDir: string, sha: string, overrides: Record<string, string> = {}) {
      const ioDir = makeTemp('backup-ctrl-io-');
      const outFile = join(ioDir, 'output');
      const sumFile = join(ioDir, 'summary');
      writeFileSync(outFile, '');
      writeFileSync(sumFile, '');
      const res = spawnSync('bash', ['-c', controlYieldStep.run], {
        cwd: workDir,
        encoding: 'utf8',
        env: {
          ...cleanEnv(),
          GITHUB_OUTPUT: outFile,
          GITHUB_STEP_SUMMARY: sumFile,
          SHA: sha,
          EVENT: 'push',
          FREEZE_BASELINE: '',
          PLAN_PRIORITY: 'none',
          ...overrides,
        },
      });
      return {
        status: res.status,
        stdout: res.stdout,
        stderr: res.stderr,
        output: readFileSync(outFile, 'utf8'),
        summary: readFileSync(sumFile, 'utf8'),
      };
    }

    it('stands down cleanly before turn when origin/main changed CONTROL_INPUTS on a push run', () => {
      const { workDir, baseSha } = makeRepoWithOrigin(true);
      const r = runControlYield(workDir, baseSha);
      expect(r.status, r.stderr).toBe(0);
      expect(r.output).toContain('deferred=1');
      expect(r.stdout).toContain('SUPERSEDED: CONTROL_INPUTS projection');
      expect(r.summary).toContain('CONTROL_INPUTS');
    });

    it('does not defer when origin/main only changed non-control files, or for booking / freeze_baseline / non-push runs', () => {
      const nonControl = makeRepoWithOrigin(false);
      const r1 = runControlYield(nonControl.workDir, nonControl.baseSha);
      expect(r1.status, r1.stderr).toBe(0);
      expect(r1.output.trim()).toBe('');

      const withControlChange = makeRepoWithOrigin(true);
      for (const overrides of [
        { FREEZE_BASELINE: '1' },
        { PLAN_PRIORITY: 'booking' },
        { EVENT: 'workflow_dispatch' },
      ]) {
        const r = runControlYield(withControlChange.workDir, withControlChange.baseSha, overrides);
        expect(r.status, r.stderr).toBe(0);
        expect(r.output.trim()).toBe('');
      }
    });
  });

  describe('2. Apply Merged Migration checks schema_migrations before 900s queue-timeout refusal', () => {
    const applyStep = APPLY_WF.jobs.apply.steps.find((s: any) => s.id === 'apply');
    const script: string = String(applyStep?.run ?? '');

    it('queries supabase_migrations.schema_migrations read-only before emitting queue-timeout REFUSED', () => {
      expect(script).toContain('ALREADY-APPLIED (drained by earlier run)');
      // 2026-12-17: the rows are judged by scripts/ci/migration-ledger-match.mjs, so a
      // name row another file owns never answers ALREADY-APPLIED (20261217162721).
      expect(script).toContain('SELECT version, name FROM supabase_migrations.schema_migrations');
      expect(script).toContain('node scripts/ci/migration-ledger-match.mjs "$MIGRATION_FILE"');
      expect(script).toContain('supabase-prod-ca-2021.crt');
      expect(script).toContain('application_name: "apply-queue-already-check"');
      expect(script.indexOf('ALREADY-APPLIED (drained by earlier run)')).toBeLessThan(
        script.indexOf('earlier applier run(s) still active after 900s')
      );
    });

    it('exits 0 with code=0 and applied_count=0 when drained by an earlier run, and refuses with code=1 otherwise', () => {
      const startMarker = 'if { [[ "$ahead" != "0" ]] && (( $(date +%s) >= deadline )); }';
      const endMarker = 'if [[ "$ahead" != "0" ]]; then\n    echo "[queue]';
      const startIdx = script.indexOf(startMarker);
      const endIdx = script.indexOf(endMarker, startIdx);
      expect(startIdx).toBeGreaterThan(-1);
      expect(endIdx).toBeGreaterThan(startIdx);
      const timeoutBlock = script.slice(startIdx, endIdx);

      function runTimeoutBlock(opts: {
        dbRows: string;
        dbFail?: boolean;
        extraEnv?: Record<string, string>;
        files?: string[];
      }) {
        const work = makeTemp('apply-queue-already-');
        const outFile = join(work, 'github-output');
        const logFile = join(work, 'apply.log');
        const binDir = join(work, 'bin');
        mkdirSync(binDir, { recursive: true });
        mkdirSync(join(work, 'scripts/ci/certificates'), { recursive: true });
        writeFileSync(join(work, 'scripts/ci/certificates/supabase-prod-ca-2021.crt'), 'FAKE-CA\n');
        writeFileSync(outFile, '');
        // The block pipes its rows through the shared ledger rule, which reads the
        // migration listing: carry the two real modules and a listing.
        for (const m of ['migration-ledger-match.mjs', 'same-name-migration-files.mjs'])
          writeFileSync(
            join(work, 'scripts/ci', m),
            readFileSync(join(process.cwd(), 'scripts/ci', m), 'utf8')
          );
        mkdirSync(join(work, 'supabase/migrations'), { recursive: true });
        for (const f of opts.files ?? ['20261211120000_sample_migration.sql'])
          writeFileSync(join(work, 'supabase/migrations', f), '-- sample\n');

        // Stub pg module via NODE_PATH so the inline node -e check runs verbatim without network.
        const modDir = join(work, 'node_modules/pg');
        mkdirSync(modDir, { recursive: true });
        writeFileSync(
          join(modDir, 'index.js'),
          opts.dbFail
            ? 'module.exports = { Client: class { async connect() { throw new Error("conn refused"); } async end() {} } };\n'
            : `module.exports = { Client: class { async connect() {} async query() { return { rows: ${opts.dbRows} }; } async end() {} } };\n`
        );

        const workflowApplyLogPath = ['', 'tmp', 'apply.log'].join('/');
        const patchedBlock = timeoutBlock.replaceAll(workflowApplyLogPath, logFile);
        const sh = `
set -uo pipefail
set +e
ahead=1
deadline=0
export_deadline=9999999999
${patchedBlock}
`;
        const res = spawnSync('bash', ['-c', sh], {
          cwd: work,
          encoding: 'utf8',
          env: {
            ...cleanEnv(),
            NODE_PATH: join(work, 'node_modules'),
            GITHUB_OUTPUT: outFile,
            DATABASE_URL: 'postgres://user:pass@localhost:5432/postgres',
            MIGRATION_FILE: '20261211120000_sample_migration.sql',
            RECOVER_INDEX: '',
            RECOVER_OID: '',
            RECOVER_BEFORE: '',
            RECOVER_TRANSIENT_OID: '',
            RECOVER_SELECTOR_OID: '',
            FINAL_TABLE_PAGES: '',
            FINAL_TABLE_OPERATION: '',
            QUALIFY_RAKE_REPORT_HISTORY: 'false',
            MAINTENANCE_THAW_REPAIR: 'false',
            SERIAL_JOURNAL_INDEX: 'false',
            ...(opts.extraEnv ?? {}),
          },
        });
        return {
          status: res.status,
          stdout: res.stdout,
          stderr: res.stderr,
          output: readFileSync(outFile, 'utf8'),
          log: existsSync(logFile) ? readFileSync(logFile, 'utf8') : '',
        };
      }

      // Already recorded -> exit 0, code=0, applied_count=0
      const drained = runTimeoutBlock({
        dbRows: '[{ version: "20261211120000", name: "sample_migration" }]',
      });
      expect(drained.status, drained.stderr).toBe(0);
      expect(drained.output).toContain('code=0');
      expect(drained.output).toContain('applied_count=0');
      expect(drained.log).toContain('[apply] ALREADY-APPLIED (drained by earlier run)');

      // Recorded only by NAME, and that row is another file's own version
      // (20261217162721 vs 20261214041555) -> not this file's record: REFUSED.
      const foreign = runTimeoutBlock({
        dbRows: '[{ version: "20261201000000", name: "sample_migration" }]',
        files: ['20261201000000_sample_migration.sql', '20261211120000_sample_migration.sql'],
      });
      expect(foreign.status).toBe(1);
      expect(foreign.output).toContain('code=1');
      expect(foreign.log).toContain(
        '[apply] REFUSED: 1 earlier applier run(s) still active after 900s'
      );

      // Not recorded -> exit 1, code=1, REFUSED
      const unapplied = runTimeoutBlock({ dbRows: '[]' });
      expect(unapplied.status).toBe(1);
      expect(unapplied.output).toContain('code=1');
      expect(unapplied.log).toContain(
        '[apply] REFUSED: 1 earlier applier run(s) still active after 900s'
      );

      // DB read error -> fail-closed exit 1, code=1, REFUSED
      const dbErr = runTimeoutBlock({ dbRows: '[]', dbFail: true });
      expect(dbErr.status).toBe(1);
      expect(dbErr.output).toContain('code=1');
      expect(dbErr.log).toContain(
        '[apply] REFUSED: 1 earlier applier run(s) still active after 900s'
      );

      // Recovery flag set -> never skips as ALREADY-APPLIED even if version is recorded
      const recovery = runTimeoutBlock({
        dbRows: '[{ version: "20261211120000" }]',
        extraEnv: { FINAL_TABLE_PAGES: '100' },
      });
      expect(recovery.status).toBe(1);
      expect(recovery.output).toContain('code=1');
      expect(recovery.log).toContain(
        '[apply] REFUSED: 1 earlier applier run(s) still active after 900s'
      );
    });
  });

  describe('3. Auto-Deploy Hetzner appends freeze-drain summary to Issue #11599 SEALED comment', () => {
    const deployJob = DEPLOY_WF.jobs.deploy;
    const freezeStep = deployJob.steps.find((s: any) => s.id === 'freeze_drain_summary');
    const logJob = DEPLOY_WF.jobs['cutover-log'];
    const logStep = logJob.steps[0];

    it('wires freeze_drain_summary output from deploy to cutover-log and emits compact summary output', () => {
      expect(deployJob.outputs.freeze_drain_summary).toBe(
        "${{ steps.freeze_drain_summary.outputs.summary || '' }}"
      );
      expect(logStep.env.FREEZE_DRAIN_SUMMARY).toBe(
        '${{ needs.deploy.outputs.freeze_drain_summary }}'
      );
      expect(logStep.run).toContain('drain_suffix=" | Drain: ${FREEZE_DRAIN_SUMMARY}"');

      const work = makeTemp('freeze-drain-output-');
      const runKey = '123456-1';
      const summaryFile = join(work, 'summary.md');
      const outFile = join(work, 'output');
      writeFileSync(summaryFile, '');
      writeFileSync(outFile, '');
      const histJson = JSON.stringify({
        totalTablesTracked: 6,
        totalDrainSeconds: 80,
        timedOut: false,
        p50DrainSeconds: 15,
        p95DrainSeconds: 80,
        maxDrainSeconds: 80,
        remainingBlockers: 0,
      });
      writeFileSync(
        join(work, `engine-release-${runKey}.log`),
        `[engine-release-transaction] freezeDrainHistogram: ${histJson}\n`
      );

      const res = spawnSync('bash', ['-c', freezeStep.run], {
        cwd: work,
        encoding: 'utf8',
        env: {
          ...cleanEnv(),
          RUNNER_TEMP: work,
          RUN_KEY: runKey,
          GITHUB_STEP_SUMMARY: summaryFile,
          GITHUB_OUTPUT: outFile,
          HSSH: '',
        },
      });
      expect(res.status, res.stderr).toBe(0);
      expect(readFileSync(summaryFile, 'utf8')).toContain('Freeze-Drain Histogram');
      expect(readFileSync(outFile, 'utf8').trim()).toBe(
        'summary=p50=15s p95=80s max=80s (6 tables)'
      );
    });

    it('preserves post-cutover-receipt parsing when Result: SEALED carries the Drain suffix', () => {
      const sha = 'a'.repeat(40);
      const body = [
        'Cycle: 2026-12-11 22:00 CST',
        'Result: SEALED | Drain: p50=15s p95=80s max=80s (6 tables)',
        `Sealed SHA: \`${sha}\``,
        `Previous seal: \`${'b'.repeat(40)}\``,
        'Included PRs since previous seal: #13261',
        'Receiver: https://github.com/o/r/actions/runs/999111',
      ].join('\n');
      const parsed = findCutoverComment([{ id: 1, body }], 999111);
      expect(parsed).not.toBeNull();
      expect(parsed?.result).toBe('SEALED');
      expect(parsed?.sealedSha).toBe(sha);
    });
  });
});
