/**
 * A LAWS VERDICT RENEWS ITSELF (2026-12-22).
 *
 * "Laws pass on the merge with current main" is a commit status meant to be
 * REQUIRED. In its first version a law landing on main set every open pull
 * request back to pending and waited for a person to re-run it, up to 66 times
 * a day. This drives scripts/ci/laws-on-current-main.mjs with a fake GitHub,
 * and its merge and run steps on a real git repository, and pins that:
 *
 *   1. a stale verdict starts its own run as soon as the pull request is ready;
 *   2. nothing ends in a pending nobody will touch: a cancelled or lost run, a
 *      fork, a draft, a new head, a missing status, main moving mid-run;
 *   3. only a failure the merge caused is refused, and it names the law, main
 *      and the fix;
 *   4. pull request code never runs beside a token.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parse } from 'yaml';
import { checkName } from './helpers/ciShards';
import {
  CONTEXT,
  MAX_COMPANIONS,
  RUN_LOST_MINUTES,
  cleanCompanions,
  cleanVerdict,
  fetchContents,
  finalStatus,
  isReady,
  lawsStatus,
  readCompanions,
  testEnvironment,
} from '../scripts/ci/laws-on-current-main.mjs';

const ROOT = resolve(__dirname, '..');
const SCRIPT = join(ROOT, 'scripts/ci/laws-on-current-main.mjs');
const WORKFLOWS = join(ROOT, '.github/workflows');
const NOW = Date.parse('2026-12-22T12:00:00Z');
const ago = (minutes: number) => new Date(NOW - minutes * 60e3).toISOString();
const M1 = '1'.repeat(40);
const M2 = '2'.repeat(40);
const HEAD = 'a'.repeat(40);
const LAW = 'tests/a-table-has-a-fit.law.test.ts';
const REQUIRED = [
  { context: 'TypeScript Check' },
  { context: 'Incident class proofs', integration_id: 15368 },
  { context: 'Migration merge window' },
  { context: CONTEXT },
];
const green = () => [
  { id: 1, name: 'TypeScript Check', conclusion: 'success', app: { id: 15368 } },
  { id: 2, name: 'Incident class proofs', conclusion: 'skipped', app: { id: 15368 } },
];
const passed = (main: string, minutes = 5) => ({
  state: 'SUCCESS',
  description: `Laws pass on the merge with main ${main.slice(0, 12)}`,
  createdAt: ago(minutes),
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

/** A GitHub that holds one pull request (or several) and records every write. */
function fakeGitHub(options: Any = {}) {
  const state = {
    main: M2,
    changed: [{ status: 'added', filename: LAW }] as Any[],
    checkRuns: green() as Any[],
    dispatchFails: false,
    pulls: [{}] as Any[],
    ...options,
  };
  const pulls = state.pulls.map((p: Any, i: number) => ({
    number: 10 + i,
    head: HEAD,
    state: 'open',
    base: 'main',
    draft: false,
    repo: 'o/r',
    updated: ago(30),
    armed: false,
    status: undefined,
    ...p,
  }));
  const posted: { sha: string; state: string; description: string }[] = [];
  const links: string[] = [];
  const started: string[] = [];
  const other: string[] = [];
  const api = async (path: string, { method = 'GET', body }: Any = {}) => {
    const find = (n: string) => pulls.find((p: Any) => String(p.number) === n);
    let m: RegExpExecArray | null;
    if (path === 'graphql') {
      expect(body.query).not.toMatch(/mutation/);
      if (body.query.includes('statusCheckRollup'))
        return checksAnswer(body.query, (sha) =>
          sha === state.unreadable ? null : state.checkRuns
        );
      return {
        data: {
          repository: {
            pullRequests: {
              pageInfo: { hasNextPage: false },
              nodes: pulls.map((p: Any) => ({
                number: p.number,
                isDraft: p.draft,
                updatedAt: p.updated,
                headRefOid: p.head,
                isCrossRepository: p.repo !== 'o/r',
                mergeable: p.mergeable ?? 'MERGEABLE',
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
    }
    if (method === 'POST' && (m = /^repos\/o\/r\/statuses\/(\w+)$/.exec(path))) {
      expect(body.context).toBe(CONTEXT);
      expect(body.description.length).toBeLessThanOrEqual(140);
      posted.push({ sha: m[1], state: body.state, description: body.description });
      links.push(body.target_url);
      return {};
    }
    if (method === 'POST' && path.endsWith('/laws-on-current-main.yml/dispatches')) {
      if (state.dispatchFails) throw new Error('GitHub POST answered 502');
      expect(body.ref).toBe('main');
      started.push(body.inputs.pr);
      return null;
    }
    if (method !== 'GET') {
      other.push(`${method} ${path}`);
      return null;
    }
    if (path === 'repos/o/r/git/ref/heads/main') return { object: { sha: state.main } };
    if (path === 'repos/o/r/rules/branches/main')
      return [{ type: 'required_status_checks', parameters: { required_status_checks: REQUIRED } }];
    if ((m = /^repos\/o\/r\/pulls\/(\d+)$/.exec(path))) {
      const p = find(m[1]);
      return {
        state: p.state,
        draft: p.draft,
        base: { ref: p.base },
        head: { sha: p.head, repo: p.repo && { full_name: p.repo } },
        merged: Boolean(p.mergedAs),
        merge_commit_sha: p.mergedAs ?? null,
      };
    }
    if (path.startsWith('repos/o/r/compare/'))
      return {
        status: state.compare ?? 'ahead',
        files: state.changed,
        commits: (state.commits ?? []).map(({ sha }: Any) => ({ sha })),
        total_commits: state.totalCommits ?? state.commits?.length ?? 1,
      };
    if ((m = /^repos\/o\/r\/commits\/([0-9a-f]{40})$/.exec(path)))
      return { files: state.commits.find((c: Any) => c.sha === m![1]).files };
    if (path.includes('/status?')) return { statuses: [] };
    if (path.startsWith('repos/o/r/commits?')) return [{ sha: 'c0ffee'.padEnd(40, '0') }];
    throw new Error(`unexpected GET ${path}`);
  };
  const laws = lawsStatus({
    api,
    repository: 'o/r',
    now: () => NOW,
    log: () => {},
    runUrl: 'https://run/1',
  });
  return { laws, posted, links, started, other };
}

const red = [{ id: 1, name: 'TypeScript Check', conclusion: 'failure', app: { id: 15368 } }];

describe('1. a stale verdict renews itself, and only a stale one', () => {
  it('a law landed since: a ready pull request gets its own run', async () => {
    const hub = fakeGitHub({ pulls: [{ status: passed(M1) }] });
    await hub.laws.reconcile();
    expect(hub.started).toEqual(['10']);
    expect(hub.posted).toEqual([
      { sha: HEAD, state: 'pending', description: 'Checking the merge with main 222222222222' },
    ]);
  });

  it('no law landed since: the verdict stands and nothing is written', async () => {
    const hub = fakeGitHub({
      changed: [
        { status: 'modified', filename: 'src/App.tsx' },
        { status: 'removed', filename: LAW },
      ],
      pulls: [{ status: passed(M1) }],
    });
    await hub.laws.reconcile();
    expect([hub.started, hub.posted]).toEqual([[], []]);
  });

  it.each([
    ['a comparison GitHub cuts off', { changed: Array(300).fill({ filename: 'a.ts' }) }],
    ['a rewritten main', { changed: [], compare: 'diverged' }],
  ])('%s cannot prove the verdict, so it renews', async (_label, change) => {
    const hub = fakeGitHub({ ...change, pulls: [{ status: passed(M1) }] });
    await hub.laws.reconcile();
    expect(hub.started).toEqual(['10']);
  });

  it('checks still to come: success goes back to pending, and the finished check starts the run', async () => {
    const waiting = fakeGitHub({ checkRuns: red, pulls: [{ status: passed(M1) }] });
    await waiting.laws.reconcile();
    expect(waiting.started).toEqual([]);
    expect(waiting.posted[0].state).toBe('pending');
    expect(waiting.posted[0].description).toMatch(/renews itself when the other required checks/);

    const status = { state: 'PENDING', ...waiting.posted[0], createdAt: ago(20) };
    const finished = fakeGitHub({ pulls: [{ status }, { head: 'b'.repeat(40) }] });
    await finished.laws.reconcile({ head: HEAD });
    expect(finished.started).toEqual(['10']);
  });

  // Since 2026-12-25 a push to main no longer runs it, however long it has
  // waited: tests/a-push-to-main-rechecks-only-what-can-merge-soon.law.test.ts.
  it('a pull request nobody is working on goes back to pending and waits for its own event', async () => {
    const idle = { updated: ago(60 * 24 * 5) };
    const hub = fakeGitHub({
      pulls: [
        { ...idle, status: passed(M1, 30) },
        { ...idle, head: 'b'.repeat(40), armed: true, status: passed(M1, 30) },
      ],
    });
    await hub.laws.reconcile();
    expect(hub.started).toEqual(['11']);
    expect(hub.posted.find((p) => p.sha === HEAD)!.state).toBe('pending');
  });

  it('readiness reads the newest run, ignores the install window and its own status', () => {
    const base = { required: REQUIRED, statuses: [] as Any[] };
    expect(isReady({ ...base, checkRuns: green() })).toBe(true);
    expect(isReady({ ...base, checkRuns: [...green(), { ...red[0], id: 9 }] })).toBe(false);
    expect(isReady({ ...base, checkRuns: [...green(), { ...red[0], id: 0 }] })).toBe(true);
    expect(isReady({ ...base, checkRuns: [green()[0]] })).toBe(false);
    expect(isReady({ ...base, checkRuns: [green()[0], { ...green()[1], app: { id: 7 } }] })).toBe(
      false
    );
  });
});

describe('2. no path ends in a pending nobody will touch', () => {
  const verdict = JSON.stringify({ main: M1, conflict: false, failing: [] });
  const end = (hub: ReturnType<typeof fakeGitHub>, extra: Any = {}) =>
    hub.laws.report({ number: '10', head: HEAD, result: 'success', verdict, ...extra });

  it('a pull request opened before this workflow, or whose events started nothing', async () => {
    const hub = fakeGitHub({ pulls: [{}] });
    await hub.laws.reconcile();
    expect(hub.started).toEqual(['10']);
  });

  it('a run in progress is left alone; one that died is replaced', async () => {
    const checking = (minutes: number) => ({
      state: 'PENDING',
      description: 'Checking the merge with main 111111111111',
      createdAt: ago(minutes),
    });
    const running = fakeGitHub({ pulls: [{ status: checking(10) }] });
    await running.laws.reconcile();
    expect(running.started).toEqual([]);
    const lost = fakeGitHub({ pulls: [{ status: checking(RUN_LOST_MINUTES + 1) }] });
    await lost.laws.reconcile();
    expect(lost.started).toEqual(['10']);
  });

  it.each([
    ['cancelled', { result: 'cancelled', verdict: '' }],
    ['a runner failure', { result: 'failure', verdict: '' }],
    ['an unreadable verdict', { verdict: '{"main":"x"' }],
    [
      'a verdict that names something that is no law',
      { verdict: JSON.stringify({ main: M1, failing: ['x'] }) },
    ],
  ])('%s ends in error, and the next push to main renews it', async (_label, extra) => {
    const hub = fakeGitHub({ main: M1 });
    await end(hub, extra);
    expect(hub.posted.map((p) => p.state)).toEqual(['error']);
    const next = fakeGitHub({
      main: M1,
      pulls: [{ status: { ...hub.posted[0], state: 'ERROR', createdAt: ago(1) } }],
    });
    await next.laws.reconcile();
    expect(next.started).toEqual(['10']);
  });

  it('main gained a law during the run: a new run, never a success or a bare pending', async () => {
    const hub = fakeGitHub({ main: M2 });
    await end(hub);
    expect(hub.started).toEqual(['10']);
    expect(hub.posted.map((p) => p.state)).toEqual(['pending']);
  });

  it('main moved without a law during the run: success, naming the main it checked', async () => {
    const hub = fakeGitHub({ main: M2, changed: [{ status: 'added', filename: 'docs/x.md' }] });
    await end(hub);
    expect(hub.posted).toEqual([
      {
        sha: HEAD,
        state: 'success',
        description: `${CONTEXT.replace('current main', 'main')} 111111111111`,
      },
    ]);
  });

  it('a start GitHub refuses becomes an error, not a pending', async () => {
    const hub = fakeGitHub({ dispatchFails: true, pulls: [{ status: passed(M1) }] });
    expect((await hub.laws.reconcile()).unreadable).toBe(1);
    expect(hub.posted.map((p) => p.state)).toEqual(['pending', 'error']);
  });

  it('a replaced or closed head is not reported on, so an old run never overwrites a new one', async () => {
    for (const pull of [{ head: 'b'.repeat(40) }, { state: 'closed' }]) {
      const hub = fakeGitHub({ main: M1, pulls: [pull] });
      await end(hub);
      expect(hub.posted).toEqual([]);
    }
  });

  it('a fork is refused in words and never run', async () => {
    for (const repo of ['fork/r', null]) {
      const hub = fakeGitHub({ pulls: [{ repo }] });
      expect((await hub.laws.decide({ number: '10', head: HEAD })).run).toBe(false);
      await hub.laws.reconcile();
      expect(hub.started).toEqual([]);
      expect(hub.posted.every((p) => p.state === 'failure')).toBe(true);
      expect(hub.posted[0].description).toMatch(/push the branch to this repository/);
    }
  });

  it('a draft waits for its own event and is never started by a push', async () => {
    const hub = fakeGitHub({ pulls: [{ draft: true, status: passed(M1) }] });
    expect((await hub.laws.decide({ number: '10', head: HEAD })).run).toBe(false);
    await hub.laws.reconcile();
    expect(hub.started).toEqual([]);
    expect(hub.posted.map((p) => p.state)).toEqual(['pending', 'pending']);
  });

  it('an opened or pushed pull request runs at once; a hand run needs only the number', async () => {
    for (const head of [HEAD, null]) {
      const hub = fakeGitHub();
      expect(await hub.laws.decide({ number: '10', head })).toEqual({
        run: true,
        number: '10',
        head: HEAD,
        companions: [],
      });
      expect(hub.posted[0].description).toMatch(/^Checking /);
    }
  });

  it('one unreadable pull request does not stop the others', async () => {
    const hub = fakeGitHub({ unreadable: 'b'.repeat(40), pulls: [{ head: 'b'.repeat(40) }, {}] });
    expect(await hub.laws.reconcile()).toMatchObject({ unreadable: 1, renew: 1 });
  });

  it('writes nothing but its status and its own start', async () => {
    const hub = fakeGitHub({
      pulls: [{ status: passed(M1) }, { repo: 'fork/r' }, { draft: true }],
    });
    await hub.laws.reconcile();
    await end(hub);
    expect(hub.other).toEqual([]);
  });
});

describe('2b. pull requests that land together do not make each other stale (2026-12-24)', () => {
  const OTHER = 'b'.repeat(40);
  const SQUASH = 'e'.repeat(40);
  const law = [{ status: 'added', filename: LAW }];
  const beside = {
    ...passed(M1),
    targetUrl: `https://run/1#with=11-${OTHER}`,
  };
  const after = (options: Any = {}) =>
    fakeGitHub({
      commits: [{ sha: SQUASH, files: law }],
      ...options,
      pulls: [
        { status: beside },
        { head: OTHER, state: 'closed', mergedAs: SQUASH, ...options.other },
      ],
    });

  it('a companion landing with its law leaves the verdict standing', async () => {
    const hub = after();
    await hub.laws.reconcile({ head: HEAD });
    expect([hub.started, hub.posted]).toEqual([[], []]);
  });

  it.each([
    [
      'another law landed too',
      {
        commits: [
          { sha: SQUASH, files: law },
          { sha: M2, files: law },
        ],
      },
    ],
    ['the companion changed after the test', { other: { head: 'c'.repeat(40) } }],
    ['the companion did not merge', { other: { mergedAs: null } }],
    ['GitHub did not list every commit', { totalCommits: 260 }],
    [
      'the commit list of files is cut off',
      { commits: [{ sha: M2, files: Array(300).fill({ filename: 'a' }) }] },
    ],
    ['main was rewritten', { compare: 'diverged' }],
  ])('%s: a new run', async (_label, options) => {
    const hub = after(options);
    await hub.laws.reconcile({ head: HEAD });
    expect(hub.started).toEqual(['10']);
  });

  it('a commit without a law beside the companion changes nothing', async () => {
    const hub = after({
      commits: [
        { sha: M2, files: [{ status: 'modified', filename: 'src/App.tsx' }] },
        { sha: SQUASH, files: law },
      ],
    });
    await hub.laws.reconcile({ head: HEAD });
    expect(hub.started).toEqual([]);
  });

  it('offers the ready ones only, never itself, a draft, a fork, an idle or a refused one', async () => {
    const status = passed(M1);
    const heads = 'bcdef0'.split('').map((c) => c.repeat(40));
    const hub = fakeGitHub({
      pulls: [
        { status },
        { head: heads[0], status },
        { head: heads[1], status, draft: true },
        { head: heads[2], status, repo: 'fork/r' },
        { head: heads[3], status, updated: ago(60 * 24 * 5) },
        { head: heads[4], status: { ...status, state: 'FAILURE' } },
        { head: heads[5] },
      ],
    });
    expect((await hub.laws.decide({ number: '10', head: HEAD })).companions).toEqual([
      { number: 11, head: heads[0] },
    ]);
    const waiting = fakeGitHub({ checkRuns: red, pulls: [{ status }, { head: OTHER, status }] });
    expect((await waiting.laws.decide({ number: '10', head: HEAD })).companions).toEqual([]);
  });

  it('claims only what was offered, and only on a pass', async () => {
    const offered = [{ number: 11, head: OTHER }];
    const verdict = (extra: Any = {}) =>
      JSON.stringify({ main: M1, failing: [], companions: offered, ...extra });
    const say = async (extra: Any) => {
      const hub = fakeGitHub({ main: M1 });
      await hub.laws.report({ number: '10', head: HEAD, result: 'success', ...extra });
      return hub.links;
    };
    const companions = JSON.stringify(offered);
    expect(await say({ verdict: verdict(), companions })).toEqual([beside.targetUrl]);
    expect(await say({ verdict: verdict(), companions: '[]' })).toEqual(['https://run/1']);
    expect(await say({ verdict: verdict({ failing: [LAW] }), companions })).toEqual([
      'https://run/1',
    ]);
  });

  it('reads a companion list strictly', () => {
    expect(readCompanions(beside.targetUrl)).toEqual([{ number: 11, head: OTHER }]);
    for (const bad of [null, '', 'https://run/1', `x#with=11-${OTHER},12`, `x#with=0-${OTHER}`])
      expect(readCompanions(bad)).toEqual([]);
    expect(cleanCompanions('[')).toEqual([]);
    expect(
      cleanCompanions([
        { number: '1', head: OTHER },
        { number: 1, head: '$(x)' },
      ])
    ).toEqual([]);
    expect(cleanCompanions(Array(40).fill({ number: 1, head: OTHER }))).toHaveLength(
      MAX_COMPANIONS
    );
  });
});

describe('3. a refusal names the law, main and the fix', () => {
  const failing = { main: M1, conflict: false, failing: [LAW], mainFails: [], headFails: [] };

  it('one line on the status, the commands in the run', async () => {
    const hub = fakeGitHub({ main: M1 });
    await hub.laws.report({ number: '10', head: HEAD, result: 'success', verdict: failing });
    expect(hub.posted).toEqual([
      {
        sha: HEAD,
        state: 'failure',
        description:
          'a-table-has-a-fit.law.test.ts from c0ffee000 fails with main 111111111111; merge main, fix, push',
      },
    ]);
  });

  it('keeps main and the fix when the law name is long', () => {
    const law = `tests/${'very-'.repeat(40)}long.law.test.ts`;
    const { description } = finalStatus({
      verdict: { ...failing, failing: [law, LAW] },
      landedIn: 'c'.repeat(40),
    });
    expect(description.length).toBeLessThanOrEqual(140);
    expect(description).toMatch(/\(\+1\) from c{9} fails with main 1{12}; merge main, fix, push$/);
  });

  it('a refusal stands until a law lands, then it is asked again', async () => {
    const status = { ...finalStatus({ verdict: failing }), state: 'FAILURE', createdAt: ago(5) };
    const same = fakeGitHub({ changed: [], pulls: [{ status }] });
    await same.laws.reconcile();
    expect(same.started).toEqual([]);
    const law = fakeGitHub({ pulls: [{ status }] });
    await law.laws.reconcile();
    expect(law.started).toEqual(['10']);
  });

  it('a law main itself fails does not block, and is asked again as soon as main moves', async () => {
    const mainRed = finalStatus({ verdict: { ...failing, failing: [], mainFails: [LAW] } });
    expect(mainRed.state).toBe('success');
    const hub = fakeGitHub({
      changed: [],
      pulls: [{ status: { ...mainRed, state: 'SUCCESS', createdAt: ago(5) } }],
    });
    await hub.laws.reconcile();
    expect(hub.started).toEqual(['10']);
  });

  it('a verdict from the job that ran pull request code is only read as law names', () => {
    expect(cleanVerdict({ main: M1, failing: [], mainFails: ['$(x).law.test.ts', LAW] })).toEqual({
      main: M1,
      conflict: false,
      failing: [],
      mainFails: [LAW],
      headFails: [],
      companions: [],
    });
    for (const bad of [
      null,
      '',
      '[]',
      { failing: [] },
      { main: M1 },
      { main: M1, failing: ['`x`'] },
    ])
      expect(cleanVerdict(bad)).toBeNull();
  });
});

describe('the merge and the run, on a real repository', () => {
  let dir = '';
  const work = () => join(dir, 'work');
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
      cwd: work(),
      encoding: 'utf8',
    }).trim();
  const write = (path: string, text: string) => {
    mkdirSync(join(work(), path, '..'), { recursive: true });
    writeFileSync(join(work(), path), text);
  };
  const commit = (files: Record<string, string>) => {
    for (const [path, text] of Object.entries(files)) write(path, text);
    git('add', '-A');
    git('commit', '-qm', 'x');
    return git('rev-parse', 'HEAD');
  };
  const verdictOf = (head: string, companions: Any[] = []) => {
    const env = {
      ...process.env,
      HEAD_SHA: head,
      COMPANIONS: JSON.stringify(companions),
      LAWS_FILE: join(dir, 'laws.json'),
      GITHUB_OUTPUT: join(dir, 'output'),
      GH_TOKEN: 'a-token',
      ACTIONS_RUNTIME_TOKEN: 'another',
    };
    const call = (mode: string, extra = {}) => {
      writeFileSync(env.GITHUB_OUTPUT, '');
      const run = spawnSync(process.execPath, [SCRIPT, mode], {
        cwd: work(),
        env: { ...env, ...extra },
        encoding: 'utf8',
      });
      expect(run.status, run.stdout + run.stderr).toBe(0);
      return Object.fromEntries(
        readFileSync(env.GITHUB_OUTPUT, 'utf8')
          .trim()
          .split('\n')
          .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)])
      );
    };
    const merged = call('merge');
    return JSON.parse(merged.verdict ?? call('run', { MAIN_SHA: merged.main }).verdict);
  };

  let base = '';
  let main = '';
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'laws-verdict-'));
    execFileSync('git', ['init', '-q', '--bare', join(dir, 'origin.git')]);
    execFileSync('git', ['init', '-q', '-b', 'main', work()]);
    git('remote', 'add', 'origin', join(dir, 'origin.git'));
    // A stand-in vitest: a law file holds "<path> lacks <word>"; it fails when the
    // file has the word. It also records what a test could read from its environment.
    write('.git/info/exclude', 'node_modules\n');
    write(
      'node_modules/.bin/vitest',
      `#!${process.execPath}
const fs = process.getBuiltinModule('node:fs'), path = process.getBuiltinModule('node:path');
fs.writeFileSync(${JSON.stringify(join(dir, 'seen'))}, Object.keys(process.env).join('\\n'));
const out = process.argv.find((a) => a.startsWith('--outputFile')).split('=')[1];
const testResults = process.argv.filter((a) => /law\\.test/.test(a)).map((law) => {
  const [file, , word] = fs.readFileSync(law, 'utf8').split(' ');
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  return { name: path.resolve(law), status: text.includes(word) ? 'failed' : 'passed' };
});
fs.writeFileSync(out, JSON.stringify({ testResults }));
process.exit(testResults.some((t) => t.status === 'failed') ? 1 : 0);
`
    );
    chmodSync(join(work(), 'node_modules/.bin/vitest'), 0o755);
    base = commit({ 'table.txt': 'one', 'other.txt': 'broken' });
    main = commit({
      [LAW]: 'table.txt lacks unfitted',
      'tests/main-is-red.law.test.ts': 'other.txt lacks broken',
    });
    git('push', '-q', 'origin', 'main');
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const pull = (files: Record<string, string>, branch = 'pr') => {
    git('checkout', '-q', '-f', '--detach', base);
    const head = commit(files);
    git('push', '-q', '-f', 'origin', `${head}:refs/heads/${branch}`);
    return head;
  };

  it('tests the pull requests that wait beside it together, and names them', () => {
    const law = 'tests/a-hand-is-released.law.test.ts';
    const other = pull({ [law]: 'engine.txt lacks killed' }, 'other');
    const beside = [{ number: 7, head: other }];
    const mine = pull({ 'mine.txt': 'fine' });
    expect(verdictOf(mine, beside)).toMatchObject({ failing: [], companions: beside });
  });

  it('a group that fails does not refuse a pull request that passes alone, and names nobody', () => {
    // #14226 beside #14228 on 2026-12-24: green alone, red together.
    const law = 'tests/a-hand-is-released.law.test.ts';
    const other = pull({ [law]: 'engine.txt lacks killed' }, 'other');
    const mine = pull({ 'engine.txt': 'killed' });
    expect(verdictOf(mine, [{ number: 7, head: other }])).toMatchObject({
      failing: [],
      companions: [],
    });
    // ...and once the other is on main, the merge is refused by name.
    git('checkout', '-q', '-f', '--detach', main);
    git('merge', '-q', '--no-edit', other);
    const moved = git('rev-parse', 'HEAD');
    git('push', '-q', 'origin', `${moved}:refs/heads/main`);
    try {
      expect(verdictOf(mine)).toMatchObject({ main: moved, failing: [law] });
    } finally {
      git('push', '-q', '-f', 'origin', `${main}:refs/heads/main`);
    }
  });

  it('leaves out a companion that conflicts, changes packages or is gone, and keeps the rest', () => {
    const good = { number: 9, head: pull({ 'good.txt': 'x' }, 'good') };
    const clash = { number: 7, head: pull({ 'mine.txt': 'theirs' }, 'clash') };
    const packages = { number: 8, head: pull({ 'package.json': '{}' }, 'packages') };
    const gone = { number: 6, head: 'd'.repeat(40) };
    const mine = pull({ 'mine.txt': 'ours' });
    expect(verdictOf(mine, [gone, clash, packages, good]).companions).toEqual([good]);
  });

  it('refuses the #13875 case: a table the law that landed after its checks refuses', () => {
    expect(verdictOf(pull({ 'table.txt': 'unfitted' }))).toEqual({
      main,
      conflict: false,
      failing: [LAW],
      mainFails: ['tests/main-is-red.law.test.ts'],
      headFails: [],
      companions: [],
    });
  });

  it('passes a clean head, and leaves a law that fails without main to ci.yml', () => {
    const own = 'tests/own.law.test.ts';
    expect(verdictOf(pull({ [own]: 'mine.txt lacks bad', 'mine.txt': 'bad' }))).toMatchObject({
      failing: [],
      headFails: [own],
    });
  });

  it('reports a conflict', () => {
    expect(verdictOf(pull({ [LAW]: 'something else' }))).toMatchObject({ main, conflict: true });
  });

  it('gives the tests no token and none of the files that steer a job', () => {
    const seen = readFileSync(join(dir, 'seen'), 'utf8').split('\n');
    expect(seen).toContain('PATH');
    expect(seen).not.toContain('GH_TOKEN');
    expect(seen).not.toContain('ACTIONS_RUNTIME_TOKEN');
    expect(seen).not.toContain('GITHUB_OUTPUT');
    expect(testEnvironment({ GITHUB_TOKEN: 'x', GITHUB_ENV: 'x', X_SECRET: 'x', CI: '1' })).toEqual(
      {
        CI: '1',
      }
    );
  });
});

describe('3b. the merge never asks GitHub for a file (2026-12-23)', () => {
  // #14036 and #14107: "git merge ended 128: upload-pack: not our ref ... could
  // not fetch ... from promisor remote". Git 2.56.1 fails this very history by
  // itself; an older git only shows it because this origin refuses any fetch
  // that `git merge` starts, as GitHub refused the merge's own new file.
  const lines = Array.from({ length: 20 }, (_, i) => `line ${i}`).join('\n');
  const text = (n: number, top: string, end: string) => `${top} ${n}\n${lines}\n${end}\n`;
  const blob = (s: string) =>
    createHash('sha1')
      .update(`blob ${Buffer.byteLength(s)}\0${s}`)
      .digest('hex');
  // The merged file's hash shares its first byte with a file git looked up before.
  const history = () => {
    for (let n = 0; ; n++) {
      const [base, theirs] = [text(n, 'top', 'end'), text(n, 'top', 'END')];
      const merged = text(n, 'TOP', 'END');
      if ([base, theirs].some((s) => blob(s).slice(0, 2) === blob(merged).slice(0, 2)))
        return { base, theirs, merged, ours: text(n, 'TOP', 'end') };
    }
  };

  it('merges a checkout without file contents, with every fetch done beforehand', () => {
    const dir = mkdtempSync(join(tmpdir(), 'laws-fetch-'));
    try {
      const [origin, work, clone] = ['origin.git', 'work', 'clone'].map((d) => join(dir, d));
      const who = { NAME: 'test', EMAIL: 'test@example.invalid' };
      const env = {
        ...process.env,
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_AUTHOR_NAME: who.NAME,
        GIT_AUTHOR_EMAIL: who.EMAIL,
        GIT_COMMITTER_NAME: who.NAME,
        GIT_COMMITTER_EMAIL: who.EMAIL,
      };
      const git = (cwd: string, ...args: string[]) =>
        execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
      const commit = (files: Record<string, string>) => {
        for (const [name, body] of Object.entries(files)) writeFileSync(join(work, name), body);
        git(work, 'add', '-A');
        git(work, 'commit', '-q', '-m', 'x');
        return git(work, 'rev-parse', 'HEAD');
      };
      const file = history();
      git(dir, 'init', '-q', '--bare', '-b', 'main', origin);
      git(origin, 'config', 'uploadpack.allowFilter', 'true');
      git(origin, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
      git(dir, 'init', '-q', '-b', 'main', work);
      git(work, 'remote', 'add', 'origin', origin);
      const base = commit({ 'f.txt': file.base });
      const main = commit({ 'f.txt': file.ours });
      git(work, 'push', '-q', 'origin', 'main');
      git(work, 'checkout', '-q', '--detach', base);
      const head = commit({ 'f.txt': file.theirs, 'new.txt': 'only the head has this\n' });
      git(work, 'push', '-q', 'origin', `${head}:refs/heads/pr`);
      git(dir, 'clone', '-q', '--filter=blob:none', pathToFileURL(origin).href, clone);
      const pack = join(dir, 'upload-pack');
      writeFileSync(
        pack,
        '#!/bin/sh\ncase "$GIT_REFLOG_ACTION" in merge*) echo "not our ref" >&2; exit 1;; esac\n' +
          'exec git-upload-pack "$@"\n'
      );
      chmodSync(pack, 0o755);
      git(clone, 'config', 'remote.origin.uploadpack', pack);
      const run = spawnSync(process.execPath, [SCRIPT, 'merge'], {
        cwd: clone,
        env: { ...env, HEAD_SHA: head, LAWS_FILE: join(dir, 'laws.json'), GITHUB_OUTPUT: '' },
        encoding: 'utf8',
      });
      expect(run.stdout).toContain(`main=${main}`);
      expect(run.status).toBe(0);
      expect(readFileSync(join(clone, 'f.txt'), 'utf8')).toBe(file.merged);
      expect(readFileSync(join(clone, 'new.txt'), 'utf8')).toContain('only the head');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('asks again when a fetch fails, and never goes on with a file missing', () => {
    const calls: string[] = [];
    const answers = (lists: string[], fails = 0) => {
      let failures = fails;
      return (args: string[], opts: Any = {}) => {
        if (args[0] === 'rev-list') return lists.length > 1 ? lists.shift()! : lists[0]!;
        calls.push(opts.input);
        if (failures-- > 0) throw new Error('HTTP 502');
        return '';
      };
    };
    const oid = 'c'.repeat(40);
    fetchContents([M1], { run: answers([`${M1}\n?${oid}`, `${M1}\n?${oid}`, M1], 1) });
    expect(calls).toEqual([`${oid}\n`, `${oid}\n`]);
    expect(() => fetchContents([M1], { run: answers([`?${oid}`]) })).toThrow(oid);
    expect(() => fetchContents([M1], { run: answers([`?${oid}`], 9) })).toThrow('HTTP 502');
  });
});

describe('4. the workflow', () => {
  const source = readFileSync(join(WORKFLOWS, 'laws-on-current-main.yml'), 'utf8');
  const wf = parse(source);
  const { decide, check, report, reconcile } = wf.jobs;
  const checkout = (job: Any) =>
    job.steps.find((s: Any) => /^actions\/checkout@/.test(s.uses ?? ''));

  it('the only job that runs pull request code can read the repository and nothing else', () => {
    expect(wf.permissions).toEqual({});
    expect(check.permissions).toEqual({ contents: 'read' });
    expect(JSON.stringify(check)).not.toMatch(/github\.token|secrets\.|GH_TOKEN|GITHUB_TOKEN/);
    expect(check.if).toContain(
      'github.event.pull_request.head.repo.full_name == github.repository'
    );
    // Main's script, copied before the merge can replace it.
    const runs = check.steps.map((s: Any) => s.run ?? '').join('\n');
    expect(runs).toMatch(/cp scripts\/ci\/laws-on-current-main\.mjs "\$RUNNER_TEMP\/laws\.mjs"/);
    expect(runs).not.toMatch(/node scripts\//);
  });

  it('every job checks out the default branch and leaves no credential behind', () => {
    for (const job of Object.values(wf.jobs) as Any[]) {
      expect(checkout(job).with.ref).toBe('${{ github.event.repository.default_branch }}');
      expect(checkout(job).with['persist-credentials']).toBe(false);
    }
  });

  it('the jobs that hold a token run main’s script and nothing else', () => {
    for (const job of [decide, report, reconcile])
      for (const step of job.steps.filter((s: Any) => s.run))
        expect(step.run).toMatch(
          /^node scripts\/ci\/laws-on-current-main\.mjs (decide|report|reconcile)$/
        );
    expect(source).not.toMatch(/secrets\./);
  });

  it('saves the package cache only for main’s own package files, before any law runs', () => {
    const names = check.steps.map((s: Any) => s.name);
    const save = check.steps.find((s: Any) => /^actions\/cache\/save@/.test(s.uses ?? ''));
    expect(save.if).toContain("steps.merge.outputs.packages_are_mains == 'true'");
    expect(names.indexOf(save.name)).toBeLessThan(names.indexOf('Run the laws'));
    expect(check.steps.some((s: Any) => /^actions\/cache@/.test(s.uses ?? ''))).toBe(false);
  });

  it('reports however the check ended', () => {
    expect(report.if).toMatch(/^always\(\) && needs\.decide\.outputs\.run == 'true'$/);
    expect(report.needs).toEqual(['decide', 'check']);
  });

  it('is started by events, never by a timer, and one run per pull request', () => {
    expect(Object.keys(wf.on).sort()).toEqual([
      'pull_request_target',
      'push',
      'workflow_dispatch',
      'workflow_run',
    ]);
    expect(wf.on.push).toEqual({ branches: ['main'] });
    expect(wf.on.workflow_dispatch.inputs.pr.required).toBe(false);
    expect(wf.concurrency.group).toMatch(/^laws-on-current-main-/);
    expect(wf.concurrency['cancel-in-progress']).toBe(
      "${{ (github.event_name == 'pull_request_target' && github.event.action != 'auto_merge_enabled') || github.event_name == 'push' }}"
    );
    // It must not listen to itself: that is the loop.
    expect(wf.on.workflow_run.workflows).not.toContain(wf.name);
  });

  it('hears every workflow that produces a required check', () => {
    const produces = [
      'TypeScript Check',
      'Client Unit Tests (vitest)',
      'Server Engine (typecheck + tests)',
      'Production Build',
      'CSS Beat E2E (multi-table + animations)',
      'Weekly refusal receipt cover',
      "Window migrations install against production's schema",
      "Production's DDL guards pass before merge",
      'Promo play-through lock ledger and fee meter',
      'Incident class proofs',
      "Ordinary migrations apply, probe and prove on production's schema",
    ];
    const heard = new Set(wf.on.workflow_run.workflows);
    const all = readdirSync(WORKFLOWS)
      .filter((f) => /\.ya?ml$/.test(f))
      .map((f) => parse(readFileSync(join(WORKFLOWS, f), 'utf8')));
    for (const name of produces) {
      const from = all.filter((w) =>
        Object.values(w?.jobs ?? {}).some((j: any) => checkName(j.name ?? '') === name)
      );
      expect(
        from.map((w) => heard.has(w.name)),
        name
      ).toEqual([true]);
    }
    expect(heard.has('Trusted Money Trigger Recovery')).toBe(true);
    for (const name of heard)
      expect(
        all.some((w) => w?.name === name),
        String(name)
      ).toBe(true);
  });

  it('no job anywhere carries the status name: GitHub would then require both', () => {
    for (const file of readdirSync(WORKFLOWS).filter((f) => /\.ya?ml$/.test(f)))
      for (const job of Object.values(
        parse(readFileSync(join(WORKFLOWS, file), 'utf8'))?.jobs ?? {}
      ) as Any[])
        expect(job.name, file).not.toBe(CONTEXT);
  });
});
