/**
 * PUSH-TO-LIVE ARITHMETIC, FROM GITHUB'S OWN SAVED ANSWERS (2026-12-25).
 *
 * tests/fixtures/push-to-live/pr-<n>.json hold what GitHub answered on
 * 2026-12-25 for the publications that carried #14402, #14417 and #14430,
 * pruned to the fields the measurer reads (values untouched; main's history is
 * cut to its first four commits). The expected minutes were worked out by hand
 * from those instants.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  MAX_CHECK_PAGES,
  appendRecords,
  carriedCommits,
  classifyKind,
  liveInstant,
  measure,
  minutesBetween,
  parseStore,
  pushInstants,
  readRequiredChecks,
  requiredGreen,
  summaryMarkdown,
  validateRecord,
} from '../../scripts/ci/push-to-live-record.mjs';
import {
  STORE_BRANCH,
  commitStore,
  fetchStore,
  pushStore,
  readStore,
} from '../../scripts/ci/push-to-live-store.mjs';
import { lastRecords, median, table } from '../../scripts/push-to-live.mjs';

const fixture = (pr: number) =>
  JSON.parse(readFileSync(resolve(__dirname, `../fixtures/push-to-live/pr-${pr}.json`), 'utf8'));

/** Answers only what was saved; anything else GitHub "did not give". */
function savedReads(saved: any) {
  const calls: string[] = [];
  const read = {
    jobs: async () => (calls.push('jobs'), saved.jobs),
    history: async () => (calls.push('history'), saved.history),
    activity: async (branch: string) => (calls.push('activity'), saved.activity[branch] ?? null),
    ciRuns: async (branch: string) => (calls.push('ciRuns'), saved.ciRuns[branch] ?? null),
    requiredChecks: async (n: number) => (calls.push('checks'), saved.requiredChecks[n] ?? null),
  };
  return { read, calls };
}
const measured = async (pr: number, storeText = '') => {
  const saved = fixture(pr);
  const { read, calls } = savedReads(saved);
  return { ...(await measure({ run: saved.run, storeText, read })), calls, saved };
};

describe('the three publications of 2026-12-25', () => {
  it('#14417: pushed 16:30:05Z, green 16:51:03Z, merged 16:51:06Z, live 17:01:48Z', async () => {
    const { records, calls } = await measured(14417);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      pr: 14417,
      kind: 'client',
      carried_basis: 'first-record',
      first_push_at: '2026-12-25T16:30:05Z',
      final_push_at: '2026-12-25T16:30:05Z',
      opened_at: '2026-12-25T16:30:15Z',
      ci_runs: 1,
      ci_attempts: 1,
      ci_green_at: '2026-12-25T16:51:03Z',
      merged_at: '2026-12-25T16:51:06Z',
      publish_started_at: '2026-12-25T16:51:09Z',
      live_at: '2026-12-25T17:01:48Z',
      publish_run_id: 51817389613,
      minutes: {
        ci: 21,
        merge_wait: 0.1,
        publish: 10.7,
        publish_run: 10.7,
        total: 31.7,
        local_hook: null,
      },
      over: ['ci', 'publish', 'total'],
    });
    // Two reads for the publication, three for its one pull request.
    expect(calls).toEqual(['jobs', 'history', 'activity', 'ciRuns', 'checks']);
  });

  it('#14402: the 35 minute CI of the routing bug is the stage that went over', async () => {
    const { records } = await measured(14402);
    expect(records[0]).toMatchObject({
      pr: 14402,
      kind: 'client',
      ci_runs: 1,
      ci_attempts: 1,
      final_push_at: '2026-12-25T06:57:25Z',
      ci_green_at: '2026-12-25T07:33:39Z',
      live_at: '2026-12-25T07:46:02Z',
      minutes: { ci: 36.2, merge_wait: 0.1, publish: 12.3, total: 48.6 },
      over: ['ci', 'publish', 'total'],
    });
  });

  it('#14430: green is the last REQUIRED check, though the merge cancelled the CI run itself', async () => {
    const { records, saved } = await measured(14430);
    const [run] = saved.ciRuns['agent/lobby/claude/an-open-page-is-never-a-game'].workflow_runs;
    expect(run).toMatchObject({ conclusion: 'cancelled', run_attempt: 2 });
    expect(records[0]).toMatchObject({
      pr: 14430,
      ci_runs: 1,
      ci_attempts: 2,
      required_checks: 12,
      ci_green_at: '2026-12-25T18:47:38Z',
      merged_at: '2026-12-25T18:47:42Z',
      minutes: { ci: 58.2, merge_wait: 0.1, publish: 12.7, total: 70.9 },
      over: ['ci', 'publish', 'total'],
    });
  });

  it('every record passes the store validator and survives a JSON round trip', async () => {
    for (const pr of [14402, 14417, 14430]) {
      const { records } = await measured(pr);
      expect(parseStore(records.map((r) => JSON.stringify(r)).join('\n'))).toEqual(records);
    }
  });
});

describe('which pull requests one publication carried', () => {
  const stored = async () => JSON.stringify((await measured(14417)).records[0]);

  it('walks main back to the last recorded publication and records what lies between', async () => {
    const saved = fixture(14417);
    const nodes = saved.history.data.repository.object.history.nodes;
    const boundary = { ...JSON.parse(await stored()), pr: 1, published_sha: nodes[2].oid };
    const { read } = savedReads(saved);
    const out = await measure({ run: saved.run, storeText: JSON.stringify(boundary), read });
    expect(out.records.map((r) => r.carried_basis)).toEqual(
      out.records.map(() => 'previous-record')
    );
    expect(out.records.map((r) => r.merge_sha).sort()).toEqual([nodes[0].oid, nodes[1].oid].sort());
    // The second pull request's branch records were not saved: its pushes and
    // green are "not measured" (null), never zero and never borrowed.
    const other = out.records.find((r) => r.pr !== 14417)!;
    expect(other.first_push_at).toBeNull();
    expect(other.ci_green_at).toBeNull();
    expect(other.minutes.total).toBeNull();
    expect(other.minutes.ci).toBeNull();
    expect(other.over).not.toContain('total');
    expect(other.minutes.publish).toBeGreaterThan(0);
  });

  it('records a pull request once: a second publication of the same commit writes nothing', async () => {
    const out = await measured(14417, await stored());
    expect(out.records).toEqual([]);
    expect(out.calls).toEqual(['jobs', 'history']);
  });

  it('guesses nothing older when no recorded publication is in reach', () => {
    const history = Array.from({ length: 60 }, (_, i) => ({
      oid: i.toString(16).padStart(40, '0'),
    }));
    expect(carriedCommits(history, new Set())).toEqual({
      basis: 'first-record',
      commits: [history[0]],
    });
    expect(carriedCommits(history, new Set(['f'.repeat(40)]))).toEqual({
      basis: 'boundary-not-found',
      commits: [history[0]],
    });
    expect(carriedCommits(history, new Set([history[3].oid])).commits).toEqual(history.slice(0, 3));
  });
});

describe('a publisher run that put nothing on the origin writes no record', () => {
  const jobs = () => fixture(14417).jobs;
  const origin = (payload: any) =>
    payload.jobs.find((j: any) => j.name.endsWith('publish-to-origin'));

  it('no origin job (a server-only or tooling-only merge)', () => {
    const payload = jobs();
    payload.jobs = payload.jobs.filter((j: any) => !j.name.endsWith('publish-to-origin'));
    expect(liveInstant(payload)).toMatchObject({ published: false });
  });
  it('the origin already served a newer bundle (the publish step was skipped)', () => {
    const payload = jobs();
    origin(payload).steps.find(
      (s: any) => s.name === 'Publish through the host-owned immutable transaction'
    ).conclusion = 'skipped';
    expect(liveInstant(payload)).toMatchObject({ published: false });
  });
  it('a failed origin job', () => {
    const payload = jobs();
    origin(payload).conclusion = 'failure';
    expect(liveInstant(payload)).toMatchObject({ published: false });
  });
  it('an unreadable answer throws; it is never read as "nothing published"', () => {
    expect(() => liveInstant({})).toThrow(/malformed/);
    const payload = jobs();
    origin(payload).steps = origin(payload).steps.filter(
      (s: any) => s.name !== 'Verify the origin serves this bundle'
    );
    expect(() => liveInstant(payload)).toThrow(/verification/);
  });
  it('live is the end of the step that read the bundle back', () => {
    expect(liveInstant(jobs())).toMatchObject({ published: true, liveAt: '2026-12-25T17:01:48Z' });
  });
});

describe('the instants', () => {
  it('minutes to one decimal, and null when GitHub gave no instant', () => {
    expect(minutesBetween('2026-12-25T16:30:05Z', '2026-12-25T16:51:03Z')).toBe(21);
    expect(minutesBetween('2026-12-25T16:51:06Z', '2026-12-25T17:01:48Z')).toBe(10.7);
    expect(minutesBetween(null, '2026-12-25T17:01:48Z')).toBeNull();
    expect(minutesBetween('yesterday', '2026-12-25T17:01:48Z')).toBeNull();
  });

  it('first push and final push come from the activity of the pull request own commits only', () => {
    const a = 'a'.repeat(40);
    const b = 'b'.repeat(40);
    const old = 'c'.repeat(40);
    const activity = [
      {
        activity_type: 'branch_deletion',
        timestamp: '2026-12-25T12:00:00Z',
        after: '0'.repeat(40),
      },
      { activity_type: 'push', timestamp: '2026-12-25T11:00:00Z', after: b },
      { activity_type: 'branch_creation', timestamp: '2026-12-25T10:00:00Z', after: a },
      // The same branch name, used by an older pull request.
      { activity_type: 'branch_creation', timestamp: '2026-12-01T10:00:00Z', after: old },
    ];
    expect(pushInstants(activity, [a, b], b)).toEqual({
      firstPushAt: '2026-12-25T10:00:00Z',
      finalPushAt: '2026-12-25T11:00:00Z',
    });
    expect(pushInstants(null, [a], a)).toEqual({ firstPushAt: null, finalPushAt: null });
  });

  it('green needs every required check run read and passed', () => {
    const head = 'a'.repeat(40);
    const run = (name: string, completedAt: string, more = {}) => ({
      __typename: 'CheckRun',
      name,
      conclusion: 'SUCCESS',
      startedAt: '2026-12-25T10:00:00Z',
      completedAt,
      isRequired: true,
      ...more,
    });
    const nodes = [
      run('TypeScript Check', '2026-12-25T10:05:00Z'),
      run('Production Build', '2026-12-25T10:09:00Z'),
      run('Optional proof', '2026-12-25T10:30:00Z', { isRequired: false }),
      // The merge window is a gate: its wait belongs to "wait to merge".
      {
        __typename: 'StatusContext',
        context: 'Migration merge window',
        state: 'SUCCESS',
        createdAt: '2026-12-25T15:00:00Z',
        isRequired: true,
      },
    ];
    const checks = { oid: head, totalCount: nodes.length, nodes };
    expect(requiredGreen(checks, head)).toEqual({ greenAt: '2026-12-25T10:09:00Z', required: 2 });
    expect(requiredGreen({ ...checks, totalCount: 180 }, head).greenAt).toBeNull();
    expect(requiredGreen(checks, 'b'.repeat(40)).greenAt).toBeNull();
    expect(requiredGreen(null, head)).toEqual({ greenAt: null, required: null });
    const red = {
      ...checks,
      nodes: [
        ...nodes.slice(1),
        run('TypeScript Check', '2026-12-25T10:05:00Z', { conclusion: 'FAILURE' }),
      ],
    };
    expect(requiredGreen(red, head).greenAt).toBeNull();
    // A re-run check counts once, by its latest run.
    const rerun = [
      ...nodes,
      run('TypeScript Check', '2026-12-25T10:20:00Z', { startedAt: '2026-12-25T10:15:00Z' }),
    ];
    expect(requiredGreen({ oid: head, totalCount: rerun.length, nodes: rerun }, head)).toEqual({
      greenAt: '2026-12-25T10:20:00Z',
      required: 2,
    });
  });

  it('reads at most a bounded number of check pages', async () => {
    let asked = 0;
    const page = async () => {
      asked++;
      return {
        data: {
          repository: {
            pullRequest: {
              commits: {
                nodes: [
                  {
                    commit: {
                      oid: 'a'.repeat(40),
                      statusCheckRollup: {
                        contexts: {
                          totalCount: 9999,
                          pageInfo: { hasNextPage: true, endCursor: 'x' },
                          nodes: [{}],
                        },
                      },
                    },
                  },
                ],
              },
            },
          },
        },
      };
    };
    const checks = await readRequiredChecks(page, 1);
    expect(asked).toBe(MAX_CHECK_PAGES);
    expect(requiredGreen(checks, 'a'.repeat(40)).greenAt).toBeNull();
    expect(await readRequiredChecks(async () => ({}), 1)).toBeNull();
  });
});

describe('the kind of change', () => {
  it('database, then server, then client, then tooling', () => {
    expect(
      classifyKind(['src/pages/TablePage.tsx', 'docs/changelog/x.md', 'tests/x.test.ts'], 3)
    ).toBe('client');
    expect(classifyKind(['src/a.ts', 'server/src/b.ts'], 2)).toBe('server');
    expect(classifyKind(['src/a.ts', 'server/src/b.ts', 'supabase/migrations/1.sql'], 3)).toBe(
      'database'
    );
    expect(classifyKind(['.github/workflows/ci.yml', 'scripts/ci/x.mjs', 'docs/x.md'], 3)).toBe(
      'tooling'
    );
    expect(classifyKind(['package-lock.json'], 1)).toBe('client');
  });
  it('is not guessed when GitHub listed only some of the files', () => {
    expect(classifyKind(['src/a.ts'], 250)).toBe('unclassified');
    expect(classifyKind([], 0)).toBe('unclassified');
  });
});

describe('the budgets and the summary', () => {
  it('only a client-only change is held to the total, and only over it', async () => {
    const [record] = (await measured(14417)).records;
    expect(record.budget_minutes).toEqual({ ci: 12, publish: 6, total: 30 });
    expect(record.kind).toBe('client');
    expect(record.over).toEqual(['ci', 'publish', 'total']);
  });

  it('the run summary names the stage that went over, and says what was not measured', async () => {
    const [record] = (await measured(14417)).records;
    const text = summaryMarkdown(
      [record, { ...record, pr: 2, minutes: { ...record.minutes, ci: null }, over: [] }],
      {
        runId: 1,
        sha: record.published_sha,
        reason: 'live',
      }
    );
    expect(text).toContain('| #14417 ');
    expect(text).toContain('| ci, publish, total |');
    expect(text).toContain('not measured');
    expect(text).toContain('CI 12, publish 6, total 30');
  });
});

describe('the store', () => {
  const record = async (more = {}) => ({ ...(await measured(14417)).records[0], ...more });

  it('refuses a line that is not exactly a record', async () => {
    const good = await record();
    expect(() => validateRecord({ ...good, extra: 1 })).toThrow(/refused/);
    expect(() => validateRecord({ ...good, kind: 'urgent' })).toThrow(/kind/);
    expect(() => validateRecord({ ...good, title: 'a | b `c`' })).toThrow(/title/);
    expect(() => validateRecord({ ...good, live_at: 'now' })).toThrow(/live_at/);
    expect(() => validateRecord({ ...good, over: ['everything'] })).toThrow(/over/);
    expect(() => parseStore('{"schema":1}\n')).toThrow(/refused/);
  });

  // Real titles whose 120th character is a space. On 2026-12-28 the measurer refused its own record
  // of #14863, and every publication after it (runs 52306753414, 52307982755, 52311381107).
  it.each([
    'feat(horses): a postflop call priced on the bettor is not folded again (one option, default OFF, not graded), and every later rule is read and guarded',
    'docs(horses): holdemFlopTurnClosingRaiseCallIsPriced graded 2026-12-28, Evidence MET, with its scored Replay row (stays OFF)',
    'merge: origin/main df7a5d9156b into the raise-reference option (identity law #14549 is on main; this branch now carries only the option)',
    'docs(horses): two grades on record (cold-call price NOT MET on determinism beside the knockout head; seat roles NOT MET on prize money), and why the draw chose between two priced owners',
  ])('admits the record it writes for a title cut on a space: %s', async (title) => {
    const saved = fixture(14417);
    const [own] = saved.history.data.repository.object.history.nodes;
    own.associatedPullRequests.nodes[0].title = title;
    const { records } = await measure({
      run: saved.run,
      storeText: '',
      read: savedReads(saved).read,
    });
    expect(title.startsWith(records[0].title)).toBe(true);
    expect(records[0].title).toHaveLength(119);
    expect(parseStore(JSON.stringify(records[0]))).toEqual(records);
  });

  it('appends to the month the change went live, once per pull request', async () => {
    const dec = await record();
    const jan = await record({ pr: 20000, live_at: '2027-01-01T00:00:05Z' });
    const first = appendRecords([], [dec, jan].map((r) => JSON.stringify(r)).join('\n'));
    expect(first.files.map((f) => f.path)).toEqual([
      'records/2026-12.jsonl',
      'records/2027-01.jsonl',
    ]);
    const again = appendRecords(first.files, JSON.stringify(dec));
    expect(again).toEqual({ added: [], files: [] });
    const more = appendRecords(first.files, JSON.stringify(await record({ pr: 20001 })));
    expect(more.files).toHaveLength(1);
    expect(parseStore(more.files[0].text).map((r) => r.pr)).toEqual([14417, 20001]);
  });

  const scratch = mkdtempSync(join(tmpdir(), 'push-to-live-test-'));
  afterAll(() => rmSync(scratch, { recursive: true, force: true }));
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', args, { cwd, encoding: 'utf8' });

  it('is one branch that only moves forward, read back with git alone', async () => {
    const origin = join(scratch, 'origin.git');
    const clone = join(scratch, 'clone');
    const other = join(scratch, 'other');
    git(scratch, 'init', '--quiet', '--bare', origin);
    for (const dir of [clone, other]) {
      git(scratch, 'init', '--quiet', dir);
      git(dir, 'remote', 'add', 'origin', origin);
    }
    expect(fetchStore(clone)).toBeNull();
    expect(readStore(clone, null, 2)).toEqual([]);

    const one = appendRecords([], JSON.stringify(await record()));
    const first = commitStore(clone, null, one.files, 'push to live: #14417');
    expect(pushStore(clone, first)).toBe(true);
    expect(fetchStore(other)).toBe(first);

    // Two writers start from the same commit: the second push is refused, not forced.
    const two = appendRecords(
      readStore(clone, first, 2),
      JSON.stringify(await record({ pr: 20001 }))
    );
    const three = appendRecords(
      readStore(other, first, 2),
      JSON.stringify(await record({ pr: 20002 }))
    );
    expect(pushStore(clone, commitStore(clone, first, two.files, 'push to live: #20001'))).toBe(
      true
    );
    expect(pushStore(other, commitStore(other, first, three.files, 'push to live: #20002'))).toBe(
      false
    );

    // Read again, append again: nothing already stored is lost.
    const head = fetchStore(other)!;
    const retry = appendRecords(
      readStore(other, head, 2),
      JSON.stringify(await record({ pr: 20002 }))
    );
    expect(pushStore(other, commitStore(other, head, retry.files, 'push to live: #20002'))).toBe(
      true
    );
    const final = fetchStore(clone)!;
    expect(
      readStore(clone, final, 2)
        .flatMap((f) => parseStore(f.text))
        .map((r) => r.pr)
    ).toEqual([14417, 20001, 20002]);
    expect(git(origin, 'rev-list', '--count', `refs/heads/${STORE_BRANCH}`).trim()).toBe('3');
    expect(() => commitStore(clone, final, [{ path: 'src/main.tsx', text: 'x' }], 'no')).toThrow(
      /refuses the path/
    );
  });
});

describe('the command that answers "how long does push-to-live take now"', () => {
  it('prints the last N, newest last, with medians and "n/m" for what was not measured', async () => {
    const records = (await Promise.all([14402, 14417, 14430].map((pr) => measured(pr)))).map(
      (m) => m.records[0]
    );
    const unmeasured = {
      ...records[1],
      pr: 20003,
      live_at: '2026-12-25T19:30:00Z',
      kind: 'tooling',
      minutes: { ...records[1].minutes, ci: null, total: null },
      over: [],
    };
    expect(lastRecords([...records, unmeasured], 2).map((r) => r.pr)).toEqual([14430, 20003]);
    expect(lastRecords([...records, unmeasured], 10, 'client').map((r) => r.pr)).toEqual([
      14402, 14417, 14430,
    ]);
    const text = table(lastRecords([...records, unmeasured], 10));
    const lines = text.split('\n');
    expect(lines[1]).toMatch(
      /^#14402\s+client\s+Dec 25, 01:46\s+1\(1\)\s+36\.2\s+0\.1\s+12\.3\s+48\.6\s+ci,publish,total$/
    );
    expect(lines[4]).toMatch(/^#20003\s+tooling .*n\/m\s+0\.1\s+10\.7\s+n\/m\s+-$/);
    expect(text).toContain('client (3): median CI 36.2, wait 0.1, publish 12.3, total 48.6');
    expect(text).toContain('Budgets: CI 12, publish 6, total 30');
    expect(median([])).toBeNull();
    expect(table([])).toContain('No push-to-live record yet');
  });
});
