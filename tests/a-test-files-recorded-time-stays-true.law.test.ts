/**
 * LAW: a test file that outgrew its recorded time is named, and the refresh is safe to run (2026-12-30).
 *
 * Test files are dealt across machines by recorded time. A file recorded at 349 s took 848 s and held one
 * machine for 26 minutes (#15220). Nothing had said so, and the refresh undid hand-kept entries, so it was
 * put off. The report must name such a file, must not mistake "I could not read it" for "it is current",
 * and must keep one issue; the refresh must keep what its runs cannot know.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import {
  TITLE,
  judge,
  keepIssue,
  report,
  staleTimes,
} from '../scripts/ci/test-times-are-current.mjs';
import {
  CARRIES_ITS_READERS,
  mergeDurations,
} from '../scripts/ops/refresh-server-test-durations.mjs';

const read = (path: string) => readFileSync(join(resolve(__dirname, '..'), path), 'utf8');
const ms = (recorded: number) => recorded / 1000;

describe('the report', () => {
  it('names the file of #15220 and a slow file nobody recorded, worst first', () => {
    const measured = {
      'src/a.test.ts': 848_000,
      'src/new.test.ts': 141_000,
      'src/ok.test.ts': 90_000,
    };
    const stale = staleTimes(measured, { 'src/a.test.ts': 349_000, 'src/ok.test.ts': 60_000 }, ms);
    expect(stale).toEqual([
      { path: 'src/a.test.ts', recorded: 349, took: 848 },
      { path: 'src/new.test.ts', recorded: null, took: 141 },
    ]);
  });

  it('leaves alone a short file, a file under twice its time and one that got faster', () => {
    const recorded = { 'src/a.test.ts': 1_000, 'src/b.test.ts': 100_000, 'src/c.test.ts': 500_000 };
    const measured = { 'src/a.test.ts': 40_000, 'src/b.test.ts': 190_000, 'src/c.test.ts': 9_000 };
    expect(staleTimes(measured, recorded, ms)).toEqual([]);
  });

  const jobs = [
    { id: 1, name: 'Server Engine shard 1/2' },
    { id: 2, name: 'Server Engine shard 2/2' },
    { id: 3, name: 'Client Unit Tests shard 1' },
  ];
  const logs: Record<number, string> = {
    1: 'Z  ✓ src/a.test.ts (3 tests) 848000ms\n',
    2: 'Z  ✓ src/b.test.ts (1 test) 2000ms\n',
    3: 'Z  ✓ |page| tests/c.test.ts (1 test) 1500ms\n',
  };
  const tableOf = (path: string) => ({
    files: path.startsWith('server/')
      ? { 'src/a.test.ts': 349_000, 'src/b.test.ts': 2_000 }
      : { 'tests/c.test.ts': 1.5 },
  });
  const logOf = (id: number) => logs[id];

  it('reads the lines Vitest prints and says how to repair the table', () => {
    const body = report(judge(jobs, { logOf, tableOf }), '42')!;
    expect(body).toContain('| `src/a.test.ts` | 349 s | 848 s |');
    expect(body).toContain('refresh-server-test-durations.mjs');
    expect(body).not.toContain('Client tests');
  });

  it('refuses to call a table current when a machine or the times are missing', () => {
    expect(() => judge(jobs.slice(1), { logOf, tableOf })).toThrow(/1 of 2 machines/);
    expect(() => judge(jobs.slice(0, 2), { logOf, tableOf })).toThrow(/Client tests/);
    expect(() => judge(jobs, { logOf: () => 'a new format', tableOf })).toThrow(/only 0/);
  });

  it('keeps one issue: opens it, updates it, closes it', () => {
    const ask = (body: string | null, open: number[]) => {
      const calls: string[][] = [];
      const gh = (args: string[]) => {
        calls.push(args);
        return JSON.stringify(open.map((number) => ({ number })));
      };
      return [keepIssue(body, gh), calls.slice(1).map((args) => args[0])];
    };
    expect(ask('x', [])).toEqual(['opened', ['issues']]);
    expect(ask('x', [7])).toEqual(['updated', ['issues/7']]);
    expect(ask(null, [7])).toEqual(['closed', ['issues/7']]);
    expect(ask(null, [])).toEqual(['none', []]);
    expect(TITLE).toMatch(/out of date/);
  });

  it('runs on a passed scheduled run of main, with main`s script and no secret', () => {
    const wf = parse(read('.github/workflows/a-red-main-is-paged.yml'));
    const job = wf.jobs.test_times;
    expect(job.if).toContain("workflow_run.event == 'schedule'");
    expect(job.if).toContain("workflow_run.conclusion == 'success'");
    expect(job.permissions).toEqual({ actions: 'read', contents: 'read', issues: 'write' });
    expect(job.environment).toBeUndefined();
    expect(JSON.stringify(job)).not.toContain('secrets.');
    expect(job.steps[0].with.ref).toBe('${{ github.event.repository.default_branch }}');
    // The pager does not wait for it, and it does not wait for the pager.
    expect(job.needs).toBeUndefined();
    expect([wf.jobs.page.needs].flat()).not.toContain('test_times');
  });
});

describe('the refresh keeps what its runs cannot know', () => {
  const run = (times: Record<string, number>, ...changed: string[]) => ({
    times,
    changed: new Set(changed),
  });
  const here = () => true;

  it('a file changed since the run keeps its entry; one run that saw it as it is decides', () => {
    const recorded = { 'src/split.test.ts': 7_000 };
    const old = run({ 'src/split.test.ts': 676_000 }, 'src/split.test.ts');
    expect(mergeDurations(recorded, [old], here)).toEqual(recorded);
    expect(mergeDurations(recorded, [old, run({ 'src/split.test.ts': 8_000 })], here)).toEqual({
      'src/split.test.ts': 8_000,
    });
  });

  it('keeps an unseen file and a recorded one that became quick, and drops one that is gone', () => {
    const recorded = {
      'src/unseen.test.ts': 5_000,
      'src/quick.test.ts': 3_000,
      'src/gone.test.ts': 9,
    };
    const measured = {
      'src/quick.test.ts': 400,
      'src/other.test.ts': 400,
      'src/slow.test.ts': 2_000,
    };
    expect(
      mergeDurations(recorded, [run(measured)], (path: string) => path !== 'src/gone.test.ts')
    ).toEqual({ 'src/quick.test.ts': 400, 'src/slow.test.ts': 2_000, 'src/unseen.test.ts': 5_000 });
  });

  it('the law that starts every reader carries their sum, not its own wall time', () => {
    const recorded = {
      [CARRIES_ITS_READERS]: 50,
      'src/r1.test.ts': 1_000,
      'src/r2.test.ts': 1_000,
    };
    const measured = run({ [CARRIES_ITS_READERS]: 9_000, 'src/r1.test.ts': 70_000 });
    const readers = ['src/r1.test.ts', 'src/r2.test.ts'];
    expect(mergeDurations(recorded, [measured], here, readers)[CARRIES_ITS_READERS]).toBe(71_000);
  });
});
