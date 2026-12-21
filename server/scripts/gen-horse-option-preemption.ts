/**
 * Writes the generated part (`chains`) of docs/horse-option-preemption.json from the engine source, keeping the
 * declared parts (`sameStepOrder`, `preemptions`) as they are. Run from server/: npx tsx scripts/gen-horse-option-preemption.ts
 * [--check] (--check writes nothing and exits 1 when the record is not what the source says, printing why).
 * Method: src/testing/horseOptionDecisionChains.ts. Law: src/engine/aHorseOptionsOnOneDecisionDeclareTheirOrder.law.test.ts.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import {
  PREEMPTION_RECORD,
  PREEMPTION_SCHEMA,
  type PreemptionRecord,
  multiOptionSteps,
  recordProblems,
  sourceChains,
} from '../src/testing/horseOptionDecisionChains.js';

const root = resolve(process.cwd(), '..');
const readSource = (f: string): string | null => {
  try {
    return readFileSync(join(root, f), 'utf8');
  } catch {
    return null;
  }
};
const file = join(root, PREEMPTION_RECORD);
const old: PreemptionRecord = existsSync(file)
  ? (JSON.parse(readFileSync(file, 'utf8')) as PreemptionRecord)
  : { schema: PREEMPTION_SCHEMA, generatedBy: '', chains: [], sameStepOrder: {}, preemptions: [] };
const { chains, calls, dynamic } = sourceChains(root);
const next: PreemptionRecord = {
  schema: PREEMPTION_SCHEMA,
  generatedBy:
    'chains: server/scripts/gen-horse-option-preemption.ts from the engine source (never edit by hand); sameStepOrder and preemptions: declared by hand, checked by the law',
  chains,
  sameStepOrder: old.sameStepOrder ?? {},
  preemptions: old.preemptions ?? [],
};
if (process.argv.includes('--check')) {
  const p = recordProblems(old, chains, readSource);
  for (const x of p) console.log(`FAIL ${x}`);
  console.log(
    `${calls} receipt calls (${dynamic} with a forwarded key), ${chains.length} chains, ${multiOptionSteps(chains).length} multi-option steps: ${p.length ? 'NOT CLEAN' : 'clean'}`
  );
  process.exit(p.length ? 1 : 0);
}
writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`);
// the repository's formatter, so the commit hook (prettier on staged json) leaves the generated file as it is
execFileSync('npx', ['prettier', '--write', PREEMPTION_RECORD], { cwd: root, stdio: 'ignore' });
const left = recordProblems(next, chains, readSource);
console.log(
  `${PREEMPTION_RECORD}: ${chains.length} chains from ${calls} receipt calls (${dynamic} with a forwarded key)`
);
for (const x of left) console.log(`STILL TO DECLARE: ${x}`);
