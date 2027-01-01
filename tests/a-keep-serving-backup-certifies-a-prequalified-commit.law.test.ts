/**
 * LAW (2026-12-10): a keep-serving Backup certifies a commit that has its own
 * Engine release prequalification.
 *
 * The 04:00 CST cycle on 2026-12-10 kept serving. Stage's keep-serving run
 * 48499387903 certified main's head a278290de75c, a docs-only commit. Engine
 * release prequalification runs only on pushes that touch engine paths, so
 * that head never had one, and select-daily-engine.py deferred the passing
 * certificate ("prequalification unavailable (no exact qualification)").
 *
 * The plan step now retargets a Stage or wakeup dispatch that names no sha to
 * the newest main commit prequalification ran on for a push, when it is an
 * ancestor of the run's commit. These cases run the plan step's own block with
 * the GitHub API replaced by a local function.
 *
 * WIDENED THE SAME DAY (2026-12-10): the same trap was open on every other run
 * that names no commit. Scheduled run 48643911380 (2:47 PM CST) spent the one
 * Backup host certifying f33e8287391a, a commit that changed .graphifyignore
 * and a changelog and so had no prequalification, 43 minutes before the
 * 3:30 PM cutoff. Every run that names no commit (schedule, a manual dispatch,
 * Stage, a wakeup) now takes the prequalified target. Only a person naming a
 * sha, a push run (its own commit is the one prequalification ran on) and the
 * post-seal run (the next step chose its target already) keep theirs. A push
 * can only start a Backup on a path that also starts prequalification.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');
const backup = parse(readFileSync(resolve(ROOT, '.github/workflows/backup-engine.yml'), 'utf8'));
const plan = backup.jobs.plan.steps.find((s: any) => s.id === 'plan');
const lateRetargetStep = backup.jobs.refresh.steps.find((s: any) => s.id === 'late_retarget');
const dueStep = backup.jobs.refresh.steps.find((s: any) => s.id === 'due');
const script: string = String(plan?.run ?? '');
const START = '# >>> keep-serving target is prequalified (2026-12-10)';
const END = '# <<< keep-serving target is prequalified';
const block = script.slice(script.indexOf(START), script.indexOf(END) + END.length);

const HEAD = 'a'.repeat(40);
const MAIN_HEAD = 'd'.repeat(40);
const PQ = 'b'.repeat(40);
const FAILED_PQ = 'e'.repeat(40);
const ACTIVE_PQ = 'f'.repeat(40);

type RunRecord = {
  head_sha: string;
  status?: string;
  conclusion: string | null;
};

/**
 * GitHub's own answer to a runs query: status=success filters on the server and
 * per_page cuts the page. Applied to every fake answer, so a block that reads a
 * page of runs and searches it is judged exactly as GitHub would answer it
 * (2026-12-26: per_page=10 over ten running runs answered NONE).
 */
const GITHUB_RUNS_FILTER = `github_runs() {
  local ep="$1" body="$2" n
  case "$ep" in *status=success*) body=$(printf '%s' "$body" | jq -c '{workflow_runs: [.workflow_runs[]? | select(.status == "completed" and .conclusion == "success")]}' 2>/dev/null || printf '%s' "$body") ;; esac
  n=$(printf '%s' "$ep" | sed -n 's/.*per_page=\\([0-9]*\\).*/\\1/p')
  [ -n "$n" ] && body=$(printf '%s' "$body" | jq -c --argjson n "$n" '{workflow_runs: (.workflow_runs[:$n])}' 2>/dev/null || printf '%s' "$body")
  printf '%s' "$body"
}`;

function runPlanEndToEnd(
  env: Record<string, string>,
  opts: {
    mainHead?: string;
    runs: RunRecord[] | string;
    rel: string;
    headToPqRel?: string;
  }
): {
  status: number;
  sha: string;
  controlSha: string;
  refresh: string;
  stdout: string;
  stderr: string;
} {
  const dir = mkdtempSync(join(tmpdir(), 'backup-plan-e2e-'));
  try {
    const outFile = join(dir, 'github_output');
    const sumFile = join(dir, 'github_summary');
    const binDir = join(dir, 'bin');
    writeFileSync(outFile, '');
    writeFileSync(sumFile, '');
    const runsJson =
      typeof opts.runs === 'string' ? opts.runs : JSON.stringify({ workflow_runs: opts.runs });
    const fakeGh = join(binDir, 'gh');
    const fakeGit = join(binDir, 'git');
    spawnSync('mkdir', ['-p', binDir]);
    const headToPqRel = opts.headToPqRel ?? opts.rel;
    writeFileSync(
      fakeGh,
      `#!/usr/bin/env bash
set -euo pipefail
if [ "$1" = "api" ]; then shift; fi
${GITHUB_RUNS_FILTER}
jq_expr=""
endpoint=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --jq) jq_expr="$2"; shift 2 ;;
    -H|-f|-F) shift 2 ;;
    *) [ -z "$endpoint" ] && endpoint="$1"; shift ;;
  esac
done
payload=""
case "$endpoint" in
  *commits/main) payload='{"sha":"${opts.mainHead ?? MAIN_HEAD}"}' ;;
  *engine-release-prequalification.yml/runs*) payload=$(github_runs "$endpoint" '${runsJson}') ;;
  *compare/${HEAD}...*) payload='{"status":"${headToPqRel}"}' ;;
  *compare/*) payload='{"status":"${opts.rel}"}' ;;
  *contents/scripts/ci/backup-freeze-baseline.py*) exit 1 ;;
  *) payload='{}' ;;
esac
if [ -n "$jq_expr" ]; then
  printf '%s' "$payload" | jq -r "$jq_expr"
else
  printf '%s' "$payload"
fi
`
    );
    writeFileSync(
      fakeGit,
      `#!/usr/bin/env bash
echo "UNEXPECTED_GIT:$*" >&2
exit 99
`
    );
    chmodSync(fakeGh, 0o755);
    chmodSync(fakeGit, 0o755);

    const r = spawnSync('bash', ['-c', script], {
      cwd: dir,
      env: {
        PATH: `${binDir}:${process.env.PATH ?? ''}`,
        GITHUB_REPOSITORY: 'o/r',
        GITHUB_SHA: HEAD,
        GITHUB_OUTPUT: outFile,
        GITHUB_STEP_SUMMARY: sumFile,
        GH_RETRY_SLEEP: '0',
        INPUT_SHA: '',
        INPUT_REFRESH: '',
        INPUT_AFTER_CYCLE: '',
        INPUT_WAKEUP_REASON: '',
        SEALED_SHA: '',
        NEXT_SHA: '',
        NEXT_FREEZE_BASELINE: '',
        RUN_ID: '12345',
        ...env,
      },
      encoding: 'utf8',
    });
    const output = readFileSync(outFile, 'utf8');
    const sha = /^sha=(.*)$/m.exec(output)?.[1] ?? '';
    const controlSha = /^control_sha=(.*)$/m.exec(output)?.[1] ?? '';
    const refresh = /^refresh=(.*)$/m.exec(output)?.[1] ?? '';
    return {
      status: r.status ?? 1,
      sha,
      controlSha,
      refresh,
      stdout: r.stdout ?? '',
      stderr: r.stderr ?? '',
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function runBlock(
  env: Record<string, string>,
  answers: { pq: string | RunRecord[]; rel: string }
): string {
  const runsPayload =
    typeof answers.pq === 'string'
      ? JSON.stringify({
          workflow_runs: answers.pq
            ? [{ head_sha: answers.pq, status: 'completed', conclusion: 'success' }]
            : [],
        })
      : JSON.stringify({ workflow_runs: answers.pq });
  const sh = `
set -euo pipefail
${GITHUB_RUNS_FILTER}
gh_api_retry() {
  local ep="$1"; shift
  local jq_expr=""
  while [ "$#" -gt 0 ]; do
    if [ "$1" = "--jq" ]; then jq_expr="$2"; shift 2; else shift; fi
  done
  local payload=""
  case "$ep" in
    *engine-release-prequalification.yml/runs*) payload=$(github_runs "$ep" '${runsPayload}') ;;
    *compare/*) payload='{"status":"${answers.rel}"}' ;;
    *) return 1 ;;
  esac
  if [ -n "$jq_expr" ]; then
    printf '%s' "$payload" | jq -r "$jq_expr"
  else
    printf '%s' "$payload"
  fi
}
sha="\${INPUT_SHA:-$GITHUB_SHA}"
${block}
echo "TARGET=$sha"
`;
  const r = spawnSync('bash', ['-c', sh], {
    env: { PATH: process.env.PATH ?? '', GITHUB_REPOSITORY: 'o/r', GITHUB_SHA: HEAD, ...env },
    encoding: 'utf8',
  });
  expect(r.status, r.stderr).toBe(0);
  return /TARGET=(\S+)/.exec(r.stdout)![1];
}

describe('LAW: a keep-serving Backup certifies a prequalified commit', () => {
  it('the block sits right after schedule main-HEAD resolution, never calls git ls-remote, and asks GitHub for the newest success', () => {
    expect(block.length).toBeGreaterThan(START.length + END.length);
    expect(script.indexOf('sha="${INPUT_SHA:-$GITHUB_SHA}"')).toBeLessThan(script.indexOf(START));
    expect(script.indexOf('repos/$GITHUB_REPOSITORY/commits/main')).toBeGreaterThan(
      script.indexOf('sha="${INPUT_SHA:-$GITHUB_SHA}"')
    );
    expect(script.indexOf('repos/$GITHUB_REPOSITORY/commits/main')).toBeLessThan(
      script.indexOf(START)
    );
    expect(script).not.toContain('git ls-remote');
    expect(plan.env.INPUT_AFTER_CYCLE).toBe('${{ github.event.inputs.after_cycle }}');
    expect(plan.env.INPUT_WAKEUP_REASON).toBe('${{ github.event.inputs.wakeup_reason }}');
    expect(block).toContain(
      'engine-release-prequalification.yml/runs?branch=main&event=push&status=success&per_page=1'
    );
  });

  it('a keep-serving dispatch whose head has no prequalification certifies the newest prequalified ancestor', () => {
    const env = { EVENT: 'workflow_dispatch', INPUT_SHA: '', INPUT_AFTER_CYCLE: '2026-12-10T01' };
    expect(runBlock(env, { pq: PQ, rel: 'ahead' })).toBe(PQ);
    expect(
      runBlock(
        { ...env, INPUT_AFTER_CYCLE: '', INPUT_WAKEUP_REASON: 'no-owner' },
        { pq: PQ, rel: 'ahead' }
      )
    ).toBe(PQ);
  });

  it('ten or more running runs in front of an older success still find it (2026-12-25 04:00, run 51770172847)', () => {
    const running = Array.from({ length: 12 }, (_, i) => ({
      head_sha: (i + 10).toString(16).repeat(40).slice(0, 40),
      status: 'in_progress',
      conclusion: null,
    }));
    const env = { EVENT: 'workflow_dispatch', INPUT_SHA: '', INPUT_AFTER_CYCLE: '2026-12-25T04' };
    expect(
      runBlock(env, {
        pq: [
          ...running,
          { head_sha: PQ, status: 'completed', conclusion: 'success' },
        ] as RunRecord[],
        rel: 'ahead',
      })
    ).toBe(PQ);
    const e2e = runPlanEndToEnd(
      { EVENT: 'schedule' },
      {
        mainHead: MAIN_HEAD,
        runs: [
          ...running,
          { head_sha: PQ, status: 'completed', conclusion: 'success' },
        ] as RunRecord[],
        rel: 'ahead',
      }
    );
    expect(e2e.status, e2e.stderr).toBe(0);
    expect(e2e.sha).toBe(PQ);
    expect(e2e.stdout).not.toContain(
      'DEFERRED: no passing Engine release prequalification run on main'
    );
  });

  it('a head that is itself prequalified, a non-ancestor, or an unreadable answer keeps main', () => {
    const env = { EVENT: 'workflow_dispatch', INPUT_SHA: '', INPUT_AFTER_CYCLE: '2026-12-10T01' };
    expect(runBlock(env, { pq: HEAD, rel: 'ahead' })).toBe(HEAD);
    expect(runBlock(env, { pq: PQ, rel: 'diverged' })).toBe(HEAD);
    expect(runBlock(env, { pq: PQ, rel: 'unreadable' })).toBe(HEAD);
    expect(runBlock(env, { pq: '', rel: 'ahead' })).toBe(HEAD);
  });

  it('every run that names no commit takes the prequalified target: schedule and a manual dispatch too', () => {
    expect(runBlock({ EVENT: 'schedule', INPUT_SHA: '' }, { pq: PQ, rel: 'ahead' })).toBe(PQ);
    expect(runBlock({ EVENT: 'workflow_dispatch', INPUT_SHA: '' }, { pq: PQ, rel: 'ahead' })).toBe(
      PQ
    );
    expect(runBlock({ EVENT: 'schedule', INPUT_SHA: '' }, { pq: PQ, rel: 'diverged' })).toBe(HEAD);
    expect(runBlock({ EVENT: 'schedule', INPUT_SHA: '' }, { pq: '', rel: 'ahead' })).toBe(HEAD);
  });

  it('full plan step end-to-end: EVENT=schedule resolves main via gh API, syncs control_sha, outputs prequalified PQ without clobbering, and never invokes git ls-remote', () => {
    const res = runPlanEndToEnd(
      { EVENT: 'schedule' },
      {
        mainHead: MAIN_HEAD,
        runs: [{ head_sha: PQ, status: 'completed', conclusion: 'success' }],
        rel: 'ahead',
      }
    );
    expect(res.status, res.stderr).toBe(0);
    expect(res.sha).toBe(PQ);
    expect(res.controlSha).toBe(PQ);
    expect(res.refresh).toBe('auto');
    expect(res.stdout).toContain(`PREQUALIFIED TARGET: ${PQ} (ancestor of ${MAIN_HEAD})`);
    expect(res.stderr).not.toContain('UNEXPECTED_GIT');

    // When main_sha itself is prequalified, control_sha is synced to main_sha (never stale cron GITHUB_SHA).
    const mainIsPq = runPlanEndToEnd(
      { EVENT: 'schedule' },
      {
        mainHead: MAIN_HEAD,
        runs: [{ head_sha: MAIN_HEAD, status: 'completed', conclusion: 'success' }],
        rel: 'ahead',
      }
    );
    expect(mainIsPq.status, mainIsPq.stderr).toBe(0);
    expect(mainIsPq.sha).toBe(MAIN_HEAD);
    expect(mainIsPq.controlSha).toBe(MAIN_HEAD);

    // When PQ sits behind cron GITHUB_SHA, control_sha stays at producer (empty -> fallback github.sha) so provenance holds.
    const pqBehindCronHead = runPlanEndToEnd(
      { EVENT: 'schedule' },
      {
        mainHead: MAIN_HEAD,
        runs: [{ head_sha: PQ, status: 'completed', conclusion: 'success' }],
        rel: 'ahead',
        headToPqRel: 'behind',
      }
    );
    expect(pqBehindCronHead.status, pqBehindCronHead.stderr).toBe(0);
    expect(pqBehindCronHead.sha).toBe(PQ);
    expect(pqBehindCronHead.controlSha).toBe('');
  });

  it('full plan step end-to-end: accepts strictly conclusion == "success", rejects null/skipped/stale/neutral/action_required, and defers cleanly when no passing prequalification exists', () => {
    const skippedNonSuccess = runPlanEndToEnd(
      { EVENT: 'schedule' },
      {
        mainHead: MAIN_HEAD,
        runs: [
          { head_sha: FAILED_PQ, status: 'completed', conclusion: 'failure' },
          { head_sha: 'c'.repeat(40), status: 'completed', conclusion: 'cancelled' },
          { head_sha: '1'.repeat(40), status: 'completed', conclusion: 'timed_out' },
          { head_sha: '2'.repeat(40), status: 'completed', conclusion: 'startup_failure' },
          { head_sha: '3'.repeat(40), status: 'completed', conclusion: 'skipped' },
          { head_sha: '4'.repeat(40), status: 'completed', conclusion: 'stale' },
          { head_sha: '5'.repeat(40), status: 'completed', conclusion: 'neutral' },
          { head_sha: '6'.repeat(40), status: 'completed', conclusion: 'action_required' },
          { head_sha: ACTIVE_PQ, status: 'in_progress', conclusion: null },
          { head_sha: PQ, status: 'completed', conclusion: 'success' },
        ],
        rel: 'ahead',
      }
    );
    expect(skippedNonSuccess.status, skippedNonSuccess.stderr).toBe(0);
    expect(skippedNonSuccess.sha).toBe(PQ);

    // In-progress (conclusion: null) run is rejected in favor of an older completed success.
    const activeRejected = runPlanEndToEnd(
      { EVENT: 'workflow_dispatch' },
      {
        runs: [
          { head_sha: FAILED_PQ, status: 'completed', conclusion: 'failure' },
          { head_sha: ACTIVE_PQ, status: 'in_progress', conclusion: null },
          { head_sha: PQ, status: 'completed', conclusion: 'success' },
        ],
        rel: 'ahead',
      }
    );
    expect(activeRejected.status, activeRejected.stderr).toBe(0);
    expect(activeRejected.sha).toBe(PQ);

    // When all recent prequalification runs are non-success (failure/skipped/stale/null), plan defers cleanly instead of falling through to unverified main_sha.
    for (const badRun of [
      { head_sha: FAILED_PQ, status: 'completed', conclusion: 'failure' },
      { head_sha: '3'.repeat(40), status: 'completed', conclusion: 'skipped' },
      { head_sha: '4'.repeat(40), status: 'completed', conclusion: 'stale' },
      { head_sha: '5'.repeat(40), status: 'completed', conclusion: 'neutral' },
      { head_sha: '6'.repeat(40), status: 'completed', conclusion: 'action_required' },
      { head_sha: ACTIVE_PQ, status: 'in_progress', conclusion: null },
    ]) {
      const deferred = runPlanEndToEnd(
        { EVENT: 'schedule' },
        {
          mainHead: MAIN_HEAD,
          runs: [badRun],
          rel: 'ahead',
        }
      );
      expect(deferred.status, deferred.stderr).toBe(0);
      expect(deferred.sha).toBe('');
      expect(deferred.refresh).toBe('');
      expect(deferred.stdout).toContain(
        'DEFERRED: no passing Engine release prequalification run on main'
      );
    }
  });

  it('refresh/late_retarget on EVENT=schedule keeps prequalified PQ when main head prequalification is absent or pending, and retargets only when passed', () => {
    expect(lateRetargetStep.env.EVENT).toBe('${{ github.event_name }}');
    const dir = mkdtempSync(join(tmpdir(), 'backup-late-retarget-sched-'));
    try {
      const repo = join(dir, 'repo');
      mkdirSync(repo, { recursive: true });
      const git = (args: string[], cwd = repo) => {
        const r = spawnSync('git', args, {
          cwd,
          encoding: 'utf8',
          env: {
            ...process.env,
            GIT_AUTHOR_NAME: 'test',
            GIT_AUTHOR_EMAIL: 't@example.com',
            GIT_COMMITTER_NAME: 'test',
            GIT_COMMITTER_EMAIL: 't@example.com',
          },
        });
        expect(r.status, r.stderr).toBe(0);
        return r.stdout.trim();
      };
      git(['init', '-b', 'main']);
      mkdirSync(join(repo, 'server'), { recursive: true });
      mkdirSync(join(repo, '.github/workflows'), { recursive: true });
      writeFileSync(join(repo, 'server/a.ts'), 'export const v = 1;\n');
      writeFileSync(join(repo, '.github/workflows/backup-engine.yml'), 'name: test\n');
      git(['add', '.']);
      git(['commit', '-m', 'base']);
      const pqSha = git(['rev-parse', 'HEAD']);
      writeFileSync(join(repo, 'server/a.ts'), 'export const v = 2;\n');
      git(['add', '.']);
      git(['commit', '-m', 'newer unprequalified']);
      const headSha = git(['rev-parse', 'HEAD']);
      git(['update-ref', 'refs/remotes/origin/main', headSha]);
      git(['checkout', '--quiet', pqSha]);

      const runCase = (prequalState: 'absent' | 'pending' | 'passed') => {
        git(['checkout', '--force', '--quiet', pqSha]);
        const outFile = join(dir, `out-${prequalState}`);
        const sumFile = join(dir, `sum-${prequalState}`);
        const binDir = join(dir, `bin-${prequalState}`);
        mkdirSync(binDir, { recursive: true });
        writeFileSync(outFile, '');
        writeFileSync(sumFile, '');
        writeFileSync(
          join(binDir, 'gh'),
          `#!/usr/bin/env bash
set -euo pipefail
if [ "$1" = api ]; then shift; fi
jq_expr=""
endpoint=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --jq) jq_expr="$2"; shift 2 ;;
    -H|-f|-F) shift 2 ;;
    *) [ -z "$endpoint" ] && endpoint="$1"; shift ;;
  esac
done
case "$endpoint" in
  *contents/scripts/ci/backup-candidate-priority.py*) exit 1 ;;
  *commits\\?sha=main*path=server*) payload='[{"sha":"${headSha}"}]' ;;
  *commits/${headSha}/statuses*) payload='[]' ;;
  *) payload='{}' ;;
esac
if [ -n "$jq_expr" ]; then printf '%s' "$payload" | jq -r "$jq_expr"; else printf '%s' "$payload"; fi
`,
          { mode: 0o755 }
        );
        const harness = `
git() {
  if [ "\${1:-}" = fetch ]; then return 0; fi
  command git "$@"
}
python3() {
  if [ "\${1:-}" = -B ] && [ "\${2:-}" = scripts/release/step-down-past-held-migration.py ]; then
    echo "prequal=${prequalState}"
    return 0
  fi
  if [ "\${1:-}" = -B ] && [ "\${2:-}" = -c ]; then
    return 1
  fi
  command python3 "$@"
}
`;
        const r = spawnSync('bash', ['-c', harness + String(lateRetargetStep.run)], {
          cwd: repo,
          encoding: 'utf8',
          env: {
            PATH: `${binDir}:${process.env.PATH ?? ''}`,
            GITHUB_REPOSITORY: 'o/r',
            GITHUB_SHA: pqSha,
            GITHUB_OUTPUT: outFile,
            GITHUB_STEP_SUMMARY: sumFile,
            STATUS_CONTEXT: 'backup-engine/certified',
            EVENT: 'schedule',
            SHA: pqSha,
            CONTROL_SHA: pqSha,
            PLAN_PRIORITY: 'none',
          },
        });
        const out = readFileSync(outFile, 'utf8');
        return {
          status: r.status ?? 1,
          stdout: r.stdout ?? '',
          stderr: r.stderr ?? '',
          sha: /^sha=(.*)$/m.exec(out)?.[1] ?? '',
          retargeted: /^retargeted=(.*)$/m.exec(out)?.[1] ?? '',
        };
      };

      const absent = runCase('absent');
      expect(absent.status, absent.stderr).toBe(0);
      expect(absent.sha).toBe(pqSha);
      expect(absent.retargeted).toBe('0');
      expect(absent.stdout).toContain('SKIPPED RETARGET: schedule run requires passing');

      const pending = runCase('pending');
      expect(pending.status, pending.stderr).toBe(0);
      expect(pending.sha).toBe(pqSha);
      expect(pending.retargeted).toBe('0');
      expect(pending.stdout).toContain('SKIPPED RETARGET: schedule run requires passing');

      const passed = runCase('passed');
      expect(passed.status, passed.stderr).toBe(0);
      expect(passed.sha).toBe(headSha);
      expect(passed.retargeted).toBe('1');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refresh/due checks prequalification on EVENT=schedule and defers cleanly when target failed prequalification', () => {
    const dir = mkdtempSync(join(tmpdir(), 'backup-due-sched-prequal-'));
    try {
      const outFile = join(dir, 'out');
      const sumFile = join(dir, 'sum');
      const callsFile = join(dir, 'calls');
      writeFileSync(outFile, '');
      writeFileSync(sumFile, '');
      writeFileSync(callsFile, '');
      const failedSha = '9'.repeat(40);
      const harness = `
sha256sum() { echo "0000000000000000000000000000000000000000000000000000000000000000  $1"; }
ssh() {
  case "$*" in
    *"python3 - '"*) cat > /dev/null; echo "LEASE_RELEASED" >> "$CALLS" ;;
    *"restoredAt"*) echo "2026-12-12T10:00:00Z" ;;
    *"schemaEvidenceSha256"*) echo "" ;;
    *) echo "" ;;
  esac
}
date() { echo "2026-12-12"; }
python3() {
  if [ "\${1:-}" = -B ] && [ "\${2:-}" = server/scripts/engine-release-installed-migrations.py ]; then
    echo "due=false"
    echo "pending="
    echo "comparable=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    return 0
  fi
  if [ "\${1:-}" = -B ] && [ "\${2:-}" = scripts/release/step-down-past-held-migration.py ]; then
    for a in "$@"; do
      if [ "$a" = --check-prequal-only ]; then
        echo "prequal=failed"
        echo "run_id=77777"
        echo "conclusion=failure"
        return 0
      fi
    done
    echo "reason=no passing ancestor below"
    return 1
  fi
  command python3 "$@"
}
`;
      const r = spawnSync('bash', ['-c', harness + String(dueStep.run)], {
        cwd: dir,
        encoding: 'utf8',
        env: {
          PATH: process.env.PATH ?? '',
          HOME: dir,
          CALLS: callsFile,
          SSH_KEY: 'fixture-key',
          STANDBY_HOST: '192.0.2.1',
          STANDBY_HOST_KEY: '192.0.2.1 ssh-ed25519 AAAA',
          STATUS_CONTEXT: 'backup-engine/certified',
          DATABASE_URL: 'postgres://fixture',
          GITHUB_REPOSITORY: 'o/r',
          GITHUB_SHA: failedSha,
          GITHUB_OUTPUT: outFile,
          GITHUB_STEP_SUMMARY: sumFile,
          MODE: 'auto',
          EVENT: 'schedule',
          SHA: failedSha,
          CONTROL: failedSha,
          RUN_ID: '888',
          RUN_ATTEMPT: '1',
          FREEZE_BASELINE: '',
          PLAN_PRIORITY: 'none',
          POST_SEAL: '',
          SEALED_SHA: '',
          INPUT_SHA: '',
          AFTER_CYCLE: '',
          WAKEUP_REASON: '',
        },
      });
      const out = readFileSync(outFile, 'utf8');
      const calls = readFileSync(callsFile, 'utf8');
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toContain(`DEFERRED: ${failedSha} failed Engine release prequalification`);
      expect(out).toContain('deferred=1\n');
      expect(out).toContain('due=false\n');
      expect(calls).toContain('LEASE_RELEASED');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a person naming a sha, a push run and the post-seal run are never retargeted here', () => {
    expect(
      runBlock(
        { EVENT: 'workflow_dispatch', INPUT_SHA: 'c'.repeat(40), INPUT_AFTER_CYCLE: 'x' },
        { pq: PQ, rel: 'ahead' }
      )
    ).toBe('c'.repeat(40));
    expect(
      runBlock({ EVENT: 'push', INPUT_SHA: '', INPUT_AFTER_CYCLE: 'x' }, { pq: PQ, rel: 'ahead' })
    ).toBe(HEAD);
    expect(
      runBlock({ EVENT: 'repository_dispatch', INPUT_SHA: '' }, { pq: PQ, rel: 'ahead' })
    ).toBe(HEAD);
  });

  it('a push starts a Backup only on a path that also starts prequalification', () => {
    const prequal = parse(
      readFileSync(
        resolve(__dirname, '..', '.github/workflows/engine-release-prequalification.yml'),
        'utf8'
      )
    );
    const backupPaths: string[] = backup.on.push.paths;
    const prequalPaths = new Set<string>(prequal.on.push.paths);
    expect(backupPaths.length).toBeGreaterThan(5);
    expect(backupPaths.filter((path) => !prequalPaths.has(path))).toEqual([]);
    expect(backup.on.push.branches).toEqual(prequal.on.push.branches);
  });
});
