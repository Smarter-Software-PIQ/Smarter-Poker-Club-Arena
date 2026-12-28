/**
 * LAW: A MIGRATION INSTALL WAITS OUT THE HOURLY BREAK (2026-12-28).
 *
 * WHY IT BROKE: the dispatcher sends at a minute the applier admits, but the
 * applier then waits for a machine. On 2026-12-28 a file sent at :46 UTC got one
 * at :56, was refused, and nobody owned sending it again. This runs the queue
 * loop itself with a stopped clock.
 */
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';

const workflow = parse(
  readFileSync(resolve(__dirname, '../.github/workflows/apply-merged-migration.yml'), 'utf8')
) as Record<string, any>;
const run: string = workflow.jobs.apply.steps.find((s: any) => s.id === 'apply').run;
const loop = run.slice(
  run.indexOf('deadline=$(( $(date +%s) + 900 ))'),
  run.indexOf('# REFRESH DEFAULT BRANCH AFTER THE QUEUE WAIT')
);

/** Runs the real loop. Each sleep moves the clock; `exporting` answers the Backup question. */
const play = (startMinute: number, exporting = '0') =>
  spawnSync(
    'bash',
    [
      '-c',
      `now=$(( ${startMinute} * 60 + 3600 * 5 )); slept=0
date() { case "$*" in "+%s") echo "$now";; "-u +%M") printf '%02d\\n' $(( now / 60 % 60 ));; *) echo 0;; esac; }
sleep() { now=$(( now + $1 )); slept=$(( slept + $1 )); }
gh() { :; }
node() { echo ${exporting}; }
GITHUB_REPOSITORY=x/y; GITHUB_RUN_ID=1; GITHUB_OUTPUT=/dev/null
${loop}
echo "OUT minute=$(date -u +%M) slept=$slept"`,
    ],
    { encoding: 'utf8', timeout: 60_000 }
  );

describe('the head of the queue holds its place through the break', () => {
  it('outside the break it does not wait at all', () => {
    for (const minute of [4, 30, 49])
      expect(play(minute).stdout).toContain(
        `OUT minute=${String(minute).padStart(2, '0')} slept=0`
      );
  });

  it('inside the break it leaves at :04 and is never refused', () => {
    for (const minute of [50, 56, 59, 0, 3]) {
      const { status, stdout } = play(minute);
      expect(status, stdout).toBe(0);
      expect(stdout).not.toContain('REFUSED');
      expect(stdout).toMatch(/OUT minute=04 slept=\d+/);
    }
  });

  it('a Backup export that outlasts its own budget is still refused', () => {
    const { status, stdout } = play(56, '1');
    expect(status).toBe(1);
    expect(stdout).toContain('REFUSED: a Backup export of production is still running');
  });

  it('the job has room for a whole export and a whole break', () => {
    expect(workflow.jobs.apply['timeout-minutes']).toContain('|| 50 }}');
  });
});
