/**
 * LAW: THE PIPELINE SAYS WHAT IS WRONG WITH IT (2026-12-30).
 *
 * #15179 broke main at 1:42 PM Chicago and for two hours each pull request that
 * ran the table tests looked like its own fault. This replays every failed CI run
 * of that afternoon, and of the whole day before, as GitHub recorded them, against
 * scripts/ci/pipeline-watch.mjs, and holds its other three answers to their rules.
 */
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { testsInALog } from '../scripts/ci/lib/testsInALog.mjs';
import { FLEET_TASK_ID } from '../scripts/ci/merge-window-watch.mjs';
import * as watching from '../scripts/ci/pipeline-watch.mjs';
import { PROOFS } from '../scripts/ci/publisher-verdict-receipt.mjs';

const {
  ALERTS,
  REQUESTS_LEFT_FOR_OTHERS,
  WINDOW_MS,
  alertStore,
  alreadyPaged,
  commentMarker,
  decideChance,
  decideLeftRed,
  decideSlow,
  isLeftRed,
  provesRepaired,
  publications,
  related,
  watch,
  whatMainBreaks,
} = watching as any;

const ROOT = resolve(__dirname, '..');
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');
const recorded = JSON.parse(
  read('tests/fixtures/pipeline-watch/failed-runs-2026-12-29-and-30.json')
);
const words = (ids: number[]) => ids.map((id) => recorded.tests[id] as string);
const historyAt = (when: string) =>
  recorded.history
    .filter(([, , merged]: string[]) => merged <= when)
    .map(([sha, title]: string[]) => ({ sha, title }));

/** Each failed run as it ended, judged with the ones of the three hours before it. */
function replay(day: string) {
  const runs = recorded.runs[day].map((run: any) => ({
    ...run,
    failed: words(run.failed),
    ran: words(run.ran),
  }));
  const pages: any[] = [];
  runs.forEach((run: any, i: number) => {
    const near = runs
      .slice(0, i + 1)
      .filter((one: any) => Date.parse(run.ended) - Date.parse(one.ended) <= WINDOW_MS);
    for (const cause of whatMainBreaks({ runs: near, history: historyAt(run.ended) })) {
      const open = pages.map((payload) => ({ payload }));
      const named = cause.files.every((file: string) =>
        pages.some((page) => page.files.includes(file))
      );
      if (!named && !alreadyPaged(cause, open)) pages.push({ at: run.ended, ...cause });
    }
  });
  return { runs, pages };
}

describe('1. main breaks pull requests', () => {
  const today = replay('2026-12-30');
  const broken = today.pages.find((page) =>
    page.files.includes('tests/e2e/support/thePostItSeat/realSeatCases.ts')
  );

  it('#15179 merged at 19:42Z; the second pull request it broke ends at 20:03Z, and that is the page', () => {
    expect(broken.at).toBe('2026-12-30T20:03:30Z');
    expect(broken.prs).toEqual([15187, 15192]);
    expect(broken.suspects[0].title).toBe('#15179');
  });

  it('main was already broken an hour before, by an earlier merge, and that is a page of its own', () => {
    expect(today.pages[0].at).toBe('2026-12-30T18:48:28Z');
    expect(today.pages[0].prs).toEqual([15177, 15187]);
    expect(today.pages.length).toBeLessThanOrEqual(4);
  });

  it('the day before, 48 failed runs are two pages, both of a main that a later merge repaired', () => {
    const { runs, pages } = replay('2026-12-29');
    expect(runs.length).toBeGreaterThan(40);
    expect(pages.map(({ files }) => files)).toEqual(
      pages.map(() => ['tests/live-turn/phone-table-layout.pw.ts'])
    );
    expect(new Set(pages.map(({ oldest }) => oldest)).size).toBeLessThanOrEqual(2);
  });

  const history = ['m3', 'm2', 'm1'].map((sha) => ({ sha, title: sha }));
  const T = 'tests/a.test.ts › says a';
  const run = (pr: number, more = {}) => ({
    pr,
    main: 'm3',
    failed: [T],
    ran: [],
    commits: [`c${pr}`],
    files: [`src/${pr}.ts`],
    ...more,
  });
  const breaks = (runs: any[], chance: string[] = []) =>
    whatMainBreaks({ runs, history, chance: new Set(chance) });

  it('two unrelated pull requests are main; one, a stacked pair or a shared source file is not', () => {
    expect(breaks([run(1), run(2)])).toHaveLength(1);
    expect(breaks([run(1), run(1)])).toEqual([]);
    expect(breaks([run(1), run(2, { commits: ['c1', 'c2'] })])).toEqual([]);
    expect(breaks([run(1), run(2, { files: ['src/1.ts'] })])).toEqual([]);
    expect(related(run(1), run(2, { files: ['docs/x.md', 'src/2.ts'] }))).toBeNull();
  });

  it('a pull request that changes the failing test does not count', () => {
    expect(breaks([run(1), run(2, { files: ['tests/a.test.ts'] })])).toEqual([]);
  });

  it('a test known to fail by chance needs a third pull request', () => {
    expect(breaks([run(1), run(2)], [T])).toEqual([]);
    expect(breaks([run(1), run(2), run(3)], [T])).toHaveLength(1);
  });

  it('a test that as many others pass on the same main is not main', () => {
    const passes = (pr: number) => run(pr, { failed: [], ran: [T] });
    expect(breaks([run(1), run(2), passes(3), passes(4)])).toEqual([]);
  });

  it('a run that could not be read may have passed the test, so it never helps to name main', () => {
    const two = { runs: [run(1), run(2)], history };
    expect(whatMainBreaks({ ...two, unread: 1 })).toHaveLength(1);
    expect(whatMainBreaks({ ...two, unread: 2 })).toEqual([]);
  });

  it('names only the merges after the last main that passed it', () => {
    const [cause] = breaks([run(1), run(2), run(3, { main: 'm1', failed: [], ran: [T] })]);
    expect(cause.suspects.map(({ sha }: any) => sha)).toEqual(['m3', 'm2']);
    expect(cause.after).toBe('m1');
  });

  it('only a newer main, every named test, and a change that is not the repair itself, proves it repaired', () => {
    const payload = { files: ['tests/a.test.ts'], tests: [T], newest_main: 'm2' };
    const good = run(5, { failed: [], ran: [T] });
    const proves = (one: any, suspectFiles: string[] = []) =>
      provesRepaired({ payload, run: one, history, suspectFiles });
    expect(proves(good)).toBe(true);
    expect(proves({ ...good, main: 'm2' })).toBe(false);
    expect(proves({ ...good, main: 'unknown' })).toBe(false);
    expect(proves({ ...good, ran: ['tests/a.test.ts › says b'] })).toBe(false);
    expect(proves(good, ['src/5.ts'])).toBe(false);
  });
});

describe('2. the whole question, asked of GitHub and the alert rows', () => {
  const NOW = Date.parse('2026-12-30T20:10:00Z');
  const sha = (n: number) => String(n).repeat(40);
  const LOG = (file: string) =>
    [
      `2026-12-30T20:00:00.0Z HEAD is now at abc Merge ${sha(8)} into ${sha(7)}`,
      `2026-12-30T20:00:01.0Z   1) [chromium] › ${file}:12:3 › the seat @everyone stays ───`,
    ].join('\n');

  function world(failing: number[]) {
    const comments: Record<string, any[]> = {};
    const rows: any[] = [];
    const api = {
      requestsLeft: async () => 5000,
      text: async () => LOG('tests/e2e/x.spec.ts'),
      comment: async (pr: number, body: string) =>
        void (comments[pr] ??= []).push({ body, user: { type: 'Bot' } }),
      json: async (path: string) => {
        if (path.startsWith('actions/workflows/ci.yml'))
          return {
            workflow_runs: failing.map((n) => ({
              id: n,
              head_sha: `head${n}`,
              conclusion: 'failure',
              updated_at: '2026-12-30T20:05:00Z',
            })),
          };
        if (path.startsWith('actions/workflows/publish')) return { workflow_runs: [] };
        if (path.startsWith('commits?'))
          return [{ sha: sha(7), commit: { message: 'The merge (#1)' } }];
        const n = Number(/\d+/.exec(path)?.[0]);
        if (path.endsWith('/pulls'))
          return [{ number: n, state: 'open', base: { ref: 'main' }, head: {} }];
        if (path.startsWith('actions/runs'))
          return { jobs: [{ id: n, name: 'CSS Beat shard 1', conclusion: 'failure' }] };
        if (path.includes('/commits')) return [{ sha: `c${n}` }];
        if (path.includes('/files')) return [{ filename: `src/${n}.ts` }];
        if (path.startsWith('issues')) return comments[n] ?? [];
        throw new Error(`not asked for: ${path}`);
      },
    };
    const query = async (sql: string, v: any[]) => {
      if (!sql.includes('fn_record_operational_alert'))
        return { rows: rows.filter((r) => r.source === v[0]).reverse() };
      let row = rows.find((r) => r.source === v[0] && r.event_key === v[1]);
      if (!row)
        rows.push(
          (row = {
            id: rows.length + 1,
            source: v[0],
            event_key: v[1],
            status: v[3],
            investigation_status: 'new',
            payload: JSON.parse(v[5]),
          })
        );
      row.last_received_at = new Date(NOW).toISOString();
      return { rows: [row] };
    };
    const ask = (over = {}) =>
      watch('event', { api: { ...api, ...over }, store: alertStore(query, () => {}), now: NOW });
    return { ask, rows, comments, failing };
  }

  it('pages the fleet once and tells each pull request once, however often it is asked', async () => {
    const { ask, rows, comments, failing } = world([1, 2]);
    expect(await ask()).toBe(true);
    failing.push(3);
    await ask();
    await ask();
    expect(rows).toHaveLength(1);
    expect(rows[0].source).toBe(ALERTS.main.source);
    expect(rows[0].payload).toMatchObject({
      target_task_id: FLEET_TASK_ID,
      pull_requests: [1, 2],
      suspects: [{ sha: sha(7), title: 'The merge (#1)' }],
    });
    expect(Object.values(comments).map((said) => said.length)).toEqual([1, 1, 1]);
    expect(comments[1][0].body).toContain(commentMarker(rows[0].event_key));
    expect(comments[1][0].body).toContain('not this pull request');
    expect(comments[1][0].body, 'a title never mentions anybody').not.toContain('@');
  });

  it('one run GitHub cannot list never loses the tests that failed by chance in the others', async () => {
    const fired: string[] = [];
    const store = {
      open: async () => [],
      recent: async () => [],
      resolve: async () => {},
      fire: async (alert: { name: string }, _key: string, payload: { test: string }) =>
        void (alert.name === 'TestFailsByChance' && fired.push(payload.test)),
    };
    const ran = (id: number, status = 'completed') => ({ id, run_attempt: 2, status });
    const ask = (runs: object[], broken: number[]) =>
      watch('hourly', {
        store,
        now: NOW,
        api: {
          requestsLeft: async () => 5000,
          text: async () => LOG('tests/e2e/x.spec.ts'),
          json: async (path: string) => {
            if (path.startsWith('actions/workflows/ci.yml')) return { workflow_runs: runs };
            const [, id, attempt] = /runs\/(\d+)\/attempts\/(\d)/.exec(path) ?? [];
            if (!id) throw new Error('another question');
            if (broken.includes(Number(id))) throw new Error('Server Error (HTTP 502)');
            const conclusion = attempt === '1' ? 'failure' : 'success';
            return {
              jobs: [{ id: 1, name: 'shard 1', conclusion, completed_at: '2026-12-30T20:01:00Z' }],
            };
          },
        },
      });
    await ask([ran(1), ran(2), ran(3), ran(4), ran(5)], [2]);
    expect(fired).toHaveLength(1);
    // A run that has not finished is not asked about.
    fired.length = 0;
    await ask([ran(1), ran(2, 'in_progress')], [2]);
    expect(fired).toHaveLength(1);
  });

  it('one log GitHub cannot give hides that run alone, never what main does to the others', async () => {
    // 2027-01-01, 10:26Z to 10:44Z: `gh: HTTP 404` for one log, and no pull request got an answer.
    const { ask, rows, comments } = world([1, 2, 3, 4]);
    const text = async (path: string) => {
      if (path.includes('/jobs/4/')) throw new Error('gh: HTTP 404');
      return LOG('tests/e2e/x.spec.ts');
    };
    const said = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      expect(await ask({ text }), 'one of four is an answer').toBe(true);
      const lines = said.mock.calls.map(([line]) => String(line));
      expect(lines.find((line) => line.startsWith('run 4 was not read'))).toContain(
        'the log of job 4 (CSS Beat shard 1): gh: HTTP 404'
      );
    } finally {
      said.mockRestore();
    }
    expect(rows).toHaveLength(1);
    expect(rows[0].payload.pull_requests).toEqual([1, 2, 3]);
    expect(Object.keys(comments)).toEqual(['1', '2', '3']);
    // Once the log is there, its pull request is told as well.
    await ask();
    expect(rows).toHaveLength(1);
    expect(comments[4]).toHaveLength(1);
  });

  it('a pull request left red is announced without its tests when its log is missing', async () => {
    const fired: any[] = [];
    const store = {
      open: async () => [],
      recent: async () => [],
      resolve: async () => {},
      issue: async () => {},
      fire: async (alert: { name: string }, _key: string, payload: any) =>
        void (alert.name === 'PullRequestsLeftRed' && fired.push(payload)),
    };
    const long = '2026-12-30T15:00:00Z';
    const pull = (n: number) => ({
      number: n,
      title: `Change ${n}`,
      draft: false,
      labels: [],
      created_at: long,
      updated_at: long,
      head: { sha: `head${n}`, ref: `agent/${n}` },
    });
    const ci = (n: number) => ({
      id: n,
      name: 'CI',
      path: '.github/workflows/ci.yml',
      event: 'pull_request',
      status: 'completed',
      conclusion: 'failure',
      created_at: long,
    });
    const json = async (path: string) => {
      if (path.startsWith('pulls?')) return [pull(1), pull(2)];
      if (path.startsWith('rules') || path.startsWith('contents') || path.startsWith('issues'))
        return [];
      const n = Number(/\d+/.exec(path)?.[0]);
      if (path.startsWith('pulls/')) return { ...pull(n), mergeable: true };
      if (path.startsWith('actions/runs?')) return { workflow_runs: [ci(n)] };
      if (path.includes('/status')) return { statuses: [] };
      if (path.startsWith('actions/runs/'))
        return { jobs: [{ id: n, name: 'shard', conclusion: 'failure', steps: [] }] };
      throw new Error('another question');
    };
    const text = async (path: string) => {
      if (path.includes('/jobs/2/')) throw new Error('gh: HTTP 404');
      return LOG('tests/e2e/x.spec.ts');
    };
    await watch('hourly', { store, now: NOW, api: { requestsLeft: async () => 5000, json, text } });
    expect(fired).toHaveLength(1);
    const [one, two] = fired[0].pull_requests;
    expect(one.jobs[0].tests).toHaveLength(1);
    expect(one.jobs[0]).not.toHaveProperty('unread');
    expect(two.jobs[0]).toMatchObject({ tests: [], unread: expect.stringContaining('HTTP 404') });
  });

  it('asks nothing when the requests every workflow shares are running out', async () => {
    const { ask, rows } = world([1, 2]);
    const asked: string[] = [];
    const json = async (path: string) => void asked.push(path);
    const few = async () => REQUESTS_LEFT_FOR_OTHERS - 1;
    expect(await ask({ json, requestsLeft: few }), 'could not tell, never a pass').toBe(false);
    expect(asked).toEqual([]);
    expect(rows).toEqual([]);
  });

  it('one pull request pages nobody, and an answer it could not get is not an answer', async () => {
    const one = world([1]);
    expect(await one.ask()).toBe(true);
    expect(one.rows).toEqual([]);
    const two = world([1, 2]);
    const text = async () => {
      throw new Error('HTTP 502');
    };
    expect(await two.ask({ text })).toBe(false);
    expect(two.rows).toEqual([]);
  });
});

describe('3. which tests a log names', () => {
  it('is the same name whatever the counter, line, project, retry or duration', () => {
    const { main, failed, ran } = testsInALog(
      [
        `2026-12-30T19:51:00.1Z HEAD is now at 7a45459 Merge ${'a'.repeat(40)} into ${'b'.repeat(40)}`,
        '2026-12-30T19:55:13.9Z \u001b[1A\u001b[2K[1/9] [chromium] › tests/e2e/x.spec.ts:67:7 › iPhone SE: is never covered',
        '2026-12-30T19:55:13.9Z [2/9] (retries) [webkit-footer] › tests/e2e/y.spec.ts:12:1 › stays (1.2s)',
        '2026-12-30T19:55:14.9Z   1) [chromium] › tests/e2e/x.spec.ts:70:7 › iPhone SE: is never covered ─────',
        '2026-12-30T19:55:15.9Z  FAIL  |server| src/engine/z.law.test.ts > LAW > holds',
        '2026-12-30T19:55:15.9Z  ✓ tests/w.test.ts (12 tests) 34ms',
      ].join('\n')
    );
    expect(main).toBe('b'.repeat(40));
    expect(failed).toEqual([
      'src/engine/z.law.test.ts › LAW holds',
      'tests/e2e/x.spec.ts › iPhone SE: is never covered',
    ]);
    expect(ran).toEqual(['tests/e2e/y.spec.ts › stays', 'tests/w.test.ts']);
  });
});

describe('4. tests that fail by chance: one row per test', () => {
  const T = 'tests/a.test.ts › says a';
  const seen = (failedAt: string) => new Map([[T, { failedAt, url: 'u', run: 9 }]]);
  const row = (status: string) => ({
    event_key: 'chance:1',
    investigation_status: status,
    last_received_at: '2026-12-30T12:00:00Z',
    payload: { test: T },
  });
  const keys = (at: string, rows: any[]) =>
    decideChance({ seen: seen(at), rows }).map(({ key }: any) => key);

  it('a failure already told is silent, a new one joins its row, one after the repair opens another', () => {
    expect(keys('2026-12-30T11:00:00Z', [])).toHaveLength(1);
    expect(keys('2026-12-30T11:00:00Z', [row('new')])).toEqual([]);
    expect(keys('2026-12-30T13:00:00Z', [row('new')])).toEqual(['chance:1']);
    expect(keys('2026-12-30T11:00:00Z', [row('verified_fixed')])).toEqual([]);
    expect(keys('2026-12-30T13:00:00Z', [row('verified_fixed')])[0]).toMatch(/^chance:\w{32}:9$/);
  });
});

describe('4b. a restarted run is read whole, in pages GitHub answers', () => {
  // 2027-01-01: a hundred jobs of 4 of 14 restarted runs answered 502 every time; thirty never did.
  it('asks for thirty at a time until a page is short, and keeps every job', async () => {
    const asked: string[] = [];
    const json = async (path: string) => {
      asked.push(path);
      const size = Number(/per_page=(\d+)/.exec(path)![1]);
      const page = Number(/[?&]page=(\d+)/.exec(path)![1]);
      if (size > 30) throw new Error('gh: Server Error (HTTP 502)');
      const first = (page - 1) * size;
      return { jobs: Array.from({ length: 64 }, (_, id) => ({ id })).slice(first, first + size) };
    };
    const jobs = await watching.attemptJobs({ json }, 7, 2);
    expect(jobs.map((job: { id: number }) => job.id)).toEqual(
      Array.from({ length: 64 }, (_, i) => i)
    );
    expect(asked).toHaveLength(3);
    for (const script of ['scripts/ci/pipeline-watch.mjs', 'scripts/ops/random-test-failures.mjs'])
      expect(read(script)).not.toMatch(/attempts\/[^`]*per_page=100/);
  });
});

describe('5. pull requests left red', () => {
  const NOW = Date.parse('2026-12-30T22:30:00Z');
  const pr = (more = {}) => ({
    draft: false,
    running: false,
    conflict: false,
    failing: ['CI'],
    pushedAt: '2026-12-30T20:00:00Z',
    updatedAt: '2026-12-30T22:20:00Z',
    ...more,
  });

  it('red or conflicting, with no push, no written word and no claim for two hours', () => {
    expect(isLeftRed(pr(), NOW)).toBe(true);
    expect(isLeftRed(pr({ failing: [], conflict: true }), NOW)).toBe(true);
    for (const more of [
      { failing: [] },
      { draft: true },
      { running: true },
      { pushedAt: '2026-12-30T21:00:00Z' },
      { pushedAt: undefined },
      { spokeAt: '2026-12-30T21:16:17Z' },
      { claimedUntil: '2026-12-30T23:00:00Z' },
      { updatedAt: '2026-12-26T00:00:00Z' },
    ])
      expect(isLeftRed(pr(more), NOW), JSON.stringify(more)).toBe(false);
  });

  it('announces a head once, whoever closed its row, and names the claim to make first', () => {
    const a = { pr: 1, head: 'a' };
    const b = { pr: 2, head: 'b' };
    const first = decideLeftRed({ left: [a], told: [], open: [] });
    expect(first.fire.payload.pull_requests).toEqual([{ ...a, new: true }]);
    expect(first.fire.payload.claim_first).toContain('scripts/agents/claim-branch.mjs claim');
    const row = { event_key: first.fire.key, payload: first.fire.payload };
    expect(decideLeftRed({ left: [a], told: [row], open: [row] })).toEqual({
      resolve: [],
      fire: null,
    });
    expect(decideLeftRed({ left: [a], told: [row], open: [] }).fire).toBeNull();
    const more = decideLeftRed({ left: [a, b], told: [row], open: [row] });
    expect(more.resolve).toEqual([row]);
    expect(more.fire.payload.pull_requests.map((p: any) => p.new)).toEqual([false, true]);
    expect(decideLeftRed({ left: [], told: [row], open: [row] })).toEqual({
      resolve: [row],
      fire: null,
    });
  });
});

describe('6. a slow publication', () => {
  const at = (time: string) => `2026-12-30T${time}Z`;
  const [, PUBLISH, VERIFY] = (PROOFS as any)['publish-to-origin'];
  const first = (time: string) => ({
    name: 'publish-needed',
    status: 'completed',
    started_at: at(time),
  });
  const publication = (id: number, createdAt: string, more = {}) => ({
    id,
    sha: `s${id}`,
    createdAt: at(createdAt),
    status: 'in_progress',
    conclusion: null,
    jobs: [],
    ...more,
  });
  const live = (id: number, createdAt: string, startedAt: string, liveAt: string) =>
    publication(id, createdAt, {
      status: 'completed',
      conclusion: 'success',
      jobs: [
        first(startedAt),
        {
          name: 'client-publication / production / publish-to-origin',
          status: 'completed',
          conclusion: 'success',
          created_at: at('22:00:00'),
          started_at: at('22:03:00'),
          steps: [
            { name: PUBLISH, conclusion: 'success' },
            { name: VERIFY, conclusion: 'success', completed_at: at(liveAt) },
          ],
        },
      ],
    });
  const NOW = Date.parse(at('22:20:00'));

  it('is a merge of 20 minutes ago that is not live, with nothing newer live', () => {
    const answer = publications(
      [publication(3, '21:58:34'), live(2, '21:46:38', '21:50:00', '22:08:00')],
      NOW
    );
    expect(answer.live).toMatchObject({ run: 2, merge_to_live: 21, origin_queued: 3 });
    expect(answer.late).toMatchObject([{ run: 3, minutes: 21 }]);
    const { fire } = decideSlow(answer, []);
    expect(fire.key).toBe('slow:3');
    const row = { event_key: fire.key, payload: fire.payload };
    expect(decideSlow(answer, [row])).toEqual({ resolve: [], fire: null });
    const after = publications([live(3, '21:58:34', '22:04:17', '22:21:20')], NOW + 120_000);
    expect(decideSlow(after, [row])).toEqual({ resolve: [row], fire: null });
  });

  it('is not a run its lane ended, one that shipped nothing, a young one, or one a newer run carried', () => {
    const done = { status: 'completed' };
    const late = (runs: any[]) => publications(runs, NOW).late;
    expect(late([publication(1, '21:00:00', { ...done, conclusion: 'cancelled' })])).toEqual([]);
    expect(late([publication(1, '21:00:00', { ...done, conclusion: 'success' })])).toEqual([]);
    expect(late([publication(1, '22:10:00')])).toEqual([]);
    const carried = publication(1, '21:48:08', { ...done, conclusion: 'failure' });
    expect(late([live(2, '21:46:38', '21:50:00', '22:08:00'), carried])).toEqual([]);
    expect(late([carried])).toHaveLength(1);
  });
});

describe('7. where it runs', () => {
  const event = parse(read('.github/workflows/a-machine-without-the-code.yml'));
  const audit = parse(read('.github/workflows/production-integrity-audit.yml'));
  const jobs = [event.jobs.is_it_main, audit.jobs.pipeline_watch];

  it('rides a workflow that already hears every finished CI run, and the hourly audit', () => {
    expect(Object.keys(event.on)).toEqual(['workflow_run']);
    expect(event.jobs.is_it_main.if).toContain("workflow_run.event == 'pull_request'");
    expect(event.jobs.is_it_main.steps.at(-1).run).toBe('node scripts/ci/pipeline-watch.mjs event');
    expect(audit.jobs.pipeline_watch.steps.at(-1).run).toBe(
      'node scripts/ci/pipeline-watch.mjs hourly'
    );
  });

  it('two that end together never page twice, and a displaced one is made up for', () => {
    expect(event.jobs.is_it_main.concurrency).toEqual({
      group: 'pipeline-watch-event',
      'cancel-in-progress': false,
    });
  });

  it('runs main`s script only, installs no packages of a pull request, and may write one comment', () => {
    for (const job of jobs) {
      const [checkout] = job.steps;
      expect(['main', '${{ github.event.repository.default_branch }}']).toContain(
        checkout.with.ref
      );
      expect(checkout.with['persist-credentials']).toBe(false);
      expect(JSON.stringify(job.steps)).not.toContain('npm ci');
      expect(job.permissions.contents).toBe('read');
      expect(job.permissions.actions).toBe('read');
    }
    expect(jobs[0].permissions['pull-requests']).toBe('write');
    expect(jobs[1].permissions['pull-requests']).toBe('read');
  });

  it('writes nothing to GitHub but that comment', () => {
    const source = read('scripts/ci/pipeline-watch.mjs');
    expect(source.match(/'-X'|--method|-f'/g)).toEqual(["'-X'", "-f'"]);
    expect(source).toContain('/issues/${pr}/comments`');
  });
});
