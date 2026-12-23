import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { describe, expect, it, vi } from 'vitest';

// Subprocess contract suite: these tests drive REAL child processes, so their
// wall time scales with machine load, not with the code under test. vitest's
// 5000ms default is a UNIT-test budget: the slowest test here measures 507ms
// solo, and the pre-push hook runs this file in a 90-file suite at full width,
// where contention has been measured to stretch these runs by 7.1x and time
// them out. 90s is 177x the measured solo runtime - past anything observed,
// and still a real bound, so a genuinely hung child still fails the suite.
// File-scoped on purpose: no global testTimeout, no --no-file-parallelism.
vi.setConfig({ testTimeout: 90_000 });
import { gitEnvironmentForCwd } from '../../scripts/ci/classify-ci-changes.mjs';

/**
 * Point the shipped step at a fixture engine without editing the step. A
 * `data:` URL is a real fetch with a real 200 through the real reader, and it
 * needs no server - which matters here, because spawnSync blocks this
 * process's event loop and an in-process server could never answer the child.
 */
const onFixtureEngine = (script: string, health: string) =>
  script.replaceAll(
    '"https://engine.smarter.poker/health?certificate=$GITHUB_RUN_ID"',
    `"data:application/json,${encodeURIComponent(health)}"`
  );

const root = resolve(__dirname, '../..');
const workflow = parse(readFileSync(join(root, '.github/workflows/post-deploy-e2e.yml'), 'utf8'));
const client = workflow.jobs['production-e2e'];
const engine = workflow.jobs['live-table-e2e'];
const engineSteps = engine?.steps ?? client.steps;
const resolver = engineSteps.find((step: any) => step.id === 'engine');
const originGate = workflow.jobs['publication-gate'].steps.find(
  (step: any) => step.id === 'origin'
);
const admission = engineSteps.find(
  (step: any) => step.name === 'Require the exact engine before opening production browser fixtures'
);

describe('post-publication verification belongs to its delivered component', () => {
  it('uses typed JSON inputs in both dispatch admission and job-start resolution', () => {
    for (const entry of [originGate, resolver]) {
      expect(entry.env.MOBILE_MULTIRUN_JSON).toBe(
        '${{ toJSON(github.event.client_payload.mobile_multirun) }}'
      );
      expect(entry.env.ENGINE_TRIGGER_JSON).toBe(
        '${{ toJSON(github.event.client_payload.engine_sha) }}'
      );
    }
  });
  it.each([
    { flag: true, pin: null, allowed: true },
    { flag: 'true', pin: null, allowed: false },
    { flag: false, pin: null, allowed: false },
    { flag: null, pin: null, allowed: false },
    { flag: 1, pin: null, allowed: false },
    { flag: true, pin: '', allowed: false },
    { flag: true, pin: false, allowed: false },
    { flag: true, pin: 0, allowed: false },
    { flag: true, pin: 1e39, allowed: false },
    { flag: true, pin: 'short', allowed: false },
    { flag: true, pin: 'a'.repeat(40), allowed: true },
    { flag: false, pin: 'a'.repeat(40), allowed: true },
    { flag: true, pin: '1'.repeat(40), allowed: true },
  ])('runs the actual dispatch gate with typed flag/pin $flag/$pin', ({ flag, pin, allowed }) => {
    const cwd = mkdtempSync(join(tmpdir(), 'ca-post-deploy-dispatch-gate-'));
    const output = join(cwd, 'output');
    try {
      const result = spawnSync('bash', ['-c', originGate.run], {
        cwd,
        env: {
          ...process.env,
          EVENT_NAME: 'repository_dispatch',
          MOBILE_MULTIRUN_JSON: JSON.stringify(flag),
          ENGINE_TRIGGER_JSON: JSON.stringify(pin),
          ENGINE_TRIGGER_SHA: typeof pin === 'string' ? pin : '',
          GITHUB_OUTPUT: output,
        },
        encoding: 'utf8',
        timeout: 10_000,
      });
      expect(result.status, result.stderr).toBe(allowed ? 0 : 1);
      if (allowed)
        expect(readFileSync(output, 'utf8')).toContain(
          `engine_trigger_sha=${pin ?? ''}\nshould_run=true`
        );
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
  it('retains the inbox verdict before unrelated suites and refuses missing execution', () => {
    const steps = client.steps;
    const inboxAt = steps.findIndex((entry: any) => entry.id === 'notification_inbox');
    const retainedAt = steps.findIndex(
      (entry: any) => entry.with?.name === 'post-deploy-notification-report'
    );
    const broadAt = steps.findIndex(
      (entry: any) => entry.name === 'Run the specs that need a deployed page'
    );
    expect(inboxAt).toBeGreaterThan(-1);
    expect(retainedAt).toBeGreaterThan(inboxAt);
    expect(retainedAt).toBeLessThan(broadAt);
    expect(steps[retainedAt].if).toContain('always()');
    expect(steps[retainedAt].with['if-no-files-found']).toBe('error');
    expect(steps[retainedAt].with.path).toContain('e2e-report/notifications.json');
    for (const reader of ['annotate-e2e-failures.mjs', 'assert-e2e-actually-ran.mjs']) {
      const entry = steps.find((entry: any) => entry.run?.includes(reader));
      expect(entry.run).toContain('e2e-report/notifications.json');
      expect(entry.if).toContain('always()');
    }
  });

  it('lets the live-table spectator read the union boards before certifying them', () => {
    const steps = engine.steps;
    const accountAt = steps.findIndex((step: any) => step.id === 'account');
    const spectatorAt = steps.findIndex((step: any) => step.id === 'spectator');
    const certifyAt = steps.findIndex(
      (step: any) => step.name === 'Certify live-table continuity against the exact serving engine'
    );
    expect(accountAt).toBeGreaterThan(-1);
    expect(spectatorAt).toBeGreaterThan(accountAt);
    expect(certifyAt).toBeGreaterThan(spectatorAt);
    expect(steps[spectatorAt].run).toBe(
      'node scripts/ci/production-e2e-account.mjs prepare-spectator'
    );
    // A union club: SPIN and SNG run only inside the union's scope.
    expect(steps[spectatorAt].env.E2E_SPECTATOR_CLUB_ID).toBe(
      'a41434bb-8d0c-400a-8f0d-e8b3d65afed4'
    );
    expect(steps[certifyAt].if).toContain("steps.spectator.outcome == 'success'");
    // Never staff authority for a spectator certificate.
    expect(JSON.stringify(steps)).not.toContain('production-e2e-account.mjs prepare-staff');
  });

  it('isolates the finite club-channel lifecycle proof from client and spectator authority', () => {
    const lifecycle = workflow.jobs['club-channel-lifecycle-e2e'];
    expect(lifecycle.needs).toEqual(['publication-gate', 'certification-cleanup-safety']);
    expect(lifecycle.if).toContain("github.event_name == 'repository_dispatch'");
    expect(lifecycle.if).toContain("github.event.client_payload.engine_sha != ''");
    expect(lifecycle.concurrency['cancel-in-progress']).toBe(false);
    expect(lifecycle.concurrency.group).not.toBe(engine.concurrency.group);
    expect(lifecycle.concurrency.group).not.toBe(client.concurrency.group);
    const proof = lifecycle.steps.find(
      (step: any) => step.name === 'Certify exact engine club channel lifecycle'
    );
    expect(proof.env.EXPECTED_ENGINE_SHA).toBe('${{ github.event.client_payload.engine_sha }}');
    expect(proof.run).toContain('production-club-channel-lifecycle.spec.ts');
    expect(proof.run).toContain('--retries=0');
    expect(JSON.stringify(lifecycle.steps)).toContain('production-e2e-account.mjs prepare-staff');
    for (const command of ['production-e2e-account.mjs cleanup', 'assert-e2e-actually-ran.mjs']) {
      const step = lifecycle.steps.find((step: any) => step.run?.includes(command));
      expect(step.if).toBe('always()');
    }
    const retained = lifecycle.steps.find(
      (step: any) => step.with?.name === 'club-channel-lifecycle'
    );
    expect(retained.if).toBe('always()');
    expect(retained.with['if-no-files-found']).toBe('error');
  });

  it('executes bounded ten-socket admission proof before the existing ACL cases and cleanup', () => {
    const source = readFileSync(
      join(root, 'tests/e2e/production-club-channel-lifecycle.spec.ts'),
      'utf8'
    );
    expect(source).toContain('async function admissionCohort()');
    expect(source.indexOf('await admissionCohort();')).toBeLessThan(
      source.indexOf("await negative('absent')")
    );
    expect(source).toContain('index < 10');
    expect(source).toContain('open(staffLogin.data.session!.access_token, false)');
    expect(source).toContain('expect((await state(refused)).closeCode).toBe(4429)');
    expect(source).toContain('await probeCohort(cohort)');
    expect(source).toMatch(/await expect\s*\.poll\(async \(\) => \(await state\(index\)\)\.closed/);
    expect(source).toContain("label: 'connection-admission'");
    expect(source).toContain('retired: true');
    expect(source).toContain('if (join)');
    expect(source).toContain('finally {\n    await cleanup();');
    expect(source).toContain('cleanupTemporaryCustomizationAccount(environment, account)');
    expect(source).toContain("trace: 'off', video: 'off', screenshot: 'off'");
    expect(source).toContain("await negative('departed')");
  });

  it('waits for exact-engine thaw before provisioning a channel lifecycle account', () => {
    const lifecycle = workflow.jobs['club-channel-lifecycle-e2e'];
    // 15m next-announcement lead, 12m wait, 15m case/fixture allowance,
    // plus 15m for dependency setup and the reserved-account cleanup.
    expect(lifecycle['timeout-minutes']).toBeGreaterThanOrEqual(15 + 12 + 15 + 15);
    const steps = lifecycle.steps;
    const waitAt = steps.findIndex((step: any) => step.run?.includes('await-engine-gameplay.mjs'));
    const accountAt = steps.findIndex((step: any) => step.id === 'account');
    expect(waitAt).toBeGreaterThan(-1);
    expect(waitAt).toBeLessThan(accountAt);
    expect(steps[waitAt].env.EXPECTED_ENGINE_SHA).toBe(
      '${{ github.event.client_payload.engine_sha }}'
    );
    expect(steps[waitAt].run).toBe(
      'node scripts/ci/await-engine-gameplay.mjs "$EXPECTED_ENGINE_SHA"'
    );
    expect(steps[waitAt]['continue-on-error']).not.toBe(true);
  });

  it('gives the client its own result without an engine or live-table prerequisite', () => {
    expect(client.needs).toEqual(['publication-gate', 'certification-cleanup-safety']);
    expect(client.if).toBe(
      "needs.publication-gate.outputs.should_run == 'true' && needs.publication-gate.outputs.natural_addon != 'true' && needs.publication-gate.outputs.natural_board_reveal != 'true' && (!((github.event_name == 'workflow_dispatch' || github.event_name == 'repository_dispatch') && (github.actor == 'github-actions[bot]' || github.triggering_actor == 'github-actions[bot]')) || (github.event_name == 'repository_dispatch' && github.event.action == 'run-post-deploy-e2e')) && !(github.run_attempt != '1' && github.triggering_actor == 'github-actions[bot]')"
    );
    expect(JSON.stringify(client)).not.toMatch(
      /EXPECTED_ENGINE_SHA|engine-ready|ENGINE_TRIGGER_SHA|live-table-realtime/
    );
    expect(engine.needs).toEqual(['publication-gate', 'certification-cleanup-safety']);
    expect(engine.concurrency.group).not.toBe(client.concurrency.group);
    expect(engine.concurrency['cancel-in-progress']).toBe(false);
    expect(JSON.stringify(engine)).toContain('production-live-table-realtime.spec.ts');
    expect(JSON.stringify(engine)).toContain('assert-e2e-actually-ran.mjs');
    expect(JSON.stringify(engine)).toContain('production-e2e-account.mjs cleanup');
    for (const job of [client, engine]) {
      const accountAt = job.steps.findIndex((step: any) => step.id === 'account');
      for (const command of [
        'check-club-fk-indexes.mjs',
        'check-phantom-tables.mjs',
        'check-phantom-columns.mjs',
        'check-embed-relationships.mjs',
      ]) {
        const auditAt = job.steps.findIndex((step: any) => step.run?.includes(command));
        expect(auditAt).toBeGreaterThan(-1);
        expect(auditAt).toBeLessThan(accountAt);
        expect(job.steps[auditAt]['continue-on-error']).not.toBe(true);
      }
    }
  });

  it.each(['workflow_run', 'repository_dispatch', 'mobile-current', 'tournament-current'])(
    'executes the maintained resolver and admission for %s with an older healthy live engine',
    (event) => {
      const cwd = mkdtempSync(join(tmpdir(), 'ca-post-deploy-scope-'));
      const env = {
        ...gitEnvironmentForCwd(),
        GIT_AUTHOR_NAME: 'Scope fixture',
        GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
        GIT_COMMITTER_NAME: 'Scope fixture',
        GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
      };
      const git = (...args: string[]) =>
        execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
      try {
        git('init', '-q');
        mkdirSync(join(cwd, 'server'), { recursive: true });
        writeFileSync(join(cwd, 'server/runtime.ts'), 'serving');
        git('add', '.');
        git('commit', '-qm', 'serving engine');
        const serving = git('rev-parse', 'HEAD');
        writeFileSync(join(cwd, 'server/runtime.ts'), 'unrelated pending engine');
        git('add', '.');
        git('commit', '-qm', 'pending engine');
        const pending = git('rev-parse', 'HEAD');
        git('update-ref', 'refs/remotes/origin/main', pending);
        git('remote', 'add', 'origin', cwd);
        git('branch', '-M', 'main');
        mkdirSync(join(cwd, 'scripts/ci'), { recursive: true });
        copyFileSync(
          join(root, 'scripts/ci/production-e2e-provenance.mjs'),
          join(cwd, 'scripts/ci/production-e2e-provenance.mjs')
        );
        // The resolver reads the engine through scripts/ci/read-engine-release.mjs
        // so a scheduled :55 restart is a wait rather than a red (run
        // 36717851302). Copy the real reader and serve the fixture over HTTP,
        // so this exercises the shipped transport instead of a stub of it.
        for (const script of ['read-engine-release.mjs', 'await-engine-gameplay.mjs']) {
          copyFileSync(join(root, 'scripts/ci', script), join(cwd, 'scripts/ci', script));
        }
        mkdirSync(join(cwd, 'bin'));
        writeFileSync(join(cwd, 'bin/curl'), '#!/bin/sh\nprintf "%s" "$FIXTURE_HEALTH"\n');
        chmodSync(join(cwd, 'bin/curl'), 0o755);
        const output = join(cwd, 'output');
        const common = {
          ...env,
          PATH: `${join(cwd, 'bin')}:${process.env.PATH}`,
          EVENT_NAME: ['mobile-current', 'tournament-current'].includes(event)
            ? 'repository_dispatch'
            : event,
          TOURNAMENT_ONLY: event === 'tournament-current' ? 'true' : '',
          ENGINE_TRIGGER_SHA: event === 'repository_dispatch' ? pending : '',
          MOBILE_MULTIRUN_JSON: event === 'mobile-current' ? 'true' : 'false',
          ENGINE_TRIGGER_JSON: event === 'repository_dispatch' ? JSON.stringify(pending) : 'null',
          FIXTURE_HEALTH: JSON.stringify({ releaseSha: serving, running: true, liveness: 'ok' }),
          GITHUB_OUTPUT: output,
          GITHUB_STEP_SUMMARY: join(cwd, 'summary'),
          GITHUB_RUN_ID: '123',
        };
        const resolved = spawnSync(
          'bash',
          ['-c', onFixtureEngine(resolver.run, common.FIXTURE_HEALTH)],
          {
            cwd,
            env: common,
            encoding: 'utf8',
            timeout: 10000,
          }
        );
        expect(resolved.status, resolved.stderr).toBe(0);
        const sha = readFileSync(output, 'utf8').match(/^sha=(.+)$/m)?.[1];
        expect(sha).toBe(event === 'repository_dispatch' ? pending : serving);
        const ready = spawnSync(
          'bash',
          ['-c', onFixtureEngine(admission.run, common.FIXTURE_HEALTH)],
          {
            cwd,
            env: { ...common, EXPECTED_ENGINE_SHA: sha },
            encoding: 'utf8',
            timeout: 10000,
          }
        );
        expect(ready.status, ready.stderr).toBe(event === 'repository_dispatch' ? 1 : 0);
        const runtime = engineSteps.find((s: any) => s.id === 'runtime');
        expect(runtime).toBeDefined();
        const read = (key: string) =>
          readFileSync(output, 'utf8')
            .split('\n')
            .find((line) => line.startsWith(key + '='))
            ?.split('=')[1];
        const source = read('source');
        const pinned = event === 'repository_dispatch';
        expect(source).toBe(pinned ? 'pinned' : 'serving');
        if (!pinned) {
          expect(read('candidate')).toBe(serving);
          // A cutover between the first two health reads must also advance
          // the ancestry floor, without letting an explicit request retarget.
          const gateOutput = join(cwd, 'forward');
          const newer = JSON.stringify({ releaseSha: pending, running: true, liveness: 'ok' });
          const forward = spawnSync('bash', ['-c', onFixtureEngine(admission.run, newer)], {
            cwd,
            encoding: 'utf8',
            timeout: 10000,
            env: {
              ...common,
              ENGINE_SOURCE: source,
              EXPECTED_ENGINE_SHA: sha,
              GITHUB_OUTPUT: gateOutput,
            },
          });
          expect(forward.status, forward.stderr).toBe(0);
          expect(readFileSync(gateOutput, 'utf8')).toBe(
            'candidate=' + pending + '\ncurrent=true\n'
          );
        }

        // Between browser installation and sampling the client, the next release
        // starts serving. Run the real shell, CLI, ancestry check and health parser.
        // No production requests or dependence on the runner's local wall clock.
        writeFileSync(
          join(cwd, 'fixture.mjs'),
          `
          Date.now = () => Date.parse('2026-12-21T13:09:00Z');
          globalThis.fetch = async () => new Response(process.env.FIXTURE_HEALTH);
        `
        );
        const bind = (candidate: string, releaseSha: string) =>
          spawnSync('bash', ['-c', runtime.run], {
            cwd,
            env: {
              ...common,
              NODE_OPTIONS: '--import=./fixture.mjs',
              GITHUB_OUTPUT: join(cwd, 'binding'),
              ENGINE_SOURCE: source,
              CANDIDATE: candidate,
              FIXTURE_HEALTH: JSON.stringify({
                releaseSha,
                running: true,
                liveness: 'ok',
                maintenance: {
                  active: false,
                  phase: 'idle',
                  resumeWaves: { done: 2, total: 2 },
                  schedule: {
                    frequency: 'daily',
                    timeZone: 'America/Chicago',
                    startHour: 4,
                    startMinute: 0,
                    durationMs: 300_000,
                    hourlyCashFreeze: false,
                  },
                },
              }),
            },
            encoding: 'utf8',
            timeout: 10000,
          });
        const bound = bind(pinned ? pending : serving, pending);
        expect(bound.status, bound.stderr).toBe(0);
        expect(readFileSync(join(cwd, 'binding'), 'utf8')).toBe('sha=' + pending + '\n');
        expect(bind(pinned ? serving : pending, serving).status).toBe(1);
        expect(readFileSync(join(cwd, 'binding'), 'utf8')).toBe('sha=' + pending + '\n');
      } finally {
        rmSync(cwd, { recursive: true, force: true });
      }
    }
  );

  it('locks the admitted identity before reading the client and never reselects after that point', () => {
    const runtime = engineSteps.find((s: any) => s.id === 'runtime');
    expect(runtime.if).toBe("steps.engine_gate.outputs.current == 'true'");
    expect(admission.env.ENGINE_SOURCE).toBe('${{ steps.engine.outputs.source }}');
    expect(runtime.env.ENGINE_TRIGGER_SHA).toBe(
      '${{ needs.publication-gate.outputs.engine_trigger_sha }}'
    );
    expect(runtime.env.ENGINE_SOURCE).toBe('${{ steps.engine.outputs.source }}');
    expect(runtime.env.CANDIDATE).toBe('${{ steps.engine_gate.outputs.candidate }}');
    expect(engineSteps.indexOf(runtime)).toBeGreaterThan(
      engineSteps.findIndex((s: any) => s.name === 'Install Chromium and WebKit')
    );
    expect(engineSteps.indexOf(runtime)).toBeLessThan(
      engineSteps.findIndex((s: any) => s.id === 'live')
    );
    expect(engine.outputs.engine_sha).toBe('${{ steps.runtime.outputs.sha }}');
    for (const step of engineSteps.slice(engineSteps.indexOf(runtime) + 1)) {
      if (step.env?.EXPECTED_ENGINE_SHA)
        expect(step.env.EXPECTED_ENGINE_SHA).toBe('${{ steps.runtime.outputs.sha }}');
      expect(step.run ?? '').not.toContain('--select-serving');
    }
  });

  it('requires steps.engine_gate.outputs.current == "true" on both browser steps', () => {
    const chromium = engineSteps.find((s: any) => s.name === 'Install Chromium and WebKit');
    const live = engineSteps.find((s: any) => s.id === 'live');
    expect(chromium).toBeDefined();
    expect(chromium.if).toBe("steps.engine_gate.outputs.current == 'true'");
    expect(live).toBeDefined();
    expect(live.if).toBe("steps.engine_gate.outputs.current == 'true'");
  });

  it('gives current=false with exit 0 when a later protected-main release supersedes EXPECTED', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'ca-post-deploy-superseded-'));
    const env = {
      ...gitEnvironmentForCwd(),
      GIT_AUTHOR_NAME: 'Scope fixture',
      GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
      GIT_COMMITTER_NAME: 'Scope fixture',
      GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
    };
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
    try {
      git('init', '-q');
      mkdirSync(join(cwd, 'server'), { recursive: true });
      writeFileSync(join(cwd, 'server/runtime.ts'), 'base engine');
      git('add', '.');
      git('commit', '-qm', 'base engine');
      const baseSha = git('rev-parse', 'HEAD');

      writeFileSync(join(cwd, 'server/runtime.ts'), 'newer main engine');
      git('add', '.');
      git('commit', '-qm', 'newer main engine');
      const newerSha = git('rev-parse', 'HEAD');

      git('update-ref', 'refs/remotes/origin/main', newerSha);
      git('remote', 'add', 'origin', cwd);
      git('branch', '-M', 'main');

      mkdirSync(join(cwd, 'scripts/ci'), { recursive: true });
      copyFileSync(
        join(root, 'scripts/ci/read-engine-release.mjs'),
        join(cwd, 'scripts/ci/read-engine-release.mjs')
      );
      copyFileSync(
        join(root, 'scripts/ci/await-engine-gameplay.mjs'),
        join(cwd, 'scripts/ci/await-engine-gameplay.mjs')
      );
      copyFileSync(
        join(root, 'scripts/ci/production-e2e-provenance.mjs'),
        join(cwd, 'scripts/ci/production-e2e-provenance.mjs')
      );
      mkdirSync(join(cwd, 'bin'));
      writeFileSync(join(cwd, 'bin/curl'), '#!/bin/sh\nprintf "%s" "$FIXTURE_HEALTH"\n');
      chmodSync(join(cwd, 'bin/curl'), 0o755);

      const output = join(cwd, 'output');
      const summary = join(cwd, 'summary');
      const common = {
        ...env,
        PATH: `${join(cwd, 'bin')}:${process.env.PATH}`,
        EXPECTED_ENGINE_SHA: baseSha,
        FIXTURE_HEALTH: JSON.stringify({ releaseSha: newerSha, running: true, liveness: 'ok' }),
        GITHUB_OUTPUT: output,
        GITHUB_STEP_SUMMARY: summary,
        GITHUB_RUN_ID: '123',
      };

      const ready = spawnSync(
        'bash',
        ['-c', onFixtureEngine(admission.run, common.FIXTURE_HEALTH)],
        {
          cwd,
          env: common,
          encoding: 'utf8',
          timeout: 10000,
        }
      );
      expect(ready.status, ready.stderr).toBe(0);
      const outputContent = readFileSync(output, 'utf8');
      expect(outputContent).toContain('current=false');
      const summaryContent = readFileSync(summary, 'utf8');
      expect(summaryContent).toContain('NON-VERDICT');
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it('gives exit 1 when READY_SHA is a descendant not on origin/main', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'ca-post-deploy-notonmain-'));
    const env = {
      ...gitEnvironmentForCwd(),
      GIT_AUTHOR_NAME: 'Scope fixture',
      GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
      GIT_COMMITTER_NAME: 'Scope fixture',
      GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
    };
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
    try {
      git('init', '-q');
      mkdirSync(join(cwd, 'server'), { recursive: true });
      writeFileSync(join(cwd, 'server/runtime.ts'), 'base engine');
      git('add', '.');
      git('commit', '-qm', 'base engine');
      const baseSha = git('rev-parse', 'HEAD');

      git('update-ref', 'refs/remotes/origin/main', baseSha);
      git('remote', 'add', 'origin', cwd);
      git('branch', '-M', 'main');

      // Now create a descendant commit on a side branch / unmerged commit (not on origin/main)
      writeFileSync(join(cwd, 'server/runtime.ts'), 'unmerged engine descendant');
      git('add', '.');
      git('commit', '-qm', 'unmerged engine descendant');
      const descendantSha = git('rev-parse', 'HEAD');

      mkdirSync(join(cwd, 'scripts/ci'), { recursive: true });
      copyFileSync(
        join(root, 'scripts/ci/read-engine-release.mjs'),
        join(cwd, 'scripts/ci/read-engine-release.mjs')
      );
      copyFileSync(
        join(root, 'scripts/ci/await-engine-gameplay.mjs'),
        join(cwd, 'scripts/ci/await-engine-gameplay.mjs')
      );
      copyFileSync(
        join(root, 'scripts/ci/production-e2e-provenance.mjs'),
        join(cwd, 'scripts/ci/production-e2e-provenance.mjs')
      );
      mkdirSync(join(cwd, 'bin'));
      writeFileSync(join(cwd, 'bin/curl'), '#!/bin/sh\nprintf "%s" "$FIXTURE_HEALTH"\n');
      chmodSync(join(cwd, 'bin/curl'), 0o755);

      const output = join(cwd, 'output');
      const summary = join(cwd, 'summary');
      const common = {
        ...env,
        PATH: `${join(cwd, 'bin')}:${process.env.PATH}`,
        EXPECTED_ENGINE_SHA: baseSha,
        FIXTURE_HEALTH: JSON.stringify({
          releaseSha: descendantSha,
          running: true,
          liveness: 'ok',
        }),
        GITHUB_OUTPUT: output,
        GITHUB_STEP_SUMMARY: summary,
        GITHUB_RUN_ID: '123',
      };

      const ready = spawnSync(
        'bash',
        ['-c', onFixtureEngine(admission.run, common.FIXTURE_HEALTH)],
        {
          cwd,
          env: common,
          encoding: 'utf8',
          timeout: 10000,
        }
      );
      expect(ready.status).toBe(1);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});

describe('one scoped natural board proof keeps its own finite account and verdict', () => {
  it.each([
    [{ natural_board_reveal: true }, true],
    [{ natural_board_reveal: 'true' }, false],
    [{ natural_board_reveal: false }, false],
    [{ natural_board_reveal: true, engine_sha: 'a'.repeat(40) }, false],
    [{ natural_board_reveal: true, mobile_multirun: true }, false],
    [{ natural_board_reveal: true, tournament_only: true }, false],
    [{ natural_board_reveal: true, client_navigation: true }, false],
    [{ natural_board_reveal: true, natural_addon_tournament_id: 'x' }, false],
  ])('runs strict actual dispatch admission for %j', (payload, allowed) => {
    const cwd = mkdtempSync(join(tmpdir(), 'ca-natural-board-admission-'));
    try {
      const output = join(cwd, 'output');
      const result = spawnSync('bash', ['-c', originGate.run], {
        cwd,
        encoding: 'utf8',
        timeout: 10_000,
        env: {
          ...process.env,
          EVENT_NAME: 'repository_dispatch',
          EVENT_ACTION: 'run-post-deploy-e2e',
          CLIENT_NAVIGATION_PAYLOAD: JSON.stringify(payload),
          GITHUB_OUTPUT: output,
        },
      });
      expect(result.status, result.stderr).toBe(allowed ? 0 : 1);
      if (allowed) expect(readFileSync(output, 'utf8')).toContain('natural_board_reveal=true');
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it('uses the validated actual client source, an exclusive noncancelling lane, one case and existing cleanup', () => {
    const source = workflow.jobs['publication-gate'].steps.find(
      (step: any) => step.id === 'board-client'
    );
    expect(source.run).toContain('publisher-artifact');
    expect(source.run).toContain('git merge-base --is-ancestor "$LIVE" origin/main');
    expect(source.run).toContain(
      'git cat-file -e "$LIVE:tests/e2e/production-natural-board-reveal.spec.ts"'
    );
    expect(engine.steps.find((step: any) => step.name === 'Checkout').with.ref).toContain(
      'client_target_sha'
    );
    expect(engine.steps.find((step: any) => step.id === 'align').run).toContain(
      'test "$LIVE" = "$HERE"'
    );
    expect(engine.concurrency['cancel-in-progress']).toBe(false);
    expect(engine.concurrency.group).toContain('post-deploy-live-table-natural-board-production');
    const proof = engine.steps.find((step: any) => step.id === 'natural_board_reveal');
    expect(proof['timeout-minutes']).toBe(9);
    expect(proof.run).toContain('production-natural-board-reveal.spec.ts');
    expect(proof.run).toContain('--project=chromium');
    expect(proof.run).toContain('--workers=1 --retries=0');
    for (const id of ['continuity', 'seat_move_notice', 'live_coverage'])
      expect(engine.steps.find((step: any) => step.id === id).if).toContain(
        "natural_board_reveal != 'true'"
      );
    expect(client.if).toContain("natural_board_reveal != 'true'");
    expect(workflow.jobs['post-deploy-verdict'].if).toContain("natural_board_reveal != 'true'");
    expect(
      readFileSync(join(root, 'tests/e2e/production-natural-board-reveal.spec.ts'), 'utf8')
    ).toContain('started + 435_000');
    const cleanup = engine.steps.find((step: any) => step.id === 'tournament_account_cleanup');
    expect(cleanup.if).toContain('always()');
    expect(cleanup.run).toBe('node scripts/ci/production-e2e-account.mjs cleanup');
    const consumer = engine.steps.find(
      (step: any) => step.name === 'Require the scoped natural-board receipt and isolated cleanup'
    );
    expect(consumer.if).toContain('always()');
    expect(consumer.run).toContain('test "$CLEANUP_OUTCOME" = success');
    expect(engine.steps.find((step: any) => step.id === 'release_window').run).toContain(
      'Scoped natural board evidence only; no full live release certificate.'
    );
  });

  it('executes the exact publisher-origin guard and refuses foreign, failed or incomplete evidence', () => {
    const step = workflow.jobs['publication-gate'].steps.find(
      (entry: any) => entry.id === 'board-client'
    );
    const body = step.run.match(
      /node --input-type=module - "\$RUNNER_TEMP\/board-publisher-jobs.json" <<'JS'\n([\s\S]*?)\nJS/
    )[1];
    const good = {
      name: 'client-publication / production / publish-to-origin',
      status: 'completed',
      conclusion: 'success',
      steps: [
        {
          name: 'Verify the origin serves this bundle',
          status: 'completed',
          conclusion: 'success',
        },
      ],
    };
    const cases = [
      { payload: { total_count: 1, jobs: [good] }, passed: true },
      {
        payload: { total_count: 1, jobs: [{ ...good, name: 'foreign / publish-to-origin' }] },
        passed: false,
      },
      { payload: { total_count: 1, jobs: [{ ...good, conclusion: 'failure' }] }, passed: false },
      {
        payload: {
          total_count: 1,
          jobs: [{ ...good, steps: [{ ...good.steps[0], conclusion: 'skipped' }] }],
        },
        passed: false,
      },
      { payload: { total_count: 2, jobs: [good, good] }, passed: false },
      { payload: { total_count: 2, jobs: [good] }, passed: false },
    ];
    const folder = mkdtempSync(join(tmpdir(), 'ca-board-publisher-guard-'));
    try {
      const path = join(folder, 'jobs.json');
      for (const { payload, passed } of cases) {
        writeFileSync(path, JSON.stringify(payload));
        const result = spawnSync(process.execPath, ['--input-type=module', '-', path], {
          cwd: root,
          input: body,
          encoding: 'utf8',
          timeout: 10_000,
        });
        expect(result.status, result.stderr).toBe(passed ? 0 : 1);
      }
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it.each([
    'qualified',
    'unknown',
    'violation',
    'changed-instance',
    'cleanup-failed',
    'missing-artwork',
    'missing-raster',
    'mixed-hands',
  ])('executes the scoped receipt consumer for %s', (mode) => {
    const cwd = mkdtempSync(join(tmpdir(), 'ca-natural-board-receipt-'));
    try {
      mkdirSync(join(cwd, 'e2e-report'));
      const identity = {
        clientSHA: 'a'.repeat(40),
        engineSHA: 'b'.repeat(40),
        instance: '1-1234abcd',
      };
      const receipt = {
        kind: 'scoped-natural-board-live/v1',
        verdict: mode === 'unknown' || mode === 'violation' ? mode : 'qualified',
        reveal: { verdict: 'qualified' },
        artwork:
          mode === 'missing-artwork'
            ? undefined
            : {
                verdict: 'qualified',
                raster: { verdict: mode === 'missing-raster' ? 'unknown' : 'qualified' },
                sameHand: { verdict: mode === 'mixed-hands' ? 'unknown' : 'qualified' },
              },
        fullReleaseCertificate: false,
        productionParticipation: false,
        interrupted: false,
        sourceSHA: identity.clientSHA,
        before: identity,
        after: mode === 'changed-instance' ? { ...identity, instance: '1-00000000' } : identity,
        refusedParticipation: [],
      };
      writeFileSync(join(cwd, 'e2e-report/natural-board-receipt.json'), JSON.stringify(receipt));
      const consumer = engine.steps.find(
        (step: any) => step.name === 'Require the scoped natural-board receipt and isolated cleanup'
      );
      const result = spawnSync('bash', ['-c', consumer.run], {
        cwd,
        encoding: 'utf8',
        timeout: 10_000,
        env: {
          ...process.env,
          CASE_OUTCOME: 'success',
          CLEANUP_OUTCOME: mode === 'cleanup-failed' ? 'failure' : 'success',
          EXPECTED_CLIENT_SHA: identity.clientSHA,
          EXPECTED_ENGINE_SHA: identity.engineSHA,
          GITHUB_STEP_SUMMARY: join(cwd, 'summary'),
        },
      });
      expect(result.status, result.stderr).toBe(mode === 'qualified' ? 0 : 1);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});
