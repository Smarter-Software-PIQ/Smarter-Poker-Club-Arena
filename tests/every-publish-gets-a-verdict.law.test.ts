/**
 * LAW - EVERY PUBLISHED CLIENT GETS A COMPLETE VERDICT (2026-12-17)
 *
 * Post-Deploy E2E's client lane keeps one running and one pending job; a newer
 * run replaces the pending one. Runs 50031213162 and 50044557336 lost their
 * client lanes that way on 2026-12-17 and concluded `cancelled`, which every
 * reader steps over. A publish is now never dropped silently: the hourly
 * production integrity audit names the complete client verdict (its own run
 * or the newer run that superseded it) covering every publish, and fails when
 * one has none after the grace period or when it cannot read the answer.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import {
  CLIENT_LANE,
  TESTED_FROM_STEP,
  clientVerdict,
  coverage,
  publishedAt,
  readAll,
  // @ts-expect-error untyped CI module
} from '../scripts/ci/every-publish-gets-a-verdict.mjs';

const H = 3600e3;
const t = (h: number) => new Date(Date.UTC(2026, 11, 17, 0, 0, 0) + h * H).toISOString();
const origin = (over: Record<string, unknown> = {}) => ({
  name: 'client-publication / production / publish-to-origin',
  conclusion: 'success',
  completed_at: t(1),
  steps: [{ name: 'x' }],
  ...over,
});
const lane = (over: Record<string, unknown> = {}) => ({
  name: CLIENT_LANE,
  status: 'completed',
  conclusion: 'failure',
  steps: [{ name: TESTED_FROM_STEP, conclusion: 'success', started_at: t(2) }],
  ...over,
});

describe('LAW: every published client gets a complete verdict', () => {
  it('a publish is the moment its origin job landed, and only a landed one counts', () => {
    expect(publishedAt([origin()])).toBe(t(1));
    expect(publishedAt([origin({ conclusion: 'skipped', steps: [] })])).toBeNull();
    expect(publishedAt([{ name: 'publish-needed', conclusion: 'success' }])).toBeNull();
    expect(() => publishedAt(undefined)).toThrow();
    expect(() => publishedAt([origin(), origin()])).toThrow();
  });

  it('a verdict is a client lane that read production and ended success or failure', () => {
    expect(clientVerdict([lane()])).toEqual({ conclusion: 'failure', testedFrom: t(2) });
    expect(clientVerdict([lane({ conclusion: 'success' })])?.conclusion).toBe('success');
    // The replaced shape of 2026-12-17: cancelled while queued, no runner, no steps.
    expect(clientVerdict([lane({ conclusion: 'cancelled', steps: [] })])).toBeNull();
    expect(clientVerdict([lane({ conclusion: 'skipped', steps: [] })])).toBeNull();
    expect(clientVerdict([lane({ status: 'in_progress', conclusion: null })])).toBeNull();
    expect(clientVerdict([lane({ steps: [] })])).toBeNull();
    expect(() => clientVerdict(null)).toThrow();
  });

  it('names the covering verdict, its own or the newer one that superseded it', () => {
    const publishes = [
      { runId: 1, sha: 'a', publishedAt: t(1) },
      { runId: 2, sha: 'b', publishedAt: t(1.5) }, // its own lane was replaced
      { runId: 3, sha: 'c', publishedAt: t(5) },
      { runId: 4, sha: 'd', publishedAt: t(9.5) },
    ];
    const verdicts = [
      { runId: 10, conclusion: 'failure', testedFrom: t(2) },
      { runId: 11, conclusion: 'success', testedFrom: t(0.5) }, // read production before any of them
    ];
    const result = coverage(publishes, verdicts, Date.parse(t(12)), 6 * H);
    expect(result.map((r: any) => [r.runId, r.state, r.by?.runId])).toEqual([
      [1, 'covered', 10],
      [2, 'covered', 10],
      [3, 'overdue', undefined],
      [4, 'pending', undefined],
    ]);
  });

  it('reads several runs at once, in order, and one refusal refuses the whole answer', async () => {
    // 486 runs in 30 hours, one after another, took 8 to 9.5 of the job's 10 minutes on 2026-12-28 and were
    // cancelled in 6 of 13 audits: an answer that never came.
    let open = 0;
    let most = 0;
    const read = async (n: number) => {
      open += 1;
      most = Math.max(most, open);
      await new Promise((done) => setTimeout(done, n % 3));
      open -= 1;
      if (n === 99) throw new Error('jobs of run 99 are unreadable');
      return n * 2;
    };
    const ids = Array.from({ length: 40 }, (_, i) => i);
    expect(await readAll(ids, read, 8)).toEqual(ids.map((n) => n * 2));
    expect(most).toBe(8);
    expect(await readAll([], read, 8)).toEqual([]);
    await expect(readAll([...ids, 99], read, 8)).rejects.toThrow('99');
    const script = readFileSync(
      join(__dirname, '..', 'scripts', 'ci', 'every-publish-gets-a-verdict.mjs'),
      'utf8'
    );
    expect(script).not.toMatch(/for \(const run of await runs/);
  });

  it('runs hourly in the production integrity audit and fails on overdue or unreadable', () => {
    const audit = parse(
      readFileSync(
        join(__dirname, '..', '.github', 'workflows', 'production-integrity-audit.yml'),
        'utf8'
      )
    ) as any;
    expect(audit.on.schedule).toBeDefined();
    const job = audit.jobs.every_publish_has_a_verdict;
    expect(job).toBeDefined();
    expect(job['continue-on-error']).toBeUndefined();
    const run = job.steps.at(-1).run as string;
    expect(run).toContain('set -o pipefail');
    expect(run).toContain(
      'node scripts/ci/every-publish-gets-a-verdict.mjs "$GITHUB_REPOSITORY" 30 6'
    );
    expect(run).not.toMatch(/\|\|\s*true|exit 0/);
    const script = readFileSync(
      join(__dirname, '..', 'scripts', 'ci', 'every-publish-gets-a-verdict.mjs'),
      'utf8'
    );
    expect(script).toContain('process.exitCode = 3');
    expect(script).toContain('overdue.length ? 1 : 0');
  });
});
