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
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';

const backup = parse(
  readFileSync(resolve(__dirname, '..', '.github/workflows/backup-engine.yml'), 'utf8')
);
const plan = backup.jobs.plan.steps.find((s: any) => s.id === 'plan');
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

function runPlanEndToEnd(
  env: Record<string, string>,
  opts: {
    mainHead?: string;
    runs: RunRecord[] | string;
    rel: string;
  }
): { status: number; sha: string; refresh: string; stdout: string; stderr: string } {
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
    writeFileSync(
      fakeGh,
      `#!/usr/bin/env bash
set -euo pipefail
if [ "$1" = "api" ]; then shift; fi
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
  *engine-release-prequalification.yml/runs*) payload='${runsJson}' ;;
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
    const refresh = /^refresh=(.*)$/m.exec(output)?.[1] ?? '';
    return { status: r.status ?? 1, sha, refresh, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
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
gh_api_retry() {
  local ep="$1"; shift
  local jq_expr=""
  while [ "$#" -gt 0 ]; do
    if [ "$1" = "--jq" ]; then jq_expr="$2"; shift 2; else shift; fi
  done
  local payload=""
  case "$ep" in
    *engine-release-prequalification.yml/runs*) payload='${runsPayload}' ;;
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
  it('the block sits right after schedule main-HEAD resolution, never calls git ls-remote, and scans per_page=10', () => {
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
      'engine-release-prequalification.yml/runs?branch=main&event=push&per_page=10'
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

  it('full plan step end-to-end: EVENT=schedule resolves main via gh API, outputs prequalified PQ without clobbering, and never invokes git ls-remote', () => {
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
    expect(res.refresh).toBe('auto');
    expect(res.stdout).toContain(`PREQUALIFIED TARGET: ${PQ} (ancestor of ${MAIN_HEAD})`);
    expect(res.stderr).not.toContain('UNEXPECTED_GIT');
  });

  it('full plan step end-to-end: skips failed/cancelled/timed_out/startup_failure prequalification runs and selects the newest eligible passing or active run', () => {
    const skippedFailed = runPlanEndToEnd(
      { EVENT: 'schedule' },
      {
        mainHead: MAIN_HEAD,
        runs: [
          { head_sha: FAILED_PQ, status: 'completed', conclusion: 'failure' },
          { head_sha: 'c'.repeat(40), status: 'completed', conclusion: 'cancelled' },
          { head_sha: '1'.repeat(40), status: 'completed', conclusion: 'timed_out' },
          { head_sha: '2'.repeat(40), status: 'completed', conclusion: 'startup_failure' },
          { head_sha: PQ, status: 'completed', conclusion: 'success' },
        ],
        rel: 'ahead',
      }
    );
    expect(skippedFailed.status, skippedFailed.stderr).toBe(0);
    expect(skippedFailed.sha).toBe(PQ);

    // Active (in_progress, conclusion: null) run is accepted when newer than older completed runs.
    const activeNewest = runPlanEndToEnd(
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
    expect(activeNewest.status, activeNewest.stderr).toBe(0);
    expect(activeNewest.sha).toBe(ACTIVE_PQ);

    // All recent prequalification runs failed -> keeps resolved main HEAD rather than selecting a failed SHA.
    const allFailed = runPlanEndToEnd(
      { EVENT: 'schedule' },
      {
        mainHead: MAIN_HEAD,
        runs: [{ head_sha: FAILED_PQ, status: 'completed', conclusion: 'failure' }],
        rel: 'ahead',
      }
    );
    expect(allFailed.status, allFailed.stderr).toBe(0);
    expect(allFailed.sha).toBe(MAIN_HEAD);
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
