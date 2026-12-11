/**
 * Writes server/src/engine/horseOptions/legacyRegistryNames.json: the names every option registry held when the
 * declared-file path opened (2026-12-10), sorted. They are FROZEN: aNewOptionDeclaresItselfInItsOwnFile.law.test.ts
 * fails when a registry's legacy part holds a name this file does not (a new option or receipt added to an old list
 * instead of declared in its own file), and pins this file's sha256, so it is not regenerated to let one through.
 * Re-running it is a reviewed change (the move of existing entries into declarations, PLAN-PR2, shrinks it).
 *
 *   npx tsx scripts/gen-horse-option-legacy-registry-names.ts     (from server/)
 */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { HORSE_OPTION_DECLARATIONS } from '../src/engine/horseOptions/HorseOptionDeclarations.js';
import {
  OPTION_REGISTRIES,
  declaredRegistryNames,
  legacyRegistryNames,
  registryNames,
} from '../src/engine/horseOptions/HorseOptionRegistryCensus.test-support.js';

const FILE = fileURLToPath(
  new URL('../src/engine/horseOptions/legacyRegistryNames.json', import.meta.url)
);
const legacy = legacyRegistryNames(
  registryNames(),
  declaredRegistryNames(HORSE_OPTION_DECLARATIONS)
);
const out = {
  schema: 'horse-option-legacy-registry-names/v1',
  frozenAt: '2026-12-10',
  why: 'docs/horse-root-causes.d/option-registries-were-shared-insertion-lines.md',
  registries: Object.fromEntries(OPTION_REGISTRIES.map((r) => [r, [...new Set(legacy[r])].sort()])),
};
writeFileSync(FILE, JSON.stringify(out, null, 1) + '\n');
console.log(
  `wrote ${FILE}: ${OPTION_REGISTRIES.map((r) => `${r} ${out.registries[r].length}`).join(', ')}`
);
// the league module opens a database client that keeps the process alive
process.exit(0);
