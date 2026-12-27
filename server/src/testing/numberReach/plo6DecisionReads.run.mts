/**
 * Decides every Horse node of the PLO6 fixtures as production does (the recorded switch rows) and prints, as one JSON
 * line, every constant the decisions read and in how many of them. Run under numberReadHook.mjs by the law
 * aPlo6DecisionReadsNoPlo45Number.law.test.ts; `--on <option,...>` adds options.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const engine = process.env.ENGINE_DIR!;
const { HorseLogic } = await import(`${engine}/HorseLogic.ts`);
const { HorseMind } = await import(`${engine}/HorseMind.ts`);
const { seedFastRandom } = await import(`${engine}/HorseEval.ts`);
const { harnessStreamSeed } = await import(`${engine}/harnessStreamSeed.ts`);
const { horseNodes, replayProfiles, stateAt } = await import(`${engine}/HorseComplaintReplay.ts`);
const { productionDecideOpts } = await import(
  `${engine}/HorseHoldemTournamentRaiseDefence.spots.ts`
);

const at = process.argv.indexOf('--on');
const on = at > 0 ? process.argv[at + 1]!.split(',').filter(Boolean) : [];
const opts = { ...(await productionDecideOpts()) };
for (const o of on) (opts as Record<string, unknown>)[o] = true;
const profile = replayProfiles('cash').find((p: { live: boolean }) => p.live)!;

const reads = new Map<string, number>();
let now = new Set<string>();
let decisions = 0;
const errors: string[] = [];
const dir = join(engine, 'fixtures');
for (const name of readdirSync(dir)
  .filter((n) => /plo6/.test(n) && n.endsWith('.json'))
  .sort()) {
  const fixture = JSON.parse(readFileSync(join(dir, name), 'utf8'));
  let nodes: { ord: number }[] = [];
  try {
    nodes = horseNodes(fixture);
  } catch (e) {
    errors.push(`${name}: ${(e as Error).message}`);
  }
  for (const node of nodes) {
    let st;
    try {
      st = stateAt(fixture, node);
    } catch {
      continue; // a node whose Horse cards the fixture does not hold
    }
    if (String(st.gs.gameVariant).toLowerCase() !== 'plo6') continue;
    now = new Set();
    (globalThis as Record<string, unknown>).__numberRead = (id: string) => now.add(id);
    HorseMind.reset();
    seedFastRandom(harnessStreamSeed(`${name}:${node.ord}`, 7));
    HorseLogic.decide(st.hero, st.gs, profile.style, profile.mods, opts);
    (globalThis as Record<string, unknown>).__numberRead = () => {};
    decisions++;
    for (const id of now) reads.set(id, (reads.get(id) ?? 0) + 1);
  }
}
const report = `PLO6-READS ${JSON.stringify({
  decisions,
  errors,
  reads: Object.fromEntries(reads),
  node: process.version,
  door: (globalThis as Record<string, unknown>).__numberReadDoor,
})}\n`;
// Leave only when the line is out. To a pipe (the law reads one) a write this long is not finished when write()
// returns; process.exit() right after it cut the line at 8,181 bytes on Node 20 (2026-12-26) and the law read half a JSON.
process.stdout.write(report, () => process.exit(0));
