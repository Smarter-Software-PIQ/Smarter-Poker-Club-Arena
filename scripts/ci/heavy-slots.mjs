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
 * day is unchanged; at twice its arrivals the median publication falls from 28 to 13 minutes.
 *
 * A SLOT IS A QUEUE OF ITS OWN (2026-12-31). A shard waits for the shards before it in its slot even while another
 * slot stands empty, so who shares a slot with whom decides the wait. That night the heavy shards of a burst waited
 * 9 minutes at the median and up to 81, and every other job 3. Two causes, both here:
 *   - a run reserved a place for all 56 heavy shards there are and used about 23, so reservations lay on top of each
 *     other while most places were empty. Now a run takes places for the shards it will start, side by side, and the
 *     next run starts STEP further on: 53 is 140 divided by the golden ratio squared, which keeps any few runs in a
 *     row furthest apart. Replayed on that night at three machine counts and three arrival rates, the slowest tenth of
 *     full runs falls from 67 to 57 minutes and publications wait as before.
 *   - a run of three heavy shards or fewer had to queue as well: a picture's one test machine waited 16 to 19 minutes
 *     behind other people's engine tests. It starts no crowd, so it takes no slot.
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
/** The next run starts this far round the ring. */
export const STEP = 53;
/** A run that starts no more heavy shards than this waits for nobody. */
export const FEW = 3;

/**
 * The heavy shards this run is about to start, from the answers "What changed" has just written. These are the `if`
 * lines of ci.yml said once more; the law holds one against the other. A wrong answer costs balance only: a shard
 * named here that never starts leaves a gap, and one that starts unnamed waits for nobody.
 */
export function dueShards(answers) {
  const { src, server, engine, listed_client_only, accounting, browser_tier, playfield } = answers;
  const list = (value, most) =>
    value ? JSON.parse(value) : Array.from({ length: most }, (_, i) => i + 1);
  const client = src === 'true';
  const wholeServer = server === 'true' && !(listed_client_only === 'true' && engine === 'false');
  const due = {
    server_shards: engine === 'true' || (engine !== 'false' && server === 'true'),
    unit_shards: client || answers.tests === 'true',
    accounting_postgres: wholeServer && accounting !== 'false',
    'css-beats-components': client,
    'css-beats-e2e': client && browser_tier !== 'simple',
    server_repository_readers:
      server === 'true' && engine === 'false' && listed_client_only !== 'true',
    'diamond-playfield-e2e': client && playfield !== 'false',
  };
  const chosen = {
    server_shards: answers.engine_shards,
    unit_shards: answers.unit_shards,
    accounting_postgres: answers.accounting_shards,
    'css-beats-components': answers.component_shards,
    server_repository_readers: answers.reader_shards,
  };
  return Object.fromEntries(
    Object.entries(HEAVY).map(([job, most]) => [job, due[job] ? list(chosen[job], most) : []])
  );
}

/** `{ job: [null, slot of shard 1, slot of shard 2, ...] }`, or null when no slot is due. */
export function heavySlots({ waited, runNumber, due }) {
  const shards = Object.values(due).reduce((sum, list) => sum + list.length, 0);
  if (!(waited >= BURST_SECONDS) || !Number.isSafeInteger(runNumber) || shards <= FEW) return null;
  let next = runNumber * STEP;
  return Object.fromEntries(
    Object.entries(due)
      .filter(([, list]) => list.length)
      .map(([job, list]) => {
        const slots = Array(Math.max(...list) + 1).fill(null);
        for (const shard of list) slots[shard] = 1 + (next++ % SLOTS);
        return [job, slots];
      })
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { PUSHED_AT, STARTED_AT, GITHUB_RUN_NUMBER, GITHUB_OUTPUT } = process.env;
  // When this job got its machine, not now: by this step it has read the change for a minute.
  const waited = Number(STARTED_AT) - Date.parse(PUSHED_AT) / 1000;
  // The later step has the last word, as in the outputs of the job.
  const answers = ['CHANGED', 'TIER', 'PLAN'].map((step) => JSON.parse(process.env[step] || '{}'));
  const due = dueShards(Object.assign({}, ...answers));
  const slots = heavySlots({ waited, runNumber: Number(GITHUB_RUN_NUMBER), due });
  console.log(
    slots
      ? `This job waited ${Math.round(waited)} s for a machine: the heavy shards take turns in ${SLOTS} slots.`
      : `No slots: this job started ${Math.round(waited)} s after the push, with ${Object.values(due).flat().length} heavy shards to start.`
  );
  if (slots && GITHUB_OUTPUT)
    appendFileSync(GITHUB_OUTPUT, `heavy_slots=${JSON.stringify(slots)}\n`);
}
