/**
 * EVERY REQUIRED CHECK SAYS HOW IT ANSWERS ON A MERGE GROUP (2026-12-31).
 *
 * The merge queue was approved on 2026-11-10 and prepared on 2026-11-11: every
 * required check of that day could answer on a queued merge-group commit. It
 * was never switched on. Between 2026-11-18 and 2026-12-18 the ruleset gained
 * four more required checks ("Window migrations install against production's
 * schema", "Production's DDL guards pass before merge", "Migration merge
 * window", "Ordinary migrations apply, probe and prove on production's
 * schema"). Each answered on pull requests, which is all the law of the day
 * asked (tests/no-merge-gate-without-a-producer.law.test.ts: a required check
 * has A producer). None answered on a merge group, and nothing noticed, because
 * with the queue off nothing ever asked. Switching the queue on would have
 * stopped every merge: a required check that never answers on the queued commit
 * holds each entry until GitHub's time limit removes it.
 *
 * So a required check now declares its merge-group route here, and
 * mergeGroupCoverage() proves the declaration against the workflow files. The
 * required list is not copied: it is REQUIRED_CHECKS of apply-main-ruleset.mjs,
 * the file that writes the ruleset. Add a required check there without a route
 * here that holds, and tests/every-required-check-answers-on-a-merge-group.law.test.ts
 * fails before it can merge.
 *
 * Two routes exist:
 *   job       a job of a workflow that itself runs on merge_group. Right for a
 *             check that needs no secret: the queued commit's own code tests
 *             the queued commit.
 *   reporter  a job of a workflow that runs on workflow_run, started by the
 *             run that holds nothing on the group (REQUEST). GitHub runs main's
 *             copy, so it may hold a secret or a write token; it checks out the
 *             default branch only and writes the check on the queued commit
 *             through `script`. `names` says where the script takes the check's
 *             name from, so the name written is the name required.
 */
export const REQUEST = { workflow: '.github/workflows/money-trigger-merge-group-request.yml', name: 'Money Trigger Merge Group Request' };

const CI = '.github/workflows/ci.yml';
const REHEARSAL = {
  route: 'reporter',
  workflow: '.github/workflows/window-migrations-install-before-merge.yml',
  job: 'report-merge-group',
  script: 'scripts/ci/merge-group-migration-checks.mjs',
  names: { literal: true },
};

export const MERGE_GROUP_ROUTES = {
  'TypeScript Check': { route: 'job', workflow: CI },
  'Client Unit Tests (vitest)': { route: 'job', workflow: CI },
  'Server Engine (typecheck + tests)': { route: 'job', workflow: CI },
  'Production Build': { route: 'job', workflow: CI },
  'CSS Beat E2E (multi-table + animations)': { route: 'job', workflow: CI },
  'Weekly refusal receipt cover': { route: 'job', workflow: CI },
  'Promo play-through lock ledger and fee meter': { route: 'job', workflow: CI },
  'Incident class proofs': { route: 'job', workflow: CI },
  'Money trigger declaration authority': {
    route: 'reporter',
    workflow: '.github/workflows/money-trigger-recovery.yml',
    job: 'verify_merge_group',
    script: 'scripts/ci/money-trigger-check-report.mjs',
    names: { constant: 'CHECK_NAME', from: 'scripts/ci/money-trigger-check-report.mjs' },
  },
  "Window migrations install against production's schema": REHEARSAL,
  "Production's DDL guards pass before merge": REHEARSAL,
  "Ordinary migrations apply, probe and prove on production's schema": REHEARSAL,
  'Migration merge window': {
    route: 'reporter',
    workflow: '.github/workflows/migration-merge-window-merge-group.yml',
    job: 'group-window',
    script: 'scripts/ci/migration-merge-window-group.mjs',
    names: { constant: 'MERGE_WINDOW_CONTEXT', from: 'scripts/ci/migration-merge-window.mjs' },
  },
};

const triggers = (doc) => {
  const on = doc?.on ?? doc?.true ?? doc?.[true];
  if (typeof on === 'string') return { [on]: null };
  if (Array.isArray(on)) return Object.fromEntries(on.map((k) => [k, null]));
  return on && typeof on === 'object' ? on : {};
};
const listOf = (v) => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]);
const constantValue = (source, name) =>
  new RegExp(`export\\s+const\\s+${name}\\s*=\\s*(['"])((?:(?!\\1).)+)\\1`).exec(source)?.[2] ?? null;
const DEFAULT_BRANCH_REF = '${{ github.event.repository.default_branch }}';

function jobRoute(context, route, { workflow }) {
  const doc = workflow(route.workflow);
  if (!doc) return [`"${context}": ${route.workflow} could not be read`];
  if (!('merge_group' in triggers(doc))) return [`"${context}": ${route.workflow} does not run on merge_group`];
  const named = Object.entries(doc.jobs ?? {}).filter(([, job]) => typeof job?.name === 'string' && job.name.includes(context));
  if (named.length === 0) return [`"${context}": no job of ${route.workflow} is named for it`];
  // A job that asks which event started the run must admit a merge group; one that does not ask runs for every event.
  const admits = named.filter(([, job]) => {
    const when = typeof job.if === 'string' ? job.if : '';
    return !when.includes('github.event_name') || when.includes("github.event_name == 'merge_group'");
  });
  return admits.length === named.length ? [] : [`"${context}": a job named for it in ${route.workflow} does not run for a merge group`];
}

function reporterRoute(context, route, { workflow, text }) {
  const problems = [];
  const say = (what) => problems.push(`"${context}": ${what}`);
  const request = workflow(REQUEST.workflow);
  if (!request || request.name !== REQUEST.name) say(`${REQUEST.workflow} is not named "${REQUEST.name}"`);
  else {
    if (!('merge_group' in triggers(request))) say(`${REQUEST.workflow} does not run on merge_group`);
    // It runs the queued commit's own copy: it must hold nothing.
    if (JSON.stringify(request.permissions) !== '{}') say(`${REQUEST.workflow} holds a permission`);
  }
  const doc = workflow(route.workflow);
  if (!doc) return [...problems, `"${context}": ${route.workflow} could not be read`];
  const on = triggers(doc);
  if ('merge_group' in on) say(`${route.workflow} runs on merge_group itself, so the queued commit's copy of it would run`);
  const listens = on.workflow_run;
  if (!listOf(listens?.workflows).includes(REQUEST.name)) say(`${route.workflow} does not listen for "${REQUEST.name}"`);
  if (!listOf(listens?.types).includes('requested')) say(`${route.workflow} does not start when the request starts`);
  const job = doc.jobs?.[route.job];
  if (!job) return [...problems, `"${context}": ${route.workflow} has no job ${route.job}`];
  const when = typeof job.if === 'string' ? job.if : '';
  for (const need of [
    "github.event_name == 'workflow_run'",
    "github.event.workflow_run.event == 'merge_group'",
    `github.event.workflow_run.path == '${REQUEST.workflow}'`,
    'github.event.workflow_run.head_repository.full_name == github.repository',
    "startsWith(github.event.workflow_run.head_branch, 'gh-readonly-queue/main/')",
  ]) {
    if (!when.includes(need)) say(`${route.job} does not require ${need}`);
  }
  const steps = Array.isArray(job.steps) ? job.steps : [];
  if (!steps.some((s) => typeof s?.run === 'string' && s.run.includes(route.script))) say(`${route.job} does not run ${route.script}`);
  for (const s of steps) {
    if (typeof s?.uses === 'string' && s.uses.startsWith('actions/checkout@') && s.with?.ref !== DEFAULT_BRANCH_REF) {
      say(`${route.job} checks out something other than the default branch`);
    }
  }
  const source = text(route.script);
  if (typeof source !== 'string') return [...problems, `"${context}": ${route.script} could not be read`];
  if (route.names?.literal) {
    if (!source.includes(JSON.stringify(context)) && !source.includes(`'${context}'`)) say(`${route.script} does not name it`);
  } else if (route.names?.constant) {
    const from = text(route.names.from);
    if (typeof from !== 'string' || constantValue(from, route.names.constant) !== context) say(`${route.names.from} ${route.names.constant} is not its name`);
    if (!source.includes(route.names.constant)) say(`${route.script} does not write ${route.names.constant}`);
  } else say('its route does not say where the name comes from');
  return problems;
}

/**
 * Every way a required check would fail to answer on a merge group, as text;
 * empty when all of them answer.
 *   required  REQUIRED_CHECKS of apply-main-ruleset.mjs
 *   routes    MERGE_GROUP_ROUTES
 *   workflow  (path) -> the parsed workflow, or null
 *   text      (path) -> a file's text, or null
 */
export function mergeGroupCoverage({ required, routes = MERGE_GROUP_ROUTES, workflow, text }) {
  const problems = [];
  const contexts = required.map((c) => c.context);
  for (const context of contexts) {
    const route = routes[context];
    if (!route) problems.push(`"${context}": required by the ruleset, with no merge-group route declared in scripts/ci/merge-group-required-checks.mjs`);
    else if (route.route === 'job') problems.push(...jobRoute(context, route, { workflow }));
    else if (route.route === 'reporter') problems.push(...reporterRoute(context, route, { workflow, text }));
    else problems.push(`"${context}": unknown route ${String(route.route)}`);
  }
  for (const context of Object.keys(routes)) {
    if (!contexts.includes(context)) problems.push(`"${context}": has a merge-group route but is not required by the ruleset; remove the route or require the check`);
  }
  return problems;
}
