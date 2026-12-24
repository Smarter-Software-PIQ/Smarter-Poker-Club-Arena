#!/usr/bin/env node
// Generates scripts/ci/accounting-harness-reads.d: every repository file an
// accounting_postgres harness reads (see accountingHarnessReads in
// classify-ci-changes.mjs), one path to a line, in the file named by the first two
// digits of that path's hash, so two pull requests that add neighbouring files do not
// change neighbouring lines. --check fails when the committed files differ.
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ACCOUNTING_HARNESS_READS,
  accountingHarnessReads,
  accountingJobNamedInputs,
} from './classify-ci-changes.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const shardOf = (path) =>
  `${createHash('sha256').update(path).digest('hex').slice(0, 2)}.txt`;
/** The files of the directory, by name, for this list of paths. */
export function shardedReads(files) {
  const shards = new Map();
  for (const file of [...files].sort())
    shards.set(shardOf(file), `${shards.get(shardOf(file)) ?? ''}${file}\n`);
  return new Map([...shards].sort(([a], [b]) => (a < b ? -1 : 1)));
}
export function generatedAccountingHarnessReads(at = root) {
  return shardedReads(accountingHarnessReads(at, accountingJobNamedInputs(at)).files);
}
export function committedAccountingHarnessReads(at = root) {
  const directory = resolve(at, ACCOUNTING_HARNESS_READS);
  return new Map(
    readdirSync(directory)
      .sort()
      .map((name) => [name, readFileSync(resolve(directory, name), 'utf8')])
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const directory = resolve(root, ACCOUNTING_HARNESS_READS);
  const value = generatedAccountingHarnessReads();
  let current = new Map();
  try {
    current = committedAccountingHarnessReads();
  } catch {
    // nothing written yet
  }
  const differs = [...new Set([...value.keys(), ...current.keys()])].filter(
    (name) => value.get(name) !== current.get(name)
  );
  if (process.argv.includes('--write')) {
    mkdirSync(directory, { recursive: true });
    for (const name of differs)
      if (value.has(name)) writeFileSync(resolve(directory, name), value.get(name));
      else rmSync(resolve(directory, name));
    console.log(`wrote ${ACCOUNTING_HARNESS_READS} (${differs.length} changed)`);
  } else {
    if (differs.length) {
      console.error(
        `${ACCOUNTING_HARNESS_READS} differs (${differs.slice(0, 5).join(', ')}): run node scripts/ci/accounting-harness-reads.mjs --write`
      );
      process.exit(1);
    }
    console.log(`${ACCOUNTING_HARNESS_READS} matches its harnesses`);
  }
}
