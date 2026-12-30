import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

/**
 * December 30, 2026: one lock around every whole Post-Deploy E2E run made 25
 * runs stand in line behind an hour-long suite, most of them for releases that
 * production had already replaced and that needed no browser at all.
 */
type Job = {
  if?: string;
  needs?: string | string[];
  concurrency?: { group: string; 'cancel-in-progress': boolean; queue?: string };
  steps?: { name?: string; run?: string }[];
};
const workflow = parse(
  readFileSync(resolve(__dirname, '../.github/workflows/post-deploy-e2e.yml'), 'utf8')
) as { concurrency?: unknown; jobs: Record<string, Job> };
const jobs = Object.entries(workflow.jobs);
const runs = (job: Job) => (job.steps ?? []).map((step) => step.run ?? '').join('\n');
const opensProduction = (job: Job) =>
  /production-e2e-account\.mjs create|npx playwright test|run_suite /.test(runs(job));

describe('a replaced verification never waits in line', () => {
  it('has no lock around the whole run', () => {
    expect(workflow.concurrency).toBeUndefined();
  });

  it('locks every job that opens production, by itself, and never cancels it mid-run', () => {
    const opening = jobs.filter(([, job]) => opensProduction(job));
    expect(opening.map(([name]) => name)).toEqual(
      expect.arrayContaining([
        'production-e2e',
        'production-e2e-sweep-shard',
        'live-table-e2e',
        'hero-celebration-proof',
        'desktop-table-layout-proof',
        'stats-pagination-proof',
        'private-record-client-proof',
      ])
    );
    for (const [name, job] of opening) {
      if (name === 'production-e2e-sweep-shard') {
        // The four shards run beside the client job that holds the lock and
        // collects them, and start only while that job is really running.
        expect(job.needs).toContain('sweep-consumer');
        expect(job.if).toContain("needs.sweep-consumer.outputs.active == 'true'");
        continue;
      }
      expect(job.concurrency, name).toBeDefined();
      expect(job.concurrency!['cancel-in-progress'], name).toBe(false);
      // A keep-everything queue would give each replaced release a full turn.
      expect(job.concurrency!.queue, name).toBeUndefined();
    }
  });

  it('lets a run with nothing to verify finish without touching any lock', () => {
    // These are the only jobs a stood-down publisher's run starts.
    for (const name of [
      'empty-publisher',
      'publication-gate',
      'post-deploy-verdict',
      'record-production-check-outcomes',
      'stood-down-is-not-green',
    ]) {
      expect(workflow.jobs[name].concurrency, name).toBeUndefined();
      expect(opensProduction(workflow.jobs[name]), name).toBe(false);
    }
    for (const name of ['production-e2e', 'live-table-e2e', 'seo-contract'])
      expect(workflow.jobs[name].if, name).toContain(
        "needs.publication-gate.outputs.should_run == 'true'"
      );
  });

  it('gives a sealed engine its own live-table lock, so a publish cannot replace its proof', () => {
    expect(workflow.jobs['live-table-e2e'].concurrency!.group).toContain(
      "needs.publication-gate.outputs.engine_trigger_sha != '' && 'post-deploy-live-table-engine-production'"
    );
  });
});
