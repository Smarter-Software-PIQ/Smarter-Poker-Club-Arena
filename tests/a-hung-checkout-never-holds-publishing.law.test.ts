/**
 * A HUNG CHECKOUT NEVER HOLDS PUBLISHING (2026-12-25).
 *
 * At 8:41 PM Chicago the last job of a publication took the production lock and
 * its checkout stopped moving. The step had no limit, so it held the one lock for
 * the job's whole 25 minutes. Two finished publications behind it were replaced
 * by newer ones and a third waited: players got nothing for an hour. The usual
 * checkout takes 11 seconds; two of the last 624 had taken about four minutes.
 *
 * So every checkout of the publisher has a short limit of its own, and each one
 * between a merge and players gets exactly one fresh try. The second is the same
 * checkout with the same inputs, runs only when the first did not finish, and
 * its failure stops the job: a job never goes on with half a repository.
 *
 * Registry: docs/laws.d/a-hung-checkout-never-holds-publishing.md
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

type Step = Record<string, any>;
const FILES = ['publish-club-arena', 'publish-club-arena-client', 'publish-club-arena-transaction'];
const jobs = FILES.flatMap((file) =>
  Object.entries(
    parse(readFileSync(resolve(`.github/workflows/${file}.yml`), 'utf8')).jobs as Record<
      string,
      { steps?: Step[] }
    >
  ).map(([name, job]) => ({ name, steps: job.steps ?? [] }))
);
const isCheckout = (step: Step) => /^actions\/checkout@/.test(step.uses ?? '');
const AGAIN = 'Check out once more when the first try did not finish';
/** What stands between a merge and players, and the way back from a bad client. */
const CRITICAL = [
  'publish-needed',
  'client-tests',
  'build-and-store',
  'publish-to-origin',
  'undo-client',
];

describe('a checkout of the publisher cannot hang', () => {
  it('has a limit of its own, everywhere', () => {
    const all = jobs.flatMap(({ name, steps }) =>
      steps.filter(isCheckout).map((step) => [name, step.name, step['timeout-minutes']] as const)
    );
    expect(all.length).toBeGreaterThanOrEqual(15);
    for (const [job, step, limit] of all)
      expect(limit > 0 && limit <= 5, `${job}: ${step} has limit ${limit}`).toBe(true);
  });

  it.each(CRITICAL)('%s tries once more, with the same checkout, and then stops', (name) => {
    const { steps } = jobs.find((job) => job.name === name)!;
    const at = steps.findIndex(isCheckout);
    const [first, second] = steps.slice(at, at + 2);
    expect(steps.filter(isCheckout)).toHaveLength(2);
    expect(first.id).toBe('source');
    expect(steps.filter((step) => step.id === 'source')).toHaveLength(1);
    expect(first['continue-on-error']).toBe(true);
    expect(first['timeout-minutes']).toBeLessThanOrEqual(3);
    expect(second.name).toBe(AGAIN);
    expect(second.if).toBe("steps.source.outcome != 'success'");
    // The one that decides may not be forgiven.
    expect(second['continue-on-error']).toBeUndefined();
    expect(second.uses).toBe(first.uses);
    expect(second.with).toEqual(first.with);
  });

  it('forgives no checkout that has no second try', () => {
    for (const { name, steps } of jobs)
      if (!CRITICAL.includes(name))
        for (const step of steps.filter(isCheckout))
          expect(step['continue-on-error'], `${name}: ${step.name}`).toBeUndefined();
  });
});
