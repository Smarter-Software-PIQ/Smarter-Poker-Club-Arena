/**
 * LAW: EVERY MEASURED TABLE A HORSE OPTION PRICES ON DECLARES ITS FIT WINDOW AND WHOSE PLAY IT MEASURES
 * (PLO lead-24 worker stale24, 2026-12-20; docs/horse-root-causes.d/measured-tables-go-stale.md).
 *
 * A measured table is a picture of play in its fit window. The PLO6 river table's window (Nov 1 - Dec 13) straddled
 * about 100 Omaha option changes (Nov 15 - Dec 1): the facing Horse won 0.151 of river wagers in the week of Nov 1 and
 * 0.25-0.26 since Nov 29, bettors bluffed 0.044 then and 0.17-0.18 now, and about 95% of the bettors pooled in it are
 * Horses. No table recorded its window or whose play it measured in a form a check could read, so nothing could say a
 * table was older than the play it measures. This law holds:
 *   A  docs/horse-measured-tables.json is well formed, every record valid, and it holds exactly its frozen list (the
 *      tables of 2026-12-20; its hash is pinned here, so the list cannot grow by accident);
 *   B  every data table the engine imports, the reference decision sources name or a declaration names has a valid
 *      record: a frozen one in the registry, any other in its option declaration's measuredTables (a NEW table without
 *      a fit window and whose play it measures fails here);
 *   C  every option a record names exists (an authority doc or a declaration);
 *   D  every drift-read adapter (scripts/ops/horse-measured-table-drift-lib.mjs) reads a declared table that names it;
 *   E  the record check itself refuses a record with no fit window, no whose, no measures, or a non-people table
 *      with no playChangedBy (each removed from a real record).
 * On the code before this law no table carried such a record: A and B fail on all 64 tables.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  MEASURED_TABLES_FILE,
  declaredMeasuredTables,
  importedDataTables,
  isDataTablePath,
  measuredTableProblems,
  parseMeasuredTables,
  undeclaredTables,
} from '../scripts/ops/horse-measured-tables-lib.mjs';
import { DRIFT_ADAPTERS } from '../scripts/ops/horse-measured-table-drift-lib.mjs';

const ROOT = resolve(__dirname, '..');
const SERVER = join(ROOT, 'server');
const read = (p: string): string => readFileSync(join(ROOT, p), 'utf8');
const DECLARED_DIR = 'server/src/engine/horseOptions/declared';
/** sha256 of the frozen list joined by newlines: change it only to correct an existing record's path. */
const FROZEN_SHA256 = '6b08c7fd4f25dd0b7bbd269e27c27a5c5c26431e152b8aef0cffb4118b80420e';

type Rec = Record<string, unknown> & { options?: string[]; drift?: string };
const registry = parseMeasuredTables(read(MEASURED_TABLES_FILE)) as {
  frozen: string[];
  tables: Record<string, Rec>;
};
const declarations = readdirSync(join(ROOT, DECLARED_DIR))
  .filter((f) => f.endsWith('.json'))
  .sort()
  .map((f) => ({ file: `${DECLARED_DIR}/${f}`, json: JSON.parse(read(`${DECLARED_DIR}/${f}`)) }));
const declared = declaredMeasuredTables(declarations) as Record<string, Rec>;

function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name !== 'node_modules') walk(p, out);
    } else if (/\.ts$/.test(e.name) && !/\.test\.ts$/.test(e.name)) out.push(p);
  }
  return out;
}
const sourceRel = (abs: string): string => abs.slice(SERVER.length + 1);
const imported = walk(join(SERVER, 'src')).flatMap((abs) =>
  importedDataTables(sourceRel(abs), readFileSync(abs, 'utf8'))
);
const refLiteral = [
  ...read('server/src/engine/HorseReferenceDecisionSources.ts').matchAll(/^\s+'(src\/[^']+)':/gm),
].map((m) => m[1]);
const refDeclared = declarations.flatMap((d) => Object.keys(d.json.referenceDecisionSources ?? {}));
const allTables = [...new Set([...imported, ...refLiteral, ...refDeclared])]
  .filter(isDataTablePath)
  .sort();

describe('every measured table declares its fit window and whose play it measures', () => {
  it('A: the registry is valid and holds exactly its frozen list', () => {
    expect(Object.keys(registry.tables).sort()).toEqual([...registry.frozen].sort());
    const sha = createHash('sha256')
      .update([...registry.frozen].sort().join('\n'))
      .digest('hex');
    expect(sha).toBe(FROZEN_SHA256);
    for (const t of registry.frozen) expect(existsSync(join(SERVER, t)), t).toBe(true);
  });

  it('B: every table the engine reads has a valid record (frozen registry or its declaration)', () => {
    expect(allTables.length).toBeGreaterThanOrEqual(60);
    expect(undeclaredTables(allTables, registry, declared)).toEqual([]);
    // a new table nobody declared is refused, a declared one is admitted
    const fresh = 'src/engine/HorseSomeNewMeasuredTable.json';
    expect(
      undeclaredTables([...allTables, fresh], registry, declared).map(
        (x: { table: string }) => x.table
      )
    ).toEqual([fresh]);
    const rec = { ...registry.tables['src/engine/HorseOmahaPeopleFoldTables.json'] };
    expect(undeclaredTables([fresh], registry, { [fresh]: rec })).toEqual([]);
    // and a frozen path cannot be re-used without its record
    const frozenOne = registry.frozen[0];
    expect(undeclaredTables([frozenOne], { frozen: registry.frozen, tables: {} }, {}).length).toBe(
      1
    );
  });

  it('C: every option a record names exists', () => {
    const names = new Set([
      ...readdirSync(join(ROOT, 'docs/horse-option-authority.d')).map((f) =>
        f.replace(/(\.UNREGISTERED)?\.md$/, '')
      ),
      ...declarations.map((d) => d.json.name),
      ...[
        ...read('server/src/engine/HorseOptionSwitch.ts').matchAll(/['"]([a-z][A-Za-z0-9]+)['"]/g),
      ].map((m) => m[1]),
    ]);
    const missing = Object.entries({ ...registry.tables, ...declared }).flatMap(([t, r]) =>
      (r.options ?? []).filter((o) => !names.has(o)).map((o) => `${t}: ${o}`)
    );
    expect(missing).toEqual([]);
  });

  it('D: every drift adapter reads a declared table that names it', () => {
    const tables = { ...registry.tables, ...declared };
    for (const [id, a] of Object.entries(DRIFT_ADAPTERS) as [string, { table: string }][]) {
      expect(tables[a.table], `${id}: ${a.table}`).toBeTruthy();
      expect(tables[a.table].drift).toBe(id);
    }
    for (const [t, r] of Object.entries(tables))
      if (r.drift !== undefined) expect(Object.keys(DRIFT_ADAPTERS), t).toContain(r.drift);
  });

  it('E: the record check refuses a record missing what this law exists for', () => {
    const path = 'src/engine/HorseOmahaOpeningBluffRangeTables.json';
    const good = registry.tables[path];
    expect(measuredTableProblems(path, good)).toEqual([]);
    for (const k of ['fitWindow', 'whose', 'measures', 'playChangedBy', 'options']) {
      const bad = { ...good };
      delete bad[k];
      expect(measuredTableProblems(path, bad).length, k).toBeGreaterThan(0);
    }
    expect(measuredTableProblems(path, { ...good, playChangedBy: [] }).length).toBeGreaterThan(0);
    expect(
      measuredTableProblems(path, {
        ...good,
        fitWindow: { from: '2026-12-02', to: '2026-12-01', recorded: 'its header' },
      }).length
    ).toBeGreaterThan(0);
    expect(
      measuredTableProblems(path, { ...good, fitWindow: { unknown: 'short' } }).length
    ).toBeGreaterThan(0);
    expect(measuredTableProblems('src/engine/Foo.ts', good).length).toBeGreaterThan(0);
  });
});
