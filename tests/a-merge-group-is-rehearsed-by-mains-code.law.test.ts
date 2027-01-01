/**
 * A MERGE GROUP'S MIGRATIONS ARE REHEARSED BY MAIN'S CODE, AND THE ANSWER IS
 * WRITTEN ON THE QUEUED COMMIT (2026-12-31).
 *
 * window-migrations-install-before-merge.yml produces three required checks
 * and reads production's schema with a secret. A merge queue asks for those
 * three names on the commit it built. Until 2026-12-31 the workflow started for
 * pull requests and hand dispatches only, so on a queued commit the three names
 * would never have been answered and no entry could have merged.
 *
 * The law:
 *  1. The workflow starts for a merge group on workflow_run only (main's copy),
 *     never on merge_group, and only for GitHub's own workflow_run fields.
 *  2. No job checks out the queued commit; the two capture jobs are still the
 *     only ones with an environment or a secret.
 *  3. A group is rehearsed only when its own commit adds or changes a
 *     migration; then every migration it holds over main is rehearsed. The
 *     list comes from the commits' trees; anything unreadable throws.
 *  4. Each required name is success on the queued commit only when the group
 *     is still queued, the list was read, and its job passed or was skipped
 *     because the list holds no migration. Everything else is failure.
 *  5. The pull request and dispatch routes read exactly as before.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { REQUIRED_CHECKS } from '../scripts/ci/apply-main-ruleset.mjs';
import {
  GROUP_MIGRATION_CHECKS,
  groupConclusion,
  groupScope,
  reportGroup,
} from '../scripts/ci/merge-group-migration-checks.mjs';
import { liveQueueEntry, readQueuedCommit, treeChanges } from '../scripts/ci/merge-group.mjs';

const root = resolve(__dirname, '..');
const PATH = '.github/workflows/window-migrations-install-before-merge.yml';
const raw = readFileSync(resolve(root, PATH), 'utf8');
const doc = parse(raw);
const TRUSTED =
  "github.event_name == 'workflow_run' && github.event.workflow_run.event == 'merge_group' && github.event.workflow_run.path == '.github/workflows/money-trigger-merge-group-request.yml' && github.event.workflow_run.head_repository.full_name == github.repository && startsWith(github.event.workflow_run.head_branch, 'gh-readonly-queue/main/')";

const MAIN = '1'.repeat(40);
const AHEAD = '2'.repeat(40);
const HEAD = '3'.repeat(40);
const mig = (n: string) => `supabase/migrations/${n}`;
type Tree = Record<string, string>;
/** A GitHub that holds three commits: main, the entry ahead, and this entry. */
function github({
  trees,
  parents = [AHEAD],
  compare = { status: 'ahead', behind_by: 0, merge_base_commit: { sha: MAIN } },
  queue = [
    { head: HEAD, position: 2 },
    { head: AHEAD, position: 1 },
  ],
  truncated = null as string | null,
  posts = [] as any[],
}: {
  trees: Record<string, Tree>;
  [k: string]: any;
}) {
  const gh = (args: string[], input?: string) => {
    const path = args.find((a) => a.startsWith('repos/')) ?? '';
    if (args.includes('graphql')) {
      return JSON.stringify({
        data: {
          repository: {
            mergeQueue:
              queue === null
                ? null
                : {
                    entries: {
                      nodes: queue.map((q: any) => ({
                        position: q.position,
                        state: q.state ?? 'AWAITING_CHECKS',
                        headCommit: { oid: q.head },
                        pullRequest: {
                          number: 10 + q.position,
                          isCrossRepository: q.fork ?? false,
                        },
                      })),
                    },
                  },
          },
        },
      });
    }
    if (path.includes('/compare/')) return JSON.stringify(compare);
    if (path.includes('/commits/'))
      return JSON.stringify({
        sha: HEAD,
        parents: parents.map((sha: string) => ({ sha })),
        files: [],
      });
    if (path.includes('/git/trees/')) {
      const commit = /trees\/([0-9a-f]{40}):/.exec(path)![1];
      const tree = trees[commit];
      if (!tree) throw new Error(`gh: Not Found (${commit})`);
      return JSON.stringify({
        truncated: truncated === commit,
        tree: Object.entries(tree).map(([p, sha]) => ({
          type: 'blob',
          path: p.slice('supabase/migrations/'.length),
          sha,
        })),
      });
    }
    if (path.endsWith('/check-runs')) {
      posts.push(JSON.parse(input ?? 'null'));
      return '{}';
    }
    throw new Error(`unexpected call ${args.join(' ')}`);
  };
  return { gh, posts };
}
const BASE_TREE: Tree = { [mig('20261201000000_old.sql')]: 'aa' };

describe('which migrations a merge group rehearses', () => {
  it('nothing, when its own commit adds or changes no migration (what an entry ahead adds is rehearsed on that entry)', () => {
    const ahead = { ...BASE_TREE, [mig('20270101000000_ahead.sql')]: 'bb' };
    const { gh } = github({ trees: { [MAIN]: BASE_TREE, [AHEAD]: ahead, [HEAD]: ahead } });
    expect(groupScope(gh, 'o/r', HEAD)).toEqual({
      rehearse: false,
      changed: [],
      base: MAIN,
      parent: AHEAD,
    });
  });

  it('everything the group holds over main, the entries ahead included, when its own commit adds one', () => {
    const ahead = { ...BASE_TREE, [mig('20270101000000_ahead.sql')]: 'bb' };
    const head = { ...ahead, [mig('20270102000000_mine.sql')]: 'cc' };
    const { gh } = github({ trees: { [MAIN]: BASE_TREE, [AHEAD]: ahead, [HEAD]: head } });
    expect(groupScope(gh, 'o/r', HEAD)).toEqual({
      rehearse: true,
      changed: [mig('20270101000000_ahead.sql'), mig('20270102000000_mine.sql')],
      base: MAIN,
      parent: AHEAD,
    });
  });

  it('a migration it changes in place counts, one it only removes does not, as on a pull request', () => {
    const changed = { [mig('20261201000000_old.sql')]: 'zz' };
    expect(
      groupScope(
        github({ trees: { [MAIN]: BASE_TREE, [AHEAD]: BASE_TREE, [HEAD]: changed } }).gh,
        'o/r',
        HEAD
      ).changed
    ).toEqual([mig('20261201000000_old.sql')]);
    expect(
      groupScope(
        github({ trees: { [MAIN]: BASE_TREE, [AHEAD]: BASE_TREE, [HEAD]: {} } }).gh,
        'o/r',
        HEAD
      ).rehearse
    ).toBe(false);
  });

  it('rehearses only names the installer would run, the same shape the pull request route selects', () => {
    const head = { ...BASE_TREE, [mig('README.md')]: 'dd', [mig('20270102000000_Mine.sql')]: 'ee' };
    expect(
      groupScope(
        github({ trees: { [MAIN]: BASE_TREE, [AHEAD]: BASE_TREE, [HEAD]: head } }).gh,
        'o/r',
        HEAD
      ).rehearse
    ).toBe(false);
    expect(raw).toContain(
      "migrations_of() { sed -nE '/^supabase\\/migrations\\/[0-9]{14}_[a-z0-9_]+\\.sql$/p'; }"
    );
  });

  it('is not capped at 300 files: the list is two tree readings, never a compare file list', () => {
    const many: Tree = { ...BASE_TREE };
    for (let i = 0; i < 400; i += 1)
      many[mig(`202701030${String(i).padStart(5, '0')}_m${i}.sql`)] = `h${i}`;
    const { gh } = github({ trees: { [MAIN]: BASE_TREE, [AHEAD]: BASE_TREE, [HEAD]: many } });
    expect(groupScope(gh, 'o/r', HEAD).changed).toHaveLength(400);
  });

  it.each([
    [
      'a group main has overtaken',
      { compare: { status: 'diverged', behind_by: 1, merge_base_commit: { sha: MAIN } } },
    ],
    [
      'a group that is main',
      { compare: { status: 'identical', behind_by: 0, merge_base_commit: { sha: MAIN } } },
    ],
    ['a base that cannot be read', { compare: { status: 'ahead', behind_by: 0 } }],
    ['a head that is a merge of two parents', { parents: [AHEAD, MAIN] }],
    ['a head with no parent', { parents: [] }],
    ['a tree GitHub cut short', { truncated: HEAD }],
  ])('refuses %s instead of answering "no migration"', (_name, over) => {
    const head = { ...BASE_TREE, [mig('20270102000000_mine.sql')]: 'cc' };
    const { gh } = github({
      trees: { [MAIN]: BASE_TREE, [AHEAD]: BASE_TREE, [HEAD]: head },
      ...over,
    });
    expect(() => groupScope(gh, 'o/r', HEAD)).toThrow();
  });

  it('refuses a tree it cannot read', () => {
    const { gh } = github({ trees: { [MAIN]: BASE_TREE, [HEAD]: BASE_TREE } });
    expect(() => groupScope(gh, 'o/r', HEAD)).toThrow(/Not Found/);
  });

  it('tree changes are exact: bytes, not names', () => {
    expect(
      treeChanges(
        new Map([
          ['a', '1'],
          ['b', '2'],
          ['c', '3'],
        ]),
        new Map([
          ['a', '1'],
          ['b', '9'],
          ['d', '4'],
        ])
      )
    ).toEqual({ changed: ['b', 'd'], removed: ['c'] });
  });

  it('reads every page of a commit and refuses one it cannot list completely', () => {
    const page = (n: number, count: number) =>
      JSON.stringify({
        sha: HEAD,
        parents: [{ sha: AHEAD }],
        files: Array.from({ length: count }, (_, i) => ({
          filename: `f${n}-${i}`,
          status: 'modified',
        })),
      });
    const pageOf = (args: string[]) => Number(/&page=(\d+)$/.exec(args[1])![1]);
    const twoPages = (args: string[]) => (pageOf(args) === 1 ? page(1, 100) : page(2, 7));
    expect(readQueuedCommit(twoPages, 'o/r', HEAD).files).toHaveLength(107);
    expect(() =>
      readQueuedCommit((args: string[]) => page(pageOf(args), 100), 'o/r', HEAD)
    ).toThrow(/3,000/);
    expect(() =>
      readQueuedCommit(
        () => JSON.stringify({ sha: AHEAD, parents: [{ sha: MAIN }], files: [] }),
        'o/r',
        HEAD
      )
    ).toThrow(/another commit/);
    expect(() =>
      readQueuedCommit(
        () =>
          JSON.stringify({
            sha: HEAD,
            parents: [{ sha: AHEAD }],
            files: [{ filename: 'x', status: 'unknown' }],
          }),
        'o/r',
        HEAD
      )
    ).toThrow();
  });
});

describe('whether the group is still queued', () => {
  const trees = { [MAIN]: BASE_TREE };
  it('is, when the queue lists its head and no fork is at or ahead of it', () => {
    expect(liveQueueEntry(github({ trees }).gh, 'o/r', HEAD)).toMatchObject({ position: 2 });
  });
  it.each([
    ['no queue exists', { queue: null }],
    ['the queue does not list it', { queue: [{ head: AHEAD, position: 1 }] }],
    ['GitHub calls it unmergeable', { queue: [{ head: HEAD, position: 1, state: 'UNMERGEABLE' }] }],
    [
      'a fork is ahead of it',
      {
        queue: [
          { head: HEAD, position: 2 },
          { head: AHEAD, position: 1, fork: true },
        ],
      },
    ],
  ])('is not, when %s', (_name, over) => {
    expect(liveQueueEntry(github({ trees, ...over }).gh, 'o/r', HEAD)).toBeNull();
  });
  it('a fork behind it does not matter', () => {
    expect(
      liveQueueEntry(
        github({
          trees,
          queue: [
            { head: HEAD, position: 1 },
            { head: AHEAD, position: 2, fork: true },
          ],
        }).gh,
        'o/r',
        HEAD
      )
    ).not.toBeNull();
  });
});

describe('what is written on the queued commit', () => {
  const passed = {
    scope: { result: 'success', outputs: { rehearse: 'true' } },
    rehearse: { result: 'success' },
    ordinary: { result: 'success' },
    guards: { result: 'success' },
  };
  const none = {
    scope: { result: 'success', outputs: { rehearse: 'false' } },
    rehearse: { result: 'skipped' },
    ordinary: { result: 'skipped' },
    guards: { result: 'skipped' },
  };

  it('names exactly the three required checks this workflow produces, each by its own job name', () => {
    for (const { context, job } of GROUP_MIGRATION_CHECKS) {
      expect(doc.jobs[job].name).toBe(context);
      // Pinned to GitHub Actions in the ruleset: the job token is the only writer that satisfies it.
      expect(REQUIRED_CHECKS).toContainEqual({ context, integration_id: 15368 });
    }
    expect(GROUP_MIGRATION_CHECKS).toHaveLength(3);
  });

  it('success only for a passed job of a queued group, or a job skipped because the list holds no migration', () => {
    for (const { job } of GROUP_MIGRATION_CHECKS) {
      expect(groupConclusion({ needs: passed, job, live: true })).toBe('success');
      expect(groupConclusion({ needs: none, job, live: true })).toBe('success');
    }
  });

  it.each([
    ['the group left the queue', { needs: passed, live: false }],
    ['liveness is unknown', { needs: passed, live: undefined }],
    [
      'the list could not be read',
      { needs: { ...passed, scope: { result: 'failure', outputs: {} } }, live: true },
    ],
    [
      'the list job was skipped',
      { needs: { ...none, scope: { result: 'skipped', outputs: {} } }, live: true },
    ],
    [
      'the job failed',
      {
        needs: {
          ...passed,
          rehearse: { result: 'failure' },
          ordinary: { result: 'failure' },
          guards: { result: 'failure' },
        },
        live: true,
      },
    ],
    [
      'the job was cancelled',
      {
        needs: {
          ...passed,
          rehearse: { result: 'cancelled' },
          ordinary: { result: 'cancelled' },
          guards: { result: 'cancelled' },
        },
        live: true,
      },
    ],
    [
      'the job was skipped though there were migrations',
      {
        needs: {
          ...passed,
          rehearse: { result: 'skipped' },
          ordinary: { result: 'skipped' },
          guards: { result: 'skipped' },
        },
        live: true,
      },
    ],
    [
      'the job was skipped and the list gave no answer',
      { needs: { ...none, scope: { result: 'success', outputs: {} } }, live: true },
    ],
    ['nothing is known', { needs: null, live: true }],
  ])('failure when %s', (_name, given) => {
    for (const { job } of GROUP_MIGRATION_CHECKS)
      expect(groupConclusion({ ...(given as any), job })).toBe('failure');
  });

  it('writes the three names, completed, on the queued commit and nowhere else', () => {
    const { gh, posts } = github({ trees: {} });
    reportGroup({
      gh,
      repo: 'o/r',
      head: HEAD,
      needs: passed,
      runUrl: 'https://github.com/o/r/actions/runs/1',
      log: () => {},
    });
    expect(posts.map((p) => [p.name, p.head_sha, p.status, p.conclusion])).toEqual(
      GROUP_MIGRATION_CHECKS.map((c) => [c.context, HEAD, 'completed', 'success'])
    );
  });

  it('one failed job fails its own name only', () => {
    const { gh, posts } = github({ trees: {} });
    reportGroup({
      gh,
      repo: 'o/r',
      head: HEAD,
      needs: { ...passed, guards: { result: 'failure' } },
      log: () => {},
    });
    expect(Object.fromEntries(posts.map((p) => [p.name, p.conclusion]))).toEqual({
      "Window migrations install against production's schema": 'success',
      "Ordinary migrations apply, probe and prove on production's schema": 'success',
      "Production's DDL guards pass before merge": 'failure',
    });
  });

  it('a queue that cannot be read, or no longer lists the group, writes three failures', () => {
    const gone = github({ trees: {}, queue: [] });
    reportGroup({ gh: gone.gh, repo: 'o/r', head: HEAD, needs: passed, log: () => {} });
    expect(gone.posts.map((p) => p.conclusion)).toEqual(['failure', 'failure', 'failure']);
    const posts: any[] = [];
    const broken = (args: string[], input?: string) => {
      if (args.includes('graphql')) throw new Error('HTTP 502');
      posts.push(JSON.parse(input ?? 'null'));
      return '{}';
    };
    reportGroup({ gh: broken, repo: 'o/r', head: HEAD, needs: passed, log: () => {} });
    expect(posts.map((p) => p.conclusion)).toEqual(['failure', 'failure', 'failure']);
  });

  it('a write that fails is an error, not a silent pass', () => {
    const refuse = (args: string[]) => {
      if (args.includes('graphql'))
        return JSON.stringify({ data: { repository: { mergeQueue: { entries: { nodes: [] } } } } });
      throw new Error('HTTP 403');
    };
    expect(() =>
      reportGroup({ gh: refuse, repo: 'o/r', head: HEAD, needs: passed, log: () => {} })
    ).toThrow(/403/);
  });
});

describe('the workflow', () => {
  it('starts for a merge group on workflow_run, from the secretless request run, and never on merge_group', () => {
    expect(Object.keys(doc.on)).toEqual([
      'pull_request_target',
      'workflow_dispatch',
      'workflow_run',
    ]);
    expect(doc.on.workflow_run).toEqual({
      workflows: ['Money Trigger Merge Group Request'],
      types: ['requested'],
      // On the request's branch: a queue that is not main's starts no run at all.
      branches: ['gh-readonly-queue/main/**'],
    });
  });

  /**
   * THE REQUEST OF A QUEUE THAT IS NOT MAIN'S STARTS NO JOB (2027-01-01).
   *
   * GitHub runs this listener on main whichever branch's queue asked. For the
   * queue of `merge-queue-rehearsal` the list job was skipped, "skipped" read
   * as "the list never ran", and the three required jobs ran, failed and wrote
   * three failed required names on main's head commit b621f3a4 (runs
   * 53092420667, 53093621433, 53093624128). Every job condition is evaluated
   * here as written.
   */
  describe('which jobs a request starts', () => {
    const REQUIRED = ['rehearse', 'ordinary', 'guards'];
    const REHEARSAL_QUEUE =
      'gh-readonly-queue/merge-queue-rehearsal/pr-15619-2c1802d06abe2bb1b91a8a146b0b539d6ec784a7';
    const MAINS_QUEUE = `gh-readonly-queue/main/pr-15700-${'a'.repeat(40)}`;
    type Request = {
      event_name: string;
      head_branch?: string;
      path?: string;
      source_event?: string;
      run_attempt?: string;
      triggering_actor?: string;
      fork?: boolean;
    };
    const githubOf = (r: Request) => ({
      event_name: r.event_name,
      repository: 'o/r',
      actor: 'someone',
      triggering_actor: r.triggering_actor ?? 'someone',
      run_attempt: r.run_attempt ?? '1',
      event: {
        pull_request: {
          head: {
            repo: {
              full_name: r.event_name === 'pull_request_target' ? (r.fork ? 'x/r' : 'o/r') : '',
            },
          },
        },
        workflow_run:
          r.event_name === 'workflow_run'
            ? {
                event: r.source_event ?? 'merge_group',
                path: r.path ?? '.github/workflows/money-trigger-merge-group-request.yml',
                head_repository: { full_name: 'o/r' },
                head_branch: r.head_branch ?? '',
              }
            : { event: '', path: '', head_repository: { full_name: '' }, head_branch: '' },
      },
    });
    /** One job condition, as GitHub reads it: a job with a need that did not succeed runs only under always(). */
    function starts(id: string, r: Request, results: Record<string, any>) {
      const job = doc.jobs[id];
      const needs = Object.fromEntries(
        [job.needs ?? []]
          .flat()
          .map((need: string) => [need, results[need] ?? { result: 'skipped', outputs: {} }])
      );
      const when = String(job.if ?? 'true').replace(/needs\.([\w-]+)/g, 'needs["$1"]');
      const answer = new Function('needs', 'github', 'always', 'startsWith', `return (${when});`)(
        needs,
        githubOf(r),
        () => true,
        (text: string, prefix: string) => String(text ?? '').startsWith(prefix)
      );
      const needsMet = Object.values(needs).every((need: any) => need.result === 'success');
      return Boolean(answer) && (needsMet || /always\(\)/.test(String(job.if)));
    }
    /** Which jobs start, given what the list job did when it ran. */
    function run(
      r: Request,
      list: { result: string; rehearse?: string } = { result: 'success', rehearse: 'false' }
    ) {
      const results: Record<string, any> = {};
      const started: string[] = [];
      for (const id of Object.keys(doc.jobs)) {
        if (!starts(id, r, results)) {
          results[id] = { result: 'skipped', outputs: {} };
          continue;
        }
        started.push(id);
        results[id] =
          id === 'scope'
            ? { result: list.result, outputs: { rehearse: list.rehearse ?? '' } }
            : { result: 'success', outputs: {} };
      }
      return started;
    }

    it('none at all for the queue of another branch: nothing runs, so nothing is written anywhere', () => {
      expect(run({ event_name: 'workflow_run', head_branch: REHEARSAL_QUEUE })).toEqual([]);
      expect(
        run({ event_name: 'workflow_run', head_branch: 'gh-readonly-queue/mainly/pr-1-x' })
      ).toEqual([]);
      expect(run({ event_name: 'workflow_run', head_branch: 'main' })).toEqual([]);
      expect(run({ event_name: 'workflow_run', head_branch: '' })).toEqual([]);
    });

    it("main's own queue: the list, then the report; the three are skipped only when the list holds no migration", () => {
      const r = { event_name: 'workflow_run', head_branch: MAINS_QUEUE };
      expect(run(r)).toEqual(['scope', 'report-merge-group']);
      expect(run(r, { result: 'success', rehearse: 'true' })).toEqual(Object.keys(doc.jobs));
    });

    it("main's own queue: a list that failed, or was skipped, still starts the three, and their first step is red", () => {
      const r = { event_name: 'workflow_run', head_branch: MAINS_QUEUE };
      expect(run(r, { result: 'failure' })).toEqual(['scope', ...REQUIRED, 'report-merge-group']);
      // The list job skipped on main's queue: a re-run started by the bot.
      const bot = { ...r, run_attempt: '2', triggering_actor: 'github-actions[bot]' };
      expect(run(bot)).toEqual(REQUIRED);
      // Or a request on main's queue branch that is not GitHub's merge-group request.
      expect(run({ ...r, path: '.github/workflows/other.yml' })).toEqual(REQUIRED);
      expect(run({ ...r, source_event: 'push' })).toEqual(REQUIRED);
      for (const id of REQUIRED) {
        const [first] = doc.jobs[id].steps;
        expect(first.if).toBe("needs.scope.result != 'success'");
        expect(first.run).toMatch(/::error::[\s\S]*\nexit 1\n$/);
      }
    });

    it('a pull request and a dispatch start what they started before', () => {
      for (const event_name of ['pull_request_target', 'workflow_dispatch']) {
        expect(run({ event_name })).toEqual(['scope']);
        expect(run({ event_name }, { result: 'success', rehearse: 'true' })).toEqual(
          Object.keys(doc.jobs).filter((id) => id !== 'report-merge-group')
        );
        expect(run({ event_name }, { result: 'failure' })).toEqual(['scope', ...REQUIRED]);
        expect(run({ event_name }, { result: 'cancelled' })).toEqual(['scope', ...REQUIRED]);
      }
      // A fork's pull request: the list job does not start, and the three are red.
      expect(run({ event_name: 'pull_request_target', fork: true })).toEqual(REQUIRED);
    });
  });

  it("admits a merge group to the list job only on GitHub's own workflow_run fields", () => {
    expect(doc.jobs.scope.if).toBe(
      `(github.event_name == 'workflow_dispatch' || github.event.pull_request.head.repo.full_name == github.repository || (${TRUSTED})) && !(github.run_attempt != '1' && github.triggering_actor == 'github-actions[bot]')`
    );
  });

  it('no job checks out anything but the default branch', () => {
    const checkouts = Object.values(doc.jobs).flatMap((job: any) =>
      job.steps.filter((s: any) => String(s.uses ?? '').startsWith('actions/checkout@'))
    );
    expect(checkouts.length).toBeGreaterThanOrEqual(14);
    for (const s of checkouts as any[]) {
      expect(s.with.ref).toBe('${{ github.event.repository.default_branch }}');
      expect(s.with['persist-credentials']).toBe(false);
    }
  });

  it('the two captures are still the only jobs with an environment or a secret', () => {
    for (const [id, job] of Object.entries(doc.jobs) as [string, any][]) {
      const text = JSON.stringify(job);
      const trusted = id === 'capture' || id === 'capture-guards';
      expect(Boolean(job.environment), id).toBe(trusted);
      expect(/secrets\./.test(text), id).toBe(trusted);
    }
  });

  it('the reporting job is the only one that can write, writes checks only, and never starts for a pull request or a dispatch', () => {
    const report = doc.jobs['report-merge-group'];
    expect(report.if).toBe(
      `always() && (${TRUSTED}) && !(github.run_attempt != '1' && github.triggering_actor == 'github-actions[bot]')`
    );
    expect(report.permissions).toEqual({
      contents: 'read',
      'pull-requests': 'read',
      checks: 'write',
    });
    expect(report.needs).toEqual([
      'scope',
      'capture',
      'capture-guards',
      'rehearse',
      'ordinary',
      'guards',
    ]);
    expect(doc.permissions).toEqual({ contents: 'read', 'pull-requests': 'read' });
    for (const [id, job] of Object.entries(doc.jobs) as [string, any][]) {
      if (id === 'report-merge-group') continue;
      expect(JSON.stringify(job.permissions ?? {}), id).not.toContain('write');
    }
    const step = report.steps.at(-1);
    expect(step.run).toBe('node scripts/ci/merge-group-migration-checks.mjs report');
    expect(step.env).toEqual({
      GH_TOKEN: '${{ github.token }}',
      NEEDS: '${{ toJSON(needs) }}',
      GROUP_HEAD_SHA: '${{ github.event.workflow_run.head_sha }}',
      GROUP_BRANCH: '${{ github.event.workflow_run.head_branch }}',
    });
  });

  it("the list step reads a merge group through main's script and falls to the pull request route for nothing else", () => {
    const run: string = doc.jobs.scope.steps.find((s: any) => s.id === 'files').run;
    const dispatch = run.indexOf('if [ "$EVENT" = workflow_dispatch ]; then');
    const group = run.indexOf('elif [ "$EVENT" = workflow_run ]; then');
    const pull = run.indexOf('gh api --paginate "repos/$REPO/pulls/$PR/files"');
    expect(dispatch).toBeGreaterThan(-1);
    expect(group).toBeGreaterThan(dispatch);
    expect(pull).toBeGreaterThan(group);
    expect(run.slice(group, pull)).toContain(
      'node scripts/ci/merge-group-migration-checks.mjs scope'
    );
    expect(run.slice(group, pull)).toMatch(/\nelse\n/);
    // The queued head reaches the script as data, never as shell text.
    expect(run).not.toContain('${{');
  });

  it('the pull request and dispatch routes read as before', () => {
    // A pull request keeps its own concurrency group and run name; the group clause comes after and is false for it.
    expect(doc.concurrency).toEqual({
      group:
        "window-rehearsal-${{ github.event.pull_request.number || github.event_name == 'workflow_run' && format('group-{0}', github.event.workflow_run.head_sha) || format('dispatch-{0}', inputs.ref) }}",
      'cancel-in-progress': true,
    });
    expect(doc['run-name']).toBe(
      "${{ github.event_name == 'workflow_dispatch' && format('Draft rehearsal {0}', inputs.ref) || github.event_name == 'workflow_run' && format('Merge group {0}', github.event.workflow_run.head_sha) || github.event.pull_request.title }}"
    );
    expect(doc.on.pull_request_target).toEqual({
      branches: ['main'],
      // Not ready_for_review: a-finished-run-never-waits-for-a-draft-run.law.test.ts.
      types: ['opened', 'synchronize', 'reopened'],
    });
    const run: string = doc.jobs.scope.steps.find((s: any) => s.id === 'files').run;
    expect(run).toContain(
      `gh api --paginate "repos/$REPO/pulls/$PR/files" --jq '.[] | select(.status != "removed") | .filename' > files.txt`
    );
    expect(run).toContain(
      'gh api "repos/$REPO/compare/$DEFAULT_BRANCH...$HEAD_SHA" > compare.json'
    );
    for (const id of ['rehearse', 'ordinary', 'guards']) {
      expect(doc.jobs[id].if).toBe(
        "always() && (needs.scope.result != 'success' || needs.scope.outputs.rehearse != 'false') && (github.event_name != 'workflow_run' || startsWith(github.event.workflow_run.head_branch, 'gh-readonly-queue/main/'))"
      );
    }
    for (const id of ['capture', 'capture-guards']) {
      expect(doc.jobs[id].if).toBe(
        // The first refusal is the one it has always had; the second is implied by it and is the form a workflow_run workflow must spell.
        "needs.scope.outputs.rehearse == 'true' && (github.actor != 'github-actions[bot]' && github.triggering_actor != 'github-actions[bot]') && !((github.event_name == 'workflow_dispatch' || github.event_name == 'repository_dispatch') && (github.actor == 'github-actions[bot]' || github.triggering_actor == 'github-actions[bot]')) && !(github.run_attempt != '1' && github.triggering_actor == 'github-actions[bot]')"
      );
    }
  });

  it('every job that overlays migration files reads them at the queued head when there is no pull request', () => {
    const heads =
      raw.match(
        /HEAD_SHA: \$\{\{ github\.event\.pull_request\.head\.sha \|\| needs\.scope\.outputs\.head_sha \}\}/g
      ) ?? [];
    expect(heads.length).toBe(4);
    expect(
      readFileSync(resolve(root, 'scripts/ci/merge-group-migration-checks.mjs'), 'utf8')
    ).toContain('head_sha=${head}');
  });
});
