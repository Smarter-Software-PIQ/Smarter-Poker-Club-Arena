#!/usr/bin/env node
/**
 * THE EMERGENCY SWITCH FOR BORROWED HORSES, as a migration ready to merge.
 *
 *   node scripts/ops/club-horses-emergency.mjs off "why, in one line"
 *   node scripts/ops/club-horses-emergency.mjs on "why, in one line"
 *   ... events-off | events-on   the same for Sit & Gos and tournaments alone; cash tables keep their Horses
 *
 * off: every club but the certificate's own stops in the transaction that installs it. Each Horse finishes its hand and
 * takes its whole wallet to the bank that lent it. on: clubs may have Horses again, and none are turned on for anybody.
 * It writes one file and nothing else. When to use it, and the faster route: docs/ops/club-horses-emergency-off.md.
 */
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const MOVES = {
  off: ['stage', 'certification'],
  on: ['stage', 'every_club'],
  'events-off': ['events_stage', 'certification'],
  'events-on': ['events_stage', 'every_club'],
};
/** What each leaves behind, for whoever reads the file. */
const SAYS = {
  off: "Every club but the certificate's own is stopped in this transaction, and every chip goes home.",
  on: 'It turns Horses on for nobody: each owner does that himself.',
  'events-off':
    "In every club but the certificate's own, Horses leave each event that has not started, in this transaction. A started one is played to its end.",
  'events-on': 'It turns events on for nobody: each owner does that himself.',
};

/** The one statement, safe to send twice. */
export function statement(which, why) {
  const [column, stage] = MOVES[which] ?? [];
  const reason = String(why ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!stage || reason.length < 8)
    throw new Error('say off, on, events-off or events-on, and why in a few words');
  return `UPDATE smarter_private.club_horse_stage
   SET ${column} = '${stage}', moved_by = '${reason.replace(/'/g, "''")}', changed_at = now()
 WHERE ${column} IS DISTINCT FROM '${stage}';`;
}

export function migration(which, why) {
  const sql = statement(which, why);
  const [column, stage] = MOVES[which];
  return `-- Borrowed Horses ${which} in every club outside a union: ${String(why).replace(/\s+/g, ' ').trim()}
--
-- One row (20270102062114, 20270102073255). ${SAYS[which]}
-- @standalone-clubs: borrowed Horses exist only in a club outside a union.
-- @live-proof: (SELECT ${column} FROM smarter_private.club_horse_stage) = '${stage}'
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

${sql}

COMMIT;
`;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [which, why] = process.argv.slice(2);
  let text;
  try {
    text = migration(which, why);
  } catch (error) {
    console.error(
      `usage: club-horses-emergency.mjs off|on|events-off|events-on "why" (${error.message})`
    );
    process.exit(2);
  }
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const said = execFileSync(
    process.execPath,
    ['scripts/new-migration.mjs', `borrowed horses ${which} everywhere`],
    { cwd: root, encoding: 'utf8' }
  );
  const file = said.trim().split('\n').at(-1);
  writeFileSync(file, text);
  console.log(file);
}
