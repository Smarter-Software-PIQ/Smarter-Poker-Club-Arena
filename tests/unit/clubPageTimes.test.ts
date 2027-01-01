import { readFileSync, readdirSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import {
  conclude,
  keptRuns,
  readTimes,
  slowPages,
  withRun,
} from '../../scripts/ci/club-page-times.mjs';

beforeEach(() => vi.spyOn(console, 'log').mockImplementation(() => {}));
afterEach(() => vi.restoreAllMocks());

const page = 'owner, phone, /members';
const runs = (...times: number[]) =>
  times.map((ms, n) => ({ id: String(n), ms: { [page]: ms, 'owner, phone, /rules': 900 } }));
const usual = [1000, 1100, 900, 1000, 1200];

describe('a club page that has become slow', () => {
  it('is named after two slow runs in a row, against what it took before both', () => {
    expect(slowPages(runs(...usual, 9000, 8000))).toEqual([
      { page, usual: 1000, before: 9000, now: 8000 },
    ]);
  });

  it('is not one slow run, a small change, or a page with no habit yet', () => {
    expect(slowPages(runs(...usual, 1000, 30_000))).toEqual([]);
    expect(slowPages(runs(...usual, 30_000, 1000))).toEqual([]);
    expect(slowPages(runs(...usual, 9000, 1000, 9000))).toEqual([]);
    // Four times as long and still quick; much longer and not twice.
    expect(slowPages(runs(...usual, 4000, 4000))).toEqual([]);
    expect(slowPages(runs(12_000, 12_000, 12_000, 12_000, 12_000, 19_500, 19_500))).toEqual([]);
    expect(slowPages(runs(1000, 1000, 1000, 1000, 9000, 9000))).toEqual([]);
    expect(slowPages(runs(1000))).toEqual([]);
  });

  it('never alerts for two busy runs that slowed different pages', () => {
    const list = runs(...usual, 9000, 1000);
    list.at(-1)!.ms['owner, phone, /rules'] = 9000;
    expect(slowPages(list)).toEqual([]);
  });

  it('keeps twenty runs, and a repeated run once', () => {
    let kept: Array<{ id: string; ms: object }> = [];
    for (let n = 0; n < 30; n += 1) kept = withRun(kept, { id: String(n), ms: {} });
    expect(kept).toHaveLength(20);
    expect(withRun(kept, { id: '29', ms: { a: 1 } }).filter(({ id }) => id === '29')).toEqual([
      { id: '29', ms: { a: 1 } },
    ]);
  });
});

describe('the times kept from earlier runs', () => {
  const artifact = (id: number, branch: string, at: string, expired = false) => ({
    id,
    expired,
    created_at: at,
    workflow_run: { head_branch: branch },
  });
  const unpack = (id: number) => JSON.stringify({ runs: [{ id: String(id), ms: {} }] });
  it("are main's newest, and none is not the same as unreadable", () => {
    const artifacts = [
      artifact(1, 'main', '2027-01-01T01:00:00Z'),
      artifact(2, 'main', '2027-01-01T02:00:00Z'),
      artifact(3, 'somebody', '2027-01-01T03:00:00Z'),
      artifact(4, 'main', '2027-01-01T04:00:00Z', true),
    ];
    expect(keptRuns({ list: () => ({ artifacts }), unpack })).toEqual([{ id: '2', ms: {} }]);
    expect(keptRuns({ list: () => ({ artifacts: [] }), unpack })).toEqual([]);
    for (const list of [
      () => ({ message: 'rate limited' }),
      () => {
        throw new Error('403');
      },
    ])
      expect(keptRuns({ list, unpack } as never)).toBe(null);
    expect(keptRuns({ list: () => ({ artifacts }), unpack: () => '{"runs":1}' })).toBe(null);
  });
  it('are refused when they are not times', () => {
    expect(() => readTimes('{"runs":[{"id":"1","ms":{"a":"fast"}}]}')).toThrow('malformed');
  });
});

describe('what a run of the page check concludes', () => {
  const good = ['chromium', 'webkit'].map((browser) => ({
    browser,
    conclusion: 'success',
    text: `${browser} fine`,
    ms: {},
  }));
  const fine = { visits: good, looks: 'success', runs: [] };
  const faulty = { ...good[1], conclusion: 'failure', text: 'player, iPhone, /rules: it is empty' };
  it('passes only when both browsers looked and the earlier times were read', () => {
    expect(conclude(fine).conclusion).toBe('success');
    expect(conclude({ ...fine, runs: null }).conclusion).toBe('unknown');
    expect(conclude({ ...fine, visits: [good[0]] }).conclusion).toBe('unknown');
    expect(conclude({ ...fine, visits: [good[0]], looks: 'cancelled' }).conclusion).toBe('unknown');
    expect(
      conclude({ ...fine, visits: [good[0], { ...good[1], conclusion: 'unknown' }] }).conclusion
    ).toBe('unknown');
  });
  it('fails for a fault in either, whatever else could not be told', () => {
    expect(conclude({ visits: [good[0], faulty], looks: 'failure', runs: null })).toEqual({
      conclusion: 'failure',
      slow: false,
      text: [faulty.text],
    });
    expect(conclude({ visits: [good[0]], looks: 'failure', runs: [] }).text[0]).toContain('webkit');
  });
  it('fails for a page that became slow, and says by how much', () => {
    expect(conclude({ ...fine, runs: runs(...usual, 9000, 8000) })).toEqual({
      conclusion: 'failure',
      slow: true,
      text: [
        '1 club pages have become slow: owner, phone, /members took 9.0s and then 8.0s, usually 1.0s',
      ],
    });
  });
});

// The streak reads earlier runs' jobs by the name GitHub shows. The page check named
// its job something else until 2027-01-01, so no earlier run was ever found.
describe('every failure streak', () => {
  it('looks for a job by the name that job really has', () => {
    let checked = 0;
    for (const file of readdirSync('.github/workflows')) {
      const text = readFileSync(`.github/workflows/${file}`, 'utf8');
      if (!text.includes('certification-failure-streak.mjs')) continue;
      const { jobs } = parse(text) as {
        jobs: Record<string, { name?: string; steps?: Array<{ env?: Record<string, string> }> }>;
      };
      for (const { steps = [] } of Object.values(jobs))
        for (const { env } of steps)
          if (env?.CERT_JOB) {
            checked += 1;
            const id = env.CERT_RESULT.match(/needs\.([\w-]+)\.result/)![1];
            expect(jobs[id].name ?? id, file).toBe(env.CERT_JOB);
          }
    }
    expect(checked).toBeGreaterThanOrEqual(5);
  });
});
