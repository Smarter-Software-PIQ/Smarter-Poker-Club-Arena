/**
 * The Diamond Spins version register and the two readings of the migration
 * corpus its laws share: where a function was last declared, and where it was
 * last dropped. Read once per test file.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { migrationCorpus } from './migrationCorpus';

export const ROOT = join(__dirname, '..', '..');
export const REGISTER_PATH = 'scripts/ci/diamond-spins-version-register.json';
/** The contract versions began with the second wheel release of 2026-09-17. */
export const FIRST_VERSIONED_MIGRATION = '20260901';

export interface RegisterObject {
  game: 'wheel' | 'crash' | 'choice' | 'plinko';
  version: string;
  status: 'live' | 'history' | 'dropped';
  called_by: string[];
  client: string[];
  note?: string;
  dropped_by?: string;
}
export interface RegisterGame {
  version_column: string;
  family: string | null;
  reviewed_through: number | null;
  replay_door: string;
  replay_needs: string[];
  replay_tables: string[];
  stored_versions: Record<string, number>;
}
export interface Register {
  evidence_read_at: string;
  games: Record<string, RegisterGame>;
  dropped_tables: Record<string, string>;
  /** Dead tables whose DROP waits for the client that stopped reading them to be serving. */
  tables_awaiting_drop?: Record<string, string>;
  dropped_unversioned_functions: Record<string, string>;
  /** A body built from another with replace(): it inherits that body's calls. */
  derived_from: Record<string, string>;
  objects: Record<string, RegisterObject>;
}

export const register = (): Register =>
  JSON.parse(readFileSync(join(ROOT, REGISTER_PATH), 'utf8')) as Register;

/** A versioned Diamond Spins function name: a family prefix and a `_v<digits>` part. */
export const VERSIONED_NAME =
  /^(?:fn_wheel|fn_crash|fn_choice|fn_plinko|fn_diamond_bonus)_(?:[a-z0-9]+_)*v\d+(?:_[a-z0-9_]+)?$/;

/**
 * WHY NOT "THE LAST CREATE FUNCTION". The Diamond Spins migrations build most
 * versioned bodies from the live one: 20261110222535 reads fn_wheel_spin_v2
 * with pg_get_functiondef, edits it and EXECUTEs it as fn_wheel_spin_v5_core;
 * 20261208213000 does the same to make fn_wheel_spin_v6_core and patches
 * fn_crash_round_result in place. No file holds those bodies, so source cannot
 * say what a function calls today. Source can say that a function was
 * introduced (some statement names `FUNCTION public.<name>(` without DROP) and
 * whether a later file dropped it. What a function calls is read from
 * production (scripts/ops/diamond-spins-version-evidence.sql) and recorded in
 * the register; the laws make that reading mandatory after every migration
 * that names a versioned object.
 */
const INTRODUCE = /(?<!DROP\s{1,8})FUNCTION\s+public\.([a-z_][a-z0-9_]*)\s*\(/gi;
const DROP = /DROP\s+FUNCTION\s+(?:IF\s+EXISTS\s+)?public\.([a-z_][a-z0-9_]*)\s*\(/gi;

/** SQL without its `--` comments. */
export const statements = (sql: string): string =>
  sql
    .split('\n')
    .map((line) => line.replace(/--.*$/, ''))
    .join('\n');

interface Sighting {
  /** Last migration with a statement that names `FUNCTION public.<fn>(` without dropping it. */
  introduced?: string;
  /** Where in that file the last such statement is. */
  introducedAt?: number;
  /** Last migration that drops it. */
  dropped?: string;
  /** Where in that file the last drop is. */
  droppedAt?: number;
}

interface Read {
  name: string;
  sql: string;
}

let reads: Read[] | null = null;
let sightings: Map<string, Sighting> | null = null;

/** Every migration since the first versioned release that names a function, comments removed. */
export function versionedEra(): Read[] {
  if (reads) return reads;
  reads = migrationCorpus()
    .filter((m) => m.name >= FIRST_VERSIONED_MIGRATION && /fn_|FUNCTION/.test(m.sql))
    .map((m) => ({ name: m.name, sql: statements(m.sql) }));
  return reads;
}

/** Where every public function was last introduced and last dropped. */
export function functionSightings(): Map<string, Sighting> {
  if (sightings) return sightings;
  sightings = new Map();
  for (const migration of versionedEra()) {
    if (!migration.sql.includes('FUNCTION')) continue;
    for (const match of migration.sql.matchAll(INTRODUCE)) {
      const seen = sightings.get(match[1]) ?? {};
      seen.introduced = migration.name;
      seen.introducedAt = match.index;
      sightings.set(match[1], seen);
    }
    for (const match of migration.sql.matchAll(DROP)) {
      const seen = sightings.get(match[1]) ?? {};
      seen.dropped = migration.name;
      seen.droppedAt = match.index;
      sightings.set(match[1], seen);
    }
  }
  return sightings;
}

/**
 * Whether the corpus leaves the function in place: introduced, and not dropped
 * afterwards. Within one file the later statement decides, so a file that
 * drops and recreates leaves it standing and a file that revokes and then
 * drops does not.
 */
export function standsInSource(fn: string): boolean {
  const seen = functionSightings().get(fn);
  if (!seen?.introduced) return false;
  if (!seen.dropped || seen.dropped < seen.introduced) return true;
  if (seen.dropped > seen.introduced) return false;
  return (seen.droppedAt ?? 0) < (seen.introducedAt ?? 0);
}

export const names = (fn: string): RegExp => new RegExp(`(?<![A-Za-z0-9_])${fn}(?![A-Za-z0-9_])`);

/** Whether some migration's statements name both: the file that wired one to the other. */
export function namedTogether(a: string, b: string): boolean {
  const ra = names(a);
  const rb = names(b);
  return versionedEra().some(
    (m) => m.sql.includes(a) && m.sql.includes(b) && ra.test(m.sql) && rb.test(m.sql)
  );
}

/** The newest migration whose statements name any of the given functions. */
export function newestNaming(fns: readonly string[]): string {
  const any = new RegExp(`(?<![A-Za-z0-9_])(?:${fns.join('|')})(?![A-Za-z0-9_])`);
  const era = versionedEra();
  for (let i = era.length - 1; i >= 0; i -= 1) if (any.test(era[i].sql)) return era[i].name;
  throw new Error('no migration names a registered Diamond Spins object');
}

/**
 * Objects that nothing calls and whose version holds no stored round, and that
 * no migration dropped yet: the dead versions. A new contract version beside a
 * prior one is allowed for as long as the prior one has a caller or a round.
 */
export function deadObjects(r: Pick<Register, 'games' | 'objects'>): string[] {
  return Object.entries(r.objects)
    .filter(([, o]) => o.status !== 'dropped')
    .filter(([, o]) => o.called_by.length === 0 && o.client.length === 0)
    .filter(([, o]) => !(r.games[o.game]?.stored_versions[o.version] > 0))
    .map(([fn]) => fn);
}
