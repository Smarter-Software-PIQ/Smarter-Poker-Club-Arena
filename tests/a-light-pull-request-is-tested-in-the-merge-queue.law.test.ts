/**
 * LAW: while main has a merge queue a finished pull request runs the quick part of ci.yml and the heavy matrix runs
 * once, on the merge-group commit; while main has no queue, a pull request run is exactly what it was before this
 * existed; and the switch between the two cannot claim a queue that is not there.
 *
 * Why it was missing: the queue was prepared on 2026-11-11 and 2026-12-31 for correctness only (every required check
 * can answer on a merge-group commit). Nothing made the pull request side lighter, so the queue alone would have run
 * the heavy matrix on every push and again on every group commit: the cure for a saturated runner pool would have
 * doubled its load. docs/MERGE-QUEUE-READINESS.md section 6.
 *
 * What could go wrong, and what this law holds against each:
 *   - THE TWO BEHAVIOURS DRIFT APART. The light rule reaches a job condition in one pinned form, beside the draft
 *     rule, and a gate through one pinned expression. Every condition and expression is evaluated as written over
 *     every kind of change, and with the switch off each equals the same text with the light rule taken out.
 *   - A LIGHT GREEN HIDES A FAILURE. Only "skipped" is ever excused, only on a light run. Every job condition and
 *     gate script is run as written: a quick job that fails, or a heavy job that failed or was cancelled, is as red
 *     on a light run as on a complete one.
 *   - THE SWITCH SAYS ON AND THERE IS NO QUEUE. Then a light green would merge untested. The switch is believed
 *     only together with GitHub's own answer that main has a merge queue rule, and no answer is not yes.
 *   - A DRAFT, A SUPERSEDED HEAD, A MERGE GROUP OR THE SCHEDULE GETS LIGHTER. None can.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { checkName } from './helpers/ciShards';
import { requireFixtureNativeResult } from '../scripts/ci/fixture-native-gate.mjs';
import {
  FULL_RUN_LINE,
  LIGHT_NOTICE_TITLE,
  OFF,
  ON,
  QUEUED_BRANCH,
  SWITCH,
  completeBeforeAsking,
  decide,
  main,
} from '../scripts/ci/pull-request-run-mode.mjs';
import {
  DECIDING_CHECK,
  decidingCheck,
  headState,
  lightHeads,
} from '../scripts/ci/light-pull-request-heads.mjs';

const ROOT = resolve(__dirname, '..');
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');
const ciText = read('.github/workflows/ci.yml');
const ci = parse(ciText);
const jobs = ci.jobs as Record<string, any>;
const oneLine = (value: unknown) => String(value ?? '').replace(/\s+/g, ' ');

type Outputs = Record<string, string | undefined>;
type Results = Record<string, string>;
type Run = { event?: string; outputs: Outputs; forced?: Results; changes?: string };

const DRAFT = "needs.changes.outputs.draft != 'true'";
const LIGHT = "needs.changes.outputs.light != 'true'";
/** The one way a gate hears of a light run. */
const DEFERRED =
  "${{ github.event_name == 'pull_request' && needs.changes.result == 'success' && needs.changes.outputs.light == 'true' && needs.changes.outputs.draft != 'true' && needs.changes.outputs.head_current != 'false' }}";
const heldBack = Object.keys(jobs).filter((id) => oneLine(jobs[id].if).includes(DRAFT));

const githubOf = (event: string) => ({
  event_name: event,
  repository: 'o/r',
  event: {
    schedule: event === 'schedule' ? '35 6 * * *' : '',
    pull_request: { number: 7, head: { sha: 'a'.repeat(40), repo: { full_name: 'o/r' } } },
  },
});

/** Evaluates one GitHub expression with this run's answers. */
function evaluate(expression: string, run: Run, results: Results, vars: Outputs = {}) {
  const needs = Object.fromEntries(
    Object.keys(jobs).map((id) => [
      id,
      { result: results[id] ?? 'skipped', outputs: id === 'changes' ? run.outputs : {} },
    ])
  );
  return new Function(
    'needs',
    'github',
    'vars',
    'cancelled',
    'always',
    `return (${oneLine(expression).replace(/needs\.([\w-]+)/g, 'needs["$1"]')});`
  )(
    needs,
    githubOf(run.event ?? 'pull_request'),
    vars,
    () => false,
    () => true
  );
}
const fill = (text: unknown, run: Run, results: Results) =>
  String(text).replace(/\$\{\{([^}]*)\}\}/g, (_, expression) =>
    String(evaluate(expression, run, results) ?? '')
  );

/** Runs the gate's own scripts, as written. */
function scripts(id: string) {
  return (run: Run, results: Results) => {
    for (const step of jobs[id].steps) {
      if (!step.run || step.name === 'A draft is not tested yet') continue;
      const env = Object.fromEntries(
        Object.entries(step.env ?? {}).map(([key, value]) => [key, fill(value, run, results)])
      );
      const ran = spawnSync('bash', ['-e', '-c', fill(step.run, run, results)], {
        encoding: 'utf8',
        env: { PATH: process.env.PATH!, GITHUB_STEP_SUMMARY: '/dev/null', ...env },
      });
      if (ran.status !== 0) return 'failure';
    }
    return 'success';
  };
}

const gateStep = (id: string, env: string) =>
  jobs[id].steps.find((step: any) => step.env && env in step.env);

const GATES: Record<string, (run: Run, results: Results) => string> = {
  unit: scripts('unit'),
  server: scripts('server'),
  build_gate: scripts('build_gate'),
  'css-beats-gate': scripts('css-beats-gate'),
  // Its script is a module, so the module is asked, with the step's own environment.
  typecheck: (run, results) => {
    const env = gateStep('typecheck', 'COMPILE_RESULT').env;
    const value = (key: string) => fill(env[key], run, results);
    try {
      requireFixtureNativeResult({
        eventName: value('CI_EVENT_NAME'),
        credentialResult: value('CREDENTIAL_RESULT'),
        compileResult: value('COMPILE_RESULT'),
        chipJournalResult: value('CHIP_JOURNAL_RESULT'),
        fleetThroughputResult: value('FLEET_THROUGHPUT_RESULT'),
        diffResult: value('DIFF_RESULT'),
        fixtureChanged: value('FIXTURE_CHANGED'),
        nativeResult: value('NATIVE_RESULT'),
        nativeVerified: 'true',
        sourceSha: 'a'.repeat(40),
        nativeSourceSha: 'a'.repeat(40),
        changeTier: value('CHANGE_TIER'),
        lightDeferred: value('LIGHT_DEFERRED'),
      });
      return 'success';
    } catch {
      return 'failure';
    }
  },
};

/** Every job of the run: skipped by its own condition, forced to a result, or passed. Then the gates. */
const simulated = new Map<string, Results>();
function simulate(run: Run): Results {
  const key = JSON.stringify([
    run.event,
    run.changes,
    run.forced,
    Object.entries(run.outputs).sort(),
  ]);
  if (!simulated.has(key)) simulated.set(key, settleAll(run));
  return { ...simulated.get(key)! };
}
function settleAll(run: Run) {
  const results: Results = { changes: run.changes ?? 'success' };
  const settle = (id: string): string => {
    if (results[id]) return results[id];
    const job = jobs[id];
    ([job.needs ?? []].flat() as string[]).forEach(settle);
    const admitted = job.if === undefined || Boolean(evaluate(job.if, run, results));
    results[id] = !admitted
      ? 'skipped'
      : run.forced?.[id]
        ? run.forced[id]
        : id in GATES
          ? GATES[id](run, results)
          : 'success';
    return results[id];
  };
  Object.keys(jobs).forEach(settle);
  return results;
}

/** The required contexts this workflow reports (ruleset 21163380) and the jobs that carry them. */
const REQUIRED: Record<string, string> = {
  'TypeScript Check': 'typecheck',
  'Client Unit Tests (vitest)': 'unit',
  'Server Engine (typecheck + tests)': 'server',
  'Production Build': 'build_gate',
  'CSS Beat E2E (multi-table + animations)': 'css-beats-gate',
  'Weekly refusal receipt cover': 'weekly-refusal-cover',
  'Promo play-through lock ledger and fee meter': 'promo-play-through',
  'Incident class proofs': 'incident-class-proofs',
};
/** The gates that can excuse a held-back suite. */
const EXCUSING = ['typecheck', 'unit', 'server', 'build_gate', 'css-beats-gate'];

const ANSWERS: Record<string, Outputs> = {
  docs: { src: 'false', server: 'false', engine: 'false', tests: 'false', fixture: 'false' },
  tests: { src: 'false', server: 'false', engine: 'false', tests: 'true', fixture: 'false' },
  style: {
    src: 'true',
    server: 'false',
    engine: 'false',
    tests: 'false',
    fixture: 'false',
    tier: 'simple',
    browser_tier: 'simple',
    component_shards: '[]',
    playfield: 'false',
  },
  client: { src: 'true', server: 'false', engine: 'false', tests: 'true', fixture: 'false' },
  'client file the server reads': {
    src: 'true',
    server: 'true',
    engine: 'false',
    listed_client_only: 'true',
    tests: 'false',
    fixture: 'false',
  },
  'repository file the server reads': {
    src: 'false',
    server: 'true',
    engine: 'false',
    accounting: 'false',
    tests: 'false',
    fixture: 'false',
  },
  engine: {
    src: 'false',
    server: 'true',
    engine: 'true',
    accounting: 'false',
    tests: 'false',
    fixture: 'false',
  },
  money: { src: 'false', server: 'true', engine: 'true', tests: 'false', fixture: 'false' },
  image: {
    src: 'false',
    server: 'true',
    engine: 'true',
    native_image: 'true',
    tests: 'false',
    fixture: 'true',
  },
  everything: { src: 'true', server: 'true', engine: 'true', tests: 'true', fixture: 'true' },
};
const KINDS = Object.keys(ANSWERS);
const complete = (answer: Outputs): Outputs => ({
  tier: 'full',
  native_image: 'false',
  listed_client_only: 'false',
  head_current: 'true',
  draft: 'false',
  ...answer,
});
/**
 * Every answer `light` can hold that is not the one word that turns it on. GitHub compares strings without regard to
 * case, so `TRUE` is not in this list; the script writes `light=true` and nothing else.
 */
const NOT_ON = [undefined, '', 'false', 'off', ' true', 'on', '1'];

/** Every job a gate hears from, however far away. */
const behind = (id: string): string[] =>
  ([jobs[id].needs ?? []].flat() as string[]).flatMap((n) => [n, ...behind(n)]);

/** Every file under a folder of the repository. */
const files = (folder: string): string[] =>
  readdirSync(join(ROOT, folder), { withFileTypes: true }).flatMap((entry) => {
    const path = `${folder}/${entry.name}`;
    if (entry.name === 'node_modules') return [];
    return entry.isDirectory() ? files(path) : entry.isFile() ? [path] : [];
  });

describe('the switch: one variable, believed only with a queue that is really there', () => {
  const yes = {
    eventName: 'pull_request',
    switchValue: ON,
    draft: 'false',
    headCurrent: 'true',
    rules: [{ type: 'deletion' }, { type: 'merge_queue', parameters: {} }],
    pullRequest: {
      state: 'open',
      draft: false,
      base: { ref: QUEUED_BRANCH },
      body: 'Lane: ci-and-agent-tooling\n\nWhat it does.',
    },
  };

  it('has one name and two values', () => {
    expect(SWITCH).toBe('MAIN_MERGE_QUEUE');
    expect([ON, OFF]).toEqual(['on', 'off']);
    expect(QUEUED_BRANCH).toBe('main');
  });

  it('is light for the one fully read yes', () => {
    expect(decide(yes)).toMatchObject({ light: true, wrong: false });
    expect(decide({ ...yes, pullRequest: { ...yes.pullRequest, body: null } }).light).toBe(true);
    expect(decide({ ...yes, pullRequest: { ...yes.pullRequest, body: '' } }).light).toBe(true);
  });

  it.each([
    ['a merge group', { eventName: 'merge_group' }],
    ['the schedule', { eventName: 'schedule' }],
    ['an event nobody named', { eventName: undefined }],
    ['the switch off', { switchValue: OFF }],
    ['the switch unset', { switchValue: undefined }],
    ['the switch empty', { switchValue: '' }],
    ['the switch in capitals', { switchValue: 'ON' }],
    ['the switch with a space', { switchValue: ' on' }],
    ['the switch as true', { switchValue: 'true' }],
    ['a draft', { draft: 'true' }],
    ['a draft answer that never came', { draft: '' }],
    ['a superseded head', { headCurrent: 'false' }],
    ['a head answer that never came', { headCurrent: undefined }],
    ['rules that could not be read', { rules: null }],
    ['rules that are not a list', { rules: { message: 'Not Found' } }],
    ['a rule without a type', { rules: [{ type: 'merge_queue' }, {}] }],
    ['a rule that is not an object', { rules: [{ type: 'merge_queue' }, null] }],
    ['a pull request that could not be read', { pullRequest: null }],
    ['a closed pull request', { pullRequest: { ...yes.pullRequest, state: 'closed' } }],
    ['a draft, read live', { pullRequest: { ...yes.pullRequest, draft: true } }],
    ['a draft flag that is missing', { pullRequest: { ...yes.pullRequest, draft: undefined } }],
    ['another base branch', { pullRequest: { ...yes.pullRequest, base: { ref: 'release' } } }],
    ['a description of an unknown shape', { pullRequest: { ...yes.pullRequest, body: 7 } }],
  ])('is complete for %s', (_, change) => {
    const answer = decide({ ...yes, ...(change as object) } as any);
    expect(answer.light).toBe(false);
    expect(answer.reason).toMatch(/\w/);
  });

  it('says the switch is wrong when it is on and main has no merge queue', () => {
    for (const rules of [[], [{ type: 'deletion' }, { type: 'required_status_checks' }]]) {
      const answer = decide({ ...yes, rules });
      expect(answer).toMatchObject({ light: false, wrong: true });
      expect(answer.reason).toContain('no merge queue rule');
    }
    // Every other refusal is an ordinary complete run, not a wrong switch.
    expect(decide({ ...yes, switchValue: OFF }).wrong).toBe(false);
    expect(decide({ ...yes, rules: null }).wrong).toBe(false);
  });

  it('runs everything on request: a line CI: full in the description', () => {
    const asks = (body: string) =>
      decide({ ...yes, pullRequest: { ...yes.pullRequest, body } }).light === false;
    expect(asks('CI: full')).toBe(true);
    expect(asks('Lane: x\r\nCI: full\r\nmore')).toBe(true);
    expect(asks('Lane: x\n  ci:   FULL  \n')).toBe(true);
    expect(asks('Lane: x\nCI:full')).toBe(true);
    // A sentence that mentions it is not the line.
    expect(asks('We could ask for CI: full here.')).toBe(false);
    expect(asks('CI: fuller')).toBe(false);
    expect(asks('`CI: full`')).toBe(false);
    expect(FULL_RUN_LINE.flags).toContain('m');
  });

  it('asks GitHub nothing until a light run is possible, and writes the output only for a yes', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mode-'));
    try {
      const out = join(dir, 'out');
      const env = (more: Record<string, string | undefined> = {}) => ({
        CI_EVENT_NAME: 'pull_request',
        SWITCH_VALUE: ON,
        CI_DRAFT: 'false',
        CI_HEAD_CURRENT: 'true',
        CI_PR_NUMBER: '7',
        GITHUB_REPOSITORY: 'o/r',
        GITHUB_OUTPUT: out,
        ...more,
      });
      const go = (
        more: Record<string, string | undefined>,
        answers: Record<string, { status: number; stdout: string }>
      ) => {
        writeFileSync(out, '');
        const asked: string[] = [];
        const said: string[] = [];
        const answer = main(
          env(more) as any,
          ((_: string, args: string[]) => {
            asked.push(args.join(' '));
            return answers[args[1]] ?? { status: 1, stdout: '' };
          }) as any,
          (line: string) => said.push(line)
        );
        return { answer, asked, said: said.join('\n'), output: readFileSync(out, 'utf8') };
      };
      const rulesPath = 'repos/o/r/rules/branches/main?per_page=100';
      const pullPath = 'repos/o/r/pulls/7';
      const ok = (value: unknown) => ({ status: 0, stdout: JSON.stringify(value) });
      const both = { [rulesPath]: ok(yes.rules), [pullPath]: ok(yes.pullRequest) };

      const light = go({}, both);
      expect(light.asked).toEqual([`api ${rulesPath}`, `api ${pullPath}`]);
      expect(light.output).toBe('light=true\n');
      expect(light.said).toContain(`::notice title=${LIGHT_NOTICE_TITLE}::`);

      // Off, a draft, a merge group: nothing is asked and nothing is written.
      for (const more of [
        { SWITCH_VALUE: OFF },
        { SWITCH_VALUE: undefined },
        { CI_DRAFT: 'true' },
        { CI_HEAD_CURRENT: 'false' },
        { CI_EVENT_NAME: 'merge_group' },
        { CI_PR_NUMBER: '' },
        { GITHUB_REPOSITORY: 'not a repository' },
      ]) {
        const quiet = go(more, both);
        expect(quiet.asked, JSON.stringify(more)).toEqual([]);
        expect(quiet.output, JSON.stringify(more)).toBe('');
        expect(quiet.answer.light).toBe(false);
      }

      // On, and main has no queue: one question, a warning, a complete run.
      const wrong = go(
        {},
        { [rulesPath]: ok([{ type: 'deletion' }]), [pullPath]: ok(yes.pullRequest) }
      );
      expect(wrong.asked).toEqual([`api ${rulesPath}`]);
      expect(wrong.output).toBe('');
      expect(wrong.said).toContain(`::warning title=${SWITCH} IS ON BUT MAIN HAS NO MERGE QUEUE::`);

      // GitHub did not answer, or answered something that is not JSON: complete.
      for (const answers of [
        {},
        { [rulesPath]: { status: 0, stdout: 'not json' } },
        { [rulesPath]: ok(yes.rules) },
        { [rulesPath]: ok(yes.rules), [pullPath]: { status: 0, stdout: '' } },
        { [rulesPath]: ok(yes.rules), [pullPath]: ok({ ...yes.pullRequest, body: 'CI: full' }) },
      ]) {
        const unread = go({}, answers as any);
        expect(unread.output, JSON.stringify(answers)).toBe('');
        expect(unread.said).toContain('Complete run: ');
        expect(unread.said).not.toContain(LIGHT_NOTICE_TITLE);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('completeBeforeAsking and decide agree on every answer this run already holds', () => {
    for (const eventName of ['pull_request', 'merge_group', 'schedule', undefined])
      for (const switchValue of [ON, OFF, '', undefined, 'ON'])
        for (const draft of ['true', 'false', ''])
          for (const headCurrent of ['true', 'false', undefined]) {
            const held = { eventName, switchValue, draft, headCurrent } as any;
            const early = completeBeforeAsking(held);
            const answer = decide({ ...held, rules: yes.rules, pullRequest: yes.pullRequest });
            expect(answer.light, JSON.stringify(held)).toBe(early === null);
          }
  });
});

describe('the wiring in ci.yml', () => {
  const steps = jobs.changes.steps as any[];
  const mode = steps.find((step) => step.id === 'mode');

  it('the answer is one output of "What changed", written by one step', () => {
    expect(jobs.changes.outputs.light).toBe('${{ steps.mode.outputs.light }}');
    expect(mode.run).toBe('node scripts/ci/pull-request-run-mode.mjs');
    expect(ciText.match(/steps\.mode\.outputs\./g)).toHaveLength(1);
    expect(read('scripts/ci/pull-request-run-mode.mjs')).toContain("'light=true\\n'");
  });

  it('the step does not start unless the event is a pull request and the switch is on', () => {
    expect(mode.if).toBe(`github.event_name == 'pull_request' && vars.${SWITCH} == '${ON}'`);
    const starts = (event: string, value: string | undefined) =>
      Boolean(evaluate(mode.if, { event, outputs: {} }, {}, { [SWITCH]: value }));
    expect(starts('pull_request', ON)).toBe(true);
    // GitHub compares strings without regard to case, so `ON` may start the step. The script is exact: see
    // "is complete for the switch in capitals" above.
    for (const value of [undefined, '', OFF, 'true', '1', ' on'])
      expect(starts('pull_request', value), String(value)).toBe(false);
    for (const event of ['merge_group', 'schedule', 'push', 'workflow_dispatch'])
      expect(starts(event, ON), event).toBe(false);
  });

  it('a step that fails, hangs or is skipped leaves no answer, and no answer is a complete run', () => {
    expect(mode['continue-on-error']).toBe(true);
    expect(mode['timeout-minutes']).toBeLessThanOrEqual(5);
    expect(mode.env).toEqual({
      GH_TOKEN: '${{ github.token }}',
      SWITCH_VALUE: `\${{ vars.${SWITCH} }}`,
      CI_EVENT_NAME: '${{ github.event_name }}',
      CI_PR_NUMBER: '${{ github.event.pull_request.number }}',
      CI_DRAFT: '${{ steps.head.outputs.draft }}',
      CI_HEAD_CURRENT: '${{ steps.head.outputs.head_current }}',
    });
    // It reads the draft and head answers, so it comes after the step that gives them.
    expect(steps.indexOf(mode)).toBeGreaterThan(steps.findIndex((step) => step.id === 'head'));
    // The token it asks GitHub with can read and nothing else.
    expect(jobs.changes.permissions).toEqual({ contents: 'read', 'pull-requests': 'read' });
  });

  it('the switch is read in that one step and written by the ruleset writer alone', () => {
    const code = ciText
      .split('\n')
      .filter((line) => !line.trim().startsWith('#'))
      .join('\n');
    expect(code.match(new RegExp(`vars\\.${SWITCH}`, 'g'))).toHaveLength(2);
    const named = [...files('.github'), ...files('scripts')]
      .filter((path) => /\.(ya?ml|mjs|cjs|js|ts|sh|py)$/.test(path))
      .filter((path) => read(path).includes(SWITCH));
    const allowed = [
      '.github/workflows/ci.yml',
      'scripts/ci/pull-request-run-mode.mjs',
      'scripts/ci/light-pull-request-heads.mjs',
      // The writer: it sets the variable when it turns main's merge queue on or off.
      'scripts/ci/apply-main-ruleset.mjs',
    ];
    for (const path of named) expect(allowed, path).toContain(path);
    expect(named).toEqual(expect.arrayContaining(allowed.slice(0, 3)));
  });
});

describe('with the switch off a pull request run is what it was', () => {
  it('the light rule reaches a job condition in one form only, beside the draft rule', () => {
    expect(heldBack.length).toBeGreaterThanOrEqual(14);
    for (const [id, job] of Object.entries(jobs)) {
      const condition = oneLine(job.if);
      if (heldBack.includes(id)) {
        expect(condition, id).toContain(`!cancelled() && ${DRAFT} && ${LIGHT} && `);
        expect(condition.split('outputs.light'), id).toHaveLength(2);
      } else expect(condition, id).not.toContain('outputs.light');
      // Never in a name, a matrix, a concurrency group or what a job needs.
      for (const key of ['name', 'needs', 'strategy', 'concurrency', 'runs-on', 'outputs'])
        if (id !== 'changes' || key !== 'outputs')
          expect(JSON.stringify(job[key] ?? ''), `${id}.${key}`).not.toContain('light');
    }
  });

  it('every condition equals the same condition with the light rule taken out', () => {
    let compared = 0;
    for (const id of heldBack) {
      const now = oneLine(jobs[id].if);
      const before = now.replace(` && ${LIGHT}`, '');
      expect(before, id).not.toContain('outputs.light');
      for (const event of ['pull_request', 'merge_group', 'schedule'])
        for (const kind of KINDS)
          for (const draft of ['true', 'false', undefined])
            for (const head_current of ['true', 'false', undefined])
              for (const changes of ['success', 'failure', 'cancelled'])
                for (const light of NOT_ON) {
                  const outputs = { ...complete(ANSWERS[kind]), draft, head_current, light };
                  const results = { changes };
                  expect(
                    Boolean(evaluate(now, { event, outputs }, results)),
                    `${id} ${event} ${kind} draft=${draft} head=${head_current} changes=${changes} light=${light}`
                  ).toBe(Boolean(evaluate(before, { event, outputs }, results)));
                  compared += 1;
                }
    }
    expect(compared).toBeGreaterThan(10_000);
  });

  it('a gate hears of a light run through one expression, which is false unless light is the word true', () => {
    const mentions = ciText.split('outputs.light').length - 1;
    const deferred = ciText.split(DEFERRED).length - 1;
    // The output itself, one condition per held-back job, and the gates' one expression.
    expect(mentions).toBe(1 + heldBack.length + deferred);
    expect(deferred).toBeGreaterThanOrEqual(7);
    for (const id of EXCUSING)
      expect(JSON.stringify(jobs[id].steps), id).toContain('LIGHT_DEFERRED');
    for (const [id, job] of Object.entries(jobs))
      for (const step of job.steps ?? []) {
        for (const [key, value] of Object.entries(step.env ?? {}))
          if (key === 'LIGHT_DEFERRED' || String(value).includes('outputs.light'))
            expect(`${key}=${value}`, id).toBe(`LIGHT_DEFERRED=${DEFERRED}`);
        expect(oneLine(step.if), id).not.toContain('outputs.light');
      }
    const expression = DEFERRED.slice(3, -2);
    for (const event of ['pull_request', 'merge_group', 'schedule'])
      for (const changes of ['success', 'failure', 'cancelled', 'skipped'])
        for (const draft of ['true', 'false', undefined])
          for (const head_current of ['true', 'false', undefined])
            for (const light of [...NOT_ON, 'true'])
              expect(
                evaluate(
                  expression,
                  { event, outputs: { draft, head_current, light } },
                  { changes }
                ),
                `${event} ${changes} draft=${draft} head=${head_current} light=${light}`
              ).toBe(
                event === 'pull_request' &&
                  changes === 'success' &&
                  light === 'true' &&
                  draft !== 'true' &&
                  head_current !== 'false'
              );
  });

  it('a gate script only ever asks whether that expression is the word true', () => {
    const asks =
      /^\s*(?:el)?if \[ "\$LIGHT_DEFERRED" = true \](?: && \[ "\$[A-Z_]+" = skipped \])?; then$/;
    let lines = 0;
    for (const [id, job] of Object.entries(jobs))
      for (const step of job.steps ?? [])
        for (const line of String(step.run ?? '').split('\n')) {
          if (!line.includes('LIGHT_DEFERRED')) continue;
          lines += 1;
          if (line.trim() === `LIGHT_DEFERRED='${DEFERRED}'`) expect(id).toBe('verdict');
          else expect(line, id).toMatch(asks);
        }
    expect(lines).toBeGreaterThanOrEqual(9);
    const gate = read('scripts/ci/fixture-native-gate.mjs');
    expect(gate).toContain(
      "lightDeferred === 'true' && eventName === 'pull_request' && diffResult === 'success'"
    );
    expect(gate.match(/lightDeferred/g)).toHaveLength(3);
  });

  it('the compile gate is moved by nothing but the word true, and then only for a skipped probe', () => {
    const outcome = (input: Record<string, unknown>) => {
      try {
        requireFixtureNativeResult(input as any);
        return 'success';
      } catch (error) {
        return (error as Error).message.split(':')[0];
      }
    };
    const RESULTS = ['success', 'failure', 'cancelled', 'skipped', 'timed_out'];
    for (const eventName of ['pull_request', 'merge_group'])
      for (const diffResult of ['success', 'failure'])
        for (const changeTier of ['full', 'simple', undefined])
          for (const chipJournalResult of RESULTS)
            for (const fleetThroughputResult of RESULTS)
              for (const compileResult of ['success', 'failure', 'cancelled']) {
                const input = {
                  eventName,
                  credentialResult: 'success',
                  compileResult,
                  chipJournalResult,
                  fleetThroughputResult,
                  diffResult,
                  fixtureChanged: 'false',
                  nativeResult: 'skipped',
                  changeTier,
                };
                const today = outcome(input);
                for (const lightDeferred of ['false', '', 'TRUE', '1', undefined])
                  expect(outcome({ ...input, lightDeferred }), JSON.stringify(input)).toBe(today);
                const light = outcome({ ...input, lightDeferred: 'true' });
                const probes = [chipJournalResult, fleetThroughputResult];
                const onlyHeldBack =
                  eventName === 'pull_request' &&
                  diffResult === 'success' &&
                  compileResult === 'success' &&
                  probes.every((result) => result === 'success' || result === 'skipped');
                // Green where today is green, green where the only thing missing was held back, red otherwise.
                expect(light === 'success', JSON.stringify(input)).toBe(
                  today === 'success' || onlyHeldBack
                );
                if (probes.every((result) => result !== 'skipped'))
                  expect(light, JSON.stringify(input)).toBe(today);
              }
  });

  it.each(KINDS)('%s: every job and every gate answers the same for any light but true', (kind) => {
    for (const [draft, head_current] of [
      ['false', 'true'],
      ['true', 'true'],
      ['false', 'false'],
    ]) {
      const outputs = { ...complete(ANSWERS[kind]), draft, head_current };
      const today = simulate({ outputs });
      for (const light of ['', 'false'])
        expect(
          simulate({ outputs: { ...outputs, light } }),
          `${draft} ${head_current} ${light}`
        ).toEqual(today);
    }
  });
});

describe('with the switch on a pull request run is light and never hides a failure', () => {
  const ready = (kind: string, more: Partial<Run> = {}) =>
    simulate({ outputs: complete(ANSWERS[kind]), ...more });
  const light = (kind: string, more: Partial<Run> = {}) =>
    simulate({ outputs: { ...complete(ANSWERS[kind]), light: 'true' }, ...more });
  const draft = (kind: string, more: Outputs = {}) =>
    simulate({ outputs: { ...complete(ANSWERS[kind]), draft: 'true', ...more } });

  it('names the required checks as ci.yml names them', () => {
    for (const [context, id] of Object.entries(REQUIRED))
      expect(checkName(jobs[id].name)).toBe(context);
    for (const id of EXCUSING) expect(Object.values(REQUIRED)).toContain(id);
  });

  it.each(KINDS)('%s: starts exactly what a draft starts', (kind) => {
    const asLight = light(kind);
    const asDraft = draft(kind);
    for (const id of heldBack) expect(asLight[id], id).toBe('skipped');
    for (const id of Object.keys(jobs))
      expect(asLight[id] === 'skipped', id).toBe(asDraft[id] === 'skipped');
  });

  it.each(KINDS)('%s: every job that is not held back runs as on a complete run', (kind) => {
    const asReady = ready(kind);
    const asLight = light(kind);
    // These three read the held-back jobs: the gates answer in their place, and the report says so.
    const readers = ['unit', 'build_gate', 'verdict'];
    for (const id of Object.keys(jobs))
      if (!heldBack.includes(id) && !readers.includes(id))
        expect(asLight[id], id).toBe(asReady[id]);
    // A simple change's one machine answered under the required name; held back, the gate does.
    for (const id of ['unit', 'build_gate'])
      if (asReady[id] === 'skipped' && asLight[id] !== 'skipped') {
        expect(asReady[id === 'unit' ? 'unit_shards' : 'build'], id).toBe('success');
        expect(asLight[id], id).toBe('success');
      } else expect(asLight[id], id).toBe(asReady[id]);
  });

  it.each(KINDS)(
    '%s: every required check answers, green, so the pull request can be queued',
    (kind) => {
      const asReady = ready(kind);
      const asLight = light(kind);
      for (const [context, id] of Object.entries(REQUIRED)) {
        expect(asLight[id], `${kind}: ${context}`).not.toBe('failure');
        // GitHub reads a skipped required job as passed, today and on a light run alike.
        if (asReady[id] === 'skipped' && !['unit', 'build_gate'].includes(id))
          expect(asLight[id], `${kind}: ${context}`).toBe('skipped');
      }
    }
  );

  it.each(KINDS)(
    '%s: a quick job that fails or is cancelled is as red as on a complete run',
    (kind) => {
      const noticed = Object.values(REQUIRED).flatMap((id) => [id, ...behind(id)]);
      const quick = Object.keys(jobs).filter(
        (id) => noticed.includes(id) && !heldBack.includes(id) && !(id in GATES) && id !== 'changes'
      );
      expect(quick).toEqual(
        expect.arrayContaining([
          'typecheck_compile',
          'credential_gate',
          'fixture_native',
          'incident-class-proofs',
        ])
      );
      for (const id of quick)
        for (const bad of id === 'typecheck_compile' ? ['failure', 'cancelled'] : ['failure']) {
          const forced = { [id]: bad };
          const asReady = ready(kind, { forced });
          const asLight = light(kind, { forced });
          for (const required of Object.values(REQUIRED))
            if (required === id || behind(required).includes(id))
              expect(asLight[required], `${kind}: ${id} ${bad} -> ${required}`).toBe(
                asReady[required]
              );
        }
    }
  );

  it('a held-back job that failed or was cancelled all the same is never excused', () => {
    // It cannot start on a light run. If a later edit lets one start, its result counts as it does today.
    const heard = (gate: string) => [jobs[gate].needs ?? []].flat() as string[];
    for (const id of heldBack) {
      const gates = EXCUSING.filter((gate) => heard(gate).includes(id));
      // The browser harness build is read by the browser jobs, and they by their gate.
      if (id === 'css-beats-build') expect(behind('css-beats-gate'), id).toContain(id);
      else expect(gates.length, id).toBeGreaterThan(0);
      // Judged where the job is due: a gate does not read a job the change never asked for.
      const due = KINDS.filter((kind) => ready(kind)[id] === 'success');
      expect(due.length, id).toBeGreaterThan(0);
      for (const kind of due)
        for (const gate of gates)
          for (const bad of ['failure', 'cancelled', 'timed_out']) {
            const run: Run = { outputs: { ...complete(ANSWERS[kind]), light: 'true' } };
            const results = { ...simulate(run), [id]: bad };
            expect(GATES[gate](run, results), `${kind}: ${id} ${bad} -> ${gate}`).toBe('failure');
          }
    }
  });

  it.each(KINDS)('%s: a draft stays a draft, and a superseded head stays superseded', (kind) => {
    // The script never answers light for either. If the answer were there all the same, nothing moves.
    expect(draft(kind, { light: 'true' })).toEqual(draft(kind));
    const superseded = { ...complete(ANSWERS[kind]), head_current: 'false' };
    const before = simulate({ outputs: superseded });
    const after = simulate({ outputs: { ...superseded, light: 'true' } });
    // Nothing turns green that was not: a check answers as before, or is red for what was held back.
    for (const id of Object.values(REQUIRED))
      expect([before[id], 'failure'], id).toContain(after[id]);
  });

  it.each(KINDS)('%s: a merge group is never excused', (kind) => {
    const outputs = complete(ANSWERS[kind]);
    const group = simulate({ event: 'merge_group', outputs });
    // The step cannot start for a merge group. If the answer were there all the same, what was due is red, not green.
    const forced = simulate({ event: 'merge_group', outputs: { ...outputs, light: 'true' } });
    for (const id of EXCUSING) {
      const missing = behind(id).filter((n) => group[n] === 'success' && forced[n] === 'skipped');
      if (group[id] === 'skipped') continue;
      if (missing.length) expect(forced[id], `${kind}: ${id} without ${missing}`).toBe('failure');
      else expect(forced[id], `${kind}: ${id}`).toBe(group[id]);
    }
    // And with no answer, as it is on every merge group, the group runs what a finished pull request runs today.
    const pull = ready(kind);
    for (const id of heldBack) expect(group[id], id).toBe(pull[id]);
    for (const id of Object.values(REQUIRED)) expect(group[id], id).toBe(pull[id]);
  });

  it('the schedule is never excused', () => {
    // No classifier runs on the schedule, so there is no answer at all. If one were there, the daily run is red.
    const daily = simulate({ event: 'schedule', changes: 'skipped', outputs: {} });
    const forced = simulate({ event: 'schedule', changes: 'skipped', outputs: { light: 'true' } });
    for (const id of ['unit_shards', 'server_shards', 'accounting_postgres'])
      expect(daily[id], id).toBe('success');
    for (const id of ['unit', 'server', 'css-beats-gate']) {
      expect(daily[id], id).toBe('success');
      expect(forced[id], id).toBe('failure');
    }
  });

  it('a classifier that gave no answer is never a light run', () => {
    for (const changes of ['failure', 'cancelled']) {
      const results = simulate({ changes, outputs: { light: 'true' } });
      for (const id of ['unit', 'server', 'build_gate', 'css-beats-gate'])
        expect(results[id], `${changes}: ${id}`).toBe('failure');
    }
  });
});

describe('a light green does not outlive the queue', () => {
  const repository = 'o/r';
  const sha = 'b'.repeat(40);
  const check = (more: Record<string, unknown> = {}) => ({
    id: 11,
    name: DECIDING_CHECK,
    status: 'completed',
    started_at: '2027-01-01T00:00:00Z',
    html_url: 'https://github.com/o/r/actions/runs/555/job/11',
    output: { annotations_count: 1 },
    ...more,
  });
  const github =
    (checks: unknown, annotations: unknown, pulls: unknown = []) =>
    (path: string) =>
      path.includes('/pulls?')
        ? path.endsWith('page=1')
          ? pulls
          : []
        : path.includes('/annotations')
          ? annotations
          : checks;

  it('"What changed" is the job that says it, under that name', () => {
    expect(jobs.changes.name).toBe(DECIDING_CHECK);
    expect(read('scripts/ci/pull-request-run-mode.mjs')).toContain(
      '::notice title=${LIGHT_NOTICE_TITLE}::'
    );
  });

  it('knows a light head by its notice, and never calls an unread head complete', () => {
    const light = [{ title: 'other' }, { title: LIGHT_NOTICE_TITLE }];
    expect(headState({ repository, sha }, github({ check_runs: [check()] }, light))).toEqual({
      state: 'light',
      url: 'https://github.com/o/r/actions/runs/555/job/11',
      run: '555',
    });
    expect(
      headState({ repository, sha }, github({ check_runs: [check()] }, [{ title: 'x' }])).state
    ).toBe('complete');
    expect(headState({ repository, sha }, github({ check_runs: [] }, light)).state).toBe(
      'complete'
    );
    expect(
      headState(
        { repository, sha },
        github({ check_runs: [check({ output: { annotations_count: 0 } })] }, light)
      ).state
    ).toBe('complete');
    for (const [checks, annotations] of [
      [null, light],
      [{ message: 'rate limited' }, light],
      [{ check_runs: [check({ output: null })] }, light],
      [{ check_runs: [check()] }, null],
      [{ check_runs: [check()] }, { message: 'Not Found' }],
      // A check that does not say whether it has finished is not known to be complete.
      [{ check_runs: [check({ status: undefined })] }, light],
    ])
      expect(headState({ repository, sha }, github(checks, annotations)).state).toBe('unread');
    // A check that is queued or still running has no notice yet, whatever it is about to decide: it is
    // pending, never complete. Before this a run that had read `on` a second before the switch went `off`
    // read as complete here and went green from a light run afterwards.
    for (const status of ['queued', 'in_progress', 'waiting', 'requested', 'pending'])
      for (const count of [0, 1])
        expect(
          headState(
            { repository, sha },
            github({ check_runs: [check({ status, output: { annotations_count: count } })] }, light)
          ).state,
          `${status} ${count}`
        ).toBe('pending');
    // The newest run of the check is the one the ruleset reads.
    expect(
      decidingCheck([
        check({ id: 1, started_at: '2027-01-01T00:00:00Z' }),
        check({ id: 2, started_at: '2027-01-01T02:00:00Z' }),
        { id: 3, name: 'Another job', started_at: '2027-01-01T03:00:00Z' },
      ])?.id
    ).toBe(2);
  });

  it('reads every finished open pull request into main, and a draft is left out', () => {
    const pulls = [
      { number: 1, draft: false, head: { sha } },
      { number: 2, draft: true, head: { sha } },
      { number: 3, draft: false, head: { sha: 'short' } },
    ];
    const asked: string[] = [];
    const ask = (path: string) => {
      asked.push(path);
      return github({ check_runs: [check()] }, [{ title: LIGHT_NOTICE_TITLE }], pulls)(path);
    };
    const { heads, unread } = lightHeads({ repository }, ask);
    expect(asked[0]).toBe('repos/o/r/pulls?state=open&base=main&per_page=100&page=1');
    expect(heads.map((head) => [head.number, head.state])).toEqual([
      [1, 'light'],
      [3, 'unread'],
    ]);
    expect(unread).toBe(true);
    expect(lightHeads({ repository }, () => null)).toEqual({
      heads: [],
      unread: true,
      listRead: false,
    });
    // A head that is still deciding is "could not tell" for the script too: it exits 3, not 0.
    const deciding = lightHeads({ repository }, (path: string) =>
      github({ check_runs: [check({ status: 'in_progress' })] }, [], [pulls[0]])(path)
    );
    expect(deciding.heads.map((head) => head.state)).toEqual(['pending']);
    expect(deciding).toMatchObject({ unread: true, listRead: true });
    expect(read('scripts/ci/light-pull-request-heads.mjs')).toContain(
      'process.exit(unread ? 3 : light.length ? 1 : 0);'
    );
    // It only reads: no write verb, no rerun of its own.
    const source = read('scripts/ci/light-pull-request-heads.mjs');
    expect(source).not.toMatch(/--method|-X |-f |--field|workflow run|['"]rerun['"]/);
  });
});

describe('it is written down where the next agent reads', () => {
  it('the design names the switch, its values, the request line and the order to switch off', () => {
    const design = read('docs/MERGE-QUEUE-READINESS.md');
    for (const text of [
      `\`${SWITCH}\``,
      `\`${ON}\``,
      `\`${OFF}\``,
      '`CI: full`',
      'scripts/ci/pull-request-run-mode.mjs',
      'scripts/ci/light-pull-request-heads.mjs',
      'tests/a-light-pull-request-is-tested-in-the-merge-queue.law.test.ts',
    ])
      expect(design, text).toContain(text);
    expect(read('PUBLISHING.md')).toContain('CI: full');
  });
});
