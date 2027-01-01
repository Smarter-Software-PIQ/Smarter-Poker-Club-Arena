#!/usr/bin/env node
/**
 * LIGHT PULL REQUESTS, HEAVY MERGE GROUPS (2026-12-31). docs/MERGE-QUEUE-READINESS.md, section 6.
 *
 * A push ran 38 to 70 jobs, a pull request averaged 2.3 runs and about 62% of runs were cancelled by a newer
 * push. A merge queue tests the exact commit that lands, once. With a queue on and nothing else changed the heavy
 * matrix would run on every push AND again on every group commit. So while main has a merge queue a pull request
 * run is LIGHT: it runs what a draft runs (what changed, compilation, the repository checks, the small money
 * proofs, the native fixture) and the heavy matrix runs once, on the merge-group commit.
 *
 * THE SWITCH. One repository variable, MAIN_MERGE_QUEUE, with the values `on` and `off`. It is written by the
 * ruleset writer (scripts/ci/apply-main-ruleset.mjs) when it turns main's merge queue on or off, and by nothing
 * else. Unset, empty or any other spelling is `off`. While it is not `on` this script is never started: the step
 * that runs it is skipped, and a pull request run is what it was before this file existed.
 *
 * THE SWITCH CANNOT CLAIM A QUEUE THAT IS NOT THERE. A light run is green without the heavy suites, which is safe
 * only because the queue runs them before anything lands. So `on` is not believed by itself: this script asks
 * GitHub for the rules that apply to main and is light only when a `merge_queue` rule is among them. A variable
 * left `on` after the queue was removed by hand, or set before a ruleset write that failed, costs a warning on
 * every run and nothing else: every suite runs on the pull request, as today.
 *
 * NO ANSWER IS NOT YES. A rule list that cannot be read, a pull request that cannot be read, an answer in a
 * shape this script does not know: the run is complete. Only the one fully read answer "the switch is on, main
 * has a merge queue, this is a finished pull request into main, it is still its head, and nobody asked for the
 * complete run" makes a run light. The other direction cannot happen: nothing here can make a merge-group run,
 * a scheduled run or a draft lighter than it was.
 *
 * THE COMPLETE RUN ON REQUEST. A pull request whose description holds the line `CI: full` runs everything on
 * its own head, as it does today. Add the line, then push or re-run the run: the description is read again on
 * every attempt.
 *
 *   node scripts/ci/pull-request-run-mode.mjs    job "What changed": writes the output `light=true`, or nothing
 *
 * Law: tests/a-light-pull-request-is-tested-in-the-merge-queue.law.test.ts
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/** The repository variable, and the one value that is a yes. docs/MERGE-QUEUE-READINESS.md section 6.1. */
export const SWITCH = 'MAIN_MERGE_QUEUE';
export const ON = 'on';
export const OFF = 'off';
/** The branch whose queue tests what a light run leaves out. ci.yml starts for pull requests into it alone. */
export const QUEUED_BRANCH = 'main';
/** A line of its own in the pull request description: run everything on this head. */
export const FULL_RUN_LINE = /^[ \t]*CI:[ \t]*full[ \t]*$/im;
/** The annotation a light run leaves on "What changed". scripts/ci/light-pull-request-heads.mjs finds runs by it. */
export const LIGHT_NOTICE_TITLE = 'LIGHT RUN: THE FULL SUITES RUN IN THE MERGE QUEUE';

/**
 * Light or complete, and why. `rules` is GitHub's answer to "which rules apply to main" and `pullRequest` its
 * answer for this pull request; either is null when it could not be read.
 */
/** Why this run is complete whatever GitHub says, or null when only GitHub can tell. Asks nothing. */
export function completeBeforeAsking({ eventName, switchValue, draft, headCurrent }) {
  if (eventName !== 'pull_request')
    return `a ${eventName || 'run of an unknown kind'} is never light`;
  if (switchValue !== ON) return `${SWITCH} is not '${ON}'`;
  if (draft !== 'false') return 'the draft rule decides this run';
  if (headCurrent !== 'true') return 'this commit was not read as the pull request head';
  return null;
}

export function decide({ eventName, switchValue, draft, headCurrent, rules, pullRequest }) {
  const complete = (reason, wrong = false) => ({ light: false, reason, wrong });
  const early = completeBeforeAsking({ eventName, switchValue, draft, headCurrent });
  if (early) return complete(early);
  if (!Array.isArray(rules)) return complete(`the rules of ${QUEUED_BRANCH} could not be read`);
  if (!rules.every((rule) => rule && typeof rule === 'object' && typeof rule.type === 'string'))
    return complete(`the rules of ${QUEUED_BRANCH} came back in an unknown shape`);
  if (!rules.some((rule) => rule.type === 'merge_queue'))
    return complete(`${SWITCH} is '${ON}' but ${QUEUED_BRANCH} has no merge queue rule`, true);
  if (!pullRequest || typeof pullRequest !== 'object')
    return complete('the pull request could not be read');
  if (pullRequest.state !== 'open') return complete('the pull request is not open');
  if (pullRequest.draft !== false) return complete('the pull request is a draft');
  if (pullRequest.base?.ref !== QUEUED_BRANCH)
    return complete(`the pull request does not merge into ${QUEUED_BRANCH}`);
  if (pullRequest.body != null && typeof pullRequest.body !== 'string')
    return complete('the pull request description came back in an unknown shape');
  if (FULL_RUN_LINE.test(pullRequest.body ?? ''))
    return complete("the description asks for the complete run ('CI: full')");
  return {
    light: true,
    wrong: false,
    reason: `${QUEUED_BRANCH} has a merge queue: the heavy suites run once, on the merge-group commit`,
  };
}

/** One read of GitHub. Anything but a parsed answer is null. */
export function ask(path, run = spawnSync) {
  const answered = run('gh', ['api', path], {
    encoding: 'utf8',
    timeout: 30_000,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (answered.status !== 0) return null;
  try {
    return JSON.parse(answered.stdout);
  } catch {
    return null;
  }
}

export function main(env = process.env, run = spawnSync, log = console.log) {
  const held = {
    eventName: env.CI_EVENT_NAME,
    switchValue: env.SWITCH_VALUE,
    draft: env.CI_DRAFT,
    headCurrent: env.CI_HEAD_CURRENT,
  };
  const repository = env.GITHUB_REPOSITORY;
  const number = env.CI_PR_NUMBER;
  const known = /^[\w.-]+\/[\w.-]+$/.test(repository ?? '') && /^\d+$/.test(number ?? '');
  // Nothing is asked of GitHub until the answers this run already holds say a light run is possible.
  const asking = known && completeBeforeAsking(held) === null;
  const rules = asking
    ? ask(`repos/${repository}/rules/branches/${QUEUED_BRANCH}?per_page=100`, run)
    : null;
  const queued = Array.isArray(rules) && rules.some((rule) => rule?.type === 'merge_queue');
  const pullRequest = queued ? ask(`repos/${repository}/pulls/${number}`, run) : null;
  const answer = decide({ ...held, rules, pullRequest });
  if (answer.light) {
    log(
      `::notice title=${LIGHT_NOTICE_TITLE}::${answer.reason}. This run is the quick part: what changed, compilation, the repository checks and the small proofs. A required check that is green here has not run its heavy suites. To run everything on this commit first, add the line 'CI: full' to the pull request description and re-run this run.`
    );
    if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, 'light=true\n');
  } else {
    if (answer.wrong)
      log(
        `::warning title=${SWITCH} IS ON BUT ${QUEUED_BRANCH.toUpperCase()} HAS NO MERGE QUEUE::${answer.reason}. Every suite runs on this pull request. The variable is written only by the ruleset writer; set it to '${OFF}' or turn the queue on with the writer.`
      );
    log(`Complete run: ${answer.reason}.`);
  }
  return answer;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main();
