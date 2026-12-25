#!/usr/bin/env node
// The check a lead runs on a BARS.md BEFORE hashing it (scripts/ops/horse-grade-bars-check-lib.mjs):
//   node scripts/ops/horse-grade-bars-check.mjs <BARS.md> [--floor 0.9]
// Exit 0: every value bar states its power, the arithmetic agrees, and each passes a right option at the planned
// window at least `floor` of the time. Exit 1: something is flagged (each flag names the bar and what to do).
// Exit 2: bad arguments, or a file that cannot be read as a bars file; nothing is judged. Reads the one file.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { BARS_POWER_FLOOR, checkBarsFile } from './horse-grade-bars-check-lib.mjs';

export function runBarsCheck(
  argv,
  { read = (p) => readFileSync(p, 'utf8'), write = (s) => process.stdout.write(s) } = {}
) {
  let file = null;
  let floor = BARS_POWER_FLOOR;
  try {
    for (let i = 0; i < argv.length; i++) {
      const a = argv[i];
      if (a === '--floor') {
        floor = Number(argv[++i]);
        if (!(floor > 0 && floor < 1)) throw new Error('--floor needs a number between 0 and 1');
      } else if (a.startsWith('--')) throw new Error(`unknown argument ${a}`);
      else if (file) throw new Error('one file at a time');
      else file = a;
    }
    if (!file) throw new Error('usage: horse-grade-bars-check.mjs <BARS.md> [--floor 0.9]');
  } catch (e) {
    write(`horse-grade-bars-check: ${e.message}\n`);
    return 2;
  }
  let text;
  try {
    text = read(file);
  } catch (e) {
    write(
      `horse-grade-bars-check: ${file} could not be read (${String(e?.message ?? e).slice(0, 120)})\n`
    );
    return 2;
  }
  const r = checkBarsFile(text, { floor });
  for (const s of r.statements) write(`power  ${s}\n`);
  for (const f of r.flags) write(`FLAG   [${f.code}] ${f.reason}\n`);
  if (r.unreadable) {
    write(`VERDICT: NOT CHECKED (${file}): do not hash\n`);
    return 2;
  }
  write(
    r.ok
      ? `VERDICT: CLEAN (${file}): ${r.statements.length} value bar(s) at or above ${floor}\n`
      : `VERDICT: ${r.flags.length} FLAG(S) (${file}): fix before hashing\n`
  );
  return r.ok ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href)
  process.exit(runBarsCheck(process.argv.slice(2)));
