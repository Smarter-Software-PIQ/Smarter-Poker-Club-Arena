#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readPublisherArtifactSha } from './production-e2e-provenance.mjs';
import { receiptArtifactId } from './client-runtime-retention.mjs';
import { retentionOvertaken } from './publisher-job-identity.mjs';
export function publicationMode(raw, run, trigger, repository) {
  const payload = JSON.parse(String(raw));
  if (!Array.isArray(payload.artifacts) || payload.total_count !== payload.artifacts.length)
    throw new Error('Complete exact publisher artifact metadata required.');
  const bundles = payload.artifacts.filter(
    (a) => typeof a.name === 'string' && a.name.startsWith('club-arena-dist-')
  );
  const retained = payload.artifacts.filter((a) => a.name === 'club-arena-retained-runtime');
  if (bundles.length === 1 && retained.length === 0) {
    readPublisherArtifactSha(raw, run, trigger, repository);
    return 'published';
  }
  if (retained.length === 1 && bundles.length === 0) {
    receiptArtifactId(payload, run, trigger, repository);
    return 'retained';
  }
  throw new Error('Exactly one published bundle or one retained runtime receipt required.');
}
// NOTHING WAS PUBLISHED, SO THERE IS NOTHING TO CERTIFY (2026-11-07).
// A successful publisher that decided no client publish was needed builds no
// bundle and writes no retained receipt, and publicationMode() rightly refuses
// it. Certifying Create Club against such a run turned this workflow red for
// every engine-only or documentation-only merge (27 of 30 runs on
// 2026-11-06/07, none tracked). post-deploy-e2e.yml already treats the same
// provider shape as a non-verdict (#9798); this is that test, on the jobs of
// the exact source run. Only this one shape stands down: any built bundle,
// unknown job, production caller that ran a step, or failure still certifies
// or refuses.
//
// A SERVER-ONLY RUN IS THE SECOND SHAPE (2026-12-22). The publisher also carries
// the private-record gateway's own components. Such a run succeeds while every
// client job is skipped, and this certificate went red after each of them
// (51009146294, 50994502778, 50987779069). It stands down only when every job
// that could put a client on production is present by name and never ran a step,
// and every job that did run is one of the gateway's own.
const CLIENT_WRITERS = [
  'client-publication',
  'production / publish-to-origin',
  'production / retain-runtime',
  'production / Publish the app bundle (Capgo OTA)',
  // Added to the publisher on 2026-12-25; unnamed here, it turned the next gateway run red (51900539240).
  'production / Put players back on the last good client',
];
const GATEWAY_JOB =
  /^(?:build-record-gateway|production \/ (?:publish-record-gateway|[a-z]+-record-gateway(?:-[a-z]+)?))$/;
function gatewayOnly(jobs) {
  const untouched = (j) => j.conclusion === 'skipped' && (j.steps ?? []).length === 0;
  const own = jobs.filter((j) => j.name !== 'publish-needed' && !CLIENT_WRITERS.includes(j.name));
  return (
    CLIENT_WRITERS.every((name) => jobs.some((j) => j.name === name && untouched(j))) &&
    jobs.some((j) => j.name === 'publish-needed' && j.conclusion === 'success') &&
    own.every((j) => GATEWAY_JOB.test(j.name) && (j.conclusion === 'success' || untouched(j))) &&
    own.some((j) => j.name.startsWith('production / ') && j.conclusion === 'success') &&
    jobs.every((j) => j.status === 'completed')
  );
}
export function nothingPublished(raw) {
  const payload = JSON.parse(String(raw));
  const jobs = payload.jobs;
  if (!Array.isArray(jobs) || jobs.length === 0 || payload.total_count !== jobs.length)
    return false;
  if (new Set(jobs.map((j) => j.name)).size !== jobs.length) return false;
  if (gatewayOnly(jobs)) return true;
  // The caller asks this only of a publisher run that ended in success.
  if (retentionOvertaken(jobs, 'success')) return true;
  const productionNeverStarted = (j) =>
    ['production', 'client-publication / production'].includes(j.name) &&
    ['cancelled', 'skipped'].includes(j.conclusion) &&
    (j.steps ?? []).length === 0;
  const admitted = [
    'publish-needed',
    'client-publication / admit',
    'client-publication / Validate The Selected Client Publication Source',
  ];
  const skipped = [
    'build-record-gateway',
    'client-publication / build-and-store',
    'client-publication / client-tests',
  ];
  return (
    jobs.some((j) => j.name === 'publish-needed' && j.conclusion === 'success') &&
    jobs.some(
      (j) => j.name === 'client-publication / build-and-store' && j.conclusion === 'skipped'
    ) &&
    jobs.every(
      (j) =>
        j.status === 'completed' &&
        ((admitted.includes(j.name) && j.conclusion === 'success') ||
          (skipped.includes(j.name) &&
            j.conclusion === 'skipped' &&
            (j.steps ?? []).length === 0) ||
          productionNeverStarted(j))
    )
  );
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv[2] === '--nothing-published') {
      console.log(nothingPublished(readFileSync(0, 'utf8')) ? 'none' : 'publication');
      process.exit(0);
    }
    console.log(publicationMode(readFileSync(0, 'utf8'), ...process.argv.slice(2)));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
