/**
 * A LISTENER RUN THAT ANSWERED ANOTHER BRANCH'S MERGE QUEUE IS NOT A VERDICT
 * ON MAIN, AND IT IS SET ASIDE BY NAME (2027-01-01).
 *
 * GitHub runs a `workflow_run` listener on the default branch whichever
 * branch's merge queue started it. A queue rehearsed on the branch
 * `merge-queue-rehearsal` between 05:03 and 05:50 UTC on 2027-01-01 left nine
 * listener runs with `head_branch: main`. Three were the only runs "Migration
 * merge window (merge group)" had ever had, all skipped, and the hourly audit
 * "Nothing is silently red on main" (run 53093607113) answered COULD NOT TELL
 * for every workflow. Three were failures of the window migrations workflow.
 *
 * The fixtures are those nine run objects and the three request runs that
 * started them, as GitHub's API returned them on 2027-01-01 (the `repository`
 * and `head_repository` objects are cut down to `full_name`; nothing else is
 * changed).
 *
 * The law:
 *  1. A listener run counts as a run about main unless the request that
 *     started it is established to be for the queue of another branch.
 *  2. It is established by the commit the run's title names, or, when the
 *     title names none, by the clock: a request in the two minutes before it
 *     and no request for any other queue within fifteen minutes.
 *  3. A run that is set aside is returned, named and counted in the audit's
 *     output. Nothing is set aside in silence.
 *  4. Whatever cannot be tied to a queue is read as before: it counts when it
 *     holds a verdict, and a workflow left with no verdict is still unanswered.
 *  5. The three listeners listen to the request workflow and nothing else, and
 *     no other workflow listens to it.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import {
  collectActiveWorkflowRuns,
  isMergeGroupListenerRun,
  LISTENER_ONE_QUEUE_MINUTES,
  listenerRunLines,
  MERGE_GROUP_LISTENER_PATHS,
  MERGE_GROUP_REQUEST_PATH,
  queueBaseOf,
  queueServedBy,
  redWorkflows,
} from '../scripts/ci/lib/workflowVerdicts.mjs';

const root = resolve(__dirname, '..');
const fixture = (name: string) =>
  JSON.parse(
    readFileSync(resolve(root, 'tests/fixtures/merge-queue-rehearsal-2027-01-01', name), 'utf8')
  );
const LISTENER_RUNS: any[] = fixture('listener-runs.json');
const REQUEST_RUNS: any[] = fixture('request-runs.json');

const WINDOW = '.github/workflows/window-migrations-install-before-merge.yml';
const MONEY = '.github/workflows/money-trigger-recovery.yml';
const MERGE_WINDOW = '.github/workflows/migration-merge-window-merge-group.yml';
const NINE = [
  53092420661, 53093621396, 53093624076, 53092420662, 53093621429, 53093624141, 53092420667,
  53093621433, 53093624128,
];
/** The 05:19 UTC audit read main about a minute after it started. */
const NOW = new Date('2027-01-01T05:20:00Z').getTime();

/**
 * "Production Integrity Audit" on main as the 04:19 UTC audit read it, and one
 * hour on: red since 00:19 UTC, last green 23:19 UTC (issue #15604). The ids,
 * times and conclusions are the real ones; the rest of each object is left out.
 */
const AUDIT_RUNS = [
  [53087535977, 'failure', '2027-01-01T04:19:04Z'],
  [53081308530, 'failure', '2027-01-01T03:19:04Z'],
  [53074920254, 'failure', '2027-01-01T02:19:05Z'],
  [53068193431, 'failure', '2027-01-01T01:19:02Z'],
  [53063911958, 'failure', '2027-01-01T00:42:08Z'],
  [53061191294, 'failure', '2027-01-01T00:19:03Z'],
  [53054436712, 'success', '2026-12-31T23:19:04Z'],
].map(([id, conclusion, created_at]) => ({
  id,
  conclusion,
  created_at,
  event: 'repository_dispatch',
  head_branch: 'main',
  path: '.github/workflows/production-integrity-audit.yml',
  display_title: 'Production Integrity Audit',
  html_url: `https://example.invalid/runs/${id}`,
}));

const WORKFLOWS = [
  { id: 1, name: 'Migration merge window (merge group)', state: 'active', path: MERGE_WINDOW },
  { id: 2, name: 'Trusted Money Trigger Recovery', state: 'active', path: MONEY },
  { id: 3, name: 'Window Migrations Install Before Merge', state: 'active', path: WINDOW },
  { id: 4, name: 'Production Integrity Audit', state: 'active', path: AUDIT_RUNS[0].path },
];

type Requests = any[] | 'unreadable';
/** A GitHub that holds the four workflows above and these runs on main. */
function github({
  listeners = LISTENER_RUNS,
  requests = REQUEST_RUNS as Requests,
}: { listeners?: any[]; requests?: Requests } = {}) {
  const calls: string[] = [];
  const api = async (path: string) => {
    calls.push(path);
    if (path.includes('/actions/workflows?')) return { workflows: WORKFLOWS };
    if (path.includes('/actions/workflows/money-trigger-merge-group-request.yml/runs?')) {
      expect(path).toContain('event=merge_group');
      if (requests === 'unreadable') throw new Error('502 Bad Gateway');
      return { workflow_runs: requests };
    }
    const match = /\/actions\/workflows\/(\d)\/runs\?branch=main&status=completed/.exec(path);
    if (!match) throw new Error(`unexpected API path: ${path}`);
    const workflow = WORKFLOWS[Number(match[1]) - 1];
    if (workflow.id === 4) return { workflow_runs: AUDIT_RUNS };
    return {
      workflow_runs: listeners
        .filter((run) => run.path === workflow.path)
        .sort((a, b) => b.created_at.localeCompare(a.created_at)),
    };
  };
  return { api, calls };
}
const read = (world = github()) => collectActiveWorkflowRuns(world.api, 'o/r', 'main');

const MERGE_WINDOW_NAME = 'Migration merge window (merge group)';
// Read as runs about main, two listeners have only skipped. The reader used to name the first alone.
const BOTH_SILENT = [MERGE_WINDOW_NAME, 'Trusted Money Trigger Recovery'];
/** The workflows the audit must answer "could not tell" for (exit 3: a-skipped-run-is-not-a-green-run). */
const unansweredIn = (inventory: any) => inventory.unanswered.map((workflow: any) => workflow.name);

describe('the nine runs the rehearsal left on main', () => {
  it('are what GitHub returned: listener runs on main, for a queue that was not main`s', () => {
    expect(LISTENER_RUNS.map((run) => run.id).sort()).toEqual([...NINE].sort());
    for (const run of LISTENER_RUNS) {
      expect(run.event).toBe('workflow_run');
      expect(run.head_branch).toBe('main');
      expect(isMergeGroupListenerRun(run)).toBe(true);
    }
    expect(
      LISTENER_RUNS.filter((run) => run.path === MERGE_WINDOW).map((r) => r.conclusion)
    ).toEqual(['skipped', 'skipped', 'skipped']);
    expect(LISTENER_RUNS.filter((run) => run.path === WINDOW).map((r) => r.conclusion)).toEqual([
      'failure',
      'failure',
      'failure',
    ]);
    expect(REQUEST_RUNS).toHaveLength(3);
    for (const request of REQUEST_RUNS) {
      expect(request.event).toBe('merge_group');
      expect(queueBaseOf(request.head_branch)).toBe('merge-queue-rehearsal');
    }
  });

  it('are all set aside, and the audit reaches a verdict that still names the red workflow', async () => {
    const inventory = await read();

    expect(inventory.setAside.map((run: any) => run.id).sort()).toEqual([...NINE].sort());
    expect(inventory.unattributed).toEqual([]);
    for (const run of inventory.setAside) {
      expect(run.servedQueue.base).toBe('merge-queue-rehearsal');
    }
    // None of the nine is read as a run about main.
    expect(inventory.runs.filter((run: any) => NINE.includes(run.id))).toEqual([]);
    // With nothing left, the three listeners are where they were before the rehearsal.
    expect(inventory.notApplicable.map((workflow: any) => workflow.name).sort()).toEqual([
      'Migration merge window (merge group)',
      'Trusted Money Trigger Recovery',
      'Window Migrations Install Before Merge',
    ]);

    const red = redWorkflows(inventory.runs, NOW);
    expect(red.map((verdict: any) => verdict.name)).toEqual(['Production Integrity Audit']);
    expect(red[0].consecutive).toBe(6);
    expect(red[0].lastGreen).toBe('2026-12-31T23:19:04Z');
  });

  it('are tied to their request by the commit in the title, or by the clock when there is none', async () => {
    const { setAside } = await read();
    const by = (id: number) => setAside.find((run: any) => run.id === id).servedQueue;

    expect(by(53092420667)).toEqual({
      base: 'merge-queue-rehearsal',
      requestRunId: 53092417493,
      by: 'commit',
    });
    expect(by(53093621429)).toEqual({
      base: 'merge-queue-rehearsal',
      requestRunId: 53093618299,
      by: 'commit',
    });
    expect(by(53093624128)).toEqual({
      base: 'merge-queue-rehearsal',
      requestRunId: 53093620330,
      by: 'commit',
    });
    // "Migration merge window (merge group)" names no commit in its title.
    expect(by(53092420661)).toEqual({
      base: 'merge-queue-rehearsal',
      requestRunId: 53092417493,
      by: 'clock',
      requestsNear: 1,
    });
    // Two requests began one second apart; all three near it were for the one queue.
    expect(by(53093621396)).toMatchObject({ by: 'clock', requestsNear: 3 });
    expect(by(53093624076).by).toBe('clock');
  });

  it('are each named in what the audit prints, with the count', async () => {
    const { setAside, unattributed } = await read();
    const lines = listenerRunLines({ setAside, unattributed, branch: 'main' });

    expect(lines[0]).toMatch(
      /^Set aside 9 run\(s\) on main that answered the merge queue of another branch/
    );
    expect(lines).toHaveLength(10);
    for (const id of NINE) {
      const line = lines.find((text: string) => text.includes(`run ${id} `));
      expect(line, `run ${id} is not named`).toBeTruthy();
      expect(line).toContain('"merge-queue-rehearsal"');
    }
    expect(lines.find((text: string) => text.includes('run 53092420667 '))).toContain('(failure)');
    expect(lines.find((text: string) => text.includes('run 53092420661 '))).toContain('(skipped)');
    expect(lines.find((text: string) => text.includes('run 53092420661 '))).toContain(
      'tied by the clock: all 1 request(s) within 15 minutes were for that queue'
    );
    expect(lines.find((text: string) => text.includes('run 53092420667 '))).toContain(
      'request run 53092417493, tied by the commit in its title'
    );

    const source = readFileSync(resolve(root, 'scripts/ci/check-main-is-green.mjs'), 'utf8');
    expect(source).toMatch(
      /for \(const line of listenerRunLines\(\{ setAside, unattributed, branch: BRANCH \}\)\) console\.log\(line\);/
    );
    expect(listenerRunLines({ setAside: [], unattributed: [], branch: 'main' })).toEqual([]);
  });
});

describe('what cannot be tied to another queue is read as before', () => {
  const onlyMergeWindow = LISTENER_RUNS.filter((run) => run.path === MERGE_WINDOW);
  const onlyWindow = LISTENER_RUNS.filter((run) => run.path === WINDOW);

  it('leaves unanswered the verdict-less workflow when the requests cannot be read', async () => {
    expect(unansweredIn(await read(github({ requests: 'unreadable' })))).toEqual(BOTH_SILENT);
  });

  it('leaves it unanswered when no request explains the runs', async () => {
    expect(unansweredIn(await read(github({ requests: [] })))).toEqual(BOTH_SILENT);
  });

  it('leaves it unanswered when a request in the list is not a readable merge-group run', async () => {
    const broken = [{ ...REQUEST_RUNS[0], head_sha: null }, ...REQUEST_RUNS.slice(1)];
    expect(unansweredIn(await read(github({ requests: broken })))).toEqual(BOTH_SILENT);
  });

  it('leaves it unanswered when a request for main`s own queue began in the same quarter hour', async () => {
    const mains = {
      ...REQUEST_RUNS[0],
      id: 1,
      head_sha: 'a'.repeat(40),
      head_branch: `gh-readonly-queue/main/pr-15700-${'b'.repeat(40)}`,
      created_at: '2027-01-01T05:12:00Z',
      run_started_at: '2027-01-01T05:12:00Z',
    };
    const world = github({ listeners: onlyMergeWindow, requests: [...REQUEST_RUNS, mains] });
    expect(unansweredIn(await read(world))).toEqual([MERGE_WINDOW_NAME]);
  });

  it('counts a failed listener run whose request cannot be found as a red run about main', async () => {
    const inventory = await read(github({ listeners: onlyWindow, requests: [] }));

    expect(inventory.setAside).toEqual([]);
    expect(inventory.unattributed.map((run: any) => run.id).sort()).toEqual([
      53092420667, 53093621433, 53093624128,
    ]);
    expect(
      redWorkflows(inventory.runs, NOW)
        .map((verdict: any) => verdict.name)
        .sort()
    ).toEqual(['Production Integrity Audit', 'Window Migrations Install Before Merge']);
    const lines = listenerRunLines({ ...inventory, branch: 'main' });
    expect(lines[0]).toMatch(
      /^3 merge-group listener run\(s\) on main could not be tied to a queue/
    );
    expect(lines).toHaveLength(4);
  });

  it('counts a listener run that answered main`s own queue, and does not set it aside', async () => {
    const forMain = REQUEST_RUNS.map((request) => ({
      ...request,
      head_branch: request.head_branch.replace('/merge-queue-rehearsal/', '/main/'),
    }));
    const inventory = await read(github({ listeners: onlyWindow, requests: forMain }));

    expect(inventory.setAside).toEqual([]);
    expect(inventory.unattributed).toEqual([]);
    expect(inventory.runs.filter((run: any) => NINE.includes(run.id))).toHaveLength(3);
    expect(
      redWorkflows(inventory.runs, NOW)
        .map((verdict: any) => verdict.name)
        .sort()
    ).toEqual(['Production Integrity Audit', 'Window Migrations Install Before Merge']);
  });

  it('leaves unanswered a workflow whose only runs answered main`s own queue and were all skipped', async () => {
    const forMain = REQUEST_RUNS.map((request) => ({
      ...request,
      head_branch: request.head_branch.replace('/merge-queue-rehearsal/', '/main/'),
    }));
    expect(unansweredIn(await read(github({ requests: forMain })))).toEqual(BOTH_SILENT);
  });

  it('asks for the requests once, and not at all when main holds no listener run', async () => {
    const world = github();
    await read(world);
    expect(
      world.calls.filter((path) => path.includes('money-trigger-merge-group-request'))
    ).toHaveLength(1);

    const quiet = github({ listeners: [] });
    await read(quiet);
    expect(
      quiet.calls.filter((path) => path.includes('money-trigger-merge-group-request'))
    ).toEqual([]);
  });
});

describe('which queue a run answered', () => {
  const requests = (runs: any[], more: object = {}) => ({
    runs,
    complete: true,
    oldestMs: Math.min(...runs.map((run) => new Date(run.created_at).getTime())),
    ...more,
  });
  const titled = LISTENER_RUNS.find((run) => run.id === 53092420667);
  const untitled = LISTENER_RUNS.find((run) => run.id === 53092420661);

  it('reads the base branch out of a queue branch, and nothing out of anything else', () => {
    const sha = 'c'.repeat(40);
    expect(queueBaseOf(`gh-readonly-queue/main/pr-1-${sha}`)).toBe('main');
    expect(queueBaseOf(`gh-readonly-queue/release/2027/pr-15-${sha}`)).toBe('release/2027');
    for (const not of [
      'main',
      `gh-readonly-queue/main/${sha}`,
      `gh-readonly-queue/main/pr-1-${sha}x`,
      `x/gh-readonly-queue/main/pr-1-${sha}`,
      '',
      null,
      undefined,
    ]) {
      expect(queueBaseOf(not as any)).toBeNull();
    }
  });

  it('answers only for a workflow_run run of one of the three listeners', () => {
    expect(
      queueServedBy({ ...titled, event: 'workflow_dispatch' }, requests(REQUEST_RUNS))
    ).toBeNull();
    expect(
      queueServedBy({ ...titled, path: '.github/workflows/ci.yml' }, requests(REQUEST_RUNS))
    ).toBeNull();
    expect(queueServedBy(titled, null)).toBeNull();
  });

  it('does not tie a titled run to a request for another commit, however near in time', () => {
    const other = REQUEST_RUNS.filter(
      (request) => request.head_sha !== titled.display_title.slice(-40)
    );
    expect(other).toHaveLength(2);
    expect(queueServedBy(titled, requests(other))).toBeNull();
  });

  it('does not answer when one commit was requested on two queues', () => {
    const twin = {
      ...REQUEST_RUNS[2],
      id: 2,
      head_branch: `gh-readonly-queue/main/pr-1-${'d'.repeat(40)}`,
    };
    expect(REQUEST_RUNS[2].head_sha).toBe(titled.display_title.slice(-40));
    expect(queueServedBy(titled, requests([...REQUEST_RUNS, twin]))).toBeNull();
  });

  it('does not use the clock when no request began in the two minutes before the run', () => {
    const late = { ...untitled, created_at: '2027-01-01T05:10:30Z' };
    expect(queueServedBy(late, requests(REQUEST_RUNS))).toBeNull();
    const early = { ...untitled, created_at: '2027-01-01T05:07:00Z' };
    expect(queueServedBy(early, requests(REQUEST_RUNS))).toBeNull();
  });

  it('does not use the clock when the list of requests stops short of the quarter hour', () => {
    const began = new Date(untitled.created_at).getTime();
    const cut = { complete: false, oldestMs: began - (LISTENER_ONE_QUEUE_MINUTES * 60_000 - 1000) };
    expect(queueServedBy(untitled, requests(REQUEST_RUNS, cut))).toBeNull();
    const reaches = {
      complete: false,
      oldestMs: began - (LISTENER_ONE_QUEUE_MINUTES * 60_000 + 1000),
    };
    expect(queueServedBy(untitled, requests(REQUEST_RUNS, reaches))?.base).toBe(
      'merge-queue-rehearsal'
    );
  });

  it('does not answer for a request whose branch is not a queue branch', () => {
    const odd = REQUEST_RUNS.map((request) => ({
      ...request,
      head_branch: 'merge-queue-rehearsal',
    }));
    expect(queueServedBy(titled, requests(odd))).toBeNull();
    expect(queueServedBy(untitled, requests(odd))).toBeNull();
  });
});

describe('the listeners are the ones this reading assumes', () => {
  const dir = resolve(root, '.github/workflows');
  const files = readdirSync(dir).filter((name) => /\.ya?ml$/.test(name));
  const workflow = (path: string) => parse(readFileSync(resolve(root, path), 'utf8'));

  it('each listens to the request workflow and to no other', () => {
    const requestName = workflow(MERGE_GROUP_REQUEST_PATH).name;
    expect(Object.keys(workflow(MERGE_GROUP_REQUEST_PATH).on)).toEqual(['merge_group']);
    expect([...MERGE_GROUP_LISTENER_PATHS].sort()).toEqual([MERGE_WINDOW, MONEY, WINDOW].sort());
    for (const path of MERGE_GROUP_LISTENER_PATHS) {
      expect(workflow(path).on.workflow_run, path).toEqual({
        workflows: [requestName],
        types: ['requested'],
        // Since 2027-01-01 a queue that is not main's starts no run of a listener at all.
        branches: ['gh-readonly-queue/main/**'],
      });
    }
  });

  it('no other workflow listens to the request workflow', () => {
    const requestName = workflow(MERGE_GROUP_REQUEST_PATH).name;
    const listening = files
      .map((name) => `.github/workflows/${name}`)
      .filter((path) => {
        const on = workflow(path)?.on;
        const heard = on && typeof on === 'object' ? on.workflow_run?.workflows : null;
        return Array.isArray(heard) && heard.includes(requestName);
      });
    expect(listening.sort()).toEqual([...MERGE_GROUP_LISTENER_PATHS].sort());
  });

  it('a title that ends in a commit ends in the commit GitHub named for the request', () => {
    expect(workflow(WINDOW)['run-name']).toContain(
      "github.event_name == 'workflow_run' && format('Merge group {0}', github.event.workflow_run.head_sha)"
    );
    expect(workflow(MONEY)['run-name']).toMatch(/\|\| github\.event\.workflow_run\.head_sha \}\}$/);
    expect(workflow(MERGE_WINDOW)['run-name']).toBe(
      'Migration merge window for merge group ${{ github.event.workflow_run.head_sha }}'
    );
  });
});
