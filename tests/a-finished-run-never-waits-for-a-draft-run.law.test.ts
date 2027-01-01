/**
 * LAW: the complete run of a finished pull request never waits for its draft run,
 * the draft run stops when the pull request is marked ready, and nothing a draft or
 * cancelled draft run reports can be read as the verdict of the finished commit.
 *
 * 2027-01-01: a push to a draft and `gh pr ready` seconds later made two runs for
 * one commit in one concurrency group, and the complete one stood pending behind
 * the draft one for 15 to 30 minutes (pull requests 15629, 15660, 15685, 15696).
 * The draft run's red required checks then sat beside the real ones.
 *
 * Fail-closed is held by absence: a draft run reports the checks that wait for other
 * jobs under names no rule requires, so until the complete run reports, the required
 * names are missing and GitHub refuses the merge.
 *
 * Every expression is evaluated as written in the workflow files.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { REQUIRED_CHECKS } from '../scripts/ci/apply-main-ruleset.mjs';

const ROOT = resolve(__dirname, '..');
const workflow = (file: string) =>
  parse(readFileSync(join(ROOT, '.github/workflows', file), 'utf8'));
const ci = workflow('ci.yml');
const stop = workflow('ci-supersede.yml');
const rehearsal = workflow('window-migrations-install-before-merge.yml');
const jobs = ci.jobs as Record<string, any>;
const REQUIRED = new Set(REQUIRED_CHECKS.map((check: { context: string }) => check.context));

type Needs = Record<string, { result: string; outputs: Record<string, string> }>;
type Context = { github: any; needs?: Needs; matrix?: any; cancelled?: boolean };

function evaluate(expression: string, { github, needs = {}, matrix = {}, cancelled }: Context) {
  const all = Object.fromEntries(
    Object.keys(jobs).map((id) => [id, needs[id] ?? { result: 'skipped', outputs: {} }])
  );
  const source = expression
    .replace(/\s+/g, ' ')
    .replace(/needs\.([\w-]+)/g, 'needs["$1"]')
    .replace(/github\.event\.pull_request\./g, 'github.event.pull_request?.')
    .replace(/\.head\.sha/g, '.head?.sha');
  return new Function(
    'github',
    'needs',
    'matrix',
    'cancelled',
    'always',
    'format',
    `return (${source});`
  )(
    github,
    all,
    matrix,
    () => Boolean(cancelled),
    () => true,
    (text: string, ...values: unknown[]) => text.replace(/\{(\d)\}/g, (_, i) => String(values[i]))
  );
}
/** Text with `${{ }}` in it, as GitHub fills it in. */
const fill = (text: string, context: Context) =>
  text.replace(/\$\{\{([\s\S]*?)\}\}/g, (_, e) => String(evaluate(e, context) ?? ''));

const SHA = 'b'.repeat(40);
const BEFORE = 'a'.repeat(40);
const event = (action: string, draft: boolean, over = {}) => ({
  event_name: 'pull_request',
  repository: 'o/r',
  ref: 'refs/pull/42/merge',
  sha: 'c'.repeat(40),
  event: {
    action,
    schedule: '',
    ...(action === 'synchronize' ? { before: BEFORE } : {}),
    pull_request: { number: 42, draft, head: { sha: SHA, repo: { full_name: 'o/r' } } },
  },
  ...over,
});
const group = (file: any, github: any) => fill(file.concurrency.group, { github });

describe('the two runs of one commit', () => {
  const draftRun = group(ci, event('synchronize', true));
  const readyRun = group(ci, event('ready_for_review', false));

  it('a complete run is never in the group of a draft run', () => {
    expect(draftRun).toBe(`ci-42-${SHA}-draft`);
    expect(readyRun).toBe(`ci-42-${SHA}`);
    expect(ci.on.pull_request.types).toContain('ready_for_review');
    expect(ci.concurrency['cancel-in-progress']).toBe(false);
  });

  it('marking it ready cancels the draft run and can never reach the complete one', () => {
    expect(stop.on.pull_request.types).toContain('ready_for_review');
    expect(stop.concurrency['cancel-in-progress']).toBe(true);
    expect(group(stop, event('ready_for_review', false))).toBe(draftRun);
    expect(group(stop, event('ready_for_review', false))).not.toBe(readyRun);
  });

  it('a push still retires the run of the head it replaced, draft or not, and never its own', () => {
    for (const draft of [true, false]) {
      const replaced = group(stop, event('synchronize', draft));
      const before = event('opened', draft);
      before.event.pull_request.head.sha = BEFORE;
      expect(replaced).toBe(group(ci, before));
      expect(replaced).not.toBe(group(ci, event('synchronize', draft)));
      expect(group(stop, event('closed', draft))).toBe(group(ci, event('opened', draft)));
    }
  });

  it('a merge group and a schedule have no draft in their group', () => {
    for (const event_name of ['merge_group', 'schedule'])
      expect(group(ci, { event_name, ref: 'refs/heads/q', sha: SHA, event: {} }), event_name).toBe(
        `ci-refs/heads/q-${SHA}`
      );
  });
});

/** What `changes` can have answered, a cancelled or failed classifier included. */
const classified = (outputs: Record<string, string>, result = 'success') => ({
  changes: { result, outputs },
});
const TIERS = ['simple', 'full'];
const SRC = ['true', 'false'];
const RESULTS = ['success', 'failure', 'cancelled', 'skipped'];

/** The jobs that report a required name after other jobs, and the twins that answer for them. */
const AGGREGATES = ['typecheck', 'unit', 'server', 'build_gate', 'css-beats-gate'];
const TWINS = ['unit_shards', 'build'];
/** The required jobs that do their own work, and do all of it on a draft. */
const PROOFS = ['incident-class-proofs', 'promo-play-through', 'weekly-refusal-cover'];

function everyCase(draft: string | undefined, result = 'success') {
  const cases: Needs[] = [];
  for (const tier of TIERS)
    for (const src of SRC)
      for (const unit of RESULTS)
        for (const build of RESULTS) {
          const outputs: Record<string, string> =
            draft === undefined ? {} : { draft, tier, src, head_current: 'true' };
          cases.push({
            ...classified(outputs, result),
            unit_shards: { result: unit, outputs: {} },
            build: { result: build, outputs: {} },
          });
        }
  return cases;
}

describe('a draft run reports no required name', () => {
  it('knows every job of ci.yml that can carry one', () => {
    const carriers = Object.keys(jobs).filter((id) =>
      [...REQUIRED].some((name) => String(jobs[id].name).includes(`${name}`))
    );
    expect(carriers.sort()).toEqual([...AGGREGATES, ...TWINS, ...PROOFS].sort());
  });

  it.each([...AGGREGATES, ...TWINS])('%s', (id) => {
    const name = (github: any, needs: Needs) =>
      fill(jobs[id].name, { github, needs, matrix: { machine: 1, shard: 1 } });
    // Its classifier said draft, or was cancelled or failed before it could say anything.
    for (const needs of [
      ...everyCase('true'),
      ...everyCase(undefined, 'cancelled'),
      ...everyCase(undefined, 'failure'),
    ])
      expect(REQUIRED, JSON.stringify(needs)).not.toContain(name(event('opened', true), needs));
  });

  it.each(AGGREGATES)('%s keeps its required name in every complete run', (id) => {
    const required = [...REQUIRED].find((name) => String(jobs[id].name).endsWith(`'${name}' }}`))!;
    expect(required, id).toBeTruthy();
    const own = (github: any, needs: Needs) => fill(jobs[id].name, { github, needs });
    const complete = [
      ...everyCase('false').map((needs) => [event('ready_for_review', false), needs] as const),
      // The re-run of a draft run after the pull request was marked ready is complete.
      ...everyCase('false').map((needs) => [event('opened', true), needs] as const),
      ...everyCase(undefined, 'cancelled').map((n) => [event('opened', false), n] as const),
    ];
    for (const [github, needs] of complete) {
      // A job whose name is an expression must never be skipped while that name is due:
      // GitHub publishes the expression unread, and the required check never arrives.
      const starts = Boolean(evaluate(jobs[id].if, { github, needs }));
      if (starts) expect(own(github, needs), id).toBe(required);
      else {
        const twin = { unit: 'unit_shards', build_gate: 'build' }[id];
        expect(twin, `${id} is skipped for ${JSON.stringify(needs)}`).toBeTruthy();
        expect(['success', 'failure']).toContain(needs[twin!].result);
        expect(fill(jobs[twin!].name, { github, needs, matrix: { machine: 1, shard: 1 } })).toBe(
          required
        );
      }
    }
  });
});

describe('a cancelled run', () => {
  it('of a draft takes no machine to say so', () => {
    for (const id of [...AGGREGATES, 'verdict'])
      for (const needs of [...everyCase('true'), ...everyCase(undefined, 'cancelled')])
        expect(
          evaluate(jobs[id].if, { github: event('opened', true), needs, cancelled: true }),
          id
        ).toBe(false);
  });

  it('of a finished pull request still reports, so it is red and never skipped', () => {
    for (const id of AGGREGATES)
      for (const needs of everyCase(undefined, 'cancelled'))
        expect(
          evaluate(jobs[id].if, {
            github: event('ready_for_review', false),
            needs,
            cancelled: true,
          }),
          id
        ).toBe(true);
  });

  /**
   * A required proof does its own work under its own name, draft or not, and a cancelled
   * one that had not started is "skipped", which a ruleset reads as passed. It cannot let
   * a commit merge: every aggregate hears from `changes`, the one job a proof waits for,
   * so the complete run's own proofs are on the commit before any aggregate can report.
   */
  it('leaves no proof standing alone', () => {
    for (const id of PROOFS) {
      expect(REQUIRED, id).toContain(jobs[id].name);
      expect([jobs[id].needs].flat(), id).toEqual(['changes']);
    }
    for (const id of AGGREGATES) expect(jobs[id].needs, id).toContain('changes');
  });
});

describe('the browser gate answers on every head', () => {
  const step = jobs['css-beats-gate'].steps[0];
  const judge = (outputs: Record<string, string>, result: string, parts: string[]) => {
    const needs: Needs = { changes: { result, outputs } };
    ['css-beats-e2e', 'css-beats-components', 'diamond-playfield-e2e'].forEach((id, i) => {
      needs[id] = { result: parts[i], outputs: {} };
    });
    const github = event('ready_for_review', false);
    const env = Object.fromEntries(
      Object.entries(step.env).map(([key, value]) => [key, fill(String(value), { github, needs })])
    );
    return spawnSync('bash', ['-e', '-c', step.run], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH!, ...env },
    }).status;
  };
  const SKIPPED = ['skipped', 'skipped', 'skipped'];

  it('passes without a browser only when the diff was read and holds no client file', () => {
    expect(judge({ src: 'false' }, 'success', SKIPPED)).toBe(0);
    expect(judge({ src: 'true' }, 'success', SKIPPED)).toBe(1);
    expect(judge({}, 'success', SKIPPED)).toBe(1);
    for (const result of ['failure', 'cancelled', 'skipped'])
      expect(judge({ src: 'false' }, result, SKIPPED), result).toBe(1);
    for (const bad of ['failure', 'cancelled'])
      for (const at of [0, 1, 2])
        expect(
          judge(
            { src: 'false' },
            'success',
            SKIPPED.map((part, i) => (i === at ? bad : part))
          ),
          `${bad} at ${at}`
        ).toBe(1);
  });
});

describe('the migration rehearsal', () => {
  it('is whole on a draft, so marking it ready neither cancels it nor asks again', () => {
    expect(rehearsal.on.pull_request_target.types).toEqual(['opened', 'synchronize', 'reopened']);
    for (const [id, job] of Object.entries(rehearsal.jobs as Record<string, any>))
      expect(JSON.stringify(job), id).not.toMatch(/pull_request\.draft|outputs\.draft/);
  });
});
