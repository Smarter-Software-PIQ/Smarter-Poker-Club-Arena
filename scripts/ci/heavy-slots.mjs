#!/usr/bin/env node
/**
 * IN A BURST, PULL REQUEST SHARDS LEAVE MACHINES FOR PUBLISHING (2026-12-30).
 *
 * GitHub gives the organisation about 178 machines and serves them first come, first served. At 6:36 PM Chicago
 * 175 were busy, 550 jobs waited, and four client publications had waited 30 to 45 minutes behind pull request
 * shards. A publication asks for a machine four times in a row, so it pays the queue four times.
 *
 * When the machines are all taken, the heavy shards of a run take numbered slots, 140 for all runs together. A
 * slot is a concurrency group with `queue: max`: the next shard waits its turn, in order, and holds no machine.
 * About 38 machines stay for the publisher, the engine release and the small checks.
 *
 * WHEN IS IT A BURST? When this very job waited two minutes for its machine. Then, and only then, are slots given:
 * with free machines a slot could only make a shard wait beside an idle one. Replayed on December 30: an ordinary
 * day is unchanged; at twice its arrivals the median publication falls from 28 to 13 minutes, the median pull
 * request stays at 23, and the slowest tenth of pull requests go from 40 to 66.
 *
 * No answer is no slot, and a shard without a slot waits for nobody. This decides when a shard starts, never
 * whether it runs: a waiting shard whose run is cancelled is cancelled, and the required checks read that as red.
 *
 *   node scripts/ci/heavy-slots.mjs    job "What changed": writes the output `heavy_slots`, or nothing
 *
 * Law: tests/a-burst-leaves-machines-for-publishing.law.test.ts
 */
import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const SLOTS = 140;
export const BURST_SECONDS = 120;
/** The heavy matrices of ci.yml and their most shards. The law holds this against the workflow. */
export const HEAVY = {
  server_shards: 14,
  unit_shards: 8,
  accounting_postgres: 10,
  'css-beats-components': 11,
  'css-beats-e2e': 5,
  server_repository_readers: 5,
  'diamond-playfield-e2e': 3,
};
/** Runs step this far round the ring, so neighbours in time overlap little. */
const STEP = 37;

/** `{ job: [null, slot of shard 1, slot of shard 2, ...] }`, or null when no slot is due. */
export function heavySlots({ pushedAt, now, runNumber }) {
  const waited = (now - Date.parse(pushedAt)) / 1000;
  if (!Number.isFinite(waited) || waited < BURST_SECONDS || !Number.isSafeInteger(runNumber))
    return null;
  let next = runNumber * STEP;
  return Object.fromEntries(
    Object.entries(HEAVY).map(([job, shards]) => [
      job,
      [null, ...Array.from({ length: shards }, () => 1 + (next++ % SLOTS))],
    ])
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { PUSHED_AT, GITHUB_RUN_NUMBER, GITHUB_OUTPUT } = process.env;
  const now = Date.now();
  const slots = heavySlots({ pushedAt: PUSHED_AT, now, runNumber: Number(GITHUB_RUN_NUMBER) });
  const waited = Math.round((now - Date.parse(PUSHED_AT)) / 1000);
  console.log(
    slots
      ? `This job waited ${waited} s for a machine: the heavy shards take turns in ${SLOTS} slots.`
      : `No slots: this job started ${waited} s after the push.`
  );
  if (slots && GITHUB_OUTPUT)
    appendFileSync(GITHUB_OUTPUT, `heavy_slots=${JSON.stringify(slots)}\n`);
}
