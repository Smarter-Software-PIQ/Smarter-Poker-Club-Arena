// @vitest-environment happy-dom
/**
 * A MACHINE THAT NEVER GOT THE CODE GETS ONE MORE TRY, AND NOTHING ELSE DOES (2026-12-27).
 *
 * The rule is scripts/ci/rerun-a-machine-that-never-got-the-code.mjs. Its value
 * is what it refuses: a test that failed is never run again behind its author.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import {
  SUMMARY_STEPS,
  decide,
  main,
  whyItFailed,
} from '../scripts/ci/rerun-a-machine-that-never-got-the-code.mjs';

const steps = (...list: Array<[string, string]>) =>
  list.map(([name, conclusion]) => ({ name, conclusion }));
const job = (name: string, conclusion: string, ...list: Array<[string, string]>) => ({
  name,
  conclusion,
  steps: steps(['Set up job', 'success'], ...list, ['Complete job', 'success']),
});
const lost = job(
  'Server Engine shard 2/14',
  'failure',
  ['Checkout', 'success'],
  ['Check out once more when the first try did not finish', 'failure'],
  ['Install Dependencies', 'skipped'],
  ['Full server test suite', 'skipped'],
  ['Retain the evidence', 'failure'],
  ['Post Checkout', 'success']
);
const summary = job('What this run verified', 'failure', [
  'Fail if a suite that ran did not pass',
  'failure',
]);
const passed = job('Client Unit Tests shard 1', 'success', ['Checkout', 'success']);
const broken = job(
  'Client Unit Tests shard 3',
  'failure',
  ['Checkout', 'success'],
  ['Run Test Suite', 'failure']
);
const sha = 'a'.repeat(40);
const run = { event: 'pull_request', conclusion: 'failure', run_attempt: 1, head_sha: sha };
const open = [{ state: 'open', head: { sha } }];

describe('which failures are asked for again', () => {
  it('one machine without the code, with the summaries that repeat it', () => {
    expect(decide(run, [passed, lost, summary], open)).toEqual({
      rerun: true,
      why: 'never got the code: Server Engine shard 2/14',
    });
  });

  it('also when the run then ended itself early, but not when somebody only stopped it', () => {
    const stopped = { name: 'Client Unit Tests shard 4', conclusion: 'cancelled', steps: [] };
    const ended = { ...run, conclusion: 'cancelled' };
    expect(decide(ended, [lost, stopped, summary], open).rerun).toBe(true);
    expect(decide(ended, [passed, stopped, summary], open).rerun).toBe(false);
  });

  it('never a run with a real failure in it, whatever else went wrong', () => {
    expect(decide(run, [lost, broken, summary], open).rerun).toBe(false);
    expect(decide(run, [broken, summary], open).rerun).toBe(false);
    expect(whyItFailed(job('x', 'failure', ['Checkout', 'success'], ['Install', 'failure']))).toBe(
      'real'
    );
    // A machine that did some of its work and then lost the code is not this case.
    expect(
      whyItFailed(job('x', 'failure', ['Checkout', 'failure'], ['Run Test Suite', 'success']))
    ).toBe('real');
    expect(decide(run, [lost, { name: 'y', conclusion: 'timed_out', steps: [] }], open).rerun).toBe(
      false
    );
  });

  it('once, for the commit the pull request still has', () => {
    expect(decide({ ...run, run_attempt: 2 }, [lost], open).rerun).toBe(false);
    expect(decide(run, [lost], [{ state: 'open', head: { sha: 'b'.repeat(40) } }]).rerun).toBe(
      false
    );
    expect(decide(run, [lost], [{ state: 'closed', head: { sha } }]).rerun).toBe(false);
    expect(decide({ ...run, event: 'push' }, [lost], open).rerun).toBe(false);
  });
});

describe('asking', () => {
  const answers = (jobs: unknown[], status = 200, asRun: Record<string, unknown> = run) => {
    const asked: string[] = [];
    const fetchImpl = async (url: string, init: { method: string; headers: any }) => {
      if (init.method === 'POST') asked.push(`${init.headers.authorization} ${url}`);
      const body = url.includes('/jobs?') ? { jobs } : url.includes('/pulls') ? open : asRun;
      return { ok: status === 200, status, json: async () => body } as any;
    };
    const go = () =>
      main({
        repository: 'o/r',
        runId: '7',
        readToken: 'read',
        askToken: 'app',
        fetchImpl,
        log: () => {},
      } as any);
    return { asked, go };
  };

  it('is one request, as the App, for the failed jobs only', async () => {
    const { asked, go } = answers([lost, summary]);
    await go();
    expect(asked).toEqual([
      'Bearer app https://api.github.com/repos/o/r/actions/runs/7/rerun-failed-jobs',
    ]);
  });

  it('asks nothing when it cannot read the run', async () => {
    for (const { asked, go } of [answers([lost], 403), answers([])]) {
      await expect(go()).rejects.toThrow();
      expect(asked).toEqual([]);
    }
  });
});

// Three red runs on January 1 and 2, 2027, each "GitHub listed no jobs for this run".
describe('a run that lists no jobs', () => {
  const ask = (asRun: Record<string, unknown>) => {
    const asked: string[] = [];
    const answer = main({
      repository: 'o/r',
      runId: '7',
      readToken: 'read',
      askToken: 'app',
      log: () => {},
      fetchImpl: async (url: string, init: { method: string }) => {
        if (init.method === 'POST') asked.push(url);
        const body = url.includes('/jobs?') ? { jobs: [] } : url.includes('/pulls') ? open : asRun;
        return { ok: true, status: 200, json: async () => body } as any;
      },
    } as any);
    return { asked, answer };
  };
  it.each([
    ['was cancelled before any machine started', { ...run, conclusion: 'cancelled' }],
    ['already runs again', { ...run, run_attempt: 2, conclusion: null }],
  ])('and %s has nothing to do', async (_what, asRun) => {
    const { asked, answer } = ask(asRun);
    expect((await answer).rerun).toBe(false);
    expect(asked).toEqual([]);
  });
  it('and failed is still not understood', async () => {
    await expect(ask(run).answer).rejects.toThrow('listed no jobs');
  });
});

describe('the workflows', () => {
  const ci = parse(readFileSync('.github/workflows/ci.yml', 'utf8'));
  const own = parse(readFileSync('.github/workflows/a-machine-without-the-code.yml', 'utf8'));

  it('every summary step is in ci.yml, in a job that only reports others', () => {
    for (const name of SUMMARY_STEPS) {
      const holders = Object.values<any>(ci.jobs).filter((j) =>
        j.steps?.some((s: any) => s.name === name)
      );
      expect(holders, name).toHaveLength(1);
      expect(String(holders[0].if), name).toContain('always()');
      expect([holders[0].needs].flat().length, name).toBeGreaterThan(0);
    }
  });

  it('it follows CI, first attempts of our own pull requests, with main’s script only', () => {
    expect(own.on.workflow_run.workflows).toEqual([ci.name]);
    expect(Object.keys(own.on)).toEqual(['workflow_run']);
    expect(own.jobs.ask.if).toContain('run_attempt == 1');
    expect(own.jobs.ask.if).toContain('head_repository.full_name == github.repository');
    for (const step of own.jobs.ask.steps.filter((s: any) =>
      String(s.uses).startsWith('actions/checkout')
    ))
      expect(step.with.ref).toBe('${{ github.event.repository.default_branch }}');
  });
});
