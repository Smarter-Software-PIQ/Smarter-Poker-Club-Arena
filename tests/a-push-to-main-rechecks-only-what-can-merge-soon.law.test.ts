/**
 * A PUSH TO MAIN RE-CHECKS ONLY WHAT CAN MERGE SOON (2026-12-25).
 *
 * "Laws pass on the merge with current main" renews itself: when main gains a
 * law, a ready pull request gets a new run (three jobs and a full checkout).
 * In the 21 hours to 1:20 PM Chicago on 2026-12-25 that was 393 runs. Read
 * from 177 of the runs that start them:
 *
 *   - #14334 was run 33 times. GitHub said it conflicted with main the whole
 *     time, and every run answered "Conflicts".
 *   - a pull request nobody had touched for a day was run every six hours, and
 *     the checks of every such pull request were read at every push to main
 *     (344 were open).
 *
 * This drives scripts/ci/laws-on-current-main.mjs with a fake GitHub and pins:
 *
 *   1. a conflict is answered from GitHub's own answer, as a failure, with no
 *      run, and is asked again when GitHub stops saying so;
 *   2. an idle pull request is not run and its checks are not read by a push
 *      to main, however long it has waited;
 *   3. it is checked the moment it is pushed to, marked ready, reopened or set
 *      to auto-merge, and setting auto-merge never cancels a run or repeats a
 *      verdict that still covers main;
 *   4. FAIL CLOSED: whatever the pull request is, a success that main has
 *      outgrown never stays a success.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import {
  ACTIVE_HOURS,
  ARMED,
  CONFLICT_LOOKS,
  CONTEXT,
  IDLE_DESCRIPTION,
  lawsStatus,
  nextStep,
  readStatus,
} from '../scripts/ci/laws-on-current-main.mjs';

const ROOT = resolve(__dirname, '..');
const NOW = Date.parse('2026-12-25T19:00:00Z');
const ago = (minutes: number) => new Date(NOW - minutes * 60e3).toISOString();
const M1 = '1'.repeat(40);
const M2 = '2'.repeat(40);
const HEAD = 'a'.repeat(40);
const LAW = 'tests/a-table-has-a-fit.law.test.ts';
const IDLE = { updated: ago(ACTIVE_HOURS * 60 + 1) };
const passed = (main = M1, minutes = 30) => ({
  state: 'SUCCESS',
  description: `Laws pass on the merge with main ${main.slice(0, 12)}`,
  createdAt: ago(minutes),
});
const conflicts = (main = M1) => ({
  state: 'FAILURE',
  description: `Conflicts with main ${main.slice(0, 12)}; merge main into this branch, fix it and push`,
  createdAt: ago(30),
});

type Any = Record<string, any>;

/** What GitHub answers `checksPass`: one entry per commit the query names. */
function checksAnswer(query: string, runsOf: (sha: string) => Any[] | null) {
  const repository: Any = {};
  for (const [, alias, sha] of query.matchAll(/(h\d+): object\(oid:"(\w+)"\)/g)) {
    const runs = runsOf(sha);
    repository[alias] = runs && {
      statusCheckRollup: {
        contexts: {
          pageInfo: { hasNextPage: false },
          nodes: runs.map((r) => ({
            __typename: 'CheckRun',
            databaseId: r.id,
            name: r.name,
            conclusion: r.conclusion?.toUpperCase() ?? null,
            checkSuite: { app: { databaseId: r.app?.id } },
          })),
        },
      },
    };
  }
  return { data: { repository } };
}

/** A GitHub with a law that landed between M1 and M2, and every other required check green. */
function fakeGitHub(pulls: Any[], { lawLanded = true } = {}) {
  const all = pulls.map((p, i) => ({
    number: 10 + i,
    head: i ? String(i).repeat(40) : HEAD,
    draft: false,
    updated: ago(30),
    armed: false,
    mergeable: 'MERGEABLE',
    status: undefined as Any | undefined,
    ...p,
  }));
  const posted: { sha: string; state: string; description: string }[] = [];
  const started: string[] = [];
  const checksRead: string[] = [];
  const looks: string[] = [];
  const api = async (path: string, { method = 'GET', body }: Any = {}) => {
    let m: RegExpExecArray | null;
    if (path === 'graphql' && body.query.includes('statusCheckRollup'))
      return checksAnswer(body.query, (sha) => {
        checksRead.push(sha);
        return [{ id: 1, name: 'TypeScript Check', conclusion: 'success' }];
      });
    if (path === 'graphql')
      return {
        data: {
          repository: {
            pullRequests: {
              pageInfo: { hasNextPage: false },
              nodes: all.map((p) => ({
                number: p.number,
                isDraft: p.draft,
                updatedAt: p.updated,
                headRefOid: p.head,
                isCrossRepository: false,
                mergeable: p.mergeable,
                autoMergeRequest: p.armed ? { enabledAt: ago(9) } : null,
                commits: {
                  nodes: [
                    {
                      commit: {
                        status: p.status && { contexts: [{ context: CONTEXT, ...p.status }] },
                      },
                    },
                  ],
                },
              })),
            },
          },
        },
      };
    if (method === 'POST' && (m = /^repos\/o\/r\/statuses\/(\w+)$/.exec(path))) {
      expect(body.context).toBe(CONTEXT);
      expect(body.description.length).toBeLessThanOrEqual(140);
      posted.push({ sha: m[1], state: body.state, description: body.description });
      return {};
    }
    if (method === 'POST' && path.endsWith('/laws-on-current-main.yml/dispatches')) {
      started.push(body.inputs.pr);
      return null;
    }
    if (method !== 'GET') throw new Error(`unexpected ${method} ${path}`);
    if (path === 'repos/o/r/git/ref/heads/main') return { object: { sha: M2 } };
    if (path === 'repos/o/r/rules/branches/main')
      return [
        {
          type: 'required_status_checks',
          parameters: {
            required_status_checks: [{ context: 'TypeScript Check' }, { context: CONTEXT }],
          },
        },
      ];
    if ((m = /^repos\/o\/r\/pulls\/(\d+)$/.exec(path))) {
      const p = all.find((x) => String(x.number) === m![1])!;
      looks.push(m[1]);
      return {
        // null while GitHub is still working it out, as after a push to main.
        mergeable: p.settles?.[looks.filter((n) => n === m![1]).length - 1] ?? null,
        state: 'open',
        draft: p.draft,
        base: { ref: 'main' },
        head: { sha: p.head, repo: { full_name: 'o/r' } },
      };
    }
    if (path.startsWith('repos/o/r/compare/'))
      return {
        status: 'ahead',
        files: lawLanded ? [{ status: 'added', filename: LAW }] : [],
        commits: [],
        total_commits: 1,
      };
    if ((m = /^repos\/o\/r\/commits\/(\w+)\/status\?/.exec(path))) {
      const p = all.find((x) => x.head === m![1]);
      return {
        statuses: p?.status
          ? [
              {
                context: CONTEXT,
                state: p.status.state.toLowerCase(),
                description: p.status.description,
                created_at: p.status.createdAt,
                target_url: p.status.targetUrl ?? null,
              },
            ]
          : [],
      };
    }
    throw new Error(`unexpected GET ${path}`);
  };
  const laws = lawsStatus({
    api,
    repository: 'o/r',
    now: () => NOW,
    log: () => {},
    pause: async () => {},
    runUrl: '',
  });
  return { laws, posted, started, checksRead, looks };
}

describe('1. a conflict is refused from GitHub’s own answer, without a run', () => {
  it('#14334: ready, set to merge, in conflict, a law lands: a failure and no run', async () => {
    const hub = fakeGitHub([{ armed: true, mergeable: 'CONFLICTING', status: passed() }]);
    expect(await hub.laws.reconcile()).toMatchObject({ refuse: 1, renew: 0 });
    expect(hub.started).toEqual([]);
    expect(hub.checksRead).toEqual([]);
    expect(hub.posted).toEqual([
      {
        sha: HEAD,
        state: 'failure',
        description:
          'Conflicts with main 222222222222; merge main into this branch, fix it and push',
      },
    ]);
  });

  it('the next laws that land write nothing more and start nothing', async () => {
    const hub = fakeGitHub([{ armed: true, mergeable: 'CONFLICTING', status: conflicts() }]);
    expect(await hub.laws.reconcile()).toMatchObject({ keep: 1 });
    expect([hub.started, hub.posted, hub.checksRead]).toEqual([[], [], []]);
  });

  // Right after a push to main GitHub's list says UNKNOWN for nearly every pull
  // request: on ada2cf5af80f it named 2 conflicts, and 36 more seconds later. #14334
  // was started once more in between.
  it('#14334 again, listed as UNKNOWN: GitHub is asked until it answers, and nothing starts', async () => {
    const hub = fakeGitHub([
      { armed: true, mergeable: 'UNKNOWN', settles: [null, null, false], status: conflicts() },
      { armed: true, mergeable: 'UNKNOWN', settles: [false], status: passed() },
      { armed: true, mergeable: 'UNKNOWN', settles: [null, true], status: passed() },
    ]);
    expect(await hub.laws.reconcile()).toMatchObject({ keep: 1, refuse: 1, renew: 1 });
    expect(hub.started).toEqual(['12']);
    expect(hub.posted.find((p) => p.sha === '1'.repeat(40))!.state).toBe('failure');
  });

  it('it is asked a bounded number of times, and only about one that would be run', async () => {
    const hub = fakeGitHub([
      { armed: true, mergeable: 'UNKNOWN', status: conflicts() },
      { ...IDLE, mergeable: 'UNKNOWN', status: passed() },
      { armed: true, mergeable: 'UNKNOWN', draft: true, status: passed() },
      { armed: true, mergeable: 'MERGEABLE', status: passed() },
    ]);
    await hub.laws.reconcile();
    expect(hub.looks).toEqual(Array(CONFLICT_LOOKS).fill('10'));
    // No answer at all is not a conflict: the run finds out.
    expect(hub.started.sort()).toEqual(['10', '13']);
  });

  it.each(['MERGEABLE', 'UNKNOWN', undefined])(
    'GitHub says %s and nothing more: it is run, as before',
    async (mergeable) => {
      const hub = fakeGitHub([{ armed: true, mergeable, status: conflicts() }]);
      await hub.laws.reconcile();
      expect(hub.started).toEqual(['10']);
    }
  );

  it('a pull request event still runs the real merge, whatever GitHub said', async () => {
    const hub = fakeGitHub([{ mergeable: 'CONFLICTING', status: conflicts() }]);
    expect((await hub.laws.decide({ number: '10', head: HEAD })).run).toBe(true);
  });
});

describe('2. a push to main does not run an idle pull request', () => {
  it.each([
    ['a success main has outgrown', passed(M1, 30)],
    ['the same, days old', passed(M1, 60 * 24 * 9)],
    [
      'a run that died',
      {
        state: 'PENDING',
        description: 'Checking the merge with main 111111111111',
        createdAt: ago(60 * 24),
      },
    ],
    [
      'an error',
      {
        state: 'ERROR',
        description: 'The run was cancelled; renews on the next push to main',
        createdAt: ago(60 * 24),
      },
    ],
    [
      'a pending from before',
      {
        state: 'PENDING',
        description:
          'Main 111111111111 has new laws; renews itself when the other required checks pass',
        createdAt: ago(60 * 24 * 3),
      },
    ],
  ])(
    '%s: pending in words that name its events, no run, no read of its checks',
    async (_label, status) => {
      const hub = fakeGitHub([{ ...IDLE, status }]);
      expect(await hub.laws.reconcile()).toMatchObject({ park: 1, renew: 0 });
      expect([hub.started, hub.checksRead]).toEqual([[], []]);
      expect(hub.posted).toEqual([{ sha: HEAD, state: 'pending', description: IDLE_DESCRIPTION }]);
      expect(IDLE_DESCRIPTION).toMatch(/pushed.*ready.*auto-merge.*hand run/);
      expect(readStatus({ ...hub.posted[0], createdAt: ago(0) })).toMatchObject({ idle: true });
    }
  );

  it.each([
    [
      'already says so',
      { state: 'PENDING', description: IDLE_DESCRIPTION, createdAt: ago(60 * 24 * 30) },
    ],
    ['has no status at all', undefined],
    ['is refused', conflicts()],
  ])('one that %s is left as it is: nothing written, nothing read', async (_label, status) => {
    const hub = fakeGitHub([{ ...IDLE, status }]);
    expect(await hub.laws.reconcile()).toMatchObject({ keep: 1 });
    expect([hub.started, hub.posted, hub.checksRead]).toEqual([[], [], []]);
  });

  it('344 open, 3 of them worked on: only those 3 have their checks read', async () => {
    const pulls: Any[] = Array.from({ length: 344 }, (_, i) =>
      i < 3 ? { head: `${i}`.padStart(40, 'c') } : { ...IDLE, head: `${i}`.padStart(40, 'd') }
    );
    const hub = fakeGitHub(pulls);
    expect(await hub.laws.reconcile()).toMatchObject({ renew: 3, keep: 341 });
    expect(hub.checksRead).toHaveLength(3);
  });

  it('one that is set to merge, or was touched, is still renewed at once', async () => {
    const hub = fakeGitHub([
      { ...IDLE, armed: true, status: passed() },
      { updated: ago(ACTIVE_HOURS * 60 - 1), status: passed() },
    ]);
    await hub.laws.reconcile();
    expect(hub.started.sort()).toEqual(['10', '11']);
  });
});

describe('3. its own event checks it at once', () => {
  const idle = { state: 'PENDING', description: IDLE_DESCRIPTION, createdAt: ago(60 * 24 * 30) };
  const workflow = parse(
    readFileSync(join(ROOT, '.github/workflows/laws-on-current-main.yml'), 'utf8')
  );

  it.each([
    ['pushed to, marked ready or reopened', undefined],
    ['set to auto-merge', ARMED],
    ['run by hand', null],
  ])('%s: the run starts', async (_label, action) => {
    const hub = fakeGitHub([{ ...IDLE, status: idle }]);
    const answer = await hub.laws.decide({
      number: '10',
      head: action === null ? null : HEAD,
      action: action ?? null,
    });
    expect(answer).toMatchObject({ run: true, head: HEAD });
    expect(hub.posted[0].description).toMatch(/^Checking the merge with main 2{12}/);
  });

  it.each([
    ['no status', undefined],
    ['a success main has outgrown', passed(M1)],
    [
      'a run that says Checking',
      {
        state: 'PENDING',
        description: 'Checking the merge with main 222222222222',
        createdAt: ago(1),
      },
    ],
    [
      'an error',
      {
        state: 'ERROR',
        description: 'Could not start the run; renews on the next push to main',
        createdAt: ago(1),
      },
    ],
  ])('set to auto-merge with %s: checked', async (_label, status) => {
    const hub = fakeGitHub([{ status }]);
    expect((await hub.laws.decide({ number: '10', head: HEAD, action: ARMED })).run).toBe(true);
  });

  it('set to auto-merge with a verdict that still covers main: no second run, nothing written', async () => {
    for (const [status, lawLanded] of [
      [passed(M2), true],
      [passed(M1), false],
      [conflicts(M2), true],
    ] as const) {
      const hub = fakeGitHub([{ status }], { lawLanded });
      expect((await hub.laws.decide({ number: '10', head: HEAD, action: ARMED })).run).toBe(false);
      expect(hub.posted).toEqual([]);
    }
  });

  it('the workflow hears the events, passes the action, and auto-merge never cancels a run', () => {
    expect(ARMED).toBe('auto_merge_enabled');
    expect(workflow.on.pull_request_target.types).toEqual(
      expect.arrayContaining(['opened', 'synchronize', 'reopened', 'ready_for_review', ARMED])
    );
    expect(workflow.concurrency['cancel-in-progress']).toBe(
      `\${{ (github.event_name == 'pull_request_target' && github.event.action != '${ARMED}') || github.event_name == 'push' }}`
    );
    const decide = workflow.jobs.decide.steps.find((s: Any) => s.id === 'decide');
    expect(decide.env.EVENT_ACTION).toBe('${{ github.event.action }}');
    // Still no timer: nothing here may come back as a schedule.
    expect(Object.keys(workflow.on)).not.toContain('schedule');
  });
});

describe('4. fail closed: a success main has outgrown never stays a success', () => {
  const cases: Any[] = [];
  for (const active of [true, false])
    for (const armed of [true, false])
      for (const draft of [true, false])
        for (const mergeable of ['MERGEABLE', 'CONFLICTING', 'UNKNOWN'])
          cases.push({ active, armed, draft, mergeable });

  it.each(cases)('%o', async ({ active, armed, draft, mergeable }) => {
    const hub = fakeGitHub([
      { ...(active ? {} : IDLE), armed, draft, mergeable, status: passed(M1) },
    ]);
    await hub.laws.reconcile();
    expect(hub.posted).toHaveLength(1);
    expect(hub.posted[0].state).not.toBe('success');
    expect(hub.posted[0].sha).toBe(HEAD);
  });

  it('the rule itself never answers "keep" for one, whatever else is true', () => {
    const status = readStatus(passed(M1));
    for (const active of [true, false])
      for (const conflicting of [true, false])
        for (const ready of [true, false])
          expect(
            nextStep({ status, covers: false, ready, active, conflicting, now: NOW })
          ).not.toBe('keep');
  });

  it('and a verdict that still covers main is never thrown away', () => {
    for (const active of [true, false])
      for (const conflicting of [true, false])
        expect(
          nextStep({
            status: readStatus(passed(M2)),
            covers: true,
            ready: true,
            active,
            conflicting,
            now: NOW,
          })
        ).toBe('keep');
  });
});
