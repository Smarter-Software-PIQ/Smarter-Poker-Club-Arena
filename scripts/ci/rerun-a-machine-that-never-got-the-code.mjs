#!/usr/bin/env node
/**
 * ONE MACHINE THAT NEVER GOT THE CODE DOES NOT HOLD A CHANGE (2026-12-27).
 *
 * A test machine that cannot reach GitHub asks for the code twice and fails.
 * Both tries use the same broken connection, so only another machine can help.
 * It happened to four of the runs after December 26: about 30 machines had
 * passed, one had run nothing, and the change was red until somebody looked.
 * #14715 waited from 3:18 to 11:20 AM.
 *
 * This asks GitHub to run the failed jobs of that one run again, once, and only
 * when every failure is a machine that ran none of its work or a summary job
 * that reports it. A test that failed is never run again here: with one real
 * failure in the run this does nothing, and the author sees it.
 *
 * usage: rerun-a-machine-that-never-got-the-code.mjs <run id>
 *   GH_TOKEN reads; RERUN_TOKEN (the estate App) asks, because GitHub starts no
 *   follow-up workflow for what the job token does.
 * exit 0 answered (asked, or nothing to do); 3 could not tell.
 */
import { pathToFileURL } from 'node:url';

/** Steps that only report other jobs of the run. Pinned to ci.yml by the law. */
export const SUMMARY_STEPS = [
  'Require compilation and every applicable native fixture proof',
  'Every shard passed',
  'Every shard and real PostgreSQL accounting passed',
  'Fail if a suite that ran did not pass',
  'The client build and its budgets passed',
  'Both halves passed',
];
const GETTING_THE_CODE = /^(?:Set up job|Check ?out\b.*)$/;
const HOUSEKEEPING = /^(?:Post |Complete job$)/;

/** 'no code' (ran none of its work), 'summary' (reports another job), or 'real'. */
export function whyItFailed(job) {
  const steps = (job.steps ?? []).filter((step) => !HOUSEKEEPING.test(step.name));
  const failed = steps.findIndex((step) => step.conclusion === 'failure');
  if (failed < 0) return 'real';
  const others = steps.filter((step, i) => i > failed && step.conclusion !== 'skipped');
  if (
    steps.slice(0, failed + 1).every((step) => GETTING_THE_CODE.test(step.name)) &&
    // "Keep the evidence" steps run always() and find nothing to keep.
    others.every((step) => /^(?:Retain|Upload)\b/.test(step.name))
  )
    return 'no code';
  const names = steps.filter((step) => step.conclusion === 'failure').map((step) => step.name);
  return names.every((name) => SUMMARY_STEPS.includes(name)) ? 'summary' : 'real';
}

export function decide(run, jobs, pulls) {
  if (run.event !== 'pull_request') return { rerun: false, why: 'not a pull request run' };
  // ci.yml ends some runs early after a failure; GitHub calls those cancelled.
  if (!['failure', 'cancelled'].includes(run.conclusion))
    return { rerun: false, why: `the run is ${run.conclusion}` };
  if (run.run_attempt !== 1) return { rerun: false, why: 'it already ran twice' };
  if (!pulls.some((pull) => pull.state === 'open' && pull.head?.sha === run.head_sha))
    return { rerun: false, why: 'no open pull request is at this commit any more' };
  const failed = jobs.filter(
    (job) => !['success', 'skipped', 'neutral', 'cancelled'].includes(job.conclusion)
  );
  const lost = failed.filter((job) => whyItFailed(job) === 'no code').map((job) => job.name);
  const real = failed.filter((job) => whyItFailed(job) === 'real').map((job) => job.name);
  if (real.length) return { rerun: false, why: `a real failure: ${real.join(', ')}` };
  if (!lost.length) return { rerun: false, why: 'no machine was without the code' };
  return { rerun: true, why: `never got the code: ${lost.join(', ')}` };
}

export async function main({
  repository,
  runId,
  readToken,
  askToken,
  fetchImpl = fetch,
  log = console.log,
}) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository ?? '') || !/^\d+$/.test(runId ?? ''))
    throw new Error('needs a repository and a run id');
  const call = async (path, token, method = 'GET') => {
    const response = await fetchImpl(`https://api.github.com/repos/${repository}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error(`GitHub answered ${response.status} to ${method} ${path}`);
    return method === 'GET' ? response.json() : null;
  };
  const run = await call(`/actions/runs/${runId}`, readToken);
  // Somebody asked before this did: GitHub lists no jobs yet for the new try (53294841152).
  if (run.run_attempt > 1) {
    const answer = { rerun: false, why: 'it already ran twice' };
    log(`Nothing to do: ${answer.why}`);
    return answer;
  }
  const jobs = [];
  for (let page = 1; ; page += 1) {
    const read = await call(
      `/actions/runs/${runId}/jobs?filter=latest&per_page=100&page=${page}`,
      readToken
    );
    jobs.push(...read.jobs);
    if (read.jobs.length < 100) break;
  }
  if (jobs.length === 0) {
    // Ended while it still waited for its first machine (a newer push, or somebody's Cancel), it
    // lost none (53191343206, 53191801450). A run that FAILED without a job is not understood.
    if (run.conclusion !== 'cancelled') throw new Error('GitHub listed no jobs for this run');
    const answer = { rerun: false, why: 'it was cancelled before any machine started' };
    log(`Nothing to do: ${answer.why}`);
    return answer;
  }
  const pulls = await call(`/commits/${run.head_sha}/pulls`, readToken);
  const answer = decide(run, jobs, pulls);
  if (answer.rerun)
    await call(`/actions/runs/${runId}/rerun-failed-jobs`, askToken || readToken, 'POST');
  log(`${answer.rerun ? 'Asked for another machine' : 'Nothing to do'}: ${answer.why}`);
  return answer;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main({
    repository: process.env.GITHUB_REPOSITORY,
    runId: process.argv[2],
    readToken: process.env.GH_TOKEN,
    askToken: process.env.RERUN_TOKEN,
  }).catch((error) => {
    console.log(`::error::Could not tell: ${error.message}`);
    process.exitCode = 3;
  });
}
