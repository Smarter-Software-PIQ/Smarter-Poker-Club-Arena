/**
 * A LAW LANDING ON MAIN DOES NOT USE UP THE HOUR'S GITHUB REQUESTS (2026-12-26).
 *
 * Every job token of this repository shares about 1,000 REST requests an hour.
 * A new law starts one run per ready pull request, and each run read the checks
 * of every other ready one. At 2:48 AM Chicago the hour was used up, GitHub
 * answered 403, 22 runs died and nothing they were for could merge.
 * docs/changelog/2026-12-26-one-law-does-not-spend-the-hours-requests.md
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  CONTEXT,
  HEADS_PER_QUERY,
  lawsStatus,
  refusal,
  spentLine,
} from '../scripts/ci/laws-on-current-main.mjs';

type Any = Record<string, any>;
const MAIN = '2'.repeat(40);
const LAW = 'tests/new.law.test.ts';
const sha = (i: number) => String(i).padStart(40, 'a');
const REQUIRED = [
  { context: 'TypeScript Check', integration_id: 15368 },
  { context: 'Migration ledger' },
  { context: CONTEXT },
];
const run = (name: string, conclusion: string | null = 'SUCCESS', id = 1) => ({
  __typename: 'CheckRun',
  databaseId: id,
  name,
  conclusion,
  checkSuite: { app: { databaseId: 15368 } },
});
const say = (context: string, state = 'SUCCESS') => ({
  __typename: 'StatusContext',
  context,
  state,
});
const GREEN = [run('TypeScript Check'), say('Migration ledger')];

/** `count` pull requests ready to land, each green on a main that has since gained a law. */
function hub(count: number, pagesOf: (i: number) => Any[][] | null = () => [GREEN]) {
  const rest: string[] = [];
  const queries: string[] = [];
  const started: string[] = [];
  const contexts = [
    {
      context: CONTEXT,
      state: 'SUCCESS',
      description: `Laws pass on the merge with main ${'1'.repeat(12)}`,
      createdAt: new Date().toISOString(),
    },
  ];
  const pulls = Array.from({ length: count }, (_, i) => ({
    number: 100 + i,
    isDraft: false,
    updatedAt: new Date().toISOString(),
    headRefOid: sha(i),
    isCrossRepository: false,
    mergeable: 'MERGEABLE',
    autoMergeRequest: { enabledAt: 'x' },
    commits: { nodes: [{ commit: { status: { contexts } } }] },
  }));
  const api = async (path: string, { method = 'GET', body }: Any = {}) => {
    if (path === 'graphql') {
      queries.push(body.query);
      if (!body.query.includes('statusCheckRollup'))
        return {
          data: {
            repository: { pullRequests: { pageInfo: { hasNextPage: false }, nodes: pulls } },
          },
        };
      const repository: Any = {};
      const asked = /(h\d+): object\(oid:"(\w+)"\)[\s\S]*?first:100(?:,after:"(\d+)")?/g;
      for (const [, alias, head, after] of body.query.matchAll(asked)) {
        const pages = pagesOf(pulls.findIndex((p) => p.headRefOid === head));
        const at = Number(after ?? 0);
        repository[alias] = pages && {
          statusCheckRollup: {
            contexts: {
              pageInfo: { hasNextPage: at + 1 < pages.length, endCursor: String(at + 1) },
              nodes: pages[at],
            },
          },
        };
      }
      return { data: { repository } };
    }
    rest.push(`${method} ${path}`);
    if (path.endsWith('/dispatches')) return void started.push(body.inputs.pr);
    if (method === 'POST') return {};
    if (path.endsWith('/git/ref/heads/main')) return { object: { sha: MAIN } };
    if (path.includes('/rules/'))
      return [{ type: 'required_status_checks', parameters: { required_status_checks: REQUIRED } }];
    if (path.includes('/compare/'))
      return { status: 'ahead', files: [{ status: 'added', filename: LAW }], commits: [] };
    const number = /\/pulls\/(\d+)$/.exec(path)?.[1];
    if (number)
      return {
        state: 'open',
        draft: false,
        base: { ref: 'main' },
        head: { sha: sha(Number(number) - 100), repo: { full_name: 'o/r' } },
      };
    throw new Error(`unexpected ${method} ${path}`);
  };
  const laws = lawsStatus({ api, repository: 'o/r', log: () => {}, pause: async () => {} });
  return { laws, rest, queries, started };
}

describe('1. a run costs the same however many pull requests are open', () => {
  it.each([2, 20, 45])('one run beside %i others', async (count) => {
    const { laws, rest } = hub(count);
    const { companions } = await laws.decide({ number: '100', saidChecking: true });
    expect(companions.length).toBe(Math.min(count - 1, 12));
    expect(rest).toEqual([
      'GET repos/o/r/pulls/100',
      'GET repos/o/r/git/ref/heads/main',
      'GET repos/o/r/rules/branches/main',
    ]);
  });

  it('a push to main spends two requests per run it starts, and three to decide', async () => {
    const { laws, rest, queries, started } = hub(40);
    expect(await laws.reconcile()).toMatchObject({ renew: 40, unreadable: 0 });
    expect(started).toHaveLength(40);
    expect(rest).toHaveLength(3 + 2 * 40);
    expect(queries).toHaveLength(1 + Math.ceil(40 / HEADS_PER_QUERY));
  });

  it('no request reads one commit’s checks', () => {
    const source = readFileSync('scripts/ci/laws-on-current-main.mjs', 'utf8');
    expect(source).not.toMatch(/\/check-runs|\/check-suites/);
  });
});

describe('2. the one query answers what the separate requests did', () => {
  const started = async (pagesOf: (i: number) => Any[][] | null, count = 1) => {
    const h = hub(count, pagesOf);
    const result = await h.laws.reconcile();
    return { ...result, started: h.started };
  };

  it('a failed check on the second page is seen', async () => {
    const many = Array.from({ length: 100 }, (_, i) => run(`check ${i}`));
    expect((await started(() => [many, GREEN])).renew).toBe(1);
    expect((await started(() => [many, [run('TypeScript Check', 'FAILURE')]])).renew).toBe(0);
    expect((await started(() => [GREEN, [run('TypeScript Check', 'FAILURE', 9)]])).renew).toBe(0);
  });

  it.each([
    ['a check still running', [run('TypeScript Check', null), say('Migration ledger')]],
    ['a pending status', [run('TypeScript Check'), say('Migration ledger', 'PENDING')]],
    ['a missing check', [run('TypeScript Check')]],
    ['no checks at all', []],
  ])('%s is not ready', async (_label, nodes) => {
    expect((await started(() => [nodes])).renew).toBe(0);
  });

  it('a commit GitHub will not read is "could not tell", and the others go on', async () => {
    const result = await started((i) => (i === 0 ? null : [GREEN]), 3);
    expect(result).toMatchObject({ unreadable: 1, renew: 2 });
    expect(result.started.sort()).toEqual(['101', '102']);
  });
});

describe('3. a used-up hour says so', () => {
  const headers = (left: string) =>
    new Headers({ 'x-ratelimit-remaining': left, 'x-ratelimit-reset': '1798276380' });
  it('names the limit and when it ends, and only when that is the reason', () => {
    expect(refusal('GET', 'repos/o/r/x?y=1', 403, headers('0'))).toMatch(
      /repos\/o\/r\/x answered 403: .*hourly request limit is used up until \d+:\d\d [AP]M Central$/
    );
    expect(refusal('GET', 'a', 403, headers('12'))).toBe('GitHub GET a answered 403');
    expect(refusal('GET', 'a', 404, headers('0'))).toBe('GitHub GET a answered 404');
  });
  it('every job ends with what it used', () => {
    expect(spentLine({ calls: 7, left: 412, resets: 1798276380 })).toMatch(
      /^7 GitHub requests; 412 left until .* Central$/
    );
    expect(spentLine({ calls: 0, left: null, resets: null })).toBe('0 GitHub requests');
  });
});
