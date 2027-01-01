#!/usr/bin/env node
/**
 * WHICH OPEN PULL REQUESTS ARE GREEN FROM A LIGHT RUN? (2026-12-31)
 *
 * While main has a merge queue a finished pull request runs the quick part of ci.yml and its required checks are
 * green without the heavy suites (scripts/ci/pull-request-run-mode.mjs). That is safe because the queue runs them
 * on the merge-group commit before anything lands. It stops being safe the moment the queue is removed: a head
 * that went green from a light run would then merge directly, on checks that never ran its tests.
 *
 * So the queue is switched off in this order (docs/MERGE-QUEUE-READINESS.md, section 6.2):
 *   1. set the repository variable MAIN_MERGE_QUEUE to `off`: every run that starts from now on is complete;
 *   2. run this script until it prints no pull request, re-running the run of each one it names;
 *   3. only then remove the merge queue rule.
 * Between 1 and 3 the queue is still on, so nothing merges without the heavy suites.
 *
 * It only reads. One request lists the open pull requests (a hundred a page), one per finished pull request
 * reads the "What changed" check of its head, and one more reads the annotations of a check that has any. A
 * light run is known by the notice it leaves there. A head whose check cannot be read is listed as UNREAD and
 * the script exits 3: could not tell is not "none".
 *
 * A CHECK THAT HAS NOT FINISHED IS NOT "COMPLETE" (2026-12-31, later the same day). The notice is written by a
 * step of the job, so a "What changed" that is queued or still running has no notice yet whatever it is about
 * to decide. Until this was added such a head read as complete: a run that read the variable as `on` a second
 * before it was set to `off` would have been passed over and gone green from a light run afterwards. It is
 * PENDING now, the script exits 3, and the answer is to wait the minute the job takes and ask again.
 *
 * The ruleset writer does steps 1 to 3 itself (scripts/ci/apply-main-ruleset.mjs --merge-queue=off) and asks
 * this file between its two writes: lightHeadsAsync is the same reading with a reader that answers later.
 *
 *   node scripts/ci/light-pull-request-heads.mjs [--limit <pull requests>]
 *   exit 0: no open pull request is green from a light run    1: some are, each named with its re-run command
 *   exit 3: something could not be read, or a "What changed" has not finished yet
 *
 * Laws: tests/a-light-pull-request-is-tested-in-the-merge-queue.law.test.ts,
 *       tests/the-ruleset-writer-keeps-a-live-merge-queue.law.test.ts
 */
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { LIGHT_NOTICE_TITLE, QUEUED_BRANCH } from './pull-request-run-mode.mjs';

/** The job of ci.yml that decides a run is light and says so. */
export const DECIDING_CHECK = 'What changed';

/** One read of GitHub. Anything but a parsed answer is null. */
function read(path, run = spawnSync) {
  const answered = run('gh', ['api', path], {
    encoding: 'utf8',
    timeout: 60_000,
    maxBuffer: 256 * 1024 * 1024,
  });
  if (answered.status !== 0) return null;
  try {
    return JSON.parse(answered.stdout);
  } catch {
    return null;
  }
}

/** The newest "What changed" check among a head's check runs, finished or not, or null. */
export function decidingCheck(checkRuns) {
  const runs = (checkRuns ?? []).filter((run) => run?.name === DECIDING_CHECK);
  return (
    runs.sort((a, b) => String(b.started_at ?? '').localeCompare(String(a.started_at ?? '')))[0] ??
    null
  );
}

/**
 * The reading itself, written once for both kinds of reader. Each `yield` is one path asked of GitHub; what
 * comes back is the parsed answer, or null when it could not be read.
 */
function* headStateSteps({ repository, sha }) {
  const listed =
    yield `repos/${repository}/commits/${sha}/check-runs?check_name=${encodeURIComponent(DECIDING_CHECK)}&filter=latest&per_page=100`;
  if (!listed || !Array.isArray(listed.check_runs)) return { state: 'unread' };
  const check = decidingCheck(listed.check_runs);
  // No run of ci.yml yet: nothing is green from it, light or not.
  if (!check) return { state: 'complete' };
  const url = check.html_url ?? null;
  const run = /\/actions\/runs\/(\d+)/.exec(url ?? '')?.[1] ?? null;
  // Queued or running: its notice, if it will have one, is not written yet. Not "complete".
  if (check.status !== 'completed')
    return { state: typeof check.status === 'string' ? 'pending' : 'unread', url, run };
  if (!check.output || typeof check.output.annotations_count !== 'number')
    return { state: 'unread', url, run };
  if (check.output.annotations_count === 0) return { state: 'complete', url, run };
  const annotations = yield `repos/${repository}/check-runs/${check.id}/annotations?per_page=100`;
  if (!Array.isArray(annotations)) return { state: 'unread', url, run };
  return {
    state: annotations.some((note) => note?.title === LIGHT_NOTICE_TITLE) ? 'light' : 'complete',
    url,
    run,
  };
}

function* lightHeadsSteps({ repository, limit = Infinity }) {
  const found = [];
  let unread = false;
  for (let page = 1; found.length < limit; page++) {
    const pulls =
      yield `repos/${repository}/pulls?state=open&base=${QUEUED_BRANCH}&per_page=100&page=${page}`;
    if (!Array.isArray(pulls)) {
      unread = true;
      break;
    }
    for (const pull of pulls) {
      if (found.length >= limit) break;
      // A draft cannot merge, and marking it ready starts a new run.
      if (pull?.draft !== false) continue;
      const sha = pull?.head?.sha;
      if (!/^[0-9a-f]{40}$/.test(sha ?? '')) {
        found.push({ number: pull?.number ?? null, state: 'unread' });
        continue;
      }
      found.push({ number: pull.number, sha, ...(yield* headStateSteps({ repository, sha })) });
    }
    if (pulls.length < 100) break;
  }
  // `unread` is "could not tell": a head that could not be read, or one whose check has not finished.
  // `listRead` is false when a page of the list itself could not be read.
  return {
    heads: found,
    unread: unread || found.some((head) => head.state === 'unread' || head.state === 'pending'),
    listRead: !unread,
  };
}

const answerNow = (steps, ask) => {
  let step = steps.next();
  while (!step.done) step = steps.next(ask(step.value));
  return step.value;
};
const answerLater = async (steps, ask) => {
  let step = steps.next();
  while (!step.done) step = steps.next(await ask(step.value));
  return step.value;
};

/** light, complete, pending or unread, for one head. `ask(path)` reads GitHub and answers null when it cannot. */
export const headState = (head, ask) => answerNow(headStateSteps(head), ask);
/** Every open, finished pull request into main with the state of its head. */
export const lightHeads = (options, ask) => answerNow(lightHeadsSteps(options), ask);
/** The same two readings for a reader that answers with a promise (the ruleset writer's). */
export const headStateAsync = (head, ask) => answerLater(headStateSteps(head), ask);
export const lightHeadsAsync = (options, ask) => answerLater(lightHeadsSteps(options), ask);

/** The command that runs a named head again, complete once the variable is off. */
export const rerunCommand = (head) =>
  head.run
    ? `env -u GH_TOKEN -u GITHUB_TOKEN gh run rerun ${head.run}`
    : `re-run the "${DECIDING_CHECK}" run of ${head.url ?? `pull request #${head.number}`} from its page`;

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const at = process.argv.indexOf('--limit');
  const limit = at > 0 ? Number(process.argv[at + 1]) : Infinity;
  const repository =
    process.env.GITHUB_REPOSITORY || 'Smarter-Software-PIQ/Smarter-Poker-Club-Arena';
  let requests = 0;
  const { heads, unread } = lightHeads({ repository, limit }, (path) => {
    requests += 1;
    return read(path);
  });
  const light = heads.filter((head) => head.state === 'light');
  for (const head of light)
    console.log(`LIGHT  #${head.number} ${head.sha}  re-run: ${rerunCommand(head)}`);
  for (const head of heads.filter((each) => each.state === 'pending'))
    console.log(
      `PENDING #${head.number} ${head.sha}  its "${DECIDING_CHECK}" has not finished: wait a minute and run this again`
    );
  for (const head of heads.filter((each) => each.state === 'unread'))
    console.log(`UNREAD #${head.number} ${head.sha ?? ''}`);
  console.log(
    `${heads.length} finished open pull request(s) read with ${requests} request(s): ${light.length} green from a light run${unread ? ', and something could not be read or has not finished' : ''}.`
  );
  process.exit(unread ? 3 : light.length ? 1 : 0);
}
