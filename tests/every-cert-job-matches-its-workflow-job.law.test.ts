/**
 * LAW: EVERY CERT_JOB VALUE IN A CERTIFICATION WORKFLOW MATCHES AN ACTUAL JOB
 * IN THAT SAME WORKFLOW (2027-01-01).
 *
 * Root cause (2027-01-01 #15662 / #15723 concurrent merge collision):
 * #15662 changed `CERT_JOB` in `.github/workflows/club-pages-after-publish.yml`
 * to match `jobs.pages.name`, while #15723 merged one minute later removing
 * `jobs.pages.name` so GitHub reported the job as `pages`. That broke `main`
 * and blocked 8 open PRs until #15740 restored `CERT_JOB: pages`.
 *
 * This law parses every workflow in `.github/workflows/` and verifies that
 * every `CERT_JOB` env entry matches a job's effective GitHub Actions name
 * (`job.name || jobId`) in that same file.
 *
 * Registry: docs/laws.d/tests-every-cert-job-matches-its-workflow-job.md
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const ROOT = resolve(__dirname, '..');
const WORKFLOWS_DIR = join(ROOT, '.github', 'workflows');

function collectCertJobReferences(doc: unknown): Array<{ where: string; value: string }> {
  const refs: Array<{ where: string; value: string }> = [];
  if (!doc || typeof doc !== 'object') return refs;
  const root = doc as Record<string, unknown>;

  const pushEnv = (env: unknown, where: string) => {
    if (!env || typeof env !== 'object') return;
    const raw = (env as Record<string, unknown>).CERT_JOB;
    if (typeof raw === 'string' && raw.trim() && !raw.includes('${{')) {
      refs.push({ where, value: raw.trim() });
    }
  };

  pushEnv(root.env, 'workflow.env');
  const jobs = root.jobs;
  if (jobs && typeof jobs === 'object') {
    for (const [jobId, job] of Object.entries(jobs as Record<string, unknown>)) {
      if (!job || typeof job !== 'object') continue;
      const jobObj = job as Record<string, unknown>;
      pushEnv(jobObj.env, `jobs.${jobId}.env`);
      if (Array.isArray(jobObj.steps)) {
        jobObj.steps.forEach((step, idx) => {
          if (step && typeof step === 'object') {
            pushEnv((step as Record<string, unknown>).env, `jobs.${jobId}.steps[${idx}].env`);
          }
        });
      }
    }
  }
  return refs;
}

function effectiveJobNames(doc: unknown): Set<string> {
  const names = new Set<string>();
  if (!doc || typeof doc !== 'object') return names;
  const jobs = (doc as Record<string, unknown>).jobs;
  if (!jobs || typeof jobs !== 'object') return names;
  for (const [jobId, job] of Object.entries(jobs as Record<string, unknown>)) {
    const jobName =
      job && typeof job === 'object' && typeof (job as Record<string, unknown>).name === 'string'
        ? String((job as Record<string, unknown>).name).trim()
        : '';
    names.add(jobName || jobId);
  }
  return names;
}

export function findMismatchedCertJobs(yamlText: string): string[] {
  const doc = parse(yamlText);
  const jobNames = effectiveJobNames(doc);
  const mismatches: string[] = [];
  for (const ref of collectCertJobReferences(doc)) {
    if (!jobNames.has(ref.value)) {
      mismatches.push(
        `${ref.where}: CERT_JOB=${JSON.stringify(ref.value)} not in [${[...jobNames].join(', ')}]`
      );
    }
  }
  return mismatches;
}

describe('every CERT_JOB value matches an actual job in its workflow', () => {
  it('all .github/workflows/*.yml files setting CERT_JOB reference an existing job name or id', () => {
    const files = readdirSync(WORKFLOWS_DIR)
      .filter((f) => f.endsWith('.yml') || f.endsWith('.yaml'))
      .sort();
    let checked = 0;
    const failures: string[] = [];
    for (const file of files) {
      const text = readFileSync(join(WORKFLOWS_DIR, file), 'utf8');
      if (!text.includes('CERT_JOB')) continue;
      checked += 1;
      for (const mismatch of findMismatchedCertJobs(text)) {
        failures.push(`${file}: ${mismatch}`);
      }
    }
    expect(checked).toBeGreaterThanOrEqual(4);
    expect(failures).toEqual([]);
  });

  it('refuses a stale CERT_JOB whose target job name was removed (the #15662/#15723 collision)', () => {
    const brokenWorkflow = `
name: Example Cert
jobs:
  pages:
    runs-on: ubuntu-latest
    steps:
      - run: echo ok
  streak:
    runs-on: ubuntu-latest
    steps:
      - env:
          CERT_JOB: Open every club page on the published app
        run: echo check
`;
    const mismatches = findMismatchedCertJobs(brokenWorkflow);
    expect(mismatches).toHaveLength(1);
    expect(mismatches[0]).toContain('Open every club page on the published app');
  });
});
