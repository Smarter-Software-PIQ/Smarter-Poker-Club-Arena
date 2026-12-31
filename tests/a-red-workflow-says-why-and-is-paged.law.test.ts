/**
 * LAW: A RED WORKFLOW SAYS WHY, AND IS PAGED (2026-12-31).
 *
 * "Migration merge window" failed 53 times in a row on main in nine hours: a script had
 * begun to load a JSON file its sparse checkout leaves out. The detector named it after
 * six hours, in an issue without the job, the step or the error, and no production alert
 * was raised. "A red main is paged" was started 293 times by pushes in 41 hours, was
 * ended every time, and was not named at all, because `cancelled` is no verdict and its
 * other event did answer.
 */
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import * as facts from '../scripts/ci/lib/redWorkflowFacts.mjs';
import { collectActiveWorkflowRuns } from '../scripts/ci/lib/workflowVerdicts.mjs';
import * as watching from '../scripts/ci/pipeline-watch.mjs';

const {
  answeredElsewhere,
  askAgain,
  errorLine,
  factMarker,
  factsIn,
  isRepeated,
  starvedCandidates,
  whyRed,
  whyStarved,
} = facts as any;
const { MODES, RED_WORKFLOW, decideRedWorkflows, watch } = watching as any;

const ROOT = resolve(__dirname, '..');
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');
const HOUR = 3_600_000;
const NOW = Date.parse('2026-12-31T09:00:00Z');
const ago = (hours: number) => new Date(NOW - hours * HOUR).toISOString();
let ids = 0;
const run = (name: string, event: string, conclusion: string, hours: number, took = 0) => ({
  id: (ids += 1),
  name,
  event,
  conclusion,
  created_at: ago(hours),
  run_started_at: ago(hours),
  updated_at: ago(hours - took / 60),
  html_url: `https://example.invalid/${name}/${hours}`,
});
const T = '2026-12-31T08:15:40.0351872Z ';
const log = (...lines: string[]) => lines.map((line) => T + line).join('\n');

describe('the error of a failed job', () => {
  it('is the thrown error of the step that failed, as run 52929538321 printed it', () => {
    const said = errorLine(
      log(
        '##[group]Run node scripts/ci/merge-window-watch.mjs verdict',
        '##[endgroup]',
        'node:internal/modules/esm/resolve:275',
        "Error [ERR_MODULE_NOT_FOUND]: Cannot find module '/x/scripts/ci/money-functions.json' imported from /x/y.mjs",
        '##[error]Process completed with exit code 1.'
      )
    );
    expect(said).toContain('money-functions.json');
  });

  it('is the annotation when nothing was thrown, never only the exit code, and never an earlier step', () => {
    expect(
      errorLine(
        log(
          '##[group]Run npm test',
          'TypeError: an earlier step printed this and passed',
          '##[group]Run exit 1',
          '##[error]Production has applied migrations that this repo has no file for.',
          '##[error]Process completed with exit code 1.'
        )
      )
    ).toBe('Production has applied migrations that this repo has no file for.');
  });

  it('comes with its job and step, and a log that cannot be read keeps those', async () => {
    const jobs = [
      { id: 1, name: 'Fine', conclusion: 'success' },
      {
        id: 2,
        name: 'A missed merge window is paged',
        conclusion: 'failure',
        steps: [{ name: 'Read the last window', conclusion: 'failure' }],
      },
      { id: 3, name: 'Another', conclusion: 'failure' },
    ];
    const why = await whyRed(jobs, async () => {
      throw new Error('404');
    });
    expect(why).toEqual({
      job: 'A missed merge window is paged',
      step: 'Read the last window',
      error: 'its log could not be read',
      more: 1,
    });
  });

  it('says how to ask an audit again, and never how to start anything else', () => {
    expect(askAgain(read('.github/workflows/telemetry-exposure.yml'))).toBe(
      'audit-telemetry-exposure'
    );
    expect(askAgain(read('.github/workflows/publish-club-arena.yml'))).toBeNull();
  });
});

describe('five failures in a row over an hour do not wait for six hours', () => {
  it('alarms on repetition, and leaves a repair in progress alone', () => {
    expect(isRepeated({ consecutive: 5, hours: 1.2 })).toBe(true);
    expect(isRepeated({ consecutive: 5, hours: 0.3 })).toBe(false);
    expect(isRepeated({ consecutive: 2, hours: 3 })).toBe(false);
  });
});

describe('a workflow that keeps starting and never answers', () => {
  const pushes = Array.from({ length: 40 }, (_, i) => run('Red main', 'push', 'cancelled', i, 41));
  const others = [
    run('Red main', 'workflow_run', 'success', 2),
    run('Red main', 'workflow_run', 'success', 9),
  ];
  const newest = (list: any[]) =>
    [...list].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));

  it('is found by its event, though its other event answers', () => {
    const [found, ...rest] = starvedCandidates(newest([...pushes, ...others]), NOW, 6);
    expect(rest).toEqual([]);
    expect(found).toMatchObject({ name: 'Red main', event: 'push', runs: 40, lastAnswer: null });
    expect(found.others).toHaveLength(2);
  });

  it('is only superseded when another run finished the same jobs', () => {
    const cancelled = [{ name: 'Run the laws', conclusion: 'cancelled' }];
    expect(answeredElsewhere(cancelled, [{ name: 'Run the laws', conclusion: 'skipped' }])).toBe(
      false
    );
    expect(answeredElsewhere(cancelled, [{ name: 'Run the laws', conclusion: 'success' }])).toBe(
      true
    );
    // Replaced in the queue, before any job: the run that took its place did the work.
    expect(answeredElsewhere([], [{ name: 'Run the laws', conclusion: 'success' }])).toBe(true);
    expect(answeredElsewhere([], [])).toBe(false);
    // Not read is not an answer.
    expect(answeredElsewhere(null, [{ name: 'Run the laws', conclusion: 'success' }])).toBe(false);
  });

  it('is not one that answered since, one that is young, one that stopped asking, or one that skips', () => {
    const at = (list: any[]) => starvedCandidates(newest(list), NOW, 6);
    expect(at([...pushes, run('Red main', 'push', 'success', 0.5)])).toEqual([]);
    expect(at(pushes.slice(0, 5))).toEqual([]);
    expect(at(pushes.map((one) => ({ ...one, created_at: ago(900) })))).toEqual([]);
    expect(at(pushes.map((one) => ({ ...one, conclusion: 'skipped' })))).toEqual([]);
    // A quiet week and then three merges in a minute is not a week of waiting.
    expect(
      at([
        run('Quiet', 'push', 'success', 170),
        ...[0.3, 0.2, 0.1].map((h) => run('Quiet', 'push', 'cancelled', h)),
      ])
    ).toEqual([]);
  });

  it('says what the longest run was doing when it was ended', () => {
    const why = whyStarved([
      { name: 'short', conclusion: 'cancelled', started_at: ago(1), completed_at: ago(0.9) },
      {
        name: 'Run the laws',
        conclusion: 'cancelled',
        started_at: ago(2),
        completed_at: new Date(NOW - 2 * HOUR + 40 * 60_000).toISOString(),
        steps: [{ name: 'Run them, and what fails once more', conclusion: 'cancelled' }],
      },
    ]);
    expect(why.job).toBe('Run the laws');
    expect(why.error).toContain('40 minutes');
  });

  it('never blinds the detector to every other workflow', async () => {
    const api = async (path: string) =>
      path.includes('/actions/workflows?')
        ? { workflows: [{ id: 1, name: 'Red main', state: 'active' }] }
        : { workflow_runs: path.endsWith('&page=1') ? pushes : [] };
    const { runs } = await collectActiveWorkflowRuns(api, 'o/r', 'main');
    expect(starvedCandidates(runs, NOW, 6)).toHaveLength(1);
  });
});

describe('each one is a production alert', () => {
  const fact = {
    workflow: 'Migration merge window',
    kind: 'red',
    event: '',
    since: ago(8),
    runs: 53,
    why: { job: 'j', step: 's', error: 'Cannot find module', more: 0 },
  };
  const row = (hours: number, over: object = {}) => ({
    event_key: 'k',
    payload: fact,
    last_received_at: ago(hours),
    ...over,
  });

  it('the issue carries the facts, and a damaged one is unknown, never none', () => {
    const body = `text\n  ${factMarker(fact)}\n  ${factMarker({ ...fact, workflow: 'Å --> b' })}\n`;
    expect(factsIn(body)).toEqual([fact, { ...fact, workflow: 'Å --> b' }]);
    expect(factsIn('no facts')).toEqual([]);
    expect(factsIn(body.replace(/v1 \w{8}/, 'v1 broken!!'))).toBeNull();
  });

  it('fires once, comes back a day after somebody closed it, and is over when it is green', () => {
    const decide = (over: object) =>
      decideRedWorkflows({ facts: [fact], rows: [], open: [], now: NOW, ...over });
    const [first] = decide({}).fire;
    expect(first.payload.why.error).toBe('Cannot find module');
    expect(decide({ rows: [row(1)], open: [row(1)] }).fire).toEqual([]);
    expect(decide({ rows: [row(3)] }).fire).toEqual([]);
    const [again] = decide({ rows: [row(25)] }).fire;
    expect(again.key).not.toBe(first.key);
    expect(decide({ facts: [], rows: [row(1)], open: [row(1)] }).resolve).toHaveLength(1);
  });

  it('reads the detector`s own issue only, and an unreadable one changes nothing', async () => {
    const done: string[] = [];
    const store = {
      recent: async () => [],
      open: async (alert: any) =>
        alert === RED_WORKFLOW ? [row(1, { payload: { ...fact, workflow: 'Old' } })] : [],
      fire: async (alert: any, _key: string, payload: any) =>
        done.push(`fire ${alert.name} ${payload.workflow}`),
      resolve: async (alert: any) => done.push(`resolve ${alert.name}`),
    };
    const ask = async (body: string, login: string) => {
      done.length = 0;
      const api = {
        requestsLeft: async () => 5000,
        json: async (path: string) => {
          if (path.startsWith('issues?')) return [{ user: { login }, body }];
          throw new Error('not asked here');
        },
      };
      await watch('hourly', { api, store, now: NOW });
      return done.filter((line) => line.includes(RED_WORKFLOW.name));
    };
    expect(await ask(factMarker(fact), 'github-actions[bot]')).toEqual([
      'resolve WorkflowRedOnMain',
      'fire WorkflowRedOnMain Migration merge window',
    ]);
    expect(
      await ask('<!-- club-arena:main-health-fact:v1 e30= -->', 'github-actions[bot]')
    ).toEqual([]);
    expect(await ask(factMarker(fact), 'somebody')).toEqual(['resolve WorkflowRedOnMain']);
  });

  it('the issue is rewritten when nothing alarms any more, so a repaired workflow is not named', () => {
    const { jobs } = parse(read('.github/workflows/production-integrity-audit.yml'));
    const step = jobs.main_is_green.steps.find((one: any) => /^Close the alarm/.test(one.name));
    const dir = mkdtempSync(join(tmpdir(), 'main-health-'));
    const body = `<!-- club-arena:production-integrity-main-health:v1 -->\n${factMarker(fact)}`;
    const title = 'A workflow has been failing on main with nobody watching';
    const issue = { number: 7, title, body, labels: [{ name: 'main-health-reader' }] };
    // A `gh` that answers the two reads and keeps what it is told to write.
    writeFileSync(
      join(dir, 'gh'),
      `#!/bin/bash
case "$1 $2" in
  'label list') echo '[{"name":"main-health-reader"}]' ;;
  'issue list') cat "${dir}/issues.json" ;;
  *) echo "$1 $2 $3" >> "${dir}/did"; while [ $# -gt 0 ]; do [ "$1" = --body-file ] && cat "$2" > "${dir}/body"; shift; done ;;
esac
`,
      { mode: 0o755 }
    );
    const after = (log: string) => {
      writeFileSync(join(dir, 'issues.json'), JSON.stringify([issue]));
      writeFileSync(join(dir, 'log'), log);
      writeFileSync(join(dir, 'did'), '');
      execFileSync('bash', ['-c', step.run.replace(/[^ ]+main-green\.log/g, join(dir, 'log'))], {
        env: {
          ...process.env,
          PATH: `${dir}:${process.env.PATH}`,
          RUNNER_TEMP: dir,
          GITHUB_REPOSITORY: 'o/r',
        },
      });
      return readFileSync(join(dir, 'did'), 'utf8').trim();
    };
    try {
      expect(after('1 workflow(s) red on main, none past 6h that this detector owns')).toBe(
        'issue edit 7'
      );
      const now = readFileSync(join(dir, 'body'), 'utf8');
      expect(factsIn(now)).toEqual([]);
      expect(now).toContain('<!-- club-arena:production-integrity-main-health:v1 -->');
      expect(after("OK - every workflow's latest VERDICT on main is green.")).toBe('issue close 7');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('is asked every hour, after the detector has answered', () => {
    expect(MODES.hourly.map((one: any) => one.name)).toContain('watchRedWorkflows');
    const { jobs } = parse(read('.github/workflows/production-integrity-audit.yml'));
    expect(jobs.pipeline_watch.needs).toBe('main_is_green');
    expect(jobs.pipeline_watch.if).toMatch(/^always\(\) && /);
    const detector = read('scripts/ci/check-main-is-green.mjs');
    for (const used of ['starvedCandidates(', 'whyRed(', 'factMarker(', 'isRepeated('])
      expect(detector).toContain(used);
  });
});
