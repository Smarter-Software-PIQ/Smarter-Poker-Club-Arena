import { describe, expect, it } from 'vitest';
import {
  readFileSync,
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  existsSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import YAML from 'yaml';
import { checkedOutOnce } from '../support/checkoutTwice';
import { pinned } from '../support/pinnedActions';
import { allShards, checkName, admission } from '../helpers/ciShards';

const ci = checkedOutOnce(YAML.parse(readFileSync(resolve('.github/workflows/ci.yml'), 'utf8')));
const browser = ci.jobs['css-beats-e2e'];
const gate = ci.jobs['css-beats-gate'];
const step = (name: string) =>
  browser.steps.find((value: { name?: string }) => value.name === name);

describe('browser qualification parallel delivery', () => {
  it('uses only standard hosted runners across CI and publication', () => {
    for (const file of [
      'ci.yml',
      'post-deploy-e2e.yml',
      'publish-club-arena.yml',
      'publish-club-arena-client.yml',
      'publish-club-arena-transaction.yml',
    ]) {
      const workflow = YAML.parse(readFileSync('.github/workflows/' + file, 'utf8'));
      const jobs = Object.entries(workflow.jobs) as Array<[string, Record<string, any>]>;
      const hosted = jobs.filter(([, job]) => job['runs-on']);
      expect(hosted.length).toBeGreaterThan(0);
      for (const [name, job] of hosted) {
        const supportedBrowser =
          (file === 'ci.yml' &&
            [
              'build',
              'live-e2e',
              'css-beats-e2e',
              'css-beats-components',
              'diamond-playfield-e2e',
              'playwright_browser_cache',
            ].includes(name)) ||
          (file === 'post-deploy-e2e.yml' &&
            [
              'private-record-client-proof',
              'hero-celebration-proof',
              'desktop-table-layout-proof',
              'stats-pagination-proof',
              'plo-lightning-lifecycle-proof',
              'production-e2e',
              'production-e2e-sweep-shard',
              'live-table-e2e',
              'club-channel-lifecycle-e2e',
            ].includes(name));
        const expected =
          file === 'ci.yml' && name === 'accounting_postgres'
            ? '$' + "{{ matrix.shard == 2 && 'ubuntu-24.04' || 'ubuntu-latest' }}"
            : supportedBrowser
              ? 'ubuntu-24.04'
              : 'ubuntu-latest';
        expect(job['runs-on']).toBe(expected);
        expect(job['runs-on']).not.toMatch(/ca-linux|self-hosted|vars\./);
      }
    }
    const publishing = YAML.parse(readFileSync('.github/workflows/publish-club-arena.yml', 'utf8'));
    const client = YAML.parse(
      readFileSync('.github/workflows/publish-club-arena-client.yml', 'utf8')
    );
    for (const job of [
      ci.jobs.typecheck_compile,
      ci.jobs.unit_shards,
      ci.jobs.build,
      client.jobs['client-tests'],
      client.jobs['build-and-store'],
    ])
      expect(job['continue-on-error']).toBeUndefined();
    expect(ci.jobs.unit_shards.env.VITEST_MAX_THREADS).toBe(8);
    expect(client.jobs['client-tests'].env.VITEST_MAX_THREADS).toBe(8);
    expect(publishing.jobs.production.concurrency).toEqual({
      group: 'publish-club-arena-production',
      'cancel-in-progress': false,
      queue: 'max',
    });
  });

  it('keeps live-table browser verification on the supported fixed hosted image', () => {
    const workflow = YAML.parse(readFileSync('.github/workflows/post-deploy-e2e.yml', 'utf8'));
    const liveTable = workflow.jobs['live-table-e2e'];
    expect(liveTable['runs-on']).toBe('ubuntu-24.04');
    expect(liveTable['continue-on-error']).toBeUndefined();
  });

  it('defaults required native qualification to the approved standard hosted profile', () => {
    for (const job of ['accounting_postgres', 'server_shards']) {
      expect(ci.jobs[job]['runs-on']).toBe(
        job === 'accounting_postgres'
          ? '$' + "{{ matrix.shard == 2 && 'ubuntu-24.04' || 'ubuntu-latest' }}"
          : 'ubuntu-latest'
      );
      expect(ci.jobs[job]['continue-on-error']).toBeUndefined();
      expect(allShards(ci.jobs[job].strategy.matrix.shard)).toEqual(
        job === 'accounting_postgres'
          ? [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] // 2026-12-25: fourteen (tests/engine-tests-are-dealt-by-time.law.test.ts).
          : [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]
      );
      expect(ci.jobs[job].strategy['fail-fast']).toBe(false);
    }
    const route = new Function(
      'matrix',
      `return (${ci.jobs.accounting_postgres['runs-on'].slice(3, -2)});`
    );
    for (const shard of allShards(ci.jobs.accounting_postgres.strategy.matrix.shard))
      expect(route({ shard })).toBe(shard === 2 ? 'ubuntu-24.04' : 'ubuntu-latest');
    expect(ci.jobs.accounting_postgres['timeout-minutes']).toBe(100);
    expect(ci.jobs.server_shards['timeout-minutes']).toBe(80);
    expect(ci.jobs.server.needs).toContain('accounting_postgres');
    expect(ci.jobs.server.needs).toContain('server_shards');
  });

  it('keeps the required native fixture callee on the same fixed hosted profile', () => {
    const job = YAML.parse(
      readFileSync('.github/workflows/component-fixture-native-smoke.yml', 'utf8')
    ).jobs['native-smoke'];
    expect(job['runs-on']).toBe('ubuntu-24.04');
    expect(job['timeout-minutes']).toBe('${{ inputs.connected_ui_observations && 120 || 55 }}');
    const budget = new Function('inputs', `return (${job['timeout-minutes'].slice(3, -2)});`);
    expect(budget({ connected_ui_observations: false })).toBe(55);
    expect(budget({})).toBe(55);
    expect(budget({ connected_ui_observations: true })).toBe(120);
    expect(job['continue-on-error']).toBeUndefined();
    expect(ci.jobs.fixture_native.uses).toBe(
      './.github/workflows/component-fixture-native-smoke.yml'
    );
    expect(ci.jobs.typecheck.needs).toContain('fixture_native');
  });

  it('names every browser spec once across the built-client job and the components job, without waivers', () => {
    const components = ci.jobs['css-beats-components'];
    expect(browser.strategy).toEqual({ 'fail-fast': false, matrix: { shard: [1, 2, 3, 4, 5] } });
    expect(components.strategy).toEqual({
      'fail-fast': false,
      matrix: {
        shard:
          "${{ fromJSON(needs.changes.outputs.component_shards || '[1,2,3,4,5,6,7,8,9,10,11]') }}",
      },
    });
    expect(browser['timeout-minutes']).toBe(60);
    expect(components['timeout-minutes']).toBe(45);
    const specs: string[] = [];
    for (const job of [browser, components]) {
      expect(job['continue-on-error']).toBeUndefined();
      const beats = job.steps.find((value: { id?: string }) => value.id === 'css-beats');
      expect(beats.run).toContain('node scripts/ci/ui-test-selection.mjs browser ');
      expect(beats.run).toContain('--project=chromium --project=webkit-footer');
      expect(beats.run).toContain('--retries=1');
      expect(beats.run).not.toContain('--grep');
      expect(beats.run).not.toContain('--pass-with-no-tests');
      specs.push(...beats.run.match(/tests\/e2e\/[\w./-]+\.spec\.ts/g));
      // Only a first try that a second one answers for may fail (2026-12-26).
      for (const value of job.steps)
        if (value['continue-on-error'])
          expect(
            job.steps.some((next: { if?: string }) =>
              next.if?.startsWith(`steps.${value.id}.outcome `)
            ),
            value.name
          ).toBe(true);
      const evidence = job.steps.find(
        (value: { name?: string }) => value.name === 'Preserve failed CSS beat browser evidence'
      );
      expect(evidence.if).toContain("steps.css-beats.outcome == 'failure'");
      expect(evidence.with.name).toContain('${{ matrix.shard }}');
      expect(evidence.with.path).toBe('test-results/');
    }
    // One machine runs the built-client beats, unsharded; eleven share the rest.
    const built = browser.steps.find((value: { id?: string }) => value.id === 'css-beats');
    expect(built.if).toBe('matrix.shard == 2');
    expect(built.run).not.toContain('--shard');
    const dealt = components.steps.find((value: { id?: string }) => value.id === 'css-beats');
    expect(dealt.if).toBeUndefined();
    expect(dealt.run.trim()).toMatch(
      /--shard=\$\{\{ matrix\.shard \}\}\/\$\{\{ strategy\.job-total \}\}$/
    );
    expect(specs).toHaveLength(40);
    expect(new Set(specs).size).toBe(40);
    for (const spec of [
      'tests/e2e/table-proportions.spec.ts',
      'tests/e2e/css/club-data-report.spec.ts',
      'tests/e2e/css/table-surfaces-wear-smarterdesign.spec.ts',
      'tests/e2e/live-hand-and-high-dpi-hardening.spec.ts',
      'tests/e2e/css/a-click-reaches-every-chip-amount.spec.ts',
      'tests/e2e/css/a-private-match-waits-on-its-own-page.spec.ts',
      'tests/e2e/css/every-button-of-the-waiting-page-takes-a-tap.spec.ts',
      'tests/e2e/css/every-button-on-a-lobby-card-takes-a-tap.spec.ts',
    ])
      expect(specs).toContain(spec);
  });

  it('retains the portrait consumer for any focused presentation change', async () => {
    const { browserSpecs } = await import('../../scripts/ci/ui-test-selection.mjs');
    const portraitSpec = 'tests/e2e/table-proportions.spec.ts';
    expect(
      browserSpecs(process.cwd(), ['src/unrelated-presentation.module.css'], [portraitSpec])
    ).toEqual([portraitSpec]);
  });

  it('partitions every Diamond case across three isolated single-worker VMs', () => {
    const diamond = ci.jobs['diamond-playfield-e2e'];
    const cases = readFileSync('tests/e2e/css/diamond-games-playfield.spec.ts', 'utf8');
    expect(cases).toContain("test.describe.configure({ mode: 'parallel', timeout: 180_000 });");
    expect(diamond.strategy).toEqual({ 'fail-fast': false, matrix: { shard: [1, 2, 3] } });
    expect(diamond['timeout-minutes']).toBe(50);
    expect(diamond['continue-on-error']).toBeUndefined();
    const run = diamond.steps.find((value: { id?: string }) => value.id === 'diamond-playfield');
    expect(run.if).toBeUndefined();
    expect(run.run).toContain(
      'tests/e2e/css/diamond-games-playfield.spec.ts --project=chromium --workers=1 --reporter=line,json --retries=1 --shard=${{ matrix.shard }}/3'
    );
    for (const value of diamond.steps) expect(value['continue-on-error']).toBeUndefined();
    expect(
      diamond.steps.find(
        (value: { name?: string }) =>
          value.name === 'Name every Diamond playfield case that passed only on retry'
      ).if
    ).toContain("steps.diamond-playfield.outcome == 'failure'");
    const evidence = diamond.steps.find(
      (value: { name?: string }) =>
        value.name === 'Preserve failed Diamond playfield browser evidence'
    );
    expect(evidence.with.name).toContain('${{ matrix.shard }}');
    expect(evidence.with.path).toBe('test-results/');
  });

  it('executes every independent financial, Studio and enrollment gate exactly once', () => {
    for (const [name, command, shard] of [
      [
        'Table Studio real-component purchase, sync, and accessibility gate',
        'npm run test:e2e:customization',
        5,
      ],
      ['Insurance and Rabbit Hunt 375px decision gate', 'npm run test:e2e:financial-decisions', 1],
      ['Push enrollment opt-in browser gate', 'npm run test:e2e:push-enrollment', 5],
    ]) {
      const matching = browser.steps.filter((value: { run?: string }) => value.run === command);
      expect(matching).toHaveLength(1);
      expect(step(name)).toBe(matching[0]);
      expect(matching[0].if).toBe(`matrix.shard == ${shard}`);
      expect(matching[0]['continue-on-error']).toBeUndefined();
      expect(matching[0]['timeout-minutes']).toBeUndefined();
    }
    expect(step('Stop the shared preview').if).toBe('always()');
  });

  it('keeps the required aggregate dependent on the entire matrix and Diamond and refuses every non-success result', () => {
    expect(gate.needs).toEqual([
      'changes',
      'css-beats-e2e',
      'css-beats-components',
      'diamond-playfield-e2e',
    ]);
    expect(checkName(gate.name)).toBe('CSS Beat E2E (multi-table + animations)');
    expect(gate.if).toContain('always()');
    // It starts whatever the classifier said, and answers for itself (2027-01-01).
    expect(gate.if).not.toContain('needs.changes.outputs.src');
    expect(gate['timeout-minutes']).toBe(5);
    expect(gate['continue-on-error']).toBeUndefined();
    const judge = gate.steps.find(
      (value: { name?: string }) => value.name === 'Both halves passed'
    );
    expect(judge.env).toEqual({
      BEATS_RESULT: '${{ needs.css-beats-e2e.result }}',
      COMPONENTS_RESULT: '${{ needs.css-beats-components.result }}',
      PLAYFIELD_RESULT: '${{ needs.diamond-playfield-e2e.result }}',
      BEATS_DUE:
        "${{ needs.changes.result != 'success' || needs.changes.outputs.browser_tier != 'simple' }}",
      COMPONENTS_DUE:
        "${{ needs.changes.result != 'success' || needs.changes.outputs.component_shards != '[]' }}",
      PLAYFIELD_DUE:
        "${{ needs.changes.result != 'success' || needs.changes.outputs.playfield != 'false' }}",
      NO_CLIENT_FILE:
        "${{ needs.changes.result == 'success' && needs.changes.outputs.src == 'false' }}",
      // True only on a light pull request run (a-light-pull-request-is-tested-in-the-merge-queue.law.test.ts).
      // Unset, as below, every result but success is refused as before.
      LIGHT_DEFERRED:
        "${{ github.event_name == 'pull_request' && needs.changes.result == 'success' && needs.changes.outputs.light == 'true' && needs.changes.outputs.draft != 'true' && needs.changes.outputs.head_current != 'false' }}",
    });
    for (const result of ['success', 'failure', 'cancelled', 'skipped', '', 'unknown']) {
      for (const field of ['BEATS_RESULT', 'COMPONENTS_RESULT', 'PLAYFIELD_RESULT']) {
        const run = spawnSync('bash', ['-e', '-c', judge.run], {
          encoding: 'utf8',
          env: {
            ...process.env,
            BEATS_RESULT: 'success',
            COMPONENTS_RESULT: 'success',
            PLAYFIELD_RESULT: 'success',
            [field]: result,
          },
        });
        expect(run.status, run.stderr).toBe(result === 'success' ? 0 : 1);
      }
    }
  });
});

/**
 * On the Mac Studio, throwaway files belong on the external SSD, never the
 * internal disk. The test used to throw unless the caller had already pointed
 * TMPDIR there, so every local sweep from an ordinary shell reported eleven
 * false failures. It now places its own scratch in a dedicated folder on the
 * SSD (each run gets a unique mkdtemp directory, removed afterwards) and only
 * refuses when that volume is not mounted at all.
 */
const SSD_AGENT_WORK = '/Volumes/SmarterWork/agent-work';
function scratchParent(): string {
  if (process.platform !== 'darwin' || tmpdir().startsWith(`${SSD_AGENT_WORK}/`)) return tmpdir();
  if (!existsSync(SSD_AGENT_WORK)) throw Error('Owned external SSD TMPDIR required');
  const parent = join(SSD_AGENT_WORK, 'test-scratch-browser-reserve');
  mkdirSync(parent, { recursive: true });
  return parent;
}

function reserve(free: string, fail = false, failRemove = false) {
  const root = mkdtempSync(join(scratchParent(), 'browser-reserve-'));
  const sdk = join(root, 'sdk');
  const bin = join(root, 'bin');
  const trace = join(root, 'trace');
  mkdirSync(sdk);
  mkdirSync(bin);
  writeFileSync(
    join(bin, 'df'),
    '#!/bin/bash\nif [ "$1" = -Pk ]; then\n [ "$FAIL_DF" = false ] || exit 23\n printf "Filesystem 1024-blocks Used Available Capacity Mounted\\nfixture 999999999 1 %s 1%% /\\n" "$FREE_TEST"\nelse\n echo fixture-capacity\nfi\n',
    { mode: 0o755 }
  );
  writeFileSync(
    join(bin, 'sudo'),
    '#!/bin/bash\nprintf "%s\\n" "$*" >> "$TRACE_TEST"\ncase "$1" in\n rm) [ "$2" = -rf ] && [ "$3" = -- ] && [ "$4" = "$SDK_TEST" ] || exit 82; [ "$FAIL_RM" = false ] || exit 24; /bin/rm -rf -- "$SDK_TEST" ;;\n *) exit 83 ;;\nesac\n',
    { mode: 0o755 }
  );
  try {
    const source = step('Reserve disk for browser checks').run;
    expect(source.match(/\/usr\/local\/lib\/android\/sdk/g)).toHaveLength(2);
    const result = spawnSync('bash', ['-c', source.replaceAll('/usr/local/lib/android/sdk', sdk)], {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        FREE_TEST: free,
        FAIL_DF: String(fail),
        FAIL_RM: String(failRemove),
        SDK_TEST: sdk,
        TRACE_TEST: trace,
      },
    });
    return {
      status: result.status,
      exists: existsSync(sdk),
      calls: existsSync(trace)
        ? readFileSync(trace, 'utf8')
            .trim()
            .split('\n')
            .map((line) => line.replaceAll(sdk, 'SDK'))
        : [],
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

// 89128960 KiB is the 85 GiB a standard hosted runner starts with (2026-12-24).
it.each(['41943040', '89128960', '386924544', '041943040'])(
  'proven ample capacity %s avoids SDK cleanup',
  (free) => {
    expect(reserve(free)).toEqual({ status: 0, exists: true, calls: [] });
  }
);
it.each(['41943039', '0', '', 'unknown', '-1', '1.2'])(
  'low or unreadable capacity %s retains the exact SDK cleanup',
  (free) => {
    expect(reserve(free)).toEqual({
      status: 0,
      exists: false,
      calls: ['rm -rf -- SDK'],
    });
  }
);
it('does not turn a failed capacity read into an ample-capacity success', () => {
  expect(reserve('386924544', true)).toEqual({ status: 23, exists: true, calls: [] });
});

it('does not turn failed SDK cleanup into a successful capacity reservation', () => {
  expect(reserve('0', false, true)).toEqual({
    status: 24,
    exists: true,
    calls: ['rm -rf -- SDK'],
  });
});

describe('eight client shards retain the required verdict and unchanged safeguards', () => {
  it('partitions the same selector inventory across eight distinct standard hosted runners', () => {
    const shards = ci.jobs.unit_shards;
    expect(shards.strategy).toEqual({
      'fail-fast': false, // every failure in one round (2026-12-27)
      matrix: {
        shard: "${{ fromJSON(needs.changes.outputs.unit_shards || '[1,2,3,4,5,6,7,8]') }}",
      },
    });
    expect(ci.jobs.changes.outputs.unit_shards).toBe(
      '${{ steps.plan.outputs.unit_shards || steps.tier.outputs.unit_shards }}'
    );
    expect(shards.env.VITEST_MAX_THREADS).toBe(8);
    expect(shards['timeout-minutes']).toBe(30);
    expect(
      shards.steps.find((value: { name: string }) => value.name === 'Run Test Suite').run
    ).toBe(
      'node scripts/ci/ui-test-selection.mjs unit --shard=${{ matrix.shard }}/${{ strategy.job-total }}'
    );
    expect(shards.steps.find((value: { name: string }) => value.name === 'Report').run).toContain(
      'Client Unit Tests - shard ${{ matrix.shard }}/${{ strategy.job-total }}'
    );
    expect(ci.jobs.unit.needs).toEqual(['changes', 'unit_shards']);
    // It stands aside only when the one machine of a simple change answered under this very name
    // (tests/a-simple-change-waits-for-few-machines.law.test.ts).
    expect(admission(ci.jobs.unit.if)).toBe(
      "always() && !(needs.changes.result == 'success' && needs.changes.outputs.tier == 'simple' && " +
        "(needs.unit_shards.result == 'success' || needs.unit_shards.result == 'failure'))"
    );
    expect(checkName(ci.jobs.unit.name)).toBe('Client Unit Tests (vitest)');
  });

  it.each(['success', 'failure', 'cancelled', '', 'skipped'])(
    'the actual eight-shard aggregate preserves result %s without hiding a failed shard',
    (result) => {
      const root = mkdtempSync(join(tmpdir(), 'client-eight-verdict-'));
      try {
        const judge = ci.jobs.unit.steps.find(
          (value: { name: string }) => value.name === 'Every shard passed'
        );
        expect(judge.run).toContain('Every selected shard passed.');
        const run = spawnSync(
          'bash',
          [
            '-e',
            '-c',
            judge.run
              .replace('${{ needs.unit_shards.result }}', result)
              .replace('${{ github.event_name }}', 'pull_request')
              .replaceAll('${{ needs.changes.result }}', 'success')
              .replaceAll('${{ needs.changes.outputs.src }}', 'false')
              .replaceAll('${{ needs.changes.outputs.tests }}', 'true')
              .replaceAll('${{ needs.changes.outputs.unit_shards }}', '[1,2,3,4,5,6,7,8]'),
          ],
          {
            encoding: 'utf8',
            env: { ...process.env, GITHUB_STEP_SUMMARY: join(root, 'summary') },
          }
        );
        expect(run.status, run.stderr).toBe(result === 'success' ? 0 : 1);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  );

  it('proves presentation scope after dependencies and before judging unchanged bitmap inputs', () => {
    const steps = ci.jobs.typecheck_compile.steps;
    const index = (name: string) =>
      steps.findIndex((value: { name: string }) => value.name === name);
    const proof = steps.findIndex((value: { id?: string }) => value.id === 'compile_scope');
    expect(proof).toBeGreaterThan(index('Install Dependencies'));
    expect(proof).toBeLessThan(index('No asset ships a white matte'));
    expect(steps[proof].env.CI_HEAD_SHA).toBe('${{ github.sha }}');
    expect(steps[proof]['continue-on-error']).toBeUndefined();
    expect(
      steps[index('The matte baseline is a record, not a list of excuses')].if
    ).toBeUndefined();
    expect(
      ci.jobs.source_windows.steps.find(
        (value: { name: string }) => value.name === 'No asset ships a white matte'
      ).if
    ).toBeUndefined();
  });

  it.each([
    ['No asset ships a white matte', 'typecheck_compile'],
    ['Evaluate fleet throughput against live dealing capacity', 'typecheck_fleet_throughput'],
  ] as const)('%s runs unless GitHub recognizes the positive proof', (name, jobName) => {
    const guarded = ci.jobs[jobName].steps.find((value: { name: string }) => value.name === name);
    const key =
      name === 'No asset ships a white matte' ? 'presentation_only' : 'alert_rules_unchanged';
    // The matte scan also needs a changed picture (change-tier.mjs, 2026-12-27).
    const images = " && steps.tier.outputs.images != 'false'";
    expect(guarded.if).toBe(
      `steps.compile_scope.outputs.${key} != 'true'${key === 'presentation_only' ? images : ''}`
    );
    const evaluate = new Function('steps', `return (${guarded.if});`);
    for (const [presentation, expected] of [
      [undefined, true],
      ['', true],
      ['false', true],
      ['FALSE', true],
      ['unknown', true],
      ['true?', true],
      ['true', false],
      ['TRUE', false],
    ] as const) {
      // GitHub compares expression strings without case; JavaScript does not.
      const output = typeof presentation === 'string' ? presentation.toLowerCase() : presentation;
      expect(
        evaluate({ compile_scope: { outputs: { [key]: output } }, tier: { outputs: {} } })
      ).toBe(expected);
    }
  });
});

describe('one exact-run disposable browser artifact', () => {
  const producer = ci.jobs['css-beats-build'];
  const seal = producer.steps.find(
    (s: { name?: string }) => s.name === "Seal this run's browser build"
  );
  const verify = step("Verify this run's browser build");

  it('retains admission, free runners, same-run identity and a separate production build', () => {
    expect(producer.if.trim()).toBe(
      browser.if.trim() +
        " && needs.changes.outputs.server == 'true'" +
        " && needs.changes.outputs.listed_client_only != 'true'"
    );
    expect(producer.needs).toBe('changes');
    expect(browser.needs).toEqual(['changes', 'css-beats-build']);
    expect(producer['runs-on']).toBe('ubuntu-latest');
    expect(producer.strategy).toBeUndefined();
    expect(producer['continue-on-error']).toBeUndefined();
    const upload = producer.steps.find(
      (s: { uses?: string }) => s.uses === pinned('actions/upload-artifact@v4')
    );
    const download = step("Download this run's browser build");
    expect(producer.outputs.artifact_name).toBe('${{ steps.browser_build.outputs.artifact_name }}');
    expect(seal.id).toBe('browser_build');
    expect(seal.env.BROWSER_ARTIFACT_NAME).toBe(
      'browser-harness-${{ github.run_id }}-${{ github.run_attempt }}-${{ github.sha }}'
    );
    expect(upload.with.name).toBe('${{ steps.browser_build.outputs.artifact_name }}');
    expect(download.with).toEqual({
      name: '${{ needs.css-beats-build.outputs.artifact_name }}',
      path: 'dist',
    });
    expect(upload.with['retention-days']).toBe(1);
    expect(upload.with['include-hidden-files']).toBe(true);
    expect(upload.with['if-no-files-found']).toBe('error');
    // A client file a server test reads builds in the shard, like any client change (2026-12-25).
    const ownBuild =
      "needs.changes.outputs.server != 'true' || needs.changes.outputs.listed_client_only == 'true'";
    expect(step('Build this commit').if).toBe(ownBuild);
    expect(step('Cache optimized dist media').if).toBe(ownBuild);
    expect(download.if).toBe(
      "needs.changes.outputs.server == 'true' && needs.changes.outputs.listed_client_only != 'true'"
    );
    expect(verify.if).toBe(download.if);
    expect(
      producer.steps.filter((s: { run?: string }) => s.run === 'npm run build:ci')
    ).toHaveLength(1);
    expect(ci.jobs.build.needs).not.toContain('css-beats-build');
    for (const s of producer.steps) expect(s['continue-on-error']).toBeUndefined();
  });

  it.each([undefined, '', 'false', 'unknown', 'true', 'TRUE'])(
    'chooses exactly one build source for classifier output %s',
    (value) => {
      const output = typeof value === 'string' ? value.toLowerCase() : value;
      const needs = { changes: { outputs: { server: output } } };
      const evaluate = (condition: string) =>
        new Function('needs', `return (${condition});`)(needs);
      const local = evaluate(step('Build this commit').if);
      const artifact = evaluate(step("Download this run's browser build").if);
      expect(Number(local) + Number(artifact)).toBe(1);
      expect(artifact).toBe(output === 'true');
      expect(evaluate(verify.if)).toBe(artifact);
    }
  );

  it('retains the producer attempt when only consumers are retried and refuses absent or foreign output', () => {
    const guard = step("Require the producer's browser artifact");
    expect(guard.if).toBe(
      "needs.changes.outputs.server == 'true' && needs.changes.outputs.listed_client_only != 'true'"
    );
    const download = step("Download this run's browser build");
    expect(browser.steps.indexOf(guard) + 1).toBe(browser.steps.indexOf(download));
    expect(download.with.name).not.toContain('github.run_attempt');
    expect(guard.env.BROWSER_ARTIFACT_NAME).toBe(download.with.name);
    const root = mkdtempSync(join(tmpdir(), 'browser-artifact-attempt-'));
    try {
      const head = spawnSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
      const gitDir = spawnSync('git', ['rev-parse', '--absolute-git-dir'], {
        encoding: 'utf8',
      }).stdout.trim();
      mkdirSync(join(root, 'dist'));
      writeFileSync(join(root, 'dist/index.html'), '<main>retry fixture</main>');
      writeFileSync(
        join(root, 'dist/ca-provenance.json'),
        JSON.stringify({ validationOnly: true, commit: head })
      );
      const output = join(root, 'outputs');
      const name = `browser-harness-123-1-${head}`;
      const env = {
        ...process.env,
        EXPECTED_SHA: head,
        EXPECTED_RUN_ID: '123',
        GIT_DIR: gitDir,
        RUNNER_TEMP: root,
        GITHUB_OUTPUT: output,
        BROWSER_ARTIFACT_NAME: name,
      };
      const run = (script: string, overrides = {}) =>
        spawnSync('bash', ['-c', script], {
          cwd: root,
          encoding: 'utf8',
          env: { ...env, ...overrides },
        });
      expect(run(seal.run).status).toBe(0);
      expect(readFileSync(output, 'utf8').trim()).toBe(`artifact_name=${name}`);
      for (const attempt of ['1', '2', '3']) {
        // GitHub retains successful producer outputs on failed-jobs-only retries.
        const result = run(guard.run, { GITHUB_RUN_ATTEMPT: attempt });
        expect(result.status, result.stderr).toBe(0);
        expect(run(verify.run).status).toBe(0);
      }
      for (const name of [
        '',
        `browser-harness-124-1-${head}`,
        `browser-harness-123-1-${'0'.repeat(40)}`,
      ])
        expect(run(guard.run, { BROWSER_ARTIFACT_NAME: name }).status).not.toBe(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.each([
    'valid',
    'changed',
    'missing',
    'extra',
    'wrong-sha',
    'production',
    'symlink',
    'wrong-provenance',
  ])('verifies the actual transferred bytes: %s', (mutation) => {
    const root = mkdtempSync(join(tmpdir(), 'browser-artifact-'));
    try {
      mkdirSync(join(root, 'dist'));
      const head = spawnSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
      // Read-only Git identity of this checkout; the isolated fixture never writes Git state.
      const gitDir = spawnSync('git', ['rev-parse', '--absolute-git-dir'], {
        encoding: 'utf8',
      }).stdout.trim();
      writeFileSync(join(root, 'dist/index.html'), '<main>browser fixture</main>');
      writeFileSync(
        join(root, 'dist/ca-provenance.json'),
        JSON.stringify({ validationOnly: true, commit: head })
      );
      const run = (command: string) =>
        spawnSync('bash', ['-c', command], {
          cwd: root,
          encoding: 'utf8',
          env: {
            ...process.env,
            EXPECTED_SHA: head,
            RUNNER_TEMP: root,
            GIT_DIR: gitDir,
            BROWSER_ARTIFACT_NAME: `browser-harness-123-1-${head}`,
            GITHUB_OUTPUT: join(root, 'outputs'),
          },
        });
      const sealed = run(seal.run);
      expect(sealed.status, sealed.stderr).toBe(0);
      if (mutation === 'changed') writeFileSync(join(root, 'dist/index.html'), 'changed');
      if (mutation === 'missing') rmSync(join(root, 'dist/index.html'));
      if (mutation === 'extra') writeFileSync(join(root, 'dist/unsealed.js'), 'extra');
      if (mutation === 'wrong-sha')
        writeFileSync(join(root, 'dist/.browser-build-sha'), '0'.repeat(40));
      if (mutation === 'production')
        writeFileSync(
          join(root, 'dist/ca-provenance.json'),
          JSON.stringify({ validationOnly: false, commit: head })
        );
      if (mutation === 'symlink') symlinkSync('index.html', join(root, 'dist/link.html'));
      if (mutation === 'wrong-provenance')
        writeFileSync(
          join(root, 'dist/ca-provenance.json'),
          JSON.stringify({ validationOnly: true, commit: '0'.repeat(40) })
        );
      const checked = run(verify.run);
      expect(checked.status, checked.stderr).toBe(mutation === 'valid' ? 0 : 1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
