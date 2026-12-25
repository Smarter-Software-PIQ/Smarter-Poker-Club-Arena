#!/usr/bin/env node
/**
 * Every job of a production verification run records its conclusion for the exact revision it verified.
 *
 * Runs as the last job of post-deploy-e2e.yml (`!cancelled()`), after every lane and scoped proof. It reads this
 * run attempt's own job list from the GitHub API (job token, actions: read) and writes one ledger row per completed
 * job through public.fn_ca_record_production_check_outcomes, in ONE call, with the identity the workflow already uses
 * for its database checks (DATABASE_URL, the postgres role). The daily digest reads only that ledger
 * (fn_sp_digest_failed_production_checks, migration 20261217154650).
 *
 * No retry and no loop (CLAUDE.md 10.12): a read or write that fails exits non-zero, so the step is red and the run
 * says so; "could not record" is never reported as recorded (CLAUDE.md 10.86). The writer is idempotent on the job
 * id, so a re-run of this job never writes a job twice.
 *
 * Env: GITHUB_REPOSITORY, RUN_ID, RUN_ATTEMPT, GH_TOKEN, DATABASE_URL, SELF_JOB_NAME, WORKFLOW_FILE and the revision
 * candidates CLIENT_SHA, ENGINE_SHA, PUBLISHER_SHA, WORKFLOW_SHA (the first full SHA wins, in that order).
 */
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const SHA = /^[0-9a-f]{40}$/;

/** The exact revision this run verified, and where it came from. */
export function pickRevision(env) {
  for (const [key, source] of [
    ['CLIENT_SHA', 'client'],
    ['ENGINE_SHA', 'engine'],
    ['PUBLISHER_SHA', 'publisher'],
    ['WORKFLOW_SHA', 'workflow'],
  ]) {
    const v = String(env[key] ?? '')
      .trim()
      .toLowerCase();
    if (SHA.test(v)) return { revision: v, source };
  }
  return null;
}

/** The jobs to record: completed, not skipped, not this recorder itself. */
export function jobsToRecord(jobs, selfName) {
  return (jobs ?? [])
    .filter(
      (j) =>
        j &&
        j.status === 'completed' &&
        j.conclusion &&
        j.conclusion !== 'skipped' &&
        j.name !== selfName
    )
    .map((j) => ({
      id: j.id,
      name: String(j.name).slice(0, 300),
      conclusion: j.conclusion,
      html_url: j.html_url,
      completed_at: j.completed_at,
    }));
}

async function readJobs({ repo, runId, attempt, token }) {
  const out = [];
  for (let page = 1; page <= 10; page++) {
    const res = await fetch(
      `https://api.github.com/repos/${repo}/actions/runs/${runId}/attempts/${attempt}/jobs?per_page=100&page=${page}`,
      {
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${token}`,
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'club-arena-production-check-recorder',
        },
      }
    );
    if (!res.ok)
      throw new Error(
        `GitHub answered ${res.status} for the jobs of run ${runId} attempt ${attempt}`
      );
    const body = await res.json();
    if (!Array.isArray(body?.jobs)) throw new Error('GitHub returned no jobs array');
    out.push(...body.jobs);
    if (body.jobs.length < 100) return out;
  }
  throw new Error('more than 1000 jobs in one attempt');
}

async function main(env) {
  const need = [
    'GITHUB_REPOSITORY',
    'RUN_ID',
    'RUN_ATTEMPT',
    'GH_TOKEN',
    'DATABASE_URL',
    'SELF_JOB_NAME',
    'WORKFLOW_FILE',
  ];
  const missing = need.filter((k) => !env[k]);
  if (missing.length) throw new Error(`missing ${missing.join(', ')}`);
  const rev = pickRevision(env);
  if (!rev)
    throw new Error('no full revision among CLIENT_SHA, ENGINE_SHA, PUBLISHER_SHA, WORKFLOW_SHA');
  const jobs = jobsToRecord(
    await readJobs({
      repo: env.GITHUB_REPOSITORY,
      runId: env.RUN_ID,
      attempt: env.RUN_ATTEMPT,
      token: env.GH_TOKEN,
    }),
    env.SELF_JOB_NAME
  );
  if (jobs.length === 0) {
    console.log('No completed job to record in this attempt (every lane skipped).');
    return 0;
  }
  let Client;
  try {
    ({ Client } = createRequire(process.cwd() + '/')('pg'));
  } catch {
    ({ Client } = createRequire(import.meta.url)('pg'));
  }
  const db = new Client({ connectionString: env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
  await db.connect();
  try {
    await db.query("SET statement_timeout = '20s'");
    const { rows } = await db.query(
      'SELECT public.fn_ca_record_production_check_outcomes($1::bigint, $2::integer, $3, $4, $5, $6::jsonb) AS n',
      [
        env.RUN_ID,
        env.RUN_ATTEMPT,
        env.WORKFLOW_FILE,
        rev.revision,
        rev.source,
        JSON.stringify(jobs),
      ]
    );
    const failed = jobs.filter((j) => j.conclusion === 'failure').length;
    console.log(
      `Recorded ${rows[0].n} of ${jobs.length} job outcome(s) for ${rev.source} revision ${rev.revision} (${failed} failed).`
    );
  } finally {
    await db.end();
  }
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.env).then(
    (code) => {
      process.exitCode = code;
    },
    (err) => {
      console.error(
        `::error::Production check outcomes were not recorded: ${err instanceof Error ? err.message : err}`
      );
      process.exitCode = 1;
    }
  );
}
