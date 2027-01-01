#!/usr/bin/env node
/**
 * One shared answer to "how are my pull requests, and what is live?" (2026-12-24)
 *
 * Every agent on this Mac signs in to GitHub as the same account, and that
 * account gets 5,000 requests an hour for all of them together. On December 24
 * it ran out: the calls were loops asking about the SAME few pull requests, one
 * pull request and one field at a time, from several chats at once. When it runs
 * out nobody can push, merge or read a log.
 *
 * This asks once for everybody. The first agent to ask after three minutes
 * refreshes the feed (one GraphQL query for every open pull request, one read
 * of main's runs, one read of the live client); everyone else reads the file it
 * left. Forty agents asking cost the same as one. It starts nothing in the
 * background (CLAUDE.md 10.85): no question, no request.
 *
 *   node scripts/gh-status.mjs                  main, live client, allowance
 *   node scripts/gh-status.mjs pr 14269 14270   those pull requests, one line each
 *   node scripts/gh-status.mjs pr 14269 --failing   and the names of its red checks
 *   node scripts/gh-status.mjs pr 14269 --wait 10   until it settles, up to 10 minutes
 *   add --json for the data
 *
 * SHARED FAILURE: one test that failed on three or more pull requests in six
 * hours is named, with them. On December 26 a test that read the wrong day
 * failed 14 pull requests in 52 minutes, and each author looked for the cause in
 * their own change. It is almost always main, the hour, or something outside.
 *
 * WHEN THE ALLOWANCE IS USED UP it says so, says when it returns (Central), answers
 * from the last reading, and nobody asks again before then: a refused request is
 * counted too. REST and GraphQL are two allowances. Pull requests are read with
 * GraphQL alone, so they stay current while REST is out (2027-01-01).
 *
 * LEFT BY A RUN THAT DOES NOT COUNT: a commit can hold two runs of one workflow. What
 * a draft run or a cancelled run left in red is set apart when another run of that
 * workflow on the same commit is the one that decides. Which run was the draft is read
 * from what the run itself reported, never from the order the runs were made in.
 *
 * exit 0 answered; 1 a named pull request has a red check; 3 could not tell
 * (CLAUDE.md 10.86). An answer read before a failed refresh is still printed,
 * with its age and the words COULD NOT REFRESH.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const FRESH_MS = 180_000;
const LOCK_STALE_MS = 90_000;
const OWNER = 'Smarter-Software-PIQ';
const NAME = 'Smarter-Poker-Club-Arena';
const LIVE = 'https://smarter.poker/hub/club-arena/build-info.json';
const FAILED_STATES = new Set([
  'FAILURE',
  'ERROR',
  'TIMED_OUT',
  'ACTION_REQUIRED',
  'STARTUP_FAILURE',
]);
const CANCELLED_STATES = new Set(['CANCELLED']);
const RED = new Set([...FAILED_STATES, ...CANCELLED_STATES]);
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** Open pull requests nobody has touched for longer are read only when named. */
const RECENT_MS = 3 * 86_400_000;
/** The runs on main that agents ask about. */
export const MAIN_WORKFLOWS = {
  CI: 'ci.yml',
  'Publish Club Arena': 'publish-club-arena.yml',
  'Post-Deploy E2E': 'post-deploy-e2e.yml',
};

const PR_FIELDS = `number title state isDraft mergeable headRefName headRefOid updatedAt autoMergeRequest{enabledAt} mergeCommit{oid}
  commits(last:1){nodes{commit{statusCheckRollup{state contexts(first:1){totalCount
    checkRunCountsByState{state count} statusContextCountsByState{state count}}}}}}`;
const PR_QUERY = `query($owner:String!,$name:String!,$after:String){
  rateLimit{cost remaining resetAt}
  repository(owner:$owner,name:$name){
    pullRequests(states:OPEN,first:50,after:$after,orderBy:{field:UPDATED_AT,direction:DESC}){
      pageInfo{hasNextPage endCursor}
      nodes{${PR_FIELDS}}}}}`;
const ONE_QUERY = `query($owner:String!,$name:String!,$number:Int!){
  repository(owner:$owner,name:$name){pullRequest(number:$number){${PR_FIELDS}}}}`;

const FAILED_QUERY = `query($owner:String!,$name:String!,$sha:GitObjectID!,$after:String){
  repository(owner:$owner,name:$name){object(oid:$sha){... on Commit{statusCheckRollup{
    contexts(first:100,after:$after){pageInfo{hasNextPage endCursor}
      nodes{... on CheckRun{conclusion completedAt annotations(first:50){nodes{path}}}}}}}}}}`;

/** One test, this many pull requests, inside this time: not their changes. */
export const SHARED_FROM = 3;
export const SHARED_WITHIN_MS = 6 * 3_600_000;
/** What a draft's run says about itself: the title of its notice, and the names of its checks (ci.yml). */
const DRAFT_NOTICE = 'DRAFT: NOT TESTED YET';
const DRAFT_NAME = 'Draft run of ';
/** New failed heads read per refresh; the rest are read by the next one. */
const FAILURES_PER_READ = 8;

/** gh signs in as itself on the Mac; a cloud session only has the ambient token. */
function ghEnv() {
  const own = { ...process.env };
  delete own.GH_TOKEN;
  delete own.GITHUB_TOKEN;
  try {
    execFileSync('gh', ['auth', 'token'], { env: own, stdio: 'ignore', timeout: 5000 });
    return own;
  } catch {
    return process.env;
  }
}

/**
 * `{ resource, until }` when this answer says the allowance is used up, or null. Read
 * from the refusal itself. GitHub's own /rate_limit page is not asked: on 2027-01-01 it
 * said 4,687 left at 10:41 AM while every read of a run was refused until 10:52.
 */
export function allowanceSpent(answer, now = Date.now) {
  const head = answer.split(/\r?\n\r?\n/)[0];
  const header = (name) => new RegExp(`^${name}:\\s*(\\S+)`, 'im').exec(head)?.[1];
  const retry = Number(header('retry-after'));
  const status = Number(/^HTTP\/\S+ (\d+)/.exec(head)?.[1]);
  const limited = header('x-ratelimit-remaining') === '0';
  if (![200, 403, 429].includes(status) || !(limited || retry > 0)) return null;
  return {
    resource: header('x-ratelimit-resource') ?? 'core',
    until: retry > 0 ? now() + retry * 1000 : Number(header('x-ratelimit-reset')) * 1000,
  };
}

const ALLOWANCES = { core: 'REST', graphql: 'GraphQL' };
export const centralTime = (at) =>
  new Date(at).toLocaleTimeString('en-US', {
    timeZone: 'America/Chicago',
    hour: 'numeric',
    minute: '2-digit',
  });
const tellSpent = ({ resource, until }) =>
  `the GitHub allowance every agent shares is used up (${ALLOWANCES[resource] ?? resource}, API rate limit). It returns at ${centralTime(until)} Central, and nobody asks before then`;

function github() {
  const env = ghEnv();
  const gh = (args) => {
    let said;
    try {
      said = execFileSync('gh', ['api', '-i', ...args], {
        env,
        encoding: 'utf8',
        timeout: 30_000,
        maxBuffer: 32_000_000,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      const spent = allowanceSpent(String(error.stdout ?? ''));
      throw spent ? Object.assign(new Error('API rate limit exceeded'), { spent }) : error;
    }
    return JSON.parse(said.slice(said.search(/\r?\n\r?\n/)));
  };
  const graphql = (query, variables) => {
    const args = ['graphql', '-f', `query=${query}`];
    for (const [key, value] of Object.entries(variables))
      if (value !== null && value !== undefined)
        args.push(typeof value === 'number' ? '-F' : '-f', `${key}=${value}`);
    return gh(args).data;
  };
  return {
    openPrs: (after) => graphql(PR_QUERY, { owner: OWNER, name: NAME, after }),
    lastRun: (workflow) =>
      gh([`repos/${OWNER}/${NAME}/actions/workflows/${workflow}/runs?branch=main&per_page=1`])
        .workflow_runs[0],
    live: async () =>
      (await (await fetch(LIVE, { signal: AbortSignal.timeout(10_000), cache: 'no-store' })).json())
        .ca_sha,
    /** The test files that failed on a commit, from the failed checks' own annotations. */
    failedTests: (sha) => {
      const failed = [];
      let after = null;
      for (let page = 0; page < 5; page += 1) {
        const contexts = graphql(FAILED_QUERY, { owner: OWNER, name: NAME, sha, after }).repository
          .object?.statusCheckRollup?.contexts;
        for (const check of contexts?.nodes ?? [])
          if (check.conclusion === 'FAILURE') failed.push(check);
        if (!contexts?.pageInfo.hasNextPage) break;
        after = contexts.pageInfo.endCursor;
      }
      return {
        at: Math.max(0, ...failed.map((check) => Date.parse(check.completedAt) || 0)),
        tests: failed.flatMap((check) => check.annotations.nodes.map((note) => note.path)),
      };
    },
    onePr: (number) =>
      graphql(ONE_QUERY, { owner: OWNER, name: NAME, number }).repository.pullRequest,
    checks: (number, after) =>
      graphql(
        `
          query ($owner: String!, $name: String!, $number: Int!, $after: String) {
            repository(owner: $owner, name: $name) {
              pullRequest(number: $number) {
                commits(last: 1) {
                  nodes {
                    commit {
                      statusCheckRollup {
                        contexts(first: 100, after: $after) {
                          pageInfo {
                            hasNextPage
                            endCursor
                          }
                          nodes {
                            __typename
                            ... on CheckRun {
                              name
                              conclusion
                              completedAt
                              detailsUrl
                              annotations(first: 5) {
                                nodes {
                                  title
                                  message
                                }
                              }
                              checkSuite {
                                databaseId
                                conclusion
                                workflowRun {
                                  databaseId
                                  workflow {
                                    name
                                  }
                                }
                              }
                            }
                            ... on StatusContext {
                              context
                              state
                              targetUrl
                            }
                          }
                        }
                      }
                    }
                  }
                }
              }
            }
          }
        `,
        { owner: OWNER, name: NAME, number, after }
      ),
  };
}

export function readRollup(node) {
  const rollup = node.commits?.nodes?.[0]?.commit?.statusCheckRollup;
  const count = { red: 0, failed: 0, cancelled: 0, running: 0, passed: 0 };
  for (const { state, count: n } of [
    ...(rollup?.contexts?.checkRunCountsByState || []),
    ...(rollup?.contexts?.statusContextCountsByState || []),
  ]) {
    if (FAILED_STATES.has(state)) {
      count.failed += n;
      count.red += n;
    } else if (CANCELLED_STATES.has(state)) {
      count.cancelled += n;
      count.red += n;
    } else if (['SUCCESS', 'NEUTRAL', 'SKIPPED', 'STALE'].includes(state)) count.passed += n;
    else count.running += n;
  }
  return {
    number: node.number,
    title: node.title,
    draft: node.isDraft,
    state: node.state,
    merged: node.mergeCommit?.oid ?? null,
    mergeable: node.mergeable,
    armed: Boolean(node.autoMergeRequest),
    branch: node.headRefName,
    head: node.headRefOid,
    updated: node.updatedAt,
    ...count,
    total: rollup?.contexts?.totalCount ?? 0,
  };
}

const isTest = (path) => /\.(?:test|spec|pw)\.[cm]?tsx?$/.test(path ?? '');

/**
 * What failed on each failed head: `{ sha: { pr, at, tests } }`. A head is read
 * once, whoever asks. One that cannot be read is tried again by the next refresh
 * and never spoils the feed.
 */
export function readFailures(prs, known, api, now = Date.now) {
  const kept = Object.fromEntries(
    Object.entries(known ?? {}).filter(([, seen]) => now() - seen.at < SHARED_WITHIN_MS)
  );
  if (!api.failedTests) return kept;
  // A pull request nobody has touched in that time has no failure from it.
  const recent = (pr) => now() - Date.parse(pr.updated) < SHARED_WITHIN_MS;
  const due = Object.values(prs)
    .filter((pr) => pr.failed > 0 && pr.head && recent(pr) && !kept[pr.head])
    .sort((a, b) => Date.parse(b.updated) - Date.parse(a.updated));
  for (const pr of due.slice(0, FAILURES_PER_READ)) {
    try {
      const { at, tests } = api.failedTests(pr.head);
      kept[pr.head] = { pr: pr.number, at, tests: [...new Set(tests.filter(isTest))].sort() };
    } catch {
      break;
    }
  }
  return kept;
}

/** `[{ test, prs }]`, the most shared first. */
export function sharedFailures(failures, now = Date.now) {
  const by = new Map();
  for (const seen of Object.values(failures ?? {})) {
    if (now() - seen.at >= SHARED_WITHIN_MS) continue;
    for (const test of seen.tests) by.set(test, (by.get(test) ?? new Set()).add(seen.pr));
  }
  return [...by]
    .filter(([, prs]) => prs.size >= SHARED_FROM)
    .map(([test, prs]) => ({ test, prs: [...prs].sort((a, b) => a - b) }))
    .sort((a, b) => b.prs.length - a.prs.length || (a.test < b.test ? -1 : 1));
}

const tellShared = ({ test, prs }) =>
  `SHARED FAILURE: ${test} failed on ${prs.length} pull requests (${prs.map((n) => `#${n}`).join(', ')}). Look at main, the hour and outside services before your own change; one repair on main frees them all.`;

/**
 * Reads GitHub once for everybody. Throws when any part cannot be read, except that a
 * used-up REST allowance leaves only main's runs as they were: nothing else needs it.
 */
export async function refresh(api, now = Date.now, known = {}, { before, spent, onSpent } = {}) {
  const prs = {};
  let after = null;
  let allowance = null;
  let cost = 0;
  for (let page = 0; page < 6; page += 1) {
    const data = await api.openPrs(after);
    allowance = data.rateLimit;
    cost += data.rateLimit?.cost ?? 0;
    const list = data.repository.pullRequests;
    for (const node of list.nodes) prs[node.number] = readRollup(node);
    const oldest = Date.parse(list.nodes.at(-1)?.updatedAt);
    if (!list.pageInfo.hasNextPage || oldest < now() - RECENT_MS) break;
    after = list.pageInfo.endCursor;
  }
  let latest = {};
  let mainReadAt;
  for (const [name, workflow] of Object.entries(MAIN_WORKFLOWS)) {
    let last;
    try {
      if (spent?.core) throw Object.assign(new Error('not asked'), { spent: spent.core });
      last = await api.lastRun(workflow);
    } catch (error) {
      if (!error.spent) throw error;
      onSpent?.(error.spent);
      latest = before?.main ?? {};
      mainReadAt = before?.mainReadAt ?? before?.readAt ?? null;
      break;
    }
    if (last)
      latest[name] = {
        status: last.status,
        conclusion: last.conclusion,
        sha: last.head_sha,
        id: last.id,
        at: last.created_at,
      };
  }
  // The live client is not GitHub; not reading it does not spoil the feed.
  let live = null;
  try {
    live = await api.live();
  } catch {
    live = null;
  }
  const failures = readFailures(prs, known, api, now);
  const readAt = now();
  return {
    readAt,
    prs,
    main: latest,
    mainReadAt: mainReadAt === undefined ? readAt : mainReadAt,
    live,
    failures,
    graphql: { ...allowance, cost },
  };
}

export function store(dir) {
  const file = join(dir, 'status.json');
  const lock = join(dir, 'refreshing');
  const allowance = join(dir, 'allowance.json');
  mkdirSync(dir, { recursive: true });
  return {
    read() {
      try {
        const feed = JSON.parse(readFileSync(file, 'utf8'));
        return Number.isFinite(feed.readAt) && feed.prs ? feed : null;
      } catch {
        return null;
      }
    },
    write(feed) {
      const part = `${file}.${process.pid}`;
      writeFileSync(part, JSON.stringify(feed));
      renameSync(part, file);
    },
    /** `{ core?, graphql? }`: the allowances known to be used up now. */
    spent(now = Date.now) {
      try {
        const all = Object.entries(JSON.parse(readFileSync(allowance, 'utf8')));
        return Object.fromEntries(all.filter(([, seen]) => seen.until > now()));
      } catch {
        return {};
      }
    },
    setSpent(seen, now = Date.now) {
      if (!Number.isFinite(seen.until)) return;
      const part = `${allowance}.${process.pid}`;
      writeFileSync(part, JSON.stringify({ ...this.spent(now), [seen.resource]: seen }));
      renameSync(part, allowance);
    },
    /** One refresher at a time; a dead one is replaced after 90 seconds. */
    lock(now = Date.now) {
      try {
        mkdirSync(lock);
        return true;
      } catch {
        try {
          if (now() - statSync(lock).mtimeMs > LOCK_STALE_MS) {
            rmSync(lock, { recursive: true, force: true });
            mkdirSync(lock);
            return true;
          }
        } catch {
          /* another agent has it */
        }
        return false;
      }
    },
    unlock: () => rmSync(lock, { recursive: true, force: true }),
  };
}

/** The shared feed, read from GitHub only when nobody has in three minutes. */
export async function feed(cache, api, { now = Date.now, pause = sleep, fresh = FRESH_MS } = {}) {
  const current = () => {
    const held = cache.read();
    return held && now() - held.readAt < fresh ? held : null;
  };
  let held = current();
  if (held) return { feed: held };
  const out = cache.spent(now).graphql;
  if (out) return { feed: cache.read(), problem: tellSpent(out) };
  if (!cache.lock(now)) {
    // Somebody is asking right now: their answer is ours.
    for (let i = 0; i < 40; i += 1) {
      await pause(1000);
      held = current();
      if (held) return { feed: held };
      if (cache.lock(now)) break;
      if (i === 39) return { feed: cache.read(), problem: 'another agent is still reading GitHub' };
    }
  }
  try {
    held = current();
    if (held) return { feed: held };
    const before = cache.read();
    const read = await refresh(api, now, before?.failures, {
      before,
      spent: cache.spent(now),
      onSpent: (seen) => cache.setSpent(seen, now),
    });
    cache.write(read);
    return { feed: read };
  } catch (error) {
    if (error.spent) {
      cache.setSpent(error.spent, now);
      return { feed: cache.read(), problem: tellSpent(error.spent) };
    }
    const said = String(error.stderr || error.message)
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 200);
    return { feed: cache.read(), problem: said || 'GitHub could not be read' };
  } finally {
    cache.unlock();
  }
}

/** One that is not in the feed (finished, or untouched for days): read once, then shared. */
export async function findPr(number, held, cache, api) {
  if (held.prs[number]) return held.prs[number];
  const named = held.named?.[number];
  if (named) return named;
  const node = await api.onePr(number);
  if (!node) throw new Error(`there is no pull request #${number}`);
  const found = readRollup(node);
  const latest = cache.read() ?? held;
  latest.named = held.named = { ...latest.named, [number]: found };
  cache.write(latest);
  return found;
}

export function describe(pr) {
  if (pr.state === 'MERGED')
    return `#${pr.number} MERGED ${String(pr.merged).slice(0, 10)}  ${pr.title}`;
  if (pr.state === 'CLOSED') return `#${pr.number} CLOSED  ${pr.title}`;
  const failed = Number.isFinite(pr.failed) ? pr.failed : pr.red;
  const cancelled = Number.isFinite(pr.cancelled) ? pr.cancelled : 0;
  const left = pr.leftover
    ? ` (${pr.leftover} more left in red by a draft or cancelled run that does not decide)`
    : '';
  const untested = pr.untested ? `${pr.untested} NOT TESTED YET (draft run), ` : '';
  const checks =
    (pr.leftover || pr.untested) && failed + cancelled + pr.running === 0
      ? `${untested}${pr.passed} passed`
      : pr.untested
        ? `${untested}${failed} FAILED (${cancelled} cancelled), ${pr.running} running, ${pr.passed} passed`
        : cancelled > 0
          ? `${failed} FAILED (${cancelled} cancelled), ${pr.running} running, ${pr.passed} passed`
          : pr.red
            ? `${pr.red} RED, ${pr.running} running, ${pr.passed} passed`
            : pr.total === 0
              ? 'no checks yet'
              : pr.running
                ? `${pr.running} running, ${pr.passed} passed`
                : `all ${pr.passed} passed`;
  const notes = [
    pr.draft && 'draft',
    pr.mergeable === 'CONFLICTING' && 'CONFLICTS WITH MAIN',
    pr.armed && 'auto-merge armed',
  ].filter(Boolean);
  return `#${pr.number} ${String(pr.head).slice(0, 10)}  ${checks}${left}${notes.length ? `  [${notes.join(', ')}]` : ''}  ${pr.title}`;
}
/** Nothing further will happen to it by waiting. */
export const settled = (pr) =>
  pr.state !== 'OPEN' ||
  pr.red > 0 ||
  pr.mergeable === 'CONFLICTING' ||
  (pr.total > 0 && pr.running === 0);

const LAWS_STATUS_CONTEXT = 'Laws pass on the merge with current main';
const LAWS_WORKFLOW_JOBS = new Set([
  'Say the laws check has started',
  'Run the laws on the merge',
  'Post the laws verdict',
  'Renew the verdicts main has outgrown',
]);

const KINDS = ['FAILED', 'CANCELLED', 'UNTESTED', 'LEFTOVER'];
/** A red check that says itself it only heard of a cancellation. */
const SAYS_CANCELLED = /\(cancelled\)|=cancelled\b/i;
const notes = (check) => check?.annotations?.nodes ?? [];

/**
 * What each run on the commit was: `Map(suite id -> 'draft' | 'cancelled' | 'complete')`, and
 * whether another run of the same workflow decides in its place. A draft run never decides
 * beside one that is not; a cancelled one never beside one that is neither. The order the runs
 * were made in is not read: on 2027-01-01 the older of two runs of #15696 was the complete one.
 */
export function readRuns(nodes) {
  const runs = new Map();
  for (const check of nodes || []) {
    const suite = check?.checkSuite;
    const workflow = suite?.workflowRun?.workflow?.name;
    if (!workflow) continue;
    const seen = runs.get(suite.databaseId) ?? {
      workflow,
      was: suite.conclusion === 'CANCELLED' ? 'cancelled' : 'complete',
    };
    if (
      check.name?.startsWith(DRAFT_NAME) ||
      notes(check).some((note) => note.title === DRAFT_NOTICE)
    )
      seen.was = 'draft';
    runs.set(suite.databaseId, seen);
  }
  for (const [id, run] of runs)
    run.decides = ![...runs].some(
      ([other, { workflow, was }]) =>
        other !== id &&
        workflow === run.workflow &&
        ((run.was === 'draft' && was !== 'draft') ||
          (run.was === 'cancelled' && was === 'complete'))
    );
  return runs;
}

/**
 * Split true FAILED checks from CANCELLED cascade checks and sort true FAILED
 * checks first, ordered by earliest `completedAt` so the root-cause failing
 * shard is always line 1.
 *
 * When a newer `Laws pass on the merge with current main` commit status is
 * already SUCCESS, cancelled jobs from an earlier superseded `Laws on current
 * main` workflow run are omitted so they do not appear as false RED noise.
 *
 * LEFTOVER: red left by a run that does not decide (readRuns). UNTESTED: a draft run's check
 * for work that only a complete run does, with no complete run on the commit yet.
 */
export function classifyAndSortRedChecks(nodes) {
  const lawsPassed = (nodes || []).some(
    (c) => c?.context === LAWS_STATUS_CONTEXT && String(c?.state ?? '').toUpperCase() === 'SUCCESS'
  );
  const items = [];
  const runs = readRuns(nodes);
  for (const c of nodes || []) {
    const rawState = String(c?.conclusion ?? c?.state ?? '').toUpperCase();
    if (!RED.has(rawState)) continue;
    const from = runs.get(c?.checkSuite?.databaseId);
    const ownNotice =
      c?.name?.startsWith(DRAFT_NAME) || notes(c).some((note) => note.title === DRAFT_NOTICE);
    const kind =
      from && !from.decides
        ? 'LEFTOVER'
        : from?.was === 'draft' && ownNotice
          ? 'UNTESTED'
          : CANCELLED_STATES.has(rawState) ||
              (from?.was === 'cancelled' &&
                notes(c).some((note) => SAYS_CANCELLED.test(`${note.title} ${note.message}`)))
            ? 'CANCELLED'
            : 'FAILED';
    const name = c?.name ?? c?.context ?? '(unnamed)';
    if (lawsPassed && kind === 'CANCELLED' && LAWS_WORKFLOW_JOBS.has(name)) continue;
    const completedMs = c?.completedAt ? Date.parse(c.completedAt) : Number.POSITIVE_INFINITY;
    items.push({
      kind,
      state: rawState,
      name,
      url: c?.detailsUrl ?? c?.targetUrl ?? '',
      completedAt: c?.completedAt ?? null,
      completedMs: Number.isFinite(completedMs) ? completedMs : Number.POSITIVE_INFINITY,
    });
  }
  items.sort((a, b) => {
    if (a.kind !== b.kind) return KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind);
    if (a.completedMs !== b.completedMs) return a.completedMs - b.completedMs;
    return a.name.localeCompare(b.name);
  });
  return items;
}

async function redChecks(number, api) {
  const nodes = [];
  let after = null;
  for (let page = 0; page < 5; page += 1) {
    const data = await api.checks(number, after);
    const contexts =
      data.repository.pullRequest.commits.nodes[0]?.commit.statusCheckRollup?.contexts;
    for (const c of contexts?.nodes || []) nodes.push(c);
    if (!contexts?.pageInfo.hasNextPage) break;
    after = contexts.pageInfo.endCursor;
  }
  return classifyAndSortRedChecks(nodes);
}

/**
 * The pull request with its red checks told apart. Read once per reading of the feed and
 * kept in it for everybody. What cannot be read stays as red as GitHub counted it.
 */
async function judged(pr, held, cache, api, now) {
  if (!pr.red || pr.state !== 'OPEN') return { pr };
  let checks = held.red?.[pr.number]?.head === pr.head ? held.red[pr.number].checks : null;
  if (!checks) {
    const out = cache.spent(now).graphql;
    if (out) return { pr, problem: tellSpent(out) };
    try {
      checks = await redChecks(pr.number, api);
    } catch (error) {
      if (error.spent) cache.setSpent(error.spent, now);
      return {
        pr,
        problem: error.spent
          ? tellSpent(error.spent)
          : String(error.stderr || error.message)
              .trim()
              .slice(0, 200),
      };
    }
    const latest = cache.read() ?? held;
    held.red = { ...latest.red, [pr.number]: { head: pr.head, checks } };
    if (latest.readAt === held.readAt) cache.write({ ...latest, red: held.red });
  }
  // Nothing came back for a pull request GitHub counts red checks on: not an answer.
  if (!checks.length) return { pr, checks };
  const count = (kind) => checks.filter((check) => check.kind === kind).length;
  const [failed, cancelled, untested, leftover] = KINDS.map(count);
  return {
    pr: { ...pr, failed, cancelled, untested, leftover, red: failed + cancelled + untested },
    checks,
  };
}

export async function run(argv, { cache, api, now = Date.now, pause = sleep, say = console.log }) {
  const at = argv.indexOf('--wait');
  const waitMs = at < 0 ? 0 : Math.min(60, Number(argv[at + 1]) || 0) * 60_000;
  const words = argv.filter((word, i) => !word.startsWith('--') && (at < 0 || i !== at + 1));
  const numbers = words[0] === 'pr' ? words.slice(1).map((n) => Number(n.replace('#', ''))) : [];
  if (
    (words[0] && words[0] !== 'pr') ||
    numbers.some((n) => !(n > 0)) ||
    (words[0] === 'pr' && !numbers.length)
  ) {
    say('usage: gh-status.mjs [pr <number> ...] [--failing] [--wait <minutes>] [--json]');
    return 3;
  }
  const until = now() + waitMs;
  for (;;) {
    const { feed: held, problem } = await feed(cache, api, { now, pause });
    if (!held) {
      say(`COULD NOT TELL: ${problem}`);
      return 3;
    }
    let prs;
    const red = new Map();
    let unread = null;
    try {
      prs = [];
      for (const number of numbers) {
        const told = await judged(await findPr(number, held, cache, api), held, cache, api, now);
        prs.push(told.pr);
        red.set(number, told.checks ?? []);
        unread ??= told.problem;
      }
    } catch (error) {
      say(
        `COULD NOT TELL: ${String(error.stderr || error.message)
          .trim()
          .slice(0, 200)}`
      );
      return 3;
    }
    const left = held.readAt + FRESH_MS - now();
    if (numbers.length && !prs.every(settled) && now() + Math.max(left, 0) < until) {
      await pause(Math.max(left, 5000));
      continue;
    }
    const age = Math.round((now() - held.readAt) / 1000);
    if (argv.includes('--json'))
      say(
        JSON.stringify(
          numbers.length ? { readAt: held.readAt, problem, prs } : { ...held, problem }
        )
      );
    else {
      say(`Read ${age} s ago${problem ? `. COULD NOT REFRESH: ${problem}` : ''}`);
      if (unread && !problem) say(`COULD NOT TELL THE RED CHECKS APART: ${unread}`);
      const rest = cache.spent(now).core;
      if (rest)
        say(
          `Until ${centralTime(rest.until)} Central ${ALLOWANCES.core} reads are refused (gh api, gh run view, job logs): ${tellSpent(rest)}. git fetch, git push and this command still work.`
        );
      const shared = sharedFailures(held.failures, now);
      if (!numbers.length) for (const one of shared) say(tellShared(one));
      for (const pr of prs) {
        say(describe(pr));
        const own = held.failures?.[pr.head]?.tests ?? [];
        for (const one of shared) if (own.includes(one.test)) say(`    ${tellShared(one)}`);
        if (argv.includes('--failing'))
          for (const check of red.get(pr.number) ?? [])
            say(`    ${check.kind.padEnd(9)}  ${check.name}  ${check.url}`);
      }
      if (!numbers.length) {
        if (held.mainReadAt !== undefined && held.mainReadAt !== held.readAt)
          say(
            held.mainReadAt
              ? `Main's runs are as they were at ${centralTime(held.mainReadAt)} Central`
              : "Main's runs could not be read"
          );
        say(`Live client ${held.live ? held.live.slice(0, 10) : 'could not be read'}`);
        for (const name of Object.keys(MAIN_WORKFLOWS)) {
          const last = held.main[name];
          say(
            `${name} on main: ${last ? `${last.conclusion ?? last.status} at ${last.sha.slice(0, 10)} (run ${last.id})` : 'no recent run'}`
          );
        }
        const open = Object.values(held.prs);
        say(
          `${open.length} pull requests touched in the last three days, ${open.filter((pr) => pr.red).length} with a red check`
        );
        say(
          `GraphQL allowance left ${held.graphql.remaining}; this read cost ${held.graphql.cost}`
        );
      }
    }
    if (problem) return 3;
    return prs.some((pr) => pr.red > 0) ? 1 : 0;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = process.env.CA_GH_STATUS_DIR || join(homedir(), '.cache', 'club-arena-gh-status');
  process.exitCode = await run(process.argv.slice(2), { cache: store(dir), api: github() });
}
