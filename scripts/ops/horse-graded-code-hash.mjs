#!/usr/bin/env node
/**
 * Region-scoped and whole-file Graded-Code hash helper (read-only).
 *
 * Computes the normalized TypeScript/JSON AST-verified sha256 for whole files (`path/to/file.ts`)
 * or region/symbol-scoped targets (`path/to/file.ts#functionOrConstName` or `ClassName.methodName`
 * or `// graded-region:<name>:begin/end`), without requiring marker edits in shared files like
 * `server/src/engine/HorseLogic.ts`.
 *
 * Usage:
 *   node scripts/ops/horse-graded-code-hash.mjs <file.ts>[#symbol] [...]
 *   node scripts/ops/horse-graded-code-hash.mjs --pin [--prefix-length 16] <file.ts>[#symbol] [...]
 *   node scripts/ops/horse-graded-code-hash.mjs --line [--pin] <file.ts>[#symbol] [...]
 *   node scripts/ops/horse-graded-code-hash.mjs --json <file.ts>[#symbol] [...]
 */
import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  gradedCodeHash,
  gradedItemText,
  gradedSingleItemHash,
  parseGradedItemSpec,
  repoReader,
} from './horse-option-graded-code-lib.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

export function parseGradedCodeHashArgs(argv) {
  const opts = {
    pin: false,
    line: false,
    json: false,
    prefixLength: 16,
    help: false,
    items: [],
  };
  const args = Array.isArray(argv) ? argv : [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--pin') opts.pin = true;
    else if (a === '--line') opts.line = true;
    else if (a === '--json') opts.json = true;
    else if (a === '-h' || a === '--help') opts.help = true;
    else if (a === '--prefix-length') {
      const raw = args[++i];
      const len = Number(raw);
      if (!Number.isInteger(len) || len < 7 || len > 64) {
        throw new Error('--prefix-length must be an integer between 7 and 64');
      }
      opts.prefixLength = len;
    } else if (a.startsWith('-')) {
      throw new Error(`Unknown option: ${a}`);
    } else {
      opts.items.push(a);
    }
  }
  return opts;
}

export function computeGradedCodeHashReport(
  items,
  {
    read = repoReader(ROOT),
    prefixLength = 16,
    graded = new Date().toISOString().slice(0, 10),
    commit = null,
  } = {}
) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error('At least one <file.ts>[#symbol] item is required');
  }
  let resolvedCommit = commit;
  if (!resolvedCommit) {
    try {
      resolvedCommit = execFileSync('git', ['-C', ROOT, 'rev-parse', '--short=12', 'HEAD'], {
        encoding: 'utf8',
      }).trim();
    } catch {
      resolvedCommit = 'unknown';
    }
  }
  const entries = items.map((raw) => {
    const spec = parseGradedItemSpec(raw);
    const sha256 = gradedSingleItemHash(spec.baseItem, read);
    const text = gradedItemText(spec.baseItem, read);
    const pin = `${spec.baseItem}@${sha256.slice(0, prefixLength)}`;
    return {
      item: spec.baseItem,
      path: spec.path,
      region: spec.region ?? null,
      sha256,
      pin,
      normalizedLines: text ? text.split('\n').length : 0,
    };
  });
  const combinedItems = entries.map((e) => e.item);
  const sha256 = gradedCodeHash(combinedItems, read);
  const filesField = entries.map((e) => e.item).join(', ');
  const pinnedFilesField = entries.map((e) => e.pin).join(', ');
  return {
    sha256,
    graded,
    commit: resolvedCommit,
    items: entries,
    gradedCodeLine: `- Graded-Code: sha256 ${sha256}; files ${filesField}; graded ${graded} on ${resolvedCommit}`,
    pinnedGradedCodeLine: `- Graded-Code: sha256 ${sha256}; files ${pinnedFilesField}; graded ${graded} on ${resolvedCommit}`,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  let opts;
  try {
    opts = parseGradedCodeHashArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`error: ${err?.message ?? err}`);
    process.exit(2);
  }
  if (opts.help || opts.items.length === 0) {
    console.error(
      'usage: node scripts/ops/horse-graded-code-hash.mjs [--pin] [--prefix-length 16] [--line] [--json] <file.ts>[#symbol] [...]'
    );
    process.exit(opts.help ? 0 : 2);
  }
  try {
    const report = computeGradedCodeHashReport(opts.items, {
      prefixLength: opts.prefixLength,
    });
    if (opts.json) {
      console.log(JSON.stringify(report, null, 2));
    } else if (opts.line) {
      console.log(opts.pin ? report.pinnedGradedCodeLine : report.gradedCodeLine);
    } else if (opts.pin) {
      for (const e of report.items) console.log(e.pin);
    } else if (report.items.length === 1) {
      console.log(report.items[0].sha256);
    } else {
      for (const e of report.items) console.log(`${e.sha256}  ${e.item}`);
    }
  } catch (err) {
    console.error(`error: ${err?.message ?? err}`);
    process.exit(1);
  }
}
