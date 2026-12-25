#!/usr/bin/env node
/**
 * A FINISHED PULL REQUEST DOES NOT MISS ITS WINDOW UNSEEN (2026-12-25).
 *
 * GitHub merges the armed pull requests one after another when a migration
 * window opens. A merge changes main, and one that GitHub was merging at that
 * second loses its auto-merge: "Base branch was modified" (parent_mismatch).
 * Nothing tells anybody. On 2026-12-25 at 4:15 AM Chicago #14380, #14397 and
 * #14401 were dropped within four seconds of each other, all green; #14380
 * merged three hours later only because an agent happened to look.
 *
 * WHO DROPPED IT is in GitHub's own record. The event names the same actor
 * either way, but its reasonCode is parent_mismatch when GitHub did it and
 * manually_disabled when a person did. Only the first is armed again, and only
 * while nothing has changed since:
 *   - the drop is the last word on auto-merge, and it was a squash;
 *   - it happened in the last day (#12607 was dropped on December 3 and is its
 *     owner's to bring up to date);
 *   - no commit, force push, close or return to draft came after it;
 *   - .github/scripts/unfinished-work-guard.sh does not hold it (draft, hold
 *     label, wip branch or subject).
 * Any other reason, or one GitHub adds later, is reported and never armed.
 *
 * Arming restores what the owner of the pull request had already asked for. It
 * is not an approval: GitHub still merges only when every required check is
 * green, and --match-head-commit refuses a head this did not judge. It is done
 * as the estate App, because a merge made by the job token starts no workflow.
 *
 * It runs beside the merge window keeper, for as long as the window the keeper
 * holds, and once on every push to main outside one. It adds no timer.
 *
 * Run:  node scripts/ci/dropped-auto-merge.mjs keep      (GH_TOKEN reads, REARM_TOKEN arms)
 *       DATABASE_URL=... node scripts/ci/dropped-auto-merge.mjs record
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { declaredCutoverCadence } from './release-freeze-admission.mjs';
import {
  KEEPER_HORIZON_MINUTES,
  chicagoTime,
  ghRunner,
  mergeWindowCloses,
  nextMergeWindow,
} from './migration-merge-window.mjs';
import { waitForTurn } from './one-merge-at-a-time.mjs';
import { CLOSED, FLEET_TASK_ID, lastClosedWindow } from './merge-window-watch.mjs';

export const SOURCE = 'club-arena.dropped-auto-merge';
export const ALERT_NAME = 'PullRequestMissedItsMergeWindow';
/** GitHub's reasonCode when a merge of another pull request made it give this one up. */
export const DROPPED_BY_GITHUB = 'parent_mismatch';
export const DISARMED_BY_A_PERSON = 'manually_disabled';
export const PASS_EVERY_MS = 20_000;
/** A pull request GitHub was merging in the last second is dropped after the close. */
export const AFTER_CLOSE_MS = 60_000;
export const UNKNOWN = 3;
const MINUTE = 60_000;
/** An older drop is not a merge that was interrupted: main has moved on for days, and its owner decides. */
export const REARM_WITHIN_MS = 24 * 60 * MINUTE;

const ARM_EVENTS = {
  AutoMergeEnabledEvent: 'merge',
  AutoRebaseEnabledEvent: 'rebase',
  AutoSquashEnabledEvent: 'squash',
};
const CHANGED_SINCE = new Set([
  'PullRequestCommit',
  'HeadRefForcePushedEvent',
  'ConvertToDraftEvent',
  'ClosedEvent',
]);

/**
 * What to do about one pull request:
 *   { state: 'none' }                       armed, never armed, or a person's decision
 *   { state: 'rearm' | 'report', droppedAt, reasonCode, why }
 */
export function judge(pr, held = () => null, nowMs = Date.now()) {
  if (pr.state !== 'OPEN' || pr.baseRefName !== 'main' || pr.autoMergeRequest) return { state: 'none' };
  const items = pr.timelineItems?.nodes ?? [];
  let at = -1;
  items.forEach((item, i) => {
    if (item.__typename === 'AutoMergeDisabledEvent' || ARM_EVENTS[item.__typename]) at = i;
  });
  const last = items[at];
  if (last?.__typename !== 'AutoMergeDisabledEvent') return { state: 'none' };
  if (last.reasonCode === DISARMED_BY_A_PERSON) return { state: 'none' };
  const drop = { droppedAt: last.createdAt, reasonCode: last.reasonCode ?? 'none given' };
  // A push, a close or a return to draft is a person's newer word on it.
  if (items.slice(at + 1).some((item) => CHANGED_SINCE.has(item.__typename))) return { state: 'none' };
  if (pr.isDraft) return { state: 'none' };
  if (!(nowMs - Date.parse(last.createdAt) < REARM_WITHIN_MS)) return { state: 'none' };
  const report = (why) => ({ state: 'report', ...drop, why });
  if (last.reasonCode !== DROPPED_BY_GITHUB) return report(`GitHub gave the reason ${drop.reasonCode}`);
  const armed = items.slice(0, at).findLast((item) => ARM_EVENTS[item.__typename]);
  if (ARM_EVENTS[armed?.__typename] !== 'squash') return report('it was not armed as a squash merge');
  if (pr.isCrossRepository) return report('it comes from a fork');
  const hold = held(pr);
  if (hold) return report(hold);
  return { state: 'rearm', ...drop, why: 'another merge changed main at that second' };
}

/** The one written rule for unfinished work; a guard that cannot answer holds. */
export function guardHold(pr) {
  const run = spawnSync(
    'bash',
    [
      '.github/scripts/unfinished-work-guard.sh',
      pr.headRefName,
      pr.commits?.nodes?.[0]?.commit?.messageHeadline ?? '',
      String(Boolean(pr.isDraft)),
      (pr.labels?.nodes ?? []).map((l) => l.name).join(','),
    ],
    { encoding: 'utf8' }
  );
  if (run.status === 0) return null;
  return run.status === 10 ? run.stdout.trim() : 'the unfinished-work guard could not answer';
}

// -- GitHub -------------------------------------------------------------------
function gh(args, token) {
  return execFileSync('gh', args, {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 60_000,
    env: token ? { ...process.env, GH_TOKEN: token } : process.env,
  });
}

const EVENTS =
  'AUTO_MERGE_ENABLED_EVENT,AUTO_REBASE_ENABLED_EVENT,AUTO_SQUASH_ENABLED_EVENT,AUTO_MERGE_DISABLED_EVENT';
const DROP = '... on AutoMergeDisabledEvent{ createdAt reasonCode }';
// A drop is an update, so the hundred last updated hold every recent one.
const RECENT = `query($owner:String!,$name:String!){ repository(owner:$owner,name:$name){
  pullRequests(states:OPEN,first:100,baseRefName:"main",orderBy:{field:UPDATED_AT,direction:DESC}){
    nodes{ number isDraft autoMergeRequest{ enabledAt }
      timelineItems(last:1,itemTypes:[${EVENTS}]){ nodes{ __typename ${DROP} } } } } } }`;
const ONE = `query($owner:String!,$name:String!,$number:Int!){ repository(owner:$owner,name:$name){
  pullRequest(number:$number){
    number title state isDraft baseRefName headRefName headRefOid isCrossRepository
    autoMergeRequest{ enabledAt }
    labels(first:30){ nodes{ name } }
    commits(last:1){ nodes{ commit{ messageHeadline } } }
    timelineItems(last:60,itemTypes:[${EVENTS},PULL_REQUEST_COMMIT,HEAD_REF_FORCE_PUSHED_EVENT,CONVERT_TO_DRAFT_EVENT,CLOSED_EVENT]){
      nodes{ __typename ${DROP} } } } } }`;

const ask = (query, repo, extra = []) => {
  const [owner, name] = repo.split('/');
  const answer = JSON.parse(
    gh(['api', 'graphql', '-f', `query=${query}`, '-F', `owner=${owner}`, '-F', `name=${name}`, ...extra])
  );
  return answer.data.repository;
};

export const github = {
  /** Open pull requests whose last word on auto-merge is that it was taken off. */
  unarmed: (repo) =>
    ask(RECENT, repo).pullRequests.nodes.filter(
      (pr) =>
        !pr.isDraft &&
        !pr.autoMergeRequest &&
        pr.timelineItems.nodes[0]?.__typename === 'AutoMergeDisabledEvent' &&
        pr.timelineItems.nodes[0].reasonCode !== DISARMED_BY_A_PERSON
    ),
  one: (repo, number) => ask(ONE, repo, ['-F', `number=${number}`]).pullRequest,
  /** Waits, about 100 s at most, until no other armed pull request is merging. */
  quiet: (repo, number) => waitForTurn(ghRunner, { repo, number, now: Date.now, deadline: Infinity, arming: true }),
  // On a pull request that is already clean, gh merges it now: what auto-merge would have done.
  arm: (repo, pr) =>
    gh(
      ['pr', 'merge', String(pr.number), '--repo', repo, '--squash', '--auto', '--match-head-commit', pr.headRefOid],
      process.env.REARM_TOKEN
    ),
};

/** One pass: arm again what GitHub dropped. One refusal never stops the rest. */
export function pass({ repo, api = github, held = guardHold, log = console.log, now = () => Date.now() }) {
  const results = [];
  for (const { number } of api.unarmed(repo)) {
    try {
      let pr = api.one(repo, number);
      let verdict = judge(pr, held, now());
      if (verdict.state === 'rearm') {
        // The keeper opens one merge at a time (one-merge-at-a-time.mjs). Arming a
        // green pull request merges it at once, so it takes its turn, and is read
        // and judged again after the wait.
        api.quiet(repo, number);
        pr = api.one(repo, number);
        verdict = judge(pr, held, now());
      }
      if (verdict.state === 'none') continue;
      if (verdict.state === 'rearm') api.arm(repo, pr);
      results.push({ number, ...verdict, done: verdict.state === 'rearm' });
      log(
        verdict.state === 'rearm'
          ? `#${number}: GitHub dropped its auto-merge at ${chicagoTime(Date.parse(verdict.droppedAt))} (${verdict.why}); armed again.`
          : `#${number}: auto-merge was dropped at ${chicagoTime(Date.parse(verdict.droppedAt))}; not armed: ${verdict.why}.`
      );
    } catch (error) {
      results.push({ number, state: 'failed', done: false });
      log(`::warning::#${number}: could not be armed again: ${String(error?.stderr || error?.message || error).trim().slice(0, 300)}`);
    }
  }
  return results;
}

/** Passes for as long as the window that is open or near; one pass when none is. */
export async function keep({
  repo,
  cadence = declaredCutoverCadence(),
  now = () => Date.now(),
  sleep = (ms) => new Promise((done) => setTimeout(done, ms)),
  once = pass,
  log = console.log,
}) {
  const started = now();
  const next = nextMergeWindow(started, cadence);
  const near = next !== null && next - started <= KEEPER_HORIZON_MINUTES * MINUTE;
  const until = near ? mergeWindowCloses(Math.max(next, started), cadence) + AFTER_CLOSE_MS : started;
  if (near) log(`Watching the merge window ${chicagoTime(next)} to ${chicagoTime(until - AFTER_CLOSE_MS)}.`);
  let clean = true;
  let passes = 0;
  do {
    if (passes > 0) await sleep(PASS_EVERY_MS);
    passes += 1;
    try {
      once({ repo, log });
      clean = true;
    } catch (error) {
      clean = false; // GitHub did not answer; the next pass asks again
      log(`Pass failed: ${String(error?.stderr || error?.message || error).trim().slice(0, 300)}`);
    }
  } while (now() < until);
  return clean;
}

// -- What still missed its window --------------------------------------------
/** The pull requests GitHub dropped in the last closed window that are still open. */
export function missed(window, judged) {
  return judged.filter(({ droppedAt }) => {
    const at = Date.parse(droppedAt ?? '');
    return at >= window.open && at < window.close + AFTER_CLOSE_MS;
  });
}

/**
 * Fire once for a window; resolve when every pull request it named has merged,
 * closed or been changed by its owner.
 */
export function decide({ window, found, previous, stillOpen }) {
  const open = Boolean(previous && previous.status === 'firing' && !CLOSED.includes(previous.investigation_status));
  const key = window ? `dropped:${new Date(window.open).toISOString()}` : null;
  if (found.length > 0 && !(open && previous.event_key === key)) {
    return {
      status: 'firing',
      severity: 'warning',
      eventKey: key,
      payload: {
        target_task_id: FLEET_TASK_ID,
        window_chicago: `${chicagoTime(window.open)} to ${chicagoTime(window.close)}`,
        pull_requests: found.map(({ number, title, why, armed }) => ({ number, title, armed_again: armed, why })),
        effect: 'finished pull requests did not merge in this window: GitHub took their auto-merge off',
        check_first: 'gh pr view <number>; gh pr merge <number> --squash --auto arms it for the next window',
      },
    };
  }
  if (open && found.length === 0 && stillOpen.length === 0) {
    return {
      status: 'resolved',
      severity: 'info',
      eventKey: `${previous.event_key}:resolved`,
      payload: { target_task_id: FLEET_TASK_ID, resolves: previous.event_key },
    };
  }
  return null;
}

/** Every open pull request GitHub dropped in the window, whether or not it is armed again. */
function readMissed(repo, window) {
  const nodes = ask(
    `query($owner:String!,$name:String!){ repository(owner:$owner,name:$name){
      pullRequests(states:OPEN,first:100,baseRefName:"main",orderBy:{field:UPDATED_AT,direction:DESC}){
        nodes{ number title isDraft autoMergeRequest{ enabledAt }
          timelineItems(last:20,itemTypes:[AUTO_MERGE_DISABLED_EVENT,PULL_REQUEST_COMMIT,HEAD_REF_FORCE_PUSHED_EVENT]){
            nodes{ __typename ${DROP} } } } } } }`,
    repo
  ).pullRequests.nodes;
  return missed(window, nodes.filter((pr) => !pr.isDraft).map(lastDrop).filter(Boolean));
}

/** The drop that is the newest thing on this pull request, or null. */
export function lastDrop(pr) {
  // Arming it again is not an answer to the window it missed, so that is passed over.
  const last = pr.timelineItems.nodes.filter((item) => !ARM_EVENTS[item.__typename]).at(-1);
  if (last?.__typename !== 'AutoMergeDisabledEvent' || last.reasonCode === DISARMED_BY_A_PERSON) return null;
  return {
    number: pr.number,
    title: pr.title,
    droppedAt: last.createdAt,
    armed: Boolean(pr.autoMergeRequest),
    why: last.reasonCode ?? 'none given',
  };
}

async function database(run) {
  if (!process.env.DATABASE_URL) {
    console.error('COULD NOT TELL  DATABASE_URL is missing; an unavailable answer is not a pass');
    process.exit(UNKNOWN);
  }
  let Client;
  try {
    ({ Client } = createRequire(process.cwd() + '/')('pg'));
  } catch {
    ({ Client } = createRequire(import.meta.url)('pg'));
  }
  const db = new Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
  await db.connect();
  try {
    await db.query("SET statement_timeout = '20s'");
    await run(db);
  } finally {
    await db.end();
  }
}

async function record(repo) {
  const window = lastClosedWindow(Date.now(), declaredCutoverCadence());
  const found = window ? readMissed(repo, window) : [];
  await database(async (db) => {
    const { rows: [previous] } = await db.query(
      `SELECT event_key, status, investigation_status, payload FROM public.operational_alert_events
        WHERE source = $1 AND alertname = $2
        ORDER BY last_received_at DESC, id DESC LIMIT 1`, [SOURCE, ALERT_NAME]);
    const named = previous?.status === 'firing' ? (previous.payload?.pull_requests ?? []) : [];
    const stillOpen = named.filter(({ number }) => {
      const pr = github.one(repo, number);
      return pr.state === 'OPEN' && lastDrop(pr) !== null;
    });
    const outcome = decide({ window, found, previous, stillOpen });
    if (!outcome) {
      console.log('ok    nothing to record');
      return;
    }
    const { rows: [receipt] } = await db.query(
      'SELECT public.fn_record_operational_alert($1,$2,$3,$4,$5,$6::jsonb) AS id',
      [SOURCE, outcome.eventKey, ALERT_NAME, outcome.status, outcome.severity, JSON.stringify(outcome.payload)]);
    if (!receipt || !(Number(receipt.id) > 0)) throw new Error('operational inbox returned no receipt');
    console.log(`${outcome.status}: operational alert ${receipt.id} (${SOURCE}/${ALERT_NAME})`);
  });
}

async function main(mode) {
  const repo = process.env.GITHUB_REPOSITORY;
  if (!repo) throw new Error('GITHUB_REPOSITORY is required');
  if (mode === 'keep') {
    if (!process.env.REARM_TOKEN) throw new Error('REARM_TOKEN is required: no estate App token was minted');
    if (!(await keep({ repo }))) process.exitCode = 1;
    return;
  }
  if (mode === 'record') return record(repo);
  throw new Error('usage: dropped-auto-merge.mjs keep | record');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv[2]).catch((error) => {
    console.error(`COULD NOT TELL  ${error?.message ?? error}`);
    process.exit(UNKNOWN);
  });
}
