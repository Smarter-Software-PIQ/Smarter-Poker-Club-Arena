/**
 * LAW: a complete CI checkout does not start from nothing (2026-12-25).
 *
 * Every client test shard, the compile job and both runtime probes fetched the whole history and all files from an
 * empty folder: a median of 53 to 56 seconds each, on the critical path of every pull request. It was also a way to
 * fail: of 23 runs that were run again since December 24, six had a job die in its Checkout (an early EOF, a promisor
 * fetch that ended, or the ten minute limit), and each cost a whole second run.
 *
 * They now begin with the publisher's own two steps (tests/a-publish-checkout-starts-from-kept-packs.law.test.ts
 * proves those on a real repository) before a checkout that is unchanged.
 *
 * Which checkouts: the ones that ask for complete history AND leave file contents to be fetched when needed
 * (`blob:none`), because that is what the kept packs are. Not these:
 *   - `fetch-depth: 0` with no filter (the engine shards and readers): a proof there runs with fetching forbidden and
 *     needs every old file present, which the packs do not have (tests/legacyEngineCheckpointAdmission.test.ts);
 *   - sparse checkouts and `tree:0`: they fetch far less than the packs weigh.
 *
 * Registry: docs/laws.d/tests-a-ci-checkout-starts-from-kept-packs.md
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

type Step = Record<string, unknown> & {
  name?: string;
  uses?: string;
  with?: Record<string, unknown>;
};
type Job = { steps?: Step[]; defaults?: unknown };
const read = (name: string): Record<string, Job> =>
  parse(readFileSync(`.github/workflows/${name}`, 'utf8')).jobs;
const ci = read('ci.yml');
const publisher = read('publish-club-arena-client.yml')['client-tests'].steps!;
const RESTORE = 'Restore the packs an earlier publication kept';
const START = 'Start the checkout from them';
const at = (job: Job) =>
  (job.steps ?? []).findIndex((step) => /^actions\/checkout@/.test(step.uses ?? ''));
const kept = (job: Job) => {
  const settings = job.steps?.[at(job)]?.with ?? {};
  return (
    settings['fetch-depth'] === 0 &&
    settings.filter === 'blob:none' &&
    settings['sparse-checkout'] === undefined
  );
};

describe('a complete CI checkout starts from the kept packs', () => {
  it('every one of them, and no other checkout', () => {
    const complete = Object.keys(ci).filter((name) => kept(ci[name]));
    expect(complete).toEqual(
      expect.arrayContaining([
        'typecheck_compile',
        'typecheck_chip_journal',
        'typecheck_fleet_throughput',
        'unit_shards',
      ])
    );
    const starting = Object.keys(ci).filter((name) =>
      ci[name].steps?.some((step) => step.name === START || step.name === RESTORE)
    );
    expect(starting.sort()).toEqual(complete.sort());
  });

  it("with the publisher's own two steps, directly before an unchanged checkout", () => {
    expect(publisher.slice(0, 2).map((step) => step.name)).toEqual([RESTORE, START]);
    for (const name of Object.keys(ci).filter((job) => kept(ci[job]))) {
      const { steps, defaults } = ci[name];
      const checkout = at(ci[name]);
      expect(steps!.slice(checkout - 2, checkout), name).toStrictEqual(publisher.slice(0, 2));
      expect(
        steps!.filter((step) => step.name === START),
        name
      ).toHaveLength(1);
      // The start step makes .git in the workspace, so the job may not move its commands elsewhere.
      expect(defaults, name).toBeUndefined();
      expect(steps![checkout].with, name).toEqual({ 'fetch-depth': 0, filter: 'blob:none' });
    }
  });

  it('a pull request can never keep packs: it only restores what main kept', () => {
    for (const [name, job] of Object.entries(ci))
      for (const step of job.steps ?? [])
        if (JSON.stringify(step.with ?? {}).includes('source-packs'))
          expect(step.uses, name).toMatch(/^actions\/cache\/restore@[0-9a-f]{40}$/);
  });
});
