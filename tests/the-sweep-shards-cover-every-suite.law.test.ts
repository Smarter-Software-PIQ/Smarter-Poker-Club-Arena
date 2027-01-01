/**
 * LAW - THE SWEEP SHARDS COVER EVERY SUITE, AND THE VERDICT READS ALL OF THEM (2026-12-17)
 *
 * Post-Deploy E2E's client sweep ran as one sequential hour (62 of the 88
 * minutes of "Run the specs that need a deployed page" in run 50031564626).
 * It now runs in parallel `production-e2e-sweep-shard` jobs, each on its own
 * isolated production account, and the client job merges their reports into
 * the same e2e-report/sweep.json its unchanged verdict steps read. This law
 * keeps that honest: no suite can drop out of every shard, every shard is
 * waited for and merged, each shard provisions and hard-deletes its own
 * account through the client job's exact steps, and a missing shard or a
 * different live SHA can never read as a pass.
 */
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
// @ts-expect-error untyped CI module
import { collectShards, mergeReports } from '../scripts/ci/merge-sweep-shards.mjs';

const ROOT = join(__dirname, '..');
const text = readFileSync(join(ROOT, '.github/workflows/post-deploy-e2e.yml'), 'utf8');
const wf = parse(text) as any;
const shardJob = wf.jobs['production-e2e-sweep-shard'];
const client = wf.jobs['production-e2e'];
const stepOf = (job: any, name: string) => job.steps.find((s: any) => s.name === name);

// The sequential list as it stood on 2026-12-17, before sharding. Removing a
// suite from the sweep means removing it here too, in review.
const SWEEP = [
  'tests/e2e/smoke.spec.ts',
  'tests/e2e/production-mobile-lobby-chrome.spec.ts',
  'tests/e2e/production-row-channel-owners.spec.ts',
  'tests/e2e/production-live-seat-returns.spec.ts',
  'tests/e2e/mobile-fit-audit.spec.ts',
  'tests/e2e/mobile-tap-targets.spec.ts',
  'tests/e2e/mobile-input-zoom.spec.ts',
  'tests/e2e/mobile-chrome-occlusion.spec.ts',
  'tests/e2e/showdown-beats.spec.ts',
  'tests/e2e/card-squeeze-visual-regression.spec.ts',
  'tests/e2e/card-squeeze-mobile.spec.ts',
  'tests/e2e/river-squeeze-interactive.spec.ts',
  'tests/e2e/tournament-buy-in-dialog.spec.ts',
  'tests/e2e/tournament-watch.spec.ts',
  'tests/e2e/footer-route.spec.ts',
  'tests/e2e/mobile-lobby-chrome.spec.ts',
  'tests/e2e/header-portrait-frame.spec.ts',
  'tests/e2e/diamond-arena-route.spec.ts',
  'tests/e2e/an-old-bookmark-lands-somewhere-true.spec.ts',
  'tests/e2e/production-csp-violations.spec.ts',
  'tests/e2e/live-hand-and-high-dpi-hardening.spec.ts',
  'tests/e2e/routes',
];

const SHA = 'a'.repeat(40);
const report = (file: string, status = 'expected') => ({
  config: { version: 'x' },
  suites: [
    { title: file, file, specs: [{ title: 't', tests: [{ status, results: [{ duration: 1 }] }] }] },
  ],
  errors: [],
  stats: {
    startTime: '2026-12-17T12:00:00.000Z',
    duration: 1000,
    expected: status === 'expected' ? 1 : 0,
    skipped: 0,
    unexpected: status === 'unexpected' ? 1 : 0,
    flaky: 0,
  },
});
const files = (shards: Record<string, Record<string, string>>) => (p: string) => {
  const [, id, name] = p.match(/\/([^/]+)\/([^/]+)$/) ?? [];
  const v = shards[id]?.[name];
  if (v === undefined) throw new Error('absent');
  return v;
};
const shard = (
  id: string,
  over: Record<string, unknown> = {},
  rep: unknown = report(`f${id}.spec.ts`)
) => ({
  'shard.json': JSON.stringify({ shard: id, of: 4, live_sha: SHA, rc: 0, ...over }),
  'sweep.json': JSON.stringify(rep),
});

describe('LAW: the sweep shards cover every suite', () => {
  const matrix = shardJob.strategy.matrix.include as Array<{ shard: number; specs: string }>;
  const ids = matrix.map((m) => String(m.shard));

  it('the shards together are exactly the sequential list, each suite once', () => {
    const all = matrix.flatMap((m) => m.specs.trim().split(/\s+/));
    expect(all.length).toBe(new Set(all).size);
    expect([...all].sort()).toEqual([...SWEEP].sort());
    expect(shardJob.strategy['fail-fast']).toBe(false);
  });

  it('the client job waits for and merges every pinned shard, and the job name matches the collector', () => {
    const run = stepOf(client, 'Run the specs that need a deployed page').run as string;
    expect(run).toContain(`bash scripts/ci/collect-sweep-shards.sh "$LIVE_SHA" ${ids.join(',')}`);
    expect(run).toContain('sweep_rc=$?; [ $sweep_rc -ne 0 ] && rc=$sweep_rc');
    expect(run).not.toMatch(/run_suite sweep\.json/);
    expect(stepOf(client, 'Run the specs that need a deployed page').env.GH_TOKEN).toBe(
      '${{ github.token }}'
    );
    expect(shardJob.name).toBe(`Client browser sweep shard \${{ matrix.shard }} of ${ids.length}`);
    const collector = readFileSync(join(ROOT, 'scripts/ci/collect-sweep-shards.sh'), 'utf8');
    expect(collector).toContain("PREFIX='Client browser sweep shard '");
    expect(collector).toContain('post-deploy-sweep-shard-$id-attempt-');
    const upload = stepOf(shardJob, "Upload this shard's report for the client job");
    expect(upload.with.name).toBe(
      'post-deploy-sweep-shard-${{ matrix.shard }}-attempt-${{ github.run_attempt }}'
    );
    expect(upload.with.path).toContain('e2e-report/shard.json');
    expect(upload.with.path).toContain('e2e-report/sweep.json');
    expect(upload.if).toContain('always()');
  });

  it('each shard runs exactly the client job run_suite, one worker, no retries, and records the SHA it read', () => {
    const clientRun = stepOf(client, 'Run the specs that need a deployed page').run as string;
    const shardRun = stepOf(shardJob, 'Run this shard of the sweep').run as string;
    const fn = (s: string) =>
      s.slice(s.indexOf('run_suite () {'), s.indexOf('\n}\n', s.indexOf('run_suite () {')) + 3);
    expect(fn(shardRun).length).toBeGreaterThan(500);
    expect(fn(shardRun)).toBe(fn(clientRun));
    expect(shardRun).toContain(
      'run_suite sweep.json $SWEEP_SPECS --reporter=line,json --workers=1 --retries=0'
    );
    expect(shardRun).toContain('"live_sha":"%s"');
    expect(shardRun).toContain('exit $sweep_rc');
    const clientEnv = stepOf(client, 'Run the specs that need a deployed page').env;
    const shardEnv = stepOf(shardJob, 'Run this shard of the sweep').env;
    for (const [k, v] of Object.entries(clientEnv))
      if (k !== 'GH_TOKEN') expect(shardEnv[k], k).toBe(v);
  });

  it('each shard provisions, prepares and hard-deletes its own account with the client job steps', () => {
    for (const name of [
      'Prove a job-token dispatch is the exact intent its trusted sender recorded',
      'Confirm production is serving, and record what we are testing',
      'Take the specs from the commit production is actually serving',
      'Provision an isolated production E2E account',
      'Prepare isolated Player Command staff access',
      'Prepare isolated standalone template access',
      'Prepare the isolated row-delivery target',
      'Retire the isolated row-delivery target',
      'Hard-delete the isolated production E2E account',
    ]) {
      expect(stepOf(shardJob, name), name).toEqual(stepOf(client, name));
    }
    expect(shardJob.steps[0].name).toBe(
      'Prove a job-token dispatch is the exact intent its trusted sender recorded'
    );
    expect(stepOf(shardJob, 'Hard-delete the isolated production E2E account').if).toContain(
      'always()'
    );
    expect(shardJob.environment).toBe(client.environment);
    expect(shardJob.needs).toEqual([...client.needs, 'sweep-consumer']);
    // Gated exactly like the client job, and only where the client job runs the sweep.
    for (const clause of [
      "needs.publication-gate.outputs.should_run == 'true'",
      "needs.publication-gate.outputs.client_navigation != 'true'",
      "needs.publication-gate.outputs.tournament_only != 'true'",
      "!(github.run_attempt != '1' && github.triggering_actor == 'github-actions[bot]')",
    ])
      expect(String(shardJob.if)).toContain(clause);
  });

  it('allows only the current running consumer to start production browser traffic', () => {
    const gate = wf.jobs['sweep-consumer'];
    expect(gate).toBeDefined();
    expect(gate.needs).toEqual(client.needs);
    expect(gate.permissions).toEqual({ actions: 'read' });
    expect(gate.environment).toBeUndefined();
    expect(gate.if).toContain("needs.publication-gate.outputs.should_run == 'true'");
    expect(shardJob.if).toContain("needs.sweep-consumer.outputs.active == 'true'");
    expect(gate.outputs.active).toBe('$' + '{{ steps.consumer.outputs.active }}');
    expect(client.needs).not.toContain('sweep-consumer');
    const body = gate.steps.find((s: any) => s.id === 'consumer').run;
    const consumer = {
      name: client.name,
      run_id: 41,
      run_attempt: 2,
      status: 'in_progress',
      runner_id: 234,
    };
    const run = (jobs: unknown[], next?: unknown[]) => {
      // Exercise the workflow script itself. A wait consumes the next API page
      // on our clock. A second wait or any extra API operation fails the test.
      const script = [
        'gh() {',
        '  [[ "$*" = "api repos/example/arena/actions/runs/41/attempts/2/jobs?per_page=100" ]] || exit 22',
        '  printf "%s" "$PAGE"',
        '}',
        'sleep() { [[ -n "$NEXT" ]] || exit 23; PAGE=$NEXT; NEXT=""; }',
        body,
      ].join('\n');
      const dir = mkdtempSync(join(tmpdir(), 'sweep-consumer-'));
      const output = join(dir, 'output');
      try {
        writeFileSync(output, '');
        const result = spawnSync('bash', ['-c', script], {
          timeout: 5000,
          encoding: 'utf8',
          env: {
            PATH: process.env.PATH,
            GITHUB_REPOSITORY: 'example/arena',
            GITHUB_RUN_ID: '41',
            GITHUB_RUN_ATTEMPT: '2',
            GITHUB_OUTPUT: output,
            PAGE: JSON.stringify({ jobs }),
            NEXT: next ? JSON.stringify({ jobs: next }) : '',
          },
        });
        return {
          ok: result.status === 0,
          active: readFileSync(output, 'utf8').includes('active=true'),
        };
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };
    const pending = { ...consumer, status: 'pending', runner_id: 0 };
    const cancelled = { ...pending, status: 'completed', conclusion: 'cancelled' };
    expect(run([consumer])).toEqual({ ok: true, active: true });
    expect(run([pending], [consumer])).toEqual({ ok: true, active: true });
    expect(run([pending], [cancelled])).toEqual({ ok: true, active: false });
    expect(run([cancelled])).toEqual({ ok: true, active: false });
    for (const jobs of [
      [],
      [consumer, consumer],
      [{ ...consumer, run_id: 42 }],
      [{ ...consumer, run_attempt: 1 }],
      [{ ...consumer, runner_id: 0 }],
      [{ ...consumer, status: 'unknown' }],
      [{ ...consumer, name: 'Live-table and engine verification' }],
    ])
      expect(run(jobs)).toEqual({ ok: false, active: false });
  });

  it('a stand-down waits for the shards too', () => {
    expect(wf.jobs['stood-down-is-not-green'].needs).toContain('production-e2e-sweep-shard');
  });

  it('merging is lossless and order independent of how the shards split the files', () => {
    const merged = mergeReports([report('a.spec.ts'), report('b.spec.ts', 'unexpected')]);
    expect(merged.suites.map((s: any) => s.file)).toEqual(['a.spec.ts', 'b.spec.ts']);
    expect(merged.stats).toMatchObject({ expected: 1, unexpected: 1, skipped: 0, flaky: 0 });
    expect(mergeReports([{ notRunReason: 'x' }]).notRunReason).toBe('x');
  });

  it('a missing shard writes no merged report and fails; another live SHA is a non-verdict; a red shard fails', () => {
    const four = { '1': shard('1'), '2': shard('2'), '3': shard('3'), '4': shard('4') };
    const ok = collectShards('/s', SHA, ['1', '2', '3', '4'], files(four));
    expect(ok.problems).toEqual([]);
    expect(ok.failed).toBe(false);
    expect(ok.report.suites).toHaveLength(4);

    const missing = collectShards(
      '/s',
      SHA,
      ['1', '2', '3', '4'],
      files({ '1': four['1'], '2': four['2'], '4': four['4'] })
    );
    expect(missing.report).toBeNull();
    expect(missing.failed).toBe(true);
    expect(missing.problems.join()).toContain('shard 3');

    for (const live_sha of [undefined, 'bad', [SHA]]) {
      const invalid = collectShards(
        '/s',
        SHA,
        ['1', '2', '3', '4'],
        files({ ...four, '2': shard('2', { live_sha }) })
      );
      expect(invalid.failed).toBe(true);
      expect(invalid.report).toBeNull();
      expect(invalid.nonVerdicts['superseded-non-verdicts.txt']).toEqual([]);
    }
    const moved = collectShards(
      '/s',
      SHA,
      ['1', '2', '3', '4'],
      files({ ...four, '2': shard('2', { live_sha: 'b'.repeat(40) }) })
    );
    expect(moved.nonVerdicts['superseded-non-verdicts.txt'][0]).toContain('shard 2 read');

    const red = collectShards(
      '/s',
      SHA,
      ['1', '2', '3', '4'],
      files({ ...four, '4': shard('4', { rc: 1 }, report('f4.spec.ts', 'unexpected')) })
    );
    expect(red.failed).toBe(true);
    expect(red.report.stats.unexpected).toBe(1);

    const wrongReceipt = collectShards(
      '/s',
      SHA,
      ['1', '2', '3', '4'],
      files({ ...four, '3': shard('1') })
    );
    expect(wrongReceipt.report).toBeNull();
  });
});
