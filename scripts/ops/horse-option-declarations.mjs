/**
 * THE DECLARED HORSE OPTIONS, FOR THE OPS SCRIPTS THAT READ REGISTRIES AS TEXT (2026-12-10, lead-18 registry-split).
 *
 * A new Horse option declares itself in its own file, server/src/engine/horseOptions/declared/<option>.json
 * (server/src/engine/horseOptions/HorseOptionDeclarations.ts is the engine's loader and the one validator). The ops
 * scripts that parse registry source text (horse-option-switch.mjs reads the release-default-ON literal of
 * HorseOptionSwitch.ts; holdem-blanket-scoreboard.mjs reads the three release-default literals and the ledger's
 * flag() rows) keep reading that text unchanged for the existing options, and read the declared files through this
 * module too, so a declared option is seen exactly as a literal one. The acted-receipts table the shadow watch reads
 * is the main json plus one generated fragment per declared option (scripts/ops/horse-option-acted-receipts.d/).
 *
 * Read-only, synchronous, no dependencies. A file that is not a declaration (not JSON, wrong schema, no plain name)
 * is reported, never skipped silently: readDeclaredHorseOptions throws, so a script never runs on half a registry.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const DECLARED_OPTIONS_DIR = 'server/src/engine/horseOptions/declared';
export const ACTED_RECEIPTS_FRAGMENTS_DIR = 'scripts/ops/horse-option-acted-receipts.d';
export const DECLARATION_SCHEMA = 'horse-option-declaration/v1';
const PLAIN_NAME = /^[A-Za-z][A-Za-z0-9]{0,62}$/;

/** Every declaration file of a repository, parsed, in file-name order: [{ file, ...json }]. Throws on a bad file. */
export function readDeclaredHorseOptions(repoRoot = REPO_ROOT) {
  const dir = join(repoRoot, DECLARED_OPTIONS_DIR);
  if (!existsSync(dir)) return [];
  const out = [];
  const problems = [];
  for (const f of readdirSync(dir).sort()) {
    if (!f.endsWith('.json') || f.startsWith('_')) continue;
    const file = `${DECLARED_OPTIONS_DIR}/${f}`;
    let value;
    try {
      value = JSON.parse(readFileSync(join(dir, f), 'utf8'));
    } catch (e) {
      problems.push(`${file}: not JSON (${e.message})`);
      continue;
    }
    if (!value || value.schema !== DECLARATION_SCHEMA || !PLAIN_NAME.test(String(value.name ?? ''))) {
      problems.push(`${file}: not a ${DECLARATION_SCHEMA} declaration with a plain name`);
      continue;
    }
    out.push({ file, kind: value.kind ?? 'option', ...value });
  }
  if (problems.length) throw new Error(`declared Horse options unreadable:\n  ${problems.join('\n  ')}`);
  return out;
}

/** The declared NEW options (kind option), by name order: [{ name, releaseDefault, file, ... }]. */
export function declaredHorseOptions(repoRoot = REPO_ROOT) {
  return readDeclaredHorseOptions(repoRoot)
    .filter((d) => d.kind === 'option')
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** The declared options whose release default is `releaseDefault` ('on' | 'off' | 'code'), as a Set of names. */
export function declaredReleaseDefault(releaseDefault, repoRoot = REPO_ROOT) {
  return new Set(
    declaredHorseOptions(repoRoot)
      .filter((d) => d.releaseDefault === releaseDefault)
      .map((d) => d.name)
  );
}

/**
 * The acted-receipts table: the main json's options, then each declared option's generated fragment
 * (scripts/ops/horse-option-acted-receipts.d/<option>.json, { schema, option, entry }). An option in both throws.
 */
export function readActedReceiptsTable(repoRoot = REPO_ROOT) {
  const main = JSON.parse(
    readFileSync(join(repoRoot, 'scripts/ops/horse-option-acted-receipts.json'), 'utf8')
  ).options;
  const out = { ...main };
  const dir = join(repoRoot, ACTED_RECEIPTS_FRAGMENTS_DIR);
  if (!existsSync(dir)) return out;
  for (const f of readdirSync(dir).sort()) {
    if (!f.endsWith('.json') || f.startsWith('_')) continue;
    const frag = JSON.parse(readFileSync(join(dir, f), 'utf8'));
    if (!frag || typeof frag.option !== 'string' || !frag.entry || `${frag.option}.json` !== f)
      throw new Error(`${ACTED_RECEIPTS_FRAGMENTS_DIR}/${f}: not an acted-receipts fragment of the option it is named for`);
    if (Object.hasOwn(out, frag.option))
      throw new Error(`${ACTED_RECEIPTS_FRAGMENTS_DIR}/${f}: ${frag.option} is also in horse-option-acted-receipts.json`);
    out[frag.option] = frag.entry;
  }
  return out;
}
