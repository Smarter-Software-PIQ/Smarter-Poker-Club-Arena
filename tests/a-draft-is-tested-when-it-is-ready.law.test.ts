/**
 * LAW: a draft pull request runs only the quick part, and nothing a draft run
 * reports can let the same commit merge before the complete run has reported.
 *
 * A pull request that is still being pushed to paid for a complete run on every
 * push. A draft now runs the quick part, and `ready_for_review` starts the
 * complete run on the same commit.
 *
 * What could go wrong: GitHub counts a SKIPPED required check as passed, and it
 * keeps reading a commit's last result for a check until a newer one exists. So for
 * every required check, over every answer the classifier can give: if a draft held
 * back anything that check reports on, the check is red. Since 2027-01-01 it is also
 * reported under a name no rule requires
 * (a-finished-run-never-waits-for-a-draft-run.law.test.ts).
 *
 * Every condition is evaluated and every gate script is executed as written in
 * ci.yml; nothing here restates them.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { checkName, admission } from './helpers/ciShards';
import { requireFixtureNativeResult } from '../scripts/ci/fixture-native-gate.mjs';

const ROOT = resolve(__dirname, '..');
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');
const ci = parse(read('.github/workflows/ci.yml'));
const jobs = ci.jobs as Record<string, any>;
const oneLine = (value: unknown) => String(value ?? '').replace(/\s+/g, ' ');

type Outputs = Record<string, string>;
type Results = Record<string, string>;

const github = {
  event_name: 'pull_request',
  repository: 'o/r',
  event: {
    schedule: '',
    pull_request: { number: 7, head: { sha: 'a'.repeat(40), repo: { full_name: 'o/r' } } },
  },
};

/** Evaluates one GitHub expression with this run's answers. */
function evaluate(expression: string, outputs: Outputs, results: Results) {
  const needs = Object.fromEntries(
    Object.keys(jobs).map((id) => [
      id,
      { result: results[id] ?? 'skipped', outputs: id === 'changes' ? outputs : {} },
    ])
  );
  return new Function(
    'needs',
    'github',
    'cancelled',
    'always',
    `return (${oneLine(expression).replace(/needs\.([\w-]+)/g, 'needs["$1"]')});`
  )(
    needs,
    github,
    () => false,
    () => true
  );
}

/** Every job of the run: skipped by its own condition, or passed. Then the gates. */
function simulate(outputs: Outputs) {
  const results: Results = { changes: 'success' };
  const settle = (id: string): string => {
    if (results[id]) return results[id];
    const job = jobs[id];
    const needs = [job.needs ?? []].flat() as string[];
    needs.forEach(settle);
    const admitted = job.if === undefined || Boolean(evaluate(job.if, outputs, results));
    results[id] = !admitted ? 'skipped' : id in GATES ? GATES[id](outputs, results) : 'success';
    return results[id];
  };
  Object.keys(jobs).forEach(settle);
  return results;
}

/** Runs the gate's own scripts. */
function scripts(id: string) {
  return (outputs: Outputs, results: Results) => {
    for (const step of jobs[id].steps) {
      if (!step.run || step.name === 'A draft is not tested yet') continue;
      const fill = (text: string) =>
        String(text).replace(/\$\{\{([^}]*)\}\}/g, (_, expression) =>
          String(evaluate(expression, outputs, results) ?? '')
        );
      const env = Object.fromEntries(
        Object.entries(step.env ?? {}).map(([key, value]) => [key, fill(value as string)])
      );
      const ran = spawnSync('bash', ['-e', '-c', fill(step.run)], {
        encoding: 'utf8',
        env: { PATH: process.env.PATH!, GITHUB_STEP_SUMMARY: '/dev/null', ...env },
      });
      if (ran.status !== 0) return 'failure';
    }
    return 'success';
  };
}

const GATES: Record<string, (outputs: Outputs, results: Results) => string> = {
  unit: scripts('unit'),
  server: scripts('server'),
  build_gate: scripts('build_gate'),
  'css-beats-gate': scripts('css-beats-gate'),
  // Its script is a module, so the module is asked.
  typecheck: (outputs, results) => {
    try {
      requireFixtureNativeResult({
        eventName: 'pull_request',
        credentialResult: results.credential_gate,
        compileResult: results.typecheck_compile,
        chipJournalResult: results.typecheck_chip_journal,
        fleetThroughputResult: results.typecheck_fleet_throughput,
        diffResult: results.changes,
        fixtureChanged: outputs.fixture,
        nativeResult: results.fixture_native,
        nativeVerified: 'true',
        sourceSha: 'a'.repeat(40),
        nativeSourceSha: 'a'.repeat(40),
        changeTier: outputs.tier,
      });
      return 'success';
    } catch {
      return 'failure';
    }
  },
};

/** The required contexts this workflow reports (ruleset 21163380) and the jobs that carry them. */
const REQUIRED = {
  'TypeScript Check': 'typecheck',
  'Client Unit Tests (vitest)': 'unit',
  'Server Engine (typecheck + tests)': 'server',
  'Production Build': 'build_gate',
  'CSS Beat E2E (multi-table + animations)': 'css-beats-gate',
  'Weekly refusal receipt cover': 'weekly-refusal-cover',
  'Promo play-through lock ledger and fee meter': 'promo-play-through',
  'Incident class proofs': 'incident-class-proofs',
};

const DRAFT = "needs.changes.outputs.draft != 'true'";
const heldBack = Object.keys(jobs).filter((id) => oneLine(jobs[id].if).includes(DRAFT));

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
const complete = (answer: Outputs): Outputs => ({
  tier: 'full',
  native_image: 'false',
  listed_client_only: 'false',
  head_current: 'true',
  ...answer,
});

/** Every job a gate hears from, however far away. */
const behind = (id: string): string[] =>
  ([jobs[id].needs ?? []].flat() as string[]).flatMap((n) => [n, ...behind(n)]);

describe('a draft is tested once, when it is ready', () => {
  it('names the required checks as ci.yml names them', () => {
    for (const [context, id] of Object.entries(REQUIRED))
      expect(checkName(jobs[id].name)).toBe(context);
  });

  it.each(Object.keys(ANSWERS))('%s: a check that was due is red until the ready run', (kind) => {
    const outputs = complete(ANSWERS[kind]);
    const ready = simulate({ ...outputs, draft: 'false' });
    const draft = simulate({ ...outputs, draft: 'true' });

    // The complete run is what it always was: every required check passes.
    for (const [context, id] of Object.entries(REQUIRED))
      expect(ready[id], `${kind}, ready: ${context}`).not.toBe('failure');

    // Nothing expensive starts for a draft.
    for (const id of heldBack) expect(draft[id], `${kind}, draft: ${id}`).toBe('skipped');

    for (const [context, id] of Object.entries(REQUIRED)) {
      const missing = [id, ...behind(id)].filter(
        (n) => n !== id && ready[n] === 'success' && draft[n] === 'skipped'
      );
      if (missing.length)
        expect(draft[id], `${kind}, draft: ${context} without ${missing}`).toBe('failure');
      // Nothing was held back from it, so it says on a draft what it says on a ready run.
      else expect(draft[id], `${kind}, draft: ${context}`).toBe(ready[id]);
    }
  });

  it('a heavy job is held back only where a required check notices', () => {
    expect(heldBack).toEqual(
      expect.arrayContaining(['unit_shards', 'server_shards', 'accounting_postgres', 'build'])
    );
    const noticed = Object.values(REQUIRED).flatMap(behind);
    for (const id of heldBack) expect(noticed, id).toContain(id);
    // A required job that does its own work has nobody to say it was skipped.
    for (const id of Object.values(REQUIRED)) {
      expect(heldBack, id).not.toContain(id);
      expect(admission(jobs[id].if), id).not.toContain('draft');
    }
  });

  it('a classifier that gave no answer runs everything, draft or not', () => {
    const results: Results = { changes: 'failure' };
    for (const id of ['unit_shards', 'server_shards', 'accounting_postgres', 'build'])
      expect(evaluate(jobs[id].if, {}, results), id).toBe(true);
  });

  it('marking it ready starts a run, which nothing can cancel', () => {
    expect([...ci.on.pull_request.types].sort()).toEqual(
      ['opened', 'ready_for_review', 'reopened', 'synchronize'].sort()
    );
    // Until 2027-01-01 it waited in the draft run's group, so that no draft result could
    // land on top of a complete one. They share no required name now, in any order:
    // a-finished-run-never-waits-for-a-draft-run.law.test.ts.
    expect(ci.concurrency.group).not.toContain('action');
    expect(ci.concurrency['cancel-in-progress']).toBe(false);
  });

  it('is a draft when the event says so, until a re-run finds it ready', () => {
    expect(jobs.changes.outputs.draft).toBe('${{ steps.head.outputs.draft }}');
    const step = jobs.changes.steps.find((s: any) => s.id === 'head');
    expect(step.env.CI_DRAFT).toBe('${{ github.event.pull_request.draft }}');
    const sha = 'a'.repeat(40);
    const dir = mkdtempSync(join(tmpdir(), 'draft-'));
    const ask = (payload: string, live: string, attempt = '1') => {
      writeFileSync(join(dir, 'gh'), `#!/bin/sh\n[ -n "${live}" ] || exit 1\necho "${live}"\n`);
      chmodSync(join(dir, 'gh'), 0o755);
      const out = join(dir, 'out');
      writeFileSync(out, '');
      const ran = spawnSync('bash', ['-e', '-c', step.run], {
        encoding: 'utf8',
        env: {
          PATH: `${dir}:${process.env.PATH}`,
          GITHUB_REPOSITORY: 'o/r',
          GITHUB_OUTPUT: out,
          CI_HEAD_SHA: sha,
          CI_PR_NUMBER: '7',
          CI_DRAFT: payload,
          GITHUB_RUN_ATTEMPT: attempt,
        },
      });
      expect(ran.status, ran.stderr).toBe(0);
      return Object.fromEntries(
        readFileSync(out, 'utf8')
          .trim()
          .split('\n')
          .map((line) => line.split('='))
      );
    };
    try {
      expect(ask('true', `${sha} true`)).toEqual({ draft: 'true', head_current: 'true' });
      expect(ask('false', `${sha} false`)).toEqual({ draft: 'false', head_current: 'true' });
      // Marked ready while this run waited: the ready run is next, and one complete run is enough.
      expect(ask('true', `${sha} false`).draft).toBe('true');
      // Re-run after that: complete, so a commit can always be tested.
      expect(ask('true', `${sha} false`, '2').draft).toBe('false');
      expect(ask('true', `${sha} true`, '2').draft).toBe('true');
      // Finished work turned back into a draft: this run was already asked for.
      expect(ask('false', `${sha} true`).draft).toBe('false');
      // GitHub did not answer: the event decides, and the ready run follows.
      expect(ask('true', '')).toEqual({ draft: 'true', head_current: 'true' });
      expect(ask('true', `${'b'.repeat(40)} true`).head_current).toBe('false');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('nothing opens a draft by itself, so no finished work is left in one', () => {
    // The pull request opened for a pushed branch has no author waiting to mark it ready.
    expect(read('.github/workflows/agent-open-pr.yml')).not.toMatch(/gh pr create[^\n]*--draft/);
    expect(read('.github/workflows/agent-open-pr.yml')).not.toContain('--draft');
  });

  it('the push helper and the publishing guide say how a draft ends', () => {
    for (const path of ['PUBLISHING.md', 'scripts/ci/pr-metadata-advisory.mjs']) {
      expect(read(path), path).toContain('--draft');
      expect(read(path), path).toContain('gh pr ready');
    }
  });
});
