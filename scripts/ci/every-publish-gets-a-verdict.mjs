#!/usr/bin/env node
/**
 * EVERY PUBLISHED CLIENT GETS A COMPLETE VERDICT (2026-12-17).
 *
 * Post-Deploy E2E's client lane holds one production lock with
 * cancel-in-progress false, so GitHub keeps one running and ONE pending client
 * job and replaces the pending one when a newer run arrives. On 2026-12-17
 * runs 50031213162 and 50044557336 (a8fc6e79) lost their queued client lanes
 * that way after waiting up to 82 minutes behind run 50031564626 (3 h 7 min),
 * and both runs concluded `cancelled`. record-post-deploy-verdict.mjs files a
 * replaced lane as "the run that replaced it carries the verdict", and
 * check-main-is-green steps over cancelled runs, so nothing ever checked that
 * a later verdict really covered those publishes. If the replacing runs were
 * replaced in turn, a release could go unverified with every signal quiet.
 *
 * This reader makes the supersession explicit. The publisher only moves
 * production forward (it refuses to publish a bundle older than the one
 * deployed), so a client lane that STARTED reading production after a publish
 * landed tested that publish or a descendant of it. For each publish whose
 * publish-to-origin job succeeded, it names the first complete client verdict
 * (the lane ran and ended success or failure) that started after the publish
 * landed: the publish's own run, or the newer run that superseded it. A publish
 * with no such verdict after GRACE_HOURS is overdue and fails the audit job;
 * an unreadable answer exits 3 (CLAUDE.md 10.86), never 0.
 *
 *   node scripts/ci/every-publish-gets-a-verdict.mjs owner/repo [windowHours] [graceHours]   (gh authenticated)
 */
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { publisherJobKey } from './publisher-job-identity.mjs';

const execute = promisify(execFile);

export const CLIENT_LANE = 'Client browser verification';
export const TESTED_FROM_STEP = 'Confirm production is serving, and record what we are testing';
const COMPLETE = new Set(['success', 'failure']);

/** The moment a publisher run's origin job landed, or null when it published nothing. */
export function publishedAt(jobs) {
  if (!Array.isArray(jobs)) throw new Error('publisher jobs are unreadable');
  const origin = jobs.filter((j) => publisherJobKey(j?.name) === 'publish-to-origin' || j?.name === 'publish-to-origin');
  if (origin.length > 1) throw new Error(`a publisher run has ${origin.length} publish-to-origin jobs`);
  const [job] = origin;
  if (!job || job.conclusion !== 'success' || !(job.steps ?? []).length || !job.completed_at) return null;
  return job.completed_at;
}

/**
 * When a Post-Deploy E2E run's client lane began reading production, if it
 * reached a complete verdict; otherwise null (replaced, skipped, cancelled,
 * timed out before a verdict, or still running).
 */
export function clientVerdict(jobs) {
  if (!Array.isArray(jobs)) throw new Error('post-deploy jobs are unreadable');
  const lane = jobs.find((j) => j?.name === CLIENT_LANE);
  if (!lane || lane.status !== 'completed' || !COMPLETE.has(lane.conclusion)) return null;
  const read = (lane.steps ?? []).find((s) => s?.name === TESTED_FROM_STEP);
  if (!read || read.conclusion !== 'success' || !read.started_at) return null;
  return { conclusion: lane.conclusion, testedFrom: read.started_at };
}

/**
 * publishes: [{ runId, sha, publishedAt }]; verdicts: [{ runId, conclusion, testedFrom }].
 * Returns each publish with the verdict that covers it, or its overdue/pending state.
 */
export function coverage(publishes, verdicts, nowMs, graceMs) {
  const ordered = [...verdicts].sort((a, b) => Date.parse(a.testedFrom) - Date.parse(b.testedFrom));
  return publishes.map((p) => {
    const at = Date.parse(p.publishedAt);
    if (!Number.isFinite(at)) throw new Error(`publish ${p.runId} has no readable time`);
    const by = ordered.find((v) => Date.parse(v.testedFrom) >= at);
    if (by) return { ...p, state: 'covered', by };
    return { ...p, state: nowMs - at > graceMs ? 'overdue' : 'pending' };
  });
}

/** One answer per item, in order, READS at a time; the first refusal refuses the whole read. */
export const READS = 8;
export async function readAll(items, read, width = READS) {
  const out = new Array(items.length);
  let next = 0;
  const lane = async () => {
    while (next < items.length) {
      const i = next;
      next += 1;
      out[i] = await read(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, lane));
  return out;
}

async function main([repo, windowArg = '30', graceArg = '6']) {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo ?? '')) throw new Error('usage: every-publish-gets-a-verdict.mjs owner/repo [windowHours] [graceHours]');
  // Read through gh so its configured authentication stays inside gh (as
  // read-publisher-jobs.mjs does). Any non-zero answer is a refusal, not empty.
  const api = async (path) => {
    try {
      const { stdout } = await execute('gh', ['api', '--method', 'GET', `repos/${repo}/${path}`], { timeout: 60000, maxBuffer: 32 * 1024 * 1024 });
      return JSON.parse(stdout);
    } catch {
      throw new Error(`${path.split('?')[0]} could not be read`);
    }
  };
  const runs = async (file, since) => {
    const out = [];
    for (let page = 1; page <= 10; page += 1) {
      const body = await api(`actions/workflows/${file}/runs?created=${encodeURIComponent(`>=${since}`)}&per_page=100&page=${page}`);
      if (!Array.isArray(body?.workflow_runs)) throw new Error(`${file} runs are unreadable`);
      out.push(...body.workflow_runs);
      if (body.workflow_runs.length < 100) return out;
    }
    throw new Error(`${file} has more runs than this reader pages through`);
  };
  const jobsOf = async (id) => {
    const body = await api(`actions/runs/${id}/jobs?per_page=100`);
    if (!Array.isArray(body?.jobs)) throw new Error(`jobs of run ${id} are unreadable`);
    return body.jobs;
  };

  const now = Date.now();
  const since = new Date(now - Number(windowArg) * 3600e3).toISOString();
  // 486 runs in 30 hours on 2026-12-28, read one after another at about 1.1 s each, took 8 to 9.5 minutes of the job's
  // 10 and were cancelled in 6 of the 12 audits before it, which is an alarm nobody can act on.
  const finished = async (file) => (await runs(file, since)).filter((r) => r.head_branch === 'main' && r.status === 'completed');
  const publishes = (
    await readAll(await finished('publish-club-arena.yml'), async (run) => ({ runId: run.id, sha: run.head_sha, publishedAt: publishedAt(await jobsOf(run.id)) }))
  ).filter((p) => p.publishedAt);
  const verdicts = (
    await readAll(await finished('post-deploy-e2e.yml'), async (run) => {
      const v = clientVerdict(await jobsOf(run.id));
      return v && { runId: run.id, ...v };
    })
  ).filter(Boolean);
  const result = coverage(publishes, verdicts, now, Number(graceArg) * 3600e3);
  const lines = ['### Every published client gets a complete verdict', '', '| Publisher run | SHA | Published | Verdict |', '| --- | --- | --- | --- |'];
  for (const p of result) {
    const v = p.state === 'covered'
      ? `${p.by.conclusion} in run ${p.by.runId} (read production ${p.by.testedFrom})`
      : p.state.toUpperCase();
    lines.push(`| ${p.runId} | \`${String(p.sha).slice(0, 10)}\` | ${p.publishedAt} | ${v} |`);
  }
  console.log(lines.join('\n'));
  const overdue = result.filter((p) => p.state === 'overdue');
  for (const p of overdue)
    console.log(`::error::Published client ${p.sha} (publisher run ${p.runId}, ${p.publishedAt}) has no complete client verdict after ${graceArg} h, from its own run or a newer one.`);
  return overdue.length ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => { process.exitCode = code; },
    (error) => { console.error(`COULD NOT TELL: ${error.message}`); process.exitCode = 3; }
  );
}
