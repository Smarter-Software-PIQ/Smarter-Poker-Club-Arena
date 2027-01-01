/**
 * A STALLED STEP STOPS AND SAYS ITS NAME (2026-12-26).
 *
 * For two days the client build stood still for five to nine minutes of every
 * run, on up to five machines, and nothing failed: the job's limit was thirty
 * minutes and the build only looked slow. A build download that takes six
 * seconds took fifteen minutes once. A step that builds, downloads a build or
 * runs a suite now has its own limit, about three times what it takes, so the
 * next stall is a red step with a name on the day it begins.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

type Step = Record<string, any>;
const ci = parse(readFileSync('.github/workflows/ci.yml', 'utf8'));
const steps = Object.entries<any>(ci.jobs).flatMap(([job, { steps = [], ...rest }]) =>
  steps.map((step: Step) => ({ job, limit: rest['timeout-minutes'] as number, step }))
);
const BUILD = /^npm run build(?::ci)?\s*$/m;
const SUITE =
  /ui-test-selection\.mjs (?:unit|browser) |clock-tests\.mjs|test-fleet-throughput\.sh|chip-journal-atomicity\/run-isolated|diamond-games-playfield\.spec\.ts|phone-table-layout\.pw\.ts/;
const named = (what: RegExp) => steps.filter(({ step }) => what.test(String(step.run ?? '')));
const name = ({ job, step }: { job: string; step: Step }) => `${job}: ${step.name}`;

describe('ci.yml', () => {
  it('every build stops within ten minutes (it takes two)', () => {
    const builds = named(BUILD);
    expect(builds.length).toBeGreaterThanOrEqual(4);
    for (const at of builds) {
      expect(at.step['timeout-minutes'], name(at)).toBeGreaterThanOrEqual(5);
      expect(at.step['timeout-minutes'], name(at)).toBeLessThanOrEqual(10);
    }
  });

  it('every suite has a limit of its own, inside the limit of its job', () => {
    const suites = [
      ...named(SUITE),
      ...steps.filter(({ step }) =>
        [
          'Full server test suite',
          'Every engine test that reads the repository outside server/',
        ].includes(step.name)
      ),
    ];
    expect(suites.length).toBeGreaterThanOrEqual(11);
    for (const at of suites) {
      expect(at.step['timeout-minutes'], name(at)).toBeTypeOf('number');
      expect(at.step['timeout-minutes'], name(at)).toBeLessThan(at.limit);
    }
  });

  it('a build is asked for twice, and the second answer counts', () => {
    const loads = steps.filter(({ step }) =>
      String(step.uses ?? '').includes('download-artifact@')
    );
    expect(loads).toHaveLength(2);
    const [first, second] = loads.map(({ step }) => step);
    expect(first['continue-on-error']).toBe(true);
    expect(first['timeout-minutes']).toBeLessThanOrEqual(3);
    expect(second.if).toBe(`steps.${first.id}.outcome == 'failure' && ${first.if}`);
    expect(second['continue-on-error']).toBeUndefined();
    expect(second['timeout-minutes']).toBeLessThanOrEqual(6);
    expect(second.with).toEqual(first.with);
  });
});
