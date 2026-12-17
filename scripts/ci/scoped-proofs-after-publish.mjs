#!/usr/bin/env node
/**
 * SCOPED PROOFS AFTER EVERY CLIENT PUBLISH (2026-12-17).
 *
 * The full Post-Deploy E2E suite takes about an hour and queues behind its own
 * production lock, while the two scoped proofs (Scoped Cashier UI Proof and the
 * published hero celebration proof in post-deploy-e2e.yml) finish in minutes.
 * Until now only a person started them. scoped-proofs-after-publish.yml calls
 * `decide` once per completed publisher run and sends each scoped proof ONE
 * dispatch for the exact published SHA. No retry, no watcher: a refused send
 * fails that run, and a failing proof fails its own run on main; both are read
 * by check-main-is-green (production-integrity-audit.yml).
 *
 * decide(jobsPayload, headSha, servedShas) -> { dispatch, sha, reason }
 *   dispatch=true only when the publisher run's one publish-to-origin job ran
 *   and succeeded AND both public build-info endpoints serve headSha now.
 *   Anything else is a named stand-down (nothing published by this run, or a
 *   newer publish is already serving and its own run sends the proofs).
 *   An unreadable input throws: it is never read as "nothing to do".
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { publisherJobKey } from './publisher-job-identity.mjs';
import { readBuildInfoSha } from './production-e2e-provenance.mjs';

const SHA = /^[0-9a-f]{40}$/;

/** The scoped proofs and the exact body each one admits. */
export function proofDispatches(sha) {
  if (!SHA.test(sha ?? ''))
    throw new Error('A scoped proof dispatch needs one full lowercase SHA.');
  return [
    // post-deploy-e2e.yml hero-celebration-proof: requires client_sha on protected main.
    { event_type: 'run-hero-celebration-proof', client_payload: { client_sha: sha } },
    // post-deploy-e2e.yml desktop-table-layout-proof: the live desktop table at
    // every dealing seat count and common desktop size; same exact client_sha.
    { event_type: 'run-desktop-table-layout-proof', client_payload: { client_sha: sha } },
    // cashier-ui-proof.yml: admitDispatch accepts only an empty payload; it pins
    // the published client itself before and after its cases.
    { event_type: 'verify-cashier-ui', client_payload: {} },
  ];
}

export function decide(jobsPayload, headSha, servedShas) {
  if (!SHA.test(headSha ?? '')) throw new Error('The publisher run has no full head SHA.');
  if (!Array.isArray(jobsPayload?.jobs))
    throw new Error('The publisher jobs response is malformed.');
  if (
    !Array.isArray(servedShas) ||
    servedShas.length !== 2 ||
    !servedShas.every((s) => SHA.test(s ?? ''))
  )
    throw new Error('Both build-info endpoints must each name one full SHA.');
  const origin = jobsPayload.jobs.filter(
    (job) => publisherJobKey(job?.name) === 'publish-to-origin' || job?.name === 'publish-to-origin'
  );
  if (origin.length === 0)
    return { dispatch: false, sha: headSha, reason: 'this publisher run reached no origin job' };
  if (origin.length !== 1)
    throw new Error(`Expected one publish-to-origin job, found ${origin.length}.`);
  const [job] = origin;
  if (job.status !== 'completed' || job.conclusion !== 'success' || (job.steps ?? []).length === 0)
    return {
      dispatch: false,
      sha: headSha,
      reason: `publish-to-origin ended ${job.conclusion ?? job.status}`,
    };
  if (servedShas.some((s) => s !== headSha))
    return {
      dispatch: false,
      sha: headSha,
      reason: `production now serves ${servedShas.join(' / ')}; that publish's own run sends its proofs`,
    };
  return { dispatch: true, sha: headSha, reason: 'published and serving at both endpoints' };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // node scoped-proofs-after-publish.mjs <jobs.json> <head_sha> <static-build-info> <public-build-info>
  const [jobsFile, headSha, staticFile, publicFile] = process.argv.slice(2);
  const served = [staticFile, publicFile].map((f) => readBuildInfoSha(readFileSync(f, 'utf8')));
  const verdict = decide(JSON.parse(readFileSync(jobsFile, 'utf8')), headSha, served);
  console.log(JSON.stringify(verdict));
}
