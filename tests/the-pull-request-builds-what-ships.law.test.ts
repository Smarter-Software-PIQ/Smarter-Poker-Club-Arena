/**
 * LAW: the pull request builds what ships (2026-11-27, release custody).
 *
 * After a merge, `engine-release-prequalification.yml` ("Compile and test the exact server tree") decides
 * whether a commit can ever be a cutover candidate. On 2026-11-27 four commits merged between 04:16 and
 * 05:07 Chicago passed the required `Server Engine` check, then failed prequalification with "heap out of
 * memory" in `npm run build`, a command the pull request never ran. Nothing was selectable at 06:30 and the
 * 07:00 cycle kept serving.
 *
 * Every command the prequalification's compile-and-test step runs (apart from installing) is therefore also
 * run by the required `Server Engine` job, from server/, with at least the same heap. A command added to the
 * prequalification without its pull-request twin fails here, so a commit cannot reach main untested by it.
 *
 * A twin that is present but disabled proves nothing (review of 2026-11-27): a step whose failure is
 * forgiven (`continue-on-error`) or which a condition other than the first shard can skip leaves the
 * required check green without the command having passed. Each twin, and the job, is refused both.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { allShards } from './helpers/ciShards';

const ROOT = join(__dirname, '..');
const read = (p: string) => parse(readFileSync(join(ROOT, p), 'utf8'));

type Step = {
  name?: string;
  run?: string;
  if?: string;
  env?: Record<string, string>;
  'working-directory'?: string;
  'continue-on-error'?: unknown;
};
type Job = {
  name?: string;
  steps: Step[];
  defaults?: { run?: { 'working-directory'?: string } };
  'continue-on-error'?: unknown;
};

const heap = (env?: Record<string, string>) =>
  Number(/--max-old-space-size=(\d+)/.exec(env?.NODE_OPTIONS ?? '')?.[1] ?? 0);

/**
 * Commands of a run script, with shell scaffolding dropped and the shard variable's name and the shard count made
 * neutral. The count decides which machine runs a test file, never whether it runs: each side deals every file to
 * exactly one of its own shards (tests/engine-tests-are-dealt-by-time.law.test.ts for pull requests,
 * tests/unit/serverShardsAreBalancedByMeasuredTime.test.ts for the release).
 */
function commands(run: string): string[] {
  return run
    .split('\n')
    .map((line) => line.replace(/#.*$/, '').trim())
    .filter((line) => line !== '' && !/^(set |\[\[|if |fi$|then$|else$)/.test(line))
    .map((line) => line.replace(/\$\{?(RELEASE_TEST_SHARD|SERVER_TEST_SHARD)\b\}?/g, '$SHARD'))
    .map((line) =>
      line.replace(/--shard="\$SHARD\/(?:\d+|\$SERVER_TEST_SHARDS)"/, '--shard="$SHARD/N"')
    );
}

const prequal = read('.github/workflows/engine-release-prequalification.yml').jobs.qualify as Job;
const qualifyStep = prequal.steps.find((s) => s.name === 'Compile and test the exact server tree')!;
const ci = read('.github/workflows/ci.yml');
const serverJob = Object.values(ci.jobs as Record<string, Job>).find((job) =>
  String(job.name ?? '').startsWith('Server Engine shard')
)!;

describe('the pull request builds what ships', () => {
  it('finds both steps', () => {
    expect(qualifyStep, 'prequalification compile step').toBeTruthy();
    expect(serverJob, 'Server Engine job').toBeTruthy();
    expect(serverJob.defaults?.run?.['working-directory']).toBe('server');
  });

  it('runs every prequalification command in the required Server Engine job, with at least its heap', () => {
    const wanted = commands(String(qualifyStep.run)).filter((c) => !/^npm ci\b/.test(c));
    expect(wanted).toContain('npm run build');
    const prequalHeap = heap(qualifyStep.env);
    expect(prequalHeap).toBeGreaterThan(0);
    for (const command of wanted) {
      const twin = serverJob.steps.find(
        (step) =>
          typeof step.run === 'string' &&
          (step['working-directory'] ?? 'server') === 'server' &&
          commands(step.run).includes(command)
      );
      expect(twin, `Server Engine does not run: ${command}`).toBeTruthy();
      if (command === 'npm run build') expect(heap(twin!.env)).toBeGreaterThanOrEqual(prequalHeap);
    }
  });

  it('no twin is disabled: its failure is never forgiven and only the balanced shard may be its condition', () => {
    expect(serverJob['continue-on-error'], 'Server Engine job forgives failures').toBeUndefined();
    const wanted = commands(String(qualifyStep.run)).filter((c) => !/^npm ci\b/.test(c));
    for (const command of wanted) {
      const twins = serverJob.steps.filter(
        (step) =>
          typeof step.run === 'string' &&
          (step['working-directory'] ?? 'server') === 'server' &&
          commands(step.run).includes(command)
      );
      expect(twins.length, `Server Engine does not run: ${command}`).toBeGreaterThan(0);
      for (const twin of twins) {
        expect(
          twin['continue-on-error'],
          `${twin.name} forgives a failure of: ${command}`
        ).toBeUndefined();
        if (twin.if !== undefined)
          expect(twin.if, `${twin.name} can be skipped: ${command}`).toBe('matrix.shard == 2');
      }
    }
    const build = serverJob.steps.find((s) =>
      commands(String(s.run ?? '')).includes('npm run build')
    )!;
    expect(build.name).toBe('Build the exact server tree (as engine prequalification does)');
    expect(Object.keys(build)).not.toContain('continue-on-error');
  });

  // Until 2026-12-25 both sides also used the same count. Pull requests took fourteen shards that day.
  it('the sharded runs are the same on both sides, and each side divides by its own matrix', () => {
    const sharded = (run: string) => commands(run).filter((c) => c.includes('--shard='));
    const pre = sharded(String(qualifyStep.run));
    const pr = serverJob.steps.flatMap((s) => sharded(String(s.run ?? '')));
    expect(pre).toHaveLength(2);
    expect(pr).toEqual(pre);
    for (const job of [prequal, serverJob] as Array<
      Job & { strategy: { matrix: { shard: number[] } } }
    >) {
      const count = allShards(job.strategy.matrix.shard).length;
      expect(allShards(job.strategy.matrix.shard)).toEqual(
        Array.from({ length: count }, (_, i) => i + 1)
      );
      const divided = job.steps.flatMap((s) =>
        [...String(s.run ?? '').matchAll(/--shard="\$\{?\w+\}?\/(\d+|\$\w+)"/g)].map((m) =>
          m[1] === '$SERVER_TEST_SHARDS' &&
          s.env?.SERVER_TEST_SHARDS === '${{ strategy.job-total }}'
            ? count
            : Number(m[1])
        )
      );
      expect(divided).toEqual([count, count]);
    }
  });
});
