/**
 * LAW: in a burst the heavy shards of pull requests take turns, so a publication finds a machine; with free
 * machines nobody waits (2026-12-30).
 *
 * At 6:36 PM Chicago 175 of 178 machines were busy, 550 jobs waited, and four publications had waited 30 to 45
 * minutes. What this must never do is worse than a slow publication: hold back a shard for good, drop one from a
 * queue, or make one wait beside an idle machine.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { BURST_SECONDS, HEAVY, SLOTS, heavySlots } from '../scripts/ci/heavy-slots.mjs';
import { allShards } from './helpers/ciShards';

const ROOT = resolve(__dirname, '..');
const ci = parse(readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8'));
const now = Date.parse('2026-12-31T00:36:00Z');
const at = (waited: number, runNumber = 1) =>
  heavySlots({ pushedAt: new Date(now - waited * 1000).toISOString(), now, runNumber });

/** The group GitHub gives a shard, from the text in ci.yml. */
const groupOf = (job: string, shard: number, runId: number, heavy_slots?: string) => {
  const text: string = ci.jobs[job].concurrency.group;
  const expression = /^ci-heavy-\$\{\{ (.*) \}\}$/.exec(text)![1];
  const value = new Function(
    'fromJSON',
    'format',
    'needs',
    'github',
    'matrix',
    `return ${expression.replace(/\]?\[matrix\.shard\]/, (m) => (m[0] === ']' ? ']?.[matrix.shard]' : '?.[matrix.shard]'))}`
  )(
    JSON.parse,
    (pattern: string, ...values: unknown[]) =>
      pattern.replace(/\{(\d)\}/g, (_, i) => String(values[+i])),
    { changes: { outputs: { heavy_slots } } },
    { run_id: runId },
    { shard }
  );
  return `ci-heavy-${value}`;
};
const everyShard = Object.entries(HEAVY).flatMap(([job, most]) =>
  Array.from({ length: most }, (_, i) => [job, i + 1] as const)
);

describe('in a burst', () => {
  it('no more heavy shards run at once than there are slots, whatever the runs', () => {
    const groups = new Set<string>();
    for (let run = 1; run <= 500; run += 1) {
      const slots = JSON.stringify(at(600, run));
      for (const [job, shard] of everyShard) groups.add(groupOf(job, shard, run, slots));
    }
    expect(groups.size).toBe(SLOTS);
  });

  it('one run never waits for itself', () => {
    for (let run = 1; run <= SLOTS; run += 1) {
      const slots = JSON.stringify(at(600, run));
      const own = everyShard.map(([job, shard]) => groupOf(job, shard, run, slots));
      expect(new Set(own).size, `run ${run}`).toBe(everyShard.length);
    }
  });

  it('a waiting shard keeps its place and nobody is sent home', () => {
    // Without `queue: max` GitHub keeps one waiting job for each group and cancels the rest.
    for (const job of Object.keys(HEAVY))
      expect({ ...ci.jobs[job].concurrency, group: '' }, job).toEqual({
        group: '',
        'cancel-in-progress': false,
        queue: 'max',
      });
  });
});

describe('with free machines, or no answer', () => {
  it('nobody gets a slot', () => {
    expect(at(BURST_SECONDS - 1)).toBeNull();
    expect(at(BURST_SECONDS)).not.toBeNull();
    for (const pushedAt of ['', 'nonsense', undefined])
      expect(heavySlots({ pushedAt: pushedAt as string, now, runNumber: 1 })).toBeNull();
    expect(heavySlots({ pushedAt: '2026-12-30T00:00:00Z', now, runNumber: Number.NaN })).toBeNull();
  });

  it('a shard without a slot shares its group with no other shard of any run', () => {
    const groups = [1, 2].flatMap((run) =>
      [undefined, ''].flatMap((none) =>
        everyShard.map(([job, shard]) => `${groupOf(job, shard, run, none)}`)
      )
    );
    expect(new Set(groups).size).toBe(everyShard.length * 2);
  });

  it('the schedule and a queued merge never wait: only a pull request asks', () => {
    const step = ci.jobs.changes.steps.find((s: any) => s.id === 'slots');
    expect(step.if).toBe("github.event_name == 'pull_request'");
    expect(step['continue-on-error']).toBe(true);
    expect(step.env.PUSHED_AT).toBe('${{ github.event.pull_request.updated_at }}');
    expect(ci.jobs.changes.outputs.heavy_slots).toBe('${{ steps.slots.outputs.heavy_slots }}');
    const dir = mkdtempSync(join(tmpdir(), 'slots-'));
    try {
      const out = join(dir, 'out');
      const ask = (PUSHED_AT: string) => {
        writeFileSync(out, '');
        const ran = spawnSync('node', ['scripts/ci/heavy-slots.mjs'], {
          cwd: ROOT,
          env: { PATH: process.env.PATH!, PUSHED_AT, GITHUB_RUN_NUMBER: '9', GITHUB_OUTPUT: out },
        });
        expect(ran.status).toBe(0);
        return readFileSync(out, 'utf8');
      };
      expect(ask(new Date().toISOString())).toBe('');
      expect(ask('')).toBe('');
      expect(ask('2020-01-01T00:00:00Z')).toMatch(/^heavy_slots=\{"server_shards":\[null,\d+,/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('the workflow', () => {
  it('every matrix of ci.yml takes part, at its own size', () => {
    const matrices = Object.entries(ci.jobs)
      .filter(([, job]: any) => job.strategy?.matrix?.shard)
      .map(([id, job]: any) => [id, Math.max(...allShards(job.strategy.matrix.shard))]);
    expect(Object.fromEntries(matrices)).toEqual(HEAVY);
  });

  it('a cancelled run takes its waiting shards with it, and no required check calls that a pass', () => {
    for (const job of Object.keys(HEAVY))
      expect(ci.jobs[job].if.replace(/\s+/g, ' '), job).toMatch(/^!cancelled\(\) && /);
    // The aggregates themselves never wait for a slot.
    for (const job of [
      'typecheck',
      'unit',
      'server',
      'build_gate',
      'css-beats-gate',
      'changes',
      'typecheck_compile',
    ])
      expect(ci.jobs[job].concurrency, job).toBeUndefined();
  });
});
