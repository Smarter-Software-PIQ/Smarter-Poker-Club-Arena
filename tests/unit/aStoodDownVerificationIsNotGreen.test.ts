/**
 * A RUN THAT TESTED NOTHING DOES NOT SAY SUCCESS (2026-10-26).
 *
 * post-deploy-e2e.yml stands down when the publisher it listens to was
 * replaced before reaching the origin: the gate succeeds, should_run stays
 * empty and every lane skips. GitHub used to conclude that run `success`, and
 * check-main-is-green.mjs - which steps over cancelled and skipped runs because
 * they carry no verdict - read it as a pass. Failed verification 40242809027
 * followed by stand-down 40243837996 (`success`) is the measured case.
 *
 * The workflow now cancels a confirmed stand-down after its verdict recorder
 * has run, so the run reads as superseded. These cases pin that shape.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { parse } from 'yaml';

import { classifyWorkflow, isVerdict } from '../../scripts/ci/lib/workflowVerdicts.mjs';
import { decide } from '../../scripts/ci/record-post-deploy-verdict.mjs';

const WORKFLOW_PATH = resolve(__dirname, '../../.github/workflows/post-deploy-e2e.yml');
const workflow = parse(readFileSync(WORKFLOW_PATH, 'utf8'));
const job = workflow.jobs['stood-down-is-not-green'];
const script: string = job.steps.map((step: { run?: string }) => step.run ?? '').join('\n');

describe('a stood-down post-deploy verification is never green', () => {
  it('is stopped by its own cancellation: !cancelled(), never always()', () => {
    // An always() job keeps running after its run is cancelled; on main runs
    // 40268560267 and 40269218566 it sat out the 300 s guard and failed.
    expect(String(job.if)).toMatch(/^!cancelled\(\) &&/);
    expect(String(job.if)).not.toContain('always()');
  });

  it('runs only for a confirmed publisher stand-down', () => {
    const condition = String(job.if);
    expect(condition).toContain("github.event_name == 'workflow_run'");
    expect(condition).toContain("needs.publication-gate.result == 'success'");
    expect(condition).toContain("needs.publication-gate.outputs.should_run != 'true'");
    // A run that verified something, or one whose gate failed, is never retired.
    expect(condition).not.toContain("should_run == 'true'");
  });

  it('runs after the verdict recorder, so the recorder never sees a cancelled gate', () => {
    expect(job.needs).toEqual(expect.arrayContaining(['publication-gate', 'post-deploy-verdict']));
    expect(String(job.if)).toContain("needs.post-deploy-verdict.result == 'success'");
  });

  it('waits on every job a stand-down could still be running', () => {
    const others = Object.keys(workflow.jobs).filter(
      (name) => name !== 'stood-down-is-not-green' && name !== 'post-deploy-verdict'
    );
    const direct = new Set<string>([...job.needs, ...workflow.jobs['post-deploy-verdict'].needs]);
    for (const name of others) expect(direct.has(name), name).toBe(true);
  });

  it('cancels exactly its own run and holds no other write permission', () => {
    expect(job.permissions).toEqual({ actions: 'write' });
    expect(job.steps[0].env.RUN_ID).toBe('${{ github.run_id }}');
    expect(script).toContain('repos/$REPO/actions/runs/$RUN_ID/cancel');
    expect(workflow.jobs['publication-gate'].permissions.actions).toBe('read');
  });

  it('fails out loud rather than falling back to success when it cannot cancel', () => {
    const exits = script.match(/exit 1/g) ?? [];
    expect(exits.length).toBe(2);
    expect(script).not.toMatch(/exit 0/);
    expect(script).not.toContain('|| true');
  });

  it('keeps the recorder treating the stand-down as nothing to verify', () => {
    const outcome = decide(
      {
        source: 'club-arena.post-deploy-e2e',
        runId: '1',
        headSha: 'a'.repeat(40),
        gate: { name: 'gate', result: 'success', shouldRun: '' },
        lanes: [{ name: 'Client browser verification', result: 'skipped', owed: true }],
      },
      null
    );
    expect(outcome.action).toBe('none');
  });

  it('lets the red-workflow detector keep reporting the failure a stand-down follows', () => {
    const now = Date.parse('2026-10-26T00:00:00Z');
    const runs = [
      {
        name: 'Post-Deploy E2E',
        conclusion: 'cancelled',
        created_at: '2026-10-25T23:14:38Z',
        html_url: 'x',
      },
      {
        name: 'Post-Deploy E2E',
        conclusion: 'failure',
        created_at: '2026-10-25T23:00:54Z',
        html_url: 'y',
      },
    ];
    expect(isVerdict(runs[0])).toBe(false);
    expect(classifyWorkflow('Post-Deploy E2E', runs, now)?.consecutive).toBe(1);
  });
});

describe('a cancelled publisher that never received a job', () => {
  const check = workflow.jobs['empty-publisher'];
  it('keeps a successful dependency for normal publishes and explicit browser runs', () => {
    expect(check.if).toBeUndefined();
    expect(check.steps[1].if).toBeUndefined();
    expect(check.steps[1].run).toContain('Confirmed empty publisher');
    expect(workflow.jobs['production-e2e'].needs).toContain('publication-gate');
  });

  it('fails an admitted but skipped browser lane after recording its outcome', () => {
    const verdict = workflow.jobs['post-deploy-verdict'].steps.find(
      (step: { env?: { GATE_SHOULD_RUN?: string } }) => step.env?.GATE_SHOULD_RUN
    );
    const guard = verdict.run.split('node scripts/ci/record-post-deploy-verdict.mjs\n')[1];
    const run = (gate: string, client: string) =>
      execFileSync('bash', ['-ec', guard], {
        env: {
          PATH: process.env.PATH,
          GATE_SHOULD_RUN: gate,
          LANES: `skipped|The Live SEO Contract Holds\n${client}|Client browser verification`,
        },
      });
    expect(() => run('true', 'skipped')).toThrow();
    expect(() => run('', 'skipped')).not.toThrow();
    expect(() => run('true', 'success')).not.toThrow();
  });

  it('requires exact publisher evidence before skipping either checkout', () => {
    expect(check.permissions).toEqual({ actions: 'read' });
    expect(check.steps[0].if).toContain("github.event.workflow_run.conclusion == 'cancelled'");
    expect(check.steps[0].if).toContain("github.event.workflow_run.event == 'push'");
    expect(workflow.jobs['publication-gate'].needs).toBe('empty-publisher');
    expect(workflow.jobs['publication-gate'].if).toContain(
      "!cancelled() && needs.empty-publisher.outputs.empty != 'true'"
    );
    expect(job.if).toContain("needs.empty-publisher.outputs.empty == 'true'");
    expect(job.if).toContain("needs.record-production-check-outcomes.result == 'success'");
    expect(workflow.jobs['record-production-check-outcomes'].needs).toContain('empty-publisher');
  });

  it('executes the real read-only admission against zero, partial, stale and failed API replies', () => {
    const source = {
      id: 23,
      repository: { id: 99 },
      head_repository: { id: 99 },
      head_sha: 'a'.repeat(40),
      path: '.github/workflows/publish-club-arena.yml',
      event: 'push',
      head_branch: 'main',
      run_attempt: 1,
      status: 'completed',
      conclusion: 'cancelled',
    };
    const classify = (run: object, jobs: object | null) => {
      const script = `gh() {
        case "$2" in
          repos/org/repo/actions/runs/23) echo "$RUN_JSON";;
          'repos/org/repo/actions/runs/23/jobs?filter=all&per_page=1') [ -n "$JOBS_JSON" ] || return 1; echo "$JOBS_JSON";;
          *) return 1;;
        esac
      }
      ${check.steps[0].run}`;
      // Linux cannot reopen a Node child process socket through /dev/stdout.
      // Use a regular file, just as the Actions runner does.
      const dir = mkdtempSync(resolve(tmpdir(), 'publisher-output-'));
      try {
        const output = resolve(dir, 'output');
        writeFileSync(output, '');
        execFileSync('bash', ['-c', script], {
          encoding: 'utf8',
          env: {
            PATH: process.env.PATH,
            GITHUB_REPOSITORY: 'org/repo',
            SOURCE_RUN_ID: '23',
            REPO_ID: '99',
            SOURCE_SHA: source.head_sha,
            GITHUB_OUTPUT: output,
            RUN_JSON: JSON.stringify(run),
            JOBS_JSON: jobs ? JSON.stringify(jobs) : '',
          },
        });
        return readFileSync(output, 'utf8').trim();
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };
    const empty = { total_count: 0, jobs: [] };
    expect(classify(source, empty)).toBe('empty=true');
    for (const jobs of [
      null,
      {},
      { total_count: 1, jobs: [] },
      { total_count: 0, jobs: [{}] },
      { total_count: 1, jobs: [{ name: 'publish-to-origin', conclusion: 'success' }] },
    ])
      expect(classify(source, jobs)).toBe('');
    for (const patch of [
      { id: 1 },
      { head_repository: { id: 1 } },
      { head_sha: 'b'.repeat(40) },
      { path: 'other.yml' },
      { head_branch: 'topic' },
      { run_attempt: 2 },
      { event: 'repository_dispatch' },
      { status: 'pending' },
      { conclusion: 'success' },
    ])
      expect(classify({ ...source, ...patch }, empty)).toBe('');
  });
});

it('only a protected successor can stand down a scoped browser proof', () => {
  const dir = mkdtempSync(resolve(tmpdir(), 'scope-history-'));
  try {
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
    git('init', '-q', '-b', 'main');
    const commit = (title: string) => {
      git(
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=test@example.invalid',
        '-c',
        'commit.gpgsign=false',
        'commit',
        '-qm',
        title,
        '--allow-empty'
      );
      return git('rev-parse', 'HEAD');
    };
    const old = commit('old');
    const requested = commit('requested');
    const successor = commit('successor');
    git('checkout', '-qb', 'side', requested);
    const side = commit('side');
    git('remote', 'add', 'origin', dir);
    for (const key of ['hero-celebration-proof', 'desktop-table-layout-proof']) {
      const lane = workflow.jobs[key];
      const live = lane.steps.find((s: { id?: string }) => s.id === 'live').run;
      for (const [served, ready] of [
        [requested, 'true'],
        [successor, 'false'],
        [old, ''],
        [side, ''],
        ['unreadable', ''],
      ] as const) {
        const file = resolve(dir, 'outputs');
        writeFileSync(file, '');
        const run = spawnSync(
          'bash',
          [
            '-c',
            'curl() { printf \'{"ca_sha":"%s"}\\n\' "$ANSWER"; }\n' +
              live.replace('node scripts/ci/production-e2e-provenance.mjs', 'node "$READER"'),
          ],
          {
            cwd: dir,
            encoding: 'utf8',
            env: {
              ...process.env,
              READER: resolve(__dirname, '../../scripts/ci/production-e2e-provenance.mjs'),
              ANSWER: served,
              LIVE_SHA: requested,
              GITHUB_OUTPUT: file,
              GITHUB_STEP_SUMMARY: resolve(dir, 'summary'),
            },
          }
        );
        expect(run.status === 0, run.stderr).toBe(Boolean(ready));
        expect(readFileSync(file, 'utf8').trim()).toBe(ready ? 'ready=' + ready : '');
      }
      expect(lane.outputs.superseded).toContain("steps.live.outputs.ready == 'false'");
      expect(job.if).toContain('needs.' + key + ".result == 'success'");
      expect(job.if).toContain('needs.' + key + ".outputs.superseded == 'true'");
    }
    expect(job.if).toContain('!failure()');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('publication during verification', () => {
  const jobs = workflow.jobs;
  const recorder = jobs['post-deploy-verdict'].steps.find(
    (s: { id?: string }) => s.id === 'record'
  );
  const client = 'Client browser verification';
  const table = 'Live-table and engine verification';
  const sha = '1'.repeat(40);
  it('never makes the writer wait for browsers and retains the live release brackets', () => {
    const writer = parse(
      readFileSync('.github/workflows/publish-club-arena-transaction.yml', 'utf8')
    ).jobs['publish-to-origin'];
    expect(writer.concurrency).toMatchObject({ queue: 'max', 'cancel-in-progress': false });
    // No run-level lock (a-replaced-verification-never-waits-in-line.law.test.ts).
    expect(workflow.concurrency).toBeUndefined();
    for (const key of ['production-e2e', 'live-table-e2e'])
      expect(jobs[key].concurrency.group).not.toContain(writer.concurrency.group);
    for (const key of ['production-e2e', 'live-table-e2e']) {
      const lane = jobs[key];
      expect(lane.outputs.advanced).toContain('steps.release_window.outputs.superseded');
      const close = lane.steps.find((s: { id?: string }) => s.id === 'release_window').run;
      expect(close).toContain('production-e2e-provenance.mjs release-window');
      expect(close).toContain('superseded=true');
    }
    expect(job.if).toContain("!failure() && needs.post-deploy-verdict.result == 'success'");
    expect(job.if).toContain("needs.post-deploy-verdict.outputs.crossed == 'true'");
    expect(recorder.env.WINDOW_ADVANCED).toContain('needs.live-table-e2e.outputs.advanced');
    expect(recorder.env.WINDOW_ADVANCED).toContain('needs.production-e2e.outputs.advanced');
    expect(JSON.stringify(jobs['live-entry-verdict'])).toContain('ENTRY_WINDOW_CERTIFIED');
  });
  it.each(['production-e2e', 'live-table-e2e'])('keeps mid-run movement in %s', (key) => {
    const dir = mkdtempSync(resolve(tmpdir(), 'window-'));
    try {
      const close = jobs[key].steps.find(
        (step: { id?: string }) => step.id === 'release_window'
      ).run;
      const script = `mkdir e2e-report
        echo moved > e2e-report/superseded-non-verdicts.txt
        echo missing > e2e-report/fixture-non-verdicts.txt
        curl() { echo '{}'; }
        timeout() { return 0; }
        node() { cat; return 0; }
        ${close}`;
      execFileSync('bash', ['-c', script], {
        cwd: dir,
        env: {
          PATH: process.env.PATH,
          GITHUB_OUTPUT: 'out',
          GITHUB_STEP_SUMMARY: 'summary',
          EXPECTED_LIVE_SHA: sha,
          SEAT_MOVE_NOTICE_OUTCOME: 'success',
          RUNTIME_RESUMED: 'true',
          LIVE_COVERAGE_COMPLETE: 'true',
        },
      });
      const output = readFileSync(resolve(dir, 'out'), 'utf8');
      expect(output).toContain('superseded=true');
      expect(output).not.toContain('certified=true');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it.each([
    [sha, 'false', 'success', []],
    ['2'.repeat(40), 'false', 'success', [client, table]],
    [sha, 'true', 'success', [client, table]],
    [sha, 'true', 'failure', [client]],
  ] as const)(
    'records only stable successes for %s advanced=%s result=%s',
    (other, advanced, result, expected) => {
      const local = recorder.run.split('node scripts/ci/record-post-deploy-verdict.mjs')[0];
      const run = execFileSync('bash', ['-eu', '-c', local + 'printf "%s" "$NON_VERDICT_LANES"'], {
        encoding: 'utf8',
        env: {
          PATH: process.env.PATH,
          GITHUB_OUTPUT: '/dev/null',
          WINDOW_ADVANCED: advanced,
          BROWSER_SHA: sha,
          TABLE_SHA: other,
          CLIENT_NON_VERDICT: 'false',
          LIVE_TABLE_NON_VERDICT: 'false',
          SEO_OWED: 'true',
          SEAL_OWED: 'true',
          LANES: 'success|' + client + '\n' + result + '|' + table,
        },
      });
      expect(run.split('\n').filter(Boolean)).toEqual(expected);
    }
  );

  it.each([
    ['a client that certified nothing', 'true', '2'.repeat(40), 'true', true],
    ['a client certified on its own release while the tables moved', 'false', sha, 'true', false],
    ['two lanes certified on different releases', 'false', '2'.repeat(40), 'false', false],
    ['one stable release', 'false', sha, 'false', false],
  ] as const)(
    'retires a crossed run only for %s',
    (_name, nonVerdict, other, advanced, retired) => {
      // The live-table lane follows the public address, so a publish during it is
      // ordinary. Retiring the run for that hid a client certificate that held.
      const dir = mkdtempSync(resolve(tmpdir(), 'crossed-'));
      try {
        const output = resolve(dir, 'out');
        const local = recorder.run.split('node scripts/ci/record-post-deploy-verdict.mjs')[0];
        execFileSync('bash', ['-eu', '-c', `: > "$GITHUB_OUTPUT"\n${local}`], {
          env: {
            PATH: process.env.PATH,
            GITHUB_OUTPUT: output,
            WINDOW_ADVANCED: advanced,
            BROWSER_SHA: sha,
            TABLE_SHA: other,
            CLIENT_NON_VERDICT: nonVerdict,
            LIVE_TABLE_NON_VERDICT: 'false',
            SEO_OWED: 'true',
            SEAL_OWED: 'true',
            LANES: 'success|' + client + '\nsuccess|' + table,
          },
        });
        expect(readFileSync(output, 'utf8').includes('crossed=true')).toBe(retired);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  );
});
