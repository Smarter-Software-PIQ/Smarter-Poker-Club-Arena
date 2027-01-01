/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  A SKIPPED RUN IS NOT A GREEN RUN
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `check-main-is-green.mjs` grouped every completed run on `main` by workflow,
 * took the newest one, and reported the workflow only when THAT run had
 * `conclusion === 'failure'`. Its own success line said the quiet part:
 *
 *     "OK - every workflow's latest run on main is green or neutral."
 *
 * Neutral was being counted as health. It is not health, it is the absence of
 * evidence, and the two are only the same when nothing ever skips.
 *
 * ── MEASURED, 2026-09-09 ─────────────────────────────────────────────────────
 * `Post-Deploy E2E (production)` had failed **24 times in 21 hours with no
 * success at all**, and the detector had never once named it. It is a
 * `workflow_run` listener with a concurrency group, so most of its runs end
 * `skipped` (the publish it listens for concluded something other than success)
 * or `cancelled` (a newer run took the lock). In a 300-run window it had 46
 * runs, of which **7 carried a verdict and all 7 were failures** - and the
 * newest run, the only one the detector read, was `cancelled`.
 *
 * That is not a tuning problem. Any workflow whose runs interleave skips with
 * failures is STRUCTURALLY invisible to "is the newest run a failure", and
 * event-driven workflows interleave by construction. The consecutive-failure
 * walk had the same hole one line further down: it `break`s on any non-failure,
 * so a single skip between two failures reset the clock to zero and put the
 * workflow back under the threshold.
 *
 * ── THE RULE ─────────────────────────────────────────────────────────────────
 * Only a run that reached a VERDICT is evidence about a workflow's health.
 * `success` says green. `failure`, `timed_out` and `startup_failure` say red -
 * the last two were also invisible before, because only the literal string
 * 'failure' counted. `skipped`, `cancelled`, `neutral`, `action_required` and
 * `stale` say nothing at all, and are stepped over rather than believed.
 *
 * ── WHY THE DURATION SAYS "AT LEAST" ─────────────────────────────────────────
 * The caller reads a fixed window of recent runs. A noisy workflow can fill it
 * on its own - Post-Deploy E2E was 46 of 300 - so the oldest failure visible is
 * often not the first one. When the walk consumes every verdict in the window
 * without finding a success, the true duration is longer than measured, and the
 * report says so instead of quoting a number it cannot support. It errs toward
 * under-reporting, never toward a louder alarm than the evidence carries.
 */

/** A run that reached one of these told us something about the workflow. */
export const GREEN = 'success';

/**
 * Red verdicts. `timed_out` and `startup_failure` are failures that the old
 * equality check on the literal 'failure' let through untouched.
 */
export const BAD_CONCLUSIONS = new Set(['failure', 'timed_out', 'startup_failure']);

/** Everything that counts as evidence either way. */
export const VERDICT_CONCLUSIONS = new Set([GREEN, ...BAD_CONCLUSIONS]);

/**
 * The durable main-health issue records, in two independent machine-readable
 * facts, which workflows THIS detector is currently reporting: the exact label
 * and the exact per-workflow marker below. A title/body substring is human
 * prose, not durable ownership.
 *
 * IT IS A RECEIPT, NOT A MUTE SWITCH. See `classifyRedState` below - a marker
 * this detector wrote is never a reason for this detector to go quiet.
 */
export const MAIN_HEALTH_READER_LABEL = 'main-health-reader';
const MAIN_HEALTH_MARKER_PREFIX = '<!-- club-arena:main-health-reader:v1 workflow=';

export function workflowAlarmMarker(name) {
  const identity = Buffer.from(String(name), 'utf8').toString('base64url');
  return `${MAIN_HEALTH_MARKER_PREFIX}${identity} -->`;
}

export function issueCarriesWorkflowAlarm(issue, workflowName, since) {
  const sinceMs = new Date(since).getTime();
  const touchedMs = new Date(issue?.updated_at).getTime();
  if (!Number.isFinite(sinceMs) || !Number.isFinite(touchedMs) || touchedMs < sinceMs) {
    return false;
  }

  const labels = Array.isArray(issue?.labels)
    ? issue.labels.map((label) => (typeof label === 'string' ? label : label?.name))
    : [];
  if (!labels.includes(MAIN_HEALTH_READER_LABEL)) return false;

  return String(issue?.body || '').includes(workflowAlarmMarker(workflowName));
}

/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  "TRACKED" IS NOT "FINE", AND A DETECTOR MAY NOT MUTE ITSELF (2026-09-30)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * `check-main-is-green.mjs` used to write one line:
 *
 *     for (const r of red) r.loud = hasOpenAlarm(r.name, r.since);
 *
 * and then alarm only on `!r.loud`. The exemption was written for ONE case
 * (CLAUDE.md 10.83): a production audit that exits non-zero in order to RAISE
 * an alarm is doing its job, and reporting it as a defect would teach everyone
 * to ignore this detector inside a week. That reasoning is sound. Inferring it
 * from "an open issue names this workflow" is not.
 *
 * ── THE LOOP, MEASURED 2026-09-30 ───────────────────────────────────────────
 * `hasOpenAlarm` only ever matches the `main-health-reader` label and the
 * marker in `workflowAlarmMarker` - and THIS DETECTOR IS THE ONLY THING THAT
 * WRITES EITHER. The alarm step copies the whole detector log into issue
 * #4332, the log prints a marker for every red workflow, and the next run reads
 * those markers back as "somebody is already being told".
 *
 * So the detector suppressed itself with its own output. Issue #4332 carried
 * markers for TEN workflows, every one of them consequently muted:
 *
 *     Applied Migrations Are Recorded      50 consecutive, >=29.9 days, never green in window
 *     Estate Integrity                     65 consecutive, 21.5 days
 *     Production Integrity Audit           96 consecutive, >=19.0 days
 *     Trusted Money Trigger Recovery       11 consecutive, 12.4 days
 *     Telemetry Exposure                   14 consecutive,  6.8 days
 *     Post-Deploy E2E (production)         58 consecutive, >=36.8 hours
 *     Cron Health                           9 consecutive,  2.8 days
 *     Schema Integrity Audit               14 consecutive,  2.5 days
 *     Auto-Deploy Hetzner Engine, Settlement Lane Doctrine
 *
 * The job printed "At least one failure is fresh or already tracked; retaining
 * the alarm" and exited 0. `Nothing is silently red on main` was GREEN while
 * ten workflows were red and one of them had not been green in a month.
 *
 * Not one of those ten is an audit whose red is merely its product. Every one
 * is a real defect or a real un-cleared backlog. The exemption had no
 * legitimate beneficiary at all; it was pure suppression.
 *
 * ── THE RULE ────────────────────────────────────────────────────────────────
 * A marker THIS detector wrote is a RECEIPT - "I am reporting this" - and is
 * never a reason for this detector to stay quiet. It is kept, because knowing
 * a failure is not new is worth reporting, but it is reported and never
 * subtracted.
 *
 * The 10.83 exemption survives, narrowed to exactly what it was always for and
 * written down instead of inferred: a workflow whose red IS how it delivers a
 * finding to a reader declares itself in `SELF_ALARMING_WORKFLOWS`, naming the
 * label of the issue IT files, and is exempt only while such an issue is open
 * and has been touched since this failure episode began. Declared but not
 * currently speaking is not exempt - a self-alarming workflow that has gone
 * quiet is the 10.83 bug itself.
 *
 * AGE ESCALATES, IT NEVER MUTES. `check-main-is-green.mjs` orders the report
 * oldest-first and the annotation names the worst, so a month-old failure
 * reads louder than a fresh one instead of disappearing behind it.
 */
export const RED_STATE = {
  /** Declared self-alarming AND currently carrying its own open issue. */
  SELF_ALARMING: 'self-alarming',
  /**
   * This detector's OWN workflow, red on `main` with no failing job in its
   * latest verdict other than the job that runs this detector. See
   * `onlyFailingJobIs` for why that is a fixed point rather than a finding.
   */
  SELF_REFERENTIAL: 'self-referential',
  /** Past the threshold, and the durable main-health issue already names it. */
  TRACKED: 'tracked',
  /** Past the threshold with nothing naming it at all. */
  SILENT: 'SILENT',
  /** Red, but not yet past the threshold - somebody is probably mid-fix. */
  FRESH: 'fresh',
};

/**
 * Workflows whose red run is itself the delivery of a finding to a named
 * reader, and which therefore must not be reported as a defect.
 *
 * DELIBERATELY EMPTY, and that is a measurement rather than an oversight. All
 * ten workflows the inferred exemption was muting on 2026-09-30 are real
 * defects or real backlogs; none qualified. An entry here is a reviewed
 * repository change that must state:
 *
 *     name -> { reason, declaredOn, alarmLabel }
 *
 * `alarmLabel` is the label on the issue THAT WORKFLOW files. It may never be
 * MAIN_HEALTH_READER_LABEL: this detector's own issue cannot be the evidence
 * that somebody else is watching.
 *
 * The bar is high on purpose. A workflow that files its own issue for ONE of
 * its failure modes is still silent for the others - a script that exits 2
 * because it could not reach the database files nothing - and exempting the
 * workflow wholesale is how the Deploy Monitoring refusal in 10.83 reached
 * nobody.
 */
export const SELF_ALARMING_WORKFLOWS = new Map([]);

/**
 * The display name of the job in `production-integrity-audit.yml` that runs
 * `check-main-is-green.mjs`.
 *
 * Declared here rather than guessed, and pinned against the workflow file by
 * `tests/a-detector-does-not-mute-itself.law.test.ts`, because `GITHUB_JOB`
 * carries the job's YAML KEY (`main_is_green`) and the Actions jobs API reports
 * its NAME. Those are two different strings and only one of them appears in the
 * evidence this detector reads.
 */
export const MAIN_HEALTH_JOB_NAME = 'Nothing is silently red on main';

/**
 * ── A DETECTOR'S OWN VERDICT IS NOT EVIDENCE ABOUT THE ESTATE (2026-10-03) ──
 *
 * `check-main-is-green.mjs` reads every active workflow's latest verdict on
 * `main` - including the workflow it is running inside. So `Production
 * Integrity Audit` appears in its own report, and the detector exits non-zero
 * because of it, which makes the workflow red, which puts it in the next run's
 * report. GREEN WAS UNREACHABLE BY ARITHMETIC: with the entire estate green and
 * every other job in this workflow green, the previous run's failure still put
 * this workflow in `red`, past any threshold, and alarmed.
 *
 * Measured 2026-10-03 on run 37098827354: `Production Integrity Audit - 112
 * consecutive failed verdict(s) over at least 21.5 days, no green run in the
 * window`, reported by a job inside that same workflow.
 *
 * That is not the 2026-09-30 bug and must not be fixed the way that one was
 * tempting to fix. It is CLAUDE.md 10.86 rule 4 - the same trap one level up.
 * The exemption written on 2026-09-30 (`SELF_ALARMING_WORKFLOWS`) can never
 * reach this case by its own rule: an entry must name the label of the issue
 * THAT workflow files, never `MAIN_HEALTH_READER_LABEL`, and the main-health
 * issue is this workflow's only write path. So the registry is correct and
 * closed, and the fixed point needed a different answer.
 *
 * ── THE ANSWER IS NOT "SKIP MY OWN WORKFLOW" ────────────────────────────────
 * This workflow has eleven jobs and nine of them read production. If the whole
 * workflow were exempt, a red `Live chip and diamond supply still conserves`
 * would reach nobody, which is CLAUDE.md 10.83 wearing a fresh coat.
 *
 * So the circular part is removed and nothing else: this detector's own
 * workflow stops alarming only when EVERY failing job in its latest verdict is
 * the job that runs this detector. Any other failing job is a real finding and
 * alarms exactly as before. One run later the episode has ended on its own and
 * the all-green sentence closes the durable issue.
 *
 * Returns false for an empty or unreadable job list: "I could not tell" must
 * not read as "nothing else failed" (10.86 rule 2), and false is the loud
 * direction here.
 */
export function onlyFailingJobIs(jobs, jobName) {
  if (!Array.isArray(jobs) || jobs.length === 0) return false;
  const failing = jobs.filter((job) => BAD_CONCLUSIONS.has(job?.conclusion));
  if (failing.length === 0) return false;
  return failing.every((job) => job?.name === jobName);
}

/**
 * How a red workflow should be reported, and whether it alarms.
 *
 * `tracked` says the durable main-health issue already names it; it changes
 * the WORD in the report and nothing else. `selfAlarmed` says an open issue
 * carrying this workflow's own declared `alarmLabel` was touched since the
 * episode began.
 */
export function classifyRedState(
  red,
  {
    tracked = false,
    selfAlarmed = false,
    selfReferential = false,
    thresholdHours,
    registry = SELF_ALARMING_WORKFLOWS,
  } = {}
) {
  const declared = registry.get(red?.name) || null;
  if (declared && selfAlarmed) {
    return { state: RED_STATE.SELF_ALARMING, alarms: false, declared };
  }
  // The caller sets this only for the workflow it is running inside, and only
  // when `onlyFailingJobIs` proved every failing job in the latest verdict was
  // the one running this detector. It is a structural fact about the run, never
  // an inference from an issue, a label or a marker this detector wrote.
  if (selfReferential) {
    return { state: RED_STATE.SELF_REFERENTIAL, alarms: false, declared: null };
  }
  if (!(red?.hours >= thresholdHours)) {
    return { state: RED_STATE.FRESH, alarms: false, declared: null };
  }
  return {
    state: tracked ? RED_STATE.TRACKED : RED_STATE.SILENT,
    alarms: true,
    declared: null,
  };
}

/**
 * Unmerged draft-branch rehearsals in `window-migrations-install-before-merge.yml`
 * (`scripts/dev/rehearse-migration.sh`) dispatch `--ref main` solely to reach the
 * `ci-main` environment while testing an unmerged branch in `inputs.ref` (run-name
 * `Draft rehearsal <ref>`, including intentional negative failure proofs). They
 * never audit `main` itself and must not be counted as `main` verdicts.
 */
export function isDraftBranchRehearsalRun(run) {
  return (
    run?.event === 'workflow_dispatch' &&
    String(run?.path || '') === '.github/workflows/window-migrations-install-before-merge.yml' &&
    String(run?.display_title || '').startsWith('Draft rehearsal ')
  );
}

/**
 * Requests a person makes by hand about one thing they name: a recovery contract
 * for one trigger, one Horse candidate against its locked plan. Refusing it is the
 * answer, and it says nothing about `main`; two such refusals of November 11 and 16
 * read as red workflows for six weeks. Only a run started by hand, of exactly these.
 */
const ANSWERS_ONE_REQUEST = new Set([
  '.github/workflows/money-trigger-recovery.yml',
  '.github/workflows/horse-feature-ablation-preflight.yml',
  // 2026-12-28: its one refusal, the private V56 replay of November 6, read as a red main for 52 days. A person starts
  // it and names the plan; the replay itself was never asked for again and is retired.
  '.github/workflows/horse-phase14-qualification.yml',
]);
export function isAnswerToOneRequest(run) {
  return run?.event === 'workflow_dispatch' && ANSWERS_ONE_REQUEST.has(String(run?.path || ''));
}
const isNotAboutMain = (run) => isDraftBranchRehearsalRun(run) || isAnswerToOneRequest(run);

/**
 * ── A LISTENER RUN ON `main` MAY HAVE ANSWERED ANOTHER BRANCH'S QUEUE (2027-01-01) ──
 *
 * Three workflows start on `workflow_run` when `Money Trigger Merge Group Request`
 * is requested on a queued merge group. GitHub always runs a `workflow_run`
 * listener on the DEFAULT branch, whichever branch's queue built the group, so
 * the listener's run carries `head_branch: main` and main's head commit and looks
 * exactly like a run about main.
 *
 * Measured 2027-01-01: a merge queue rehearsed on the branch
 * `merge-queue-rehearsal` left nine such runs on main. Three were the only runs
 * `Migration merge window (merge group)` had ever had, all `skipped`, and the
 * hourly audit (run 53093607113) answered COULD NOT TELL for the whole estate.
 * Three more were failures of `Window migrations install before merge`, which
 * would have read as a red main once the first was out of the way.
 *
 * WHAT GITHUB RECORDS. A listener run names no triggering run. The request run
 * does record the queue: its `head_branch` is
 * `gh-readonly-queue/<base>/pr-<number>-<parent sha>` and its `head_sha` is the
 * group's commit. A listener run is tied to its request in one of two ways:
 *
 *   1. BY COMMIT. Two of the three listeners name the group's commit in their
 *      `run-name` (`Merge group <sha>`, `Money trigger proof <sha>`), written by
 *      main's copy of the workflow from GitHub's own `workflow_run.head_sha`.
 *      The request whose `head_sha` is that commit is the one it answered.
 *   2. BY THE CLOCK, only when the title names no commit. Every `workflow_run`
 *      run of these files was started by one request (they listen to nothing
 *      else). When at least one request began in the two minutes before the
 *      listener did, and EVERY request within fifteen minutes of it is for the
 *      same queue, no pairing can give another answer.
 *
 * Anything else is not attributed, and a run that is not attributed is read
 * exactly as before: it counts when it holds a verdict, and a workflow left
 * with no verdict is still "could not tell". A request list that could not be
 * read, or does not reach back far enough, attributes nothing.
 *
 * A run that answered the queue of another branch is not a statement about
 * main. It is SET ASIDE BY NAME: returned to the caller, printed and counted,
 * never dropped in silence. A run that answered main's own queue is a run
 * about main and is read like any other.
 */
export const MERGE_GROUP_REQUEST_PATH = '.github/workflows/money-trigger-merge-group-request.yml';
export const MERGE_GROUP_LISTENER_PATHS = new Set([
  '.github/workflows/migration-merge-window-merge-group.yml',
  '.github/workflows/money-trigger-recovery.yml',
  '.github/workflows/window-migrations-install-before-merge.yml',
]);
/** A request began at most this long before the listener it started. */
export const LISTENER_PAIRING_SECONDS = 120;
/** With no commit in the title, every request this near must be for one queue. */
export const LISTENER_ONE_QUEUE_MINUTES = 15;

const QUEUE_ENTRY_BRANCH = /^gh-readonly-queue\/(.+)\/pr-\d+-[0-9a-f]{40}$/;
const COMMIT_ENDS_TITLE = /(?:^| )([0-9a-f]{40})$/;

/** The branch whose merge queue built this queue branch, or null. */
export function queueBaseOf(headBranch) {
  const match = QUEUE_ENTRY_BRANCH.exec(String(headBranch ?? ''));
  return match ? match[1] : null;
}

export function isMergeGroupListenerRun(run) {
  return run?.event === 'workflow_run' && MERGE_GROUP_LISTENER_PATHS.has(String(run?.path || ''));
}

const startsOf = (request) =>
  [request?.created_at, request?.run_started_at]
    .map((at) => new Date(at).getTime())
    .filter(Number.isFinite);

/**
 * Which queue a listener run answered: `{ base, requestRunId, by }` (with
 * `requestsNear` when tied by the clock), or null
 * when that cannot be established. `requests` is what
 * `readMergeGroupRequests` returned, or null when it could not be read.
 */
export function queueServedBy(run, requests) {
  if (!isMergeGroupListenerRun(run) || !requests || !Array.isArray(requests.runs)) return null;
  const oneQueue = (list) => {
    if (list.length === 0) return null;
    const bases = new Set(list.map((request) => queueBaseOf(request?.head_branch)));
    if (bases.size !== 1 || bases.has(null)) return null;
    return [...bases][0];
  };

  const named = COMMIT_ENDS_TITLE.exec(String(run?.display_title ?? ''));
  if (named) {
    const matches = requests.runs.filter((request) => request?.head_sha === named[1]);
    const base = oneQueue(matches);
    return base === null ? null : { base, requestRunId: matches[0].id, by: 'commit' };
  }

  const began = new Date(run?.created_at).getTime();
  if (!Number.isFinite(began)) return null;
  const from = began - LISTENER_ONE_QUEUE_MINUTES * 60_000;
  // The list is read newest first; it must reach back past the whole interval.
  if (!requests.complete && !(requests.oldestMs < from)) return null;
  const within = (request, earliest, latest) =>
    startsOf(request).some((at) => at >= earliest && at <= latest);
  const near = requests.runs.filter((request) => within(request, from, began + 60_000));
  const paired = near.filter((request) =>
    within(request, began - LISTENER_PAIRING_SECONDS * 1000, began + 10_000)
  );
  if (paired.length === 0) return null;
  const base = oneQueue(near);
  // Which of the requests started it is not known, and does not need to be:
  // every one of them was for this queue.
  return base === null
    ? null
    : { base, requestRunId: paired[0].id, by: 'clock', requestsNear: near.length };
}

/**
 * The recent merge-group requests, newest first. Throws when the answer is not
 * a readable list; the caller then attributes nothing.
 */
export async function readMergeGroupRequests(api, repository) {
  const perPage = 100;
  const maxPages = 3;
  const file = MERGE_GROUP_REQUEST_PATH.split('/').pop();
  const runs = [];
  let complete = false;
  for (let page = 1; page <= maxPages; page += 1) {
    const payload = await api(
      `/repos/${repository}/actions/workflows/${file}/runs?event=merge_group&per_page=${perPage}&page=${page}`
    );
    if (!Array.isArray(payload?.workflow_runs)) {
      throw new Error(`merge-group requests page ${page} were unreadable`);
    }
    for (const request of payload.workflow_runs) {
      if (
        request?.event !== 'merge_group' ||
        typeof request?.head_branch !== 'string' ||
        !/^[0-9a-f]{40}$/.test(String(request?.head_sha ?? '')) ||
        startsOf(request).length === 0
      ) {
        throw new Error('a merge-group request was unreadable');
      }
      runs.push(request);
    }
    if (payload.workflow_runs.length < perPage) {
      complete = true;
      break;
    }
  }
  const oldestMs = runs.length ? Math.min(...runs.flatMap(startsOf)) : Number.POSITIVE_INFINITY;
  return { runs, complete, oldestMs };
}

/** How many runs that could not be tied to a queue are listed by name. */
const UNATTRIBUTED_NAMED = 20;

/**
 * What the audit prints about merge-group listener runs. Every run that was
 * set aside is named; nothing is set aside without a line here.
 */
export function listenerRunLines({ setAside = [], unattributed = [], branch }) {
  const lines = [];
  if (setAside.length > 0) {
    lines.push(
      `Set aside ${setAside.length} run(s) on ${branch} that answered the merge queue of another branch. ` +
        `They say nothing about ${branch} and are not counted as verdicts:`
    );
    for (const run of setAside) {
      const { base, requestRunId, by, requestsNear } = run.servedQueue;
      const tied =
        by === 'commit'
          ? `request run ${requestRunId}, tied by the commit in its title`
          : `tied by the clock: all ${requestsNear} request(s) within ${LISTENER_ONE_QUEUE_MINUTES} minutes were for that queue, the nearest run ${requestRunId}`;
      lines.push(
        `  - ${run.name}: run ${run.id} (${run.conclusion}) answered the queue of "${base}" (${tied})`
      );
    }
  }
  if (unattributed.length > 0) {
    lines.push(
      `${unattributed.length} merge-group listener run(s) on ${branch} could not be tied to a queue ` +
        `and are read as runs about ${branch}:`
    );
    for (const run of unattributed.slice(0, UNATTRIBUTED_NAMED)) {
      lines.push(`  - ${run.name}: run ${run.id} (${run.conclusion})`);
    }
    if (unattributed.length > UNATTRIBUTED_NAMED) {
      lines.push(`  - and ${unattributed.length - UNATTRIBUTED_NAMED} older`);
    }
  }
  return lines;
}

/** Did this run actually decide anything? */
export function isVerdict(run) {
  if (isNotAboutMain(run)) return false;
  return VERDICT_CONCLUSIONS.has(run?.conclusion);
}

/** Newest-first list of only the runs that carry a verdict. */
export function verdictRuns(list) {
  return list.filter(isVerdict);
}

/**
 * Classify one workflow's runs (newest first). Returns null when the workflow
 * is healthy or when the window holds no verdict for it at all - "no evidence"
 * is not an alarm, it is a question, and this detector does not page on
 * questions.
 */
export function classifyWorkflow(name, list, now = Date.now()) {
  const verdicts = verdictRuns(list);
  const latest = verdicts[0];
  if (!latest || !BAD_CONCLUSIONS.has(latest.conclusion)) return null;

  let consecutive = 0;
  let firstBad = latest;
  for (const run of verdicts) {
    if (!BAD_CONCLUSIONS.has(run.conclusion)) break;
    consecutive += 1;
    firstBad = run;
  }

  const lastGreen = verdicts.find((r) => r.conclusion === GREEN);

  return {
    name,
    consecutive,
    hours: (now - new Date(firstBad.created_at).getTime()) / 3_600_000,
    since: firstBad.created_at,
    url: latest.html_url,
    // The run whose jobs decide whether a red workflow carries a finding other
    // than this detector's own verdict. See `onlyFailingJobIs`.
    latestRunId: latest.id,
    lastGreen: lastGreen ? lastGreen.created_at : null,
    seen: list.length,
    verdicts: verdicts.length,
    // Every verdict in the window was bad, so the first one we can see is
    // probably not the first one there was.
    windowLimited: consecutive === verdicts.length,
  };
}

/** Group a flat newest-first run list by workflow name. */
export function groupByWorkflow(runs) {
  const byWorkflow = new Map();
  for (const run of runs) {
    if (!byWorkflow.has(run.name)) byWorkflow.set(run.name, []);
    byWorkflow.get(run.name).push(run);
  }
  return byWorkflow;
}

/** Every workflow whose latest VERDICT was red. */
export function redWorkflows(runs, now = Date.now()) {
  const out = [];
  for (const [name, list] of groupByWorkflow(runs)) {
    const verdict = classifyWorkflow(name, list, now);
    if (verdict) out.push(verdict);
  }
  return out;
}

/**
 * Enumerate the repository's active workflows first, then read a private run
 * window for each one. A single repository-wide run window lets noisy jobs
 * evict a low-frequency workflow completely, which can turn an old red into a
 * false all-clear.
 *
 * An active workflow with zero completed main runs is not applicable (for
 * example, a pull-request-only workflow) and is reported separately. Any other
 * history with no success/failure verdict is unknown, never green, and is
 * returned by name in `unanswered` so the caller cannot close a durable alarm.
 *
 * ONE WORKFLOW WITHOUT AN ANSWER NEVER HIDES THE OTHERS (alert 467002,
 * 2027-01-01). This threw on the first such workflow, so for three skipped runs
 * of one listener the audit said COULD NOT TELL about every workflow in the
 * repository and could not name the ones that were red.
 *
 * A merge-group listener run that answered the queue of another branch is
 * returned in `setAside` and is in neither `runs` nor any count of verdicts;
 * one that could not be tied to a queue is returned in `unattributed` and stays
 * in `runs`, read as before (see `queueServedBy`).
 */
export async function collectActiveWorkflowRuns(api, repository, branch) {
  const perPage = 100;
  const maxInventoryPages = 100;
  const maxRunPages = 3;
  const discovered = [];

  for (let page = 1; page <= maxInventoryPages; page += 1) {
    const payload = await api(
      `/repos/${repository}/actions/workflows?per_page=${perPage}&page=${page}`
    );
    if (!Array.isArray(payload?.workflows)) {
      throw new Error(`active workflow inventory page ${page} was unreadable`);
    }
    discovered.push(...payload.workflows);
    if (payload.workflows.length < perPage) break;
    if (page === maxInventoryPages) {
      throw new Error('active workflow inventory exceeded the safe pagination bound');
    }
  }

  const byId = new Map();
  for (const workflow of discovered) {
    if (workflow?.state !== 'active') continue;
    const name = typeof workflow?.name === 'string' ? workflow.name.trim() : '';
    if ((typeof workflow?.id !== 'number' && typeof workflow?.id !== 'string') || !name) {
      throw new Error('active workflow inventory contained an unreadable identity');
    }
    byId.set(String(workflow.id), { ...workflow, name });
  }
  const workflows = [...byId.values()];
  if (workflows.length === 0) {
    throw new Error('active workflow inventory was empty');
  }

  const runs = [];
  const notApplicable = [];
  const unanswered = [];
  const setAside = [];
  const unattributed = [];
  // Read once, and only when a listener run is met. Unreadable attributes nothing.
  let requestsRead = null;
  const mergeGroupRequests = () =>
    (requestsRead ??= readMergeGroupRequests(api, repository).catch(() => null));
  const readOne = async (workflow) => {
    const workflowRuns = [];
    for (let page = 1; page <= maxRunPages; page += 1) {
      const payload = await api(
        `/repos/${repository}/actions/workflows/${encodeURIComponent(String(workflow.id))}` +
          `/runs?branch=${encodeURIComponent(branch)}&status=completed&per_page=${perPage}&page=${page}`
      );
      if (!Array.isArray(payload?.workflow_runs)) {
        throw new Error(`completed runs for active workflow "${workflow.name}" were unreadable`);
      }
      const batch = payload.workflow_runs
        .filter((run) => !isNotAboutMain(run))
        .map((run) => ({ ...run, name: workflow.name }));
      for (const run of batch) {
        if (!isMergeGroupListenerRun(run)) {
          workflowRuns.push(run);
          continue;
        }
        const served = queueServedBy(run, await mergeGroupRequests());
        if (served && served.base !== branch) {
          setAside.push({ ...run, servedQueue: served });
          continue;
        }
        if (!served) unattributed.push(run);
        workflowRuns.push(run);
      }
      if (payload.workflow_runs.length < perPage) break;
    }

    if (workflowRuns.length === 0) {
      notApplicable.push(workflow);
      return;
    }
    // Runs that were all ended early are an answer about this workflow (it is
    // starved: lib/redWorkflowFacts.mjs), and never hide the others (2026-12-31).
    if (
      !workflowRuns.some(isVerdict) &&
      workflowRuns.filter((run) => run?.conclusion === 'cancelled').length < 3
    ) {
      unanswered.push(workflow);
      return;
    }
    runs.push(...workflowRuns);
  };
  // Eight at a time (2026-12-31): one by one took five of the job's six minutes.
  const waiting = [...workflows];
  const reader = async () => {
    while (waiting.length) await readOne(waiting.shift());
  };
  await Promise.all(Array.from({ length: 8 }, reader));

  const newestFirst = (a, b) => new Date(b.created_at) - new Date(a.created_at);
  runs.sort(newestFirst);
  setAside.sort(newestFirst);
  unattributed.sort(newestFirst);
  return { workflows, notApplicable, unanswered, runs, setAside, unattributed };
}
