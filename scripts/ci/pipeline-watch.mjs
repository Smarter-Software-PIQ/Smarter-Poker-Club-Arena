#!/usr/bin/env node
/**
 * THE PIPELINE SAYS WHAT IS WRONG WITH IT (2026-12-30).
 *
 * At 1:42 PM Chicago #15179 reached main without the browser shards that would
 * have refused it. For two hours every pull request that ran them failed the
 * same tests, and each author looked for the fault in their own change. In the
 * same hours nobody was told that eight pull requests had lost their agents, or
 * that a merge took 34 minutes to reach players. Four answers, one file:
 *
 *   MainBreaksPullRequests   the same test fails on two pull requests that have
 *                            nothing in common, both merged with the same part of
 *                            main. The alert lists the merges that can have done
 *                            it, and each pull request is told once, in a comment.
 *   TestFailsByChance        a test failed and then passed on the same commit.
 *                            One row per test. scripts/ops/random-test-failures.mjs.
 *   PullRequestsLeftRed      red, conflicting, or passing with nobody to merge it, and
 *                            nobody has pushed or written for two hours. One list; a
 *                            head is announced once. The whole list is one issue:
 *                            waiting-pull-requests.mjs.
 *   PipelineIsSlower         a week is clearly slower than the week before it. Each
 *                            day's figures are one issue: speed-line.mjs.
 *   ClientPublicationIsSlow  a merge is not live after 20 minutes and nothing
 *                            newer is either.
 *   WorkflowRedOnMain        a workflow fails or never answers on main itself. The
 *                            detector is check-main-is-green.mjs; its issue carries
 *                            the job, step and error, and this makes each an alert,
 *                            again every day it stays red (2026-12-31).
 *
 * WHAT DOES NOT COUNT, for the first one:
 *   - one pull request, however often it fails;
 *   - two that share a commit (stacked branches) or a changed source file: their
 *     own change can be the common cause (#15172 and #15207, both HorseLogic);
 *   - a pull request that changes the failing test itself;
 *   - a run that passed when it was started again: only a run's last answer is read;
 *   - a test known to fail by chance, until a third pull request fails it;
 *   - a test that as many unrelated pull requests pass on the same main. A run whose
 *     log GitHub could not give counts as one that may have passed it (2027-01-01).
 *
 * It only watches. It starts, retries, merges, closes and publishes nothing; what it
 * writes is one comment and its own issues (lib/one-issue.mjs). The
 * state is the alert rows themselves (public.fn_record_operational_alert, which
 * never rewrites a payload), so an answer it could not read changes nothing.
 *
 * The hourly run also says when the monthly practice of the client undo is due
 * (undo-practice.mjs); another job, which can reach nothing, runs it.
 *
 * Run:  DATABASE_URL=... node scripts/ci/pipeline-watch.mjs event    a pull request's CI ended
 *       DATABASE_URL=... node scripts/ci/pipeline-watch.mjs hourly
 *       ... --dry   reads GitHub, remembers nothing, prints what it would record
 * Exit: 0 done, 3 COULD NOT TELL. GitHub is read with `gh` (GH_TOKEN).
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { attemptJobsPath, byChance, JOBS_A_PAGE } from '../ops/random-test-failures.mjs';
import { newestRunPerWorkflow } from './check-open-prs-are-green.mjs';
import { ghApiTextLater } from './lib/gh-text.mjs';
import { factsIn } from './lib/redWorkflowFacts.mjs';
import { clean, fileOf, testsInALog } from './lib/testsInALog.mjs';
import { MAIN_HEALTH_READER_LABEL } from './lib/workflowVerdicts.mjs';
import { CLOSED, FLEET_TASK_ID } from './merge-window-watch.mjs';
import { publisherJobKey } from './publisher-job-identity.mjs';
import { liveInstant } from './push-to-live-record.mjs';
import { issueRequest, readIssue, stateOf, writeIssue } from './lib/one-issue.mjs';
import { each, patiently } from './lib/patiently.mjs';
import * as speed from './speed-line.mjs';
import * as practice from './undo-practice.mjs';
import * as waiting from './waiting-pull-requests.mjs';

export const ALERTS = Object.freeze({
  main: { source: 'club-arena.pipeline.main', name: 'MainBreaksPullRequests', severity: 'warning' },
  chance: { source: 'club-arena.pipeline.chance', name: 'TestFailsByChance', severity: 'info' },
  left: { source: 'club-arena.pipeline.left-red', name: 'PullRequestsLeftRed', severity: 'info' },
  slow: {
    source: 'club-arena.pipeline.slow',
    name: 'ClientPublicationIsSlow',
    severity: 'warning',
  },
  slower: { source: 'club-arena.pipeline.speed', name: 'PipelineIsSlower', severity: 'warning' },
});
export const RED_WORKFLOW = Object.freeze({
  source: 'club-arena.pipeline.red-workflow',
  name: 'WorkflowRedOnMain',
  severity: 'warning',
});
export const UNKNOWN = 3;
/**
 * Every workflow of this repository shares one hourly allowance of GitHub requests,
 * the publisher included. One busy answer here takes about 230, so none is begun
 * when fewer than this are left: a watcher must not be what stops a release.
 */
export const REQUESTS_LEFT_FOR_OTHERS = 500;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** Two failures further apart than this are not taken for one cause. */
export const WINDOW_MS = 3 * HOUR;
/** Runs that ended this recently are news. A pending job can be displaced, so it is longer than one run. */
export const FRESH_MS = 20 * MINUTE;
export const RUNS_COMPARED = 14;
export const MAX_SUSPECTS = 15;
/** An alert whose tests nobody has failed for this long is over. */
export const UNSEEN_MS = 12 * HOUR;
export const LEFT_AFTER_MS = 2 * HOUR;
export const LEFT_WITHIN_MS = 72 * HOUR;
export const SLOW_AFTER_MS = 20 * MINUTE;
export const CHANCE_LOOKBACK_MS = 12 * HOUR;
const CHANCE_REMEMBERED_MS = 14 * 24 * HOUR;
/** Statuses that wait for something by design. A pull request that waits is not left behind. */
const WAITS = new Set(['Migration merge window', 'Laws pass on the merge with current main']);

const at = (instant) => Date.parse(instant ?? '');
const unique = (list) => [...new Set(list)];
const minutes = (ms) => Math.round(ms / MINUTE);

// -- 1. Main breaks pull requests --------------------------------------------

/** Files that say nothing about a common cause when two pull requests both change them. */
const NOT_A_CAUSE = (path) =>
  /^(docs|tests)\//.test(path) || /\.(test|spec)\.[cm]?[jt]sx?$/.test(path);
const sameFile = (path, file) => path === file || path.endsWith(`/${file}`);

/** Can one change be behind both? Null when nothing connects them. */
export function related(a, b) {
  if (a.pr === b.pr) return 'the same pull request';
  if (a.commits.some((sha) => b.commits.includes(sha))) return 'a shared commit';
  const file = a.files.find((path) => !NOT_A_CAUSE(path) && b.files.includes(path));
  return file ? `both change ${file}` : null;
}

/**
 * What main breaks. `runs`: { pr, main, failed, ran, commits, files }, each the
 * last answer of one CI run. `history`: commits of main, newest first, { sha, title }.
 * `unread`: how many runs could not be read. Each may have passed the test, so main is
 * named only when that could not change the answer.
 * Answers: [{ files, tests, prs, oldest, newest, after, suspects }], one per cause.
 */
export function whatMainBreaks({ runs, history, chance = new Set(), unread = 0 }) {
  const place = new Map(history.map(({ sha }, i) => [sha, history.length - i]));
  const placed = runs.filter((run) => place.has(run.main));
  const on = (run) => place.get(run.main);
  const byFile = new Map();
  for (const test of unique(placed.flatMap((run) => run.failed))) {
    const file = fileOf(test);
    const others = placed.filter((run) => !run.files.some((path) => sameFile(path, file)));
    const failing = others.filter((run) => run.failed.includes(test));
    const apart = failing.filter((a) => failing.some((b) => !related(a, b)));
    const prs = unique(apart.map((run) => run.pr));
    if (prs.length < (chance.has(test) ? 3 : 2)) continue;
    const oldest = Math.min(...apart.map(on));
    // Vitest names a passing file, Playwright a passing case.
    const passed = others.filter((run) => run.ran.includes(test) || run.ran.includes(file));
    const passing = passed.filter((run) => on(run) >= oldest && !prs.includes(run.pr));
    if (unique(passing.map((run) => run.pr)).length + unread >= prs.length) continue;
    const after = Math.max(0, ...passed.map(on).filter((p) => p < oldest));
    const seen = byFile.get(file) ?? { files: [file], tests: [], runs: [], oldest, after: 0 };
    seen.tests.push(test);
    seen.runs.push(...apart);
    seen.oldest = Math.min(seen.oldest, oldest);
    seen.after = Math.max(seen.after, after);
    byFile.set(file, seen);
  }
  const causes = [];
  // The narrowest range first: a wider one that holds it is the same cause.
  const width = (c) => (c.after ? c.oldest - c.after : Infinity);
  for (const found of [...byFile.values()].sort((a, b) => width(a) - width(b))) {
    if (found.after >= found.oldest) found.after = 0;
    const suspects = history
      .filter(({ sha }) => place.get(sha) <= found.oldest && place.get(sha) > found.after)
      .slice(0, MAX_SUSPECTS);
    const same = causes.find((cause) =>
      cause.suspects.some(({ sha }) => suspects.some((other) => other.sha === sha))
    );
    if (same) {
      same.files.push(...found.files);
      same.tests.push(...found.tests);
      same.runs.push(...found.runs);
    } else causes.push({ ...found, suspects });
  }
  const shaAt = new Map(history.map(({ sha }, i) => [history.length - i, sha]));
  return causes.map(({ files, tests, runs: failing, oldest, after, suspects }) => ({
    files: files.sort(),
    tests: tests.sort(),
    prs: unique(failing.map((run) => run.pr)).sort((a, b) => a - b),
    oldest: shaAt.get(oldest),
    newest: shaAt.get(Math.max(...failing.map(on))),
    after: shaAt.get(after) ?? null,
    suspects,
  }));
}

/** The open alert this cause belongs to: one of its merges is already named there. */
export const alreadyPaged = (cause, open) =>
  open.find(({ payload }) =>
    cause.suspects.some(({ sha }) => (payload.suspects ?? []).some((s) => s.sha === sha))
  );

/**
 * Is main repaired? Yes when a pull request merged with a newer main than any
 * the alert saw fail runs every test it names and passes. One that changes what
 * the suspects changed can be the repair itself, not yet on main.
 */
export function provesRepaired({ payload, run, history, suspectFiles }) {
  const place = (sha) => history.findIndex((commit) => commit.sha === sha);
  const mine = place(run.main);
  const theirs = place(payload.newest_main);
  if (mine < 0 || (theirs >= 0 && mine >= theirs)) return false;
  if (run.files.some((path) => !NOT_A_CAUSE(path) && suspectFiles.includes(path))) return false;
  if (run.failed.some((test) => payload.files.includes(fileOf(test)))) return false;
  // The very cases, not only their file: #15191 ran one part of a file and proved nothing.
  return payload.tests.every((test) => run.ran.includes(test) || run.ran.includes(fileOf(test)));
}

export const commentMarker = (key) => `<!-- main-breaks-pull-requests:${key} -->`;

/** What the author of an affected pull request is told, once. `alerts`: the open ones its run hit. */
export function commentFor({ alerts, pr, failed }) {
  const theirs = (test) => alerts.some(({ payload }) => payload.files.includes(fileOf(test)));
  const own = failed.filter((test) => !theirs(test));
  const others = unique(alerts.flatMap(({ payload }) => payload.pull_requests)).filter(
    (other) => other !== pr
  );
  const suspects = unique(
    alerts.flatMap(({ payload }) =>
      payload.suspects.map(({ sha, title }) => `- ${sha.slice(0, 10)} ${title}`)
    )
  );
  const list = (tests) => [
    ...tests.slice(0, 8).map((test) => `- \`${test}\``),
    ...(tests.length > 8 ? [`- and ${tests.length - 8} more`] : []),
  ];
  return [
    ...alerts.map(({ event_key: key }) => commentMarker(key)),
    '**Main is broken here, not this pull request.**',
    '',
    `These tests also fail on ${others.map((other) => `#${other}`).join(', ')}, which have nothing in common:`,
    '',
    ...list(failed.filter(theirs)),
    '',
    'The cause is most likely one of these merges, newest first:',
    '',
    ...suspects.slice(0, MAX_SUSPECTS),
    '',
    'Do not repair them here. The production alerts have it. When main is repaired, merge main into this branch.',
    ...(own.length
      ? ['', 'These failures are not explained by main; look at them here:', '', ...list(own)]
      : []),
  ].join('\n');
}

// -- 3. Pull requests left red -----------------------------------------------

/** Is anybody on it? `pr`: { draft, conflict, running, failing, pushedAt, spokeAt, claimedUntil, updatedAt }. */
export function isLeftRed(pr, now) {
  if (pr.draft || pr.running) return false;
  if (!pr.conflict && pr.failing.length === 0) return false;
  if (!(now - at(pr.updatedAt) <= LEFT_WITHIN_MS)) return false;
  if (at(pr.claimedUntil) > now) return false;
  const last = Math.max(at(pr.pushedAt), at(pr.spokeAt) || 0);
  return now - last >= LEFT_AFTER_MS; // an unread push time is NaN: never "left"
}

const headKey = ({ pr, head }) => `${pr}:${head}`;

/** `told`: every list already recorded. A head is announced once, whoever closed that row. */
export function decideLeftRed({ left, told, open }) {
  const before = new Set(told.flatMap(({ payload }) => (payload.pull_requests ?? []).map(headKey)));
  const fresh = left.filter((pr) => !before.has(headKey(pr)));
  const resolve = left.length === 0 || fresh.length > 0 ? open : [];
  if (fresh.length === 0) return { resolve, fire: null };
  const digest = createHash('sha256').update(fresh.map(headKey).sort().join('|')).digest('hex');
  return {
    resolve,
    fire: {
      key: `left-red:${digest.slice(0, 32)}`,
      payload: {
        pull_requests: left.map((pr) => ({ ...pr, new: fresh.includes(pr) })),
        effect:
          'nobody has pushed to or written on these for two hours; each is red, conflicts, or passes and waits for somebody to merge it',
        claim_first:
          'node scripts/agents/claim-branch.mjs claim --branch <branch> --feature "PR <number>" --pr <number>; refused means another agent has it (docs/BRANCH-CLAIMS.md)',
      },
    },
  };
}

// -- 4. A slow publication ---------------------------------------------------

/**
 * `runs`: publisher push runs, newest first, { id, sha, createdAt, status, conclusion, jobs }.
 * A publication ships main as it is when its first job starts, so a live one
 * covers every merge before that. A run ended by its lane shipped in a newer one.
 */
export function publications(runs, now) {
  let coveredTo = 0;
  let live = null;
  const waiting = [];
  for (const run of runs) {
    if (run.conclusion === 'cancelled') continue;
    const first = run.jobs.find((job) => job.name === 'publish-needed');
    const origin = run.jobs.filter((job) => publisherJobKey(job.name) === 'publish-to-origin');
    const queued = origin[0]
      ? minutes((at(origin[0].started_at) || now) - at(origin[0].created_at))
      : null;
    const shipped = origin.length ? liveInstant({ jobs: run.jobs }) : { published: false };
    if (shipped.published) {
      if (at(first?.started_at) > coveredTo) {
        coveredTo = at(first.started_at);
        live = {
          run: run.id,
          sha: run.sha,
          merge_to_live: minutes(at(shipped.liveAt) - at(run.createdAt)),
          origin_queued: queued,
        };
      }
    } else if (run.conclusion !== 'success') waiting.push({ ...run, origin_queued: queued });
  }
  const late = waiting
    .filter((run) => at(run.createdAt) > coveredTo && now - at(run.createdAt) > SLOW_AFTER_MS)
    .map((run) => ({
      run: run.id,
      sha: run.sha,
      merged_at: run.createdAt,
      minutes: minutes(now - at(run.createdAt)),
      state: run.conclusion ?? run.status,
      origin_queued: run.origin_queued,
      waits_on: unique(
        run.jobs.filter((j) => j.status !== 'completed').map((j) => `${clean(j.name)}: ${j.status}`)
      ).slice(0, 5),
    }));
  return { coveredTo, live, late };
}

export function decideSlow({ coveredTo, late }, open) {
  const resolve = open.filter(({ payload }) => at(payload.merged_at) <= coveredTo);
  const oldest = late.at(-1);
  if (!oldest || open.length > resolve.length) return { resolve, fire: null };
  return {
    resolve,
    fire: {
      key: `slow:${oldest.run}`,
      payload: {
        ...oldest,
        also_waiting: late
          .slice(0, -1)
          .map(({ run, sha, minutes: m }) => ({ run, sha, minutes: m })),
        effect: `merged ${oldest.minutes} minutes ago and not live, and nothing newer is live either`,
        check_first: `gh run view ${oldest.run}`,
      },
    },
  };
}

// -- 2. Tests that fail by chance --------------------------------------------

/** One row per test. The same failure is never recorded twice; one after its row was closed opens a new one. */
export function decideChance({ seen, rows }) {
  const out = [];
  for (const [test, { failedAt, url, run }] of seen) {
    const known = rows
      .filter(({ payload }) => payload.test === test)
      .sort((a, b) => at(b.last_received_at) - at(a.last_received_at))[0];
    if (known && at(known.last_received_at) >= at(failedAt)) continue;
    const digest = createHash('sha256').update(test).digest('hex').slice(0, 32);
    const again = known && CLOSED.includes(known.investigation_status);
    out.push({
      key: known && !again ? known.event_key : `chance:${digest}${again ? `:${run}` : ''}`,
      payload: {
        test,
        seen: url,
        effect:
          'it failed and then passed on the same commit: any pull request can lose a run to it',
        fix: 'find the cause and list it in docs/ops/random-test-failures.md; never add a retry',
      },
    });
  }
  return out;
}

// -- 5. A workflow that is red on main itself ----------------------------------

const episode = ({ workflow, kind, event }) => [workflow, kind, event ?? ''].join('|');

/**
 * One alert for each workflow the detector names, open until it is named no more.
 * An alert somebody closed while the workflow stays red comes back a day later.
 * `rows`: every firing row of the last 30 days; `open`: the ones nobody has closed.
 */
export function decideRedWorkflows({ facts, rows, open, now }) {
  const named = new Set(facts.map(episode));
  const resolve = open.filter(({ payload }) => !named.has(episode(payload)));
  const fire = [];
  for (const fact of facts) {
    if (open.some(({ payload }) => episode(payload) === episode(fact))) continue;
    const last = Math.max(
      ...rows
        .filter(({ payload }) => episode(payload) === episode(fact) && payload.since === fact.since)
        .map((row) => at(row.last_received_at))
    );
    if (now - last < 24 * HOUR) continue;
    const digest = createHash('sha256').update(episode(fact)).digest('hex').slice(0, 24);
    const day = Number.isFinite(last) ? `:${new Date(now).toISOString().slice(0, 10)}` : '';
    fire.push({
      key: `red-workflow:${digest}:${fact.since}${day}`,
      payload: {
        ...fact,
        effect:
          fact.kind === 'starved'
            ? 'it keeps starting on main and is always ended before it answers: whatever it checks is unchecked'
            : 'it fails on main itself: whatever it checks or does is not checked or done',
        fix: 'read `why`, run `look`, repair the cause on main; `again` asks the audit for a new answer',
      },
    });
  }
  return { resolve, fire };
}

// -- GitHub ------------------------------------------------------------------

const run = promisify(execFile);
const REPO = process.env.GITHUB_REPOSITORY || 'Smarter-Software-PIQ/Smarter-Poker-Club-Arena';

const gh = (args) =>
  patiently(
    async () => (await run('gh', ['api', ...args], { maxBuffer: 1 << 28, timeout: 60_000 })).stdout
  );
export const github = {
  json: async (path) => JSON.parse(await gh([`repos/${REPO}/${path}`])),
  any: async (path) => JSON.parse(await gh([path])),
  /** A file of a branch as it is, of any size. */
  raw: (path) => gh(['-H', 'Accept: application/vnd.github.raw', `repos/${REPO}/${path}`]),
  // A log is not JSON: the hosted gh refuses its colour codes when it is asked the plain way.
  text: (path) => patiently(() => ghApiTextLater(`repos/${REPO}/${path}`)),
  // Asking this costs none of them.
  requestsLeft: async () => JSON.parse(await gh(['rate_limit'])).resources.core.remaining,
  comment: (pr, body) =>
    gh(['-X', 'POST', `repos/${REPO}/issues/${pr}/comments`, '-f', `body=${body}`]),
  issues: issueRequest(REPO),
};
const HUB = 'Smarter-Poker/Smarter-Poker-World-Hub';

const instant = (ms) => `${new Date(ms).toISOString().slice(0, 19)}Z`;
const ENDED_RED = ['failure', 'timed_out'];
/** Jobs that only repeat what another job said. */
const REPEATS = /^(Draft run of|What this run verified|End this run|CSS Beat E2E)/;

const whyUnread = (error) =>
  String(error?.stderr || error?.message || error)
    .trim()
    .split('\n')[0];

/** A refusal from GitHub names neither the run nor the job, so the log is named here. */
async function readLog(api, job) {
  try {
    return testsInALog(await api.text(`actions/jobs/${job.id}/logs`));
  } catch (error) {
    throw new Error(`the log of job ${job.id} (${clean(job.name)}): ${whyUnread(error)}`);
  }
}

/** One CI run as `whatMainBreaks` reads it, or null when it belongs to no open pull request. */
async function readRun(api, ci, wanted) {
  const pull = (await api.json(`commits/${ci.head_sha}/pulls`)).find(
    (one) => one.state === 'open' && one.base.ref === 'main'
  );
  if (!pull) return null;
  const { jobs } = await api.json(`actions/runs/${ci.id}/jobs?per_page=100`);
  const read = await each(jobs.filter(wanted), (job) => readLog(api, job));
  const failed = unique(read.flatMap((log) => log.failed));
  const [commits, files] = await Promise.all([
    api.json(`pulls/${pull.number}/commits?per_page=100`),
    api.json(`pulls/${pull.number}/files?per_page=100`),
  ]);
  return {
    id: ci.id,
    pr: pull.number,
    main: read.find((log) => log.main)?.main ?? null,
    failed,
    ran: unique(read.flatMap((log) => log.ran)).filter((test) => !failed.includes(test)),
    commits: commits.map(({ sha }) => sha),
    files: files.map(({ filename }) => filename),
  };
}
const failedJob = (job) => ENDED_RED.includes(job.conclusion) && !REPEATS.test(job.name);

async function watchMain(api, store, now) {
  const { workflow_runs: all } = await api.json(
    `actions/workflows/ci.yml/runs?event=pull_request&status=completed&created=%3E${instant(now - WINDOW_MS)}&per_page=100`
  );
  const fresh = (ci) => now - at(ci.updated_at) <= FRESH_MS;
  const red = all.filter((ci) => ci.conclusion === 'failure');
  const open = await store.open(ALERTS.main);
  const green = open.length ? all.filter((ci) => ci.conclusion === 'success' && fresh(ci)) : [];
  if (!red.some(fresh) && green.length === 0) return;
  const history = (await api.json('commits?sha=main&per_page=100')).map(({ sha, commit }) => ({
    sha,
    title: clean(commit.message.split('\n')[0]),
  }));

  // One run GitHub cannot give hides only itself. On January 1, 2027 one missing log
  // left every pull request of the next 19 minutes without an answer.
  const unread = [];
  let asked = 0;
  const readOne = async (ci, wanted) => {
    asked += 1;
    try {
      return await readRun(api, ci, wanted);
    } catch (error) {
      unread.push(ci.id);
      console.log(`run ${ci.id} was not read, the next one asks again: ${whyUnread(error)}`);
      return null;
    }
  };
  // One at a time: each asks for up to eight things at once itself.
  const read = [];
  for (const ci of red.filter(fresh)) {
    const one = await readOne(ci, failedJob);
    if (one?.failed.length) read.push(one);
  }
  const paged = (test) => open.some(({ payload }) => payload.files.includes(fileOf(test)));
  if (read.some((one) => one.failed.some((test) => !paged(test)))) {
    for (const ci of red.filter((one) => !fresh(one)).slice(0, RUNS_COMPARED)) {
      const one = await readOne(ci, failedJob);
      if (one?.failed.length) read.push(one);
    }
    const chance = new Set(
      (await store.recent(ALERTS.chance, now - CHANCE_REMEMBERED_MS)).map((r) => r.payload.test)
    );
    for (const cause of whatMainBreaks({ runs: read, history, chance, unread: unread.length })) {
      if (cause.files.every((file) => open.some((o) => o.payload.files.includes(file)))) continue;
      if (alreadyPaged(cause, open)) continue;
      const key = `main:${cause.oldest.slice(0, 12)}:${createHash('sha256').update(cause.files.join('|')).digest('hex').slice(0, 12)}:${Math.max(...read.map((one) => one.id))}`;
      const payload = {
        pull_requests: cause.prs,
        files: cause.files,
        tests: cause.tests.slice(0, 40),
        oldest_main: cause.oldest,
        newest_main: cause.newest,
        passed_before: cause.after,
        suspects: cause.suspects,
        effect: 'main fails these tests on every pull request that runs them, whatever it changes',
        fix: 'repair main, or undo the merge that did it; the authors have been told it is not theirs',
      };
      await store.fire(ALERTS.main, key, payload);
      open.push({ event_key: key, payload, isNew: true });
    }
  }

  const place = (sha) => history.findIndex((commit) => commit.sha === sha);
  const told = new Map();
  for (const alert of open) {
    const { event_key: key, payload } = alert;
    const hit = read.filter(
      (one) =>
        one.failed.some((test) => payload.files.includes(fileOf(test))) &&
        !payload.files.some((file) => one.files.some((path) => sameFile(path, file)))
    );
    if (hit.length && !alert.isNew) await store.fire(ALERTS.main, key, payload); // seen again: last_received_at
    const cause = place(payload.oldest_main);
    for (const one of hit) {
      // Merged with a main from before the break: whatever this is, it is not that.
      if (place(one.main) < 0 || (cause >= 0 && place(one.main) > cause)) continue;
      const about = told.get(one.pr) ?? { alerts: [], failed: [] };
      about.alerts = unique([...about.alerts, alert]);
      about.failed = unique([...about.failed, ...one.failed]);
      told.set(one.pr, about);
    }
  }
  // One comment while main is broken, however many more of its tests turn out to be.
  const markers = open.map(({ event_key: key }) => commentMarker(key));
  for (const [pr, about] of told) {
    const comments = await api.json(`issues/${pr}/comments?per_page=100`);
    const said = comments.some(
      ({ body, user }) => user?.type === 'Bot' && markers.some((marker) => body?.includes(marker))
    );
    if (!said) await store.say(api, pr, commentFor({ pr, ...about }));
  }

  for (const ci of green) {
    const left = open.filter((alert) => !alert.isNew && !alert.done);
    if (left.length === 0) break;
    const one = await readOne(
      ci,
      (job) => job.conclusion === 'success' && /tests?\b|beat|shard|engine/i.test(job.name)
    );
    if (!one) continue;
    for (const alert of left) {
      const repaired = (suspectFiles) =>
        provesRepaired({ payload: alert.payload, run: one, history, suspectFiles });
      if (!repaired([])) continue;
      const suspectFiles = (
        await each(alert.payload.suspects, ({ sha }) => api.json(`commits/${sha}`))
      ).flatMap((commit) => (commit.files ?? []).map(({ filename }) => filename));
      if (!repaired(suspectFiles)) continue;
      alert.done = true;
      await store.resolve(ALERTS.main, alert, { proved_by: `#${one.pr} on main ${one.main}` });
    }
  }
  // What was read is recorded first. More than a quarter unread is not an answer.
  if (unread.length * 4 > asked) throw new Error(`${unread.length} of ${asked} runs were not read`);
}

async function watchPublications(api, store, now) {
  const { workflow_runs: all } = await api.json(
    'actions/workflows/publish-club-arena.yml/runs?branch=main&event=push&per_page=40'
  );
  const runs = [];
  for (const one of all) {
    if (one.conclusion === 'cancelled') continue;
    const { jobs } = await api.json(`actions/runs/${one.id}/jobs?per_page=100`);
    runs.push({
      id: one.id,
      sha: one.head_sha,
      createdAt: one.created_at,
      status: one.status,
      conclusion: one.conclusion,
      jobs,
    });
    // Everything older is in the newest live one.
    if (publications(runs, now).live) break;
  }
  const answer = publications(runs, now);
  if (answer.live)
    console.log(
      `live: publication ${answer.live.run}, ${answer.live.merge_to_live} min from merge; publish-to-origin queued ${answer.live.origin_queued} min`
    );
  const { resolve: over, fire } = decideSlow(answer, await store.open(ALERTS.slow));
  for (const alert of over) await store.resolve(ALERTS.slow, alert, { live: answer.live });
  if (fire) await store.fire(ALERTS.slow, fire.key, fire.payload);
}

/** What failed in one attempt of a run and passed in the next, on the same commit. */
/** Every job of one attempt. */
export async function attemptJobs(api, run, attempt) {
  const all = [];
  for (let page = 1; ; page += 1) {
    const { jobs } = await api.json(attemptJobsPath(run, attempt, page));
    all.push(...jobs);
    if (jobs.length < JOBS_A_PAGE) return all;
  }
}

async function readAttempts(api, ci, seen) {
  const attempts = [];
  for (let n = 1; n <= ci.run_attempt; n += 1) attempts.push(await attemptJobs(api, ci.id, n));
  for (let n = 1; n < attempts.length; n += 1)
    for (const job of byChance(attempts[n - 1], attempts[n])) {
      const { failed } = await readLog(api, job);
      for (const test of failed.slice(0, 5)) {
        const known = seen.get(test);
        if (!(at(known?.failedAt) >= at(job.completed_at)))
          seen.set(test, { failedAt: job.completed_at, url: job.html_url, run: ci.id });
      }
    }
}

async function watchChance(api, store, now) {
  const seen = new Map();
  const all = [];
  for (let page = 1; page <= 5; page += 1) {
    const { workflow_runs: more } = await api.json(
      `actions/workflows/ci.yml/runs?event=pull_request&created=${instant(now - CHANCE_LOOKBACK_MS)}..${instant(now)}&per_page=100&page=${page}`
    );
    all.push(...more);
    if (more.length < 100) break;
  }
  // One still running has no last answer yet, and GitHub fails to list the jobs of some of them.
  const again = all.filter((one) => one.run_attempt > 1 && one.status === 'completed');
  const unread = [];
  await each(again, async (ci) => {
    try {
      await readAttempts(api, ci, seen);
    } catch (error) {
      unread.push(ci.id);
      console.log(`run ${ci.id} was not read, the next hour asks again: ${whyUnread(error)}`);
    }
  });
  const rows = await store.recent(ALERTS.chance, now - 60 * 24 * HOUR);
  for (const { key, payload } of decideChance({ seen, rows }))
    await store.fire(ALERTS.chance, key, payload);
  // What was read is recorded first. More than a quarter unread is not an answer.
  if (unread.length * 4 > again.length)
    throw new Error(`${unread.length} of ${again.length} runs were not read`);
}

/** Live branch claims (docs/BRANCH-CLAIMS.md): branch -> when it ends. */
async function claims(api, branches) {
  const files = await api.json('contents/claims?ref=agent-claims');
  const wanted = new Set(branches.map((branch) => `${branch.replaceAll('/', '__')}.json`));
  const read = await each(
    files.filter(({ name }) => wanted.has(name)),
    async ({ name }) => {
      const file = await api.json(`contents/claims/${encodeURIComponent(name)}?ref=agent-claims`);
      return JSON.parse(Buffer.from(file.content, 'base64').toString('utf8'));
    }
  );
  return new Map(read.map((claim) => [claim.branch, claim.expiresAt]));
}

/** GitHub works out whether a pull request merges when it is asked, and answers null until it knows. */
async function readPull(api, number) {
  const one = await api.json(`pulls/${number}`);
  if (one.mergeable !== null) return one;
  await new Promise((done) => setTimeout(done, 3000));
  return api.json(`pulls/${number}`);
}

/** When every required check of a head passed. Two requests, so it is asked last. */
async function readGreen(api, sha, statuses, required) {
  const checks = [];
  for (let page = 1; page <= 5; page += 1) {
    const { check_runs: more } = await api.json(
      `commits/${sha}/check-runs?per_page=100&page=${page}`
    );
    checks.push(...more);
    if (more.length < 100) break;
  }
  return waiting.greenSince({ required, checks, statuses });
}

async function watchLeftRed(api, store, now) {
  const all = [];
  for (let page = 1; page <= 10; page += 1) {
    const more = await api.json(
      `pulls?state=open&base=main&sort=updated&direction=desc&per_page=100&page=${page}`
    );
    all.push(...more);
    if (more.length < 100) break;
  }
  const recent = (pr) => now - at(pr.updated_at) <= LEFT_WITHIN_MS;
  const pulls = all.filter((pr) => !pr.draft && recent(pr));
  const required = (await api.json('rules/branches/main'))
    .filter(({ type }) => type === 'required_status_checks')
    .flatMap(({ parameters }) => parameters.required_status_checks.map(({ context }) => context));
  const claimed = await claims(
    api,
    pulls.map((pr) => pr.head.ref)
  );
  const states = await each(pulls, async (pr) => {
    const [one, { workflow_runs: runs }, status, comments] = await Promise.all([
      readPull(api, pr.number),
      api.json(`actions/runs?head_sha=${pr.head.sha}&per_page=100`),
      api.json(`commits/${pr.head.sha}/status?per_page=100`),
      api.json(`issues/${pr.number}/comments?per_page=100&since=${instant(now - LEFT_AFTER_MS)}`),
    ]);
    const own = runs.filter((ci) => ['pull_request', 'pull_request_target'].includes(ci.event));
    const red = newestRunPerWorkflow(own).filter((ci) => ENDED_RED.includes(ci.conclusion));
    const state = {
      pull: pr,
      red,
      draft: pr.draft,
      held: waiting.isHeld(pr),
      armed: Boolean(one.auto_merge),
      conflict: one.mergeable === null ? null : one.mergeable === false,
      running: own.some((ci) => ci.status !== 'completed'),
      failing: [
        // A workflow file that is no longer on main names its run after the pull request.
        ...red.map((ci) => clean(ci.name === pr.title ? ci.path?.split('/').pop() : ci.name)),
        ...status.statuses
          .filter((s) => ['failure', 'error'].includes(s.state) && !WAITS.has(s.context))
          .map((s) => clean(s.context)),
      ],
      // The first run of a head starts with its push; a commit's own date can be older.
      pushedAt: own.map((ci) => ci.created_at).sort()[0] ?? one.created_at,
      spokeAt: comments
        .filter(({ user }) => user?.type !== 'Bot')
        .map(({ created_at: said }) => said)
        .sort()
        .at(-1),
      claimedUntil: claimed.get(pr.head.ref),
      updatedAt: pr.updated_at,
    };
    // Asked only of one that nothing else already explains.
    const sure = { ...state, greenSince: state.pushedAt };
    if (waiting.isWaitingToMerge(sure, now, LEFT_AFTER_MS))
      state.greenSince = await readGreen(api, pr.head.sha, status.statuses, required);
    return state;
  });
  const isReady = (pr) => waiting.isWaitingToMerge(pr, now, LEFT_AFTER_MS);
  const found = states.filter((pr) => isLeftRed(pr, now) || isReady(pr));
  const told = await store.recent(ALERTS.left, now - 2 * LEFT_WITHIN_MS);
  const before = new Set(told.flatMap(({ payload }) => (payload.pull_requests ?? []).map(headKey)));
  const left = [];
  const listed = [];
  for (const state of found) {
    const { pull, red, conflict, failing, pushedAt } = state;
    const ready = isReady(state);
    if (!state.held)
      listed.push({
        pr: pull.number,
        title: pull.title,
        branch: clean(pull.head.ref),
        kind: ready ? 'ready' : conflict ? 'conflict' : 'red',
        hours: waiting.hoursSince(ready ? state.greenSince : pushedAt, now),
        failing,
      });
    const row = {
      pr: pull.number,
      head: pull.head.sha,
      branch: clean(pull.head.ref),
      title: clean(pull.title),
      hours_since_push: Math.round((now - at(pushedAt)) / HOUR),
      conflict: conflict === true,
      ...(ready ? { ready: true, passed_at: state.greenSince } : {}),
      failing,
    };
    if (!before.has(headKey(row))) {
      row.jobs = [];
      for (const ci of red.slice(0, 3)) {
        const { jobs } = await api.json(`actions/runs/${ci.id}/jobs?per_page=100`);
        for (const job of jobs.filter(failedJob).slice(0, 3)) {
          const step = job.steps?.find((s) => s.conclusion === 'failure')?.name;
          const said = { job: clean(job.name), step: clean(step) };
          try {
            row.jobs.push({ ...said, tests: (await readLog(api, job)).failed.slice(0, 3) });
          } catch (error) {
            // The head is announced once: it is told without its tests, never not at all.
            row.jobs.push({ ...said, tests: [], unread: whyUnread(error) });
          }
        }
      }
    }
    left.push(row);
  }
  const ready = listed.filter(({ kind }) => kind === 'ready').length;
  console.log(
    `${left.length - ready} of ${pulls.length} pull requests of the last three days are left red, ${ready} pass and wait to be merged`
  );
  const { resolve: over, fire } = decideLeftRed({
    left,
    told,
    open: await store.open(ALERTS.left),
  });
  for (const alert of over)
    await store.resolve(ALERTS.left, alert, fire ? { replaced_by: fire.key } : {});
  if (fire) await store.fire(ALERTS.left, fire.key, fire.payload);

  const old = all
    .filter((pr) => !recent(pr) && !waiting.isHeld(pr))
    .map((pr) => ({
      pr: pr.number,
      title: pr.title,
      days: Math.floor((now - at(pr.updated_at)) / (24 * HOUR)),
    }));
  const held = all.flatMap((pr) => {
    const why = waiting.whyHeldIsListed(pr, now);
    if (!why) return [];
    return [{ pr: pr.number, title: pr.title, hours: waiting.hoursSince(pr.created_at, now), why }];
  });
  console.log(`${held.length} held pull requests have nobody looking at them`);
  await store.issue(api, {
    label: waiting.LABEL,
    issue: await readIssue(api.issues, waiting.LABEL),
    title: waiting.TITLE,
    body: waiting.waitingBody({ rows: listed, held, old, repo: REPO }),
    open: listed.length + held.length + old.length > 0,
  });
}

async function watchRedWorkflows(api, store, now) {
  const issues = await api.json(
    `issues?state=open&labels=${MAIN_HEALTH_READER_LABEL}&per_page=100`
  );
  const mine = issues.filter(
    ({ user, pull_request: pull }) => !pull && user?.login === 'github-actions[bot]'
  );
  const read = mine.map(({ body }) => factsIn(body));
  if (read.includes(null)) throw new Error('the main-health issue could not be read');
  const { resolve: over, fire } = decideRedWorkflows({
    facts: read.flat(),
    rows: await store.recent(RED_WORKFLOW, now - 30 * 24 * HOUR),
    open: await store.open(RED_WORKFLOW),
    now,
  });
  for (const alert of over) await store.resolve(RED_WORKFLOW, alert, {});
  for (const { key, payload } of fire) await store.fire(RED_WORKFLOW, key, payload);
}

async function expireUnseen(store, now) {
  for (const alert of await store.open(ALERTS.main))
    if (now - at(alert.last_received_at) > UNSEEN_MS)
      await store.resolve(ALERTS.main, alert, {
        reason: 'no pull request failed them for 12 hours',
      });
}

/** Yesterday's line, and any day a run missed (speed-line.mjs). */
async function watchSpeed(api, store, now) {
  const issue = await readIssue(api.issues, speed.LABEL);
  const kept = stateOf(issue);
  const { total_count: queued } = await api.json('actions/runs?status=queued&per_page=1');
  const measured = [];
  const unread = [];
  for (const day of speed.daysMissing(kept?.rows ?? [], now).slice(0, speed.DAYS_AT_ONCE)) {
    try {
      measured.push(await speed.measureDay(api, day, { repo: REPO, hub: HUB }));
    } catch (error) {
      unread.push(`${day}: ${String(error?.stderr || error?.message || error).trim()}`);
    }
  }
  const state = speed.addLines(kept, { measured, waiting: queued, now });
  const today = speed.dayOf(now);
  const compared = speed.compareWeeks(state.rows, today);
  for (const row of measured) console.log(`speed of ${row.day}: ${JSON.stringify(row)}`);
  await store.issue(api, {
    label: speed.LABEL,
    issue,
    title: speed.TITLE,
    body: speed.speedBody({ ...state, compared }),
    state,
    open: true,
  });
  const { resolve: over, fire } = speed.decideSlower({
    compared,
    open: await store.open(ALERTS.slower),
    today,
  });
  for (const alert of over) await store.resolve(ALERTS.slower, alert, { compared });
  if (fire) await store.fire(ALERTS.slower, fire.key, fire.payload);
  // What was read is written first. The next hour asks for the rest.
  if (unread.length) throw new Error(`not measured: ${unread.join('; ')}`);
}

/** Says that the monthly drill is due, and opens its issue when 35 days pass without a pass. */
async function watchUndoPractice(api, store, now) {
  const issue = await readIssue(api.issues, practice.LABEL);
  const state = stateOf(issue);
  store.output('undo_due', String(practice.isDue(state, now)));
  if (practice.isOverdue(state, now) && issue.state === 'closed')
    await store.issue(api, {
      label: practice.LABEL,
      issue,
      title: practice.TITLE,
      body: practice.practiceBody(state, true),
      state,
      open: true,
    });
}

/** Asked in the hourly run after the others: what these two learn is kept in an issue. */
const KEPT_IN_ISSUES = [watchUndoPractice, watchSpeed];

// -- The production alerts ---------------------------------------------------

export function alertStore(query, log = console.log) {
  const record = async ({ source, name, severity }, key, status, payload) => {
    const { rows } = await query(
      'SELECT public.fn_record_operational_alert($1,$2,$3,$4,$5,$6::jsonb) AS id',
      [
        source,
        key,
        name,
        status,
        status === 'firing' ? severity : 'info',
        JSON.stringify({ target_task_id: FLEET_TASK_ID, ...payload }),
      ]
    );
    if (!(Number(rows[0]?.id) > 0)) throw new Error('operational inbox returned no receipt');
    log(`${status}: operational alert ${rows[0].id} (${name}, ${key})`);
  };
  const recent = async ({ source, name }, since) =>
    (
      await query(
        `SELECT event_key, status, investigation_status, payload, last_received_at::text
           FROM public.operational_alert_events
          WHERE source = $1 AND alertname = $2 AND last_received_at > $3
          ORDER BY id DESC LIMIT 500`,
        [source, name, new Date(since).toISOString()]
      )
    ).rows;
  return {
    recent: async (alert, since) =>
      (await recent(alert, since)).filter(({ status }) => status === 'firing'),
    open: async (alert) => {
      const rows = await recent(alert, Date.now() - 30 * 24 * HOUR);
      const over = new Set(
        rows.filter((r) => r.status === 'resolved').map((r) => r.payload.resolves)
      );
      return rows.filter(
        (r) =>
          r.status === 'firing' &&
          !CLOSED.includes(r.investigation_status) &&
          !over.has(r.event_key)
      );
    },
    fire: (alert, key, payload) => record(alert, key, 'firing', payload),
    resolve: (alert, { event_key: key }, facts) =>
      record(alert, `${key}:resolved`, 'resolved', { resolves: key, ...facts }),
    say: async (api, pr, body) => {
      await api.comment(pr, body);
      log(`told #${pr}`);
    },
    issue: async (api, spec) => log(`${spec.label}: ${await writeIssue(api.issues, spec)}`),
    output: (name, value) => {
      log(`${name}: ${value}`);
      if (process.env.GITHUB_OUTPUT)
        appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`);
    },
  };
}

/** Remembers nothing and writes nothing: what a first run would record. */
const dryStore = {
  recent: async () => [],
  open: async () => [],
  fire: async ({ name }, key, payload) =>
    console.log(`WOULD FIRE ${name} ${key}\n${JSON.stringify(payload, null, 1)}`),
  resolve: async ({ name }, { event_key: key }) => console.log(`WOULD RESOLVE ${name} ${key}`),
  say: async (_api, pr, body) => console.log(`WOULD TELL #${pr}\n${body}\n`),
  issue: async (_api, { label, open, body }) =>
    console.log(`WOULD WRITE ${label} (${open ? 'open' : 'closed'})\n${body}\n`),
  output: (name, value) => console.log(`WOULD SAY ${name}=${value}`),
};

export const MODES = {
  event: [watchMain, watchPublications],
  hourly: [expireUnseen, watchRedWorkflows, watchPublications, watchChance, watchLeftRed],
};

/** Each question is asked even when another could not be answered. */
export async function watch(mode, { api = github, store, now = Date.now() }) {
  let clear = true;
  const questions = mode === 'hourly' ? [...MODES.hourly, ...KEPT_IN_ISSUES] : MODES[mode];
  for (const question of questions) {
    try {
      if (question !== expireUnseen && (await api.requestsLeft()) < REQUESTS_LEFT_FOR_OTHERS)
        throw new Error(
          'too few GitHub requests are left this hour; they are kept for the releases'
        );
      await (question === expireUnseen ? question(store, now) : question(api, store, now));
    } catch (error) {
      clear = false;
      console.log(`COULD NOT TELL (${question.name}): ${whyUnread(error)}`);
    }
  }
  return clear;
}

async function main(argv) {
  const mode = argv[0];
  if (!MODES[mode]) throw new Error('usage: pipeline-watch.mjs event | hourly [--dry]');
  if (argv.includes('--dry')) return watch(mode, { store: dryStore });
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is missing');
  let Client;
  try {
    ({ Client } = createRequire(process.cwd() + '/')('pg'));
  } catch {
    ({ Client } = createRequire(import.meta.url)('pg'));
  }
  const ca = readFileSync(new URL('./certificates/supabase-prod-ca-2021.crt', import.meta.url));
  // An sslmode in the address would replace the check of the certificate below.
  const address = new URL(process.env.DATABASE_URL);
  for (const key of ['sslmode', 'ssl', 'sslrootcert']) address.searchParams.delete(key);
  const db = new Client({
    connectionString: address.toString(),
    ssl: { rejectUnauthorized: true, ca },
  });
  await db.connect();
  try {
    await db.query("SET statement_timeout = '20s'");
    return await watch(mode, { store: alertStore((text, values) => db.query(text, values)) });
  } finally {
    await db.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2))
    .then((clear) => {
      if (!clear) process.exitCode = UNKNOWN;
    })
    .catch((error) => {
      console.log(`COULD NOT TELL: ${error?.message ?? error}`);
      process.exitCode = UNKNOWN;
    });
}
