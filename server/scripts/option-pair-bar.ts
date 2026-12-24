/**
 * The pair bar of a replay, one seed at a time (src/benchmark/OptionPairBar.ts). Run from server/ (a local file only):
 *   npx tsx scripts/option-pair-bar.ts --replay <replay.jsonl> --first <arm> --then <arm> --both <arm> \
 *     --note <getter>OfLastDecision --field <field> --value <value> [--json <out.json>]
 * The replay is one written with per-seed rows (scripts/audited-node-option-replay.ts --notes <getter>[,<getter>]).
 * --first is the arm with the owning option alone, --then the other option alone, --both the two together; the owner
 * of a seed is read from the first arm's own note of that seed (note[field] === value means "it priced this").
 * Exit 0: the bar passes. 1: it fails (broken seeds, a decision without a row per seed, or the pair never met).
 * 2: bad arguments or a file that cannot be read; nothing is judged.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { pairBarOfReplay } from '../src/benchmark/OptionPairBar.js';

const KNOWN = ['replay', 'first', 'then', 'both', 'note', 'field', 'value', 'json'];
const args = process.argv.slice(2);
const opts: Record<string, string> = {};
try {
  for (let i = 0; i < args.length; i += 2) {
    const name = args[i]!.replace(/^--/, '');
    if (!args[i]!.startsWith('--') || !KNOWN.includes(name) || args[i + 1] === undefined)
      throw new Error(`unknown or incomplete argument "${args[i]}"`);
    opts[name] = args[i + 1]!;
  }
  for (const name of KNOWN.slice(0, 7)) if (!opts[name]) throw new Error(`--${name} is required`);
  const lines = readFileSync(opts.replay!, 'utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as unknown);
  const bar = pairBarOfReplay(lines, {
    first: opts.first!,
    then: opts.then!,
    both: opts.both!,
    note: opts.note!,
    field: opts.field!,
    value: opts.value!,
  });
  console.log(bar.line);
  if (opts.json) writeFileSync(opts.json, JSON.stringify(bar, null, 1));
  process.exitCode = bar.pass ? 0 : 1;
} catch (e) {
  console.error(`option-pair-bar: ${String((e as Error).message ?? e)}`);
  process.exitCode = 2;
}
