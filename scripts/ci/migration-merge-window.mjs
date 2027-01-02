#!/usr/bin/env node
/**
 * A MIGRATION MERGES ONLY INSIDE ITS INSTALL WINDOW (2026-11-26, Antigravity Coordinator).
 *
 * The merge dispatcher holds an ordinary migration merged inside an engine
 * cycle hold or the nightly release schema freeze, and the applier refuses a
 * hand install there (release-freeze-admission.mjs). Holding is not enough:
 * the merge itself puts an uninstalled migration on main, and every Backup
 * candidate built from main after it "lacks an installed migration" until the
 * dispatcher's next window. On 2026-11-25 #12035 merged at 22:54 Chicago, the
 * freeze kept it uninstalled to 04:15, backup-engine.yml refused every later
 * commit and the 01:00 cycle kept serving. Nothing stopped the merge except the
 * merger's memory.
 *
 * The merge is now held to the same windows the applier admits, as the required
 * commit status "Migration merge window" on every open pull request into main:
 *   - no ordinary migration added or changed (a daily-maintenance window file
 *     installs in the 04:00 break by design): success, always;
 *   - an ordinary migration, and releaseFreezeAdmission admits now AND three
 *     minutes from now (a merge in flight still lands inside): success;
 *   - the label "migration-outage-override" plus a body line
 *     "Outage override: <at least 20 characters naming the outage>": success,
 *     the justification is printed in the status;
 *   - anything else: failure, naming when the next window opens.
 * The status flips with the clock. GitHub's schedule is not a clock on this
 * repository (2026-11-26: an hourly audit ran 4 times in 29 hours), so no
 * window depends on it. Every run that finds a window open, or opening within
 * 25 minutes, HOLDS it: it re-sweeps every minute and closes it itself when it
 * ends. Every push to main (merges land many times an hour) holds every pull
 * request when a window is near (pushAction). Any pull request event (push,
 * label, edit) holds its own pull request; `gh workflow run migration-merge-window.yml -f mode=keep`
 * holds it for all of them, and the failure text says so. The :10 keeper and
 * :40 sweep remain as best-effort backstops. A status this cannot compute (a
 * file it cannot read) is failure: it fails closed.
 *
 * One rule: the windows are releaseFreezeAdmission's, never a second copy.
 *
 * A RELEASE-CONTROL CHANGE MERGES IN THE SAME WINDOW (2026-11-26, release
 * custody). A merge that changes one file of the release-control projection
 * (scripts/ci/read-engine-prequalification.py CONTROL_INPUTS, minus pure tests
 * and the server/scripts files RELEASE_SERVER_SCRIPTS does not list;
 * see that file) makes every existing Backup certificate unselectable, exactly as
 * an installed migration does, and a new certificate takes about an hour. That
 * cost two cycles in two days (O27 merged 22:50 Chicago on 11-25; the O31
 * batch at 12:40 on 11-26), each time against a written rule nothing enforced. A pull request that changes a projected
 * file is now held by this same required status to the same minutes: the
 * window opens after a cycle's break, when the certificate it would strand has
 * just been used or refused, and leaves the rest of the three hours for the
 * new certificate. Which paths are projected is read from the Python
 * constants themselves (release-control-paths.mjs), never from a copy.
 */
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import {
  declaredCutoverCadence,
  releaseFreezeAdmission,
  RELEASE_FREEZE_OVERRIDE_MIN_LENGTH,
} from './release-freeze-admission.mjs';
import { windowDeclaration } from './maintenance-window-migrations.mjs';
import { engineObjectsChanged, isNonEngineMigration } from './non-engine-migration.mjs';
import { controlLists, releaseControlChanges } from './release-control-paths.mjs';
import { releasesAutoMerge, waitForRelease, waitForTurn } from './one-merge-at-a-time.mjs';
import { bodyReader, functionsOf, unseenBodyHold } from './unseen-function-bodies.mjs';

export const MERGE_WINDOW_CONTEXT = 'Migration merge window';
export const MERGE_WINDOW_OVERRIDE_LABEL = 'migration-outage-override';
/**
 * A MERGE LEAVES ROOM FOR ITS OWN INSTALL (2027-01-01). The window closes this
 * many minutes before the applier starts to hold installs, because the merge
 * still has to be given a machine, check out and send. #15748 merged at
 * 1:24:44 PM, inside a 3-minute margin; its dispatch job got a machine at
 * 1:32:04, two minutes after the hold began, so its migration waited until
 * 4:10 PM and no build that held the file could be certified for the 4:00 PM
 * cycle, the stuck-knockout fix (#15768) among them.
 * Measured wait for that job's machine, 199 runs, 2026-12-31 18:51 to
 * 2027-01-01 13:39 Chicago: median 18 s, p90 171, p95 274, p99 390, longest
 * 437. Three minutes covers 181 of the 199, five 191, seven 198, eight all.
 * The longest wait plus about 30 s of checkout is 467 s, inside 480.
 */
export const MERGE_IN_FLIGHT_MARGIN_MINUTES = 8;
export const KEEPER_HORIZON_MINUTES = 25;
export const KEEPER_MAX_MINUTES = 40;
/** After the close, an unclean closing pass is retried this often, for at most the grace below. */
export const KEEPER_CLOSE_RETRY_MS = 15_000;
// The hard stop (KEEPER_MAX_MINUTES + this) stays under the job's timeout-minutes,
// so the keeper, not the runner, decides when it stops (law-tested).
export const KEEPER_CLOSE_GRACE_MINUTES = 7;
/** A run with no window within the horizon is one sweep, and it stops writing after this long. */
export const ONE_SWEEP_BUDGET_MINUTES = 20;
const MIGRATION_PATH = /^supabase\/migrations\/[^/]+\.sql$/;
const OVERRIDE_LINE = /^\s*Outage override:\s*(.+?)\s*$/im;
const MINUTE = 60_000;
export const DRAFT_HELD = 'Draft: mark it ready, then it merges 10-22 min after a cycle or 4:15-4:22 AM';
/**
 * A WINDOW OPENS ONLY ACTIVE PULL REQUESTS (2026-11-27, release custody). Each
 * window wrote about 154 statuses at its open and 154 at its close, against
 * GitHub's 80 content-creating requests a minute and 500 an hour, and the close
 * took about 1 min 50 s of a 3-minute in-flight margin. 195 of the 212 held
 * pull requests had not been updated in 7 days: nobody was going to merge them
 * in that window, and every one was flipped green and back. A held pull request
 * is now opened only while its updatedAt is within ACTIVE_PR_DAYS of the
 * verdict's own clock. An inactive one is held with INACTIVE_HELD, one constant
 * text that names no time, so it is written once and never at a boundary (the
 * unchanged-status skip). A push, edit, label, reopen or ready_for_review is a
 * pull_request_target event that re-runs the verdict for that pull request,
 * and the keeper re-reads updatedAt every pass, so a touched pull request is
 * opened in the same window. An updatedAt that cannot be read keeps the window
 * rules (it can only cost writes, never open a closed window).
 * merge-window-watch.mjs samples only pull requests active through the window.
 */
export const ACTIVE_PR_DAYS = 7;
export const ACTIVE_PR_MS = ACTIVE_PR_DAYS * 24 * 60 * MINUTE;
export const INACTIVE_HELD = `Inactive ${ACTIVE_PR_DAYS}+ days: push or edit the PR, then it merges 10-22 min after a cycle or 4:15-4:22 AM`;

/** True when updatedAt is within ACTIVE_PR_DAYS of nowMs, or cannot be read. */
export function pullRequestActive(updatedAt, nowMs) {
  const t = Date.parse(updatedAt ?? '');
  if (!Number.isFinite(t)) return true;
  return nowMs - t < ACTIVE_PR_MS;
}

const chicago = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Chicago',
  hour: 'numeric',
  minute: '2-digit',
});
const chicagoZone = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', timeZoneName: 'short' });
/** "1:27 PM CST" in winter, "1:27 PM CDT" in daylight time (the label was always CST until 2026-11-27). */
export const chicagoTime = (ms) => {
  const zone = chicagoZone.formatToParts(new Date(ms)).find((part) => part.type === 'timeZoneName')?.value;
  return `${chicago.format(new Date(ms))} ${zone === 'CDT' ? 'CDT' : 'CST'}`;
};

/** True when an ordinary migration may merge at nowMs (the applier admits now and through the in-flight margin). */
export function mergeWindowOpen(nowMs, cadence) {
  const admits = (ms) => releaseFreezeAdmission({ nowMs: ms, cadence }).admit === true;
  return admits(nowMs) && admits(nowMs + MERGE_IN_FLIGHT_MARGIN_MINUTES * MINUTE);
}

/**
 * The minute the merge window is next open: the CURRENT minute when it is open
 * at nowMs, otherwise the first whole minute after nowMs that is, within a day;
 * null if none.
 *
 * A ONE-SHOT SWEEP NEVER OPENS A WINDOW (2026-11-27, release custody). This
 * used to round nowMs up to the next whole minute first, so in the last minute
 * of a window (1:26:31 PM) it answered with the NEXT window (4:10 PM) while
 * mergeWindowOpen was still true. keep() then logged "No merge window opens
 * within 25 minutes; one sweep", wrote success and left, and pushAction
 * answered 'sweep': a green status with nobody to close it (run 46056717952,
 * 1:26:57 PM CST). An open window is now its own answer, so every caller holds
 * it to its close.
 */
export function nextMergeWindow(nowMs, cadence) {
  if (mergeWindowOpen(nowMs, cadence)) return Math.floor(nowMs / MINUTE) * MINUTE;
  const start = Math.ceil(nowMs / MINUTE) * MINUTE;
  for (let t = start; t <= start + 24 * 60 * MINUTE; t += MINUTE) {
    if (mergeWindowOpen(t, cadence)) return t;
  }
  return null;
}

/** The last minute of the window open at nowMs (the status must be failure from the minute after). */
export function mergeWindowCloses(nowMs, cadence) {
  let t = Math.floor(nowMs / MINUTE) * MINUTE;
  while (mergeWindowOpen(t + MINUTE, cadence)) t += MINUTE;
  return t + MINUTE;
}

export const RECENT_CLOSE_MINUTES = 15;

/**
 * What a push to main does (2026-11-26). Merges land many times an hour, so a
 * push is the one event that reliably arrives near every window: 'keep' when a
 * window is open or opens within the keeper horizon; 'sweep' when one closed in
 * the last RECENT_CLOSE_MINUTES (a newer push may have cancelled the keeper
 * that was about to close it); otherwise 'none', and the run ends in seconds.
 */
export function pushAction(nowMs, cadence, bringsMigration = false) {
  const next = nextMergeWindow(nowMs, cadence);
  if (next !== null && next - nowMs <= KEEPER_HORIZON_MINUTES * MINUTE) return 'keep';
  const start = Math.floor(nowMs / MINUTE) * MINUTE;
  for (let t = start - RECENT_CLOSE_MINUTES * MINUTE; t < start; t += MINUTE) {
    if (mergeWindowOpen(t, cadence)) return 'sweep';
  }
  // A migration that waits for no window can be mergeable now; the one that just
  // landed may have redefined its function (2026-12-23).
  return bringsMigration ? 'sweep' : 'none';
}

/** The written outage justification, when the label and a long enough body line are both present. */
export function outageOverride(labels, body) {
  if (!Array.isArray(labels) || !labels.includes(MERGE_WINDOW_OVERRIDE_LABEL)) return null;
  const why = String(body ?? '').match(OVERRIDE_LINE)?.[1]?.trim() ?? '';
  return why.length >= RELEASE_FREEZE_OVERRIDE_MIN_LENGTH ? why : null;
}

/**
 * The engine-affecting ordinary migrations among a pull request's files.
 * `files` are { path, changeType, sql } where sql is the head's text
 * (undefined when it could not be read). A file that cannot be read or
 * classified counts as engine-affecting (fail closed). Verified non-engine
 * migrations (isNonEngineMigration) do not wait for engine cutovers
 * (2026-12-22 owner direction).
 */
export function ordinaryMigrations(files) {
  return (files ?? [])
    .filter((f) => MIGRATION_PATH.test(f.path) && f.changeType !== 'DELETED')
    .filter((f) => {
      if (typeof f.sql !== 'string') return true;
      try {
        if (windowDeclaration(f.sql) === 'daily-maintenance') return false;
        if (isNonEngineMigration(f.sql)) return false;
        return true;
      } catch {
        return true;
      }
    })
    .map((f) => f.path);
}

/** The verified non-engine migrations among a pull request's files. */
export function nonEngineMigrations(files) {
  return (files ?? [])
    .filter((f) => MIGRATION_PATH.test(f.path) && f.changeType !== 'DELETED')
    .filter((f) => {
      if (typeof f.sql !== 'string') return false;
      try {
        return windowDeclaration(f.sql) !== 'daily-maintenance' && isNonEngineMigration(f.sql);
      } catch {
        return false;
      }
    })
    .map((f) => f.path);
}

/** "Engine DB change (tournaments) merges", so a held author sees the one thing that waits. */
function heldByEngine(files, ordinary) {
  const sql = (files ?? []).find((f) => ordinary.includes(f.path))?.sql;
  const name = typeof sql === 'string' ? engineObjectsChanged(sql).find((n) => n !== '?') : null;
  return `Engine DB change${name && name.length <= 28 ? ` (${name})` : ''} merges`;
}

/** The status for one pull request at nowMs: { state: 'success'|'failure', description } (description <= 140 chars). */
export function mergeWindowVerdict({ nowMs, cadence, baseRef, files, labels, body, isDraft = false, updatedAt = null, lists = controlLists() }) {
  if (!Number.isFinite(nowMs)) throw new Error('nowMs must be a finite epoch millisecond');
  const cut = (s) => (s.length <= 140 ? s : `${s.slice(0, 137)}...`);
  if (baseRef !== 'main') return { state: 'success', description: 'Not a pull request into main' };
  const ordinary = ordinaryMigrations(files);
  const controls = releaseControlChanges(files, lists);
  if (ordinary.length === 0 && controls.length === 0) {
    const nonEngine = nonEngineMigrations(files);
    if (nonEngine.length > 0) {
      return {
        state: 'success',
        description: 'Non-engine migration(s): does not wait for engine cutover',
      };
    }
    return { state: 'success', description: 'No ordinary migration in this pull request' };
  }
  // A DRAFT IS NEVER OPENED (2026-11-27). GitHub refuses to merge a draft, so a
  // green status on one buys nothing, and 58 of the 212 held pull requests were
  // drafts: 116 of the 427 status writes of one window. The text never changes,
  // so a draft is written once and not again at any boundary. Marking it ready
  // is a pull request event (ready_for_review) and the keeper re-reads isDraft
  // every minute.
  if (isDraft) return { state: 'failure', description: DRAFT_HELD };
  const why = outageOverride(labels, body);
  // An inactive pull request is never opened by a window; the outage override still applies.
  if (!pullRequestActive(updatedAt, nowMs)) {
    return why ? { state: 'success', description: cut(`Outage override: ${why}`) } : { state: 'failure', description: INACTIVE_HELD };
  }
  if (mergeWindowOpen(nowMs, cadence)) {
    const closes = mergeWindowCloses(nowMs, cadence);
    return { state: 'success', description: cut(`Install window open: merge before ${chicagoTime(closes)}`) };
  }
  if (why) return { state: 'success', description: cut(`Outage override: ${why}`) };
  const next = nextMergeWindow(nowMs, cadence);
  // A control-only pull request says so; with a migration the migration text
  // stands (merge-window-watch.mjs reads these openings).
  // The held text names what is the engine's (2026-12-28): "Migrations merge ..." alone
  // read as "everything waits", and agents held client and Hub work until the next cycle.
  const held = ordinary.length === 0 ? 'Release controls merge' : heldByEngine(files, ordinary);
  return {
    state: 'failure',
    description: cut(
      `${held} 10-22 min after a cycle or 4:15-4:22 AM` +
        (next === null ? '' : `; next ${chicagoTime(next)}`) +
        `. Everything else publishes now`
    ),
  };
}

/**
 * ONE MIGRATION VERSION, ONE FILE (2026-12-18). Supabase keys
 * schema_migrations on the 14-digit version, and the installer also treats two
 * names that agree in their first 55 characters as one file, so the second
 * file is silently never run. #13648 (Lightning crowd switch) and #13649 (Home
 * Games round three) each hand-picked 20261218041000; each was green against
 * the main it was built on, both merged in the 4:15 AM window on 2026-12-18,
 * production recorded the Home Games file and the Lightning change never
 * installed. Every per-pull-request check had passed, because the clash only
 * exists between two open pull requests, or between a pull request and a main
 * that moved after its checks ran. This status is the one check that sees every
 * open pull request at merge time, so it holds:
 *   - a pull request that adds a migration whose version or 55-character name
 *     another file on main already has (main moved under it);
 *   - the higher-numbered of two ready, active pull requests into main that add
 *     migrations sharing a version or a 55-character name. The lower number
 *     keeps the window; the other reissues with scripts/new-migration.mjs.
 * The same file added by two pull requests (a stack) is one migration, not a
 * clash. A draft or inactive pull request is not a contender (it is held
 * anyway), so it never blocks a ready one; when it becomes ready, main or the
 * ready one holds it instead.
 */
export const MIGRATION_NAME_PREFIX = 55;
const MIGRATION_FILE = /^supabase\/migrations\/(\d{14})_([^/]+)\.sql$/;
const ADDING = new Set(['ADDED', 'RENAMED', 'COPIED']);

const identity = (path) => {
  const m = MIGRATION_FILE.exec(path);
  return m ? { path, file: path.slice('supabase/migrations/'.length), version: m[1], prefix: m[2].slice(0, MIGRATION_NAME_PREFIX) } : null;
};

/** The migrations a pull request adds (added, renamed or copied in), with version and 55-character name. */
export function addedMigrations(files) {
  return (files ?? []).filter((f) => ADDING.has(f.changeType)).map((f) => identity(f.path)).filter(Boolean);
}

/**
 * Pull requests the window must hold for a migration identity clash:
 * Map<number, description>. `prepared` are { pr, files } (every open pull
 * request), `baseMigrations` the paths of main's migration files (undefined
 * when they could not be read: then only pull requests are compared), and
 * `subjects` the pull request numbers to judge (default: all).
 */
export function migrationIdentityHolds(prepared, { nowMs, baseMigrations, subjects = null }) {
  const cut = (s) => (s.length <= 140 ? s : `${s.slice(0, 137)}...`);
  const contender = ({ pr, files }) =>
    pr.baseRefName === 'main' && !pr.isDraft && pullRequestActive(pr.updatedAt ?? null, nowMs) && Array.isArray(files);
  const added = new Map();
  for (const p of prepared) if (contender(p)) added.set(p.pr.number, addedMigrations(p.files));
  const base = (baseMigrations ?? []).map(identity).filter(Boolean);
  const holds = new Map();
  for (const [number, mine] of added) {
    if (subjects && !subjects.has(number)) continue;
    let why = null;
    for (const m of mine) {
      const onMain = base.find((b) => b.file !== m.file && (b.version === m.version || b.prefix === m.prefix));
      if (onMain) {
        why = onMain.version === m.version
          ? `Migration version ${m.version} is already ${onMain.file.slice(0, 50)} on main`
          : `Migration ${m.version}'s name matches ${onMain.version} on main in 55 characters`;
        break;
      }
      for (const [other, theirs] of added) {
        if (other >= number) continue;
        const twin = theirs.find((t) => t.file !== m.file && (t.version === m.version || t.prefix === m.prefix));
        if (twin) {
          why = twin.version === m.version
            ? `Migration version ${m.version} is also used by #${other}`
            : `Migration ${m.version}'s name matches #${other}'s ${twin.version} in 55 characters`;
          break;
        }
      }
      if (why) break;
    }
    if (why) holds.set(number, cut(`${why}: reissue it with node scripts/new-migration.mjs`));
  }
  return holds;
}

/**
 * THE WINDOW DOES NOT OPEN FOR A MIGRATION THAT FAILS A LAW ON THE MERGE
 * (2026-12-23). #14120 merged at 07:10 with a list function written against
 * the day before's main. "Laws pass on the merge with current main" had named
 * the conflict four minutes earlier, but nothing read it: the status is not
 * required and auto-merge was armed. The installer refused the file on
 * @replaces-md5, and the drain stops at a refusal, so other lanes' migrations
 * waited behind it. Only a FAILURE holds: pending, error or no verdict say
 * nothing about the merge. An outage override still opens.
 */
export const LAWS_ON_MERGE_CONTEXT = 'Laws pass on the merge with current main';
export function failedLawHold({ pr, files }) {
  if (!(files ?? []).some((f) => MIGRATION_PATH.test(f.path) && f.changeType !== 'DELETED')) return null;
  const labels = (pr.labels?.nodes ?? []).map((l) => l.name);
  if (outageOverride(labels, pr.body)) return null;
  const contexts = pr.commits?.nodes?.[0]?.commit?.status?.contexts ?? [];
  const laws = contexts.find((c) => c.context === LAWS_ON_MERGE_CONTEXT);
  if (String(laws?.state).toUpperCase() !== 'FAILURE') return null;
  return `Held, a law fails on the merge: ${laws.description ?? 'see that status'}`.slice(0, 140);
}

/**
 * A MIGRATION NEVER REPLACES A FUNCTION BODY IT HAS NOT SEEN (2026-12-23):
 * the same incident, seen from the other side. The rule and its reasons are in
 * unseen-function-bodies.mjs. The hold is read with the pull request, so it is
 * right within a minute of the merge that causes it, and a reading that fails
 * holds. Null when nothing is held.
 */
export function readUnseenBodyHold(reader, main, { pr, files }) {
  if (pr.baseRefName !== 'main' || pr.isDraft || !functionsOf(files).size) return null;
  // Held already for as long as nobody touches it; an event brings it back here.
  if (!pullRequestActive(pr.updatedAt ?? null, Date.now()) && ordinaryMigrations(files).length) return null;
  try {
    return unseenBodyHold({
      files,
      main: main(),
      head: reader.head(pr.headRefOid),
      text: reader.text,
      retired: () => reader.retired(pr.headRefOid),
    });
  } catch (e) {
    return `Could not compare its functions with main's: ${String(e?.message ?? e)}`.slice(0, 140);
  }
}

/**
 * TWO PULL REQUESTS THAT REPLACE ONE FUNCTION MERGE IN TURNS (2026-12-25).
 *
 * The hold above compares a pull request with main. On 2026-12-24 the window
 * opened #14212 and #14199 two seconds apart, both replacing
 * fn_ca_money_tripwire; they merged 33 seconds apart and the hold on the second
 * was written 13 seconds late. Production refused 20261224035139 and seven newer
 * migrations waited behind it for two hours.
 *
 * So pull requests that would both be open now and define a common function are
 * opened one at a time. The turn is read from the clock, never chosen, so every
 * keeper gives the same answer and one that cannot merge gives way after
 * TURN_MINUTES. Nobody is open in the first minute of a turn: the next pull
 * request is judged only on a main read after the last one was closed. Once one
 * merges, readUnseenBodyHold holds the other until it carries that body. A
 * written outage override goes before the rest.
 *
 * ONE THAT CANNOT MERGE HOLDS NO TURN (2026-12-25). An override goes first in
 * every turn, so one on a red pull request kept all of them: from 10:10 to
 * 10:27 PM Chicago #14495 (override, three required checks failed) was the only
 * one opened, and #14513, armed and green, stayed held while the tournament it
 * repairs sat frozen. One whose required check has failed is now held, override
 * or not, while another open pull request shares its function; it is read again
 * every pass and rejoins the turns once the check passes. A check that is
 * still running, or could not be read, changes nothing.
 */
export const TURN_MINUTES = 4;
const RED = new Set(['failure', 'timed_out', 'startup_failure', 'action_required']);

/** The required checks whose newest run on a head failed. `runs` are GitHub check runs. */
export function failedRequiredChecks(required, runs) {
  const newest = new Map();
  for (const run of runs ?? [])
    if (required.includes(run.name) && !(newest.get(run.name)?.id > run.id)) newest.set(run.name, run);
  return [...newest.values()].filter((run) => RED.has(run.conclusion)).map((run) => run.name);
}

/** Sets redHold on every pull request that shares a function with another open one and cannot merge. */
export function readRedHolds(repo, everyOne, { log = console.log } = {}) {
  const live = everyOne.filter((p) => p.pr.baseRefName === 'main' && !p.pr.isDraft && !p.error);
  const counts = new Map();
  for (const p of live) for (const name of functionsOf(p.files)) counts.set(name, (counts.get(name) ?? 0) + 1);
  const sharing = live.filter((p) => [...functionsOf(p.files)].some((name) => counts.get(name) > 1));
  if (sharing.length === 0) return;
  let required;
  try {
    required = JSON.parse(gh(['api', `repos/${repo}/rules/branches/main`]))
      .filter((rule) => rule.type === 'required_status_checks')
      .flatMap((rule) => rule.parameters.required_status_checks.map((c) => c.context));
  } catch (e) {
    log(`Required checks could not be read, so every turn stands: ${String(ghErrorText(e)).trim().slice(0, 160)}`);
    return;
  }
  for (const p of sharing) {
    try {
      const pages = JSON.parse(gh(['api', '--paginate', '--slurp', `repos/${repo}/commits/${p.pr.headRefOid}/check-runs?per_page=100`]));
      const red = failedRequiredChecks(required, pages.flatMap((page) => page.check_runs));
      if (red.length > 0) p.redHold = `Gives up its turn: required check failed (${red.join(', ')})`.slice(0, 140);
    } catch (e) {
      log(`#${p.pr.number} checks could not be read, so its turn stands: ${String(ghErrorText(e)).trim().slice(0, 160)}`);
    }
  }
}

/** { holds: Map<number, description> of those whose turn it is not, sharing: Set<number> of all that take turns }. */
export function sharedFunctionTurns(prepared, { nowMs, wouldOpen, subjects = null }) {
  const open = prepared
    .filter((p) => Array.isArray(p.files) && !p.error && functionsOf(p.files).size > 0 && wouldOpen(p))
    .map((p) => ({ p, number: p.pr.number, functions: functionsOf(p.files) }))
    .sort((a, b) => a.number - b.number);
  const shared = (a, b) => [...a.functions].find((name) => b.functions.has(name)) ?? null;
  const holds = new Map();
  const sharing = new Set();
  const seen = new Set();
  for (const first of open) {
    if (seen.has(first.number)) continue;
    const group = [first]; // everything that shares a function with something in it
    seen.add(first.number);
    for (let i = 0; i < group.length; i += 1)
      for (const other of open)
        if (!seen.has(other.number) && shared(group[i], other)) {
          seen.add(other.number);
          group.push(other);
        }
    if (group.length < 2) continue;
    group.sort((a, b) => a.number - b.number);
    for (const member of group) sharing.add(member.number);
    const urgent = group.filter(({ p }) => outageOverride((p.pr.labels?.nodes ?? []).map((l) => l.name), p.pr.body));
    const queue = urgent.length > 0 ? urgent : group;
    const minute = Math.floor(nowMs / MINUTE);
    const mine = queue[Math.floor(minute / TURN_MINUTES) % queue.length];
    const settling = queue.length > 1 && minute % TURN_MINUTES === 0;
    for (const member of group) {
      if (member === mine && !settling) continue;
      if (subjects && !subjects.has(member.number)) continue;
      const other = group.find((g) => g !== member && shared(member, g));
      const name = shared(member, other).replace(/^public\./, '').slice(0, 60);
      holds.set(member.number, `${name} is also replaced by #${other.number}: they merge in turns of ${TURN_MINUTES} minutes`);
    }
  }
  return { holds, sharing };
}

// -- GitHub runner ------------------------------------------------------------
// One GitHub hiccup must not end a pass (2026-11-27): at 7:23 AM CST a keeper
// died on a single 'gh: HTTP 504' reading the first page, and had it been the
// only keeper the window would have stayed green past 7:27. So every call
// retries what GitHub itself says is transient (5xx, secondary rate limit,
// abuse detection, a dropped connection) with a short backoff, and nothing else:
// a 4xx is an answer, not a hiccup.
export const GH_RETRY_DELAYS_MS = [2_000, 5_000, 12_000];
// ONE PASS IS BOUNDED (2026-11-27, release custody). A pass had no deadline:
// every refused write was retried for 2 + 5 + 12 s, the publish loop ran to its
// end whatever the clock said, and the hard stop was read only between passes.
// One window wrote 427 statuses (215 at 4:10 PM, 212 at 4:27 PM) against
// GitHub's 500 content-creating requests an hour; had the limit tripped in the
// closing pass, 200 writes at 19 s each would have outlived the job's 50-minute
// timeout with pull requests still green. So: a write GitHub refuses as
// rate-limited is not retried and ends the pass (the rest are marked
// writeFailed, and keep() retries the close every KEEPER_CLOSE_RETRY_MS up to
// its hard stop); a pass also ends at its deadline; and no gh call can hang.
export const RATE_LIMITED_GH_ERROR = /rate limit|abuse detection|was submitted too quickly|HTTP 429/i;
export const GH_READ_TIMEOUT_MS = 120_000;
export const GH_WRITE_TIMEOUT_MS = 20_000;
/** The longest one pass may spend writing; the keeper's hard stop cuts it shorter. */
export const PASS_BUDGET_MS = 4 * 60_000;
/** The deadline of the pass being written; keep() sets it, publish() reads it. */
export const passLimit = { deadline: Infinity, releasesUntil: Infinity };
/**
 * Opening one merge at a time takes seconds each, and a pass must still end
 * within its minute: a turn that ended is closed on time, and every verdict
 * rests on a read under a minute old (sharedFunctionTurns opens the next turn a
 * minute after the last one closed). A pull request not opened by then is opened
 * by the next pass.
 */
export const RELEASES_BUDGET_MS = 35_000;
export const TRANSIENT_GH_ERROR =
  /HTTP 5\d\d|secondary rate limit|abuse detection|was submitted too quickly|ETIMEDOUT|ECONNRESET|EAI_AGAIN|connection reset|TLS handshake timeout|unexpected EOF/i;

/** The runner `gh` goes through; tests replace exec and pause. */
export const ghRunner = {
  exec(args, input, timeoutMs = GH_READ_TIMEOUT_MS) {
    return execFileSync('gh', args, {
      encoding: 'utf8',
      input,
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: timeoutMs,
    });
  },
  pause(ms) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  },
};

function ghErrorText(error) {
  return `${error?.message ?? ''}\n${error?.stderr ?? ''}`;
}

/** `giveUpOn`: an error matching it is thrown at once, never retried (a status write refused as rate-limited). */
export function gh(args, input, { giveUpOn = null, timeoutMs = GH_READ_TIMEOUT_MS } = {}) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return ghRunner.exec(args, input, timeoutMs);
    } catch (error) {
      const delay = GH_RETRY_DELAYS_MS[attempt];
      const text = ghErrorText(error);
      if (delay === undefined || !TRANSIENT_GH_ERROR.test(text) || (giveUpOn && giveUpOn.test(text))) throw error;
      ghRunner.pause(delay);
    }
  }
}

// A head's files never change, so a keeper reads them once per head (2026-11-26):
// its first pass uses the full query, every later minute the slim one (no
// files), and only a head it has not seen costs a file read. 369 open pull
// requests made each minute of a window cost ten file-heavy pages.
const filesByHead = new Map();
const PR_FIELDS_SLIM = `number state isDraft updatedAt headRefOid baseRefName body autoMergeRequest{enabledAt}
  labels(first:30){nodes{name}}
  commits(last:1){nodes{commit{status{contexts{context state description}}}}}`;

const PR_QUERY = `query($owner:String!,$name:String!,$after:String,$number:Int!,$one:Boolean!){
  repository(owner:$owner,name:$name){
    single: pullRequest(number:$number) @include(if:$one){ ...pr }
    pullRequests(states:OPEN,first:40,after:$after) @skip(if:$one){
      pageInfo{hasNextPage endCursor}
      nodes{ ...pr }
    }
  }
}
fragment pr on PullRequest{
  number state isDraft updatedAt headRefOid baseRefName body autoMergeRequest{enabledAt}
  labels(first:30){nodes{name}}
  files(first:100){totalCount nodes{path changeType}}
  commits(last:1){nodes{commit{status{contexts{context state description}}}}}
}`;

function readPullRequests(repo, number, slim = false) {
  const [owner, name] = repo.split('/');
  const out = [];
  let after = null;
  const query = slim
    ? PR_QUERY.replace('first:40', 'first:100').replace(/fragment pr on PullRequest\{[\s\S]*\}$/, `fragment pr on PullRequest{\n  ${PR_FIELDS_SLIM}\n}`)
    : PR_QUERY;
  for (;;) {
    const args = ['api', 'graphql', '-f', `query=${query}`, '-F', `owner=${owner}`, '-F', `name=${name}`];
    args.push('-F', `number=${number ?? 0}`, '-F', `one=${number ? 'true' : 'false'}`);
    if (after) args.push('-F', `after=${after}`);
    const data = JSON.parse(gh(args)).data.repository;
    if (number) {
      if (data.single && data.single.state === 'OPEN') out.push(data.single);
      return out;
    }
    out.push(...data.pullRequests.nodes);
    if (!data.pullRequests.pageInfo.hasNextPage) return out;
    after = data.pullRequests.pageInfo.endCursor;
  }
}

function allFiles(repo, pr) {
  const known = filesByHead.get(pr.headRefOid);
  if (known) return known;
  let files;
  if (pr.files && pr.files.totalCount <= pr.files.nodes.length) {
    files = pr.files.nodes;
  } else {
    const rows = JSON.parse(gh(['api', '--paginate', '--slurp', `repos/${repo}/pulls/${pr.number}/files?per_page=100`]));
    const map = { added: 'ADDED', removed: 'DELETED', modified: 'MODIFIED', renamed: 'RENAMED', copied: 'COPIED', changed: 'CHANGED' };
    files = rows.flat().map((f) => ({
      path: f.filename,
      changeType: map[f.status] ?? 'CHANGED',
      ...(f.previous_filename ? { previousPath: f.previous_filename } : {}),
    }));
  }
  filesByHead.set(pr.headRefOid, files);
  return files;
}

/** True once a pass has read every open pull request in full, so later passes may use the slim query. */
export const sweepState = { fullPassDone: false, peersRead: false };

const textCache = new Map();
function headText(repo, sha, path) {
  const key = `${sha}:${path}`;
  if (!textCache.has(key)) {
    let text;
    try {
      text = gh(['api', '-H', 'Accept: application/vnd.github.raw', `repos/${repo}/contents/${encodeURIComponent(path).replace(/%2F/g, '/')}?ref=${sha}`]);
    } catch {
      text = undefined; // unreadable counts as ordinary: held
    }
    textCache.set(key, text);
  }
  return textCache.get(key);
}

function currentStatus(pr) {
  const contexts = pr.commits?.nodes?.[0]?.commit?.status?.contexts ?? [];
  return contexts.find((c) => c.context === MERGE_WINDOW_CONTEXT) ?? null;
}

/**
 * THE WINDOW OPENS ON TIME (2026-11-27, release custody). At 04:15 Chicago on
 * 2026-11-27 the keeper (run 45978922451, dispatched 04:04 by OpenClaw) was
 * alive and swept on the minute, yet #12191 read failure until 04:18:15. Three
 * causes, each fixed at its line:
 *   1. The pass wrote each changed status in turn, about 0.86 s per write,
 *      oldest pull request first: 217 flipped, 04:15:12 to 04:18:18, so the
 *      newest (the ones being merged) waited three minutes. GitHub allows
 *      about 80 status writes a minute, so writing faster is not the answer;
 *      ORDER is. publish() writes ready pull requests first (not a draft),
 *      most recently updated first.
 *   2. A pass computed every verdict with the clock it started on, so a pass
 *      that crossed a boundary wrote the old answer: the push keeper's cold
 *      read started 04:11:40 and wrote "failure (unchanged)" for #12191 at
 *      04:15:14. Each verdict is now taken at the moment of its own write.
 *   3. The read (about 10 s for 360 pull requests) sat between the boundary
 *      and the first write. The keeper now reads PREFETCH_LEAD_MS before each
 *      minute and writes on the minute itself.
 * The workflow runs one keeper at a time (one concurrency group, never
 * cancelled), so a push or a hand dispatch no longer cancels the keeper or
 * doubles the writes into the rate limit.
 */
export const PREFETCH_LEAD_MS = 25_000;

/**
 * Write order: ready before draft, then green before held, then armed before
 * not armed, then most recently updated, then newest number. One that is green
 * now can only be closed, which waits for nothing and must not wait for a merge.
 * Armed ones come before the rest because they are opened one merge at a time
 * (one-merge-at-a-time.mjs), and a person merging an unarmed one by hand in the
 * middle of that would move main under them.
 */
export function publishOrder(prs) {
  const ts = (p) => Date.parse(p.updatedAt ?? '') || 0;
  const held = (p) => Number(currentStatus(p)?.state !== 'SUCCESS');
  return [...prs].sort((a, b) => Number(Boolean(a.isDraft)) - Number(Boolean(b.isDraft)) || held(a) - held(b) || Number(!a.autoMergeRequest) - Number(!b.autoMergeRequest) || ts(b) - ts(a) || b.number - a.number);
}

const bodies = {}; // one reader a repository, kept across a keeper's passes

/** Reads every open pull request (or one) and its migration text: everything a verdict needs except the clock. */
export function prepare({ repo, number = null }) {
  const slim = number === null && sweepState.fullPassDone;
  const prepared = [];
  prepared.single = number !== null; // this keeper runs beside the shared one
  for (const pr of readPullRequests(repo, number, slim)) {
    let files = null;
    let error = null;
    try {
      files = allFiles(repo, pr).map((f) =>
        MIGRATION_PATH.test(f.path) && f.changeType !== 'DELETED'
          ? { ...f, sql: headText(repo, pr.headRefOid, f.path) }
          : f
      );
    } catch (e) {
      error = e;
    }
    prepared.push({ pr, files, error });
  }
  if (number === null) sweepState.fullPassDone = true;
  const reader = (bodies[repo] ??= bodyReader({ gh, repo }));
  let mainTree; // read once a pass, and only when a pull request defines a function
  const main = () => (mainTree ??= reader.main());
  for (const p of prepared) p.bodyHold = p.error ? null : readUnseenBodyHold(reader, main, p);
  // Main's migration files, read once a pass (one tree call), for the
  // identity clash hold. A failed read compares pull requests only: the
  // per-pull-request collision check already compared each head with main.
  try {
    prepared.baseMigrations = readBaseMigrations(repo);
  } catch {
    prepared.baseMigrations = undefined;
  }
  // A pass over one pull request that adds a migration also needs every other
  // open pull request's files, or two clashing heads could each be opened by
  // their own keeper. Heads are cached, so only the first pass pays.
  if (number !== null && prepared.some((p) => addedMigrations(p.files).length > 0 || functionsOf(p.files).size > 0)) {
    prepared.peers = readPullRequests(repo, null, sweepState.peersRead).map((pr) => {
      let files = null;
      try {
        files = allFiles(repo, pr);
        // Only one that could be opened beside this one needs its SQL.
        if (pr.baseRefName === 'main' && !pr.isDraft && pullRequestActive(pr.updatedAt ?? null, Date.now()))
          files = files.map((f) =>
            MIGRATION_PATH.test(f.path) && f.changeType !== 'DELETED'
              ? { ...f, sql: headText(repo, pr.headRefOid, f.path) }
              : f
          );
      } catch {
        files = null;
      }
      return { pr, files };
    });
    const names = new Set(prepared.flatMap((p) => [...functionsOf(p.files)]));
    for (const p of prepared.peers)
      if (p.pr.number !== number && [...functionsOf(p.files)].some((name) => names.has(name)))
        p.bodyHold = readUnseenBodyHold(reader, main, p);
    sweepState.peersRead = true;
  }
  const own = new Set(prepared.map((p) => p.pr.number));
  readRedHolds(repo, [...prepared, ...(prepared.peers ?? []).filter((p) => !own.has(p.pr.number))]);
  return prepared;
}

function readBaseMigrations(repo) {
  const tree = JSON.parse(gh(['api', `repos/${repo}/git/trees/main:supabase/migrations`]));
  if (tree.truncated) throw new Error('main migration tree truncated');
  return tree.tree.filter((t) => t.type === 'blob').map((t) => `supabase/migrations/${t.path}`);
}

/**
 * Writes each prepared pull request's status where it changed, in publishOrder,
 * each verdict at its own write time. One refused write skips that pull request,
 * never the rest of the pass (2026-11-27): its status is unchanged on GitHub, so
 * the next pass sees it as changed and writes it again. Results come back in the
 * order the pull requests were read.
 */
export function publish(prepared, { repo, now = () => Date.now(), cadence = declaredCutoverCadence(), targetUrl, log = console.log, deadline = passLimit.deadline }) {
  const byNumber = new Map(prepared.map((p) => [p.pr.number, p]));
  const resultByNumber = new Map();
  let stopped = null; // why the pass stopped writing early
  let unwritten = 0;
  // Identity holds are judged once a pass, on the first verdict's clock (the
  // clock is read once per verdict; activity is a seven-day threshold).
  let holds = null;
  const holdsAt = (nowMs) =>
    (holds ??= migrationIdentityHolds(
      prepared.peers ? [...prepared, ...prepared.peers.filter((q) => !byNumber.has(q.pr.number))] : prepared,
      { nowMs, baseMigrations: prepared.baseMigrations, subjects: new Set(byNumber.keys()) }
    ));
  const everyOne = prepared.peers
    ? [...prepared, ...prepared.peers.filter((q) => !byNumber.has(q.pr.number))]
    : prepared;
  // Judged on each verdict's own clock: a turn is four minutes, a pass can cross one.
  const turnsAt = (nowMs) =>
    sharedFunctionTurns(everyOne, {
      nowMs,
      subjects: new Set(byNumber.keys()),
      wouldOpen: (p) =>
        !p.bodyHold &&
        !p.redHold &&
        !holdsAt(nowMs).get(p.pr.number) &&
        !failedLawHold(p) &&
        p.pr.baseRefName === 'main' &&
        !p.pr.isDraft &&
        pullRequestActive(p.pr.updatedAt ?? null, nowMs) &&
        mergeWindowVerdict({
          nowMs,
          cadence,
          baseRef: p.pr.baseRefName,
          files: p.files,
          labels: (p.pr.labels?.nodes ?? []).map((l) => l.name),
          body: p.pr.body,
          updatedAt: p.pr.updatedAt ?? null,
        }).state === 'success',
    });
  for (const pr of publishOrder(prepared.map((p) => p.pr))) {
    const { files, error, bodyHold, redHold } = byNumber.get(pr.number);
    let takesTurns = false;
    const judge = () => {
      let verdict;
      try {
        if (error) throw error;
        const nowMs = now();
        verdict = mergeWindowVerdict({
          nowMs,
          cadence,
          baseRef: pr.baseRefName,
          files,
          labels: pr.labels.nodes.map((l) => l.name),
          body: pr.body,
          isDraft: Boolean(pr.isDraft),
          updatedAt: pr.updatedAt ?? null,
        });
        // A clash is never opened, not by a window and not by an outage override:
        // the second file would merge and never install.
        const held = holdsAt(nowMs).get(pr.number);
        if (held) verdict = { state: 'failure', description: held };
        const lawHold = verdict.state === 'success' ? failedLawHold({ pr, files }) : null;
        if (lawHold) verdict = { state: 'failure', description: lawHold };
        // Like a clash, not opened by an outage override either.
        if (bodyHold && verdict.state === 'success') verdict = { state: 'failure', description: bodyHold };
        // It cannot merge, and open beside the one whose turn it is it could once a rerun passed.
        if (redHold && verdict.state === 'success') verdict = { state: 'failure', description: redHold };
        takesTurns = false;
        if (verdict.state === 'success' && functionsOf(files).size > 0) {
          const { holds: waiting, sharing } = turnsAt(nowMs);
          takesTurns = sharing.has(pr.number);
          const turn = waiting.get(pr.number);
          if (turn) verdict = { state: 'failure', description: turn };
        }
      } catch (e) {
        verdict = { state: 'failure', description: `Merge window could not be computed: ${String(e?.message ?? e).slice(0, 90)}` };
      }
      return verdict;
    };
    let verdict = judge();
    const current = currentStatus(pr);
    const differs = () => !current || current.state.toLowerCase() !== verdict.state || current.description !== verdict.description;
    let changed = differs();
    let writeFailed = false;
    if (changed && stopped === null && now() >= deadline) stopped = 'the pass deadline passed';
    if (changed && stopped !== null) {
      // Not attempted: its status on GitHub is unchanged, so the next pass writes it.
      unwritten += 1;
      resultByNumber.set(pr.number, { number: pr.number, ...verdict, changed, takesTurns, writeFailed: true });
      continue;
    }
    const releases = () => changed && releasesAutoMerge({ pr, current, state: verdict.state });
    if (releases() && now() >= passLimit.releasesUntil) {
      // The next pass, on the next minute, opens it from a fresh read.
      resultByNumber.set(pr.number, { number: pr.number, ...verdict, changed, takesTurns, writeFailed: true });
      continue;
    }
    if (prepared.single && releases()) {
      const turn = waitForTurn(ghRunner, { repo, number: pr.number, now, deadline });
      if (turn !== 'go') {
        log(`#${pr.number} ${turn === 'opened' ? 'was opened by another keeper' : 'waits for its turn: other merges are landing'}`);
        resultByNumber.set(pr.number, { number: pr.number, ...verdict, changed: false, takesTurns, writeFailed: turn === 'busy' });
        continue;
      }
      verdict = judge(); // the wait may have reached the close
      changed = differs();
    }
    if (changed) {
      const args = ['api', '-X', 'POST', `repos/${repo}/statuses/${pr.headRefOid}`, '-f', `state=${verdict.state}`, '-f', `context=${MERGE_WINDOW_CONTEXT}`, '-f', `description=${verdict.description}`];
      if (targetUrl) args.push('-f', `target_url=${targetUrl}`);
      try {
        gh(args, undefined, { giveUpOn: RATE_LIMITED_GH_ERROR, timeoutMs: GH_WRITE_TIMEOUT_MS });
      } catch (e) {
        writeFailed = true;
        log(`#${pr.number} ${pr.headRefOid.slice(0, 12)} WRITE FAILED (${verdict.state}): ${String(ghErrorText(e)).trim().slice(0, 160)}`);
        if (RATE_LIMITED_GH_ERROR.test(ghErrorText(e))) stopped = 'GitHub refused a status write as rate-limited';
      }
      if (!writeFailed) {
        // A later pass of this keeper before its next read must not rewrite it.
        const contexts = pr.commits?.nodes?.[0]?.commit?.status?.contexts;
        if (Array.isArray(contexts)) {
          const kept = contexts.filter((c) => c.context !== MERGE_WINDOW_CONTEXT);
          kept.push({ context: MERGE_WINDOW_CONTEXT, state: verdict.state.toUpperCase(), description: verdict.description });
          pr.commits.nodes[0].commit.status.contexts = kept;
        }
      }
    }
    if (!writeFailed) log(`#${pr.number} ${pr.headRefOid.slice(0, 12)} ${verdict.state}${changed ? '' : ' (unchanged)'}: ${verdict.description}`);
    resultByNumber.set(pr.number, { number: pr.number, ...verdict, changed, takesTurns, writeFailed });
    if (!writeFailed && releases()) waitForRelease(ghRunner, { repo, number: pr.number, now, deadline, log });
  }
  if (stopped !== null) log(`PASS STOPPED EARLY: ${stopped}; ${unwritten} changed status(es) not attempted, left for the next pass.`);
  return prepared.map((p) => resultByNumber.get(p.pr.number));
}

/**
 * Sweeps every open pull request (or one) once: read, then write where changed.
 * `nowMs` pins the clock for every verdict; `now` lets each verdict take its own.
 */
export function sweep({ repo, number = null, nowMs, now = nowMs === undefined ? () => Date.now() : () => nowMs, cadence = declaredCutoverCadence(), targetUrl, log = console.log }) {
  return publish(prepare({ repo, number }), { repo, now, cadence, targetUrl, log });
}

/** A pass is clean when it read every pull request and wrote every status it changed. */
export function passClean(results) {
  return Array.isArray(results) && results.every((r) => !r.writeFailed);
}

/**
 * A RUN WITH NOTHING TO OPEN HOLDS NO RUNNER (2026-12-24). Every pull request
 * event near a window held a runner until the window closed, whatever the pull
 * request held. Measured over 2026-12-23/24: 64 of 96 such holds (1,105 of 1,601
 * minutes) were pull requests with no migration or release control, or drafts,
 * and at 16:20 UTC 19 of about 190 running jobs were waiting this way while 483
 * jobs queued. The clock cannot change those verdicts:
 *   - nothing held in the files: success at every minute. The files belong to
 *     the head, and a new head is a new event;
 *   - a draft: held at every minute, and marking it ready is an event. It is let
 *     go only on a second read (`confirmed`), so a read taken just before
 *     GitHub shows a pull request as ready cannot leave it held.
 * Everything else stays held to the close as before, including a non-engine
 * migration (a law or main can still hold it) and anything that could not be read.
 * The keeper for all pull requests never asks this.
 */
export function nothingToOpen({ pr, files, error, bodyHold }, { confirmed = false, lists = controlLists() } = {}) {
  if (error || bodyHold || !Array.isArray(files)) return false;
  if (pr.isDraft) return confirmed;
  return (
    !files.some((f) => MIGRATION_PATH.test(f.path) && f.changeType !== 'DELETED') &&
    releaseControlChanges(files, lists).length === 0
  );
}

/**
 * Keeper: while a window is open or opens within the horizon, reads
 * PREFETCH_LEAD_MS before every minute and writes on the minute; the first pass
 * writes as soon as it has read. A failed read or write never ends the keeper
 * (2026-11-27): past the close it keeps passing until one closing pass is clean,
 * so a window can never be left green after it closes. The hard stop is
 * KEEPER_MAX_MINUTES plus KEEPER_CLOSE_GRACE_MINUTES.
 *
 * THE CLOSE IS CONFIRMED BY A READ TAKEN AFTER IT (2026-11-27, release
 * custody). The closing write at the close uses heads read PREFETCH_LEAD_MS
 * earlier, so a head pushed in those 25 s, and turned green by its own pull
 * request's run, was not in it. After a clean closing write the keeper reads
 * once more, at or after the close, and closes whatever that read still shows
 * open; only then is the window closed. Every pass has a deadline (passLimit),
 * and a run with no window near is one bounded sweep that can never write
 * inside a window.
 */
export async function keep({ repo, number = null, cadence = declaredCutoverCadence(), targetUrl, now = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), log = console.log, read = prepare, write = publish }) {
  const started = now();
  const hardStop = started + (KEEPER_MAX_MINUTES + KEEPER_CLOSE_GRACE_MINUTES) * MINUTE;
  const next = nextMergeWindow(started, cadence);
  if (next === null || next - started > KEEPER_HORIZON_MINUTES * MINUTE) {
    log(`No merge window opens within ${KEEPER_HORIZON_MINUTES} minutes; one sweep.`);
    // One sweep closes nothing, so it must never write "window open": it stops before the next window.
    const deadline = Math.min(started + ONE_SWEEP_BUDGET_MINUTES * MINUTE, next ?? Infinity);
    let results = write(read({ repo, number }), { repo, now, cadence, targetUrl, log, deadline });
    // A migration that waits for no window still takes turns, and nothing else
    // comes back to open or close it: this run stays, a minute at a time, until
    // nothing shares its function any more or its own budget ends.
    while (number !== null && Array.isArray(results) && results.some((x) => x.takesTurns) && now() + MINUTE < deadline) {
      await sleep(Math.floor(now() / MINUTE) * MINUTE + MINUTE - now());
      results = write(read({ repo, number }), { repo, now, cadence, targetUrl, log, deadline });
    }
    return results;
  }
  const closes = mergeWindowCloses(Math.max(next, started), cadence);
  log(`Merge window ${chicagoTime(next)} to ${chicagoTime(closes)}; keeping it.`);
  let tick = null; // the minute this pass writes on; null for the first pass
  let confirming = false; // true for the read taken after a clean closing write
  for (;;) {
    let prepared = null;
    const readAt = now();
    try {
      prepared = read({ repo, number });
    } catch (e) {
      log(`Pass failed: ${String(ghErrorText(e)).trim().slice(0, 200)}`);
    }
    while (tick !== null && now() < tick) await sleep(tick - now());
    const t = now();
    let clean = false;
    if (prepared !== null && confirming && prepared.length === 0) {
      clean = true; // nothing is open after the close: nothing to write
    } else if (prepared !== null) {
      passLimit.deadline = Math.min(t + PASS_BUDGET_MS, hardStop);
      passLimit.releasesUntil = t + RELEASES_BUDGET_MS;
      try {
        clean = passClean(write(prepared, { repo, now, cadence, targetUrl, log }));
      } catch (e) {
        log(`Pass failed: ${String(ghErrorText(e)).trim().slice(0, 200)}`);
      } finally {
        passLimit.deadline = Infinity;
        passLimit.releasesUntil = Infinity;
      }
    }
    if (number !== null && clean && prepared.length > 0 && prepared.every((p) => nothingToOpen(p, { confirmed: tick !== null }))) {
      log('Nothing here waits for the window; not holding a runner for it.');
      return true;
    }
    if (t >= closes && clean) {
      if (readAt >= closes) {
        log('Window closed; closing sweep done.');
        return true;
      }
      // Written from heads read before the close: confirm with a read taken after it.
      confirming = true;
      tick = null;
      continue;
    }
    if (t - started > (KEEPER_MAX_MINUTES + KEEPER_CLOSE_GRACE_MINUTES) * MINUTE) {
      log('Keeper stopped before a clean closing sweep; the next pass must close it.');
      return false;
    }
    if (t >= closes) {
      tick = null;
      await sleep(KEEPER_CLOSE_RETRY_MS);
      continue;
    }
    tick = Math.min(Math.floor(now() / MINUTE) * MINUTE + MINUTE, closes);
    const lead = tick - PREFETCH_LEAD_MS - now();
    if (lead > 0) await sleep(lead);
  }
}

// A new rule answers the pull requests already waiting under the old one (2026-12-28: #14936
// freed two of them at 11:33 AM and their red marks would have stood until 1:10 PM).
const RULE_PATH = /^scripts\/ci\/(?:non-engine-migration\.mjs|engine-database-surface\.json|migration-merge-window\.mjs)$/;

/** Whether the push changed a migration or the rule that judges them; a push that cannot be read counts as one that did. */
export function pushBringsMigration(repo, before, after) {
  if (!/^[0-9a-f]{40}$/.test(before ?? '') || !/^[0-9a-f]{40}$/.test(after ?? '')) return true;
  try {
    const files = JSON.parse(gh(['api', `repos/${repo}/compare/${before}...${after}`])).files;
    return !Array.isArray(files) || files.length >= 300 || files.some((f) => MIGRATION_PATH.test(f.filename) || RULE_PATH.test(f.filename));
  } catch {
    return true;
  }
}

/**
 * The commit of the last push this workflow finished answering, or null. One run waits behind the
 * keeper and a newer push replaces it, so a run compares from here: what a replaced run was started
 * by is still news (2026-12-28: the answer to #14936 was cancelled by the next merge).
 */
export function lastAnsweredPush(repo) {
  try {
    const path = `repos/${repo}/actions/workflows/migration-merge-window.yml/runs?branch=main&event=push&status=success&per_page=1`;
    return JSON.parse(gh(['api', path])).workflow_runs[0]?.head_sha ?? null;
  } catch {
    return null;
  }
}

async function main(argv) {
  const [mode, ...rest] = argv;
  const repo = process.env.GITHUB_REPOSITORY;
  if (!repo) throw new Error('GITHUB_REPOSITORY is required');
  const targetUrl = process.env.GITHUB_SERVER_URL && process.env.GITHUB_RUN_ID
    ? `${process.env.GITHUB_SERVER_URL}/${repo}/actions/runs/${process.env.GITHUB_RUN_ID}`
    : undefined;
  // EVERY MODE GOES THROUGH keep() (2026-11-27, release custody). A hand dispatch
  // with the default mode=sweep inside a window painted every held pull request
  // green and left, with nobody to close it. keep() is one bounded sweep when no
  // window is open or near, and a held window otherwise, so no mode can be the
  // writer of "window open" without also being its closer.
  let number = null;
  if (mode === 'sweep' || mode === 'keep') {
    const i = rest.indexOf('--pr');
    number = i >= 0 ? Number(rest[i + 1]) : null;
    if (i >= 0 && !Number.isInteger(number)) throw new Error('--pr needs a pull request number');
  } else if (mode === 'on-push' || mode === 'on-cycle') {
    // on-cycle (2026-12-08): Stage completed after a cutover. Same decision as
    // a push: hold a window that is open or near, sweep one that just closed,
    // otherwise exit cleanly.
    const before = mode === 'on-push' ? lastAnsweredPush(repo) ?? process.env.PUSH_BEFORE : null;
    const brings = mode === 'on-push' && pushBringsMigration(repo, before, process.env.PUSH_AFTER);
    const action = pushAction(Date.now(), declaredCutoverCadence(), brings);
    console.log(`${mode === 'on-cycle' ? 'cycle' : 'push'}: ${action}`);
    if (action === 'none') return;
  } else {
    throw new Error('usage: migration-merge-window.mjs sweep [--pr N] | keep [--pr N] | on-push | on-cycle');
  }
  const kept = await keep({ repo, number, targetUrl });
  if (kept === false || (Array.isArray(kept) && !passClean(kept))) process.exitCode = 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`[migration-merge-window] ${error?.stack ?? error}`);
    process.exit(1);
  });
}
