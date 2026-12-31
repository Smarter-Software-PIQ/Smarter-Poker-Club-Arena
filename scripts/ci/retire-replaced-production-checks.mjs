#!/usr/bin/env node
/**
 * A WAITING PRODUCTION CHECK ENDS WHEN A NEWER RELEASE'S CHECK IS WAITING BEHIND IT (2026-12-30).
 *
 * Post-Deploy E2E runs one at a time, oldest first, because its browsers share test accounts. Every
 * publisher run adds one, including the runs that published nothing. At 5:17 PM Chicago 24 were waiting.
 * Each one whose release had already been replaced took a machine, found that out and cancelled itself, two
 * to three minutes apiece, so the check of the release players were on waited behind an hour of runs that
 * tested nothing: 20:58 to 22:17 UTC for run 52838625397, which then stood down itself.
 *
 * A run now asks once, as the last thing it does, and ends the waiting ones that have nothing to say:
 *
 *   published nothing  a push GitHub replaced before it had one job;
 *   replaced           a newer waiting check belongs to a publisher that proved its release on the origin.
 *                      Production only moves forward, so that check tests this release or a descendant of
 *                      it: the same rule by which every-publish-gets-a-verdict.mjs counts a release covered.
 *   overtaken          (hero and desktop table proofs) players are already on a protected descendant of the
 *                      client it was asked to prove, and a newer proof of the same kind is waiting. It is
 *                      the condition on which that proof stands itself down.
 *
 * What it never ends: a run that has started, itself, an engine certificate, a request a person made, the
 * newest proven check, a check whose publisher failed, was cut off half way or undid a release, a check of
 * the other queue, and anything it cannot read. A run only waits in the queue this run holds, so none of
 * them can start while this one is asking. Any doubt keeps the check.
 *
 * It starts nothing and certifies nothing, and it has no timer: the run that holds the queue asks once, before it lets go.
 *
 *   node scripts/ci/retire-replaced-production-checks.mjs      (gh, with actions: write)
 */
import { execFile } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { readAll } from './every-publish-gets-a-verdict.mjs';
import { publisherJobKey } from './publisher-job-identity.mjs';

const WORKFLOW = 'post-deploy-e2e.yml';
const PUBLISHER = '.github/workflows/publish-club-arena.yml';
/** run-name in post-deploy-e2e.yml. A run without one of these endings is never ended here. */
const PUBLICATION = /^Post-Deploy E2E [0-9a-f]{40} publisher ([1-9][0-9]{0,19})$/;
const SCOPED =
  /^Post-Deploy E2E [0-9a-f]{40} (run-hero-celebration-proof|run-desktop-table-layout-proof) ([0-9a-f]{40})$/;
const SHA = /^[0-9a-f]{40}$/;

/** What a waiting run is the check of, read from its own title; null when it is not ours to end. */
export function checkOf(run) {
  const title = String(run?.display_title ?? '');
  const publication = run?.event === 'workflow_run' && PUBLICATION.exec(title);
  if (publication) return { queue: 'browser', publisher: publication[1] };
  const scoped = run?.event === 'repository_dispatch' && SCOPED.exec(title);
  if (scoped) return { queue: 'scoped', kind: scoped[1], client: scoped[2] };
  return null;
}

const step = (job, name) =>
  (job?.steps ?? []).filter(
    (s) => s.name === name && s.status === 'completed' && s.conclusion === 'success'
  ).length === 1;

/**
 * 'proven'   it moved players to its bundle, or proved they keep the one they have: its check runs in full
 * 'nothing'  a push GitHub ended before one job
 * 'released' it succeeded, whatever it did: a newer proven check speaks for it
 * 'keep'     everything else
 */
export function publisherOutcome(run, payload, repository) {
  if (
    run?.path !== PUBLISHER ||
    run.head_branch !== 'main' ||
    run.event !== 'push' ||
    run.repository?.full_name !== repository ||
    run.head_repository?.full_name !== repository ||
    run.status !== 'completed' ||
    !Array.isArray(payload?.jobs) ||
    payload.total_count !== payload.jobs.length
  )
    return 'keep';
  if (run.conclusion === 'cancelled')
    return run.run_attempt === 1 && payload.total_count === 0 ? 'nothing' : 'keep';
  if (run.conclusion !== 'success') return 'keep';
  const one = (key) => {
    const found = payload.jobs.filter((job) => publisherJobKey(job.name) === key);
    return found.length === 1 && found[0].conclusion === 'success' ? found[0] : null;
  };
  const proven =
    step(one('publish-to-origin'), 'Verify the origin serves this bundle') ||
    step(one('retain-runtime'), 'Record qualified retained runtime');
  return proven ? 'proven' : 'released';
}

/**
 * The waiting runs to end, with the reason for each.
 *   waiting              runs of this workflow that wait for a queue
 *   self                 this run's id
 *   queue                the queue this run holds, from its own concurrency group: 'browser' or 'scoped'
 *   outcome(publisher)   publisherOutcome of a publisher run id
 *   served()             the client both addresses serve, or null
 *   forward(from, to)    is `to` a strict descendant of `from` on main
 */
export async function replacedChecks({ waiting, self, queue, outcome, served, forward }) {
  if (!['browser', 'scoped'].includes(queue)) return [];
  const runs = waiting
    .filter(
      (run) =>
        run.status === 'pending' && run.head_branch === 'main' && String(run.id) !== String(self)
    )
    .map((run) => ({ run, check: checkOf(run), at: Date.parse(run.created_at) }))
    .filter(({ check, at }) => check?.queue === queue && Number.isFinite(at))
    .sort((a, b) => b.at - a.at || b.run.id - a.run.id);
  const ended = [];
  if (queue === 'browser') {
    let newer = null;
    const outcomes = await readAll(runs, ({ check }) =>
      outcome(check.publisher).catch(() => 'keep')
    );
    for (const [i, { run }] of runs.entries()) {
      const did = outcomes[i];
      if (did === 'nothing') ended.push({ id: run.id, why: 'its publisher never had a job' });
      else if (newer && did !== 'keep')
        ended.push({ id: run.id, why: `check ${newer} of a newer proven release is waiting` });
      else if (did === 'proven') newer = run.id;
    }
    return ended;
  }
  const live = await served().catch(() => null);
  if (!SHA.test(live ?? '')) return [];
  const newest = new Map();
  for (const { run, check } of runs) {
    const newer = newest.get(check.kind);
    if (!newer) {
      newest.set(check.kind, { id: run.id, client: check.client });
      continue;
    }
    const ahead = async (to) => (await forward(check.client, to).catch(() => false)) === true;
    if (
      check.client !== live &&
      (await ahead(live)) &&
      (newer.client === live || (await ahead(newer.client)))
    )
      ended.push({ id: run.id, why: `players are on ${live} and proof ${newer.id} is waiting` });
  }
  return ended;
}

async function main() {
  const repo = process.env.GITHUB_REPOSITORY;
  const api = async (path, ...more) => {
    const { stdout } = await promisify(execFile)('gh', ['api', `repos/${repo}/${path}`, ...more], {
      timeout: 20_000,
      maxBuffer: 32_000_000,
    });
    return JSON.parse(stdout || '{}');
  };
  const outcome = async (id) =>
    publisherOutcome(
      await api(`actions/runs/${id}`),
      await api(`actions/runs/${id}/jobs?filter=all&per_page=100`),
      repo
    );
  const served = async () => {
    const bodies = await Promise.all(
      ['https://ca-static.smarter.poker', 'https://smarter.poker/hub/club-arena'].map(
        async (base) => {
          const answer = await fetch(
            `${base}/build-info.json?retire=${process.env.GITHUB_RUN_ID}`,
            {
              headers: { 'Cache-Control': 'no-cache' },
              signal: AbortSignal.timeout(15_000),
            }
          );
          if (!answer.ok) throw new Error(`build-info answered ${answer.status}`);
          return (await answer.json()).ca_sha;
        }
      )
    );
    return bodies[0] === bodies[1] ? bodies[0] : null;
  };
  const forward = async (from, to) => {
    const { status, behind_by: behind } = await api(`compare/${from}...${to}?per_page=1`);
    return status === 'ahead' && behind === 0;
  };
  const listed = await api(
    `actions/workflows/${WORKFLOW}/runs?status=pending&branch=main&per_page=100`
  );
  const ended = await replacedChecks({
    waiting: listed.workflow_runs,
    self: process.env.GITHUB_RUN_ID,
    queue: process.env.QUEUE,
    outcome,
    served,
    forward,
  });
  const say = (line) => {
    console.log(line);
    if (process.env.GITHUB_STEP_SUMMARY)
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line}\n\n`);
  };
  say(
    `${listed.workflow_runs.length} checks were waiting; ${ended.length} have nothing left to say.`
  );
  // Newest last: whatever is cut short, the check that carries the others is still waiting.
  for (const { id, why } of ended.reverse()) {
    if (process.env.DRY_RUN === 'true') say(`Would end ${id}: ${why}.`);
    else {
      try {
        await api(`actions/runs/${id}/cancel`, '-X', 'POST');
        say(`Ended ${id}: ${why}.`);
      } catch (error) {
        console.log(
          `::warning::Check ${id} stays in the queue: ${String(error.message).slice(0, 200)}`
        );
      }
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  main().catch((error) => {
    // The queue is only slower without this. It never decides whether a release was checked.
    console.log(`::warning::No waiting check was ended: ${String(error.message).slice(0, 300)}`);
  });
