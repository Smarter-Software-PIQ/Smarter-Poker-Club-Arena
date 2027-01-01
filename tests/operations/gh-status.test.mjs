import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  classifyAndSortRedChecks,
  describe as describePr,
  readFailures,
  readRollup,
  run,
  sharedFailures,
  store,
} from '../../scripts/gh-status.mjs';
import * as status from '../../scripts/gh-status.mjs';

function makeNode(number, counts) {
  return {
    number,
    title: `PR ${number}`,
    state: 'OPEN',
    isDraft: false,
    mergeable: 'MERGEABLE',
    headRefName: 'feat/test',
    headRefOid: 'a'.repeat(40),
    updatedAt: '2026-12-27T00:00:00Z',
    autoMergeRequest: null,
    mergeCommit: null,
    commits: {
      nodes: [
        {
          commit: {
            statusCheckRollup: {
              contexts: {
                totalCount: Object.values(counts).reduce((a, b) => a + b, 0),
                checkRunCountsByState: Object.entries(counts).map(([state, count]) => ({
                  state,
                  count,
                })),
                statusContextCountsByState: [],
              },
            },
          },
        },
      ],
    },
  };
}

test('readRollup and describe split FAILED from CANCELLED cascade counts', () => {
  const pr = readRollup(makeNode(15000, { FAILURE: 1, TIMED_OUT: 1, CANCELLED: 12, SUCCESS: 30 }));
  assert.equal(pr.failed, 2);
  assert.equal(pr.cancelled, 12);
  assert.equal(pr.red, 14);
  assert.match(describePr(pr), /2 FAILED \(12 cancelled\), 0 running, 30 passed/);
});

test('classifyAndSortRedChecks orders true FAILED first by earliest completedAt, then CANCELLED', () => {
  const sorted = classifyAndSortRedChecks([
    {
      name: 'shard-3',
      conclusion: 'CANCELLED',
      completedAt: '2026-12-27T01:00:05Z',
      detailsUrl: 'u3',
    },
    {
      name: 'shard-2',
      conclusion: 'FAILURE',
      completedAt: '2026-12-27T01:00:10Z',
      detailsUrl: 'u2',
    },
    {
      name: 'shard-1',
      conclusion: 'TIMED_OUT',
      completedAt: '2026-12-27T01:00:02Z',
      detailsUrl: 'u1',
    },
    {
      name: 'shard-4',
      conclusion: 'SUCCESS',
      completedAt: '2026-12-27T01:00:01Z',
      detailsUrl: 'u4',
    },
    {
      name: 'shard-5',
      conclusion: 'CANCELLED',
      completedAt: '2026-12-27T01:00:03Z',
      detailsUrl: 'u5',
    },
  ]);

  assert.deepEqual(
    sorted.map((c) => [c.kind, c.name]),
    [
      ['FAILED', 'shard-1'],
      ['FAILED', 'shard-2'],
      ['CANCELLED', 'shard-5'],
      ['CANCELLED', 'shard-3'],
    ]
  );
});

test('run --failing prints root-cause FAILED job on line 1 before CANCELLED cascade jobs', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gh-status-split-'));
  try {
    const said = [];
    const api = {
      openPrs: async () => ({
        rateLimit: { cost: 1, remaining: 4999 },
        repository: {
          pullRequests: {
            nodes: [makeNode(15001, { FAILURE: 1, CANCELLED: 2, SUCCESS: 10 })],
            pageInfo: { hasNextPage: false },
          },
        },
      }),
      lastRun: async () => ({
        status: 'completed',
        conclusion: 'success',
        head_sha: 'b'.repeat(40),
        id: 1,
      }),
      live: async () => 'c'.repeat(40),
      checks: async () => ({
        repository: {
          pullRequest: {
            commits: {
              nodes: [
                {
                  commit: {
                    statusCheckRollup: {
                      contexts: {
                        pageInfo: { hasNextPage: false },
                        nodes: [
                          {
                            name: 'cascade-a',
                            conclusion: 'CANCELLED',
                            completedAt: '2026-12-27T01:00:04Z',
                            detailsUrl: 'url-a',
                          },
                          {
                            name: 'root-cause-shard',
                            conclusion: 'FAILURE',
                            completedAt: '2026-12-27T01:00:01Z',
                            detailsUrl: 'url-root',
                          },
                          {
                            name: 'cascade-b',
                            conclusion: 'CANCELLED',
                            completedAt: '2026-12-27T01:00:05Z',
                            detailsUrl: 'url-b',
                          },
                        ],
                      },
                    },
                  },
                },
              ],
            },
          },
        },
      }),
    };
    const code = await run(['pr', '15001', '--failing'], {
      cache: store(dir),
      api,
      now: () => Date.parse('2026-12-27T01:05:00Z'),
      say: (line) => said.push(line),
    });
    assert.equal(code, 1);
    const checkLines = said.filter((l) => l.startsWith('    '));
    assert.equal(checkLines.length, 3);
    assert.match(checkLines[0], /^    FAILED\s+root-cause-shard\s+url-root$/);
    assert.match(checkLines[1], /^    CANCELLED\s+cascade-a\s+url-a$/);
    assert.match(checkLines[2], /^    CANCELLED\s+cascade-b\s+url-b$/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('one test failing on three pull requests is named as shared, to its authors and to everybody', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gh-status-shared-'));
  try {
    const nodes = [1, 2, 3, 4].map((n) => ({
      ...makeNode(n, n === 4 ? { SUCCESS: 9 } : { FAILURE: 2, SUCCESS: 7 }),
      headRefOid: String(n).repeat(40),
    }));
    const asked = [];
    const clock = 'tests/components/club-data-rake-refresh.test.tsx';
    const api = {
      openPrs: async () => ({
        rateLimit: { cost: 1, remaining: 4000 },
        repository: { pullRequests: { pageInfo: { hasNextPage: false }, nodes } },
      }),
      lastRun: async () => null,
      live: async () => 'f'.repeat(40),
      failedTests: (sha) => {
        asked.push(sha[0]);
        const tests = ['.github', clock, sha[0] === '1' ? 'tests/only-mine.test.ts' : '.github'];
        return { at: Date.parse('2026-12-27T00:10:00Z'), tests };
      },
    };
    let time = Date.parse('2026-12-27T00:30:00Z');
    const say = [];
    const ask = (argv) =>
      run(argv, { cache: store(dir), api, now: () => time, say: (line) => say.push(line) });
    assert.equal(await ask([]), 0);
    assert.match(
      say.join('\n'),
      /SHARED FAILURE: tests\/components\/club-data-rake-refresh\.test\.tsx failed on 3 pull requests \(#1, #2, #3\)/
    );
    say.length = 0;
    assert.equal(await ask(['pr', '1']), 1);
    assert.equal(say.filter((line) => line.includes('SHARED FAILURE')).length, 1);
    assert.doesNotMatch(say.join('\n'), /only-mine/);
    say.length = 0;
    assert.equal(await ask(['pr', '4']), 0);
    assert.doesNotMatch(say.join('\n'), /SHARED FAILURE/);
    // The next refresh reads no head again.
    time += 200_000;
    await ask([]);
    assert.deepEqual(asked.sort(), ['1', '2', '3']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('two pull requests, an old failure or a check with no test are not a shared failure', () => {
  const now = () => 10 * 3_600_000;
  const at = now() - 1000;
  const seen = (pr, tests, when = at) => ({ pr, at: when, tests });
  assert.deepEqual(sharedFailures({ a: seen(1, ['t']), b: seen(2, ['t']) }, now), []);
  assert.deepEqual(
    sharedFailures({ a: seen(1, ['t']), b: seen(1, ['t']), c: seen(1, ['t']) }, now),
    []
  );
  assert.deepEqual(
    sharedFailures({ a: seen(1, ['t']), b: seen(2, ['t']), c: seen(3, ['t'], 0) }, now),
    []
  );
  const touched = new Date(now() - 5000).toISOString();
  const prs = { 7: { number: 7, failed: 1, head: 'x', updated: touched } };
  const read = { failedTests: () => ({ at, tests: ['.github', undefined] }) };
  assert.deepEqual(readFailures(prs, {}, read, now).x, { pr: 7, at, tests: [] });
  // A failure keeps its own time, and a pull request left alone since is not read.
  const stale = { 8: { ...prs[7], number: 8, head: 'y', updated: new Date(0).toISOString() } };
  assert.deepEqual(readFailures(stale, {}, read, now), {});
  // One that cannot be read is left for the next refresh.
  const broken = {
    failedTests: () => {
      throw new Error('rate limited');
    },
  };
  assert.deepEqual(readFailures(prs, {}, broken, now), {});
});

test('classifyAndSortRedChecks hides superseded cancelled Laws jobs once the Laws verdict is SUCCESS', () => {
  const nodes = [
    {
      name: 'Say the laws check has started',
      conclusion: 'CANCELLED',
      completedAt: '2026-12-27T08:00:01Z',
      detailsUrl: 'u1',
    },
    {
      name: 'Run the laws on the merge',
      conclusion: 'CANCELLED',
      completedAt: '2026-12-27T08:00:02Z',
      detailsUrl: 'u2',
    },
    {
      name: 'Post the laws verdict',
      conclusion: 'CANCELLED',
      completedAt: '2026-12-27T08:00:03Z',
      detailsUrl: 'u3',
    },
    { context: 'Migration merge window', state: 'FAILURE', targetUrl: 'u-win' },
    { context: 'Laws pass on the merge with current main', state: 'SUCCESS', targetUrl: 'u-ok' },
  ];
  assert.deepEqual(
    classifyAndSortRedChecks(nodes).map((c) => [c.kind, c.name]),
    [['FAILED', 'Migration merge window']]
  );
  // Without a passing Laws verdict, those cancelled jobs remain visible.
  const withoutSuccess = nodes.slice(0, -1);
  assert.equal(classifyAndSortRedChecks(withoutSuccess).length, 4);
});

// Three commits of 2027-01-01 as GitHub returned them: every red check, every draft notice and
// one check of every other run (annotations cut at 90 characters).
const RECORDED = JSON.parse(
  readFileSync(
    new URL('../fixtures/draft-and-complete-run-2027-01-01.json', import.meta.url),
    'utf8'
  )
);
const runOf = (nodes, name, kind) =>
  classifyAndSortRedChecks(nodes).find((check) => check.name === name && check.kind === kind);
const fromRun = (sha, id) =>
  RECORDED[sha].filter((check) => check.checkSuite.workflowRun?.databaseId === id);

test('the draft run is known by what it reported, not by which run came first', () => {
  // #15696: 53162105053 was the complete run, with the earlier id; 53162105340 was the draft's.
  const of = (id) => {
    const [{ checkSuite }] = fromRun('dc5b489a49', id);
    return status.readRuns(RECORDED.dc5b489a49).get(checkSuite.databaseId);
  };
  assert.deepEqual([of(53162105340).was, of(53162105340).decides], ['draft', false]);
  assert.deepEqual([of(53162105053).was, of(53162105053).decides], ['cancelled', true]);
  const red = classifyAndSortRedChecks(RECORDED.dc5b489a49);
  // The complete run was cancelled by hand: nothing on this commit failed, and nothing passed it.
  assert.equal(red.filter((check) => check.kind === 'FAILED').length, 0);
  assert.ok(red.some((check) => check.kind === 'CANCELLED'));
  assert.deepEqual(
    classifyAndSortRedChecks([...RECORDED.dc5b489a49].reverse()).map((c) => c.kind),
    red.map((c) => c.kind)
  );
});

test('a real failure stays a failure beside a draft run, and in a run that ended itself', () => {
  const compile = 'TypeScript compilation and repository checks';
  assert.ok(runOf(RECORDED['7b394d285c'], compile, 'FAILED'));
  assert.ok(runOf(RECORDED['7b394d285c'], compile, 'LEFTOVER'));
  assert.ok(runOf(RECORDED['7b394d285c'], 'Client Unit Tests (vitest)', 'CANCELLED'));
  assert.equal(runOf(RECORDED['7b394d285c'], 'Client Unit Tests (vitest)', 'FAILED'), undefined);
  assert.deepEqual(
    classifyAndSortRedChecks(RECORDED.e096ca9e3a)
      .filter((check) => check.kind === 'FAILED')
      .map((check) => check.name),
    ['Client Unit Tests shard 3']
  );
});

test('a draft with no complete run is not tested yet, and its own failures are failures', () => {
  const red = classifyAndSortRedChecks(fromRun('7b394d285c', 53164426656));
  const names = (kind) => red.filter((check) => check.kind === kind).map((check) => check.name);
  assert.deepEqual(names('FAILED').sort(), [
    'TypeScript compilation and repository checks',
    'What this run verified',
  ]);
  assert.ok(names('UNTESTED').includes('Client Unit Tests (vitest)'));
  assert.deepEqual(names('LEFTOVER'), []);
});

const HEADERS = (resource, reset) =>
  `HTTP/2.0 403 Forbidden\r\nX-Ratelimit-Limit: 5000\r\nX-Ratelimit-Remaining: 0\r\nX-Ratelimit-Reset: ${reset}\r\nX-Ratelimit-Resource: ${resource}\r\n\r\n{"message":"API rate limit exceeded"}`;

test('a refusal says which allowance is used up and when it returns', () => {
  // The refusal of 10:42 AM on 2027-01-01: back at 10:52.
  const spent = status.allowanceSpent(HEADERS('core', 1798822351));
  assert.deepEqual(spent, { resource: 'core', until: 1798822351000 });
  assert.equal(status.centralTime(spent.until), '10:52 AM');
  assert.equal(
    status.allowanceSpent('HTTP/2.0 403 Forbidden\r\nRetry-After: 60\r\n\r\n{}', () => 1000).until,
    61_000
  );
  // A token without the scope is a 403 too, and not this.
  assert.equal(
    status.allowanceSpent('HTTP/2.0 403 Forbidden\r\nX-Ratelimit-Remaining: 4000\r\n\r\n{}'),
    null
  );
  assert.equal(status.allowanceSpent(''), null);
});

/** A cache, a clock, and a GitHub whose allowances can be used up. */
function desk(nodes) {
  const dir = mkdtempSync(join(tmpdir(), 'gh-status-spent-'));
  const until = Date.parse('2027-01-01T16:52:00Z');
  const at = { now: Date.parse('2027-01-01T16:20:00Z'), out: new Set(), asked: [], checks: [] };
  const refuse = (resource) => {
    at.asked.push(resource);
    if (at.out.has(resource))
      throw Object.assign(new Error('API rate limit exceeded'), { spent: { resource, until } });
  };
  const api = {
    openPrs: async () => {
      refuse('graphql');
      return {
        rateLimit: { cost: 1, remaining: 4000 },
        repository: { pullRequests: { nodes, pageInfo: { hasNextPage: false } } },
      };
    },
    lastRun: async () => {
      refuse('core');
      return { status: 'completed', conclusion: 'success', head_sha: 'b'.repeat(40), id: 1 };
    },
    live: async () => 'c'.repeat(40),
    checks: async () => {
      at.asked.push('checks');
      return {
        repository: {
          pullRequest: {
            commits: {
              nodes: [
                {
                  commit: {
                    statusCheckRollup: {
                      contexts: { pageInfo: { hasNextPage: false }, nodes: at.checks },
                    },
                  },
                },
              ],
            },
          },
        },
      };
    },
  };
  const ask = async (...argv) => {
    const said = [];
    const code = await run(argv, {
      cache: store(dir),
      api,
      now: () => at.now,
      pause: async () => {},
      say: (line) => said.push(line),
    });
    return { code, said: said.join('\n') };
  };
  return { at, ask, end: () => rmSync(dir, { recursive: true, force: true }) };
}

test('with REST used up pull requests are still current, and nobody asks REST again before it returns', async () => {
  const { at, ask, end } = desk([makeNode(1, { SUCCESS: 9 })]);
  try {
    at.out.add('core');
    const first = await ask('pr', '1');
    assert.equal(first.code, 0);
    assert.match(first.said, /all 9 passed/);
    assert.match(first.said, /used up \(REST.*returns at 10:52 AM Central/);
    assert.match((await ask()).said, /Main's runs could not be read/);
    at.now += 4 * 60_000;
    await ask('pr', '1');
    assert.equal(at.asked.filter((what) => what === 'core').length, 1);
    at.now = Date.parse('2027-01-01T16:53:00Z');
    at.out.clear();
    const after = await ask();
    assert.match(after.said, /CI on main: success/);
    assert.doesNotMatch(after.said, /used up/);
  } finally {
    end();
  }
});

test('with GraphQL used up the last reading is printed with its age, and nobody asks before it returns', async () => {
  const { at, ask, end } = desk([makeNode(1, { SUCCESS: 9 })]);
  try {
    await ask('pr', '1');
    at.out.add('graphql');
    at.now += 4 * 60_000;
    for (let i = 0; i < 20; i += 1) {
      const told = await ask('pr', '1');
      assert.equal(told.code, 3);
      assert.match(told.said, /^Read 240 s ago\. COULD NOT REFRESH: .*GraphQL.*10:52 AM Central/);
      assert.match(told.said, /#1 .*all 9 passed/);
    }
    assert.equal(at.asked.filter((what) => what === 'graphql').length, 2);
  } finally {
    end();
  }
});

test('red left by a draft run is not the verdict, and telling it apart is read once for everybody', async () => {
  const complete = {
    name: 'What changed',
    conclusion: 'SUCCESS',
    checkSuite: { databaseId: 2, conclusion: null, workflowRun: { workflow: { name: 'CI' } } },
  };
  const left = {
    name: 'TypeScript Check',
    conclusion: 'FAILURE',
    annotations: { nodes: [{ title: 'DRAFT: NOT TESTED YET', message: '' }] },
    checkSuite: { databaseId: 1, conclusion: 'FAILURE', workflowRun: { workflow: { name: 'CI' } } },
  };
  const { at, ask, end } = desk([makeNode(1, { FAILURE: 1, SUCCESS: 9 })]);
  try {
    at.checks = [left, complete];
    for (let i = 0; i < 5; i += 1) {
      const told = await ask('pr', '1');
      assert.equal(told.code, 0);
      assert.match(told.said, /9 passed \(1 more left in red by a draft or cancelled run/);
    }
    assert.equal(at.asked.filter((what) => what === 'checks').length, 1);
    // The same red with no complete run on the commit is not a pass.
    at.now += 4 * 60_000;
    at.checks = [left];
    const draft = await ask('pr', '1');
    assert.equal(draft.code, 1);
    assert.match(draft.said, /1 NOT TESTED YET \(draft run\)/);
  } finally {
    end();
  }
});
