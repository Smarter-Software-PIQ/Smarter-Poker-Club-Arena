/**
 * LAW: AN APPLIER RUN WHOSE INSTALL HAS FINISHED NEVER HOLDS THE NEXT INSTALL
 * (2026-12-17).
 *
 * Apply Merged Migration installs one file at a time: a run waits until no
 * earlier run is ahead of it. After its SQL a run still owes a Backup wakeup or
 * a refusal report, and each is a job that needs a runner of its own. Those
 * jobs install nothing, but the whole run counted as ahead until they ended.
 *
 * After the 16:00 CST cycle runners were short. Run 50170034194 committed its
 * last file at 16:18:47 and then sat queued on its wakeup job. Run 50170165158
 * waited its whole 900 s behind it and was refused with nothing sent, and its
 * own refusal report queued in turn. 33 files stood behind jobs that send no
 * SQL, on an evening whose next cutover needed every one of them installed.
 *
 * This runs the workflow's own queue loop against a stand-in GitHub: only an
 * install that is still going holds the queue, and an answer that cannot be
 * read is never taken as "finished".
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const ROOT = resolve(__dirname, '..');
const workflow = parse(
  readFileSync(join(ROOT, '.github/workflows/apply-merged-migration.yml'), 'utf8')
);
const step = workflow.jobs.apply.steps.find((s: { id?: string }) => s.id === 'apply');

/** The loop's own decision: from the queue read to the Backup export check. */
function queueDecision(): string {
  const from = step.run.indexOf('earlier=$(gh api');
  const to = step.run.indexOf('exporting=0', from);
  expect(from).toBeGreaterThan(-1);
  expect(to).toBeGreaterThan(from);
  return step.run.slice(from, to) + '\necho "AHEAD=$ahead"\n';
}

type Job = { name: string; status: string };
type Run = { id: number; status: string; jobs: Job[] | 'unreadable'; ageSeconds?: number };

function ahead(runs: Run[]): { ahead: number; log: string } {
  const dir = mkdtempSync(join(tmpdir(), 'applier-queue-'));
  try {
    const now = Date.now();
    writeFileSync(
      join(dir, 'runs.json'),
      JSON.stringify({
        // GitHub lists the newest run first.
        workflow_runs: [...runs]
          .sort((a, b) => b.id - a.id)
          .map((r) => ({
            id: r.id,
            status: r.status,
            created_at: new Date(now - (r.ageSeconds ?? 60) * 1000).toISOString(),
          })),
      })
    );
    for (const r of runs)
      if (r.jobs !== 'unreadable')
        writeFileSync(
          join(dir, `jobs-${r.id}.json`),
          JSON.stringify({ total_count: r.jobs.length, jobs: r.jobs })
        );
    // gh api <path> --jq <filter>, answered from the files above.
    writeFileSync(
      join(dir, 'gh'),
      `#!/usr/bin/env bash
path="$2"; filter="$4"
case "$path" in
  */apply-merged-migration.yml/runs*) jq -r "$filter" "${dir}/runs.json" ;;
  */jobs*) id="\${path#*/actions/runs/}"; id="\${id%%/*}"
    [ -f "${dir}/jobs-$id.json" ] || exit 1
    jq -r "$filter" "${dir}/jobs-$id.json" ;;
  *) exit 1 ;;
esac
`
    );
    chmodSync(join(dir, 'gh'), 0o755);
    // The step runs on Ubuntu, where `date -d` reads a timestamp. macOS has no
    // such flag: every run then looked brand new and this law failed on a Mac.
    if (process.platform === 'darwin') {
      writeFileSync(
        join(dir, 'date'),
        `#!/usr/bin/env bash
[ "$1" = -d ] || exec /bin/date "$@"
exec node -p 'Math.floor(Date.parse(process.argv[1]) / 1000)' "$2"
`
      );
      chmodSync(join(dir, 'date'), 0o755);
    }
    writeFileSync(join(dir, 'decide.sh'), 'set -uo pipefail\n' + queueDecision());
    const out = spawnSync('bash', [join(dir, 'decide.sh')], {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${dir}:${process.env.PATH}`,
        GITHUB_REPOSITORY: 'o/r',
        GITHUB_RUN_ID: '100',
        GITHUB_OUTPUT: join(dir, 'out'),
      },
    });
    const match = /AHEAD=(\d+)/.exec(out.stdout);
    if (!match) throw new Error(`no decision: ${out.stdout}\n${out.stderr}`);
    return { ahead: Number(match[1]), log: out.stdout };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const install = (status: string): Job => ({ name: 'Apply 20261217164610_x.sql', status });
const wakeup: Job = {
  name: 'Wake Backup As The Estate App After Migration Install',
  status: 'queued',
};
const report: Job = { name: 'Report a refused install', status: 'queued' };

describe('a finished install is not ahead', () => {
  it('run 50170034194: the install is done and only the wakeup job waits for a runner', () => {
    const got = ahead([{ id: 1, status: 'queued', jobs: [install('completed'), wakeup] }]);
    expect(got.ahead).toBe(0);
    expect(got.log).toContain('run 1 has finished its install');
  });

  it('a refused run whose report is still queued does not refuse the file behind it', () => {
    expect(
      ahead([
        { id: 1, status: 'queued', jobs: [install('completed'), wakeup] },
        { id: 2, status: 'queued', jobs: [install('completed'), report] },
      ]).ahead
    ).toBe(0);
  });

  it('one install at a time still holds: a run still installing, or not yet started, is ahead', () => {
    expect(ahead([{ id: 1, status: 'in_progress', jobs: [install('in_progress')] }]).ahead).toBe(1);
    expect(ahead([{ id: 1, status: 'queued', jobs: [install('queued')] }]).ahead).toBe(1);
    expect(
      ahead([
        { id: 1, status: 'queued', jobs: [install('completed'), wakeup] },
        { id: 2, status: 'in_progress', jobs: [install('in_progress')] },
        { id: 3, status: 'queued', jobs: [install('queued')] },
      ]).ahead
    ).toBe(2);
  });

  it('what cannot be read is never finished', () => {
    expect(ahead([{ id: 1, status: 'in_progress', jobs: 'unreadable' }]).ahead).toBe(1);
    expect(ahead([{ id: 1, status: 'in_progress', jobs: [wakeup] }]).ahead).toBe(1);
    expect(ahead([{ id: 1, status: 'queued', jobs: [], ageSeconds: 60 }]).ahead).toBe(1);
  });

  it('a run GitHub never started is still skipped, and a later run is never ahead', () => {
    expect(ahead([{ id: 1, status: 'queued', jobs: [], ageSeconds: 3600 }]).ahead).toBe(0);
    expect(ahead([{ id: 101, status: 'in_progress', jobs: [install('in_progress')] }]).ahead).toBe(
      0
    );
  });

  it('the install job keeps the name the queue reads', () => {
    expect(workflow.jobs.apply.name).toMatch(/^Apply /);
    for (const [key, job] of Object.entries(workflow.jobs) as [string, { name?: string }][])
      if (key !== 'apply') expect(job.name ?? key).not.toMatch(/^Apply /);
  });
});
