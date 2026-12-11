/**
 * Writes scripts/ops/horse-option-acted-receipts.json: the acted receipts of every registered option that takes shadow
 * or on_shadow, derived from the ledger (HorseOptionActedReceipts.ts). The live shadow watch
 * (scripts/ops/horse-option-shadow-watch.mjs) reads it; everyShadowOptionKnowsItsActedReceipts.law.test.ts fails when
 * it differs from the derivation.
 *
 *   npx tsx scripts/gen-horse-option-acted-receipts.ts           (from server/: rewrite the file)
 *   npx tsx scripts/gen-horse-option-acted-receipts.ts --check   (exit 1 when the file is stale or holds a duplicate key)
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  actedReceiptsFileProblems,
  optionActedReceiptsJson,
} from '../src/engine/HorseOptionActedReceipts.js';
import { OPTION_SWITCH_REGISTRY } from '../src/engine/HorseOptionSwitch.js';

const FILE = fileURLToPath(
  new URL('../../scripts/ops/horse-option-acted-receipts.json', import.meta.url)
);
const text = optionActedReceiptsJson(OPTION_SWITCH_REGISTRY);
if (process.argv.includes('--check')) {
  let now: string | null = null;
  try {
    now = readFileSync(FILE, 'utf8');
  } catch {
    /* missing or unreadable reads as stale */
  }
  // data compared parsed, and the TEXT scanned for duplicate keys: parsing keeps the last of two equal keys, so a
  // merge that left an entry twice passed a parsed comparison (2026-12-10)
  const problems = actedReceiptsFileProblems(now, text);
  if (problems.length > 0) {
    console.error(
      `${FILE} is stale (${problems.join('; ')}): run npx tsx scripts/gen-horse-option-acted-receipts.ts from server/`
    );
    process.exit(1);
  }
  console.log('acted receipts file is current');
} else {
  writeFileSync(FILE, text);
  console.log(`wrote ${FILE}`);
}
