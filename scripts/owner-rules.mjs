#!/usr/bin/env node
/**
 * The owner rules registry (docs/owner-rules.d/, docs/OWNER-RULES.md).
 *
 *   node scripts/owner-rules.mjs list            print every rule: date, law, the owner's words
 *   node scripts/owner-rules.mjs draft <law>     print a draft entry for a law test that quotes the owner
 *   node scripts/owner-rules.mjs missing         list law tests that quote the owner but have no entry
 *
 * A draft is a starting point: check the words against the owner's message and
 * the date against the law before committing it as docs/owner-rules.d/<id>.json.
 */
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { claimingLaws, draftEntry, readRules } from './owner-rules-lib.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const [cmd, arg] = process.argv.slice(2);

if (cmd === 'list') {
  for (const r of readRules(ROOT)) {
    console.log(`${r.date}  ${r.id}\n  law: ${r.law}\n  "${r.words}"\n`);
  }
} else if (cmd === 'draft' && arg) {
  const entry = draftEntry(ROOT, arg);
  if (!entry) {
    console.error(`${arg} has no line naming Dan or the owner with "verbatim"`);
    process.exit(1);
  }
  console.log(JSON.stringify(entry, null, 2));
} else if (cmd === 'missing') {
  const covered = new Set(readRules(ROOT).flatMap((r) => [r.law, ...(r.alsoCitedBy ?? [])]));
  const missing = claimingLaws(ROOT).filter((f) => !covered.has(f));
  for (const f of missing) console.log(f);
  process.exit(missing.length ? 1 : 0);
} else {
  console.error('usage: node scripts/owner-rules.mjs list | draft <law test path> | missing');
  process.exit(2);
}
