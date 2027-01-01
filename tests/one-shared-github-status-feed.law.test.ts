/**
 * 2026-12-24: every agent shares one GitHub account's 5,000 requests an hour, and
 * loops asking about the same few pull requests used it up. The status feed asks
 * once for everybody.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  FRESH_MS,
  describe as line,
  feed,
  readRollup,
  run,
  settled,
  store,
} from '../scripts/gh-status.mjs';

let dir: string;
let clock: number;
let calls: string[];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'gh-status-'));
  clock = Date.parse('2026-12-24T17:00:00Z');
  calls = [];
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const now = () => clock;

const node = (number: number, counts: Record<string, number> = { SUCCESS: 60 }, over = {}) => ({
  number,
  title: `change ${number}`,
  state: 'OPEN',
  isDraft: false,
  mergeable: 'MERGEABLE',
  headRefName: 'b',
  headRefOid: 'a'.repeat(40),
  updatedAt: '2026-12-24T16:00:00Z',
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
  ...over,
});
const github = (nodes: any[], over: Record<string, any> = {}) => ({
  openPrs: async () => {
    calls.push('openPrs');
    return {
      rateLimit: { cost: 1, remaining: 4900 },
      repository: { pullRequests: { nodes, pageInfo: { hasNextPage: false } } },
    };
  },
  lastRun: async (workflow: string) => {
    calls.push(workflow);
    return { status: 'completed', conclusion: 'success', head_sha: 'b'.repeat(40), id: 9 };
  },
  live: async () => 'c'.repeat(40),
  onePr: async (number: number) => {
    calls.push(`onePr ${number}`);
    return node(number, {}, { state: 'MERGED', mergeCommit: { oid: 'd'.repeat(40) } });
  },
  checks: async () => ({ repository: { pullRequest: { commits: { nodes: [] } } } }),
  ...over,
});
const ask = async (argv: string[], api: any, over = {}) => {
  const said: string[] = [];
  const code = await run(argv, {
    cache: store(dir),
    api,
    now,
    pause: async (ms: number) => void (clock += ms),
    say: (l: string) => said.push(l),
    ...over,
  } as any);
  return { code, said: said.join('\n') };
};

describe('one read serves everybody', () => {
  it('forty agents in three minutes cost one read', async () => {
    const api = github([node(14269)]);
    for (let i = 0; i < 40; i += 1) expect((await ask(['pr', '14269'], api)).code).toBe(0);
    expect(calls.filter((c) => c === 'openPrs')).toHaveLength(1);
    expect(calls).toHaveLength(4);
    clock += FRESH_MS;
    await ask(['pr', '14269'], api);
    expect(calls.filter((c) => c === 'openPrs')).toHaveLength(2);
  });

  it('agents asking at the same moment wait for the one already reading', async () => {
    let release = () => {};
    const gate = new Promise<void>((done) => (release = done));
    const slow = github([node(1)]);
    const first = feed(
      store(dir),
      { ...slow, live: async () => (await gate, 'c'.repeat(40)) },
      { now }
    );
    await Promise.resolve();
    const second = feed(store(dir), slow, {
      now,
      pause: async () => (release(), void (await first)),
    });
    expect((await second).feed.prs[1].number).toBe(1);
    expect(calls.filter((c) => c === 'openPrs')).toHaveLength(1);
  });

  // The age of a lock is the mtime of its folder, which no moved clock moves:
  // scripts/ci/clock-tests.mjs leaves this file out for that reason.
  it('a refresher that died is replaced', async () => {
    expect(store(dir).lock()).toBe(true);
    expect(store(dir).lock()).toBe(false);
    expect(store(dir).lock(() => Date.now() + 120_000)).toBe(true);
  });

  it('a finished pull request is read once, then shared', async () => {
    const api = github([node(1)]);
    expect((await ask(['pr', '14254'], api)).said).toContain('#14254 MERGED dddddddddd');
    await ask(['pr', '14254'], api);
    expect(calls.filter((c) => c.startsWith('onePr'))).toHaveLength(1);
  });

  it('waiting costs one read per three minutes, and ends when nothing is running', async () => {
    let reads = 0;
    const api = github([], {
      openPrs: async () => ({
        rateLimit: { cost: 1, remaining: 1 },
        repository: {
          pullRequests: {
            nodes: [node(7, ++reads < 3 ? { IN_PROGRESS: 1, SUCCESS: 5 } : { SUCCESS: 6 })],
            pageInfo: { hasNextPage: false },
          },
        },
      }),
    });
    const { code, said } = await ask(['pr', '7', '--wait', '30'], api);
    expect([code, reads]).toEqual([0, 3]);
    expect(said).toContain('all 6 passed');
  });
});

describe('it never reports what it does not know', () => {
  const broken = github([], {
    openPrs: async () => {
      throw Object.assign(new Error('x'), { stderr: 'HTTP 403: API rate limit exceeded' });
    },
  });
  it('says so, and prints the older answer with its age', async () => {
    const never = await ask(['pr', '1'], broken);
    expect(never.code).toBe(3);
    expect(never.said).toMatch(/COULD NOT TELL: .*rate limit/);
    await ask([], github([node(1)]));
    clock += FRESH_MS + 60_000;
    const old = await ask(['pr', '1'], broken);
    expect(old.code).toBe(3);
    expect(old.said).toMatch(/Read 240 s ago\. COULD NOT REFRESH: .*rate limit/);
    expect(old.said).toContain('#1 ');
  });

  it('red, running, none yet and conflicting are four different answers', async () => {
    const red = readRollup(node(1, { FAILURE: 2, SUCCESS: 3, QUEUED: 1 }));
    expect(line(red)).toContain('2 RED, 1 running, 3 passed');
    expect(line(readRollup(node(1, {})))).toContain('no checks yet');
    expect(settled(readRollup(node(1, {})) as any)).toBe(false);
    expect(settled(readRollup(node(1, { SUCCESS: 1, QUEUED: 1 })) as any)).toBe(false);
    expect(settled(readRollup(node(1, { SUCCESS: 1 }, { mergeable: 'CONFLICTING' })) as any)).toBe(
      true
    );
    expect((await ask(['pr', '1'], github([node(1, { FAILURE: 1 })]))).code).toBe(1);
    expect((await ask(['pr', 'x'], github([]))).code).toBe(3);
  });
});

it('agents are told to use it where they read', () => {
  for (const file of ['CLAUDE.md', 'AGENTS.md', 'AGENT-PLAYBOOK.md'])
    expect(readFileSync(file, 'utf8').includes('node scripts/gh-status.mjs'), file).toBe(true);
  // Nothing here runs by itself.
  expect(readFileSync('scripts/gh-status.mjs', 'utf8')).not.toMatch(/setInterval|detached|crontab/);
});
