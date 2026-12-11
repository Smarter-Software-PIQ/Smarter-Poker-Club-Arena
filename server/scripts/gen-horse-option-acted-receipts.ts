/**
 * Writes scripts/ops/horse-option-acted-receipts.json: the acted receipts of every registered option that takes shadow
 * or on_shadow, derived from the ledger (HorseOptionActedReceipts.ts). The live shadow watch
 * (scripts/ops/horse-option-shadow-watch.mjs) reads it; everyShadowOptionKnowsItsActedReceipts.law.test.ts fails when
 * it differs from the derivation.
 *
 * DECLARED OPTIONS (2026-12-10): an option declared in server/src/engine/horseOptions/declared/<option>.json is not
 * written into the main json; it gets its own fragment, scripts/ops/horse-option-acted-receipts.d/<option>.json, so
 * two option pull requests never edit one file. A fragment left for an option that no longer has one is removed.
 *
 *   npx tsx scripts/gen-horse-option-acted-receipts.ts           (from server/: rewrite the file and the fragments)
 *   npx tsx scripts/gen-horse-option-acted-receipts.ts --check   (exit 1 when either is stale or holds a duplicate key)
 */
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  actedReceiptFragmentProblems,
  actedReceiptsFileProblems,
  optionActedReceiptFragments,
  optionActedReceiptsJson,
} from '../src/engine/HorseOptionActedReceipts.js';
import { OPTION_SWITCH_REGISTRY } from '../src/engine/HorseOptionSwitch.js';

const FILE = fileURLToPath(
  new URL('../../scripts/ops/horse-option-acted-receipts.json', import.meta.url)
);
const FRAGMENTS = fileURLToPath(
  new URL('../../scripts/ops/horse-option-acted-receipts.d/', import.meta.url)
);
const text = optionActedReceiptsJson(OPTION_SWITCH_REGISTRY);
const fragments = optionActedReceiptFragments(OPTION_SWITCH_REGISTRY);
const onDisk = (): Record<string, string> =>
  existsSync(FRAGMENTS)
    ? Object.fromEntries(
        readdirSync(FRAGMENTS)
          .filter((f) => f.endsWith('.json') && !f.startsWith('_'))
          .map((f) => [f, readFileSync(join(FRAGMENTS, f), 'utf8')])
      )
    : {};
if (process.argv.includes('--check')) {
  let now: string | null = null;
  try {
    now = readFileSync(FILE, 'utf8');
  } catch {
    /* missing or unreadable reads as stale */
  }
  // data compared parsed, and the TEXT scanned for duplicate keys: parsing keeps the last of two equal keys, so a
  // merge that left an entry twice passed a parsed comparison (2026-12-10)
  const problems = [
    ...actedReceiptsFileProblems(now, text),
    ...actedReceiptFragmentProblems(onDisk(), fragments),
  ];
  if (problems.length > 0) {
    console.error(
      `${FILE} or its fragments are stale (${problems.join('; ')}): run npx tsx scripts/gen-horse-option-acted-receipts.ts from server/`
    );
    process.exit(1);
  }
  console.log('acted receipts file and fragments are current');
} else {
  writeFileSync(FILE, text);
  console.log(`wrote ${FILE}`);
  mkdirSync(FRAGMENTS, { recursive: true });
  for (const f of Object.keys(onDisk()))
    if (!Object.hasOwn(fragments, f)) {
      unlinkSync(join(FRAGMENTS, f));
      console.log(`removed ${join(FRAGMENTS, f)}`);
    }
  for (const [f, t] of Object.entries(fragments)) {
    writeFileSync(join(FRAGMENTS, f), t);
    console.log(`wrote ${join(FRAGMENTS, f)}`);
  }
}
