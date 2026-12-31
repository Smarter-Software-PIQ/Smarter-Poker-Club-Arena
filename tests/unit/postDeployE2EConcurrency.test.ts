import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const workflow = readFileSync(
  resolve(__dirname, '../../.github/workflows/post-deploy-e2e.yml'),
  'utf8'
);
const realtimeCertification = readFileSync(
  resolve(__dirname, '../e2e/production-customization-realtime.spec.ts'),
  'utf8'
);
const gameplayCertification = readFileSync(
  resolve(__dirname, '../e2e/gameplay-customization-runtime.spec.ts'),
  'utf8'
);
const appearanceObservation = readFileSync(
  resolve(__dirname, '../e2e/support/appearanceRealtimeObservation.ts'),
  'utf8'
);
const oneShotRequestGate = readFileSync(
  resolve(__dirname, '../e2e/support/oneShotRequestGate.ts'),
  'utf8'
);

describe('post-deploy E2E concurrency', () => {
  it('runs only after exact publish proof or a successful safe stand-down', () => {
    expect(workflow).toContain('publication-gate:');
    expect(workflow).toContain('timeout 30s node scripts/ci/read-publisher-jobs.mjs');
    expect(
      readFileSync(resolve(__dirname, '../../scripts/ci/read-publisher-jobs.mjs'), 'utf8')
    ).toContain('jobs?filter=latest&per_page=30&page=${page}');
    expect(workflow).toContain("publisherJob(entry, 'publish-to-origin')");
    expect(workflow).toContain(
      "entry?.name === 'Stand down if the origin already serves a newer bundle'"
    );
    expect(workflow).toContain(
      "entry?.name === 'Publish through the host-owned immutable transaction'"
    );
    expect(workflow).toContain("entry?.name === 'Verify the origin serves this bundle'");
    expect(workflow).toContain("origin.conclusion === 'success'");
    expect(workflow).toContain("proofs[0].conclusion === 'success'");
    expect(workflow).toContain("publishes[0].conclusion === 'skipped'");
    expect(workflow).toContain("proofs[0].conclusion === 'skipped'");
    expect(workflow).toContain("process.env.SOURCE_CONCLUSION === 'cancelled'");
    expect(workflow).toContain('const cancelledBeforeTransaction');
    expect(workflow).not.toContain('should_run=false');
    expect(workflow).toContain(
      'The source run neither proved a Hetzner web publish nor completed a safe forward stand-down.'
    );
    expect(workflow).toContain("fs.appendFileSync(output, 'should_run=true\\n')");
    expect(workflow).toContain('needs: publication-gate');
    expect(workflow).toContain("if: needs.publication-gate.outputs.should_run == 'true'");
  });

  it('still serializes genuine production checks so authenticated writes cannot overlap', () => {
    const productionJob = workflow.slice(workflow.indexOf('  production-e2e:'));
    const concurrency = productionJob.match(/concurrency:\n([\s\S]*?)\n\s+steps:/)?.[1] ?? '';

    expect(concurrency).toContain('cancel-in-progress: false');
    expect(concurrency).toContain(
      "group: ${{ needs.publication-gate.outputs.club_data == 'true' && 'post-deploy-e2e-club-data' || needs.publication-gate.outputs.cash_observation == 'true' && 'post-deploy-e2e-cash-observation' || 'post-deploy-e2e-production' }}"
    );
    expect(concurrency).not.toContain('manual-');
  });

  it('fails closed on malformed, unknown, or divergent live provenance', () => {
    expect(workflow).toContain('production-e2e-provenance.mjs build-info');
    expect(workflow).toContain('[[ "$LIVE" =~ ^[0-9a-f]{40}$ ]]');
    expect(workflow).toContain('git fetch --no-tags origin "$LIVE" --depth=1');
    expect(workflow).toContain('production-e2e-provenance.mjs lineage "$LIVE" "$HERE"');
    expect(workflow).not.toContain(
      'git fetch --no-tags origin "$LIVE" --depth=1 2>/dev/null || true'
    );
    expect(workflow).not.toContain('::warning::deployed sha');
    expect(workflow).not.toContain('specs left at $HERE');
  });

  it('runs stateful production contracts alone and never hides a first-attempt failure', () => {
    expect(workflow).not.toContain('--retries=1');
    expect(workflow.match(/--retries=0/g)?.length).toBeGreaterThanOrEqual(5);

    for (const spec of [
      'club-lobby.spec.ts',
      'production-customization-realtime.spec.ts',
      'production-customization-commerce.spec.ts',
      'production-daily-missions.spec.ts',
    ]) {
      expect(workflow).toMatch(
        new RegExp(`${spec.replaceAll('.', '\\.')}[\\s\\S]{0,120}--workers=1 --retries=0`)
      );
    }
    // Since 2026-12-17 the sweep runs in parallel shard jobs, each on its own
    // isolated account, and each shard stays one worker with no retries.
    const shardJob = workflow.slice(workflow.indexOf('  production-e2e-sweep-shard:'));
    const sweep = shardJob.slice(0, shardJob.indexOf('sweep_rc=$?'));
    expect(sweep).toContain('production-mobile-lobby-chrome.spec.ts');
    expect(sweep).toContain('production-row-channel-owners.spec.ts');
    expect(sweep).toContain(
      'run_suite sweep.json $SWEEP_SPECS --reporter=line,json --workers=1 --retries=0'
    );
    expect(sweep).not.toContain('--workers=2');
  });

  it('hard-deletes disposable realtime fixtures without restoring cosmetics first', () => {
    expect(realtimeCertification).not.toContain('restoreState(');
    expect(realtimeCertification).toContain(
      'cleanupTemporaryCustomizationAccount(environment, primaryAccount)'
    );
    expect(realtimeCertification).toContain(
      'cleanupTemporaryCustomizationAccount(environment, otherAccount)'
    );
    expect(realtimeCertification).toContain(
      '[customization-realtime] second player remained isolated'
    );
  });

  // A PUBLISHER THAT NEVER PUBLISHED IS NOT A DEFECT ON PRODUCTION.
  //
  // publish-club-arena cancels in progress when a newer merge arrives. Run
  // 36749429418 was cancelled while still queued and produced ZERO jobs, so
  // this gate read `Expected one latest publish-to-origin job, received 0`
  // and the certificate went red twice in thirty seconds (36749436277,
  // 36749498583) before a single browser started. These execute the gate's
  // ACTUAL node block against the payload shapes that produce each verdict.
  describe('the gate block itself, executed', () => {
    const script = (() => {
      const start = workflow.indexOf('node - "$JOBS_JSON"');
      const body = workflow.slice(
        workflow.indexOf('\n', start) + 1,
        workflow.indexOf('\n          NODE', start)
      );
      return body.replace(/^ {10}/gm, '');
    })();

    const verdict = (payload: unknown, sourceConclusion = 'success') => {
      const directory = mkdtempSync(join(tmpdir(), 'post-deploy-gate-'));
      const jobsFile = join(directory, 'jobs.json');
      const output = join(directory, 'output');
      writeFileSync(jobsFile, JSON.stringify(payload));
      writeFileSync(output, '');
      const run = spawnSync(process.execPath, ['-', jobsFile, output], {
        input: script,
        encoding: 'utf8',
        env: { ...process.env, SOURCE_CONCLUSION: sourceConclusion },
      });
      const result = {
        status: run.status,
        output: readFileSync(output, 'utf8'),
        stderr: run.stderr,
      };
      rmSync(directory, { recursive: true, force: true });
      return result;
    };

    const originJob = (publish: string, proof: string, standDown = 'success') => ({
      name: 'publish-to-origin',
      status: 'completed',
      conclusion: 'success',
      steps: [
        {
          name: 'Stand down if the origin already serves a newer bundle',
          status: 'completed',
          conclusion: standDown,
        },
        {
          name: 'Publish through the host-owned immutable transaction',
          status: 'completed',
          conclusion: publish,
        },
        { name: 'Verify the origin serves this bundle', status: 'completed', conclusion: proof },
      ],
    });

    it.each([
      ['a publisher cancelled before any job started', { total_count: 0, jobs: [] }],
      [
        'a publisher whose every job was cancelled or skipped',
        {
          total_count: 2,
          jobs: [
            { name: 'tests', conclusion: 'cancelled' },
            { name: 'x', conclusion: 'skipped' },
          ],
        },
      ],
    ])('stands down without a verdict for %s', (_label, payload) => {
      const result = verdict(payload);
      expect(result.status, result.stderr).toBe(0);
      // No should_run at all, so every downstream job skips and this run takes
      // no production lock. It is a non-event, not a pass and not a failure.
      expect(result.output).toBe('');
    });

    it('stands down the actual cancelled 41669512287 preparation without certifying production', () => {
      const completed = (name: string, conclusion = 'success') => ({
        name,
        status: 'completed',
        conclusion,
        steps: [] as { name: string }[],
      });
      // Provider shape: selected-source checkout cancelled, read-only build/tests
      // succeeded, both production callers skipped before nested writers existed.
      const jobs = [
        completed('publish-needed'),
        completed('client-publication / admit'),
        completed(
          'client-publication / Validate The Selected Client Publication Source',
          'cancelled'
        ),
        completed('build-record-gateway', 'skipped'),
        completed('production', 'skipped'),
        completed('client-publication / build-and-store'),
        ...Array.from({ length: 16 }, (_, i) =>
          completed(`client-publication / client-tests (${i + 1})`)
        ),
        completed('client-publication / production', 'skipped'),
      ];
      const payload = { total_count: jobs.length, jobs };
      const result = verdict(payload, 'cancelled');
      expect(result.status, result.stderr).toBe(0);
      expect(result.output).toBe(''); // A non-verdict, never should_run=true.
      expect(verdict(payload, 'success').status).toBe(1);
      for (const { index, replacement } of [
        { index: jobs.length - 1, replacement: completed('unknown-preparation') },
        {
          index: jobs.length - 1,
          replacement: completed('client-publication / production', 'success'),
        },
        {
          index: jobs.length - 1,
          replacement: {
            ...completed('client-publication / production', 'cancelled'),
            steps: [{ name: 'Started transaction' }],
          },
        },
        {
          index: 2,
          replacement: completed(
            'client-publication / Validate The Selected Client Publication Source',
            'failure'
          ),
        },
      ]) {
        const changed = jobs.map((job, i) => (i === index ? replacement : job));
        expect(new Set(changed.map((job) => job.name)).size).toBe(changed.length);
        const refused = verdict({ total_count: changed.length, jobs: changed }, 'cancelled');
        expect(refused.status, JSON.stringify(replacement)).toBe(1);
        expect(refused.output).toBe('');
      }
    });

    describe('stands down when nothing reached the origin (2026-11-06)', () => {
      const completed = (name: string, conclusion = 'success') => ({
        name,
        status: 'completed',
        conclusion,
        steps: [] as { name: string }[],
      });
      // Actual publisher 42334130968: nothing to publish, nothing built.
      const notNeeded = [
        completed('publish-needed'),
        completed('client-publication / admit'),
        completed('client-publication / Validate The Selected Client Publication Source'),
        completed('production', 'skipped'),
        completed('build-record-gateway', 'skipped'),
        completed('client-publication / build-and-store', 'skipped'),
        completed('client-publication / production', 'skipped'),
      ];
      // Actual publisher 42334609554 attempt 1: one client test failed,
      // three were cancelled, production never started.
      const failedTests = [
        completed('publish-needed'),
        completed('client-publication / admit'),
        completed('client-publication / Validate The Selected Client Publication Source'),
        completed('build-record-gateway', 'skipped'),
        completed('production', 'skipped'),
        completed('client-publication / build-and-store'),
        ...Array.from({ length: 16 }, (_, i) =>
          completed(
            `client-publication / client-tests (${i + 1})`,
            i === 8 ? 'failure' : [2, 9, 12].includes(i) ? 'cancelled' : 'success'
          )
        ),
        completed('client-publication / production', 'skipped'),
      ];
      const payloadOf = (jobs: ReturnType<typeof completed>[]) => ({
        total_count: jobs.length,
        jobs,
      });

      it('A: the actual 42346558084 payload, with its unexpanded skipped test matrix, is a non-verdict', () => {
        // Read verbatim from the provider (read-publisher-jobs.mjs): when
        // nothing is built the matrix never expands, so the job carries the
        // bare name. Certificate 42347060347 threw "received 0" on it.
        const actual = [
          completed('publish-needed'),
          completed('client-publication / Validate The Selected Client Publication Source'),
          completed('client-publication / admit'),
          completed('build-record-gateway', 'skipped'),
          completed('production', 'skipped'),
          completed('client-publication / build-and-store', 'skipped'),
          completed('client-publication / client-tests', 'skipped'),
          completed('client-publication / production', 'skipped'),
        ];
        const result = verdict(payloadOf(actual), 'success');
        expect(result.status, result.stderr).toBe(0);
        expect(result.output).toBe('');
        // An executed (non-skipped) test job means something was built.
        const ran = actual.map((job) =>
          job.name === 'client-publication / client-tests' ? completed(job.name) : job
        );
        expect(verdict(payloadOf(ran), 'success').status).toBe(1);
      });

      it('A: a publisher that decided no publish was needed is a non-verdict', () => {
        const result = verdict(payloadOf(notNeeded), 'success');
        expect(result.status, result.stderr).toBe(0);
        expect(result.output).toBe('');
      });

      it('B: a publisher that failed in preparation is a non-verdict', () => {
        const result = verdict(payloadOf(failedTests), 'failure');
        expect(result.status, result.stderr).toBe(0);
        expect(result.output).toBe('');
      });

      it('still refuses every shape that could hide a publish or a writer fault', () => {
        const swap = (jobs: ReturnType<typeof completed>[], name: string, next: object) =>
          jobs.map((job) => (job.name === name ? { ...job, ...next } : job));
        const refusals: Array<[string, ReturnType<typeof completed>[], string]> = [
          // A built bundle with production skipped on a "successful" run.
          [
            'built but unpublished success',
            swap(notNeeded, 'client-publication / build-and-store', { conclusion: 'success' }),
            'success',
          ],
          // Production executed a step: the origin may have moved.
          [
            'production started',
            swap(failedTests, 'client-publication / production', {
              conclusion: 'cancelled',
              steps: [{ name: 'Started transaction' }],
            }),
            'failure',
          ],
          // A failure that is not a known preparation job.
          [
            'unknown failed job',
            [...failedTests.slice(0, -1), completed('mystery-writer', 'failure')],
            'failure',
          ],
          // The production caller itself failed.
          [
            'production failed',
            swap(failedTests, 'client-publication / production', { conclusion: 'failure' }),
            'failure',
          ],
          // A failure shape is not admitted under a different source verdict.
          ['failed tests on a success source', failedTests, 'success'],
          ['no-publish shape on a failure source', notNeeded, 'failure'],
        ];
        for (const [label, jobs, conclusion] of refusals) {
          const refused = verdict(payloadOf(jobs), conclusion);
          expect(refused.status, label).toBe(1);
          expect(refused.output, label).toBe('');
        }
      });
    });

    it('still certifies a real publish and a safe forward stand-down', () => {
      for (const payload of [
        { total_count: 1, jobs: [originJob('success', 'success')] },
        { total_count: 1, jobs: [originJob('skipped', 'skipped')] },
      ]) {
        const result = verdict(payload);
        expect(result.status, result.stderr).toBe(0);
        expect(result.output).toBe('should_run=true\n');
      }
    });

    it('admits only complete successful runtime qualification with no origin transaction', () => {
      const retention = {
        name: 'retain-runtime',
        status: 'completed',
        conclusion: 'success',
        steps: [
          {
            name: 'Verify both origins still serve the qualified immutable runtime',
            status: 'completed',
            conclusion: 'success',
          },
          { name: 'Record qualified retained runtime', status: 'completed', conclusion: 'success' },
        ],
      };
      const skipped = {
        name: 'publish-to-origin',
        status: 'completed',
        conclusion: 'skipped',
        steps: [],
      };
      const valid = verdict({ total_count: 2, jobs: [retention, skipped] });
      expect(valid.status, valid.stderr).toBe(0);
      expect(valid.output).toBe('should_run=true\nretained=true\n');
      for (const payload of [
        { total_count: 3, jobs: [retention, skipped] },
        { jobs: [retention, skipped] },
        { total_count: 2, jobs: [retention, originJob('success', 'success')] },
        { total_count: 2, jobs: [{ ...retention, steps: retention.steps.slice(0, 1) }, skipped] },
      ])
        expect(verdict(payload).status).toBe(1);
    });

    // The stand-down must never become a way to skip certification when a
    // publish really happened. A source run holding jobs that actually ran,
    // with no publish-to-origin among them, is the renamed-job hole.
    it.each([
      [
        'jobs ran but none is publish-to-origin',
        {
          total_count: 1,
          jobs: [{ name: 'publish-to-hetzner', status: 'completed', conclusion: 'success' }],
        },
      ],
      ['the origin job failed', { total_count: 1, jobs: [originJob('failure', 'failure')] }],
      ['the jobs response is malformed', { total_count: 1 }],
    ])('still refuses %s', (_label, payload) => {
      expect(verdict(payload).status).toBe(1);
    });
  });

  it('rehydrates realtime settings with one bounded Studio navigation', () => {
    expect(realtimeCertification).not.toContain(
      "mobilePage.reload({ waitUntil: 'domcontentloaded' })"
    );
    expect(realtimeCertification).toContain('mobileStudio = await openStudio(mobilePage)');
    expect(realtimeCertification).toContain(
      "page.goto('./', { waitUntil: 'domcontentloaded', timeout: 60_000 })"
    );
    expect(realtimeCertification).toContain(
      '[customization-realtime] persisted appearance survived a device reload'
    );
    expect(realtimeCertification).toContain("pathname.endsWith('/rest/v1/user_theme_settings')");
    expect(realtimeCertification.indexOf('const hydrated = page.waitForResponse')).toBeLessThan(
      realtimeCertification.indexOf('await Promise.all([hydrated, open.click()])')
    );
    expect(realtimeCertification).toContain('await Promise.all([hydrated, open.click()])');
    expect(realtimeCertification).toContain("{ expectedLook: 'custom' }");
    expect(realtimeCertification).toContain(".getByText('Custom Mix', { exact: true })");
    expect(realtimeCertification).toContain(
      'await expectSelectedAppearanceTiles(mobileStudio, finalPrimary)'
    );
    expect(realtimeCertification).toContain('observeAppearanceRealtime(page, account.id)');
    expect(realtimeCertification).toContain(
      'The primary appearance channel never completed its private join.'
    );
    expect(appearanceObservation).toContain("frame.event === 'phx_join' && frame.ref");
    expect(appearanceObservation).toContain('socketState.pendingJoinRefs.has(frame.ref)');
    expect(appearanceObservation).toContain("page.on('request'");
    expect(appearanceObservation).toContain('request.isNavigationRequest()');
  });

  it('projects routed gameplay without depending on a currently live production game', () => {
    expect(gameplayCertification).toContain(
      "getByRole('button', { name: 'Open Table Studio', exact: true })"
    );
    expect(gameplayCertification).not.toContain("getByRole('button', { name: 'Open Studio' })");
    expect(gameplayCertification).toContain('readable table authorization anchor');
    expect(gameplayCertification).toContain(
      'arena:clubs!fk_tables_club_id(id,asset,is_platform,union_id)'
    );
    expect(gameplayCertification).toContain("is_deleted: 'eq.false'");
    expect(gameplayCertification).toContain("deleted_at: 'is.null'");
    expect(gameplayCertification).toContain("order: 'created_at.asc,id.asc'");
    expect(gameplayCertification).not.toContain("order: 'created_at.desc'");
    expect(gameplayCertification).toContain("name: 'Customization Certification Table'");
    expect(gameplayCertification).toContain("status: 'running'");
    expect(gameplayCertification).not.toContain("status: 'in.(waiting,running,active)'");
    expect(gameplayCertification).not.toContain("game_type: 'eq.cash'");
    expect(gameplayCertification).not.toContain("tournament_id: 'is.null'");
    expect(gameplayCertification).not.toContain(
      'The certification club has no readable live cash table for routed proof.'
    );
  });

  it('releases a held appearance write before expecting another browser to reconcile it', () => {
    const chooseStart = gameplayCertification.indexOf('async function chooseAppearance');
    const chooseEnd = gameplayCertification.indexOf('\nasync function readTheme', chooseStart);
    const chooseAppearance = gameplayCertification.slice(chooseStart, chooseEnd);

    expect(chooseStart).toBeGreaterThanOrEqual(0);
    expect(chooseEnd).toBeGreaterThan(chooseStart);
    expect(chooseAppearance).toContain('runWithOneShotRequestGate({');
    expect(chooseAppearance.indexOf('runWithOneShotRequestGate({')).toBeLessThan(
      chooseAppearance.indexOf('await expect(readerRoot)')
    );
    expect(oneShotRequestGate.indexOf('const persistedOutcome')).toBeLessThan(
      oneShotRequestGate.indexOf('gate.arm();')
    );
    expect(oneShotRequestGate).toContain('finally {');
    expect(oneShotRequestGate).toContain('gate.release();');
    expect(oneShotRequestGate.indexOf('await verifyImmediate();')).toBeLessThan(
      oneShotRequestGate.indexOf('gate.release();')
    );
    expect(oneShotRequestGate.indexOf('gate.release();')).toBeLessThan(
      oneShotRequestGate.indexOf('const outcome = await persistedOutcome;')
    );
    expect(gameplayCertification.match(/runWithOneShotRequestGate\(\{/g)).toHaveLength(3);
    expect(gameplayCertification).not.toContain('writerProfileGate.arm()');
    expect(gameplayCertification).not.toContain('writerProfileGate.release()');
  });
});

describe('explicit passive observation queue ownership', () => {
  const liveJob = workflow
    .slice(workflow.indexOf('  live-table-e2e:'))
    .split(/\n(?= {2}[a-z][\w-]*:)/)[0];
  const rawGroup = liveJob.match(/^\s+group: (.+)$/m)![1].trim();
  function group(
    eventName: string,
    optIn?: unknown,
    horseOptIn?: unknown,
    naturalAdmitted = false,
    boardAdmitted = false,
    engineSha = ''
  ): string {
    if (!rawGroup.startsWith('${{')) return rawGroup;
    const expression = rawGroup
      .slice(3, -2)
      .replaceAll('github.event.client_payload.mobile_multirun', 'optIn')
      .replaceAll('github.event.client_payload.horse_social', 'horseOptIn')
      .replaceAll('github.event_name', 'eventName')
      .replaceAll('needs.publication-gate.outputs.natural_addon', 'naturalOutput')
      .replaceAll('needs.publication-gate.outputs.natural_board_reveal', 'boardOutput')
      .replaceAll('needs.publication-gate.outputs.engine_trigger_sha', 'engineSha');
    return Function(
      'eventName',
      'optIn',
      'horseOptIn',
      'toJSON',
      'naturalOutput',
      'boardOutput',
      'engineSha',
      `return (${expression});`
    )(
      eventName,
      optIn,
      horseOptIn,
      (value: unknown) => JSON.stringify(value ?? null),
      String(naturalAdmitted),
      String(boardAdmitted),
      engineSha
    );
  }

  it('ordinary publication replacement cannot cancel a requested passive observation', () => {
    // GitHub keeps one running and one newest pending job PER GROUP.
    const slots = new Map<string, { running: string; pending?: string }>();
    const cancelled: string[] = [];
    function enqueue(
      name: string,
      event: string,
      flag?: unknown,
      horseFlag?: unknown,
      naturalAdmitted = false,
      boardAdmitted = false
    ) {
      const key = group(event, flag, horseFlag, naturalAdmitted, boardAdmitted);
      const slot = slots.get(key);
      if (!slot) slots.set(key, { running: name });
      else {
        if (slot.pending) cancelled.push(slot.pending);
        slot.pending = name;
      }
    }
    enqueue('ordinary-running', 'workflow_run');
    enqueue('explicit-multirun', 'repository_dispatch', true);
    enqueue('explicit-horse-social', 'repository_dispatch', undefined, true);
    enqueue('explicit-natural-addon', 'repository_dispatch', undefined, undefined, true);
    enqueue('explicit-natural-board', 'repository_dispatch', undefined, undefined, false, true);
    enqueue('new-publication', 'workflow_run');
    expect(cancelled).not.toContain('explicit-natural-board');
    expect([...slots.values()].some((slot) => slot.running === 'explicit-natural-board')).toBe(
      true
    );
    expect(cancelled).not.toContain('explicit-natural-addon');
    expect([...slots.values()].some((slot) => slot.running === 'explicit-natural-addon')).toBe(
      true
    );
    expect(cancelled).not.toContain('explicit-multirun');
    expect(cancelled).not.toContain('explicit-horse-social');
    expect([...slots.values()].some((slot) => slot.running === 'explicit-multirun')).toBe(true);
    expect([...slots.values()].some((slot) => slot.running === 'explicit-horse-social')).toBe(true);
  });

  it('ordinary publication cannot displace an admitted exact engine certificate', () => {
    const sha = '28372c9a1750934d1c39839bc551b050da6f4b8d';
    const engine = group('repository_dispatch', undefined, undefined, false, false, sha);
    const ordinary = group('workflow_run');
    expect(engine).toBe('post-deploy-live-table-engine-production');
    expect(engine).not.toBe(ordinary);
    expect(rawGroup).toContain("needs.publication-gate.outputs.engine_trigger_sha != ''");
    // Reproduce GitHub's one-running/one-pending slots with the actual group
    // expression: the new ordinary request used to cancel the engine job.
    const pending = new Map<string, string>();
    pending.set(ordinary, 'older-client');
    pending.set(engine, 'original-engine');
    const displaced = pending.get(ordinary);
    pending.set(ordinary, 'new-client');
    expect(displaced).toBe('older-client');
    expect([...pending.values()]).toContain('original-engine');
    expect(group('workflow_run', undefined, undefined, false, false, sha)).toBe(ordinary);
  });

  it('isolates only admitted natural observations in one static queue', () => {
    expect(group('repository_dispatch', undefined, undefined, true)).toBe(
      'post-deploy-live-table-natural-addon-production'
    );
    expect(group('repository_dispatch', undefined, undefined, false)).toBe(
      'post-deploy-live-table-production'
    );
    expect(group('workflow_run', undefined, undefined, true)).toBe(
      'post-deploy-live-table-production'
    );
  });

  it('isolates an admitted board observation from publication and other observation queues', () => {
    const board = group('repository_dispatch', undefined, undefined, false, true);
    expect(board).toBe('post-deploy-live-table-natural-board-production');
    expect(board).not.toBe(group('repository_dispatch', undefined, undefined, true));
    expect(board).not.toBe(group('repository_dispatch', true));
    expect(board).not.toBe(group('repository_dispatch', undefined, true));
    expect(group('repository_dispatch', undefined, undefined, false, false)).toBe(
      'post-deploy-live-table-production'
    );
    expect(group('workflow_run', undefined, undefined, false, true)).toBe(
      'post-deploy-live-table-production'
    );
  });

  it('isolates only a literal non-mixed horse observation in its static queue', () => {
    expect(group('repository_dispatch', undefined, true)).toBe(
      'post-deploy-live-table-horse-social-production'
    );
    expect(group('repository_dispatch', undefined, true)).not.toBe(
      group('repository_dispatch', true)
    );
    for (const flag of [undefined, false, 'true', 'false', 1]) {
      expect(group('repository_dispatch', undefined, flag)).toBe(
        'post-deploy-live-table-production'
      );
    }
    expect(group('workflow_run', undefined, true)).toBe('post-deploy-live-table-production');
    expect(group('repository_dispatch', false, true)).toBe('post-deploy-live-table-production');
  });

  it('serializes explicit observations in one static group and preserves running work', () => {
    expect(group('repository_dispatch', true)).not.toBe(group('workflow_run'));
    expect(group('repository_dispatch', true)).toBe('post-deploy-live-table-multirun-production');
    expect(liveJob).toContain('cancel-in-progress: false');
    expect(rawGroup).not.toContain('run_id');
  });

  it.each([undefined, false, 'true', 'false', 1])(
    'keeps non-boolean opt-in %j in the ordinary queue',
    (flag) => {
      expect(group('repository_dispatch', flag)).toBe('post-deploy-live-table-production');
      expect(group('workflow_run', flag)).toBe('post-deploy-live-table-production');
    }
  );
});

describe('focused published hero celebration proof', () => {
  it('detaches pending phone projection handlers before disposal while preserving page write refusal', () => {
    const start = gameplayCertification.indexOf(
      "test.step('open the cash table from the lobby on 393px WebKit'"
    );
    const end = gameplayCertification.indexOf('await Promise.all([', start);
    const phone = gameplayCertification.slice(start, end);
    expect(phone).toContain('await blockProjectedTableWrites(page)');
    const teardown = phone.slice(phone.indexOf('} finally {'));
    expect(teardown).toContain("await context?.unrouteAll({ behavior: 'ignoreErrors' })");
    expect(teardown.indexOf('unrouteAll')).toBeLessThan(teardown.indexOf('phone.close()'));
    expect(teardown).not.toContain('page.unroute');
    expect(phone.slice(0, phone.indexOf('} finally {'))).not.toContain('ignoreErrors');
  });

  it('runs one owned case with protected provenance and required cleanup qualification', () => {
    const job = workflow.slice(
      workflow.indexOf('  hero-celebration-proof:'),
      workflow.indexOf('  private-record-client-proof:')
    );
    expect(job).toContain("needs.certification-cleanup-safety.result == 'success'");
    expect(job).toContain('[[ "$REQUESTED_CLIENT_SHA" =~ ^[0-9a-f]{40}$ ]]');
    expect(job).toContain('git merge-base --is-ancestor "$REQUESTED_CLIENT_SHA" origin/main');
    expect(job).toContain('--config=playwright.hero-celebration.config.ts');
    expect(job).toContain('--workers=1 --retries=0');
    expect(job).toContain('assert-e2e-actually-ran.mjs e2e-report/hero-celebration.json');
    const config = readFileSync(
      resolve(__dirname, '../../playwright.hero-celebration.config.ts'),
      'utf8'
    );
    expect(config).toContain('globalSetup: undefined');
    expect(config).toContain('storageState: undefined');
    expect(config).toContain(
      'only an awarded hero celebrates a published showdown, including chops'
    );
  });

  it('is no verdict only when a forward release replaced the requested one, never on a failed read', () => {
    const job = workflow.slice(
      workflow.indexOf('  hero-celebration-proof:'),
      workflow.indexOf('  private-record-client-proof:')
    );
    const live = job.slice(job.indexOf('id: live'), job.indexOf('- name: Install Chromium only'));
    expect(live).toContain('set -euo pipefail');
    expect(live.indexOf('git merge-base --is-ancestor "$LIVE_SHA" "$SERVED"')).toBeLessThan(
      live.indexOf("echo 'ready=false'")
    );
    const proof = job.slice(job.indexOf('id: proof'), job.indexOf('- name: Require an executed'));
    const superseded = proof.indexOf("echo 'verdict=superseded'");
    for (const red of [
      'production-e2e-provenance.mjs build-info) || exit "$code"',
      '[ "$SERVED" != "$LIVE_SHA" ] || exit "$code"',
      'git merge-base --is-ancestor "$LIVE_SHA" "$SERVED" || exit "$code"',
    ]) {
      expect(proof).toContain(red);
      expect(proof.indexOf(red)).toBeLessThan(superseded);
    }
    expect(job).toContain("if: steps.proof.outputs.verdict == 'passed'");
  });

  it('keeps served celebration proof independent from cosmetics and closes with write isolation intact', () => {
    const start = gameplayCertification.indexOf(
      "test.describe('published hero showdown celebrations'"
    );
    const end = gameplayCertification.indexOf(
      "test.describe('production routed gameplay customization'"
    );
    const scoped = gameplayCertification.slice(start, end);
    expect(scoped).toContain("verifyPublication('before')");
    expect(scoped).toContain("verifyPublication('after')");
    expect(scoped).toContain('await verifyHeroCelebrations(');
    expect(scoped).toContain('cleanupTemporaryCustomizationAccount(environment, account)');
    expect(scoped).toContain("serviceWorkers: 'block'");
    expect(scoped.indexOf("page.route('**/*'")).toBeLessThan(scoped.indexOf('page.goto(`table/'));
    expect(scoped).not.toContain('unrouteAll');
    expect(gameplayCertification.slice(end)).not.toContain('verifyHeroCelebrations(');
  });
});

it('keeps both downloads inside the public lock scoped to the cleanup and browser proof inputs', async () => {
  const { parse } = await import('yaml');
  const { jobs } = parse(workflow);
  for (const key of [
    'certification-cleanup-safety',
    'desktop-table-layout-proof',
    'hero-celebration-proof',
  ]) {
    const steps = jobs[key].steps.filter((step: any) => step.uses?.startsWith('actions/checkout@'));
    expect(steps).toHaveLength(2);
    expect(steps[1].with).toEqual(steps[0].with);
    const inputs = steps[0].with;
    expect(inputs['sparse-checkout-cone-mode']).toBe(false);
    const files = inputs['sparse-checkout'].trim().split('\n');
    expect(files).toContain('/package.json');
    expect(files).toContain('/package-lock.json');
    expect(files).toContain('/vendor/supabase-auth-js/');
    expect(files).toContain('/scripts/ci/certificates/supabase-prod-ca-2021.crt');
    expect(files).not.toContain('/public/');
    if (key === 'certification-cleanup-safety') {
      expect(files).toContain('/scripts/ci/await-certification-cleanup-safety.mjs');
      continue;
    }
    expect(inputs['fetch-depth']).toBe(0);
    expect(inputs.filter).toBe('blob:none');
    for (const input of [
      '/tests/e2e/',
      '/playwright*.ts',
      '/src/lib/storage.ts',
      '/src/components/legal/legalDates.ts',
      '/scripts/ci/*.mjs',
      '/scripts/ci/*.sh',
      '/scripts/ci/ubuntu-apt-mirrors.txt',
      '/scripts/ci/ubuntu-apt-mirror.py',
      '/scripts/ci/reserved-terminal-*.sql',
      '/scripts/ci/e2e-may-skip-entirely.json',
      '/src/hooks/useTableArt.ts',
      '/src/components/table/avatarCrownBounds.ts',
      '/src/components/table/mobileAvatarSize.ts',
    ])
      expect(files).toContain(input);
  }
});

it('prepares the Chromium installer from only the scoped checkout on an isolated apt root', async () => {
  const { parse } = await import('yaml');
  const jobs = parse(workflow).jobs;
  const dir = mkdtempSync(join(tmpdir(), 'mirror-inputs-'));
  try {
    mkdirSync(join(dir, 'apt.conf.d'));
    mkdirSync(join(dir, 'sources.list.d'));
    writeFileSync(join(dir, 'sources.list'), 'deb https://archive.ubuntu.com/ubuntu noble main\n');
    for (const key of ['hero-celebration-proof', 'desktop-table-layout-proof']) {
      const checkout = jobs[key].steps.find((s: { uses?: string }) =>
        s.uses?.startsWith('actions/checkout@')
      );
      const paths = checkout.with['sparse-checkout'].trim().split('\n');
      const dest = join(dir, key);
      mkdirSync(dest);
      for (const file of ['ubuntu-apt.sh', 'ubuntu-apt-mirrors.txt', 'ubuntu-apt-mirror.py']) {
        if (
          paths.includes('/scripts/ci/' + file) ||
          (file.endsWith('.sh') && paths.includes('/scripts/ci/*.sh'))
        )
          copyFileSync(resolve(__dirname, '../../scripts/ci', file), join(dest, file));
      }
      const setup = spawnSync('bash', [join(dest, 'ubuntu-apt.sh'), 'setup'], {
        env: { PATH: process.env.PATH, UBUNTU_APT_SUDO: '', UBUNTU_APT_ROOT: dir },
        encoding: 'utf8',
      });
      expect(setup.status, setup.stderr + setup.stdout).toBe(0);
      expect(readFileSync(join(dir, 'apt.conf.d', '80-ca-bounded-fetch'), 'utf8')).toContain(
        'Acquire::Retries'
      );
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
