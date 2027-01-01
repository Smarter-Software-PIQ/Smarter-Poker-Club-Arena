/**
 * THE MIGRATION MERGE WINDOW HOLDS ON A MERGE GROUP (2026-12-31).
 *
 * "Migration merge window" keeps an engine migration or a release-control
 * change from merging outside the minutes the applier admits an install. On a
 * pull request the status follows the clock. A merge queue merges the commit it
 * built, after every required check answered on that commit, so the status on
 * the queued commit decides when the merge happens. Until 2026-12-31 nothing
 * wrote it there: with the queue on, no entry could ever have merged.
 *
 * The law, for scripts/ci/migration-merge-window-group.mjs and its workflow:
 *  1. An entry whose own commit holds no engine migration and no release
 *     control is success at once, from the commit alone, whatever the clock.
 *  2. One that does is success only in a minute when the window is open AND its
 *     other required checks have passed; until then it is pending, never green.
 *  3. A window that closes while the group is queued turns it to failure on
 *     the minute it stops admitting a merge in flight; so does a run that must
 *     stop. Neither is ever left green.
 *  4. A clash, an unseen function body or a failed law is failure, and no
 *     outage override opens the first two.
 *  5. A commit that merged keeps its answer; one that left the queue does not
 *     keep a green one. A read that fails never answers success.
 *  6. The workflow runs main's copy only (workflow_run, never merge_group),
 *     trusts only GitHub's workflow_run fields, and is a file of its own:
 *     migration-merge-window.yml does not know the queue exists.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { REQUIRED_CHECKS } from '../scripts/ci/apply-main-ruleset.mjs';
import { declaredCutoverCadence } from '../scripts/ci/release-freeze-admission.mjs';
import {
  MERGE_WINDOW_CONTEXT,
  MERGE_WINDOW_OVERRIDE_LABEL,
  mergeWindowCloses,
  mergeWindowOpen,
  nextMergeWindow,
} from '../scripts/ci/migration-merge-window.mjs';
import {
  GROUP_ENTRY_GRACE_MS,
  GROUP_KEEPER_MAX_MINUTES,
  GROUP_KEEPER_STOPPED,
  GROUP_LEFT_QUEUE,
  GROUP_READ_GRACE_MS,
  GROUP_WINDOW_CLOSED,
  groupWindowVerdict,
  keepGroup,
  othersHavePassed,
  waitsForWindow,
} from '../scripts/ci/migration-merge-window-group.mjs';
import { trustedGroup } from '../scripts/ci/merge-group.mjs';

const root = resolve(__dirname, '..');
const MINUTE = 60_000;
const cadence = declaredCutoverCadence();
// A real window of the declared cadence, and minutes around it.
const OPENS = nextMergeWindow(Date.UTC(2027, 0, 5, 12, 0, 0), cadence) as number;
const CLOSES = mergeWindowCloses(OPENS, cadence);
const HEAD = 'a'.repeat(40);
const PARENT = 'b'.repeat(40);

// Unreadable SQL counts as an engine migration (the rule fails closed).
const ENGINE = [
  {
    path: 'supabase/migrations/20270105120000_engine_change.sql',
    changeType: 'ADDED',
    sql: undefined,
  },
];
const PLAIN = [{ path: 'src/pages/Lobby.tsx', changeType: 'MODIFIED' }];
const OVERRIDE = {
  labels: [MERGE_WINDOW_OVERRIDE_LABEL],
  body: 'Outage override: tournaments are frozen until this lands in production',
};
const verdict = (over: Record<string, unknown>) =>
  groupWindowVerdict({ nowMs: OPENS, cadence, files: ENGINE, labels: [], body: '', ...over });

describe('the verdict for one queue entry', () => {
  it('has a real window to judge with', () => {
    expect(mergeWindowOpen(OPENS, cadence)).toBe(true);
    expect(mergeWindowOpen(CLOSES, cadence)).toBe(false);
    expect(CLOSES - OPENS).toBeGreaterThanOrEqual(5 * MINUTE);
  });

  it('an entry with nothing that waits is success at once, open window or not', () => {
    for (const nowMs of [OPENS, CLOSES + 5 * MINUTE]) {
      expect(verdict({ nowMs, files: PLAIN })).toEqual({
        state: 'success',
        description: 'No ordinary migration in this pull request',
        final: true,
      });
    }
    expect(waitsForWindow(PLAIN)).toBe(false);
    expect(waitsForWindow(ENGINE)).toBe(true);
  });

  it('an engine migration in an open window is pending until its other required checks pass, and only then green', () => {
    expect(verdict({ othersGreen: false })).toMatchObject({ state: 'pending', final: false });
    const green = verdict({ othersGreen: true });
    expect(green).toMatchObject({ state: 'success', final: false });
    expect(green.description).toMatch(/^Install window open: this group merges before /);
  });

  it('is never green in a minute the window is closed, even with every other check passed', () => {
    for (const nowMs of [OPENS - MINUTE, CLOSES, CLOSES + 5 * MINUTE]) {
      expect(verdict({ nowMs, othersGreen: true }).state).not.toBe('success');
    }
  });

  it('a window that closed while the group was queued is failure when no window opens before the run must stop', () => {
    const nowMs = CLOSES;
    expect(verdict({ nowMs, othersGreen: true, stopAtMs: nowMs + 30 * MINUTE })).toEqual({
      state: 'failure',
      description: GROUP_WINDOW_CLOSED,
      final: true,
    });
  });

  it('waits, pending, for a window that opens before the run must stop', () => {
    const nowMs = OPENS - 10 * MINUTE;
    expect(verdict({ nowMs, othersGreen: true, stopAtMs: OPENS + MINUTE })).toMatchObject({
      state: 'pending',
      final: false,
    });
    expect(verdict({ nowMs, othersGreen: true, stopAtMs: OPENS - MINUTE })).toMatchObject({
      state: 'failure',
      final: true,
    });
  });

  it('a written outage override opens it outside the window', () => {
    expect(verdict({ nowMs: CLOSES + 5 * MINUTE, ...OVERRIDE })).toMatchObject({
      state: 'success',
      final: true,
    });
    // The label alone, or a short line, is not an override.
    expect(
      verdict({
        nowMs: CLOSES + 5 * MINUTE,
        labels: OVERRIDE.labels,
        body: 'Outage override: short',
        stopAtMs: CLOSES + 10 * MINUTE,
      }).state
    ).toBe('failure');
  });

  it('a clash or an unseen body is failure, in the window, with every check passed and under an override', () => {
    for (const hold of [
      { identityHold: 'Migration version 20270105120000 is already x on main' },
      { bodyHold: 'fn_x: 20270105110000 on main redefined it after this branch' },
    ]) {
      expect(verdict({ othersGreen: true, ...OVERRIDE, ...hold })).toMatchObject({
        state: 'failure',
        final: true,
      });
      expect(verdict({ files: PLAIN, ...hold })).toMatchObject({ state: 'failure', final: true });
    }
    expect(
      verdict({ othersGreen: true, lawHold: 'Held, a law fails on the merge: x' })
    ).toMatchObject({ state: 'failure', final: true });
  });

  it('refuses a clock that is not a time', () => {
    expect(() => verdict({ nowMs: Number.NaN })).toThrow();
  });
});

describe('whether the other required checks have passed on the queued commit', () => {
  const ACTIONS = 15368;
  const run = (name: string, conclusion: string | null = 'SUCCESS', status = 'COMPLETED') => ({
    name,
    status,
    conclusion,
  });
  const commit = (edit: (suites: any[], statuses: any[]) => void = () => {}) => {
    const statuses: any[] = [];
    const suites: any[] = [];
    for (const c of REQUIRED_CHECKS as { context: string; integration_id?: number }[]) {
      if (c.context === MERGE_WINDOW_CONTEXT) continue;
      suites.push({
        app: { databaseId: c.integration_id ?? ACTIONS },
        checkRuns: { pageInfo: { hasNextPage: false }, nodes: [run(c.context)] },
      });
    }
    edit(suites, statuses);
    return {
      status: { contexts: statuses },
      checkSuites: { pageInfo: { hasNextPage: false }, nodes: suites },
    };
  };

  it('passes when every other required check is green, and does not wait for itself', () => {
    expect(othersHavePassed(commit())).toBe(true);
  });

  it('counts a skipped job as GitHub does', () => {
    expect(
      othersHavePassed(
        commit((suites) => {
          suites[0].checkRuns.nodes[0].conclusion = 'SKIPPED';
        })
      )
    ).toBe(true);
  });

  it.each(['FAILURE', 'CANCELLED', 'TIMED_OUT', null])(
    'does not pass while one is %s',
    (conclusion) => {
      expect(
        othersHavePassed(
          commit((suites) => {
            suites[3].checkRuns.nodes[0].conclusion = conclusion;
          })
        )
      ).toBe(false);
    }
  );

  it('does not pass while one is still running or has not reported', () => {
    expect(
      othersHavePassed(
        commit((suites) => {
          suites[2].checkRuns.nodes[0] = run(
            suites[2].checkRuns.nodes[0].name,
            null,
            'IN_PROGRESS'
          );
        })
      )
    ).toBe(false);
    expect(
      othersHavePassed(
        commit((suites) => {
          suites.splice(4, 1);
        })
      )
    ).toBe(false);
  });

  it('a check pinned to an app is not answered by another app or by a bare status', () => {
    const pinned = (REQUIRED_CHECKS as { context: string; integration_id?: number }[]).find(
      (c) => c.integration_id === ACTIONS
    )!;
    const moved = commit((suites, statuses) => {
      const suite = suites.find((s) => s.checkRuns.nodes[0].name === pinned.context);
      suite.app.databaseId = 999;
      statuses.push({ context: pinned.context, state: 'SUCCESS' });
    });
    expect(othersHavePassed(moved)).toBe(false);
  });

  it('a list GitHub cut short has not passed, and neither has nothing', () => {
    expect(
      othersHavePassed(
        commit((suites) => {
          suites[0].checkRuns.pageInfo.hasNextPage = true;
        })
      )
    ).toBe(false);
    const cutShort = commit();
    cutShort.checkSuites.pageInfo.hasNextPage = true;
    expect(othersHavePassed(cutShort)).toBe(false);
    expect(othersHavePassed(null)).toBe(false);
    expect(othersHavePassed({})).toBe(false);
  });
});

/** A run of keepGroup on a clock the test owns: sleeping is the only thing that moves it. */
function simulate({
  startMs,
  files,
  steps = {},
  entryAt = () => true,
  othersAt = () => false,
  mergedAt = () => false,
  failReadAt = () => false,
  pr = {},
}: any) {
  let t = startMs;
  const writes: { at: number; state: string; description: string }[] = [];
  const calls = { entry: 0, holds: 0, others: 0, files: 0 };
  const entry = {
    position: 1,
    state: 'AWAITING_CHECKS',
    headCommit: { oid: HEAD },
    pullRequest: {
      number: 77,
      headRefOid: 'c'.repeat(40),
      body: '',
      labels: { nodes: [] },
      commits: { nodes: [] },
      ...pr,
    },
  };
  const done = keepGroup({
    repo: 'o/r',
    head: HEAD,
    cadence,
    now: () => t,
    sleep: async (ms: number) => {
      t += ms;
    },
    log: () => {},
    filesOf: () => {
      calls.files += 1;
      if (failReadAt(t)) throw new Error('GitHub is unreadable');
      return { parent: PARENT, files };
    },
    entryOf: () => {
      calls.entry += 1;
      if (failReadAt(t)) throw new Error('GitHub is unreadable');
      return entryAt(t) ? entry : null;
    },
    holdsOf: () => {
      calls.holds += 1;
      return { identityHold: null, bodyHold: null, ...steps };
    },
    others: () => {
      calls.others += 1;
      return othersAt(t);
    },
    merged: () => mergedAt(t),
    write: ({ verdict: v }: any) =>
      writes.push({ at: t, state: v.state, description: v.description }),
  });
  return done.then((last: any) => ({ last, writes, calls, endedAt: t }));
}

describe('one run stays with one queued commit', () => {
  it('answers an entry with nothing that waits in one read and one write, without asking the queue', async () => {
    const { writes, calls } = await simulate({ startMs: CLOSES + 5 * MINUTE, files: PLAIN });
    expect(writes).toEqual([
      {
        at: CLOSES + 5 * MINUTE,
        state: 'success',
        description: 'No ordinary migration in this pull request',
      },
    ]);
    expect(calls).toEqual({ entry: 0, holds: 0, others: 0, files: 1 });
  });

  it('turns green only once the other checks pass, and the commit that then merges keeps its answer', async () => {
    const greenAt = OPENS + 3 * MINUTE;
    const { writes } = await simulate({
      startMs: OPENS,
      files: ENGINE,
      othersAt: (t: number) => t >= greenAt,
      entryAt: (t: number) => t < greenAt + MINUTE,
      mergedAt: (t: number) => t >= greenAt + MINUTE,
    });
    expect(writes.map((w) => w.state)).toEqual(['pending', 'success']);
    expect(writes[1].at).toBeGreaterThanOrEqual(greenAt);
    expect(writes[1].at).toBeLessThan(greenAt + MINUTE);
  });

  it('a window that closes while the group is queued is failure on the minute, never left green', async () => {
    // Green two minutes in, then the entry ahead of it holds it in the queue past the close.
    const { writes, last } = await simulate({
      startMs: OPENS,
      files: ENGINE,
      othersAt: (t: number) => t >= OPENS + 2 * MINUTE,
    });
    expect(writes.map((w) => w.state)).toEqual(['pending', 'success', 'failure']);
    expect(writes[2]).toEqual({ at: CLOSES, state: 'failure', description: GROUP_WINDOW_CLOSED });
    expect(last.final).toBe(true);
    // No write ever said success at or after the close.
    expect(writes.filter((w) => w.state === 'success').every((w) => w.at < CLOSES)).toBe(true);
  });

  it('a group whose other checks never pass in the window is failure at the close and was never green', async () => {
    const { writes } = await simulate({ startMs: OPENS, files: ENGINE });
    expect(writes.map((w) => w.state)).toEqual(['pending', 'failure']);
    expect(writes[1].at).toBe(CLOSES);
  });

  it('a group that left the queue without merging does not keep a green answer', async () => {
    const { writes } = await simulate({
      startMs: OPENS,
      files: ENGINE,
      othersAt: () => true,
      entryAt: (t: number) => t < OPENS + MINUTE,
    });
    expect(writes.map((w) => w.state)).toEqual(['success', 'failure']);
    expect(writes[1].description).toBe(GROUP_LEFT_QUEUE);
  });

  it('a read that fails after green takes the green away at once', async () => {
    const { writes } = await simulate({
      startMs: OPENS,
      files: ENGINE,
      othersAt: () => true,
      failReadAt: (t: number) => t >= OPENS + MINUTE,
    });
    expect(writes.map((w) => w.state)).toEqual(['success', 'failure']);
    expect(writes[1].description).toMatch(/^Merge window could not be computed: /);
    expect(writes[1].at).toBeLessThanOrEqual(OPENS + MINUTE + 15_000);
  });

  it('a read that never succeeds never answers success, and is failure after its grace', async () => {
    const { writes, endedAt } = await simulate({
      startMs: OPENS,
      files: ENGINE,
      failReadAt: () => true,
    });
    expect(writes.map((w) => w.state)).toEqual(['failure']);
    expect(endedAt - OPENS).toBeGreaterThanOrEqual(GROUP_READ_GRACE_MS);
    expect(endedAt - OPENS).toBeLessThan(GROUP_READ_GRACE_MS + MINUTE);
  });

  it('gives the queue a short moment to list a new entry, once, and then calls it gone', async () => {
    const late = await simulate({
      startMs: OPENS,
      files: ENGINE,
      othersAt: () => true,
      entryAt: (t: number) => t >= OPENS + 30_000 && t < OPENS + 2 * MINUTE,
      mergedAt: (t: number) => t >= OPENS + 2 * MINUTE,
    });
    expect(late.writes.map((w) => w.state)).toEqual(['success']);
    const never = await simulate({ startMs: OPENS, files: ENGINE, entryAt: () => false });
    expect(never.writes).toEqual([
      { at: expect.any(Number), state: 'failure', description: GROUP_LEFT_QUEUE },
    ]);
    expect(never.writes[0].at - OPENS).toBeGreaterThanOrEqual(GROUP_ENTRY_GRACE_MS);
    expect(never.writes[0].at - OPENS).toBeLessThan(GROUP_ENTRY_GRACE_MS + MINUTE);
  });

  it('stops itself with failure when it has waited as long as it may, and was never green', async () => {
    const startMs = OPENS - (GROUP_KEEPER_MAX_MINUTES - 1) * MINUTE;
    const { writes, endedAt } = await simulate({ startMs, files: ENGINE });
    expect(writes.at(-1)).toMatchObject({ state: 'failure' });
    expect([GROUP_KEEPER_STOPPED, GROUP_WINDOW_CLOSED]).toContain(writes.at(-1)!.description);
    expect(endedAt - startMs).toBeLessThanOrEqual(GROUP_KEEPER_MAX_MINUTES * MINUTE);
    expect(writes.some((w) => w.state === 'success')).toBe(false);
  });

  it('a hold read from the trees is failure at once, and the trees are read once', async () => {
    const { writes, calls } = await simulate({
      startMs: OPENS,
      files: ENGINE,
      othersAt: () => true,
      steps: { identityHold: 'Migration version 20270105120000 is already x on main: reissue it' },
    });
    expect(writes).toEqual([
      {
        at: OPENS,
        state: 'failure',
        description: 'Migration version 20270105120000 is already x on main: reissue it',
      },
    ]);
    expect(calls.holds).toBe(1);
  });

  it('an outage override on the queued pull request opens it outside the window', async () => {
    const { writes } = await simulate({
      startMs: CLOSES + 5 * MINUTE,
      files: ENGINE,
      pr: { body: OVERRIDE.body, labels: { nodes: [{ name: MERGE_WINDOW_OVERRIDE_LABEL }] } },
    });
    expect(writes.map((w) => w.state)).toEqual(['success']);
    expect(writes[0].description).toMatch(/^Outage override: /);
  });
});

describe('only a merge group of main, named by GitHub, is answered', () => {
  const good = {
    GITHUB_EVENT_NAME: 'workflow_run',
    GITHUB_REF: 'refs/heads/main',
    GROUP_HEAD_SHA: HEAD,
    GROUP_BRANCH: `gh-readonly-queue/main/pr-77-${PARENT}`,
  };
  it('accepts exactly that', () => {
    expect(trustedGroup(good)).toEqual({ head: HEAD, branch: good.GROUP_BRANCH });
  });
  it.each([
    ['another event', { GITHUB_EVENT_NAME: 'pull_request_target' }],
    ['a run of another ref', { GITHUB_REF: 'refs/heads/agent/x' }],
    ['a short commit id', { GROUP_HEAD_SHA: 'abc1234' }],
    [
      'a branch that is not the queue of main',
      { GROUP_BRANCH: 'gh-readonly-queue/release/pr-1-x' },
    ],
    ['a pull request branch', { GROUP_BRANCH: 'agent/claude/x' }],
    ['a branch with shell text in it', { GROUP_BRANCH: 'gh-readonly-queue/main/$(id)' }],
  ])('refuses %s', (_name, over) => {
    expect(() => trustedGroup({ ...good, ...over })).toThrow();
  });
});

describe('the workflow that keeps it', () => {
  const path = '.github/workflows/migration-merge-window-merge-group.yml';
  const raw = readFileSync(resolve(root, path), 'utf8');
  const doc = parse(raw);
  const job = doc.jobs['group-window'];

  it('starts only when the secretless request run starts on a merge group, never on merge_group itself', () => {
    expect(Object.keys(doc.on)).toEqual(['workflow_run']);
    expect(doc.on.workflow_run).toEqual({
      workflows: ['Money Trigger Merge Group Request'],
      types: ['requested'],
      // Since 2027-01-01 the request of a queue that is not main's starts no run here.
      branches: ['gh-readonly-queue/main/**'],
    });
  });

  it('holds a status token and read tokens, no secret and no environment', () => {
    expect(doc.permissions).toEqual({
      checks: 'read',
      contents: 'read',
      'pull-requests': 'read',
      statuses: 'write',
    });
    expect(raw).not.toMatch(/secrets\./);
    expect(job.environment).toBeUndefined();
  });

  it('never checks out the queued commit', () => {
    const checkouts = job.steps.filter((s: any) =>
      String(s.uses ?? '').startsWith('actions/checkout@')
    );
    expect(checkouts).toHaveLength(2);
    for (const s of checkouts) {
      expect(s.with.ref).toBe('${{ github.event.repository.default_branch }}');
      expect(s.with['persist-credentials']).toBe(false);
    }
    expect(raw).not.toMatch(/ref:\s*\$\{\{\s*github\.event\.workflow_run/);
  });

  it("passes the queued head to the script as data, from GitHub's own fields", () => {
    const step = job.steps.at(-1);
    expect(step.run).toBe('node scripts/ci/migration-merge-window-group.mjs');
    expect(step.env.GROUP_HEAD_SHA).toBe('${{ github.event.workflow_run.head_sha }}');
    expect(step.env.GROUP_BRANCH).toBe('${{ github.event.workflow_run.head_branch }}');
  });

  it('one run a queued commit, never cancelled, and the script stops before the runner does', () => {
    expect(doc.concurrency).toEqual({
      group: 'migration-merge-window-group-${{ github.event.workflow_run.head_sha }}',
      'cancel-in-progress': false,
    });
    expect(job['timeout-minutes']).toBeGreaterThan(GROUP_KEEPER_MAX_MINUTES + 5);
  });

  it('is a file of its own: the pull request keeper does not know the queue exists', () => {
    const keeper = readFileSync(
      resolve(root, '.github/workflows/migration-merge-window.yml'),
      'utf8'
    );
    expect(keeper).not.toMatch(/merge_group|Merge Group|migration-merge-window-group/);
    const script = readFileSync(resolve(root, 'scripts/ci/migration-merge-window.mjs'), 'utf8');
    expect(script).not.toMatch(/merge-group|mergeQueue/);
  });
});
