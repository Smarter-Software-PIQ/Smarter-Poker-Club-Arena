import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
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
    { name: 'shard-3', conclusion: 'CANCELLED', completedAt: '2026-12-27T01:00:05Z', detailsUrl: 'u3' },
    { name: 'shard-2', conclusion: 'FAILURE', completedAt: '2026-12-27T01:00:10Z', detailsUrl: 'u2' },
    { name: 'shard-1', conclusion: 'TIMED_OUT', completedAt: '2026-12-27T01:00:02Z', detailsUrl: 'u1' },
    { name: 'shard-4', conclusion: 'SUCCESS', completedAt: '2026-12-27T01:00:01Z', detailsUrl: 'u4' },
    { name: 'shard-5', conclusion: 'CANCELLED', completedAt: '2026-12-27T01:00:03Z', detailsUrl: 'u5' },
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
      lastRun: async () => ({ status: 'completed', conclusion: 'success', head_sha: 'b'.repeat(40), id: 1 }),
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
                          { name: 'cascade-a', conclusion: 'CANCELLED', completedAt: '2026-12-27T01:00:04Z', detailsUrl: 'url-a' },
                          { name: 'root-cause-shard', conclusion: 'FAILURE', completedAt: '2026-12-27T01:00:01Z', detailsUrl: 'url-root' },
                          { name: 'cascade-b', conclusion: 'CANCELLED', completedAt: '2026-12-27T01:00:05Z', detailsUrl: 'url-b' },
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
    assert.match(say.join('\n'), /SHARED FAILURE: tests\/components\/club-data-rake-refresh\.test\.tsx failed on 3 pull requests \(#1, #2, #3\)/);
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
  assert.deepEqual(sharedFailures({ a: seen(1, ['t']), b: seen(1, ['t']), c: seen(1, ['t']) }, now), []);
  assert.deepEqual(sharedFailures({ a: seen(1, ['t']), b: seen(2, ['t']), c: seen(3, ['t'], 0) }, now), []);
  const touched = new Date(now() - 5000).toISOString();
  const prs = { 7: { number: 7, failed: 1, head: 'x', updated: touched } };
  const read = { failedTests: () => ({ at, tests: ['.github', undefined] }) };
  assert.deepEqual(readFailures(prs, {}, read, now).x, { pr: 7, at, tests: [] });
  // A failure keeps its own time, and a pull request left alone since is not read.
  const stale = { 8: { ...prs[7], number: 8, head: 'y', updated: new Date(0).toISOString() } };
  assert.deepEqual(readFailures(stale, {}, read, now), {});
  // One that cannot be read is left for the next refresh.
  const broken = { failedTests: () => { throw new Error('rate limited'); } };
  assert.deepEqual(readFailures(prs, {}, broken, now), {});
});

test('classifyAndSortRedChecks hides superseded cancelled Laws jobs once the Laws verdict is SUCCESS', () => {
  const nodes = [
    { name: 'Say the laws check has started', conclusion: 'CANCELLED', completedAt: '2026-12-27T08:00:01Z', detailsUrl: 'u1' },
    { name: 'Run the laws on the merge', conclusion: 'CANCELLED', completedAt: '2026-12-27T08:00:02Z', detailsUrl: 'u2' },
    { name: 'Post the laws verdict', conclusion: 'CANCELLED', completedAt: '2026-12-27T08:00:03Z', detailsUrl: 'u3' },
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
