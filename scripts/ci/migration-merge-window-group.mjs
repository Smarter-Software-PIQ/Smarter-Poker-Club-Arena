#!/usr/bin/env node
/**
 * THE MIGRATION MERGE WINDOW, ON A MERGE GROUP (2026-12-31).
 *
 * "Migration merge window" is a required status (migration-merge-window.mjs):
 * an engine migration or a release-control change merges only while the applier
 * admits an install. On a pull request the status follows the clock and
 * auto-merge lands the pull request the minute it turns green.
 *
 * A merge queue does not merge a pull request. It merges the commit it built
 * for it, and only after every required check has answered on THAT commit,
 * which is many minutes after the pull request entered the queue. A window is
 * about seventeen minutes long. So the answer on the queued commit is the one
 * that decides when the merge happens, and it is written by this file.
 *
 * What it answers for one queue entry (the commit GitHub built for one pull
 * request, on top of every entry ahead of it):
 *   - the entry changes no engine migration and no release control: success,
 *     at once. What an entry AHEAD of it changes is judged on that entry's own
 *     commit; this one cannot merge before it;
 *   - a written outage override on its pull request: success;
 *   - otherwise it waits: pending while its other required checks run, success
 *     only in a minute when the window is open (and stays open for the merge in
 *     flight) AND every other required check has passed on this commit, so the
 *     green answer and the merge are seconds apart;
 *   - the window closes first, or this run must stop: failure. GitHub then
 *     takes the pull request out of the queue; it is queued again in the next
 *     window. A window that closes while a group waits never merges late;
 *   - a version or name clash with the tree it lands on, a function body main
 *     redefined unseen, a failed law on the merge: failure, as on a pull request,
 *     but judged against the exact commit the entry lands on.
 * Whatever cannot be read is failure, or stays pending until the queue's own
 * time limit removes the entry. Nothing here can answer success by default.
 *
 * TRUSTED BY CONSTRUCTION. migration-merge-window-merge-group.yml runs on
 * workflow_run, so GitHub runs main's copy of the workflow and of this file.
 * The queued commit is read as data through the API and never checked out.
 *
 * NOTHING HERE RUNS UNTIL THE QUEUE IS ON. Its only caller is that workflow,
 * and that workflow starts only when a merge group exists.
 */
import { pathToFileURL } from 'node:url';
import { REQUIRED_CHECKS } from './apply-main-ruleset.mjs';
import { declaredCutoverCadence } from './release-freeze-admission.mjs';
import { controlLists, releaseControlChanges } from './release-control-paths.mjs';
import { bodyReader, functionsOf, unseenBodyHold } from './unseen-function-bodies.mjs';
import {
  MERGE_IN_FLIGHT_MARGIN_MINUTES,
  MERGE_WINDOW_CONTEXT,
  chicagoTime,
  failedLawHold,
  gh,
  mergeWindowCloses,
  mergeWindowOpen,
  mergeWindowVerdict,
  migrationIdentityHolds,
  nextMergeWindow,
  ordinaryMigrations,
  outageOverride,
} from './migration-merge-window.mjs';
import { liveQueueEntry, migrationTree, readQueuedCommit, trustedGroup } from './merge-group.mjs';

const MINUTE = 60_000;
const MIGRATION_PATH = /^supabase\/migrations\/[^/]+\.sql$/;
/** How long one run waits for a group. Under the job's timeout-minutes, so this file decides when it stops, not the runner. */
export const GROUP_KEEPER_MAX_MINUTES = 40;
/** How often a waiting group is read again. */
export const GROUP_POLL_MS = 30_000;
/** Once green, how often it is read until it has merged or the window closes. */
export const GROUP_GREEN_POLL_MS = 15_000;
/** How long a read may keep failing, with nothing green written, before the answer is failure. */
export const GROUP_READ_GRACE_MS = 5 * 60_000;
/** How long a queue that does not list the entry yet is asked again before the entry is called gone. */
export const GROUP_ENTRY_GRACE_MS = 90_000;
export const GROUP_LEFT_QUEUE = 'This merge group is no longer in the queue';
export const GROUP_WINDOW_CLOSED = 'The install window closed while this group was queued; queue it again in the next window';
export const GROUP_KEEPER_STOPPED = 'Its other required checks had not passed when this run had to stop; queue it again';
const cut = (s) => (s.length <= 140 ? s : `${s.slice(0, 137)}...`);

/** True when this entry's own files wait for an install window. */
export function waitsForWindow(files, lists = controlLists()) {
  return ordinaryMigrations(files).length > 0 || releaseControlChanges(files, lists).length > 0;
}

/**
 * The status for one queue entry at nowMs: { state, description, final }.
 * state is 'success', 'failure' or 'pending'; final means no later minute can
 * change it, so the run may leave.
 *   files         what the entry's own commit changes, { path, changeType, sql }
 *   labels, body  its pull request's, for the written outage override
 *   identityHold  a version or name clash with the tree it lands on, or null
 *   lawHold       a failed law on the merge, or null
 *   bodyHold      a function body the tree it lands on redefined unseen, or null
 *   othersGreen   every other required check has passed on this commit
 *   stopAtMs      when this run must stop
 */
export function groupWindowVerdict({ nowMs, cadence, files, labels, body, identityHold = null, lawHold = null, bodyHold = null, othersGreen = false, stopAtMs = Infinity, lists = controlLists() }) {
  if (!Number.isFinite(nowMs)) throw new Error('nowMs must be a finite epoch millisecond');
  const fail = (description) => ({ state: 'failure', description: cut(description), final: true });
  // A clash is never opened, not by a window and not by an outage override: the second file would merge and never install.
  if (identityHold) return fail(identityHold);
  // Not opened by an outage override either: the installer would refuse the file, or the older body would win.
  if (bodyHold) return fail(bodyHold);
  if (lawHold) return fail(lawHold);
  if (!waitsForWindow(files, lists)) {
    // The pull request rule's own answer and text ("No ordinary migration", "Non-engine migration(s)").
    const said = mergeWindowVerdict({ nowMs, cadence, baseRef: 'main', files, labels, body, lists });
    return said.state === 'success' ? { ...said, final: true } : fail(said.description);
  }
  const why = outageOverride(labels, body);
  if (why) return { state: 'success', description: cut(`Outage override: ${why}`), final: true };
  if (mergeWindowOpen(nowMs, cadence)) {
    const closes = chicagoTime(mergeWindowCloses(nowMs, cadence));
    return othersGreen
      ? { state: 'success', description: cut(`Install window open: this group merges before ${closes}`), final: false }
      : { state: 'pending', description: cut(`Install window open until ${closes}: waiting for this group's other required checks`), final: false };
  }
  const next = nextMergeWindow(nowMs, cadence);
  if (next !== null && next < stopAtMs) {
    return { state: 'pending', description: cut(`Waiting for the install window at ${chicagoTime(next)}`), final: false };
  }
  return fail(GROUP_WINDOW_CLOSED);
}

const GREEN_RUN = new Set(['SUCCESS', 'SKIPPED', 'NEUTRAL']);
const HEAD_QUERY = `query($owner:String!,$name:String!,$oid:GitObjectID!){
  repository(owner:$owner,name:$name){
    object(oid:$oid){
      ... on Commit{
        status{contexts{context state}}
        checkSuites(first:100){
          pageInfo{hasNextPage}
          nodes{app{databaseId} checkRuns(first:100,filterBy:{checkType:LATEST}){pageInfo{hasNextPage} nodes{name status conclusion}}}
        }
      }
    }
  }
}`;

/**
 * Whether every OTHER required check has passed on this commit. `commit` is the
 * object the query above returns. A check passes as a commit status in state
 * SUCCESS, or as a check run from the required app (any app when none is
 * pinned) whose every latest run of that name is completed and green, GitHub's
 * own rule for a skipped job included. A list GitHub cut short has not passed.
 */
export function othersHavePassed(commit, required = REQUIRED_CHECKS) {
  if (!commit || typeof commit !== 'object') return false;
  const suites = commit.checkSuites;
  if (!Array.isArray(suites?.nodes) || suites.pageInfo?.hasNextPage !== false) return false;
  if (suites.nodes.some((s) => !Array.isArray(s?.checkRuns?.nodes) || s.checkRuns.pageInfo?.hasNextPage !== false)) return false;
  const statuses = commit.status?.contexts ?? [];
  return required
    .filter((c) => c.context !== MERGE_WINDOW_CONTEXT)
    .every((c) => {
      // A status carries no app; a check pinned to one is answered by that app's check run only.
      if (c.integration_id === undefined && statuses.some((s) => s.context === c.context && String(s.state).toUpperCase() === 'SUCCESS')) return true;
      const runs = suites.nodes
        .filter((s) => c.integration_id === undefined || s.app?.databaseId === c.integration_id)
        .flatMap((s) => s.checkRuns.nodes.filter((r) => r.name === c.context));
      return runs.length > 0 && runs.every((r) => r.status === 'COMPLETED' && GREEN_RUN.has(r.conclusion));
    });
}

function readOthers(repo, head) {
  const [owner, name] = repo.split('/');
  const answer = JSON.parse(gh(['api', 'graphql', '-f', `query=${HEAD_QUERY}`, '-F', `owner=${owner}`, '-F', `name=${name}`, '-F', `oid=${head}`]));
  return othersHavePassed(answer?.data?.repository?.object);
}

const texts = new Map();
/** One migration's text at the queued commit; undefined when unreadable, which the rule counts as an engine migration (held). */
function textAt(repo, sha, path) {
  const key = `${sha}:${path}`;
  if (!texts.has(key)) {
    let text;
    try {
      text = gh(['api', '-H', 'Accept: application/vnd.github.raw', `repos/${repo}/contents/${encodeURIComponent(path).replace(/%2F/g, '/')}?ref=${sha}`]);
    } catch {
      text = undefined;
    }
    texts.set(key, text);
  }
  return texts.get(key);
}

/**
 * What the queued commit itself changes: its single parent (the commit it
 * lands on) and its own files, each migration with its text. Read once; a
 * commit never changes.
 */
export function readGroupFiles({ repo, head }) {
  const commit = readQueuedCommit(gh, repo, head);
  const files = commit.files.map((f) =>
    MIGRATION_PATH.test(f.path) && f.changeType !== 'DELETED' ? { ...f, sql: textAt(repo, head, f.path) } : f
  );
  return { parent: commit.parent, files };
}

/** True when the entry's own commit holds a migration file at all (engine or not). */
export const touchesMigrations = (files) => files.some((f) => MIGRATION_PATH.test(f.path) && f.changeType !== 'DELETED');

/**
 * The two holds read from trees, judged against exactly the tree this entry is
 * merged onto (its parent), not against a main that moves: a version or name
 * the tree already holds, and a function body the tree redefined that the pull
 * request's branch never held. Read once.
 */
export function readGroupHolds({ repo, parent, files, pr, nowMs = Date.now() }) {
  const landsOn = migrationTree(gh, repo, parent);
  const subject = { pr: { number: pr.number, baseRefName: 'main', isDraft: false, updatedAt: null }, files };
  const identityHold = migrationIdentityHolds([subject], { nowMs, baseMigrations: [...landsOn.keys()] }).get(pr.number) ?? null;
  let bodyHold = null;
  if (functionsOf(files).size > 0) {
    try {
      const reader = bodyReader({ gh, repo });
      bodyHold = unseenBodyHold({
        files,
        main: landsOn,
        head: reader.head(pr.headRefOid),
        text: reader.text,
        retired: () => reader.retired(pr.headRefOid),
      });
    } catch (e) {
      bodyHold = cut(`Could not compare its functions with the commit it lands on: ${String(e?.message ?? e)}`);
    }
  }
  return { identityHold, bodyHold };
}

/** True when main holds this commit: it merged. Unreadable is false. */
function mergedIntoMain(repo, head) {
  try {
    const status = JSON.parse(gh(['api', `repos/${repo}/compare/${head}...main?per_page=1`]))?.status;
    return status === 'identical' || status === 'ahead';
  } catch {
    return false;
  }
}

function writeStatus({ repo, head, verdict, targetUrl }) {
  const args = ['api', '-X', 'POST', `repos/${repo}/statuses/${head}`, '-f', `state=${verdict.state}`, '-f', `context=${MERGE_WINDOW_CONTEXT}`, '-f', `description=${verdict.description}`];
  if (targetUrl) args.push('-f', `target_url=${targetUrl}`);
  gh(args);
}

/**
 * Answers for one queued commit and stays with it until the answer is final.
 *
 * An entry whose own commit holds no migration and no release control is
 * answered from the commit alone, in one read: nearly every entry, and none of
 * them may wait on anything else.
 *
 * Any other entry is read from the queue as well (its pull request carries the
 * override, the law verdict and the branch its functions were written on), and
 * the run stays until it left the queue, the window closed or the run must
 * stop. A commit that merged keeps its answer. A read that fails never leaves
 * green standing and never answers success: it is tried again while nothing
 * green is written, for GROUP_READ_GRACE_MS, then it is failure. A write that
 * fails ends the run red.
 */
export async function keepGroup({
  repo,
  head,
  cadence = declaredCutoverCadence(),
  targetUrl,
  now = () => Date.now(),
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  log = console.log,
  filesOf = readGroupFiles,
  entryOf = (h) => liveQueueEntry(gh, repo, h),
  holdsOf = readGroupHolds,
  others = readOthers,
  merged = (h) => mergedIntoMain(repo, h),
  write = writeStatus,
}) {
  const started = now();
  const stopAtMs = started + GROUP_KEEPER_MAX_MINUTES * MINUTE;
  let written = null;
  const say = (verdict) => {
    if (written && written.state === verdict.state && written.description === verdict.description) return;
    write({ repo, head, verdict, targetUrl });
    written = verdict;
    log(`${head.slice(0, 12)} ${verdict.state}: ${verdict.description}`);
  };
  const fail = (description) => ({ state: 'failure', description: cut(description), final: true });
  let own = null; // the commit's parent and files
  let holds = null; // read once, with the first live entry
  let failingSince = null;
  let absentSince = null;
  for (;;) {
    let verdict;
    try {
      own ??= filesOf({ repo, head });
      const nowMs = now();
      if (!waitsForWindow(own.files) && !touchesMigrations(own.files)) {
        verdict = groupWindowVerdict({ nowMs, cadence, files: own.files, labels: [], body: '' });
      } else {
        const entry = entryOf(head);
        if (!entry) {
          absentSince ??= nowMs;
          if (merged(head)) {
            log(`${head.slice(0, 12)} merged; its answer stands.`);
            return written;
          }
          // GitHub may ask for checks a moment before the queue lists the entry: one short wait, once, before anything is written.
          verdict = !written && nowMs - absentSince < GROUP_ENTRY_GRACE_MS
            ? { state: 'pending', description: 'Reading this merge group', final: false }
            : fail(GROUP_LEFT_QUEUE);
        } else {
          absentSince = null;
          const pr = entry.pullRequest;
          holds ??= holdsOf({ repo, parent: own.parent, files: own.files, pr, nowMs });
          const waits = waitsForWindow(own.files);
          verdict = groupWindowVerdict({
            nowMs,
            cadence,
            files: own.files,
            labels: (pr.labels?.nodes ?? []).map((l) => l.name),
            body: pr.body,
            identityHold: holds.identityHold,
            bodyHold: holds.bodyHold,
            lawHold: failedLawHold({ pr, files: own.files }),
            // Asked only in a minute it can matter: this entry waits and the window is open.
            othersGreen: waits && mergeWindowOpen(nowMs, cadence) ? others(repo, head) : false,
            stopAtMs,
          });
          if (!verdict.final && nowMs >= stopAtMs) verdict = fail(GROUP_KEEPER_STOPPED);
        }
      }
      failingSince = null;
    } catch (e) {
      const text = `Merge window could not be computed: ${String(e?.message ?? e).slice(0, 90)}`;
      log(`Read failed: ${String(e?.message ?? e).slice(0, 200)}`);
      failingSince ??= now();
      verdict = written?.state === 'success' || now() - failingSince >= GROUP_READ_GRACE_MS || now() >= stopAtMs
        ? fail(text)
        : written ?? { state: 'pending', description: 'Reading this merge group', final: false };
    }
    // "Reading" is not worth a write of its own: an absent status is already pending.
    if (verdict.description !== 'Reading this merge group') say(verdict);
    if (verdict.final) return verdict;
    const nowMs = now();
    // On the minute the window stops admitting a merge in flight, not up to a poll later.
    const closes = mergeWindowOpen(nowMs, cadence) ? mergeWindowCloses(nowMs, cadence) : Infinity;
    const poll = verdict.state === 'success' ? GROUP_GREEN_POLL_MS : written ? GROUP_POLL_MS : GROUP_GREEN_POLL_MS;
    await sleep(Math.max(1_000, Math.min(poll, closes - nowMs, stopAtMs - nowMs)));
  }
}

async function main() {
  const repo = process.env.GITHUB_REPOSITORY;
  if (!repo) throw new Error('GITHUB_REPOSITORY is required');
  const { head } = trustedGroup();
  const targetUrl = process.env.GITHUB_SERVER_URL && process.env.GITHUB_RUN_ID
    ? `${process.env.GITHUB_SERVER_URL}/${repo}/actions/runs/${process.env.GITHUB_RUN_ID}`
    : undefined;
  console.log(`Merge group ${head}; the merge in flight is given ${MERGE_IN_FLIGHT_MARGIN_MINUTES} minutes.`);
  await keepGroup({ repo, head, targetUrl });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((error) => {
    console.error(`[migration-merge-window-group] ${error?.stack ?? error}`);
    process.exit(1);
  });
}
