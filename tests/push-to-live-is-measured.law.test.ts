/**
 * PUSH TO LIVE IS MEASURED, BY AN OBSERVER THAT CAN CHANGE NOTHING (2026-12-25).
 *
 * On 2026-12-24/25 a simple UI change took an hour from push to live and the
 * repository could not say where the hour went. push-to-live-record.yml now
 * writes one record per pull request per client publication, against the
 * budgets in scripts/ci/push-to-live-budgets.mjs. The arithmetic is proved in
 * tests/unit/pushToLiveRecord.test.ts from GitHub's saved answers. This law
 * pins the shape that keeps the measurement honest and harmless:
 *
 *   1. event-driven only: it starts on the publisher's completion and on
 *      nothing else (HARDENING.md: no cron, watcher, reconciler or poll);
 *   2. observation-only: the reading job can write nothing, the storing job can
 *      write one append-only branch, nothing is dispatched, re-run or merged,
 *      and no pull request content is checked out or put in a shell;
 *   3. its failure cannot fail or delay a publication;
 *   4. the budgets exist, and it reaches no secret and no database.
 *
 * Registry: docs/laws.d/push-to-live-is-measured.md
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { BUDGETED_KIND, BUDGET_MINUTES } from '../scripts/ci/push-to-live-budgets.mjs';
import {
  CHECKS_QUERY,
  HISTORY_QUERY,
  STORE_PUSH_TRIES,
} from '../scripts/ci/push-to-live-record.mjs';
import { STORE_BRANCH } from '../scripts/ci/push-to-live-store.mjs';

import { byDay, firstTries } from '../scripts/push-to-live.mjs';

const ROOT = resolve(__dirname, '..');
const text = (path: string) => readFileSync(resolve(ROOT, path), 'utf8');
const WORKFLOW = '.github/workflows/push-to-live-record.yml';
const workflow = parse(text(WORKFLOW));
const jobs: Record<string, any> = workflow.jobs;
const steps = Object.values(jobs).flatMap((job: any) => job.steps as any[]);
const scripts = [
  'scripts/ci/push-to-live-record.mjs',
  'scripts/ci/push-to-live-store.mjs',
  'scripts/push-to-live.mjs',
];
/** Source with comments removed, so a rule is read from code and not from prose. */
const code = (path: string) =>
  text(path)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');

describe('event-driven only', () => {
  it('starts on the completion of the publisher and on nothing else', () => {
    expect(workflow.on).toEqual({
      workflow_run: { workflows: ['Publish Club Arena'], types: ['completed'] },
    });
    expect(text('.github/workflows/publish-club-arena.yml')).toMatch(/^name: Publish Club Arena$/m);
  });

  it('has no timer and no loop that waits: one bounded pass', () => {
    for (const path of [WORKFLOW, ...scripts]) {
      const source = path === WORKFLOW ? text(path).replace(/^\s*#.*$/gm, '') : code(path);
      expect(source, path).not.toMatch(
        /schedule:|cron|setInterval|setTimeout|\bsleep\b|while\s*\(/
      );
    }
    for (const job of Object.values(jobs)) expect(job['timeout-minutes']).toBeLessThanOrEqual(5);
    expect(STORE_PUSH_TRIES).toBeLessThanOrEqual(3);
  });

  it('measures only a green push publication of this repository own main', () => {
    const condition: string = jobs.measure.if;
    for (const clause of [
      "github.event.workflow_run.path == '.github/workflows/publish-club-arena.yml'",
      "github.event.workflow_run.event == 'push'",
      "github.event.workflow_run.conclusion == 'success'",
      'github.event.workflow_run.head_repository.full_name == github.repository',
      "github.event.workflow_run.head_branch == 'main'",
    ])
      expect(condition).toContain(clause);
    expect(condition).not.toContain('||');
    expect(jobs.store.needs).toBe('measure');
  });
});

describe('observation-only', () => {
  it('grants nothing by default, read-only to the reader, and one write to the store', () => {
    expect(workflow.permissions).toEqual({});
    expect(jobs.measure.permissions).toEqual({
      contents: 'read',
      actions: 'read',
      checks: 'read',
      statuses: 'read',
      'pull-requests': 'read',
    });
    expect(jobs.store.permissions).toEqual({ contents: 'write' });
    expect(Object.keys(jobs).sort()).toEqual(['measure', 'store']);
  });

  it('holds no secret, no environment and no database', () => {
    expect(text(WORKFLOW)).not.toMatch(/secrets\.|environment:|DATABASE_URL|psql/);
    for (const path of scripts) expect(code(path), path).not.toMatch(/DATABASE_URL|psql/);
    // The reading job's token is never left in the checkout.
    expect(jobs.measure.steps[0].with['persist-credentials']).toBe(false);
  });

  it('runs main script, never the published commit, a branch or a pull request', () => {
    const checkouts = steps.filter((step) =>
      String(step.uses ?? '').startsWith('actions/checkout@')
    );
    expect(checkouts).toHaveLength(2);
    for (const checkout of checkouts) {
      expect(checkout.with.ref).toBe('${{ github.event.repository.default_branch }}');
      expect(checkout.with['sparse-checkout'].trim()).toBe('scripts/ci');
    }
    for (const step of steps) {
      // Event values reach a shell only as environment variables.
      expect(String(step.run ?? '')).not.toContain('${{');
      if (step.uses) expect(step.uses).toMatch(/^actions\/[a-z-]+@[0-9a-f]{40}$/);
    }
  });

  it('asks GitHub only to read: GET requests and two queries, no mutation, dispatch or re-run', () => {
    const source = code('scripts/ci/push-to-live-record.mjs');
    const calls = [...source.matchAll(/gh\(\[([^\]]*)/g)].map((m) => m[1]);
    expect(calls).toHaveLength(5);
    for (const call of calls) expect(call).toMatch(/^\s*'--method',\s*'GET'|^\s*'graphql'/);
    for (const query of [HISTORY_QUERY, CHECKS_QUERY]) {
      expect(query.startsWith('query(')).toBe(true);
      expect(query).not.toContain('mutation');
    }
    for (const path of [WORKFLOW, ...scripts])
      expect(text(path), path).not.toMatch(
        /--method['", ]+(?:POST|PUT|PATCH|DELETE)|\/dispatches|gh (?:workflow|run|pr) |rerun|enablePullRequestAutoMerge/
      );
  });

  it('a failed command inside a pipe fails its step, so a lost record is red and not silent', () => {
    // GitHub's default shell has no pipefail: `node ... | tee` alone reports tee's success.
    for (const step of steps)
      if (/\|/.test(String(step.run ?? ''))) expect(step.run).toMatch(/^set -euo pipefail$/m);
  });

  it('writes one branch, forward only', () => {
    expect(STORE_BRANCH).toBe('push-to-live-records');
    const store = code('scripts/ci/push-to-live-store.mjs');
    const pushes = [...store.matchAll(/\['push'[^\]]*\]/g)].map((m) => m[0]);
    expect(pushes).toEqual(["['push', '--quiet', remote, `${commit}:refs/heads/${STORE_BRANCH}`]"]);
    expect(store).not.toMatch(/--force|'-f'|`\+|'\+refs/);
    for (const path of ['scripts/ci/push-to-live-record.mjs', 'scripts/push-to-live.mjs'])
      expect(text(path), path).not.toMatch(/git push|'git'/);
    expect(text(WORKFLOW)).not.toMatch(/git push/);
  });
});

describe('its failure cannot fail or delay a publication', () => {
  it('is not called by, needed by or named in any publisher workflow', () => {
    for (const publisher of [
      'publish-club-arena.yml',
      'publish-club-arena-client.yml',
      'publish-club-arena-transaction.yml',
    ])
      expect(text(`.github/workflows/${publisher}`), publisher).not.toMatch(/push-to-live/i);
    expect(workflow.on.workflow_call).toBeUndefined();
  });

  it('has no pull request trigger, so it can never be a required check', () => {
    expect(Object.keys(workflow.on)).toEqual(['workflow_run']);
  });
});

describe('the budgets exist', () => {
  it('CI 12, publish 6, total 30 for a client-only change, local hook 3', () => {
    expect(BUDGET_MINUTES).toEqual({ localHook: 3, ci: 12, publish: 6, clientTotal: 30 });
    expect(Object.isFrozen(BUDGET_MINUTES)).toBe(true);
    expect(BUDGETED_KIND).toBe('client');
  });
});

describe('the first try', () => {
  const record = (live_at: string, ci_attempts: number | null, total = 20) =>
    ({ live_at, ci_attempts, minutes: { ci: 10, merge_wait: 0, publish: 8, total } }) as any;

  it('counts the changes that went in on one run, and leaves out what was not measured', () => {
    const at = '2026-12-26T18:00:00Z';
    expect(firstTries([record(at, 1), record(at, 1), record(at, 3), record(at, null)])).toBe(
      'first try 2 of 3 (67%)'
    );
    expect(firstTries([record(at, null)])).toBe('first try n/m');
  });

  it('is told by the day in Chicago', () => {
    // 05:30 UTC on the 27th is still the evening of the 26th there.
    const lines = byDay([record('2026-12-27T05:30:00Z', 1), record('2026-12-27T07:00:00Z', 2)]);
    expect(lines.split('\n').slice(0, 2)).toEqual([
      expect.stringMatching(/^2026-12-26 +1 changes +first try 1 of 1 \(100%\), median CI 10,/),
      expect.stringMatching(/^2026-12-27 +1 changes +first try 0 of 1 \(0%\)/),
    ]);
  });
});
