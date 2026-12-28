#!/usr/bin/env node
/**
 * Counts, in stored Horse decision records, every rule that ended a call, a raise or an all-in in a FOLD, and writes
 * docs/horse-later-rule-stored-trails.json. The order-of-prices law compares those counts with each later rule's verdict in
 * HorseStepOrder.ts, so a rule marked CANNOT that folds in play is caught by data (2026-12-28: omaha_own_bet_rules was).
 * Reads the route trail (`rt`), the game and the time only: no card, no result, no name.
 *   node scripts/ops/horse-later-rule-trails.mjs "<what these files are>" <records.jsonl[.gz]> ...
 * Input: one ca_horse_decision_records row a line (files already on disk; this script opens no database).
 */
import { createReadStream, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { createGunzip } from 'node:zlib';

export const OUT = fileURLToPath(
  new URL('../../docs/horse-later-rule-stored-trails.json', import.meta.url)
);

/** "rule:wager_rules.x:call>fold" and "step:x:call>fold" -> ["x", "call"]; anything that is not chips turned into a fold -> null. */
export function foldOf(entry) {
  const m = /^(?:rule|step):(?:wager_rules\.)?(.+):(call|raise|all_in|bet)>fold$/.exec(
    String(entry)
  );
  return m ? [m[1], m[2]] : null;
}

export async function countFolds(lines) {
  const seen = new Set();
  const folds = {};
  let from = null;
  let to = null;
  let decisions = 0;
  let withSteps = 0;
  for await (const line of lines) {
    if (!line.startsWith('{')) continue;
    const row = JSON.parse(line);
    if (seen.has(row.hand_id)) continue;
    seen.add(row.hand_id);
    if (from === null || row.played_at < from) from = row.played_at;
    if (to === null || row.played_at > to) to = row.played_at;
    for (const d of row.decisions ?? []) {
      decisions++;
      const trail = d.rt ?? [];
      if (trail.some((e) => String(e).startsWith('step:'))) withSteps++;
      for (const e of trail) {
        const f = foldOf(e);
        if (!f) continue;
        folds[f[0]] ??= {};
        folds[f[0]][f[1]] = (folds[f[0]][f[1]] ?? 0) + 1;
      }
    }
  }
  const sorted = Object.fromEntries(
    Object.keys(folds)
      .sort()
      .map((k) => [k, folds[k]])
  );
  return {
    from,
    to,
    hands: seen.size,
    decisions,
    decisionsWithNamedSteps: withSteps,
    folds: sorted,
  };
}

async function* linesOf(files) {
  for (const f of files) {
    const raw = createReadStream(f);
    yield* createInterface({ input: f.endsWith('.gz') ? raw.pipe(createGunzip()) : raw });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [what, ...files] = process.argv.slice(2);
  if (!what || files.length === 0) {
    console.error(
      'usage: horse-later-rule-trails.mjs "<what these files are>" <records.jsonl[.gz]> ...'
    );
    process.exit(64);
  }
  const counted = await countFolds(linesOf(files));
  writeFileSync(OUT, `${JSON.stringify({ what, ...counted }, null, 2)}\n`);
  console.log(
    `${counted.hands} hands, ${Object.keys(counted.folds).length} rules that folded -> ${OUT}`
  );
}
