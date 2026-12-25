#!/usr/bin/env node
/**
 * ONE PUSH-TO-LIVE RECORD PER PULL REQUEST PER CLIENT PUBLICATION (2026-12-25).
 *
 * On 2026-12-24/25 a simple UI change took an hour from push to live and
 * nothing in the repository could say where the hour went: the figures had to
 * be dug out by hand, one pull request at a time (41 of 70 pull requests had
 * needed more than one CI run; publications waited 16 to 40 minutes for a
 * runner). A slowdown nobody measures is found by the owner.
 *
 * push-to-live-record.yml runs this ONCE after each completed "Publish Club
 * Arena" run. When that run put a client on the origin, it writes one record
 * for every pull request the publication carried, computed from GitHub's own
 * records for the exact commits:
 *
 *   first push, final push  the branch activity GitHub recorded for the pull
 *                           request's own commits
 *   opened, merged          the pull request
 *   CI runs, attempts       the CI workflow's runs on that branch
 *   green                   the moment the last REQUIRED check run ended on the
 *                           merged head (GitHub says which checks are required;
 *                           the CI workflow itself is often cancelled by the
 *                           merge while optional jobs still run, as on #14430)
 *   publish started, live   the publisher run, and the moment its "Verify the
 *                           origin serves this bundle" step ended
 *
 * It is an observer (CLAUDE.md 10.85, HARDENING.md): no timer, no retry of a
 * release, nothing dispatched. It never reads pull request content into a
 * shell, and it cannot fail a publication, which has already ended.
 *
 * An instant GitHub did not give is null and reads "not measured"; it is never
 * filled in from another instant (CLAUDE.md 10.86).
 *
 *   node scripts/ci/push-to-live-record.mjs measure --out <jsonl> --alert <json>
 *   node scripts/ci/push-to-live-record.mjs store --new <jsonl>
 */
import { execFile } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { BUDGETED_KIND, BUDGET_MINUTES } from './push-to-live-budgets.mjs';
import { publisherJobKey } from './publisher-job-identity.mjs';
import { PROOFS } from './publisher-verdict-receipt.mjs';
import {
  STORE_BRANCH,
  commitStore,
  fetchStore,
  monthFile,
  pushStore,
  readStore,
} from './push-to-live-store.mjs';

export const SCHEMA = 1;
export { STORE_BRANCH };
/** Month files read for the previous publication and for what is already recorded. */
export const STORE_MONTHS_READ = 2;
/** A rejected store push (another record landed first) is read again this many times at most. */
export const STORE_PUSH_TRIES = 3;
export const CI_WORKFLOW = 'ci.yml';
/** How far back one publication is searched for the previous recorded one. */
export const MAX_CARRIED_COMMITS = 40;
export const ALERT_SOURCE = 'club-arena.push-to-live';
export const ALERT_NAME = 'PushToLiveOverBudget';
/** The Production Alerts fleet lane (scripts/ci/check-operational-alert-addressing.mjs). */
export const FLEET_TASK_ID = '01a09b86-5ba8-7290-8657-1041f13dd3ca';
export const KINDS = Object.freeze(['client', 'server', 'database', 'tooling', 'unclassified']);

const SHA = /^[0-9a-f]{40}$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;
const [, PUBLISH_STEP, VERIFY_STEP] = PROOFS['publish-to-origin'];

const ms = (instant) =>
  typeof instant === 'string' && INSTANT.test(instant) ? Date.parse(instant) : NaN;
/** Whole seconds between two GitHub instants as minutes to one decimal; null when either is missing. */
export function minutesBetween(from, to) {
  const a = ms(from);
  const b = ms(to);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.round((b - a) / 6000) / 10;
}

/**
 * Did this publisher run put a client on the origin, and when was it live?
 * Live is the end of the step that read the bundle back from the origin.
 */
export function liveInstant(jobsPayload) {
  if (!Array.isArray(jobsPayload?.jobs))
    throw new Error('The publisher jobs response is malformed.');
  const origin = jobsPayload.jobs.filter(
    (job) => publisherJobKey(job?.name) === 'publish-to-origin'
  );
  if (origin.length === 0)
    return { published: false, reason: 'this publisher run reached no origin job' };
  if (origin.length !== 1)
    throw new Error(`Expected one publish-to-origin job, found ${origin.length}.`);
  const [job] = origin;
  if (job.status !== 'completed' || job.conclusion !== 'success')
    return { published: false, reason: `publish-to-origin ended ${job.conclusion ?? job.status}` };
  const step = (name) => (job.steps ?? []).find((s) => s?.name === name);
  const publish = step(PUBLISH_STEP);
  const verify = step(VERIFY_STEP);
  if (publish?.conclusion !== 'success')
    return {
      published: false,
      reason: 'the origin already served a newer bundle; this run published nothing',
    };
  if (verify?.conclusion !== 'success' || !Number.isFinite(ms(verify.completed_at)))
    throw new Error('The origin job succeeded without a readable verification step.');
  return {
    published: true,
    liveAt: verify.completed_at,
    originJobStartedAt: job.started_at ?? null,
  };
}

/**
 * The commits this publication carried: from the published commit back to
 * (not including) the last commit a stored record already names as published.
 * With no stored boundary in reach, only the published commit itself is
 * recorded; nothing older is guessed.
 */
export function carriedCommits(history, publishedShas) {
  if (!Array.isArray(history) || history.length === 0)
    throw new Error('The main history response is malformed.');
  const carried = [];
  for (const commit of history.slice(0, MAX_CARRIED_COMMITS)) {
    if (!SHA.test(commit?.oid ?? '')) throw new Error('The main history names a malformed commit.');
    if (publishedShas.has(commit.oid)) return { basis: 'previous-record', commits: carried };
    carried.push(commit);
  }
  return {
    basis: publishedShas.size === 0 ? 'first-record' : 'boundary-not-found',
    commits: carried.slice(0, 1),
  };
}

/** What a change touched decides which budget applies to it. */
export function classifyKind(paths, total) {
  if (!Array.isArray(paths) || paths.length === 0 || !(total <= paths.length))
    return 'unclassified';
  if (paths.some((p) => p.startsWith('supabase/'))) return 'database';
  if (paths.some((p) => p.startsWith('server/'))) return 'server';
  const client = (p) =>
    p.startsWith('src/') ||
    p.startsWith('public/') ||
    p === 'index.html' ||
    p === 'package.json' ||
    p === 'package-lock.json' ||
    /^(?:vite|tailwind|postcss|capacitor)\.config\.[cm]?[jt]s$/.test(p) ||
    /^tsconfig[^/]*\.json$/.test(p);
  return paths.some(client) ? 'client' : 'tooling';
}

/** GitHub's branch activity for the pull request's own commits. */
export function pushInstants(activity, commitOids, headOid) {
  if (!Array.isArray(activity)) return { firstPushAt: null, finalPushAt: null };
  const own = new Set(commitOids);
  const pushes = activity
    .filter((a) => ['push', 'force_push', 'branch_creation'].includes(a?.activity_type))
    .filter((a) => Number.isFinite(ms(a.timestamp)))
    .sort((a, b) => ms(a.timestamp) - ms(b.timestamp));
  const first = pushes.find((a) => own.has(a.after));
  const final = pushes.find((a) => a.after === headOid);
  return { firstPushAt: first?.timestamp ?? null, finalPushAt: final?.timestamp ?? null };
}

/** How many CI workflow runs, and attempts of them, this pull request took. */
export function ciFacts(runsPayload, pr) {
  if (!Array.isArray(runsPayload?.workflow_runs)) return { runs: null, attempts: null };
  const opened = ms(pr.createdAt) - 120_000;
  const merged = ms(pr.mergedAt) + 120_000;
  const runs = runsPayload.workflow_runs.filter(
    (r) => ms(r.created_at) >= opened && ms(r.created_at) <= merged
  );
  return {
    runs: runs.length,
    attempts: runs.reduce((sum, r) => sum + (Number(r.run_attempt) || 0), 0),
  };
}

const PASSED = new Set(['SUCCESS', 'SKIPPED', 'NEUTRAL']);
/**
 * Green is when the last required check run ended on the merged head. A status
 * context (the migration merge window) is a gate, not CI: the time it holds a
 * pull request is the wait to merge. Anything unread or not passed is null.
 */
export function requiredGreen(checks, headOid) {
  if (
    !checks ||
    checks.oid !== headOid ||
    !Array.isArray(checks.nodes) ||
    checks.nodes.length !== checks.totalCount
  )
    return { greenAt: null, required: null };
  const latest = new Map();
  for (const node of checks.nodes) {
    if (node?.__typename !== 'CheckRun' || node.isRequired !== true) continue;
    const seen = latest.get(node.name);
    if (!seen || ms(node.startedAt) > ms(seen.startedAt)) latest.set(node.name, node);
  }
  const runs = [...latest.values()];
  if (
    runs.length === 0 ||
    runs.some((r) => !PASSED.has(r.conclusion) || !Number.isFinite(ms(r.completedAt)))
  )
    return { greenAt: null, required: runs.length };
  return {
    greenAt: runs.map((r) => r.completedAt).sort((x, y) => ms(y) - ms(x))[0],
    required: runs.length,
  };
}

const headline = (text) =>
  String(text ?? '')
    .replace(/[\u0000-\u001f\u007f|`<>\\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);

/** One record. Every stage is the difference of two instants GitHub gave; a missing one leaves the stage null. */
export function buildRecord({ pr, commit, activity, ciRuns, checks, publication, basis }) {
  const paths = (pr.files?.nodes ?? []).map((f) => f.path);
  const kind = classifyKind(paths, pr.changedFiles);
  const oids = (pr.commits?.nodes ?? []).map((n) => n.commit.oid);
  const { firstPushAt, finalPushAt } = pushInstants(activity, oids, pr.headRefOid);
  const ci = ciFacts(ciRuns, pr);
  const { greenAt, required } = requiredGreen(checks, pr.headRefOid);
  const stages = {
    ci: minutesBetween(finalPushAt, greenAt),
    merge_wait: minutesBetween(greenAt, pr.mergedAt),
    publish: minutesBetween(pr.mergedAt, publication.liveAt),
    publish_run: minutesBetween(publication.runCreatedAt, publication.liveAt),
    total: minutesBetween(finalPushAt, publication.liveAt),
    first_push_to_live: minutesBetween(firstPushAt, publication.liveAt),
    local_hook: null,
  };
  const over = [];
  if (stages.ci !== null && stages.ci > BUDGET_MINUTES.ci) over.push('ci');
  if (stages.publish !== null && stages.publish > BUDGET_MINUTES.publish) over.push('publish');
  if (kind === BUDGETED_KIND && stages.total !== null && stages.total > BUDGET_MINUTES.clientTotal)
    over.push('total');
  return {
    schema: SCHEMA,
    pr: pr.number,
    title: headline(pr.title),
    kind,
    merge_sha: commit.oid,
    head_sha: pr.headRefOid,
    published_sha: publication.sha,
    publish_run_id: publication.runId,
    publish_run_attempt: publication.runAttempt,
    carried_basis: basis,
    first_push_at: firstPushAt,
    final_push_at: finalPushAt,
    opened_at: pr.createdAt,
    ci_runs: ci.runs,
    ci_attempts: ci.attempts,
    required_checks: required,
    ci_green_at: greenAt,
    merged_at: pr.mergedAt,
    publish_started_at: publication.runCreatedAt,
    live_at: publication.liveAt,
    minutes: stages,
    budget_minutes: {
      ci: BUDGET_MINUTES.ci,
      publish: BUDGET_MINUTES.publish,
      total: kind === BUDGETED_KIND ? BUDGET_MINUTES.clientTotal : null,
    },
    over,
  };
}

const STRING_OR_NULL = (v) => v === null || (typeof v === 'string' && INSTANT.test(v));
const NUMBER_OR_NULL = (v) => v === null || (typeof v === 'number' && Number.isFinite(v));
const STAGES = [
  'ci',
  'merge_wait',
  'publish',
  'publish_run',
  'total',
  'first_push_to_live',
  'local_hook',
];
/** The store admits exactly this shape. Anything else is refused, never repaired. */
export function validateRecord(record) {
  const fail = (why) => {
    throw new Error(`Push-to-live record refused: ${why}.`);
  };
  if (record === null || typeof record !== 'object' || Array.isArray(record)) fail('not an object');
  const keys = [
    'schema',
    'pr',
    'title',
    'kind',
    'merge_sha',
    'head_sha',
    'published_sha',
    'publish_run_id',
    'publish_run_attempt',
    'carried_basis',
    'first_push_at',
    'final_push_at',
    'opened_at',
    'ci_runs',
    'ci_attempts',
    'required_checks',
    'ci_green_at',
    'merged_at',
    'publish_started_at',
    'live_at',
    'minutes',
    'budget_minutes',
    'over',
  ];
  if (Object.keys(record).sort().join() !== [...keys].sort().join())
    fail('unexpected or missing field');
  if (record.schema !== SCHEMA) fail('unknown schema');
  if (!Number.isInteger(record.pr) || record.pr <= 0) fail('pull request number');
  if (typeof record.title !== 'string' || record.title !== headline(record.title)) fail('title');
  if (!KINDS.includes(record.kind)) fail('kind');
  for (const k of ['merge_sha', 'head_sha', 'published_sha'])
    if (!SHA.test(record[k] ?? '')) fail(k);
  for (const k of ['publish_run_id', 'publish_run_attempt'])
    if (!Number.isInteger(record[k]) || record[k] <= 0) fail(k);
  if (!['previous-record', 'first-record', 'boundary-not-found'].includes(record.carried_basis))
    fail('carried_basis');
  for (const k of ['first_push_at', 'final_push_at', 'ci_green_at'])
    if (!STRING_OR_NULL(record[k])) fail(k);
  for (const k of ['opened_at', 'merged_at', 'publish_started_at', 'live_at'])
    if (typeof record[k] !== 'string' || !INSTANT.test(record[k])) fail(k);
  for (const k of ['ci_runs', 'ci_attempts', 'required_checks'])
    if (!NUMBER_OR_NULL(record[k])) fail(k);
  if (
    Object.keys(record.minutes ?? {})
      .sort()
      .join() !== [...STAGES].sort().join()
  )
    fail('minutes');
  for (const k of STAGES) if (!NUMBER_OR_NULL(record.minutes[k])) fail(`minutes.${k}`);
  if (
    Object.keys(record.budget_minutes ?? {})
      .sort()
      .join() !== 'ci,publish,total'
  )
    fail('budget_minutes');
  for (const k of ['ci', 'publish', 'total'])
    if (!NUMBER_OR_NULL(record.budget_minutes[k])) fail(`budget_minutes.${k}`);
  if (
    !Array.isArray(record.over) ||
    record.over.some((s) => !['ci', 'publish', 'total'].includes(s))
  )
    fail('over');
  return record;
}

export function parseStore(text) {
  return String(text ?? '')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => validateRecord(JSON.parse(line)));
}

/**
 * Append-only: a pull request is recorded once, by the first publication that
 * carried it. `files` are the store's month files; the result names only the
 * month files that changed, with their whole new text.
 */
export function appendRecords(files, newText) {
  const texts = new Map(files.map((f) => [f.path, f.text]));
  const seen = new Set(files.flatMap((f) => parseStore(f.text)).map((r) => r.pr));
  const added = [];
  const changed = new Set();
  for (const record of parseStore(newText)) {
    if (seen.has(record.pr)) continue;
    seen.add(record.pr);
    const path = monthFile(record.live_at);
    const base = texts.get(path) ?? '';
    texts.set(
      path,
      base + (base === '' || base.endsWith('\n') ? '' : '\n') + JSON.stringify(record) + '\n'
    );
    changed.add(path);
    added.push(record);
  }
  return { added, files: [...changed].sort().map((path) => ({ path, text: texts.get(path) })) };
}

const show = (value) => (value === null || value === undefined ? 'not measured' : `${value}`);
export function summaryMarkdown(records, context) {
  const lines = ['### Push to live', ''];
  lines.push(`Publisher run \`${context.runId}\` at \`${context.sha}\`: ${context.reason}.`, '');
  if (records.length === 0) return lines.join('\n') + '\n';
  lines.push(
    `Budgets in minutes: CI ${BUDGET_MINUTES.ci}, publish ${BUDGET_MINUTES.publish}, total ${BUDGET_MINUTES.clientTotal} for a client-only change. Total is from the push of the merged commit until the origin served it.`,
    '',
    '| Pull request | Kind | CI runs (attempts) | CI | Wait to merge | Publish | Total | Over budget |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |'
  );
  for (const r of records)
    lines.push(
      `| #${r.pr} ${r.title} | ${r.kind} | ${show(r.ci_runs)} (${show(r.ci_attempts)}) | ${show(r.minutes.ci)} | ${show(r.minutes.merge_wait)} | ${show(r.minutes.publish)} | ${show(r.minutes.total)} | ${r.over.join(', ') || 'no'} |`
    );
  lines.push('', 'The local pre-push hook is not measured here (docs/ops/push-to-live.md).');
  return lines.join('\n') + '\n';
}

/** The Chicago calendar day of an instant, for one informational row a day. */
export function chicagoDay(instant) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Chicago',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(ms(instant)));
}

/**
 * One informational Production Alerts row per Chicago day on which a
 * client-only change went over the total budget. status info + severity info
 * is recorded 'informational' and never pages (migration 20261015183650).
 * Later changes that day bump the same row's delivery_count.
 */
export function alertFor(records) {
  const over = records.filter((r) => r.kind === BUDGETED_KIND && r.over.includes('total'));
  if (over.length === 0) return null;
  const day = chicagoDay(over[0].live_at);
  return {
    source: ALERT_SOURCE,
    eventKey: `push-to-live-over-budget:${day}`,
    alertname: ALERT_NAME,
    status: 'info',
    severity: 'info',
    payload: {
      target_task_id: FLEET_TASK_ID,
      chicago_day: day,
      budget_minutes: BUDGET_MINUTES.clientTotal,
      summary: `A client-only change took more than ${BUDGET_MINUTES.clientTotal} minutes from push to live.`,
      read: 'node scripts/push-to-live.mjs',
      changes: over.map((r) => ({
        pr: r.pr,
        total_minutes: r.minutes.total,
        ci_minutes: r.minutes.ci,
        merge_wait_minutes: r.minutes.merge_wait,
        publish_minutes: r.minutes.publish,
        over: r.over,
        publish_run_id: r.publish_run_id,
      })),
    },
  };
}

export const HISTORY_QUERY = `query($owner:String!,$name:String!,$oid:GitObjectID!,$first:Int!){repository(owner:$owner,name:$name){object(oid:$oid){... on Commit{history(first:$first){nodes{oid committedDate associatedPullRequests(first:2){nodes{number title createdAt mergedAt baseRefName headRefName headRefOid isCrossRepository mergeCommit{oid} changedFiles files(first:100){nodes{path}} commits(first:100){nodes{commit{oid}}}}}}}}}}}`;

export const CHECKS_QUERY = `query($owner:String!,$name:String!,$number:Int!,$after:String){repository(owner:$owner,name:$name){pullRequest(number:$number){commits(last:1){nodes{commit{oid statusCheckRollup{contexts(first:100,after:$after){totalCount pageInfo{hasNextPage endCursor} nodes{__typename ... on CheckRun{name conclusion startedAt completedAt isRequired(pullRequestNumber:$number)} ... on StatusContext{context state createdAt isRequired(pullRequestNumber:$number)}}}}}}}}}}`;
/** Check pages read for one pull request at most; more leaves green "not measured". */
export const MAX_CHECK_PAGES = 4;

/** Every check GitHub holds for the pull request's head, with which are required. */
export async function readRequiredChecks(page, number) {
  const nodes = [];
  let oid = null;
  let totalCount = null;
  let after = null;
  for (let n = 1; n <= MAX_CHECK_PAGES; n++) {
    const commit = (await page(number, after))?.data?.repository?.pullRequest?.commits?.nodes?.[0]
      ?.commit;
    const contexts = commit?.statusCheckRollup?.contexts;
    if (!commit?.oid || !Array.isArray(contexts?.nodes)) return null;
    oid = commit.oid;
    totalCount = contexts.totalCount;
    nodes.push(...contexts.nodes);
    if (!contexts.pageInfo?.hasNextPage) break;
    after = contexts.pageInfo.endCursor;
  }
  return { oid, totalCount, nodes };
}

/** The pull request a main commit is the squash merge of, or null. */
export function mergedPullRequest(commit) {
  const prs = (commit.associatedPullRequests?.nodes ?? []).filter(
    (pr) => pr?.mergeCommit?.oid === commit.oid && pr.baseRefName === 'main' && pr.mergedAt
  );
  return prs.length === 1 ? prs[0] : null;
}

/**
 * The whole measurement for one publisher run. `read` answers GitHub reads:
 * read.jobs(), read.history(sha), read.activity(branch), read.ciRuns(branch),
 * read.requiredChecks(number). Two reads for the publication and three or four
 * for each pull request it carried (its checks come a hundred to a page).
 */
export async function measure({ run, storeText, read }) {
  if (!SHA.test(run.sha ?? '')) throw new Error('The publisher run has no full head SHA.');
  const live = liveInstant(await read.jobs());
  if (!live.published) return { records: [], reason: live.reason };
  const stored = parseStore(storeText);
  const publishedShas = new Set(stored.map((r) => r.published_sha));
  const recorded = new Set(stored.map((r) => r.pr));
  const history = (await read.history(run.sha))?.data?.repository?.object?.history?.nodes;
  if (!Array.isArray(history) || history[0]?.oid !== run.sha)
    throw new Error('The main history response is malformed.');
  const { basis, commits } = carriedCommits(history, publishedShas);
  const publication = {
    sha: run.sha,
    runId: run.id,
    runAttempt: run.attempt,
    runCreatedAt: run.createdAt,
    liveAt: live.liveAt,
  };
  const records = [];
  for (const commit of commits) {
    const pr = mergedPullRequest(commit);
    if (!pr || recorded.has(pr.number)) continue;
    // A fork's branch has no activity in this repository: its pushes stay "not measured".
    const activity = pr.isCrossRepository ? null : await read.activity(pr.headRefName);
    const ciRuns = await read.ciRuns(pr.headRefName);
    const checks = await read.requiredChecks(pr.number);
    records.push(
      validateRecord(buildRecord({ pr, commit, activity, ciRuns, checks, publication, basis }))
    );
  }
  records.sort((a, b) => ms(a.merged_at) - ms(b.merged_at));
  return {
    records,
    reason: `live at ${live.liveAt}; ${records.length} pull request record(s) from ${commits.length} carried commit(s), boundary ${basis}`,
  };
}

const execute = promisify(execFile);
async function gh(args) {
  // Two tries for a read; the second answers a transient provider error. Never a write.
  for (let attempt = 1; ; attempt++) {
    try {
      const { stdout } = await execute('gh', ['api', ...args], {
        timeout: 30_000,
        maxBuffer: 16 * 1024 * 1024,
      });
      return JSON.parse(stdout);
    } catch (error) {
      if (attempt === 2) {
        const status = /\(HTTP (\d{3})\)/.exec(error.stderr ?? '')?.[1];
        throw new Error(
          `GitHub read failed${status ? ` (HTTP ${status})` : ''}: ${args.find((a) => a.startsWith('repos/')) ?? 'graphql'}`
        );
      }
    }
  }
}

export function githubReads(repository, run) {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository))
    throw new Error('Repository identity is malformed.');
  const [owner, name] = repository.split('/');
  const ref = (branch) => encodeURIComponent(`refs/heads/${branch}`);
  return {
    jobs: () =>
      gh([
        '--method',
        'GET',
        `repos/${repository}/actions/runs/${run.id}/attempts/${run.attempt}/jobs?per_page=100`,
      ]),
    history: (sha) =>
      gh([
        'graphql',
        '-f',
        `query=${HISTORY_QUERY}`,
        '-f',
        `owner=${owner}`,
        '-f',
        `name=${name}`,
        '-f',
        `oid=${sha}`,
        '-F',
        `first=${MAX_CARRIED_COMMITS + 1}`,
      ]),
    activity: (branch) =>
      gh(['--method', 'GET', `repos/${repository}/activity?ref=${ref(branch)}&per_page=100`]),
    requiredChecks: (number) =>
      readRequiredChecks(
        (n, after) =>
          gh([
            'graphql',
            '-f',
            `query=${CHECKS_QUERY}`,
            '-f',
            `owner=${owner}`,
            '-f',
            `name=${name}`,
            '-F',
            `number=${n}`,
            ...(after ? ['-f', `after=${after}`] : []),
          ]),
        number
      ),
    ciRuns: (branch) =>
      gh([
        '--method',
        'GET',
        `repos/${repository}/actions/workflows/${CI_WORKFLOW}/runs?branch=${encodeURIComponent(branch)}&event=pull_request&per_page=100`,
      ]),
  };
}

const option = (argv, name) => {
  const at = argv.indexOf(name);
  if (at === -1 || !argv[at + 1]) throw new Error(`Missing ${name}.`);
  return argv[at + 1];
};

async function main(argv) {
  const [command] = argv;
  if (command === 'measure') {
    const env = process.env;
    const run = {
      id: Number(env.SOURCE_RUN_ID),
      attempt: Number(env.SOURCE_RUN_ATTEMPT),
      sha: env.HEAD_SHA,
      createdAt: env.RUN_CREATED_AT,
    };
    if (
      !Number.isInteger(run.id) ||
      run.id <= 0 ||
      !Number.isInteger(run.attempt) ||
      run.attempt <= 0 ||
      !INSTANT.test(run.createdAt ?? '')
    )
      throw new Error('The publisher run identity is malformed.');
    const { records, reason } = await measure({
      run,
      storeText: readStore(
        process.cwd(),
        fetchStore(process.cwd(), { depth: 1 }),
        STORE_MONTHS_READ
      )
        .map((f) => f.text)
        .join('\n'),
      read: githubReads(env.GITHUB_REPOSITORY ?? '', run),
    });
    writeFileSync(option(argv, '--out'), records.map((r) => JSON.stringify(r) + '\n').join(''));
    const alert = alertFor(records);
    writeFileSync(option(argv, '--alert'), JSON.stringify(alert));
    const summary = summaryMarkdown(records, { runId: run.id, sha: run.sha, reason });
    if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, summary);
    if (env.GITHUB_OUTPUT)
      appendFileSync(
        env.GITHUB_OUTPUT,
        `records=${records.length}\nalert=${alert ? 'true' : 'false'}\n`
      );
    process.stdout.write(summary);
    return;
  }
  if (command === 'store') {
    const cwd = process.cwd();
    const newText = readFileSync(option(argv, '--new'), 'utf8');
    for (let attempt = 1; ; attempt++) {
      const parent = fetchStore(cwd, { depth: 1 });
      const { added, files } = appendRecords(readStore(cwd, parent, STORE_MONTHS_READ), newText);
      if (added.length === 0)
        return console.log('Nothing to store: every pull request here is already recorded.');
      const named = added.map((r) => `#${r.pr}`).join(' ');
      const commit = commitStore(
        cwd,
        parent,
        files,
        `push to live: ${named}\n\nPublisher run ${added[0].publish_run_id} at ${added[0].published_sha}.`
      );
      if (pushStore(cwd, commit))
        return console.log(`Stored ${added.length} record(s) on ${STORE_BRANCH}: ${named}`);
      if (attempt === STORE_PUSH_TRIES)
        throw new Error(
          `The store branch moved ${STORE_PUSH_TRIES} times in a row; these records were not stored.`
        );
    }
  }
  throw new Error('Usage: push-to-live-record.mjs measure|store ...');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`::error::${error.message}`);
    process.exit(1);
  });
}
