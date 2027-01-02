#!/usr/bin/env node
/**
 * A PRODUCTION CERTIFICATE THAT KEEPS FAILING REACHES A PERSON (2026-11-24).
 *
 * Club Create Certification failed on every run from about 2026-11-18 to
 * 2026-11-24 09:00Z (a refused residual fixture, then three stale assertions,
 * fixed by #11891, #11892, #11895 and #11900), and Rabbit Hunt Certification
 * failed on every daily run in the same week. Each failure was only a red
 * check run: public.operational_alert_events received nothing, so for a week
 * live club creation went uncertified and no person or fleet lane was told.
 *
 * This decides, inside the run whose verdict it is, whether that verdict goes
 * to the operational inbox through record-post-deploy-verdict.mjs, the route
 * post-deploy-e2e.yml and deploy-monitoring.yml already use:
 *
 *   passed              record. The recorder closes an open episode whose
 *                       failed releases this run covers, and writes nothing
 *                       when no episode is open.
 *   failed, and the     record. The first such run opens one episode; every
 *   previous run that   later failure bumps it (the recorder reuses a firing
 *   ran the certificate episode), so a streak is one alert, not one per run.
 *   on main also failed
 *   failed, previous    do not record. One failed run (a publish superseded
 *   passed              mid-proof is the common case) stays a red check; the
 *                       second failure in a row is the alarm.
 *   failed, and the     record at once. FIRST_FAILURE_ALERTS=yes, for a
 *   workflow says its   certificate whose owner is told of the first failure
 *   first failure counts (the standalone club certificate, 2026-12-31).
 *   could not read the  record. An unread history is never treated as a pass
 *   history             (CLAUDE.md 10.86), so it fails loud, not silent.
 *
 * A run whose certificate job was cancelled or skipped is passed over when the
 * previous run is looked for: it certified nothing either way. So is a run a
 * newer publish superseded (2026-11-25): its certificate job fails on the one
 * step named SUPERSEDED_STEP before any proof starts, its own verdict job does
 * not run, and it neither continues nor breaks a streak.
 *
 * The run itself is judged the same way (2027-01-01): a certificate cancelled
 * before its first step was replaced while it waited in the queue. It certified
 * nothing, so it is not the second failure in a row. One cancelled after it
 * started may have hung, and still counts.
 *
 * It also names the failed steps and the first error line of each failed
 * certificate job, for the alert's description. No timer and no watcher
 * (CLAUDE.md 10.85): it rides the run. It makes a fixed, small number of
 * single GitHub API reads (at most MAX_PAGES run lists and MAX_JOB_READS job lists) and never polls.
 *
 * Run:  GH_TOKEN=... GITHUB_REPOSITORY=owner/repo RUN_ID=... WORKFLOW_FILE=x.yml \
 *       CERT_JOB=certify CERT_RESULT=failure [GITHUB_OUTPUT=...] \
 *       node scripts/ci/certification-failure-streak.mjs
 */
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// The history is paged, never polled: at most MAX_PAGES single list reads of
// PER_PAGE completed runs on main, then one job-list read per run until the
// newest run whose certificate job actually ran. Club Create Certification
// starts on every publish and skips certify on most of them, so twenty runs is
// not enough history (2026-11-24, review of #11919).
export const PER_PAGE = 100;
export const MAX_PAGES = 3;
// Job lists are read one per run, so they are capped per verdict: every lane
// shares one REST quota, and a failed run must not spend hundreds of reads
// finding its predecessor (review of #11919). Reaching the cap without a run
// that ran the certificate is an unknown history, which alerts.
export const MAX_JOB_READS = 30;
const FAILED = new Set(['failure', 'timed_out', 'startup_failure']);
const PASSED = 'success';
// The exact step a certificate workflow fails on when a newer publish replaced
// its revision mid-wait (club-create-certification.yml). Pinned by
// tests/unit/aProductionCertificateThatKeepsFailingReachesAPerson.law.test.ts.
export const SUPERSEDED_STEP = 'A Newer Publish Superseded This Revision';

// A certificate that ended UNKNOWN (entries closed, a freeze) is a green job that
// certified nothing. The heads-up certificate runs this step then, and only then.
export const UNKNOWN_STEP = 'The Certificate Could Not Run And Created Nothing';

// The standalone club certificate at an hour when tournaments are closed: every part
// that could run passed, and the rest was not tried (2027-01-02). Green, and passed over
// the same way, so a night never ends a streak that began with a tournament by day.
export const PARTIAL_STEP = 'Every Part That Can Run At This Hour Passed';

/**
 * Pure decision, exported for the regression test. previous: 'success' | 'failure' | 'none' | 'unknown'.
 * firstFailure: the workflow asked for its first failure to alarm (FIRST_FAILURE_ALERTS=yes). The
 * standalone club certificate does (owner order 2026-12-31): once a day, two in a row left a broken
 * club unnoticed for about two days.
 */
export function decide({ result, previous, firstFailure = false, started = true }) {
  if (result === PASSED)
    return {
      record: true,
      reason: 'the certificate passed; a passing run may close an open episode',
    };
  if (result === 'skipped') return { record: false, reason: 'the certificate did not run' };
  if (result === 'cancelled' && !started)
    return { record: false, reason: 'the certificate was replaced before it started' };
  if (firstFailure && FAILED.has(result))
    return { record: true, reason: 'the certificate failed, and its first failure alarms' };
  if (previous === 'unknown')
    return {
      record: true,
      reason: 'the previous run could not be read; an unread history is never a pass',
    };
  if (previous === 'failure')
    return { record: true, reason: 'the certificate failed twice in a row on main' };
  return {
    record: false,
    reason:
      previous === 'none'
        ? 'first failure with no earlier certificate run on main; the next failure in a row alarms'
        : 'first failure after a pass; the next failure in a row alarms',
  };
}

/** The certificate job's conclusion in one run's job list, or null when it did not run. */
export function certificateConclusion(jobsPayload, jobName) {
  const jobs = jobsPayload && Array.isArray(jobsPayload.jobs) ? jobsPayload.jobs : null;
  if (!jobs) return 'unknown';
  const matches = jobs.filter((job) => job && job.name === jobName);
  if (matches.length === 0) return null;
  const job = matches[matches.length - 1];
  const conclusion = job.conclusion;
  // A run in which the superseded step RAN certified nothing, whatever its
  // conclusion: red before 2026-11-26 (it stood down with exit 1), green after.
  // Reading a green one as 'success' would break a real failing streak.
  const steps = Array.isArray(job.steps) ? job.steps : [];
  const superseded = steps.some(
    (step) =>
      step &&
      [SUPERSEDED_STEP, UNKNOWN_STEP, PARTIAL_STEP].includes(step.name) &&
      (step.conclusion === PASSED || FAILED.has(step.conclusion))
  );
  if (superseded) return null;
  if (conclusion === PASSED) return 'success';
  if (FAILED.has(conclusion)) return 'failure';
  return null;
}

/**
 * True only when this run's own record shows the certificate job ended without
 * executing a step (steps [] or every listed step explicitly 'skipped').
 */
export function neverStarted(jobsPayload, jobName) {
  const jobs = jobsPayload && Array.isArray(jobsPayload.jobs) ? jobsPayload.jobs : [];
  const job = jobs.filter((one) => one && one.name === jobName).pop();
  if (job?.conclusion !== 'cancelled' || !Array.isArray(job.steps)) return false;
  return (
    job.steps.length === 0 ||
    job.steps.every((step) => Boolean(step) && step.conclusion === 'skipped')
  );
}
export const jobNeverStarted = neverStarted;

/** The lines a failed step wrote, by the log's own timestamps. A log with no usable time is kept whole. */
function linesOfSteps(log, steps) {
  const lines = String(log || '').split('\n');
  const windows = steps
    .map((step) => [Date.parse(step.started_at), Date.parse(step.completed_at) + 1000])
    .filter(([from, to]) => Number.isFinite(from) && Number.isFinite(to));
  if (!windows.length) return lines;
  let inside = false;
  const own = lines.filter((line) => {
    const at = Date.parse((/^\d{4}-\d\d-\d\dT[\d:]+/.exec(line) || [''])[0] + 'Z');
    // A line without a time continues the line before it.
    if (Number.isFinite(at)) inside = windows.some(([from, to]) => at >= from && at <= to);
    return inside;
  });
  return own.length ? own : lines;
}

/**
 * The first line of a job log that says what failed. Never the generic exit
 * line, and never a line of another step: checkout lists every remote branch,
 * and a branch named "...-refused-chair" was reported as the first error of
 * three failed club-creation certificates (alerts 457086, 457134, 458032).
 */
export function firstErrorLine(log, steps = []) {
  // Actions prints a step's own script in bold cyan before running it: source, not output.
  const output = linesOfSteps(log, steps).filter((line) => !line.includes('\u001b[36;1m'));
  const lines = output.map((line) =>
    line
      .replace(/\u001b\[[0-9;]*m/g, '')
      .replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z\s?/, '')
      .trim()
  );
  const generic =
    /Process completed with exit code|Node\.js \d+ is deprecated|^\* \[new (branch|tag|ref)\]/;
  const patterns = [
    /^##\[error\]/,
    /\bFAIL\b/,
    /\b(Error|AssertionError|TypeError|RangeError):/,
    /\bFAILED\b/,
    /\brefused\b/i,
  ];
  for (const pattern of patterns) {
    const hit = lines.find((line) => pattern.test(line) && !generic.test(line));
    if (hit)
      return hit
        .replace(/^##\[error\]/, '')
        .trim()
        .slice(0, 300);
  }
  return null;
}

async function api(path, token, { text = false } = {}) {
  const res = await fetch(`https://api.github.com${path}`, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' },
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error(`GitHub ${res.status} for ${path}`);
  return text ? res.text() : res.json();
}

/**
 * previous certificate result on main, newest first, passing over runs where
 * it did not run. When no run in the paged history executed the certificate,
 * the answer is unknown, which alerts: an unread history is never a pass.
 */
export async function readPrevious({ token, repo, workflowFile, runId, jobName, read = api }) {
  try {
    let examined = 0;
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const runs = await read(
        `/repos/${repo}/actions/workflows/${encodeURIComponent(workflowFile)}/runs` +
          `?branch=main&status=completed&per_page=${PER_PAGE}&page=${page}`,
        token
      );
      const listed = runs.workflow_runs || [];
      const candidates = listed
        .filter((run) => String(run.id) !== String(runId))
        .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
      for (const run of candidates) {
        // When GitHub marks the entire workflow run 'skipped', zero jobs ran in
        // it; pass over it without spending one of MAX_JOB_READS (alert 467441).
        if (run && run.conclusion === 'skipped') continue;
        if (examined >= MAX_JOB_READS) {
          return {
            previous: 'unknown',
            error: `no run that executed ${jobName} within ${MAX_JOB_READS} job-list reads on main`,
          };
        }
        examined += 1;
        const jobs = await read(`/repos/${repo}/actions/runs/${run.id}/jobs?per_page=100`, token);
        const conclusion = certificateConclusion(jobs, jobName);
        if (conclusion === 'unknown')
          return { previous: 'unknown', error: `job list of run ${run.id} unreadable` };
        if (conclusion) return { previous: conclusion, runId: run.id, runUrl: run.html_url };
      }
      if (listed.length < PER_PAGE) break;
    }
    return {
      previous: 'unknown',
      error: `no run that executed ${jobName} among ${examined} completed runs on main`,
    };
  } catch (error) {
    return { previous: 'unknown', error: error.message };
  }
}

/** Failed steps and first error line of this run's certificate job. */
export async function readDetail({ token, repo, runId, attempt, jobName, read = api }) {
  try {
    const jobs = await read(
      `/repos/${repo}/actions/runs/${runId}/attempts/${attempt}/jobs?per_page=100`,
      token
    );
    const job = (jobs.jobs || []).filter((j) => j && j.name === jobName).pop();
    if (!job) return null;
    const failed = (job.steps || []).filter((step) => FAILED.has(step.conclusion));
    const steps = failed.map((step) => step.name);
    let error = null;
    try {
      error = firstErrorLine(
        await read(`/repos/${repo}/actions/jobs/${job.id}/logs`, token, { text: true }),
        // The first failure is the cause; a later cleanup step may fail because of it.
        failed.slice(0, 1)
      );
    } catch {
      error = null;
    }
    return { steps, error };
  } catch {
    return null;
  }
}

async function main() {
  const env = process.env;
  const need = (key) => {
    const value = (env[key] || '').trim();
    if (!value) throw new Error(`${key} is missing`);
    return value;
  };
  const token = (env.GH_TOKEN || env.GITHUB_TOKEN || '').trim();
  const repo = need('GITHUB_REPOSITORY');
  const runId = need('RUN_ID');
  const attempt = (env.RUN_ATTEMPT || '1').trim();
  const workflowFile = need('WORKFLOW_FILE');
  const jobName = need('CERT_JOB');
  const result = need('CERT_RESULT');

  // Unreadable means started: doubt is recorded.
  const started =
    result !== 'cancelled' ||
    !token ||
    !neverStarted(
      await api(
        `/repos/${repo}/actions/runs/${runId}/attempts/${attempt}/jobs?per_page=100`,
        token
      ).catch(() => null),
      jobName
    );
  let previous = { previous: 'unknown', error: 'no GitHub token' };
  if (token && result !== PASSED && result !== 'skipped' && !(result === 'cancelled' && !started))
    previous = await readPrevious({ token, repo, workflowFile, runId, jobName });
  const outcome = decide({
    result,
    started,
    previous: previous.previous,
    firstFailure: env.FIRST_FAILURE_ALERTS === 'yes',
  });

  const lines = [];
  if (outcome.record && result !== PASSED) {
    const detail = token ? await readDetail({ token, repo, runId, attempt, jobName }) : null;
    lines.push(
      `Failed steps: ${detail && detail.steps.length ? detail.steps.join(', ') : 'could not tell'}`
    );
    lines.push(`First error: ${(detail && detail.error) || 'could not tell'}`);
    if (previous.runUrl) lines.push(`Previous failed run: ${previous.runUrl}`);
    if (previous.error) lines.push(`History not read: ${previous.error}`);
  }

  console.log(
    `${outcome.record ? 'RECORD' : 'HOLD'}  ${jobName} ${result}; previous ${previous.previous}: ${outcome.reason}`
  );
  for (const line of lines) console.log(`      ${line}`);
  if (env.GITHUB_OUTPUT) {
    const delimiter = `streak_${runId}_${Date.now()}`;
    appendFileSync(
      env.GITHUB_OUTPUT,
      `record=${outcome.record ? 'yes' : 'no'}\ndetail<<${delimiter}\n${lines.join('\n')}\n${delimiter}\n`
    );
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    // A decision this step could not make still admits the verdict: recording
    // on doubt is the loud direction.
    console.error(`COULD NOT TELL  ${error.message}; recording the verdict`);
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, 'record=yes\n');
  });
}
