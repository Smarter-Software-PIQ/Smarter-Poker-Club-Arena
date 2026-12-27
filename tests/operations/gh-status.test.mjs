import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  classifyAndSortRedChecks,
  describe as describePr,
  readRollup,
  run,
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
