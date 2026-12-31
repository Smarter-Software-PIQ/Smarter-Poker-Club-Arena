/**
 * WHAT A RED WORKFLOW ON MAIN NEEDS TO SAY TO BE ACTED ON (2026-12-31).
 *
 * "Migration merge window" failed 53 times in a row on main and nobody acted. The
 * issue that named it said how often and for how long; not which job, which step or
 * which error, and it was an issue, which no agent is given as work. In the same days
 * "A red main is paged" was started 487 times by a push and ended every time as
 * `cancelled`, which is no verdict, so the detector did not mention it at all.
 *
 *   whyRed      the job, the step and the error line of a failed run
 *   starved     a workflow that keeps starting on main and never answers
 *   factMarker  the same facts, in the issue, for scripts/ci/pipeline-watch.mjs,
 *   factsIn     which turns each into a production alert
 *
 * Pure: the callers ask GitHub. Law: tests/a-red-workflow-says-why-and-is-paged.law.test.ts
 */
import { clean } from './testsInALog.mjs';
import { BAD_CONCLUSIONS, isVerdict } from './workflowVerdicts.mjs';

const HOUR = 3_600_000;
const at = (instant) => Date.parse(instant ?? '');

/** This many in a row, over an hour, is not somebody's repair in progress. */
export const REPEATED = Object.freeze({ verdicts: 5, hours: 1 });
export const isRepeated = (red) =>
  red.consecutive >= REPEATED.verdicts && red.hours >= REPEATED.hours;

// -- Why ----------------------------------------------------------------------

const PREFIX = /^\d{4}-\d\d-\d\dT[\d:.]+Z /;
const COLOUR = /\u001b\[[\d;]*m/g;
/** Says only that something else failed. */
const EMPTY = /^(?:Process completed with exit code \d+\.?|The operation was canceled\.?)$/;

/**
 * The line of a job log that says what went wrong. An uncaught error is nearer to the
 * cause than the annotation a later step prints; the exit code is the last resort.
 */
export function errorLine(log) {
  const lines = String(log ?? '')
    .split('\n')
    .map((line) => line.replace(PREFIX, '').replace(COLOUR, '').trimEnd());
  const end = lines.findIndex((line) => line.startsWith('##[error]'));
  const before = end < 0 ? lines : lines.slice(0, end);
  // Only what the step that failed printed: from its own `##[group]Run` on.
  const from = before.findLastIndex((line) => line.startsWith('##[group]Run '));
  const own = before.slice(from + 1);
  const thrown = own.findLast((line) => /^(?:Uncaught )?(?:[A-Z]\w*)?Error\b.*: \S/.test(line));
  const said = lines
    .filter((line) => line.startsWith('##[error]'))
    .map((line) => line.slice('##[error]'.length).trim());
  return clean(thrown ?? said.find((line) => line && !EMPTY.test(line)) ?? said[0] ?? '');
}

/** The first job that failed, its step and its error. `readLog(job)` may fail; the rest still stands. */
export async function whyRed(jobs, readLog) {
  const failed = (jobs ?? []).filter((job) => BAD_CONCLUSIONS.has(job?.conclusion));
  const job = failed[0];
  if (!job) return null;
  const step = job.steps?.find((one) => BAD_CONCLUSIONS.has(one?.conclusion))?.name;
  let error = '';
  try {
    error = errorLine(await readLog(job));
  } catch {
    error = 'its log could not be read';
  }
  return { job: clean(job.name), step: clean(step), error, more: failed.length - 1 };
}

/** The event a person sends to have an audit answer now, from its own file. Audits only. */
export function askAgain(source) {
  const types = /^ {2}repository_dispatch:\s*\n\s+types:\s*\[([^\]]*)\]/m.exec(source ?? '')?.[1];
  return (
    types
      ?.split(',')
      .map((type) => type.trim().replace(/^['"]|['"]$/g, ''))
      .find((type) => /^audit-[\w-]+$/.test(type)) ?? null
  );
}

// -- Starved ------------------------------------------------------------------

/** Fewer than this many is a quiet workflow, not one that is never let finish. */
export const STARVED_RUNS = 3;
/** Nothing started for this long: it has stopped asking. */
export const STILL_ASKING_MS = 48 * HOUR;

/**
 * Workflows that keep starting on main and give no answer. `runs` newest first.
 *
 * By event, because one workflow can hold two: "A red main is paged" answered every
 * finished CI run and starved on every push, and read as healthy. A run that was
 * skipped was not needed and says nothing. The caller drops a candidate whose jobs
 * another event did finish (`answeredElsewhere`): that is ordinary superseding.
 */
export function starvedCandidates(runs, now, hours) {
  const groups = new Map();
  for (const run of runs) {
    const key = JSON.stringify([run.name, run.event ?? '']);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(run);
  }
  const out = [];
  for (const list of groups.values()) {
    const answered = list.findIndex(isVerdict);
    const since = answered < 0 ? list : list.slice(0, answered);
    const ended = since.filter((run) => run.conclusion === 'cancelled');
    if (ended.length < STARVED_RUNS) continue;
    // From the first run that got no answer, not from the last answer: a quiet week is not a wait.
    const first = ended.at(-1).created_at;
    if (!(now - at(first) >= hours * HOUR)) continue;
    if (!(now - at(ended[0].created_at) <= STILL_ASKING_MS)) continue;
    const took = (run) => at(run.updated_at) - at(run.run_started_at ?? run.created_at) || 0;
    const { name, event } = ended[0];
    out.push({
      name,
      event: event ?? '',
      runs: ended.length,
      since: first,
      hours: (now - at(first)) / HOUR,
      lastAnswer: answered < 0 ? null : list[answered].created_at,
      windowLimited: answered < 0,
      url: ended[0].html_url,
      // The ones that worked longest have jobs to read; one replaced in the queue has none.
      longest: [...ended].sort((a, b) => took(b) - took(a)).slice(0, 3),
      others: runs
        .filter((run) => run.name === name && run.event !== event && isVerdict(run))
        .filter((run) => at(run.created_at) >= at(first))
        .slice(0, 2),
    });
  }
  return out;
}

const minutes = (job) => Math.round((at(job.completed_at) - at(job.started_at)) / 60_000) || 0;

/**
 * Did other runs of the workflow finish what these could not? `cancelled` and
 * `finished` are job lists; null is one that could not be read, which clears nothing.
 * Runs that were replaced in the queue had no job yet: the run that took their place
 * did the work, when one of the workflow's runs did finish some.
 */
export function answeredElsewhere(cancelled, finished) {
  if (!cancelled || !finished) return false;
  const lost = new Set(
    cancelled
      .filter((job) => job?.conclusion === 'cancelled' && job.steps?.length !== 0)
      .map((job) => job.name)
  );
  const done = new Set(
    finished
      .filter((job) => job?.conclusion === 'success' || BAD_CONCLUSIONS.has(job?.conclusion))
      .map((job) => job.name)
  );
  return done.size > 0 && [...lost].every((name) => done.has(name));
}

/** What the runs that worked longest were doing when they were ended. */
export function whyStarved(cancelled) {
  const longest = (cancelled ?? [])
    .filter((job) => job?.conclusion === 'cancelled')
    .sort((a, b) => minutes(b) - minutes(a))[0];
  if (!longest) return null;
  const step = longest.steps?.find((one) => one?.conclusion === 'cancelled')?.name;
  return {
    job: clean(longest.name),
    step: clean(step),
    error: `ended after ${minutes(longest)} minutes without an answer: a time limit, or a newer run that took its place`,
    more: 0,
  };
}

// -- What the issue carries for the alerts --------------------------------------

const FACT = '<!-- club-arena:main-health-fact:v1 ';

export const factMarker = (fact) =>
  `${FACT}${Buffer.from(JSON.stringify(fact), 'utf8').toString('base64')} -->`;

/** Every fact in an issue body, or null when one cannot be read: unknown, never "none". */
export function factsIn(body) {
  const facts = [];
  for (const part of String(body ?? '')
    .split(FACT)
    .slice(1)) {
    try {
      const fact = JSON.parse(Buffer.from(part.split(' ')[0], 'base64').toString('utf8'));
      if (typeof fact?.workflow !== 'string' || !Number.isFinite(at(fact.since))) return null;
      facts.push(fact);
    } catch {
      return null;
    }
  }
  return facts;
}
