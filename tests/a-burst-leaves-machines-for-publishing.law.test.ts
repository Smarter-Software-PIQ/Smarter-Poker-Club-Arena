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
import {
  BURST_SECONDS,
  FEW,
  HEAVY,
  SLOTS,
  STEP,
  dueShards,
  heavySlots,
} from '../scripts/ci/heavy-slots.mjs';
import { allShards } from './helpers/ciShards';

const ROOT = resolve(__dirname, '..');
const ci = parse(readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8'));
const oneTo = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
/** Every heavy shard there is, and the shards of a middling engine change. */
const ALL = Object.fromEntries(Object.entries(HEAVY).map(([job, most]) => [job, oneTo(most)]));
const at = (waited: number, runNumber = 1, due: Record<string, number[]> = ALL) =>
  heavySlots({ waited, runNumber, due });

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

describe('a slot is a queue of its own, so who shares one decides the wait (2026-12-31)', () => {
  // That night heavy shards waited 9 minutes at the median and up to 81; every other job waited 3.
  const picture = { ...Object.fromEntries(Object.keys(HEAVY).map((job) => [job, []])) };

  it('a run of a few shards waits for nobody', () => {
    for (let few = 1; few <= FEW; few += 1)
      expect(at(9999, 1, { ...picture, unit_shards: oneTo(few) }), String(few)).toBeNull();
    expect(at(9999, 1, { ...picture, unit_shards: oneTo(FEW + 1) })).not.toBeNull();
    expect(FEW).toBeGreaterThanOrEqual(1);
  });

  it('a run takes places side by side for the shards it starts, and none for the others', () => {
    const slots = at(600, 4, { ...picture, unit_shards: [1, 2], accounting_postgres: [3, 7, 9] })!;
    expect(Object.keys(slots).sort()).toEqual(['accounting_postgres', 'unit_shards']);
    const taken = Object.values(slots)
      .flat()
      .filter((slot) => slot !== null)
      .map(Number);
    expect(taken).toHaveLength(5);
    expect(new Set(taken.map((slot, i) => (slot - taken[0] - i + SLOTS) % SLOTS))).toEqual(
      new Set([0])
    );
    expect(slots.accounting_postgres).toHaveLength(10);
    expect(slots.accounting_postgres.map((slot: number | null) => slot !== null)).toEqual(
      oneTo(10).map((_, i) => [3, 7, 9].includes(i))
    );
  });

  it('runs in a row lie far apart: six ordinary ones in a row never stack three deep', () => {
    // 23 heavy shards is the ordinary run of that night. The old step stacked four deep where others stood empty.
    const ordinary = {
      ...picture,
      unit_shards: oneTo(8),
      accounting_postgres: oneTo(10),
      server_repository_readers: oneTo(5),
    };
    let deepest = 0;
    for (let first = 1; first <= SLOTS; first += 1) {
      const depth = new Map<number, number>();
      for (let run = first; run < first + 6; run += 1)
        for (const slot of Object.values(at(600, run, ordinary)!).flat())
          if (slot !== null) depth.set(slot, (depth.get(slot) ?? 0) + 1);
      deepest = Math.max(deepest, ...depth.values());
    }
    expect(deepest).toBeLessThanOrEqual(2);
    // The next run starts at the golden section of the ring.
    expect(STEP).toBe(Math.round(SLOTS / ((1 + Math.sqrt(5)) / 2) ** 2));
  });

  it('a slot is given to exactly the shards ci.yml starts', () => {
    const flags = ['true', 'false', ''];
    const admits = (job: string, outputs: Record<string, string>) =>
      new Function(
        'needs',
        'github',
        'cancelled',
        `return Boolean(${ci.jobs[job].if.replace(/\s+/g, ' ')})`
      )(
        { changes: { result: 'success', outputs } },
        { event_name: 'pull_request', event: { schedule: '' } },
        () => false
      );
    let compared = 0;
    for (const src of ['true', 'false'])
      for (const server of ['true', 'false'])
        for (const engine of flags)
          for (const tests of ['true', 'false'])
            for (const listed_client_only of flags)
              for (const accounting of flags)
                for (const browser_tier of ['simple', 'full'])
                  for (const playfield of ['true', 'false'])
                    for (const component_shards of ['[]', '[1]', '']) {
                      const outputs = {
                        src,
                        server,
                        engine,
                        tests,
                        listed_client_only,
                        accounting,
                        browser_tier,
                        playfield,
                        component_shards,
                      };
                      const due = dueShards(outputs);
                      for (const job of Object.keys(HEAVY))
                        if (admits(job, outputs) !== due[job].length > 0)
                          throw Error(`${job}: ${JSON.stringify(outputs)}`);
                      compared += 1;
                    }
    expect(compared).toBe(2 * 2 * 3 * 2 * 3 * 3 * 2 * 2 * 3);
    // And as many of each as the matrix starts.
    const chosen = dueShards({
      src: 'true',
      server: 'true',
      engine: 'true',
      engine_shards: '[1,2]',
      unit_shards: '[1]',
    });
    expect(chosen.server_shards).toEqual([1, 2]);
    expect(chosen.unit_shards).toEqual([1]);
    expect(chosen.accounting_postgres).toEqual(oneTo(10));
  });
});

describe('with free machines, or no answer', () => {
  it('nobody gets a slot', () => {
    expect(at(BURST_SECONDS - 1)).toBeNull();
    expect(at(BURST_SECONDS)).not.toBeNull();
    expect(at(Number.NaN)).toBeNull();
    expect(at(600, Number.NaN)).toBeNull();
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
      const ask = (waited: number | null, more: Record<string, string> = {}) => {
        writeFileSync(out, '');
        const ran = spawnSync('node', ['scripts/ci/heavy-slots.mjs'], {
          cwd: ROOT,
          env: {
            PATH: process.env.PATH!,
            PUSHED_AT: waited === null ? '' : '2026-12-31T06:09:00Z',
            STARTED_AT: String(Date.parse('2026-12-31T06:09:00Z') / 1000 + (waited ?? 0)),
            CHANGED: '{"src":"true","server":"true","engine":"true","unit_shards":"[1]"}',
            TIER: '{"tier":"full","browser_tier":"full","component_shards":"[1,2]"}',
            PLAN: '{"unit_shards":"[1,2,3]","engine_shards":"[1,2]"}',
            GITHUB_RUN_NUMBER: '9',
            GITHUB_OUTPUT: out,
            ...more,
          },
        });
        expect(ran.status).toBe(0);
        return readFileSync(out, 'utf8');
      };
      expect(ask(0)).toBe('');
      expect(ask(null)).toBe('');
      const slots = JSON.parse(ask(600).replace('heavy_slots=', ''));
      // The plan has the last word over the tier and the classifier, as in the outputs of the job.
      expect(slots.unit_shards).toHaveLength(1 + 3);
      expect(slots.server_shards).toHaveLength(1 + 2);
      expect(slots.accounting_postgres).toHaveLength(1 + 10);
      // A plan that gave no answer, and one that could not run: every shard may start.
      const none = JSON.parse(ask(600, { PLAN: '' }).replace('heavy_slots=', ''));
      expect(none.server_shards).toHaveLength(1 + 14);
      expect(step.env).toMatchObject({
        STARTED_AT: '${{ steps.began.outputs.at }}',
        CHANGED: '${{ toJSON(steps.f.outputs) }}',
        TIER: '${{ toJSON(steps.tier.outputs) }}',
        PLAN: '${{ toJSON(steps.plan.outputs) }}',
      });
      // How long the job waited for its machine is asked first, and slots are given when the plan is known.
      const ids = ci.jobs.changes.steps.map((s: any) => s.id);
      expect(ids.indexOf('began')).toBeGreaterThan(-1);
      expect(ids.indexOf('began')).toBeLessThan(ids.indexOf('plan'));
      expect(ids.indexOf('slots')).toBeGreaterThan(ids.indexOf('plan'));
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
